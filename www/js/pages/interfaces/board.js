// The network board: four lanes of compact cards, left to right, with curved connectors between the cards that are connected.
//
//   Ports and radios (physical)  ->  Devices (bridges, VLANs)  ->  Interfaces (protocol and addresses)  ->  Firewall zones and services
//
// The lanes and their edges come from boardmodel.js. A click on a card asks the page to open it in the drawer (onOpen); hovering a card, or
// opening one, highlights everything connected to it (the cards it is built on and the cards built on it) and dims the rest, which works even
// where the connectors are not drawn (narrow screens stack the lanes). The connectors are an SVG laid over the lanes, drawn after layout and
// again whenever the board or a lane changes size. Every card wraps its text: nothing may overlap its neighbours at any width.
// Tabler only: the lanes are grid columns (stacked below the xl breakpoint, where the connectors are not drawn), the cards are Tabler cards, the
// highlighting is done with utility classes (the `nb-*` classes stay as hooks for the tests), the connectors take their colour from `text-*` classes
// and the menu of the Device header is a Tabler dropdown.
import { h, onActivate, svgEl } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { BAND_LABEL, badge, button, trend } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { fmtLine } from '../../core/format.js';
import { fmtSpeed, newErrors, newFlaps, traffic } from '../network/util.js';
import { related } from './boardmodel.js';
import { poolText } from './panelmodel.js';
import { stateBadge as netifdBadge } from './controls.js';

// The layout classes the cards share: a row of icon, name and badges that wraps, and the small grey lines under it.
const LINE = 'nb-line d-flex flex-wrap align-items-center gap-1 column-gap-2';
const SUB = 'text-secondary small text-break nb-sub';

// An unknown band is shown as it comes, a missing one as ''.
const bandText = band => BAND_LABEL[band] ?? band ?? '';

// What a firewall policy means in words.
const POLICY = { ACCEPT: 'accepted', REJECT: 'rejected', DROP: 'dropped' };

//#region Cards

// The state badge of an item that can be new, removed, up, down or not running.
function stateBadge(item) {
  if (item.removed) return badge(t('to be removed'), 'danger');
  if (item.isNew) return badge(t('new'), 'info', 'Not saved yet');
  if (item.kind === 'interface') return netifdBadge(item.running ? item : null);
  if (item.up === true) return badge(t('up'), 'success');
  if (item.up === false) return badge(t('down'), 'danger');
  return badge(t('not present'), '', 'The router has no device of this name at the moment');
}

// The card of a port: the Ethernet icon (green with a link), name, speed and the position on the board (LAN or WAN), a mark when it has device settings,
// and its hardware under them.
function portCard(item) {
  const s = item.settings;
  return [
    h('div', { className: LINE },
      h('span', { className: `nb-pico d-inline-flex flex-shrink-0 ${item.up ? 'text-success' : 'text-secondary opacity-75'}`, title: item.up ? t('Link up') : t('No link') }, icon('ethernet', 14)), h('strong', { className: 'nb-name text-break' }, item.name),
      h('span', { className: 'text-secondary small' }, item.up ? (item.speed ? fmtSpeed(item.speed) : t('link')) : t('no link')),
      item.role ? h('span', { className: 'text-secondary small' }, item.role.toUpperCase()) : null,
      s ? badge(s.removed ? t('settings removed') : s.isNew ? t('new settings') : t('settings'), s.removed ? 'danger' : 'info', 'This port has device settings (MTU, MAC address, speed, flow control)') : null),
    ...(item.hw ?? []).map(line => h('div', { className: `${SUB} nb-hw` }, line)),
    item.up ? liveLine(item, item.devName) : null,
  ];
}

