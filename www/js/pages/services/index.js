// Services page (route #services): the init scripts of /etc/init.d (flab.services list) merged with the daemons
// procd reports (`service list`), each with Start, Stop, Restart and Enable or Disable (at boot) buttons
// (flab.services control). Stopping, restarting or disabling a service that can cut this page or the router's
// management access asks for confirmation first, and says in plain words what will happen. The outcome of the last
// action is shown above the list.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError, can, optional, ubus } from '../../core/ubus.js';
import { alert, badge, button, cardHead, closeButton, mono, muted, sortHead, spinner, statCard, statCards } from '../../core/ui.js';
import { pauseControl, searchControl, tabsControl } from '../../core/controls.js';
import { fmtNum } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { PROGRESS, actionName, actionsFor, buildRows, describeOutcome, filterRows, readProcd, riskOf, summarize } from './model.js';

// What survives the redraw on every poll: the filter text, the call in progress ({ name, action }), the action
// waiting for confirmation ({ name, action }), the outcome of the last call and whether Pause is on.
const state = { q: '', view: 'all', busy: null, pending: null, outcome: null, paused: false };

// The shell's redraw and refresh functions, handed over by controls().
const shell = { rerender: () => {}, reload: () => {} };

// Milliseconds a background (detached) call needs before the list can show its effect.
const DETACHED_REFRESH_MS = 4000;
// Milliseconds between two questions about a script that is still running.
const RESULT_POLL_MS = 2000;
// The pending refresh after a detached call, cancelled when the page is opened again so that a stale one does not fire on another page.
let detachedRefresh = null;

// The icon of each action's button.
const ACTION_ICONS = { start: 'play-fill', stop: 'x-lg', restart: 'arrow-clockwise' };

// The views of the table, in the order of its tabs: what each shows and the rows it keeps.
const VIEWS = [
  ['all', 'All', () => true],
  ['running', 'Running', r => r.state === 'running'],
  ['stopped', 'Not running', r => r.state !== 'running'],
  ['boot', 'At boot', r => r.installed && r.enabled],
];

// Reads procd's services and, when the plugin is installed, the init scripts (a missing plugin only costs the buttons).
async function load() {
  const [svc, list] = await Promise.all([ubus('service', 'list'), optional(ubus('flab.services', 'list'))]);
  return { procd: readProcd(svc), list };
}

// Runs one action on the router and shows the outcome. The buttons stay disabled meanwhile. A session that ends
// meanwhile (rpcd restarted, or it expired) goes back to the sign-in screen through a refresh.
async function perform(name, action) {
  state.pending = null;
  state.outcome = null;
  state.busy = { name, action };
  shell.rerender();
  let reply = null;
  let error = null;
  try {
    reply = await ubus('flab.services', 'control', { name, action });
    // A script that takes long goes on as a job on the router: ask until it ends (the router stops it after a few minutes).
    while (reply?.pending) {
      await new Promise(done => setTimeout(done, RESULT_POLL_MS));
      reply = await ubus('flab.services', 'result', { name });
    }
  } catch (e) {
    if (e instanceof AuthError) {
      state.busy = null;
      return shell.reload();
    }
    error = e.message;
  }
  state.outcome = describeOutcome(name, action, reply, error);
  state.busy = null;
  shell.rerender();
  if (reply?.detached) detachedRefresh = setTimeout(() => shell.reload(), DETACHED_REFRESH_MS);
  else await shell.reload();
}

// A click on a button: asks first when the action is risky, otherwise runs it.
function request(name, action) {
  if (state.busy) return;
  if (riskOf(name, action)) {
    state.pending = { name, action };
    state.outcome = null;
    shell.rerender();
  } else {
    perform(name, action);
  }
}

// The confirmation for the pending action: what will happen, then the two choices.
function confirmNote() {
  const p = state.pending;
  if (!p) return null;
  const risk = riskOf(p.name, p.action);
  return alert(risk.level === 'danger' ? 'danger' : 'warning', risk.level === 'danger' ? 'shield-exclamation' : 'exclamation-triangle',
    risk.title, risk.text,
    [button(actionName(p.action, p.name), 'check2', () => perform(p.name, p.action), risk.level === 'danger' ? 'btn-danger' : 'btn-primary', { id: 'svc-confirm-yes', disabled: Boolean(state.busy) }),
      button('Cancel', 'x-lg', () => { state.pending = null; shell.rerender(); }, 'btn-outline-secondary', { id: 'svc-confirm-no' })],
    { id: 'svc-confirm', role: 'alertdialog' });
}

// The outcome of the last call: green when it worked, red with the script's own output when it failed.
function outcomeNote() {
  const o = state.outcome;
  if (!o) return null;
  return alert({ ok: 'success', bad: 'danger' }[o.kind] ?? 'info', o.kind === 'ok' ? 'check-circle' : o.kind === 'bad' ? 'x-circle' : 'info-circle',
    null, [o.text, o.output ? h('pre', { className: 'mt-2 mb-0 small' }, o.output) : null,
      closeButton(() => { state.outcome = null; shell.rerender(); }, 'Dismiss', { id: 'svc-outcome-dismiss' })],
    null, { className: 'mb-0 alert-dismissible', id: 'svc-outcome', role: 'status' });
}

