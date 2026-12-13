// Pure DOM-free crontab parser, validator, human-readable schedule describer, and serializer for /etc/crontabs/root.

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

export function validateCronSchedule(schedule) {
  const s = String(schedule ?? '').trim();
  if (!s) return 'Enter a cron schedule expression.';
  if (SPECIAL[s]) return null;
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return 'Schedule must have 5 fields (min hour dom month dow) or a @special keyword.';
  for (let i = 0; i < 5; i++) {
    if (!validField(parts[i], BOUNDS[i][0], BOUNDS[i][1]))
      return `Invalid cron field #${i + 1} (${parts[i]}).`;
  }
  return null;
}

const pad2 = n => String(Number(n)).padStart(2, '0');

function fmtNamed(field, names) {
  return field.split(',').map(part => {
    const [range, step] = part.split('/');
    let base = range;
    if (/^\d+$/.test(range) && names[Number(range)]) base = names[Number(range)];
    else {
      const rm = range.match(/^(\d+)-(\d+)$/);
      if (rm && names[Number(rm[1])] && names[Number(rm[2])]) base = `${names[Number(rm[1])]}–${names[Number(rm[2])]}`;
    }
    return step ? `${base} (every ${step})` : base;
  }).join(', ');
}

function fmtNumField(field, singular, plural) {
  if (/^\d+$/.test(field)) return `${singular} ${field}`;
  const step = field.match(/^\*\/(\d+)$/);
  if (step) return `every ${step[1]} ${plural}`;
  const rm = field.match(/^(\d+)-(\d+)$/);
  if (rm) return `${plural} ${rm[1]}–${rm[2]}`;
  return `${plural} ${field.replace(/-/g, '–')}`;
}

export function describeCron(schedule) {
  const s = String(schedule ?? '').trim();
  if (SPECIAL[s]) return SPECIAL[s];
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return s;
  const [min, hour, dom, mon, dow] = parts;
  const anyDate = dom === '*' && mon === '*' && dow === '*';

  // Time part
  let timePart;
  const stepMin = min.match(/^\*\/(\d+)$/);
  const stepHr = hour.match(/^\*\/(\d+)$/);
  if (min === '*' && hour === '*') timePart = 'Every minute';
  else if (stepMin && hour === '*') timePart = `Every ${stepMin[1]} minutes`;
  else if (/^\d+$/.test(min) && hour === '*') timePart = `Every hour at :${pad2(min)}`;
  else if (/^\d+$/.test(min) && stepHr) timePart = `Every ${stepHr[1]} hours at :${pad2(min)}`;
  else if (/^\d+$/.test(min) && /^\d+$/.test(hour)) timePart = anyDate ? `Daily at ${pad2(hour)}:${pad2(min)}` : `At ${pad2(hour)}:${pad2(min)}`;
  else {
    const mp = min === '*' ? 'every minute' : fmtNumField(min, 'minute', 'minutes');
    const hp = hour === '*' ? 'every hour' : fmtNumField(hour, 'hour', 'hours');
    timePart = `At ${mp}, ${hp}`;
  }
  if (anyDate) return timePart;

  // Date part
  const clauses = [];
  if (dom !== '*' && dow !== '*') {
    clauses.push(`on ${fmtNumField(dom, 'day', 'days')} OR ${fmtNamed(dow, DOW_SHORT)} (cron ORs day & weekday)`);
  } else if (dom !== '*') {
    clauses.push(`on ${fmtNumField(dom, 'day', 'days')}${mon === '*' ? ' of every month' : ''}`);
  } else if (dow !== '*') {
    const singleDow = /^\d+$/.test(dow) && DOW_NAMES[Number(dow)];
    clauses.push(singleDow ? `every ${singleDow}` : `on ${fmtNamed(dow, DOW_SHORT)}`);
  }
  if (mon !== '*') clauses.push(`in ${fmtNamed(mon, MON_SHORT)}`);

  return `${timePart}, ${clauses.join(' ')}`;
}

function splitJobLine(line) {
  const trimmed = line.trim();
  const special = trimmed.match(/^(@[a-z]+)\s+(.+)$/);
  if (special && SPECIAL[special[1]]) return { schedule: special[1], command: special[2].trim() };
  const m = trimmed.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
  if (!m || validateCronSchedule(m[1])) return null;
  return { schedule: m[1].replace(/\s+/g, ' '), command: m[2].trim() };
}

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

export function formatCrontab(entries) {
  const out = [];
  for (const e of entries) {
    if (e.kind === 'comment') out.push(e.raw);
    else if (e.kind === 'job') out.push(`${e.enabled ? '' : DISABLED_PREFIX}${e.schedule} ${e.command}`);
  }
  return out.length ? `${out.join('\n')}\n` : '';
}