// The chip of a Wi-Fi or mesh interface inside its radio: a small card that links to the Wi-Fi radios page, where it is configured.
function wifiChip(item) {
  const href = '#radios';
  const what = [item.kind === 'mesh' ? 'mesh' : item.mode, item.mlo ? `MLO ${item.radio}` : null, item.ssid && item.ssid !== item.name ? item.name : null].filter(Boolean).join(' · ');
  const title = [item.radio ? t('{name} on {radio}', { name: item.name, radio: item.radio }) : t('{name} on a radio', { name: item.name }), item.enabled === false ? t('disabled') : null, t('opens the Wi-Fi radios page')].filter(Boolean).join(' · ');
  return h('a', { className: 'nb-chip nb-card card card-sm bg-surface-secondary', href, title },
    h('div', { className: 'card-body p-2 d-flex align-items-start gap-2' },
      h('span', { className: `status-dot flex-shrink-0 mt-1 ${item.up ? 'status-green' : 'status-secondary'}` }),
      h('span', { className: 'd-flex flex-column text-break' }, h('strong', {}, item.ssid ?? item.name),
        h('span', { className: 'text-secondary small' }, what), item.enabled === false ? badge(t('disabled')) : null)));
}

// The card of a radio, a container of its wireless interfaces: the Wi-Fi icon (green when it is up), name, band and state, its hardware, and under them the
// chips of the interfaces on it. `chips` are those nodes.
function radioCard(item, chips) {
  const state = !item.enabled ? badge(t('disabled')) : item.up ? null : badge(t('down'), 'danger');
  return [
    h('div', { className: LINE },
      h('span', { className: `nb-pico d-inline-flex flex-shrink-0 ${item.up && item.enabled ? 'text-success' : 'text-secondary opacity-75'}`, title: item.up ? t('Radio up') : t('Radio down') }, icon('wifi', 14)), h('strong', { className: 'nb-name text-break' }, item.name),
      item.band ? h('span', { className: 'text-secondary small' }, bandText(item.band)) : null, item.phy ? h('span', { className: 'text-secondary small' }, item.phy) : null, state),
    ...(item.hw ?? []).map(line => h('div', { className: `${SUB} nb-hw` }, line)),
    h('div', { className: 'nb-radio-ifs vstack gap-2 mt-2' }, chips.length ? chips : h('div', { className: 'text-secondary small' }, t('no interface configured'))),
  ];
}

// The tinted round icon that starts the header of an interface, device or zone card; its colour is the state of the item.
const ico = (name, tone) => h('span', { className: `avatar avatar-xs flex-shrink-0 bg-${tone}-lt text-${tone}` }, icon(name, 14));
const tone = item => (item.removed ? 'danger' : item.isNew ? 'info' : item.kind === 'interface' ? (item.running ? (item.up ? 'success' : item.pending ? 'warning' : 'danger') : 'secondary') : item.up === true ? 'success' : item.up === false ? 'danger' : 'secondary');

// The live line of a card whose device carries traffic: the rate in each direction with a small trend of the two together, and a mark for the link changes and
// errors seen since the page was opened. `name` is the device (an interface card uses the device netifd runs it on); nothing until the rates are known.
function liveLine(item, name) {
  if (!name) return null;
  const { rx = [], tx = [], rxNow, txNow } = traffic(name);
  const flaps = item.runtime ? newFlaps(item.runtime) : 0;
  const errors = item.runtime ? newErrors(item.runtime) : 0;
  if (rxNow == null && txNow == null && !flaps && !errors) return null;
  const total = rx.map((v, i) => v + (tx[i] ?? 0));
  return h('div', { className: 'nb-rate d-flex flex-wrap align-items-center gap-1 column-gap-2 text-secondary small mt-1' },
    h('span', { className: 'text-nowrap' }, icon('arrow-down', 12), ' ', fmtLine(rxNow), '  ', icon('arrow-up', 12), ' ', fmtLine(txNow)),
    flaps ? badge(tn('+{n} flap', '+{n} flaps', flaps), 'warning', 'The link went down and up since this page was opened') : null,
    errors ? badge(tn('{n} error', '{n} errors', errors), 'danger', 'Errors counted on the device since this page was opened') : null,
    total.length >= 3 ? h('span', { className: 'ms-auto', style: 'width: 4.5rem' }, trend(total, { min: 0, height: '1.25rem', label: t('Traffic of {name}', { name }) })) : null);
}

