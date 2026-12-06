// The Connected devices view of Devices and Interfaces: every device that is connected now, Wi-Fi clients and Ethernet devices, in one Tabler table to read at a glance (the
// device, its addresses, what it is connected through, the link, the security of a Wi-Fi client, how long and how much) and a side panel (Tabler's offcanvas, core/drawer.js) with the
// details of the one you open (all its addresses, the link in numbers, what its Wi-Fi security means in words) and what you can do with it (send it away, ask it to move to another
// radio). A MAC learned on a wired port can be behind an attached unmanaged switch, so the UI says "through port". Data comes from flab.network and flab.wifi. This module is
// not a page of its own: pages/interfaces/index.js hosts it (its load, view, command-bar nodes and pause rule).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError, can, ubus, optional } from '../../core/ubus.js';
import { openDialog } from '../../core/modal.js';
import { openDrawer } from '../../core/drawer.js';
import { alert, badge, button, card, datagrid, datagridItem, emptyState, muted, statCard, statCards, GRADE_KIND, SECURITY_KIND } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { searchControl, selectControl } from '../../core/controls.js';
import { fmtBytes, fmtDur, fmtRate, ipNum } from '../../core/format.js';
import { openTool, toolboxAvailable } from '../index.js';

//#region Signal

// Badge color for a client's signal strength in dBm: >= -50 strong, >= -70 usable, below that weak.
const SIGNAL_KIND = s => s == null ? '' : s >= -50 ? 'success' : s >= -70 ? 'warning' : 'danger';
// The bars and the words use their own, finer steps (excellent / good / fair / weak): the usual rule of thumb for Wi-Fi RSSI.
const signalBars = s => s == null ? 0 : s >= -50 ? 4 : s >= -65 ? 3 : s >= -75 ? 2 : s >= -85 ? 1 : 0;
const signalLabel = s => s == null ? 'Signal unavailable' : s >= -50 ? 'Excellent' : s >= -65 ? 'Good' : s >= -75 ? 'Fair' : s >= -85 ? 'Weak' : 'Very weak';
// Four bars of growing height, lit up to the signal level in the color of its strength, and the value in dBm.
const signalMeter = signal => {
  const count = signalBars(signal);
  const kind = SIGNAL_KIND(signal);
  const text = `${signalLabel(signal)}${signal == null ? '' : `, ${signal} dBm`}`;
  return h('span', { className: `d-inline-flex align-items-center gap-2 text-nowrap ${kind ? `text-${kind}` : 'text-secondary'}`, title: text, ariaLabel: text },
    h('span', { className: 'd-inline-flex align-items-end gap-1', ariaHidden: 'true' },
      [1, 2, 3, 4].map(level => h('i', { className: `d-block rounded-1 ${level <= count ? `bg-${kind || 'secondary'}` : 'bg-secondary-lt'}`, style: `width: 3px; height: ${1 + 3 * level}px` }))),
    signal == null ? 'N/A' : `${signal} dBm`);
};

//#endregion

//#region State and jumps

// Filter text, what is shown ('all', 'wired', 'wifi' or a radio name), one network of a radio (`iface`, its interface name, from a link on the Wi-Fi radios page) and the table
// sort: module-level so they survive the redraw on every poll. `panel` is the device whose details are open (its key) with the drawer's handle.
const state = { q: '', radio: 'all', iface: null, sort: { key: 'name', dir: 1 } };
const panel = { key: null, handle: null };

// A jump from another page (the Wi-Fi radios page's client counts): the view shows one radio, or one network of it. `jumped` tells the page of the views to open this one, once.
let jumped = false;
function showClientsOf(radio, iface = null) {
  state.radio = radio ?? 'all';
  state.iface = iface;
  state.q = '';
  jumped = true;
}
export const takeJump = () => { const was = jumped; jumped = false; return was; };

// The link that opens the Connected devices view for a radio or one of its networks; `label` is what it shows (a badge or text).
export function clientsLink(radio, iface, label, cls = '', title = 'Show these devices in Devices and Interfaces') {
  return h('a', { href: '#interfaces', className: cls, title, onclick: () => showClientsOf(radio, iface) }, label);
}

// The page's reload and redraw functions, handed over by the host, and the outcome of the last disconnect or move, shown above the table until dismissed.
let reloadPage = () => {};
let redraw = () => {};
let outcome = null;

//#endregion

//#region Devices

