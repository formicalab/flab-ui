// Services page (route #services): the init scripts of /etc/init.d (flab.services list) merged with the daemons
// procd reports (`service list`), each with Start, Stop, Restart and Enable or Disable (at boot) buttons
// (flab.services control). Stopping, restarting or disabling a service that can cut this page or the router's
// management access asks for confirmation first, and says in plain words what will happen. The outcome of the last
// action is shown above the list.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError, can, optional, ubus } from '../../core/ubus.js';
import { alert, badge, button, cardHead, mono, muted, spinner, statCard, statCards } from '../../core/ui.js';
import { pauseControl, searchControl } from '../../core/controls.js';
import { fmtNum } from '../../core/format.js';
import { LABELS, PROGRESS, actionsFor, buildRows, describeOutcome, filterRows, readProcd, riskOf, summarize } from './model.js';

// What survives the redraw on every poll: the filter text, the call in progress ({ name, action }), the action
// waiting for confirmation ({ name, action }), the outcome of the last call and whether Pause is on.
const state = { q: '', view: 'all', busy: null, pending: null, outcome: null, paused: false };

// The shell's redraw and refresh functions, handed over by controls().
const shell = { rerender: () => {}, reload: () => {} };

// Milliseconds a background (detached) call needs before the list can show its effect.
const DETACHED_REFRESH_MS = 4000;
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
    [button(`${LABELS[p.action]} ${p.name}`, 'check2', () => perform(p.name, p.action), risk.level === 'danger' ? 'btn-danger' : 'btn-primary', { id: 'svc-confirm-yes', disabled: Boolean(state.busy) }),
      button('Cancel', 'x-lg', () => { state.pending = null; shell.rerender(); }, 'btn-outline-secondary', { id: 'svc-confirm-no' })],
    { id: 'svc-confirm', role: 'alertdialog' });
}

// The outcome of the last call: green when it worked, red with the script's own output when it failed.
function outcomeNote() {
  const o = state.outcome;
  if (!o) return null;
  return alert({ ok: 'success', bad: 'danger' }[o.kind] ?? 'info', o.kind === 'ok' ? 'check-circle' : o.kind === 'bad' ? 'x-circle' : 'info-circle',
    null, [o.text, o.output ? h('pre', { className: 'mt-2 mb-0 small' }, o.output) : null],
    [button('Dismiss', 'x-lg', () => { state.outcome = null; shell.rerender(); }, 'btn-outline-secondary', { id: 'svc-outcome-dismiss' })],
    { id: 'svc-outcome', role: 'status' });
}

// A Tabler status: a colored dot (it pulses while the service runs) and a word.
const status = (color, text, title = '', animated = false) =>
  h('span', { className: `status status-${color}`, title }, h('span', { className: `status-dot${animated ? ' status-dot-animated' : ''}` }), text);

// The State cell: a status, with the meaning of "no instance" in its tooltip.
function stateBadge(row) {
  if (state.busy?.name === row.name) {
    return h('span', { className: 'd-inline-flex align-items-center gap-2 text-secondary' }, spinner('Service action in progress'), `${PROGRESS[state.busy.action]}…`);
  }
  if (row.state === 'running') return status('green', 'running', '', true);
  if (row.state === 'idle') return status('yellow', 'idle', 'Known to procd, no instance running');
  return status('secondary', 'no instance', 'procd does not list it: stopped, a one-shot service or not managed by procd');
}

// The Start at boot cell: a switch that enables or disables the init script (the page asks first when that is risky), or the plain state
// for a service the login cannot change; blank for a service without a script.
function bootCell(row, writable) {
  if (!row.installed) return muted('–');
  const toggle = actionsFor(row).find(a => a.action === 'enable' || a.action === 'disable');
  const title = row.enabled ? `Starts at boot, position ${row.start}` : 'Does not start at boot';
  if (!writable || !toggle) return row.enabled ? badge('enabled', 'info', title) : muted('disabled');
  const on = row.enabled;
  return h('label', { className: 'form-check form-switch m-0 d-inline-flex align-items-center gap-2', title },
    h('input', {
      type: 'checkbox', className: 'form-check-input', id: `svc-${row.name}-${toggle.action}`, checked: on, disabled: toggle.disabled || Boolean(state.busy),
      ariaLabel: `Start ${row.name} at boot`,
      // The switch shows what the router has: it only moves when the call succeeded and the list was read again.
      onchange: e => { e.currentTarget.checked = on; request(row.name, toggle.action); },
    }),
    h('span', { className: 'form-check-label small text-secondary' }, on ? `enabled · ${row.start}` : 'disabled'));
}

// The Actions cell: Start, Stop and Restart as icon buttons, or the reason there are none. All buttons are disabled while a call runs.
function actionCell(row) {
  if (!row.installed) return muted('no init script');
  if (row.protected) return muted('boot sequence');
  const tone = { start: 'success', stop: 'danger', restart: 'secondary' };
  return h('div', { className: 'svc-actions btn-list flex-nowrap' }, actionsFor(row).filter(a => tone[a.action]).map(a =>
    h('button', {
      type: 'button', className: `btn btn-icon btn-sm btn-ghost-${tone[a.action]}`, id: `svc-${row.name}-${a.action}`,
      disabled: a.disabled || Boolean(state.busy), title: `${LABELS[a.action]} ${row.name}`, ariaLabel: `${LABELS[a.action]} ${row.name}`,
      onclick: () => request(row.name, a.action),
    }, icon(ACTION_ICONS[a.action], 18))));
}