// The card of a device: icon, name, type, state and a line saying what it is.
function deviceCard(item) {
  const type = item.type === 'bridge' ? t('bridge') : item.type === 'vlan' ? `VLAN ${item.vid || '?'}` : item.type === 'unknown' ? t('device') : (item.sectionType === 'plain' ? t('settings') : item.sectionType ?? t('device'));
  const line = item.type === 'bridge'
    ? [tn('{n} port', '{n} ports', item.members.length), item.stp ? 'STP' : null, item.vlanFiltering ? t('VLAN filtering') : null].filter(Boolean).join(' · ')
    : item.type === 'vlan' ? t('VLAN {vid} on {parent}', { vid: item.vid || '?', parent: item.parent || '?' })
      : item.type === 'unknown' ? t('The router does not describe this device') : item.settingsOnly ? (item.name ? t('settings of {name}', { name: item.name }) : t('settings of a device')) : t('{type} device', { type: item.sectionType });
  return [
    h('div', { className: LINE }, ico(item.type === 'bridge' ? 'diagram-2' : 'ethernet', tone(item)),
      h('strong', { className: 'nb-name text-break' }, item.name || (item.type === 'bridge' ? t('New bridge') : item.type === 'vlan' ? t('New VLAN device') : t('New device'))), badge(type, 'info'), stateBadge(item)),
    h('div', { className: SUB }, line),
    item.up ? liveLine(item, item.devName) : null,
  ];
}

// An address, a gateway or a list of them as text that may break after a colon (an IPv6 address) and, as a last resort, anywhere; the prefix length
// stays attached to the last group.
const breakable = text => String(text).split(/(?<=:)/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]));

// The addresses block of an interface card: addresses, gateway and DNS, then the routes netifd installed for it and the IPv6 prefixes (the last two in `nb-details`, which
// the compact density leaves out).
function addressLines(item) {
  const all = [...item.v4, ...item.v6];
  const dnsText = item.dns.join(', ');
  const line = (label, v) => h('div', { className: SUB }, `${label} `, h('span', { className: 'font-monospace text-break' }, breakable(v)));
  const more = [...item.routes.map(r => [t('route'), r]), ...item.prefixes.map(p => [t('prefix'), p])];
  return [
    all.length ? h('div', { className: 'mt-1' }, all.map(a => h('div', { className: 'font-monospace small text-break' }, breakable(a)))) : null,
    item.gateway ? line(t('gateway'), item.gateway) : null,
    dnsText ? line('DNS', dnsText) : null,
    more.length ? h('div', { className: 'nb-details vstack' }, more.map(([k, v]) => line(k, v))) : null,
  ];
}

// The card of an interface: name, protocol and state, what it sits on, its protocol device, addresses.
function interfaceCard(item) {
  return [
    h('div', { className: LINE }, ico('diagram-3', tone(item)), h('strong', { className: 'nb-name text-break' }, item.name),
      badge(t(item.protoText), 'info'), stateBadge(item), item.noProto ? badge(t('no protocol'), 'warning', 'netifd ignores all settings of an interface without a protocol and its device stays down') : null),
    item.deviceText ? h('div', { className: SUB }, item.deviceText) : h('div', { className: SUB }, item.protoDevice ? t('no device below it') : t('no device')),
    item.protoDevice ? h('div', { className: 'nb-proto d-flex flex-wrap align-items-center gap-1 column-gap-2 small mt-1' }, h('span', { className: 'badge badge-outline font-monospace text-break' }, item.protoDevice.name),
      h('span', { className: 'text-secondary' }, item.protoDevice.label ? (item.protoDevice.shared ? t('{label} (shared)', { label: t(item.protoDevice.label) }) : t(item.protoDevice.label)) : item.protoDevice.shared ? t('shared') : t('protocol device'))) : null,
    item.up ? liveLine(item, item.live?.l3_device ?? item.live?.device) : null,
    addressLines(item),
  ];
}

