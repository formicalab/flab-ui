// Physical ports: a drawing of the front panel, then one table with a row per port (jack icon, link, traffic with a graph, errors, bridge, hardware, and the buttons). A port's Settings button
// opens the side panel (core/drawer.js, Tabler's offcanvas) with its device settings form. Ports are whatever the backend discovered; nothing is hard-coded,
// and nothing is assumed about how they are wired. Exports portsPanel (the card and the panel, redrawn on every poll) and settingsFormOpen. Tabler's components
// only (card, table, avatar, badges, buttons, Tabler sparklines); the `port-*`, `neg` and `cpu-link` classes are hooks for the tests.
import { h, svgEl } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { alert, badge, button, cardHead, muted, trend } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { fmtBytes, fmtLine, fmtNum } from '../../core/format.js';
import { fmtSpeed, traffic, newFlaps, newErrors, acknowledge, changeFindings, errorsOf, dropsOf, hwLines, hwSummary, jackOrder, switchLine, STP_ROLE, stpKind } from './util.js';
import { diagnosticsPanel } from './diagnostics.js';
import { cableButton, cablePanel, canTest, hooks } from './cable.js';
import { canRestart, restartButton } from './restart.js';
import { section } from '../interfaces/panelparts.js';
import { portSettings } from '../interfaces/panels.js';
import { openDrawer } from '../../core/drawer.js';
import { focusedInput, restoreFocus } from '../../core/focus.js';

// Ports whose error breakdown is open, and the port whose settings are open in the side panel: kept here so they survive the redraw on every poll.
const expanded = new Set();
const panel = { name: null, handle: null };

// Whether the port settings can be offered (the router gives the network config to this login: the table has Settings buttons) and the editing context of the
// page (interfaces/editor.js editContext), which exists only while a form is open or edits are pending. Set by portsPanel before the table is built.
let settingsAvailable = false;
let settingsCtx = null;
// Whether the config holds a device section for a port name (a function the page hands over).
let settingsHas = () => false;

// Whether a settings form is open: the page then needs the editing context.
export const settingsFormOpen = () => panel.name != null;

// What the link negotiated, shown in the Link column under the speed: badges for what is not the normal case (a forced speed, a downshift) and for what is switched on
// (pause frames, EEE), then the speed limits of both ends. Whether auto-negotiation is configured is the port's Settings; a port that negotiates normally and uses
// neither says nothing more. Only meaningful while the link is up; a swconfig port reports neither autonegotiation nor the speeds of the ends, so only what it does
// report is shown.
function negotiation(p) {
  if (!p.carrier) return null;
  const flow = p.flow ?? [];
  const limits = p.max_speed != null ? t('max {speed} · partner {partner}', { speed: fmtSpeed(p.max_speed), partner: fmtSpeed(p.partner_max) }) : null;
  const badges = [
    p.autoneg === false ? badge(t('forced'), 'warning', 'The speed and duplex are set, not negotiated') : null,
    p.downshifted ? badge(t('downshifted from {speed}', { speed: fmtSpeed(Math.min(p.max_speed, p.partner_max)) }), 'warning', 'Both ends can do better than the negotiated speed') : null,
    flow.length ? badge(t('pause {flow}', { flow: flow.join('/') }), 'info', 'Pause frames are in use on this link: with rx the port honors them, with tx it sends them.') : null,
    p.eee?.enabled ? badge(p.eee.active ? t('EEE active') : t('EEE enabled'), p.eee.active ? 'info' : '',
      'Energy-Efficient Ethernet: the link sleeps between frames. "Enabled" means it is on but not in use now. Turn it off if it causes dropped frames or latency.') : null,
  ].filter(Boolean);
  return badges.length || limits ? h('div', { className: 'neg text-wrap', style: 'min-width: 8rem; max-width: 12rem' }, badges.length ? h('div', { className: 'd-flex flex-wrap gap-1' }, badges) : null, limits ? h('div', { className: 'text-secondary small' }, limits) : null) : null;
}

// Errors and drops with a button that opens the breakdown row below (only when the backend has one).
function errorsCell(p) {
  const errs = errorsOf(p), drops = dropsOf(p);
  if (!errs && !drops) return badge(t('clean'), 'success');
  const open = expanded.has(p.name);
  return h('div', {},
    h('div', { className: 'd-flex flex-wrap gap-1' },
      errs ? badge(tn('{n} error', '{n} errors', errs, { n: fmtNum(errs) }), newErrors(p) ? 'danger' : 'warning') : null,
      drops ? badge(tn('{n} drop', '{n} drops', drops, { n: fmtNum(drops) }), '') : null),
    p.diagnostics ? h('div', { className: 'mt-1' }, button(open ? t('Hide details') : t('Details'), open ? 'chevron-up' : 'chevron-down', () => {
      if (expanded.has(p.name)) expanded.delete(p.name); else expanded.add(p.name);
      rerender();
    }, 'btn-outline-secondary diag-btn')) : null);
}