// The Listening cell: one outline badge per protocol and port the service's processes listen on. A port that is only open on
// loopback is dimmed, and the tooltip names the addresses.
function portsCell(row) {
  if (!row.ports.length) return muted('–');
  const SCOPE = { all: 'every address', local: 'this router only (loopback)', some: 'specific addresses' };
  return h('div', { className: 'd-flex flex-wrap gap-1' }, row.ports.map(p =>
    h('span', { className: `svc-port ${p.scope} badge badge-outline text-secondary font-monospace${p.scope === 'local' ? ' opacity-50' : ''}`, title: `${p.proto.toUpperCase()} port ${p.port}, listening on ${SCOPE[p.scope]}: ${p.addresses.join(', ')}` }, `${p.proto}/${p.port}`)));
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
  const item = (mark, text) => h('div', { className: 'd-flex align-items-baseline gap-2' }, h('span', { className: 'text-nowrap' }, mark), h('span', {}, text));
  return h('div', { className: 'svc-legend card-footer text-secondary small' }, h('div', { className: 'row g-2' },
    h('div', { className: 'col-lg-4' }, item(status('green', 'running'), 'procd reports every instance running.')),
    h('div', { className: 'col-lg-4' }, item(status('yellow', 'idle'), 'procd knows the service but nothing runs.')),
    h('div', { className: 'col-lg-4' }, item(status('secondary', 'no instance'), 'procd does not list it: stopped, a one-shot service (such as firewall or network) or not managed by procd.')),
    h('div', { className: 'col-12' }, h('b', {}, 'Listening: '), 'the TCP and UDP ports the service\'s processes have open (UDP ports the kernel picked for outgoing queries are left out); a dimmed port is open on loopback only.')));
}

// The tabs above the table: how many services each view holds, the open one marked.
function viewTabs(rows) {
  return h('div', { className: 'btn-group btn-group-sm', role: 'group', ariaLabel: 'Which services to list' }, VIEWS.map(([key, label, keep]) =>
    h('button', {
      type: 'button', className: `btn btn-outline-secondary${state.view === key ? ' active' : ''}`, ariaPressed: String(state.view === key),
      onclick: () => { state.view = key; shell.rerender(); },
    }, label, h('span', { className: 'badge bg-secondary-lt ms-2' }, String(rows.filter(keep).length)))));
}

// The services table in a card of its own: the header with the tabs, the table, and the legend.
function servicesCard(all, shown, writable) {
  const cols = ['Service', 'State', 'Start at boot', 'PID', 'Listening', writable ? 'Actions' : null].filter(Boolean);
  return h('div', { className: 'card overflow-hidden' },
    cardHead({ iconName: 'hdd-stack', title: 'Services', subtitle: `${fmtNum(shown.length)} of ${fmtNum(all.length)}`, end: viewTabs(all) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover svc-table' },
      h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))),
      h('tbody', {}, shown.length
        ? shown.map(r => row(r, writable))
        : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, 'Nothing to show'))))),
    legend());
}
export default {
  interval: 5000,
  isPaused: () => state.paused,
  load,

  // The filter box and Pause stay in the page header and the top row across redraws (the Refresh button is the shell's).
  controls({ rerender, reload }) {
    clearTimeout(detachedRefresh);
    shell.rerender = rerender;
    shell.reload = reload;
    return { nodes: [searchControl(state, 'q', rerender, 'Filter services…'), pauseControl(state)] };
  },

  // The stat cards, the confirmation and outcome notes, then the table. Without the plugin, or without permission to
  // call `control`, the table is read-only and a note says why.
  view(data, rerender) {
    shell.rerender = rerender;
    const rows = buildRows(data.list, data.procd);
    const sum = summarize(rows);
    const writable = data.list != null && can('flab.services', 'control');
    return [
      data.list == null ? alert('info', 'info-circle', null, 'The services plugin is not installed on the router, so services can only be listed.') : null,
      data.list != null && !writable ? alert('info', 'info-circle', null, 'This login is not allowed to start or stop services, so the buttons are hidden.') : null,
      confirmNote(),
      outcomeNote(),
      statCards(
        statCard('Running', fmtNum(sum.running), 'procd services with every instance up', { iconName: 'check-circle', tone: 'success' }),
        statCard('Not running', fmtNum(sum.notRunning), 'idle, or no procd instance', { iconName: 'hourglass-split', tone: 'secondary' }),
        statCard('Init scripts', fmtNum(sum.scripts), `${fmtNum(sum.enabled)} start at boot`, { iconName: 'power', tone: 'primary' })),
      servicesCard(rows, filterRows(rows, state.q).filter(VIEWS.find(([key]) => key === state.view)[2]), writable),
    ].filter(Boolean);
  },
};
