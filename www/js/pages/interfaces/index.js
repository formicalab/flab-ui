// Devices and Interfaces page (route #interfaces): the network board. How the network is built on one screen. The page has three views, chosen by the tabs
// in the command bar: the board (below), the VLAN tables of the bridges and switches (vlans.js, edited by its own editor, vlanpage.js) and the connected devices
// (connected/index.js). The ports and the radios are not edited here: their cards link to the Ethernet ports and the Wi-Fi radios pages, which read and change that hardware.
//
//   Ports and radios  ->  Devices (bridges, VLANs)  ->  Interfaces (protocol, addresses)  ->  Firewall zones and services
//
// boardmodel.js resolves the lanes and the connections between their cards from the flab.network devices, netifd's interface dump, the radios
// and the editor's draft; board.js draws them. A click on an interface, a device or a zone opens it in the drawer (core/drawer.js) on the right, with the
// editing panel from panels.js or a read-only recap (a firewall zone); a click on a port or a radio goes to its hardware page. Everything is edited through
// one shared draft (editor.js): the review banner in the command bar lists the changes and "Save and apply" applies them with the rollback countdown. The
// page redraws on every poll and after every edit; the open panel is rebuilt each time and keeps its scroll position and focus. Polling is paused
// while a panel for an editable item is open, so the form is never replaced under the user's hands.
import { h } from '../../core/dom.js';
import { statCard, statCards, healthBanner, button, muted, rollbackBadge, spinner } from '../../core/ui.js';
import { icon } from '../../core/icons.js';
import { ubus, optional } from '../../core/ubus.js';
import { pauseControl, searchControl, tabsControl } from '../../core/controls.js';
import { t, tn } from '../../core/i18n.js';
import { openDrawer } from '../../core/drawer.js';
import { focusedInput, restoreFocus } from '../../core/focus.js';
import { bridgeFindings } from '../network/util.js';
import { loadWired } from '../network/shared.js';
import { connected, takeJump } from '../connected/index.js';
import { buildBoard, editSource } from './boardmodel.js';
import { boardView } from './board.js';
import { livePanel, zonePanel } from './livepanel.js';
import { editContext, editNotes, editor, loadNetworkEdit, onJump, safetyNote } from './editor.js';
import { APPLY_SECONDS, addDevice } from './model.js';
import * as panels from './panels.js';
import { wizardOpen } from './wizard.js';
import { vlan } from './vlanpage.js';
import { vlanView } from './vlans.js';

// Module-level so the Pause button state, the chosen view and the open panel survive the redraw on every poll. `tab` is the view ('board', 'vlans' or 'connected'),
// `open` is the id of the open board item (or 'globals'), `handle` the drawer, `editable` whether the open panel holds a form, `view` what the board shows
// (the filter text, problems only, the compact density).
const state = { tab: 'board', paused: false, open: null, handle: null, editable: false, view: { text: '', problems: false, compact: false } };

// The views, as the tabs offer them.
const TABS = [['board', 'Board'], ['vlans', 'VLANs'], ['connected', 'Connected devices']];

// The tab strip of the command bar.
let tabs = null;
// What the current view was built from, for the handlers of the board and the drawer.
const cur = { board: null, ctx: null, data: null, node: null };

// The stat cards over the logical interfaces, devices and radios: five in one row.
function summary(board) {
  const s = board.stats;
  const down = s.interfaces - s.interfacesUp;
  const devices = s.bridges + s.vlans + s.protocolDevices;
  const cards = statCards(
    statCard(t('Interfaces up'), `${s.interfacesUp} / ${s.interfaces}`, down ? t('{n} down or pending', { n: down }) : t('all configured interfaces'), { iconName: 'diagram-3', tone: down ? 'warning' : 'success', valueClass: down ? 'text-warning' : 'text-success' }),
    statCard(t('Ports linked'), `${s.portsUp} / ${s.ports}`, s.ports ? t('{n} without a link', { n: s.ports - s.portsUp }) : t('no Ethernet port'), { iconName: 'ethernet', tone: 'azure' }),
    statCard(t('Devices'), devices, t('{bridges} · {vlans} VLAN · {protocols} protocol', { bridges: tn('{n} bridge', '{n} bridges', s.bridges), vlans: s.vlans, protocols: s.protocolDevices }), { iconName: 'diagram-2', tone: 'primary' }),
    statCard(t('Tunnels'), s.tunnels, s.tunnels ? t('interfaces with no port or bridge') : t('none'), { iconName: 'shield-lock', tone: 'purple' }),
    statCard('Wi-Fi', `${s.radiosUp} / ${s.radios}`, tn('radios up · {n} interface', 'radios up · {n} interfaces', s.wireless), { iconName: 'wifi', tone: 'teal' }));
  // Five cards share one row from the extra-large breakpoint (statCards leaves that to six or more).
  cards.classList.remove('row-cols-xxl-6');
  cards.classList.add('row-cols-xl-5');
  return cards;
}