// The Link column: link state and speed, what the link negotiated (see negotiation), how often the link changed state (and how many times since the page
// was opened) and an alarm badge when the optical module raises one.
function linkCell(p) {
  const alarms = p.sfp?.alarms ?? [];
  const neg = negotiation(p);
  return h('div', {},
    p.carrier
      ? h('div', { className: 'd-flex align-items-center gap-2', title: t('Link up') }, h('span', { className: 'status-dot status-green' }), h('strong', {}, `${fmtSpeed(p.speed)} ${p.duplex ?? ''}`))
      : badge(p.up ? t('no link') : t('disabled'), ''),
    neg,
    p.carrier_changes != null ? h('div', { className: 'text-secondary small' }, tn('{n} link change', '{n} link changes', p.carrier_changes, { n: fmtNum(p.carrier_changes) })) : null,
    newFlaps(p) ? badge(t('+{n} now', { n: newFlaps(p) }), 'warning') : null,
    alarms.length ? badge(t('optical alarm'), 'danger', alarms.join(', ')) : null);
}

// The jack icon's color state: 'down' without carrier, 'warn' when downshifted, flapping/erroring since the page was opened or the
// optical module raises an alarm, else 'up'.
function portState(p) {
  if (!p.carrier) return 'down';
  return p.downshifted || newFlaps(p) || newErrors(p) || p.sfp?.alarms?.length ? 'warn' : 'up';
}

// Tabler's colors of the jack icon's avatar for each state.
const JACK = { up: 'bg-success-lt', warn: 'bg-warning-lt', down: 'bg-secondary-lt' };

// The role under a port's name: LAN or WAN from the board, or what a switch's CPU link is (the SoC MAC that only feeds a switch).
function roleOf(p) {
  if (p.board?.role) return p.board.role.toUpperCase();
  return p.role === 'conduit' ? t('CPU link') : null;
}

// The Port column: the jack icon (green up, amber warning, gray no link), the name, its LAN/WAN role, and its MAC.
function portCell(p) {
  const title = [`${p.name} · ${p.mac ?? ''}`, p.carrier ? t('Link {speed} {duplex}', { speed: fmtSpeed(p.speed), duplex: p.duplex ?? '' }) : t('No link')].join('\n');
  const role = roleOf(p);
  const state = portState(p);
  return h('td', {},
    h('div', { className: 'port-id d-flex align-items-center gap-2 text-nowrap' },
      h('span', { className: `port-ic ${state} avatar avatar-sm rounded ${JACK[state]}`, title }, icon('ethernet', 20)),
      h('div', {},
        h('div', {}, h('strong', {}, p.name), role ? h('span', { className: 'port-role ms-2 small fw-semibold text-secondary' }, role) : null,
          p.sfp?.present ? [' ', badge('SFP', p.sfp.alarms?.length ? 'danger' : 'info', [p.sfp.vendor, p.sfp.part].filter(Boolean).join(' '))] : null),
        h('div', { className: 'text-secondary small font-monospace' }, p.mac ?? ''))));
}

// One direction of a port's live rate: the arrow and the rate, and a Tabler sparkline of the recent rates once there are enough samples. Each
// direction has its own scale.
const rateLine = (arrow, now, values, cls, graph) => h('div', { className: 'd-flex align-items-center gap-2' },
  h('span', { className: 'text-nowrap' }, icon(arrow, 12), fmtLine(now)),
  graph ? h('span', { className: 'd-inline-block', style: 'width: 4.5rem' }, trend(values, { cls, height: '1.25rem' })) : null);

// The Throughput column: the live rate in each direction with a graph of the recent rates, and the totals. A port without counters of its
// own (a swconfig port) says so instead of drawing an empty graph.
function throughputCell(p) {
  const rate = traffic(p.name);
  const counted = p.stats?.rx_bytes != null;
  const graph = rate.rx.length >= 3 || rate.tx.length >= 3;
  return h('td', { className: 'port-rate num text-nowrap' },
    p.carrier && counted
      ? h('div', {}, rateLine('arrow-down', rate.rxNow, rate.rx, 'text-primary', graph), rateLine('arrow-up', rate.txNow, rate.tx, 'text-success', graph), graph ? null : h('div', { className: 'text-secondary small' }, t('measuring…')))
      : h('div', { className: 'text-secondary' }, p.carrier ? t('no counters') : '–'),
    counted ? h('div', { className: 'text-secondary small' }, t('total ↓ {rx} ↑ {tx}', { rx: fmtBytes(p.stats.rx_bytes), tx: fmtBytes(p.stats.tx_bytes) })) : null);
}