// Every connected device as one list: { kind: 'wifi' | 'wired', key, name, ... }. A Wi-Fi client carries its radio and its network (`iface`); mesh points and their peers are on the
// Wi-Fi radios page.
function devicesOf(data) {
  const out = [];
  for (const r of data.clients?.radios ?? [])
    for (const i of r.interfaces.filter(x => x.mode !== 'mesh'))
      for (const c of i.clients) out.push({ ...c, kind: 'wifi', key: `wifi:${c.mac}`, radio: r, iface: i });
  for (const w of data.wired?.clients ?? []) out.push({ ...w, kind: 'wired', key: `wired:${w.mac}` });
  for (const d of out) { d.name = d.hostname || 'Unknown device'; d.ipv6_prefixes ??= []; }
  return out;
}

// Whether a device is shown: the filter text (every word must match one of its fields) and what the selector and a jump limit the view to.
function shown(d) {
  if (state.iface && d.iface?.ifname !== state.iface) return false;
  if (state.radio === 'wired' && d.kind !== 'wired') return false;
  if (state.radio === 'wifi' && d.kind !== 'wifi') return false;
  if (!['all', 'wired', 'wifi'].includes(state.radio) && d.radio?.name !== state.radio) return false;
  if (!state.q) return true;
  const hay = [d.name, d.mac, d.ipv4, ...d.ipv6, ...d.ipv6_prefixes, d.port, d.bridge, d.iface?.ssid, d.radio?.name, d.radio?.band, d.security, d.akm, d.cipher, d.standard].filter(Boolean).join(' ').toLowerCase();
  return state.q.toLowerCase().split(/\s+/).every(t => hay.includes(t));
}

// The color of a band's badge, by its label.
const BAND_COLOR = { '2.4 GHz': 'orange', '5 GHz': 'azure', '6 GHz': 'purple' };
const bandBadge = r => h('span', { className: `badge bg-${BAND_COLOR[r.band] ?? 'secondary'}-lt text-nowrap` }, `${r.name} · ${r.band ?? '?'}`);

// The words of a link speed in Mbit/s.
const speedText = mbit => (mbit == null ? null : mbit >= 1000 ? `${mbit / 1000} Gbit/s` : `${mbit} Mbit/s`);

// The cell of a device, as in Tabler's users table: an avatar (azure for Wi-Fi) and the name over its MAC address.
const deviceCell = d => h('div', { className: 'd-flex py-1 align-items-center' },
  h('span', { className: `avatar me-2 bg-${d.kind === 'wifi' ? 'azure' : 'secondary'}-lt` }, icon(d.kind === 'wifi' ? 'wifi' : 'ethernet', 20)),
  h('div', { className: 'flex-fill', style: 'min-width: 0' },
    h('div', { className: 'fw-medium text-truncate', style: 'max-width: 16rem' }, d.hostname || muted('Unknown device')),
    h('div', { className: 'text-secondary small font-monospace' }, d.mac)));

// The columns: header, the value the sort uses and the cell.
const COLS = [
  { key: 'name', label: 'Device', sort: d => d.name.toLowerCase(), cell: deviceCell },
  { key: 'address', label: 'Address', sort: d => ipNum(d.ipv4), cell: d => h('div', {}, d.ipv4 || muted('no address'),
    d.ipv6.length || d.ipv6_prefixes.length ? h('div', { className: 'text-secondary small', title: [...d.ipv6, ...d.ipv6_prefixes].join('\n') },
      [d.ipv6.length ? `${d.ipv6.length} IPv6` : null, d.ipv6_prefixes.length ? `${d.ipv6_prefixes.length} prefix${d.ipv6_prefixes.length === 1 ? '' : 'es'}` : null].filter(Boolean).join(' · ')) : null) },
  { key: 'via', label: 'Connected through', sort: d => (d.kind === 'wifi' ? `1 ${d.radio.name}` : `0 ${d.port}`), cell: d => (d.kind === 'wifi'
    ? h('div', {}, bandBadge(d.radio), h('div', { className: 'text-secondary small text-truncate', style: 'max-width: 14rem' }, d.iface.ssid || 'hidden network'))
    : h('div', {}, h('span', { className: 'badge bg-secondary-lt text-uppercase' }, d.port), h('div', { className: 'text-secondary small' }, d.bridge ?? ''))) },
  { key: 'link', label: 'Link', sort: d => (d.kind === 'wifi' ? d.signal ?? -999 : -1000), cell: d => (d.kind === 'wifi'
    ? h('div', {}, signalMeter(d.signal), h('div', { className: 'text-secondary small' }, [d.standard, d.width ? `${d.width} MHz` : null].filter(Boolean).join(' · ') || 'unknown'))
    : h('div', {}, speedText(d.speed) ?? muted('link unavailable'), d.duplex ? h('div', { className: 'text-secondary small' }, `${d.duplex} duplex`) : null)) },
  { key: 'security', label: 'Security', sort: d => d.security ?? '', cell: d => (d.kind === 'wifi' && d.security ? badge(d.security, SECURITY_KIND(d.security)) : muted('–')) },
  { key: 'session', label: 'Connected', sort: d => d.connected ?? -1, cell: d => (d.kind === 'wifi' && d.connected != null
    ? h('div', {}, fmtDur(d.connected), h('div', { className: 'text-secondary small text-nowrap' }, `↓ ${fmtBytes(d.rx_bytes)} ↑ ${fmtBytes(d.tx_bytes)}`)) : muted('–')) },
];

