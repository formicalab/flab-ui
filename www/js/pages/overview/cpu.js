// CPU utilization for the Overview page.
//
// The backend (flab.system cpu) returns cumulative time counters from /proc/stat. Utilization is the share
// of CPU time spent in each state between two successive samples, so a short history is kept here. Samples are cleared when
// the router uptime shows a gap (the page was paused or not open), because a delta over minutes would be a misleading average.

import { h } from '../../core/dom.js';
import { badge, cardHead, trend } from '../../core/ui.js';
import { fmtNum, fmtSpan } from '../../core/format.js';
import { effectiveInterval } from '../../core/prefs.js';
import { t, tn } from '../../core/i18n.js';

// Cpu-line fields of /proc/stat that make up the total, in the order the backend reports them.
const FIELDS = ['user', 'nice', 'system', 'idle', 'iowait', 'irq', 'softirq', 'steal'];
// History depth, and the largest uptime gap (seconds) between samples that still counts as continuous.
// Scales with the active refresh override so slower intervals do not reset the chart on every poll.
const MAX_SAMPLES = 60;
const sampleSeconds = () => {
  const ms = effectiveInterval(10000);
  return ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 10;
};
const gapSeconds = () => Math.max(20, sampleSeconds() * 4);

// Module-level so it survives the redraw on every poll: { uptime, cpus: { id: counters } } samples, oldest first.
let history = [];

//#region sampling
// Stores one flab.system cpu reply as a sample, restarting the history after a gap or an uptime reset (reboot).
export function record(data) {
  const last = history.at(-1);
  if (last && (data.uptime == null || data.uptime < last.uptime || data.uptime - last.uptime > gapSeconds())) history = [];
  history.push({ uptime: data.uptime, cpus: Object.fromEntries(data.cpus.map(c => [c.id, c])) });
  if (history.length > MAX_SAMPLES) history.shift();
}

// True once two samples exist, i.e. a utilization can be computed.
export const hasDelta = () => history.length >= 2;

// Percent of CPU time per category between two samples of one cpu line, or null when it cannot be computed.
// "busy" excludes idle and I/O wait (waiting for I/O is not computation), like top and htop.
function shares(a, b) {
  if (!a || !b) return null;
  const d = {};
  let total = 0;
  for (const k of FIELDS) {
    d[k] = b[k] - a[k];
    if (d[k] < 0) return null;
    total += d[k];
  }
  if (total <= 0) return null;
  // Share of the interval spent in one field, as a percentage of all CPU time.
  const pct = k => d[k] / total * 100;
  const user = pct('user') + pct('nice');
  const system = pct('system');
  const irq = pct('irq') + pct('softirq');
  const iowait = pct('iowait');
  const steal = pct('steal');
  return { user, system, irq, iowait, steal, idle: pct('idle'), busy: user + system + irq + steal };
}

// Utilization of one cpu line ('cpu' = all cores, 'cpu0'…) over the last sample interval, or null until
// two samples exist.
export function current(id) {
  const n = history.length;
  return n >= 2 ? shares(history[n - 2].cpus[id], history[n - 1].cpus[id]) : null;
}

// One value per sample interval, oldest first; intervals that cannot be computed count as zero.
function series(id, pick) {
  const out = [];
  for (let i = 1; i < history.length; i++) {
    const s = shares(history[i - 1].cpus[id], history[i].cpus[id]);
    out.push(s ? pick(s) : 0);
  }
  return out;
}

// The total busy share per sample interval, oldest first, for the history in the CPU card.
const busyHistory = () => series('cpu', s => s.busy);
//#endregion

//#region presentation
// Color level for a busy percentage: good below 60 %, fair below 85 %, weak above.
const level = busy => busy < 60 ? 'good' : busy < 85 ? 'fair' : 'weak';
// Text color class per level.
const levelText = { good: 'text-success', fair: 'text-warning', weak: 'text-danger' };

// Stacked-bar segments as [key in shares(), label, tooltip, Tabler color]; idle is the unfilled remainder and is not listed.
const SEGMENTS = [
  ['user', 'User', 'Programs (including niced ones)', 'primary'],
  ['system', 'System', 'Kernel work', 'success'],
  ['irq', 'Interrupts', 'Hardware and software interrupts: packet forwarding and Wi-Fi show up here on a router', 'warning'],
  ['iowait', 'I/O wait', 'Waiting for storage or other I/O', 'danger'],
  ['steal', 'Steal', 'Time taken by a hypervisor', 'secondary'],
];