// The Bridge and VLANs column: the bridge a port belongs to with its spanning-tree state and role and the MAC addresses learned on it (or "not bridged"), then
// the VLAN devices on the port with their state. The VLAN tables are on the VLANs tab of Devices and Interfaces.
function bridgeCell(p) {
  const vlans = p.vlans ?? [];
  return h('div', {},
    p.bridge
      ? h('div', {}, h('div', { className: 'badge-list' }, badge(p.bridge, 'info'), p.brport ? badge(t(p.brport.state_name), stpKind(p.brport.state_name)) : null),
        p.brport?.role ? h('div', { className: 'text-secondary small' }, `${t(STP_ROLE[p.brport.role])} · ${t('cost {cost}', { cost: p.brport.path_cost })}`) : null,
        p.macs != null ? h('div', { className: 'text-secondary small' }, tn('{n} MAC learned', '{n} MACs learned', p.macs, { n: fmtNum(p.macs) })) : null)
      : muted(t('not bridged')),
    vlans.length ? h('div', { className: 'badge-list mt-1' }, vlans.map(v => badge(`${v.name} (${v.vid})`, v.up ? 'success' : 'danger'))) : null);
}

// The facts about a port's hardware as { lines, words }: the lines are the PHY (carrying the switch port when the PHY is the switch's own), the switch or SoC MAC when that
// is another chip, the optical module and what it reads; the words are the driver, its bus and the medium.
function hwFacts(p) {
  const hw = p.hardware;
  const optics = hwLines(p).find(([k]) => k === t('Optics'))?.[1];
  return { lines: [...hwSummary(p), optics].filter(Boolean), words: [hw?.driver, hw?.bus, hw?.media === 'MII' ? t('internal link') : hw?.media].filter(Boolean) };
}

// What three or more ports have in common (the SoC MAC, driver, bus and medium of the board's own ports) is said once above the table, not on every row.
let commonHw = [];

// Sets commonHw: the lines and words that at least three ports have, in the order they first appear.
function findCommon(ports) {
  const count = new Map();
  for (const p of ports) { const f = hwFacts(p); for (const fact of new Set([...f.lines, ...f.words])) count.set(fact, (count.get(fact) ?? 0) + 1); }
  commonHw = [...count].filter(([, n]) => n >= 3).map(([fact]) => fact);
}

// The Hardware column: what is particular to the port (see hwFacts; what ports share is above the table). The full detail (the PHY's ID and bus address) is the tooltip.
function hardwareCell(p) {
  const f = hwFacts(p);
  const lines = [...f.lines.filter(fact => !commonHw.includes(fact)), f.words.filter(fact => !commonHw.includes(fact)).join(' · ')].filter(Boolean);
  return h('td', { title: hwLines(p).map(([k, v]) => `${k}: ${v}`).join('\n') },
    lines.length ? h('div', { className: 'port-hw small', style: 'min-width: 11rem; max-width: 16rem' }, lines.map((line, i) => h('div', { className: i ? 'text-secondary' : '' }, line))) : muted('–'));
}

// Opens the side panel for a port, or closes it when it is already the open one. The settings form is built only while the panel is open, because it needs
// the editing context, which the page makes only then; opening or closing it redraws the page.
function toggleDetails(p) {
  if (panel.name === p.name) { const handle = panel.handle; panel.name = null; panel.handle = null; handle?.close(); } else panel.name = p.name;
  rerender();
}

// Whether a port has device settings to edit: the config can be edited and the port is not the internal link to a switch.
const editable = p => settingsAvailable && p.role !== 'conduit';

// Whether a port has a side panel: settings, an action or a warning to acknowledge.
const hasPanel = p => editable(p) || canTest(p) || canRestart(p) || changeFindings(p).length > 0;