// The card of a firewall zone: its policies in words, NAT, the zones it may forward to and its networks with the services they run.
function zoneCard(item) {
  const z = item.zone;
  const nets = item.networks.map(n => {
    const d = item.services[n];
    const chips = d ? [
      d.v4 && d.v4 !== 'disabled' ? badge(`DHCP${poolText(d) ? ` ${poolText(d)}` : ''}`, '', d.leasetime ? t('DHCPv4 {mode}, lease {time}', { mode: d.v4, time: d.leasetime }) : `DHCPv4 ${d.v4}`) : null,
      d.v6 && d.v6 !== 'disabled' ? badge(`DHCPv6 ${d.v6}`) : null,
      d.ra && d.ra !== 'disabled' ? badge(`RA ${d.ra}`) : null,
    ] : [];
    return h('div', { className: 'd-flex flex-wrap align-items-center gap-1 column-gap-2' }, h('span', { className: 'font-monospace small text-break' }, n), h('span', { className: 'badge-list' }, chips));
  });
  return [
    h('div', { className: LINE }, ico('shield-check', 'primary'), h('strong', { className: 'nb-name text-break' }, item.name),
      z ? badge(z.input === 'ACCEPT' ? t('open to the router') : t('closed to the router'), z.input === 'ACCEPT' ? 'success' : 'info') : null, z?.masq ? badge('NAT', 'info', 'Masquerading: the zone\'s traffic leaves with the router\'s address') : null),
    z ? h('div', { className: SUB }, t('to the router {input} · from it {output} · between its networks {forward}', { input: t(POLICY[z.input] ?? z.input), output: t(POLICY[z.output] ?? z.output), forward: t(POLICY[z.forward] ?? z.forward) })) : h('div', { className: SUB }, t('These interfaces are in no firewall zone.')),
    z ? h('div', { className: SUB }, z.forwards?.length ? t('may forward to {zones}', { zones: z.forwards.join(', ') }) : t('forwards to no other zone')) : null,
    h('div', { className: 'nb-nets vstack gap-2 mt-2' }, nets),
  ];
}

//#endregion

// A menu button: a Tabler dropdown that shows `entries` ([{ label, hint, onclick }]) under the button; it closes after a choice, on a click elsewhere and
// on Escape (Bootstrap's dropdown handles all three, and marks the Escape as handled so the drawer stays open).
function menuButton(label, iconName, entries, disabled) {
  const toggle = h('button', { type: 'button', className: 'btn btn-sm btn-outline-secondary dropdown-toggle', disabled }, icon(iconName), t(label));
  toggle.setAttribute('data-bs-toggle', 'dropdown');
  toggle.setAttribute('aria-expanded', 'false');
  const list = h('div', { className: 'nb-menu dropdown-menu dropdown-menu-end', style: 'min-width: 17rem' });
  for (const e of entries) {
    list.append(h('button', { type: 'button', className: 'nb-menu-item dropdown-item text-wrap', onclick: e.onclick },
      h('div', {}, h('strong', {}, t(e.label)), h('span', { className: 'd-block text-secondary small' }, t(e.hint)))));
  }
  return h('div', { className: 'nb-menu-wrap dropdown' }, toggle, list);
}

// The header of a lane: its title, one line saying what it holds, and an optional action.
const laneHead = (title, sub, action) => h('div', { className: 'nb-lane-head d-flex align-items-start justify-content-between gap-2' },
  h('div', { className: 'flex-fill text-break' }, h('h2', { className: 'h3 mb-0' }, t(title)), h('div', { className: 'text-secondary small' }, t(sub))), action ? h('div', { className: 'flex-shrink-0' }, action) : null);

