// Logs page (route #logs): the system log (logd, `logread`) and the kernel log (`dmesg`), read through the
// flab.logs plugin (which parses the lines and redacts values that look like secrets), and a Sign-ins view (who is signed in and the recent web and SSH
// sign-ins and failures, access.js). The three views are the page's tabs. The log is shown oldest first (newest at the bottom) or, after a click on the
// Time heading, newest first; the view follows new entries while it is scrolled to the newest one and stays put when the user scrolls away.
// Filtering (text, severity, source) is done in the browser on the loaded tail; the number of lines and the log to read are requested from the router.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { ubus } from '../../core/ubus.js';
import { t } from '../../core/i18n.js';
import { saveFile } from '../../core/download.js';
import { badge, button, cardHead, emptyState, muted, sortHead, statCard, statCards } from '../../core/ui.js';
import { searchControl, selectControl, pauseControl, tabsControl } from '../../core/controls.js';
import { fmtNum, fmtSpan } from '../../core/format.js';
import { accessView } from './access.js';
import { LEVELS, filterEntries, fmtClock, levelClass, levelKind, originOf, priorityOf, programsOf, summarize, toText } from './entries.js';

// Filters, sort order ('asc' = oldest first, 'desc' = newest first) and the paused flag live here so they survive
// the redraw on every poll. Select values are strings, so `lines` is one too.
const state = { source: 'system', q: '', level: 'all', program: 'all', lines: '500', order: 'asc', paused: false };

// Where the log pane is scrolled, kept at module level because the pane is rebuilt on every poll. `stick`
// means "show the newest entry": bottom when oldest-first, top when newest-first.
const scroll = { top: 0, stick: true };

// The pane element of the current render, the Newest button (whose arrow matches the sort direction), and the loaded entries.
let pane = null;
let newestBtn = null;
let loaded = [];

// What each log is, shown above the entries.
const SOURCE_TEXT = {
  system: ['System log (logread)', 'Messages from every daemon and from the kernel, kept by logd in a ring buffer in RAM; the oldest lines are overwritten when it is full.', 'journal-text'],
  kernel: ['Kernel log (dmesg)', 'The kernel ring buffer: drivers, network devices, Wi-Fi and hardware events. Times are seconds since boot converted to clock time.', 'cpu'],
};

// Reads the log selected in the command bar; the router returns the last `lines` entries. The sign-ins view reads flab.system access instead.
async function load() {
  // Read the selection once: the filters can change while the request is on its way.
  const { source, lines } = state;
  if (source === 'access') return { source, access: await ubus('flab.system', 'access') };
  const data = await ubus('flab.logs', 'read', { source, lines: +lines });
  return { entries: Array.isArray(data[source]) ? data[source] : [], source, limit: data.limit, generated: data.generated };
}

// Scrolls the pane to the newest entry (bottom when oldest-first, top when newest-first) and resumes following.
function jumpToNewest() {
  scroll.stick = true;
  if (pane) pane.scrollTop = state.order === 'desc' ? 0 : pane.scrollHeight;
}

// Updates the Newest button arrow to point toward where the newest entry sits.
function syncNewestIcon() {
  if (newestBtn) newestBtn.replaceChildren(icon(state.order === 'desc' ? 'arrow-up' : 'arrow-down'), t('Newest'));
}

// Saves the entries matching the current filter as a text file, in the active sort order (nothing is uploaded anywhere).
function download() {
  const list = filterEntries(loaded, state);
  saveFile(`${state.source}-log.txt`, toText(state.order === 'desc' ? [...list].reverse() : list));
}

// The four summary stat cards: entries shown, errors, warnings, and how recent the newest entry is.
function summary({ entries, limit, generated }, shown) {
  const sum = summarize(entries);
  const filtered = shown.length !== entries.length;
  return statCards(
    statCard('Entries shown', `${fmtNum(shown.length)} / ${fmtNum(entries.length)}`, filtered ? t('matching the filter') : t('the newest {n} lines at most', { n: fmtNum(limit) }), { iconName: 'list-ul' }),
    statCard('Errors', fmtNum(sum.errors), 'severity err or worse in this tail', { iconName: 'x-circle', tone: sum.errors ? 'danger' : 'secondary', valueClass: sum.errors ? 'text-danger' : '' }),
    statCard('Warnings', fmtNum(sum.warnings), 'severity warning in this tail', { iconName: 'exclamation-triangle', tone: sum.warnings ? 'warning' : 'secondary', valueClass: sum.warnings ? 'text-warning' : '' }),
    statCard('Newest entry', sum.newest != null ? t('{dur} ago', { dur: fmtSpan(Math.max(0, generated - sum.newest)) }) : '–', sum.newest != null ? fmtClock(sum.newest) : 'no timestamped entry', { iconName: 'clock' }));
}

// Tabler's table row tints for the severities that need attention; the other levels stay plain (the level badge says enough).
const TINT = { 'lv-err': 'table-danger', 'lv-warn': 'table-warning', 'lv-debug': 'text-secondary', 'lv-none': 'text-secondary fst-italic' };

// One log line as a table row, tinted by severity.
function row(e) {
  const level = levelClass(e.level);
  return h('tr', { className: `${level} ${TINT[level] ?? ''}`.trim() },
    h('td', { className: 'text-nowrap text-secondary', title: e.uptime != null ? t('{s} s after boot', { s: e.uptime.toFixed(3) }) : '' }, fmtClock(e.t)),
    h('td', {}, e.severity ? badge(e.severity, levelKind(e.level), priorityOf(e)) : ''),
    h('td', { className: 'log-origin text-truncate', title: originOf(e) }, originOf(e) || muted('–')),
    h('td', { className: 'text-break', style: 'white-space: pre-wrap' }, e.message));
}