// The button of a port's row that opens the side panel: a cogwheel ("Settings", with a dot when the config holds a device section for the port) or, for a port without
// settings, the tools of its actions. Its icon says a panel opens at the side, and the open port's button is filled.
function actionsCell(p) {
  const cell = content => h('td', { className: 'text-end position-sticky end-0 bg-surface' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, content));
  if (!hasPanel(p)) return cell(null);
  const open = panel.name === p.name;
  const set = editable(p) && settingsHas(p.name);
  const title = !editable(p) ? t('Actions for {name}', { name: p.name })
    : set ? t('Settings of {name}: the config holds a device section for this port', { name: p.name }) : t('Settings of {name}: the defaults', { name: p.name });
  const toggle = button('', editable(p) ? 'gear' : 'tools', () => toggleDetails(p), `btn-icon port-set-btn ${open ? 'btn-primary' : set ? 'btn-ghost-primary' : 'btn-ghost-secondary'}`, { title, ariaLabel: title });
  toggle.setAttribute('aria-expanded', String(open));
  return cell(toggle);
}

// The actions of a port, in one place: what changed since the page was opened with the button that acknowledges it, the cable test with its result and the restart. Null
// when there are none.
function actionsSection(p) {
  const warnings = changeFindings(p);
  const actions = [cableButton(p), restartButton(p)].filter(Boolean);
  const result = cablePanel(p);
  if (!warnings.length && !actions.length && !result) return null;
  return section(null, t('Actions'), null,
    warnings.length ? alert('warning', 'exclamation-triangle', null, warnings.map(w => h('div', {}, w.text)),
      button(t('Acknowledge'), 'check2', () => { acknowledge(p); rerender(); }, 'btn-outline-secondary ack-btn', { title: t('Clear the warning: link changes and errors count again from now') })) : null,
    actions.length ? h('div', { className: 'btn-list' }, actions) : null,
    result);
}

// What the side panel shows for a port: its actions, then its device settings form.
function panelBody(p) {
  const body = h('div', { className: 'vstack gap-4' }, actionsSection(p),
    editable(p) ? (settingsCtx ? portSettings(settingsCtx, p.name) : muted(t('Loading the settings…'))) : null);
  body.setAttribute('data-port', p.name);
  return body;
}

// Shows the open port in the side panel: opens it, or rebuilds the content of the open one keeping the focus. A port that vanished closes it.
function syncPanel(net) {
  const p = panel.name ? net.ports.find(x => x.name === panel.name && hasPanel(x)) : null;
  if (!p) {
    const handle = panel.handle;
    panel.handle = null;
    panel.name = null;
    handle?.close();
    return;
  }
  const before = panel.handle?.isOpen() ? focusedInput(panel.handle, settingsCtx?.inputs ?? {}) : null;
  const title = `${p.name}${roleOf(p) ? ` · ${roleOf(p)}` : ''}`;
  if (panel.handle?.isOpen()) {
    panel.handle.setTitle(title);
    panel.handle.setBody(panelBody(p));
  } else {
    const handle = openDrawer({
      title, icon: icon('ethernet', 20), body: panelBody(p),
      // Closing by any way (the button, Escape, a route change) forgets the port and unmarks the row.
      onClose: () => { if (panel.handle === handle) { panel.handle = null; panel.name = null; rerender(); } },
    });
    panel.handle = handle;
  }
  if (before && settingsCtx) restoreFocus(before, settingsCtx.inputs);
}

// The table row(s) of one port: the port itself, plus the breakdown row while its Details are open.
function row(p) {
  const main = h('tr', { id: `port-row-${p.name}`, className: panel.name === p.name ? 'table-active' : '',
    // A click on the row opens the side panel like its button does; the buttons and links inside it keep their own meaning.
    ...(hasPanel(p) ? { style: 'cursor: pointer', onclick: e => { if (!e.target.closest('button, a, input, select, textarea')) toggleDetails(p); } } : {}) },
    portCell(p),
    h('td', {}, linkCell(p)),
    throughputCell(p),
    h('td', { className: 'text-nowrap' }, errorsCell(p)),
    h('td', {}, bridgeCell(p)),
    hardwareCell(p),
    actionsCell(p));
  const rows = [main];
  if (p.diagnostics && expanded.has(p.name)) rows.push(h('tr', { className: 'diag-row' }, h('td', { colSpan: COLS, className: 'p-0 bg-surface-secondary' }, diagnosticsPanel(p))));
  return rows;
}

// A jack as seen on the case: the RJ45 socket (or the SFP cage) with its link LED.
function jack(p, cage) {
  const state = portState(p);
  const tone = { up: 'green', warn: 'yellow', down: 'secondary' }[state];
  const led = svgEl('circle', { cx: 9, cy: 8, r: 3.5, style: `fill: var(--tblr-${state === 'down' ? 'border-color' : tone})` });
  const hole = cage
    ? svgEl('rect', { x: 8, y: 16, width: 40, height: 18, rx: 2 })
    : svgEl('path', { d: 'M10 15 H46 V31 H38 V36 H18 V31 H10 Z' });
  hole.setAttribute('style', state === 'down' ? 'fill: var(--tblr-border-color)' : `fill: var(--tblr-${tone}); opacity: .75`);
  return svgEl('svg', { viewBox: '0 0 56 42', width: 56, height: 42, 'aria-hidden': 'true' },
    svgEl('rect', { x: 1, y: 1, width: 54, height: 40, rx: 6, style: 'fill: var(--tblr-bg-surface); stroke: var(--tblr-border-color); stroke-width: 1.5' }),
    led, hole);
}