// Copy of `list` ordered by the active column of `state.sort` (dir 1 ascending, -1 descending).
function sorted(list) {
  const col = COLS.find(c => c.key === state.sort.key) ?? COLS[0];
  return [...list].sort((a, b) => {
    const x = col.sort(a), y = col.sort(b);
    return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir;
  });
}

// The table of the devices; a click on a header sorts, a click on a row opens its details.
function deviceTable(list) {
  const head = COLS.map(col => {
    const active = state.sort.key === col.key;
    return h('th', {}, h('button', { type: 'button', className: `table-sort${active ? (state.sort.dir > 0 ? ' asc' : ' desc') : ''}`, title: 'Sort',
      onclick: () => { state.sort = { key: col.key, dir: active ? -state.sort.dir : 1 }; redraw(); } }, col.label));
  });
  const rows = sorted(list).map(d => {
    const open = panel.key === d.key;
    const details = h('button', { type: 'button', className: `btn btn-sm ${open ? 'btn-primary' : 'btn-outline-secondary'} cc-details-btn`, title: `Details of ${d.name}`, onclick: () => toggle(d.key) },
      icon('info-circle', 16, 'me-1'), 'Details', icon(open ? 'chevron-left' : 'chevron-right', 16, 'ms-1'));
    details.setAttribute('aria-expanded', String(open));
    return h('tr', { id: `dev-${d.key.replace(/[^a-z0-9]+/gi, '-')}`, className: open ? 'table-active' : '', style: 'cursor: pointer',
      onclick: e => { if (!e.target.closest('button, a')) toggle(d.key); } },
    COLS.map(col => h('td', {}, col.cell(d))), h('td', { className: 'text-end' }, details));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table cc-table' },
    h('thead', {}, h('tr', {}, head, h('th', {}))), h('tbody', {}, rows)));
}

//#endregion

//#region Actions on a Wi-Fi client

// Asks the plugin to send `client` on the access point `iface` away, and keeps what came back for the notice. `ban` is a number of seconds or null.
async function sendAway(iface, client, ban) {
  const who = client.hostname || client.mac;
  try {
    const reply = await ubus('flab.wifi', 'disconnect', { ifname: iface.ifname, mac: client.mac, ...(ban ? { ban } : {}) });
    outcome = reply?.ok
      ? { kind: 'success', text: `${who} was disconnected from ${iface.ssid || iface.ifname}${ban ? ` and cannot reconnect for ${ban >= 60 ? `${Math.round(ban / 60)} minute${ban >= 120 ? 's' : ''}` : `${ban} seconds`}` : '. It can reconnect at once'}.` }
      : { kind: 'danger', text: `${who} could not be disconnected: ${reply?.error ?? 'the router refused'}` };
  } catch (e) {
    if (e instanceof AuthError) { location.reload(); return; }
    outcome = { kind: 'danger', text: `${who} could not be disconnected: ${e.message}` };
  }
  reloadPage();
}

