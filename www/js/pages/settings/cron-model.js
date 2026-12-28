// Pure DOM-free crontab parser, validator, human-readable schedule describer, and serializer for /etc/crontabs/root.
import { t } from '../../core/i18n.js';

const DISABLED_PREFIX = '#flab-disabled# ';
const SPECIAL = {
  '@reboot': 'At every router boot',
  '@hourly': 'Every hour (at :00)',
  '@daily': 'Every day at 00:00',
  '@midnight': 'Every day at 00:00',
  '@weekly': 'Every Sunday at 00:00',
  '@monthly': 'Monthly on day 1 at 00:00',
  '@yearly': 'Yearly on Jan 1 at 00:00',
  '@annually': 'Yearly on Jan 1 at 00:00',
};
const BOUNDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON_SHORT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The phrases for one numeric field of a schedule in each unit: a single value, a step and a list or range.
const UNITS = {
  minute: { one: 'minute {n}', step: 'every {n} minutes', many: 'minutes {n}' },
  hour: { one: 'hour {n}', step: 'every {n} hours', many: 'hours {n}' },
  day: { one: 'day {n}', step: 'every {n} days', many: 'days {n}' },
};

export const CRON_PRESETS = [
  ['*/5 * * * *', 'Every 5 minutes'],
  ['*/15 * * * *', 'Every 15 minutes'],
  ['0 * * * *', 'Every hour'],
  ['0 0 * * *', 'Daily at 00:00'],
  ['30 0 * * *', 'Daily at 00:30'],
  ['0 4 * * *', 'Daily at 04:00'],
  ['0 3 * * 0', 'Weekly (Sunday 03:00)'],
  ['@reboot', 'At boot (@reboot)'],
];

// Whether one cron field is a valid list of values, ranges and steps within min..max.
function validField(field, min, max) {
  if (!field) return false;
  for (const part of field.split(',')) {
    const [range, step, extra] = part.split('/');
    if (extra !== undefined) return false;
    if (step !== undefined && (!/^[1-9]\d*$/.test(step) || Number(step) > max - min + 1)) return false;
    if (range === '*') continue;
    const m = range.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (a < min || a > max || b < min || b > max || a > b) return false;
  }
  return true;
}

// What is wrong with a schedule (five fields or an @keyword), or null when it is valid.
export function validateCronSchedule(schedule) {
  const s = String(schedule ?? '').trim();
  if (!s) return t('Enter a cron schedule expression.');
  if (SPECIAL[s]) return null;
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return t('Schedule must have 5 fields (min hour dom month dow) or a @special keyword.');
  for (let i = 0; i < 5; i++) {
    if (!validField(parts[i], BOUNDS[i][0], BOUNDS[i][1]))
      return t('Invalid cron field #{n} ({value}).', { n: i + 1, value: parts[i] });
  }
  return null;
}

// Two digits for clock times, whatever leading zeros the field has.
const pad2 = n => String(Number(n)).padStart(2, '0');

// A field of names (weekdays or months) in words, keeping steps as "(every N)".
function fmtNamed(field, names) {
  return field.split(',').map(part => {
    const [range, step] = part.split('/');
    let base = range;
    if (/^\d+$/.test(range) && names[Number(range)]) base = t(names[Number(range)]);
    else {
      const rm = range.match(/^(\d+)-(\d+)$/);
      if (rm && names[Number(rm[1])] && names[Number(rm[2])]) base = `${t(names[Number(rm[1])])}–${t(names[Number(rm[2])])}`;
    }
    return step ? t('{base} (every {step})', { base, step }) : base;
  }).join(', ');
}

// A numeric field in words ("minute 5", "every 2 hours", "days 1–5").
function fmtNumField(field, unit) {
  const words = UNITS[unit];
  if (/^\d+$/.test(field)) return t(words.one, { n: field });
  const step = field.match(/^\*\/(\d+)$/);
  if (step) return t(words.step, { n: step[1] });
  const rm = field.match(/^(\d+)-(\d+)$/);
  if (rm) return t(words.many, { n: `${rm[1]}–${rm[2]}` });
  return t(words.many, { n: field.replace(/-/g, '–') });
}