// Tabler's stacked progress bar (https://docs.tabler.io/ui/components/progress): one segment per SEGMENTS entry, sized by its share of `s`
// (a shares() result); what is left is idle. `size` is a progress size class.
const stack = (s, size = '') => h('div', { className: 'progress-stacked' },
  SEGMENTS.map(([k, label, , color]) => {
    const bar = h('div', { className: 'progress' + (size ? ` ${size}` : ''), style: `width:${s[k].toFixed(2)}%`, role: 'progressbar', ariaLabel: `${t(label)} ${s[k].toFixed(1)}%` },
      h('div', { className: `progress-bar bg-${color}` }));
    bar.setAttribute('aria-valuenow', s[k].toFixed(1));
    return bar;
  }));

// Where the busy time goes: the stacked bar and its legend (steal only when non-zero), then one stacked bar per core (label, bar, value; the breakdown
// is in its tooltip), then the task counts.
function breakdown(total, data) {
  const cores = data.cpus.filter(c => c.id !== 'cpu');
  return h('div', { className: 'vstack gap-4' },
    h('div', { className: 'vstack gap-3' },
      stack(total, 'progress-lg'),
      h('div', { className: 'legend-list' }, [...SEGMENTS, ['idle', 'Idle', 'Not used', 'secondary']].filter(([k]) => k !== 'steal' || total.steal > 0.05).map(([k, label, title, color]) =>
        h('span', { className: `legend${k === 'idle' ? '' : ` legend-${color}`}`, title: t(title) },
          h('span', { className: 'legend-dot' }), t(label), h('span', { className: 'legend-value' }, ` ${total[k].toFixed(1)}% `))))),
    h('div', { className: 'vstack gap-2' },
      h('div', { className: 'subheader' }, t('Per core')),
      cores.map(c => {
        const s = current(c.id);
        return h('div', { className: 'row g-2 align-items-center', title: s ? t('user {u}% · system {s}% · interrupts {i}% · I/O wait {w}%', { u: s.user.toFixed(1), s: s.system.toFixed(1), i: s.irq.toFixed(1), w: s.iowait.toFixed(1) }) : '' },
          h('div', { className: 'col-2 text-secondary small' }, c.id.toUpperCase()),
          h('div', { className: 'col' }, s ? stack(s, 'progress-sm') : h('div', { className: 'progress progress-sm' })),
          h('div', { className: 'col-2 text-end fw-bold' }, s ? `${s.busy.toFixed(0)}%` : '–'));
      })),
    data.tasks != null || data.procs_blocked ? h('div', { className: 'badge-list' },
      data.tasks != null ? badge(t('{running} running · {tasks} tasks', { running: data.runnable, tasks: fmtNum(data.tasks) }), '', t('Runnable and total tasks right now')) : null,
      data.procs_blocked ? badge(t('{n} blocked', { n: data.procs_blocked }), 'warning', t('Tasks waiting for I/O')) : null) : null);
}

// The CPU load card; shows a placeholder until the first utilization can be computed. The busy share of the whole CPU is the figure of the CPU stat card above the
// page (see `busyNow`), so the card holds what the figure does not say: the history, where the time goes and each core.
export function cpuCard(data) {
  const total = current('cpu');
  const cores = data.cores;
  const history = busyHistory();
  const body = total
    ? h('div', { className: 'card-body vstack gap-4' },
      history.length >= 3 ? h('div', {}, h('div', { className: 'subheader mb-1' }, t('Busy share, last {span}', { span: fmtSpan(history.length * sampleSeconds()) })),
        trend(history, { min: 0, max: 100, height: '3rem', label: t('Busy share of the CPU over time'), cls: levelText[level(total.busy)] })) : null,
      breakdown(total, data))
    : h('div', { className: 'card-body text-secondary' }, t('Measuring… (utilization needs two samples)'));
  return h('div', { className: 'card' }, cardHead({ iconName: 'cpu', title: t('CPU load'), subtitle: tn('{n} core', '{n} cores', cores) }), body);
}

// The busy share of the whole CPU now and its color level, or null until two samples exist: the CPU stat card's figure.
export function busyNow() {
  const total = current('cpu');
  return total ? { busy: total.busy, tone: { good: 'success', fair: 'warning', weak: 'danger' }[level(total.busy)] } : null;
}
//#endregion