// The confirmation before a device is sent away, with the choice of keeping it off for a while.
function confirmAway(iface, client) {
  const who = client.hostname || client.mac;
  const ban = h('select', { className: 'form-select' },
    [['', 'Let it reconnect at once'], ['60', 'Keep it off for 1 minute'], ['300', 'Keep it off for 5 minutes'], ['3600', 'Keep it off for 1 hour']].map(([v, t]) => h('option', { value: v }, t)));
  const dialog = openDialog({
    title: `Disconnect ${who}?`,
    body: h('div', { className: 'vstack gap-3' },
      h('p', { className: 'mb-0' }, `${who} (${client.mac}) is sent away from ${iface.ssid || iface.ifname}. Most devices reconnect within seconds, so this is mostly for forcing a device to re-associate (to roam, or to pick up a changed setting).`),
      h('div', {}, h('label', { className: 'form-label' }, 'After it is disconnected'), ban),
      h('p', { className: 'text-secondary small mb-0' }, 'Keeping a device off only lasts until the access point restarts, and it applies to this network on this radio: the device can still join another network or radio of the router.')),
    footer: [
      button('Cancel', 'x-lg', () => dialog.close()),
      button('Disconnect', 'user-x', () => { dialog.close(); sendAway(iface, client, ban.value ? +ban.value : null); }, 'btn-primary'),
    ],
  });
}

// The access points of the same network (SSID) on the other radios, as [{ ifname, radio, band }]: where a device of `iface` on `radio` can be asked to move.
function targetsOf(all, radio, iface) {
  if (iface.mode !== 'ap' || !iface.ssid) return [];
  return (all ?? []).filter(r => r.name !== radio.name)
    .flatMap(r => r.interfaces.filter(x => x.mode === 'ap' && x.ssid === iface.ssid && x.ifname).map(x => ({ ifname: x.ifname, radio: r.name, band: r.band ?? r.name })));
}

// Asks `client` on the access point `iface` to move to `target` with a BSS transition request. `force` is a number of seconds after which the router sends the device
// away if it has not moved, or null. The page reads the clients again at once and after a few seconds, when the device has had time to move.
async function sendOver(iface, client, target, force) {
  const who = client.hostname || client.mac;
  try {
    const reply = await ubus('flab.wifi', 'steer', { ifname: iface.ifname, target: target.ifname, mac: client.mac, ...(force ? { force } : {}) });
    outcome = reply?.ok
      ? { kind: 'success', text: `${who} was asked to move to ${target.band} (${target.radio}). The device decides: it usually moves within a few seconds${force ? `, and is sent away after ${force} seconds if it has not` : ''}.` }
      : { kind: 'danger', text: `${who} could not be asked to move: ${reply?.error ?? 'the router refused'}` };
  } catch (e) {
    if (e instanceof AuthError) { location.reload(); return; }
    outcome = { kind: 'danger', text: `${who} could not be asked to move: ${e.message}` };
  }
  reloadPage();
  setTimeout(reloadPage, 6000);
}

// The confirmation before a device is asked to move, with how hard to push.
function confirmOver(iface, client, target) {
  const who = client.hostname || client.mac;
  const force = h('select', { className: 'form-select' },
    [['', 'Only ask: the device decides'], ['10', 'Ask, and send it away after 10 seconds if it has not moved'], ['30', 'Ask, and send it away after 30 seconds if it has not moved']].map(([v, t]) => h('option', { value: v }, t)));
  const dialog = openDialog({
    title: `Move ${who} to ${target.band}?`,
    body: h('div', { className: 'vstack gap-3' },
      h('p', { className: 'mb-0' }, `${who} (${client.mac}) is asked to move from ${iface.ifname} to ${target.ifname} (${target.radio}, ${target.band}), the same network on the other radio. The request is an 802.11v BSS transition: a device that supports it normally roams within seconds, without losing its connection.`),
      h('div', {}, h('label', { className: 'form-label' }, 'If it does not move'), force),
      h('p', { className: 'text-secondary small mb-0' }, 'Not every device obeys: some ignore the request and stay where they are. Sending it away makes it reconnect, and it may choose this radio again.')),
    footer: [
      button('Cancel', 'x-lg', () => dialog.close()),
      button('Ask to move', 'arrows-exchange', () => { dialog.close(); sendOver(iface, client, target, force.value ? +force.value : null); }, 'btn-primary'),
    ],
  });
}

//#endregion

//#region The details panel