// The scrollable table of entries; remembers the scroll position and keeps following the newest entry. The headings stay in sight while the
// entries scroll (Tabler's sticky header); clicking Time toggles oldest-first / newest-first.
function logPane(shown, rerender) {
  const desc = state.order === 'desc';
  const ordered = desc ? [...shown].reverse() : shown;
  const widths = ['8.5rem', '6.2rem', '12rem', ''];
  const toggleOrder = () => {
    state.order = desc ? 'asc' : 'desc';
    scroll.stick = true;
    syncNewestIcon();
    rerender();
  };
  const heads = ['Time', 'Level', 'Source', 'Message'].map((c, i) => {
    const style = widths[i] ? `width: ${widths[i]}` : '';
    if (i === 0) {
      return sortHead(c, desc ? 'desc' : 'asc', toggleOrder, {
        style,
        title: desc ? 'Newest first — click for oldest first' : 'Oldest first — click for newest first',
      });
    }
    return h('th', { style }, t(c));
  });
  const table = h('table', { className: 'log-table table table-sm table-vcenter card-table font-monospace', style: 'table-layout: fixed' },
    h('thead', { className: 'sticky-top' }, h('tr', {}, heads)),
    h('tbody', {}, ordered.map(row)));
  pane = h('div', { className: 'log-pane overflow-auto', style: 'max-height: calc(100vh - 28rem); min-height: 14rem', onscroll: () => {
    scroll.top = pane.scrollTop;
    scroll.stick = desc ? pane.scrollTop < 24 : (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 24);
  } }, table);
  // The pane is attached after view() returns, so its height is only known on the next frame.
  requestAnimationFrame(() => { pane.scrollTop = scroll.stick ? (desc ? 0 : pane.scrollHeight) : scroll.top; });
  return pane;
}

// What this log is, above the entries: always shown, one line.
const lead = source => h('div', { className: 'log-legend card-body border-bottom text-secondary small py-2' }, t(SOURCE_TEXT[source][1]));

// How to read the view, under the entries: the levels as the badges the rows use, then how the view follows the newest entry, which depends on the order.
function footer() {
  const level = (kind, name, text) => h('span', { className: 'd-inline-flex align-items-center gap-2' }, badge(name, kind), t(text));
  const follow = state.order === 'desc'
    ? t('Use the level filter to hide the noise. The newest entry is at the top and the view follows it while you stay there; scroll down to read older entries (Newest jumps back). Values that look like passwords or keys are replaced with <redacted> before they leave the router.')
    : t('Use the level filter to hide the noise. The newest entry is at the bottom and the view follows it while you stay there; scroll up to read older entries (Newest jumps back). Values that look like passwords or keys are replaced with <redacted> before they leave the router.');
  return h('div', { className: 'card-footer text-secondary small vstack gap-2' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-3' }, h('b', {}, t('Levels')),
      level('danger', 'err', 'emerg, alert, crit and err: errors'), level('warning', 'warning', 'needs a look'), level('info', 'notice', 'normal but notable'), level('', 'info', 'info and debug: the rest, in decreasing urgency')),
    h('div', {}, follow));
}

export default {
  interval: 5000,
  isPaused: () => state.paused,

  load,

  controls({ rerender, reload }) {
    // The views are tabs beside the title (a drop-down on narrow screens); each switch reads the router again.
    const source = tabsControl(state, 'source', () => { scroll.stick = true; reload(); });
    source.setOptions([['system', 'System log'], ['kernel', 'Kernel log'], ['access', 'Sign-ins']]);
    const level = selectControl(state, 'level', rerender, 'Hide entries below this severity');
    level.setOptions(LEVELS.map(([key, label]) => [key, label]));
    const program = selectControl(state, 'program', rerender, 'Show one source only');
    program.setOptions([['all', 'All sources']]);
    const lines = selectControl(state, 'lines', () => { scroll.stick = true; reload(); }, 'How many of the newest lines to load');
    lines.setOptions(['200', '500', '1000', '2000'].map(n => [n, t('{n} lines', { n })]));
    // The filters, the line count and the log buttons are for the two logs; the sign-ins view has none of them.
    const search = searchControl(state, 'q', rerender, 'Filter log…');
    newestBtn = button('Newest', state.order === 'desc' ? 'arrow-up' : 'arrow-down', jumpToNewest);
    const logOnly = [search, level.node, program.node, lines.node, newestBtn, button('Download', 'download', download)];
    return {
      nodes: [source.node, ...logOnly, pauseControl(state)],
      // The source filter lists the programs present in the loaded tail; it resets when the selection disappears.
      update(data) {
        for (const node of logOnly) node.hidden = data.source === 'access';
        if (data.source !== 'access') program.setOptions([['all', 'All sources'], ...programsOf(data.entries).map(p => [p, p])]);
      },
    };
  },

  view(data, rerender) {
    if (data.source === 'access') return accessView(data.access);
    loaded = data.entries;
    const shown = filterEntries(data.entries, state);
    const [title, , iconName] = SOURCE_TEXT[data.source];
    if (!data.entries.length) return [summary(data, shown), emptyState('The log is empty.')];
    const orderLabel = state.order === 'desc' ? t('newest first') : t('oldest first');
    return [
      summary(data, shown),
      h('div', { className: 'card overflow-hidden' },
        cardHead({ iconName, title, subtitle: t('{shown} of {total} entries · {order}', { shown: fmtNum(shown.length), total: fmtNum(data.entries.length), order: orderLabel }) }),
        lead(data.source),
        shown.length ? logPane(shown, rerender) : h('div', { className: 'card-body text-secondary' }, t('No entries match the filter.')),
        footer()),
    ];
  },
};