// The ports drawn in the order of the case; a jack opens the port's side panel, or else shows its row.
function frontPanel(ports) {
  return h('div', { className: 'port-front d-flex flex-wrap justify-content-center gap-3 px-3 py-3 border-bottom bg-surface-secondary' }, ports.map(p => {
    const speed = p.carrier ? fmtSpeed(p.speed) : t('no link');
    const role = roleOf(p);
    return h('button', {
      type: 'button', className: `btn btn-ghost-secondary flex-column px-2 py-1 ${panel.name === p.name ? 'active' : ''}`,
      title: `${p.name}${role ? ` · ${role}` : ''} · ${speed}`, ariaLabel: `${p.name}: ${speed}`,
      onclick: () => (hasPanel(p) ? toggleDetails(p) : document.getElementById(`port-row-${p.name}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })),
    }, jack(p, Boolean(p.sfp)),
    h('span', { className: 'fw-semibold text-body small' }, p.name, role ? h('span', { className: 'text-secondary ms-1 fw-normal' }, role) : null),
    h('span', { className: `small ${p.carrier ? 'text-body' : 'text-secondary'}` }, speed));
  }));
}

// Column headings of the ports table; the breakdown row spans all of them.
const HEAD = ['Port', 'Link', 'Throughput', 'Errors / drops', 'Bridge and VLANs', 'Hardware', ''];
const COLS = HEAD.length;

// Redraw callback handed in by the page (portsPanel); the Details buttons call it. Module-level because errorsCell
// is created fresh on every redraw.
let rerender = () => {};

// The "Ports" card: under the header one line per switch (its user ports, CPU ports and the state of its link to the SoC), then one
// row per port. The rows follow the order the board lists its ports (usually the order on the case) with each switch's ports kept
// together; the SoC MACs that only feed a switch (its conduits) come last. Nothing is assumed about how the ports are wired.
function details(net) {
  const ordered = jackOrder(net);
  const rest = net.ports.filter(p => !ordered.includes(p));
  const lines = (net.switches ?? []).filter(sw => sw.ports.length).map(sw => switchLine(net, sw));
  findCommon(net.ports);
  return h('div', { className: 'card' },
    cardHead({ iconName: 'ethernet', title: t('Ports'), subtitle: rest.length ? tn('The last row is the internal CPU link to the switch, not a port.', 'The last rows are the internal CPU links to the switch, not a port.', rest.length) : null }),
    h('div', {},
      ordered.length ? frontPanel(ordered) : null,
      lines.length || commonHw.length ? h('div', { className: 'px-3 py-2 border-bottom' }, lines.map(l => h('div', { className: `cpu-link small ${l.busy ? 'text-danger' : 'text-secondary'}` }, l.text)),
        commonHw.length ? h('div', { className: 'small text-secondary' }, t('Shared by several ports: {list}', { list: commonHw.join(' · ') })) : null) : null,
      h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover port-table' },
        h('thead', {}, h('tr', {}, HEAD.map((c, i) => h('th', i === HEAD.length - 1 ? { className: 'position-sticky end-0 bg-surface' } : {}, c ? t(c) : '')))),
        h('tbody', {}, ordered.length || rest.length
          ? [...ordered, ...rest].flatMap(row)
          : h('tr', {}, h('td', { colSpan: COLS, className: 'text-secondary' }, t('No Ethernet ports were reported.'))))))));
}

// `redraw` repaints the page from cached data (used by the Details and cable-test buttons); `settings` is { available, ctx, has } for the port settings panel.
export function portsPanel(net, redraw, settings) {
  rerender = redraw;
  hooks.rerender = redraw;
  settingsAvailable = Boolean(settings?.available);
  settingsCtx = settings?.ctx ?? null;
  settingsHas = settings?.has ?? (() => false);
  // A port that vanished must not leave a stale open panel behind.
  for (const name of expanded) if (!net.ports.some(p => p.name === name)) expanded.delete(name);
  const page = [details(net)];
  // After the table: the form registers its controls in the editing context while it is built.
  syncPanel(net);
  return page;
}