// What the values of a Wi-Fi client's security mean, in words.
const AKM_WORDS = {
  SAE: 'WPA3: the password is not sent, resistant to offline attacks, forward secrecy', 'FT-SAE': 'WPA3 with fast transition (802.11r roaming)',
  PSK: 'WPA2: the traditional shared password, open to offline dictionary attacks', 'PSK-SHA256': 'WPA2 with stronger hashing', 'FT-PSK': 'WPA2 with fast transition (802.11r roaming)',
  OWE: 'encryption without a password (opportunistic)', '802.1X': 'each user authenticates against a RADIUS server',
};
const CIPHER_WORDS = { CCMP: 'AES, the standard', GCMP: 'AES-GCM, preferred for WPA3', 'GCMP-256': 'AES-GCM with a 256-bit key', 'CCMP-256': 'AES with a 256-bit key', TKIP: 'old and weak' };
const SAE_GROUP_WORDS = { 19: '256-bit, the standard', 20: '384-bit, high', 21: '521-bit, maximum' };
const PMF_WORDS = { 0: 'disabled, weak', 1: 'enabled, strong', 2: 'required, mandatory for WPA3' };
const GRADE_WORDS = { 'A+': 'excellent', A: 'very good', B: 'good', C: 'fair', D: 'weak' };

// A Tabler datagrid of [label, value, note] items; an item without a value is left out.
const grid = items => datagrid(items.map(i => i && datagridItem(i[0], i[1], { note: i[2] })), { width: '12rem', padding: '1rem' });

// A titled part of the panel.
const part = (title, body) => h('div', {}, h('div', { className: 'subheader mb-2' }, title), body);

// Toolbox actions (Ping and Packet capture) for a connected device, offered only when the Toolbox module is installed.
function toolboxActions(d) {
  if (!toolboxAvailable()) return [];
  const addr = d.ipv4 ?? d.ipv6?.[0] ?? null;
  const capDev = d.kind === 'wifi' ? d.iface?.ifname : d.bridge;
  const mac = d.mac?.toLowerCase();
  return [
    addr ? button('Ping', 'activity', () => { closePanel(); openTool('ping', addr); }, 'btn-outline-secondary', { title: `Ping ${addr} in the Toolbox` }) : null,
    mac ? button('Capture', 'broadcast', () => {
      closePanel();
      openTool('capture', addr ?? '', { autorun: false, ...(capDev ? { capIface: capDev } : {}), ...(addr ? {} : { capFilter: `ether host ${mac}` }) });
    }, 'btn-outline-secondary', { title: `Open a packet capture for ${d.name} in the Toolbox` }) : null,
  ].filter(Boolean);
}

// The panel of one device: where it is, what the link is like, what its security means, and the actions (the footer).
function deviceDetail(d, all) {
  const addresses = part('Addresses', grid([['MAC address', copyValue(d.mac)], ['IPv4', d.ipv4 ? copyValue(d.ipv4) : 'none learned'],
    ['IPv6', d.ipv6.length ? h('div', { className: 'small' }, d.ipv6.map(a => h('div', {}, copyValue(a)))) : 'none learned', 'from the neighbor table and the DHCPv6 leases'],
    ['Delegated prefixes', d.ipv6_prefixes.length ? h('div', { className: 'small' }, d.ipv6_prefixes.map(a => h('div', {}, copyValue(a)))) : null, 'DHCPv6 prefix delegation: the device hands these out to its own network']]));
  if (d.kind === 'wired') {
    return { body: h('div', { className: 'vstack gap-4' }, addresses,
      part('Connection', grid([['Through port', h('span', { className: 'text-uppercase' }, d.port), 'Learned from the bridge forwarding table: the device may be behind a switch attached to this port.'],
        ['Bridge', d.bridge], ['Port link', speedText(d.speed), d.duplex ? `${d.duplex} duplex` : null]]))), footer: toolboxActions(d) };
  }
  const i = d.iface;
  const rating = d.rating ? h('span', {}, badge(`${d.rating.grade} · ${d.rating.score}${d.rating.partial ? '*' : ''}`, GRADE_KIND[d.rating.grade]), ` ${GRADE_WORDS[d.rating.grade] ?? ''}`) : null;
  const body = h('div', { className: 'vstack gap-4' }, addresses,
    part('Connection', grid([['Network', i.ssid || 'hidden network'], ['Radio', bandBadge(d.radio), `channel ${d.radio.channel}${d.radio.htmode ? ` · ${d.radio.htmode}` : ''}`], ['Interface', h('span', { className: 'font-monospace' }, i.ifname)],
      ['Connected for', d.connected != null ? fmtDur(d.connected) : null], ['Traffic', d.rx_bytes != null ? `↓ ${fmtBytes(d.rx_bytes)} ↑ ${fmtBytes(d.tx_bytes)}` : null, 'received from and sent to the device']])),
    part('Link', grid([['Signal', signalMeter(d.signal), signalLabel(d.signal)], ['Wi-Fi standard', d.standard], ['Channel width', d.width ? `${d.width} MHz` : null],
      ['Bit rate', d.tx != null || d.rx != null ? `↑ ${fmtRate(d.tx)} / ↓ ${fmtRate(d.rx)} Mbit/s` : null, 'transmit / receive']])),
    part('Security', grid([['Protection', d.security ? badge(d.security, SECURITY_KIND(d.security)) : null],
      ['Key management', d.akm, AKM_WORDS[d.akm]], ['Cipher', d.cipher, CIPHER_WORDS[d.cipher]],
      ['Protected frames (PMF)', d.pmf != null ? String(d.pmf) : null, PMF_WORDS[d.pmf]], ['SAE group', d.sae_group != null ? String(d.sae_group) : null, SAE_GROUP_WORDS[d.sae_group]],
      ['Security score', rating, d.rating?.partial ? '* some values were unavailable, neutral defaults were used' : null]])));
  const footer = toolboxActions(d);
  if (i.ifname && can('flab.wifi', 'disconnect')) {
    for (const t of targetsOf(all, d.radio, i)) footer.push(button(`Move to ${t.band}`, 'arrows-exchange', () => confirmOver(i, d, t), 'btn-outline-secondary', { title: `Ask ${d.name} to roam to ${t.radio} (${t.band})` }));
    footer.push(button('Disconnect', 'user-x', () => confirmAway(i, d), 'btn-outline-secondary', { title: `Send ${d.name} away from this network` }));
  }
  return { body, footer };
}