// A schedule in plain words for the table and the editor; an unparsable one is returned as it is.
export function describeCron(schedule) {
  const s = String(schedule ?? '').trim();
  if (SPECIAL[s]) return t(SPECIAL[s]);
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return s;
  const [min, hour, dom, mon, dow] = parts;
  const anyDate = dom === '*' && mon === '*' && dow === '*';

  // Time part
  let timePart;
  const stepMin = min.match(/^\*\/(\d+)$/);
  const stepHr = hour.match(/^\*\/(\d+)$/);
  if (min === '*' && hour === '*') timePart = t('Every minute');
  else if (stepMin && hour === '*') timePart = t('Every {n} minutes', { n: stepMin[1] });
  else if (/^\d+$/.test(min) && hour === '*') timePart = t('Every hour at :{minute}', { minute: pad2(min) });
  else if (/^\d+$/.test(min) && stepHr) timePart = t('Every {n} hours at :{minute}', { n: stepHr[1], minute: pad2(min) });
  else if (/^\d+$/.test(min) && /^\d+$/.test(hour)) {
    const time = `${pad2(hour)}:${pad2(min)}`;
    timePart = anyDate ? t('Daily at {time}', { time }) : t('At {time}', { time });
  } else {
    const mp = min === '*' ? t('every minute') : fmtNumField(min, 'minute');
    const hp = hour === '*' ? t('every hour') : fmtNumField(hour, 'hour');
    timePart = t('At {minutes}, {hours}', { minutes: mp, hours: hp });
  }
  if (anyDate) return timePart;

  // Date part
  const clauses = [];
  if (dom !== '*' && dow !== '*') {
    clauses.push(t('on {days} OR {weekdays} (cron ORs day & weekday)', { days: fmtNumField(dom, 'day'), weekdays: fmtNamed(dow, DOW_SHORT) }));
  } else if (dom !== '*') {
    const days = fmtNumField(dom, 'day');
    clauses.push(mon === '*' ? t('on {days} of every month', { days }) : t('on {monthDays}', { monthDays: days }));
  } else if (dow !== '*') {
    const singleDow = /^\d+$/.test(dow) && DOW_NAMES[Number(dow)];
    clauses.push(singleDow ? t('every {weekday}', { weekday: t(singleDow) }) : t('on {weekdays}', { weekdays: fmtNamed(dow, DOW_SHORT) }));
  }
  if (mon !== '*') clauses.push(t('in {months}', { months: fmtNamed(mon, MON_SHORT) }));

  return `${timePart}, ${clauses.join(' ')}`;
}

// The error of one crontab line (not blank and not a comment), or null.
export function cronLineError(line) {
  const m = line.match(/^(@[a-z]+)\s+(.+)$/) ?? line.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
  return m ? validateCronSchedule(m[1]) : t('Invalid cron line.');
}

// A crontab line as { schedule, command }, or null when it is not a job.
function splitJobLine(line) {
  const trimmed = line.trim();
  const special = trimmed.match(/^(@[a-z]+)\s+(.+)$/);
  if (special && SPECIAL[special[1]]) return { schedule: special[1], command: special[2].trim() };
  const m = trimmed.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
  if (!m || validateCronSchedule(m[1])) return null;
  return { schedule: m[1].replace(/\s+/g, ' '), command: m[2].trim() };
}

// The crontab as entries { id, kind: 'job' | 'comment', ... }. A job disabled in the UI is kept as a marked comment line;
// every other line that is not a job is kept verbatim.
export function parseCrontab(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const entries = [];
  let id = 1;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith(DISABLED_PREFIX)) {
      const parsed = splitJobLine(trimmed.slice(DISABLED_PREFIX.length));
      if (parsed) {
        entries.push({ id: id++, kind: 'job', enabled: false, ...parsed });
        continue;
      }
    }
    if (trimmed.startsWith('#')) {
      entries.push({ id: id++, kind: 'comment', raw });
      continue;
    }
    const parsed = splitJobLine(trimmed);
    if (parsed) entries.push({ id: id++, kind: 'job', enabled: true, ...parsed });
    else entries.push({ id: id++, kind: 'comment', raw });
  }
  return entries;
}

// The entries of parseCrontab() as the file text.
export function formatCrontab(entries) {
  const out = [];
  for (const e of entries) {
    if (e.kind === 'comment') out.push(e.raw);
    else if (e.kind === 'job') out.push(`${e.enabled ? '' : DISABLED_PREFIX}${e.schedule} ${e.command}`);
  }
  return out.length ? `${out.join('\n')}\n` : '';
}