// An empty lane says so.
const none = text => h('div', { className: 'text-secondary small py-2' }, t(text));

// The classes of the connectors: the colour (`text-*`, drawn as currentColor) and how bright they are. A connector of the highlighted chain is
// primary and full; with a chain highlighted the others step back; a zone connector is fainter than the rest.
const edgeClass = (kind, hl, focused) => (hl ? 'nb-hl text-primary' : `text-secondary ${focused ? 'opacity-25' : kind === 'zone' ? 'opacity-50' : 'opacity-75'}`);

// Builds the board node. `opts`: board (boardmodel.js), selected (the id of the open item or null), onOpen(item), and for an editable page
// `actions` { canEdit, addDevice(kind), addNetwork() }, and `view` { text, problems, compact }: what to show (see applyView). The node has a `select(id)` method that changes the selection
// without a redraw and a `setView(view)` method that changes what is shown.
export function boardView({ board, selected = null, onOpen, actions = null, view: initialView = {} }) {
  const els = new Map();
  let view = { text: '', problems: false, compact: false, ...initialView };
  let chosen = selected;
  let hovered = null;
  // Opens a card: an interface, a device or a zone in the drawer, a port or a radio on the page of that hardware.
  const open = item => { if (item.kind === 'port') location.hash = '#network'; else if (item.kind === 'radio') location.hash = '#radios'; else onOpen(item); };

  // Makes a card of `item` with `kids`; a click or Enter opens it (unless it is a link or a control inside the card). A card that holds other cards (a radio)
  // takes the focus only for itself, not for what is inside it. A new item has Tabler's dashed card; a removed one is struck through and faded.
  const card = (item, kind, ...kids) => {
    const el = h('div', { className: `nb-card nb-${kind}${item.removed ? ' nb-removed' : ''}${item.isNew ? ' nb-new card-dashed' : ''} card card-sm cursor-pointer`, ...(kind === 'interface' || kind === 'device' || kind === 'zone' ? {} : { tabIndex: 0, role: 'button' }) },
      h('div', { className: `card-body p-2${item.removed ? ' opacity-75' : ''}` }, kids));
    if (item.removed) el.querySelector('.nb-name')?.classList.add('text-decoration-line-through');
    // A card that opens in the drawer says so with a button at the end of its header: the gear for the settings of what can be edited, the info icon for a summary only.
    if (kind === 'interface' || kind === 'device' || kind === 'zone') {
      const settings = Boolean(actions?.canEdit) && kind !== 'zone';
      const name = item.name || t('this item');
      const label = settings ? t('Settings of {name}', { name }) : t('Details of {name}', { name });
      const opener = h('button', { type: 'button', className: 'btn btn-sm btn-icon btn-ghost-secondary ms-auto flex-shrink-0', title: label, onclick: () => onOpen(item) }, icon(settings ? 'gear' : 'info-circle', 16));
      opener.setAttribute('aria-label', label);
      el.querySelector('.nb-line')?.append(opener);
    }
    const own = e => kind !== 'radio' || e.target === el;
    el.dataset.id = item.id;
    if (item.kind === 'port') el.title = t('Opens the Ethernet ports page');
    else if (item.kind === 'radio') el.title = t('Opens the Wi-Fi radios page');
    els.set(item.id, el);
    el.addEventListener('click', e => { if (!e.target.closest('a, button, input')) open(item); });
    el.addEventListener('keydown', onActivate(() => open(item)));
    el.addEventListener('mouseenter', () => { hovered = item.id; paint(); });
    el.addEventListener('mouseleave', () => { hovered = null; paint(); });
    el.addEventListener('focusin', e => { if (own(e)) { hovered = item.id; paint(); } });
    el.addEventListener('focusout', e => { if (own(e)) { hovered = null; paint(); } });
    return el;
  };
  // A chip (Wi-Fi) is a link: it takes part in the highlighting like a card. Leaving it for its radio highlights the radio again.
  // A multi-link interface has a chip in each of its radios: the further ones are `mirrors`, highlighted and connected like the first.
  const mirrors = [];
  const chip = (item, parent = null) => {
    const el = wifiChip(item);
    el.dataset.id = item.id;
    if (els.has(item.id)) mirrors.push([item.id, el]); else els.set(item.id, el);
    el.addEventListener('mouseenter', () => { hovered = item.id; paint(); });
    el.addEventListener('mouseleave', () => { hovered = parent; paint(); });
    return el;
  };
  // Every element of an item: its card, and the further chips of a multi-link interface.
  const elsOf = id => [els.get(id), ...mirrors.filter(([m]) => m === id).map(([, el]) => el)].filter(Boolean);
  // The chips of the radio group `g`, by name.
  const radioChips = g => [...g.items, ...(g.shared ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map(i => chip(i, g.radio.id));

  // A lane: a column of the board (the four stack below the xl breakpoint). The outer lanes have no padding on the board's edge.
  const lane = (name, edge, head, body) => h('section', { className: `nb-lane nb-lane-${name} col-12 col-xl-3 d-flex flex-column gap-3${edge}` }, head, h('div', { className: 'vstack gap-2' }, body));

  // Lane 1: the Ethernet ports, then the radios, each a container of its Wi-Fi interfaces.
  const groups = board.lanes.ports.map(g => (g.radio
    ? h('div', { className: 'nb-group vstack gap-2' }, card(g.radio, 'radio', radioCard(g.radio, radioChips(g))))
    : h('div', { className: 'nb-group vstack gap-2' },
      h('div', { className: 'd-flex flex-wrap align-items-baseline gap-1 column-gap-2' }, h('strong', {}, t(g.title)), g.band ? h('span', { className: 'text-secondary small' }, bandText(g.band)) : null,
        g.up === false ? h('span', { className: 'text-secondary small' }, t('down')) : null, g.enabled === false ? badge(t('disabled')) : null),
      g.items.map(i => (i.kind === 'port' ? card(i, 'port', portCard(i)) : chip(i))))));
  const lanePorts = lane('ports', ' ps-xl-0', laneHead(t('Ports and radios'), t('Network devices: Ethernet ports and Wi-Fi')), groups.length ? groups : none(t('No ports reported.')));

  // Lane 2: bridge and VLAN devices.
  const deviceAction = actions ? menuButton(t('Device'), 'plus-lg', [
    { label: t('Bridge'), hint: t('Joins ports into one Layer 2 network.'), onclick: () => actions.addDevice('bridge') },
    { label: t('VLAN device'), hint: t('The frames of one VLAN tag of a port or bridge.'), onclick: () => actions.addDevice('8021q') },
  ], !actions.canEdit) : null;
  const laneDevices = lane('devices', '', laneHead(t('Devices'), t('Bridge and VLAN devices carry frames'), deviceAction),
    board.lanes.devices.length ? board.lanes.devices.map(d => card(d, 'device', deviceCard(d))) : none(t('No bridge or VLAN devices: an interface can sit on a port directly.')));

  // Lane 3: interfaces.
  const netAction = actions ? button(t('Network'), 'plus-lg', () => actions.addNetwork(), 'btn-outline-secondary', { disabled: !actions.canEdit }) : null;
  const laneInterfaces = lane('interfaces', '', laneHead(t('Interfaces'), t('IP configuration: a protocol and addresses on one device'), netAction),
    board.lanes.interfaces.length ? board.lanes.interfaces.map(i => card(i, 'interface', interfaceCard(i))) : none(t('No interfaces.')));

  // Lane 4: zones and services (read only).
  const laneZones = lane('zones', ' pe-xl-0', laneHead(t('Zones and services'), t('Firewall zones, DHCP and router advertisements (read only)'),
    h('div', { className: 'd-flex gap-2 small' }, h('a', { href: '#firewall' }, t('Firewall')), h('a', { href: '#dhcp' }, 'DHCP'))),
  board.lanes.zones.length ? board.lanes.zones.map(z => card(z, 'zone', zoneCard(z))) : none(t('No firewall zones.')));

  // The lanes are the columns of a row without outer margins; the gap between them is where the connectors run.
  const lanes = h('div', { className: 'row mx-0 gx-0 gx-xl-5 gy-4 position-relative z-1' }, lanePorts, laneDevices, laneInterfaces, laneZones);
  const svg = svgEl('svg', { class: 'nb-svg d-none d-xl-block position-absolute top-0 start-0 pe-none', style: 'overflow: visible', 'aria-hidden': 'true' });
  const root = h('div', { className: 'nb position-relative' }, svg, lanes);

  // Marks the cards and connectors related to the hovered (else the selected) item, and dims the others: related and selected cards get the primary border
  // (the selected one also its tint), unrelated ones fade while a chain is highlighted (not the chips of a radio that fades as a whole).
  function paint() {
    const focus = hovered ?? chosen;
    const rel = focus && els.has(focus) ? related(board, focus) : null;
    root.classList.toggle('nb-focus', Boolean(rel));
    // A radio is related when it or one of its interfaces is.
    const isRel = id => Boolean(rel?.ids.has(id) || board.items.get(id)?.children?.some(c => rel?.ids.has(c)));
    for (const [id, el] of [...els, ...mirrors]) {
      const item = board.items.get(id);
      const on = isRel(id), sel = id === chosen;
      const parent = el.parentElement.closest('.nb-card')?.dataset.id;
      el.classList.toggle('nb-rel', on);
      el.classList.toggle('nb-self', id === focus);
      el.classList.toggle('nb-sel', sel);
      el.classList.remove('border-primary', 'border-info', 'border-danger');
      el.classList.add(...[on || sel ? 'border-primary' : item?.removed ? 'border-danger' : item?.isNew ? 'border-info' : null].filter(Boolean));
      el.classList.toggle('bg-primary-lt', sel);
      el.classList.toggle('opacity-50', Boolean(rel) && !on && !(parent && !isRel(parent)));
    }
    for (const p of svg.querySelectorAll('[data-edge]')) {
      const hl = Boolean(rel?.edges.has(p.dataset.edge));
      p.setAttribute('class', `${p.tagName === 'path' ? 'nb-edge' : 'nb-end'} nb-edge-${p.dataset.kind} ${edgeClass(p.dataset.kind, hl, Boolean(rel))}`);
      if (p.tagName === 'path') p.setAttribute('stroke-width', hl ? '2.5' : '1.5');
    }
  }

  // A point of a card's edge, relative to the board: the middle of its right or left side.
  const anchor = (el, side, box) => {
    const r = el.getBoundingClientRect();
    return [(side === 'right' ? r.right : r.left) - box.left, r.top + r.height / 2 - box.top];
  };
  // Draws every connector: a curve from the right side of the card on the left to the left side of the other; two cards of one lane (an interface on
  // another interface's device) are joined by a curve that bulges into the gap on their left.
  function draw() {
    if (!root.isConnected) return false;
    svg.replaceChildren();
    if (getComputedStyle(svg).display === 'none') return true;
    const box = root.getBoundingClientRect();
    svg.setAttribute('width', String(box.width));
    svg.setAttribute('height', String(box.height));
    for (const e of board.edges) for (const a of elsOf(e.from)) for (const b of elsOf(e.to)) {
      if (a.closest('.d-none') || b.closest('.d-none')) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      let d, p1, p2;
      if (rb.left > ra.right - 4) {
        p1 = anchor(a, 'right', box);
        p2 = anchor(b, 'left', box);
        const dx = Math.max(18, (p2[0] - p1[0]) / 2);
        d = `M${p1[0]},${p1[1]} C${p1[0] + dx},${p1[1]} ${p2[0] - dx},${p2[1]} ${p2[0]},${p2[1]}`;
      } else {
        p1 = anchor(a, 'left', box);
        p2 = anchor(b, 'left', box);
        const bulge = 26;
        d = `M${p1[0]},${p1[1]} C${p1[0] - bulge},${p1[1]} ${p2[0] - bulge},${p2[1]} ${p2[0]},${p2[1]}`;
      }
      const dashed = e.kind === 'rides' || e.kind === 'tunlink' ? { 'stroke-dasharray': '5 4' } : {};
      const mark = { 'data-edge': e.id, 'data-kind': e.kind };
      svg.append(svgEl('path', { d, fill: 'none', stroke: 'currentColor', ...dashed, ...mark }),
        svgEl('circle', { cx: p1[0], cy: p1[1], r: 3, fill: 'currentColor', ...mark }), svgEl('circle', { cx: p2[0], cy: p2[1], r: 3, fill: 'currentColor', ...mark }));
    }
    paint();
    return true;
  }

  let queued = false;
  // Draws once per frame however many size changes arrive.
  const schedule = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; draw(); }); };
  let seen = false;
  const observer = new ResizeObserver(() => {
    if (root.isConnected) seen = true;
    else if (seen) { observer.disconnect(); return; }
    schedule();
  });
  observer.observe(root);
  for (const lane of lanes.children) observer.observe(lane);
  document.fonts?.ready.then(schedule);
  schedule();
  paint();

  // A thing that is wrong now: an interface or device that is down or has no protocol, a radio or wireless interface that is enabled but not up.
  const isProblem = item => (item.kind === 'interface' ? Boolean(item.noProto) || (!item.isNew && !item.removed && !(item.running && item.up))
    : item.kind === 'device' ? item.up === false
      : item.kind === 'radio' ? Boolean(item.enabled) && !item.up
        : item.kind === 'wifi' || item.kind === 'mesh' ? item.enabled !== false && !item.up : false);
  // The parts of a card that only the detailed view shows.
  const DETAIL = '.nb-hw, .nb-details, .nb-proto, .nb-nets, .nb-rate';

  // Shows what the view asks for: with a filter text or "problems only", the cards that match and the cards connected to them (so a chain stays whole), the others hidden;
  // in the compact density the hardware lines, the routes and prefixes, the protocol devices and the zone's networks are left out. The connectors follow the visible cards.
  function applyView() {
    const text = view.text.trim().toLowerCase();
    let shown = null;
    if (text || view.problems) {
      shown = new Set();
      for (const [id, el] of els) {
        const item = board.items.get(id);
        if (!item || el.classList.contains('nb-chip')) continue;
        if ((!text || el.textContent.toLowerCase().includes(text)) && (!view.problems || isProblem(item))) for (const r of related(board, id).ids) shown.add(r);
        if (item.children?.some(c => { const child = board.items.get(c); return child && (!text || els.get(c)?.textContent.toLowerCase().includes(text)) && (!view.problems || isProblem(child)); })) shown.add(id);
      }
    }
    for (const [id, el] of els) if (!el.classList.contains('nb-chip')) el.classList.toggle('d-none', Boolean(shown) && !shown.has(id));
    for (const g of root.querySelectorAll('.nb-group')) g.classList.toggle('d-none', Boolean(shown) && !g.querySelector('.nb-card:not(.d-none)'));
    for (const el of root.querySelectorAll(DETAIL)) el.classList.toggle('d-none', view.compact);
    root.querySelector('.nb-empty')?.remove();
    if (shown && !shown.size) lanes.before(h('div', { className: 'nb-empty text-secondary py-3' }, t('Nothing on the board matches.')));
    schedule();
  }
  applyView();

  // Changes what is shown (the filter text, problems only, the compact density) without redrawing the board.
  root.setView = next => { view = { ...view, ...next }; applyView(); };

  // Changes the open item (null for none): highlights its chain without redrawing the board.
  root.select = id => { chosen = id; paint(); };
  return root;
}