// The icon of the drawer for an item.
const drawerIcon = item => icon(item?.kind === 'zone' ? 'shield-check' : item?.kind === 'interface' ? 'diagram-3' : item?.kind === 'device' && item.type === 'bridge' ? 'diagram-2' : item?.kind === 'device' ? 'ethernet' : 'gear', 20);

// The panel for the open item: { title, subtitle, body, footer, form, icon } (`form` is true when the panel holds editing controls), or null.
function panelFor(id) {
  const { board, ctx, data } = cur;
  if (id === 'globals') {
    const p = ctx ? panels.globalsPanel(ctx) : { title: t('Network-wide settings'), subtitle: t('Not available'), body: h('div', { className: 'vstack gap-3' }, muted(t('This router does not offer the global network options to this login.'))), footer: [] };
    return { ...p, form: Boolean(ctx), icon: icon('gear', 20) };
  }
  const item = board.items.get(id);
  // Wi-Fi interfaces, ports and radios have no drawer: their cards link to the page that edits them.
  if (!item || item.kind === 'wifi' || item.kind === 'mesh' || item.kind === 'port' || item.kind === 'radio') return null;
  let p = null;
  if (ctx && item.kind === 'interface' && item.section && ctx.draft.ifaces[item.section]) p = panels.interfacePanel(ctx, item.section);
  else if (ctx && item.kind === 'device' && item.type !== 'unknown') p = panels.devicePanel(ctx, item.section ? { id: item.section } : { name: item.name });
  const form = Boolean(p);
  p ??= item.kind === 'zone' ? zonePanel(item) : livePanel(item, data);
  return { ...p, form, icon: drawerIcon(item) };
}

// Shows the panel of the open item in the drawer: opens the drawer, or rebuilds the content of the open one keeping its scroll position and focus.
// `before` is the focus position of the previous view. A vanished item (saved, discarded, removed) closes the drawer.
function renderDrawer(before = null) {
  if (!state.open) return closeDrawer();
  const panel = panelFor(state.open);
  if (!panel) return closeDrawer();
  state.editable = panel.form && Boolean(cur.ctx?.canEdit);
  if (state.handle?.isOpen()) {
    state.handle.setTitle(panel.title, panel.subtitle);
    state.handle.setBody(panel.body);
    state.handle.setFooter(panel.footer);
  } else {
    const handle = openDrawer({
      title: panel.title, subtitle: panel.subtitle, icon: panel.icon, body: panel.body, footer: panel.footer,
      // Closing by any way forgets the open item and the highlight.
      onClose: () => { if (state.handle === handle) { state.handle = null; state.open = null; state.editable = false; cur.node?.select(null); } },
    });
    state.handle = handle;
  }
  if (before && cur.ctx) restoreFocus(before, cur.ctx.inputs);
}

// Closes the drawer, if open.
function closeDrawer() {
  const handle = state.handle;
  state.open = null;
  state.editable = false;
  state.handle = null;
  handle?.close();
  cur.node?.select(null);
}

// Opens the item `id` (a board item or 'globals') in the drawer and highlights its chain.
function openItem(id) {
  state.open = id;
  cur.node?.select(id === 'globals' ? null : id);
  renderDrawer();
}