// A Tabler status: a colored dot (it pulses while the service runs) and a word.
const status = (color, text, title = '', animated = false) =>
  h('span', { className: `status status-${color}`, title }, h('span', { className: `status-dot${animated ? ' status-dot-animated' : ''}` }), text);

// The State cell: a status, with the meaning of "no instance" in its tooltip.
function stateBadge(row) {
  if (state.busy?.name === row.name) {
    return h('span', { className: 'd-inline-flex align-items-center gap-2 text-secondary' }, spinner('Service action in progress'), `${t(PROGRESS[state.busy.action])}…`);
  }
  if (row.state === 'running') return status('green', t('running'), '', true);
  if (row.state === 'idle') return status('yellow', t('idle'), t('Known to procd, no instance running'));
  return status('secondary', t('no instance'), t('procd does not list it: stopped, a one-shot service or not managed by procd'));
}

// The Start at boot cell: a switch that enables or disables the init script (the page asks first when that is risky), or the plain state
// for a service the login cannot change; blank for a service without a script.
function bootCell(row, writable) {
  if (!row.installed) return muted('–');
  const toggle = actionsFor(row).find(a => a.action === 'enable' || a.action === 'disable');
  const title = row.enabled ? t('Starts at boot, position {n}', { n: row.start }) : t('Does not start at boot');
  if (!writable || !toggle) return row.enabled ? badge(t('enabled'), 'info', title) : muted(t('disabled'));
  const on = row.enabled;
  return h('label', { className: 'form-check form-switch m-0 d-inline-flex align-items-center gap-2', title },
    h('input', {
      type: 'checkbox', className: 'form-check-input', id: `svc-${row.name}-${toggle.action}`, checked: on, disabled: toggle.disabled || Boolean(state.busy),
      ariaLabel: t('Start {name} at boot', { name: row.name }),
      // The switch shows what the router has: it only moves when the call succeeded and the list was read again.
      onchange: e => { e.currentTarget.checked = on; request(row.name, toggle.action); },
    }),
    h('span', { className: 'form-check-label small text-secondary' }, on ? t('enabled · {start}', { start: row.start }) : t('disabled')));
}

// The Actions cell: Start, Stop and Restart as icon buttons, or the reason there are none. All buttons are disabled while a call runs.
function actionCell(row) {
  if (!row.installed) return muted(t('no init script'));
  if (row.protected) return muted(t('boot sequence'));
  const tone = { start: 'success', stop: 'danger', restart: 'secondary' };
  return h('div', { className: 'svc-actions btn-list flex-nowrap' }, actionsFor(row).filter(a => tone[a.action]).map(a => {
    const label = actionName(a.action, row.name);
    return h('button', {
      type: 'button', className: `btn btn-icon btn-sm btn-ghost-${tone[a.action]}`, id: `svc-${row.name}-${a.action}`,
      disabled: a.disabled || Boolean(state.busy), title: label, ariaLabel: label,
      onclick: () => request(row.name, a.action),
    }, icon(ACTION_ICONS[a.action], 18));
  }));
}

// The Listening cell: one outline badge per protocol and port the service's processes listen on. A port that is only open on
// loopback is dimmed, and the tooltip names the addresses.
function portsCell(row) {
  if (!row.ports.length) return muted('–');
  const SCOPE = { all: t('every address'), local: t('this router only (loopback)'), some: t('specific addresses') };
  return h('div', { className: 'd-flex flex-wrap gap-1' }, row.ports.map(p =>
    h('span', { className: `svc-port ${p.scope} badge badge-outline text-secondary font-monospace${p.scope === 'local' ? ' opacity-50' : ''}`, title: t('{proto} port {port}, listening on {scope}: {addresses}', { proto: p.proto.toUpperCase(), port: p.port, scope: SCOPE[p.scope], addresses: p.addresses.join(', ') }) }, `${p.proto}/${p.port}`)));
}

// One table row per service.
function row(r, writable) {
  return h('tr', { id: `svc-row-${r.name}` },
    h('td', {}, mono(r.name)),
    h('td', {}, stateBadge(r)),
    h('td', {}, bootCell(r, writable)),
    h('td', { className: 'text-secondary' }, r.pids.length ? r.pids.join(', ') : '–'),
    h('td', {}, portsCell(r)),
    writable ? h('td', {}, actionCell(r)) : null);
}

// What the states and the Listening column mean, under the table: the same words the tooltips use.
function legend() {
  const item = (mark, text) => h('div', { className: 'd-flex align-items-baseline gap-2' }, h('span', { className: 'text-nowrap' }, mark), h('span', {}, t(text)));
  return h('div', { className: 'svc-legend card-footer text-secondary small' }, h('div', { className: 'row g-2' },
    h('div', { className: 'col-lg-4' }, item(status('green', t('running')), 'procd reports every instance running.')),
    h('div', { className: 'col-lg-4' }, item(status('yellow', t('idle')), 'procd knows the service but nothing runs.')),
    h('div', { className: 'col-lg-4' }, item(status('secondary', t('no instance')), 'procd does not list it: stopped, a one-shot service (such as firewall or network) or not managed by procd.')),
    h('div', { className: 'col-12' }, h('b', {}, t('Listening: ')), t('the TCP and UDP ports the service\'s processes have open (UDP ports the kernel picked for outgoing queries are left out); a dimmed port is open on loopback only.'))));
}