// Opens the panel of a device, or closes it when it is the open one.
function toggle(key) {
  if (panel.key === key) closePanel(true); else { panel.key = key; redraw(); }
}

// Closes the panel and forgets the device; `again` redraws the view to unmark the row. The host calls it without when the view is left.
export function closePanel(again = false) {
  const handle = panel.handle;
  panel.key = panel.handle = null;
  handle?.close();
  if (again) redraw();
}

// Shows the open device in the side panel: opens it, or rebuilds the content of the open one. A device that left closes it.
function syncPanel(devices, all) {
  const d = panel.key ? devices.find(x => x.key === panel.key) : null;
  if (!d) {
    const handle = panel.handle;
    panel.key = panel.handle = null;
    handle?.close();
    return;
  }
  const { body, footer } = deviceDetail(d, all);
  const sub = [d.mac, d.kind === 'wifi' ? `${d.radio.name} · ${d.radio.band ?? '?'}` : `port ${d.port}`].join(' · ');
  if (panel.handle?.isOpen()) {
    panel.handle.setTitle(d.name, sub);
    panel.handle.setBody(body);
    panel.handle.setFooter(footer);
  } else {
    const handle = openDrawer({
      title: d.name, subtitle: sub, icon: icon(d.kind === 'wifi' ? 'wifi' : 'ethernet', 20), body, footer,
      // Closing by any way (the button, Escape, a route change) forgets the device and unmarks its row.
      onClose: () => { if (panel.handle === handle) { panel.key = panel.handle = null; redraw(); } },
    });
    panel.handle = handle;
  }
}

//#endregion

// The filter box and the selector of the view, built once (so a keystroke that redraws the view keeps the focus) and put in the line over the table.
let filters = null;
let radioSelect = null;