// The editing actions of the board headers.
function actionsOf(ctx) {
  return {
    canEdit: ctx.canEdit,
    // Adds a device of a kind to the draft and opens it.
    addDevice(kind) {
      const id = addDevice(ctx.base, ctx.draft, kind);
      state.open = `dev:${id}`;
      ctx.touched();
      ctx.redraw();
    },
    // Opens the wizard; what it adds to the draft is shown on the board at once, and its last page offers to open the new interface in the drawer.
    addNetwork() {
      panels.openWizard(ctx, () => { ctx.touched(); ctx.redraw(); }, done => { if (done?.iface) openItem(`if:${done.iface}`); });
    },
  };
}

// The board node for a board model: a click opens the item in the drawer; the header actions exist when there is an editor.
const makeNode = (board, ctx) => boardView({ board, selected: state.open === 'globals' ? null : state.open, onOpen: item => openItem(item.id), actions: ctx ? actionsOf(ctx) : null, view: state.view });

// Rebuilds the board from the draft as it is now, in place, after an edit in the open panel (a typed name, a chosen device, a ticked port), so
// the cards and connectors follow the form at once; the panel itself is not touched.
function refreshBoard() {
  const { ctx, data, node } = cur;
  if (!ctx || !node?.isConnected) return;
  const board = buildBoard(data, editSource(ctx.base, ctx.draft));
  const next = makeNode(board, ctx);
  node.replaceWith(next);
  Object.assign(cur, { board, node: next });
}

// The VLANs view: one section per bridge that has a VLAN table and per swconfig switch (who carries which VLAN, tagged or untagged, and each port's PVID), and the
// editor behind each card's button. A router with no bridge or switch that uses VLANs says so.
const vlansView = (data, rerender) => vlanView(data.net, vlan.view(data, rerender));

// The review's Show button: the interface or device a change or an error is about opens in the drawer, the network-wide options as well (keys `if:<id>…`, `dev:<id>…`, `gl:…`).
onJump(key => {
  const [kind, id] = key.split(':');
  if (state.tab !== 'board') return;
  if (kind === 'gl') openItem('globals');
  else if (kind === 'if' || kind === 'dev') openItem(`${kind}:${id}`);
});

// The line over the board, with the tools at its right: a filter box and "Problems only". They change what the board shows in place (board.js setView), so typing in
// the box redraws nothing else.
function boardTools() {
  const set = patch => { Object.assign(state.view, patch); cur.node?.setView(state.view); };
  const filter = searchControl(state.view, 'text', () => cur.node?.setView(state.view), t('Filter: a name, an address, a zone…'),
    { inputCls: 'nb-filter', ariaLabel: t('Filter the board'), style: 'width: 20rem; max-width: 100%' });
  const problems = h('input', { className: 'form-check-input', type: 'checkbox', checked: state.view.problems, onchange: e => set({ problems: e.target.checked }) });
  return h('div', { className: 'nb-toolbar d-flex flex-wrap align-items-center justify-content-between gap-2' },
    h('div', { className: 'nb-legend text-secondary' }, t('Click an interface, a device or a zone to open it; a port or a radio opens its own page. Hover a card to follow what it is connected to.')),
    h('div', { className: 'd-flex flex-wrap align-items-center gap-3' },
      filter,
      h('label', { className: 'form-check form-switch mb-0 text-nowrap' }, problems, h('span', { className: 'form-check-label' }, t('Problems only')))));
}

// The board's controls in the command bar, at the right: the density of the cards (a drop-down) and the network-wide settings (the cogwheel). They show on the board only;
// `boardBar.settings` is hidden for a login or router without the editable config.
const boardBar = { node: null, settings: null };
// Builds them anew, keeping in `boardBar` the nodes whose visibility is changed later; returns the group for the command bar.
function boardControls() {
  const density = h('select', { className: 'form-select w-auto nb-density', title: t('Card density') },
    [['detailed', 'Detailed'], ['compact', 'Compact']].map(([value, label]) => h('option', { value }, t(label))));
  density.setAttribute('aria-label', t('Card density'));
  density.value = state.view.compact ? 'compact' : 'detailed';
  density.onchange = () => { state.view.compact = density.value === 'compact'; cur.node?.setView(state.view); };
  boardBar.settings = button('', 'gear', () => openItem('globals'), 'btn-outline-secondary btn-icon nb-settings',
    { title: t('Network-wide settings: the ULA prefix, packet steering and other options that apply to the whole network configuration'), ariaLabel: t('Network-wide settings') });
  boardBar.settings.hidden = true;
  boardBar.node = h('span', { className: 'gap-2 align-items-center', style: 'display: none' }, rollbackBadge(APPLY_SECONDS), density, boardBar.settings);
  return boardBar.node;
}