// Persistent column sort for the Services table (null keeps the default name order).
const svcSort = { key: null, dir: 1 };
const SVC_STATE_RANK = { running: 0, idle: 1 };
const SVC_COLS = [
  ['name', 'Service', r => r.name.toLowerCase()],
  ['state', 'State', r => SVC_STATE_RANK[r.state] ?? 2],
  ['boot', 'Start at boot', r => (r.installed ? (r.enabled ? r.start ?? 0 : 999) : 1000)],
  [null, 'PID', null],
  ['ports', 'Listening', r => r.ports.length],
];

// The services table in a card of its own: the header, the table, and the legend.
function servicesCard(all, shown, writable) {
  const activeCol = SVC_COLS.find(([k]) => k && k === svcSort.key);
  const ordered = activeCol
    ? [...shown].sort((a, b) => {
      const x = activeCol[2](a), y = activeCol[2](b);
      return (x < y ? -1 : x > y ? 1 : 0) * svcSort.dir;
    })
    : shown;
  const cols = [...SVC_COLS, ...(writable ? [[null, 'Actions', null]] : [])];
  const filtered = Boolean(state.q || state.view !== 'all');
  const clearBtn = filtered ? button('Clear filters', 'x-lg', () => {
    state.q = '';
    state.view = 'all';
    const box = document.querySelector('.input-icon.search input');
    if (box) { box.value = ''; box.closest('.input-icon.search')?.classList.remove('has-value'); }
    shell.views?.go('all');
    shell.rerender();
  }, 'btn-outline-secondary ms-2') : null;
  const head = cols.map(([key, label]) => {
    if (!key) return h('th', {}, t(label));
    const active = svcSort.key === key;
    return sortHead(label, active ? svcSort.dir : 0, () => { svcSort.dir = active ? -svcSort.dir : (key === 'ports' ? -1 : 1); svcSort.key = key; shell.rerender(); });
  });
  return h('div', { className: 'card overflow-hidden' },
    cardHead({ iconName: 'settings-automation', title: 'Services', subtitle: t('{used} of {total}', { used: fmtNum(shown.length), total: fmtNum(all.length) }) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover svc-table' },
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, ordered.length
        ? ordered.map(r => row(r, writable))
        : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary py-3' },
          filtered ? t('No service matches the current filter.') : t('No services were reported.'), clearBtn))))),
    legend());
}
export default {
  interval: 10000,
  isPaused: () => state.paused,
  teardown: () => clearTimeout(detachedRefresh),
  load,

  // The view selector, filter box and Pause stay in the page header and the top row across redraws (the Refresh button is the shell's).
  controls({ rerender, reload }) {
    clearTimeout(detachedRefresh);
    shell.rerender = rerender;
    shell.reload = reload;
    const views = tabsControl(state, 'view', rerender);
    shell.views = views;
    const setViews = rows => views.setOptions(VIEWS.map(([key, label, keep]) => [key, rows ? `${t(label)} (${rows.filter(keep).length})` : t(label)]));
    setViews(null);
    return {
      nodes: [views.node, searchControl(state, 'q', rerender, 'Filter services…'), pauseControl(state)],
      update(data) { setViews(buildRows(data.list, data.procd)); },
    };
  },

  // The stat cards, the confirmation and outcome notes, then the table. Without the plugin, or without permission to
  // call `control`, the table is read-only and a note says why.
  view(data, rerender) {
    shell.rerender = rerender;
    const rows = buildRows(data.list, data.procd);
    const sum = summarize(rows);
    const writable = data.list != null && can('flab.services', 'control');
    return [
      data.list == null ? alert('info', 'info-circle', null, t('The services plugin is not installed on the router, so services can only be listed.')) : null,
      data.list != null && !writable ? alert('info', 'info-circle', null, t('This login is not allowed to start or stop services, so the buttons are hidden.')) : null,
      confirmNote(),
      outcomeNote(),
      statCards(
        statCard(t('Running'), fmtNum(sum.running), t('procd services with every instance up'), { iconName: 'check-circle', tone: 'success' }),
        statCard(t('Not running'), fmtNum(sum.notRunning), t('idle, or no procd instance'), { iconName: 'hourglass-split', tone: 'secondary' }),
        statCard(t('Init scripts'), fmtNum(sum.scripts), t('{n} start at boot', { n: fmtNum(sum.enabled) }), { iconName: 'power', tone: 'primary' })),
      servicesCard(rows, filterRows(rows, state.q).filter(VIEWS.find(([key]) => key === state.view)[2]), writable),
    ].filter(Boolean);
  },
};