export const connected = {
  // Nothing on this view holds unsaved input; the host adds the Pause button.
  isPaused: () => false,

  // Wired bridge members and the clients of every radio; either backend may be unavailable independently.
  load: async () => {
    const [clients, wired] = await Promise.all([
      optional(ubus('flab.wifi', 'clients')),
      optional(ubus('flab.network', 'clients')),
    ]);
    return { clients, wired };
  },

  // Builds the filter box and the selector (they are part of the view's content, see view).
  attach(rerender) {
    radioSelect = selectControl(state, 'radio', rerender, 'Show');
    const search = searchControl(state, 'q', rerender, 'Filter devices…');
    search.style.width = '20rem';
    search.style.maxWidth = '100%';
    filters = h('div', { className: 'cc-filters d-flex flex-wrap align-items-center gap-2' }, search, radioSelect.node);
  },

  // The host's reload function, for the view to read the clients again after a disconnect.
  bindReload(reload) { reloadPage = reload; },

  // The selector follows radios that appear or disappear.
  update(data) {
    radioSelect?.setOptions([['all', 'All devices'], ['wired', 'Ethernet'], ['wifi', 'All Wi-Fi'], ...(data.clients?.radios ?? []).map(r => [r.name, `${r.name} (${r.band ?? '?'})`])]);
    if (radioSelect) radioSelect.node.value = state.radio;
    const box = filters?.querySelector('input');
    if (box) box.value = state.q;
  },

  // Stat cards, the notices, the line with the filter, then the card with the table of the devices; the panel of the open device is drawn last.
  view(data, rerender) {
    redraw = rerender;
    const all = data.clients?.radios ?? null;
    const devices = devicesOf(data);
    if (!all && !devices.length) return [emptyState('No connected-device backend is available on this router.')];

    const wifi = devices.filter(d => d.kind === 'wifi'), wired = devices.filter(d => d.kind === 'wired');
    const signals = wifi.map(d => d.signal).filter(s => s != null);
    const avg = signals.length ? Math.round(signals.reduce((a, b) => a + b, 0) / signals.length) : null;
    const wpa3 = wifi.filter(d => /WPA3|OWE/.test(d.security)).length;
    const perBand = (all ?? []).map(r => `${wifi.filter(d => d.radio.name === r.name).length} on ${r.band ?? r.name}`).join(' · ');
    const summary = statCards(
      statCard('Connected devices', devices.length, `${wifi.length} wireless · ${wired.length} Ethernet`, { iconName: 'laptop', tone: 'primary' }),
      statCard('Wi-Fi', wifi.length, perBand || 'no radio', { iconName: 'wifi', tone: 'azure' }),
      statCard('Ethernet', wired.length, `${new Set(wired.map(d => d.port)).size} learned ports`, { iconName: 'ethernet', tone: 'secondary' }),
      statCard('Average signal', avg == null ? '–' : `${avg} dBm`, avg == null ? 'no Wi-Fi client' : signalLabel(avg).toLowerCase(), { iconName: 'activity', tone: avg == null ? 'secondary' : SIGNAL_KIND(avg) || 'primary' }),
      statCard('WPA3 clients', `${wpa3} / ${wifi.length}`, 'SAE or OWE', { iconName: 'shield-lock', tone: 'success' }));
    // Five cards share one row from the extra-large breakpoint.
    summary.classList.remove('row-cols-xxl-6');
    summary.classList.add('row-cols-xl-5');

    const list = devices.filter(shown);
    const notice = outcome ? alert(outcome.kind, outcome.kind === 'success' ? 'check-circle' : 'x-circle', null, outcome.text,
      button('', 'x-lg', () => { outcome = null; rerender(); }, 'btn-ghost-secondary', { title: 'Dismiss', ariaLabel: 'Dismiss' })) : null;
    const only = state.iface ? alert('info', 'info-circle', null, `Showing only the devices of ${state.iface}.`,
      button('Show all', 'x-lg', () => { state.iface = null; rerender(); }, 'btn-outline-secondary btn-sm')) : null;
    const head = h('span', { className: 'd-flex flex-wrap align-items-center gap-2' }, icon('laptop', 20), h('span', {}, 'Devices'),
      badge(list.length === devices.length ? String(devices.length) : `${list.length} of ${devices.length}`, 'info'));
    const tools = h('div', { className: 'cc-toolbar d-flex flex-wrap align-items-center justify-content-between gap-2' },
      h('div', { className: 'text-secondary' }, 'Click a device to see its addresses, link and security. A device on a port can be behind a switch attached to it.'), filters);
    const body = list.length ? deviceTable(list)
      : emptyState(devices.length ? 'No matching devices' : 'No device is connected', devices.length ? button('Clear filters', 'x-lg', () => {
        state.q = '';
        state.radio = 'all';
        state.iface = null;
        if (filters) filters.querySelector('input').value = '';
        if (radioSelect) radioSelect.node.value = 'all';
        rerender();
      }) : null);
    const page = [summary, notice, only, tools, card(head, body, 'cc-card')].filter(Boolean);
    syncPanel(devices, all);
    return page;
  },
};