export default {
  interval: 10000,
  // Board: no polling over unsaved edits, a focused control of the form, a save in progress, an open panel with a form or an open wizard (it adds to the
  // draft it was opened on, which a poll would replace).
  isPaused: () => state.paused || (state.tab === 'connected' ? connected.isPaused() : state.tab === 'vlans' ? vlan.paused() : state.editable || wizardOpen() || document.activeElement?.classList.contains('nb-filter') || editor.paused('.ne-form')),

  // The data of the chosen view. The flab.radio and flab.mesh calls of the board are optional: without them the page works with the wired layers only, and
  // bridges show no mesh peers; so is the editable config. The data says which view it is for, so a redraw between a tab click and its load shows nothing stale.
  load: async () => {
    if (state.tab === 'connected') return { tab: 'connected', ...(await connected.load()) };
    // The VLAN tables read the editable config only while their editor is open (it holds secrets elsewhere), so this view needs no more than the wired data.
    if (state.tab === 'vlans') return { tab: 'vlans', ...(await vlan.load(await loadWired())) };
    const [data, hw, mesh] = await Promise.all([loadNetworkEdit(), optional(ubus('flab.radio', 'status')), optional(ubus('flab.mesh', 'status'))]);
    return { tab: 'board', ...data, radios: hw?.radios ?? [], mesh };
  },

  controls({ rerender, reload }) {
    closeDrawer();
    // A link from the Wi-Fi radios page opens the Connected devices view.
    if (takeJump()) state.tab = 'connected';
    tabs = tabsControl(state, 'tab', () => { closeDrawer(); reload(); });
    tabs.setOptions(TABS);
    connected.attach(rerender);
    connected.bindReload(reload);
    return {
      nodes: [tabs.node, boardControls(), pauseControl(state), editor.attach(reload), vlan.attach(reload)],
      // The density and the network-wide settings show on the board only; the Connected devices view keeps its filter in its own content.
      update: data => {
        boardBar.node.style.display = data.tab === 'board' ? 'flex' : 'none';
        if (data.tab === 'connected') connected.update(data);
      },
    };
  },

  // The connected devices, the VLAN tables; or the board: stat cards, the findings banner, the line with the filter, the board and, beside it, the drawer of the open item.
  view(data, rerender) {
    if (data.tab !== state.tab) return [h('div', { className: 'text-center text-secondary p-5' }, spinner(t('Loading view…')))];
    if (state.tab === 'connected') return connected.view(data, rerender);
    if (state.tab === 'vlans') return vlansView(data, rerender);
    const before = focusedInput(state.handle, cur.ctx?.inputs ?? {});
    const ctx = editContext(data, rerender);
    if (ctx) ctx.goView = view => tabs?.go(view);
    const board = buildBoard(data, ctx ? editSource(ctx.base, ctx.draft) : null);
    const node = makeNode(board, ctx);
    Object.assign(cur, { board, ctx, data, node });
    boardBar.settings.hidden = !ctx;
    // The wizard asks for the page's latest context when it finishes (a redraw makes a new one).
    if (ctx) ctx.current = () => cur.ctx ?? ctx;
    ctx?.refresh(refreshBoard);
    const page = [
      summary(board),
      healthBanner([...board.findings, ...bridgeFindings(data.net)], t('All interfaces are up.')),
      ...editNotes(data),
      boardTools(),
      node,
      ctx ? safetyNote() : null,
    ];
    // The panel is rebuilt from the new draft (it registers its controls in ctx.inputs), then the errors are marked on them.
    renderDrawer(before);
    ctx?.sync();
    return page;
  },
};