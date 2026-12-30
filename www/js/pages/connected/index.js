// The Connected devices view of Devices and Interfaces: every device that is connected now, Wi-Fi clients and Ethernet devices, in one Tabler table to read at a glance.
// Clicking any device opens the unified Client 360° drawer (core/clientdrawer.js). A MAC learned on a wired port can be behind an attached unmanaged switch, so the UI says
// "through port". Data comes from flab.network and flab.wifi. This module is not a page of its own: pages/interfaces/index.js hosts it.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { ubus, optional } from '../../core/ubus.js';
import { alert, badge, button, cardHead, emptyState, muted, sortHead, statCard, statCards, BAND_COLOR, BAND_LABEL, ratingBadge, SECURITY_KIND, SIGNAL_KIND, wifiGeneration, wifiRates, wifiSecurityDetails, wifiStandardName } from '../../core/ui.js';
import { openWifiGuide } from '../../core/wifiguide.js';
import { copyValue } from '../../core/clipboard.js';
import { searchControl, selectControl } from '../../core/controls.js';
import { fmtBytes, fmtDur, fmtLinkSpeed, ipNum } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { openClientDrawer } from '../../core/clientdrawer.js';

//#region Signal

// The bars and the words use finer steps than the color (SIGNAL_KIND): the usual rule of thumb for Wi-Fi RSSI (excellent / good / fair / weak).
const signalBars = s => s == null ? 0 : s >= -50 ? 4 : s >= -65 ? 3 : s >= -75 ? 2 : s >= -85 ? 1 : 0;
const signalLabel = s => s == null ? 'Signal unavailable' : s >= -50 ? 'Excellent' : s >= -65 ? 'Good' : s >= -75 ? 'Fair' : s >= -85 ? 'Weak' : 'Very weak';
// Four bars of growing height, lit up to the signal level in the color of its strength, and the value in dBm.
const signalMeter = signal => {
  const count = signalBars(signal);
  const kind = SIGNAL_KIND(signal);
  const text = `${t(signalLabel(signal))}${signal == null ? '' : `, ${signal} dBm`}`;
  return h('span', { className: `d-inline-flex align-items-center gap-2 text-nowrap ${kind ? `text-${kind}` : 'text-secondary'}`, title: text, ariaLabel: text },
    h('span', { className: 'd-inline-flex align-items-end gap-1', ariaHidden: 'true' },
      [1, 2, 3, 4].map(level => h('i', { className: `d-block rounded-1 ${level <= count ? `bg-${kind || 'secondary'}` : 'bg-secondary-lt'}`, style: `width: 3px; height: ${1 + 3 * level}px` }))),
    signal == null ? t('N/A') : `${signal} dBm`);
};

//#endregion

//#region State and jumps

// Filter text, what is shown ('all', 'wired', 'wifi' or a radio name), one network of a radio (`iface`, its interface name, from a link on the Wi-Fi radios page) and the table
// sort: module-level so they survive the redraw on every poll.
const state = { q: '', radio: 'all', iface: null, sort: { key: 'name', dir: 1 } };

// A jump from another page (the Wi-Fi radios page's client counts): the view shows one radio, or one network of it. `jumped` tells the page of the views to open this one, once.
let jumped = false;
// Sets what the view shows before the page navigates to it.
function showClientsOf(radio, iface = null) {
  state.radio = radio ?? 'all';
  state.iface = iface;
  state.q = '';
  jumped = true;
}
// Whether such a link was just followed; reading it clears it, so the host switches to this view only once.
export const takeJump = () => { const was = jumped; jumped = false; return was; };

// The link that opens the Connected devices view for a radio or one of its networks; `label` is what it shows (a badge or text).
export function clientsLink(radio, iface, label, cls = '', title = 'Show these devices in Devices and Interfaces') {
  return h('a', { href: '#interfaces', className: cls, title: t(title), onclick: () => showClientsOf(radio, iface) }, label);
}

// The page's reload and redraw functions, handed over by the host.
let reloadPage = () => {};
let redraw = () => {};

//#endregion

//#region Devices

// Every connected device as one list: { kind: 'wifi' | 'wired', key, name, ... }. A Wi-Fi client carries its radio, its network (`iface`) and `radios`, the
// radios it is connected on (several for a multi-link client); mesh points and their peers are on the Wi-Fi radios page.
function devicesOf(data) {
  const out = [];
  const all = data.clients?.radios ?? [];
  const byName = new Map(all.map(r => [r.name, r]));
  for (const r of all)
    for (const i of r.interfaces.filter(x => x.mode !== 'mesh'))
      for (const c of i.clients) {
        const radios = c.links?.length > 1 ? c.links.map(n => byName.get(n)).filter(Boolean) : [r];
        out.push({ ...c, kind: 'wifi', key: `wifi:${c.mac}`, radio: r, radios, mlo: radios.length > 1, iface: i });
      }
  for (const w of data.wired?.clients ?? []) out.push({ ...w, kind: 'wired', key: `wired:${w.mac}` });
  for (const d of out) { d.name = d.hostname || t('Unknown device'); d.ipv6_prefixes ??= []; }
  return out;
}

// Whether a device is shown: the filter text (every word must match one of its fields) and what the selector and a jump limit the view to.
function shown(d) {
  if (state.iface && d.iface?.ifname !== state.iface) return false;
  if (state.radio === 'wired' && d.kind !== 'wired') return false;
  if (state.radio === 'wifi' && d.kind !== 'wifi') return false;
  if (!['all', 'wired', 'wifi'].includes(state.radio) && !d.radios?.some(r => r.name === state.radio)) return false;
  if (!state.q) return true;
  const hay = [d.name, d.mac, d.ipv4, ...d.ipv6, ...d.ipv6_prefixes, d.port, d.bridge, d.iface?.ssid, ...(d.radios ?? []).flatMap(r => [r.name, BAND_LABEL[r.band], r.band]), d.mlo ? 'mlo' : null,
    d.security, d.akm, d.cipher, d.standard, wifiGeneration(d.standard, d.radio?.band)].filter(Boolean).join(' ').toLowerCase();
  return state.q.toLowerCase().split(/\s+/).every(t => hay.includes(t));
}

// `r` is the device's radio ({ name, band }); an unknown band is gray.
const bandBadge = r => h('span', { className: `badge bg-${BAND_COLOR[r.band] ?? 'secondary'}-lt text-nowrap` }, `${r.name} · ${BAND_LABEL[r.band] ?? r.band ?? '?'}`);

// The cell of a device, as in Tabler's users table: an avatar (azure for Wi-Fi) and the name over its MAC address.
const deviceCell = d => h('div', { className: 'd-flex py-1 align-items-center' },
  h('span', { className: `avatar me-2 bg-${d.kind === 'wifi' ? 'azure' : 'secondary'}-lt` }, icon(d.kind === 'wifi' ? 'wifi' : 'ethernet', 20)),
  h('div', { className: 'flex-fill min-w-0' },
    h('div', { className: 'fw-medium text-truncate', style: 'max-width: 16rem' }, d.hostname || muted('Unknown device')),
    h('div', { className: 'text-secondary small font-monospace' }, d.mac)));

// The columns: header, the value the sort uses and the cell.
const COLS = [
  { key: 'name', label: 'Device', sort: d => d.name.toLowerCase(), cell: deviceCell },
  { key: 'address', label: 'Address', sort: d => ipNum(d.ipv4), cell: d => h('div', {}, d.ipv4 ? copyValue(d.ipv4) : muted('no address'),
    d.ipv6.length || d.ipv6_prefixes.length ? h('div', { className: 'text-secondary small', title: [...d.ipv6, ...d.ipv6_prefixes].join('\n') },
      [d.ipv6.length ? `${d.ipv6.length} IPv6` : null, d.ipv6_prefixes.length ? tn('{n} prefix', '{n} prefixes', d.ipv6_prefixes.length) : null].filter(Boolean).join(' · ')) : null) },
  { key: 'via', label: 'Connected through', sort: d => (d.kind === 'wifi' ? `1 ${d.radio.name}` : `0 ${d.port}`), cell: d => (d.kind === 'wifi'
    ? h('div', {}, h('div', { className: 'd-flex flex-wrap gap-1' }, d.radios.map(bandBadge)), h('div', { className: 'text-secondary small text-truncate', style: 'max-width: 14rem' }, `${d.iface.ssid || t('hidden network')} · ${d.mlo ? 'MLO' : `ch ${d.radio.channel ?? '?'}`}`))
    : h('div', {}, h('span', { className: 'badge bg-secondary-lt text-uppercase' }, d.port), h('div', { className: 'text-secondary small' }, d.bridge ?? ''))) },
  { key: 'link', label: 'Link', sort: d => (d.kind === 'wifi' ? d.signal ?? -999 : -1000), cell: d => (d.kind === 'wifi'
    ? h('div', { className: 'num' }, signalMeter(d.signal), h('div', { className: 'text-secondary small text-nowrap' }, [wifiStandardName(d.standard, d.radio.band), d.width ? `${d.width} MHz` : null].filter(Boolean).join(' · ') || t('unknown')),
      wifiRates(d) ? h('div', { className: 'text-secondary small text-nowrap', title: t('Link rate to the device (↓) and from it (↑)') }, wifiRates(d)) : null)
    : h('div', { className: 'num' }, d.speed == null ? muted('link unavailable') : fmtLinkSpeed(d.speed), d.duplex ? h('div', { className: 'text-secondary small' }, t('{duplex} duplex', { duplex: d.duplex })) : null)) },
  { key: 'security', label: 'Security', sort: d => d.security ?? '', cell: d => (d.kind === 'wifi' && d.security
    ? h('div', {}, badge(d.security, SECURITY_KIND(d.security)), h('div', { className: 'text-secondary small', title: t('Authentication (AKM), cipher, SAE group and protected management frames (PMF)') }, wifiSecurityDetails(d)))
    : muted('–')) },
  { key: 'score', label: 'Score', sort: d => d.rating?.score ?? -1, cell: d => (d.rating ? ratingBadge(d.rating) : muted('–')) },
  { key: 'session', label: 'Connected', sort: d => d.connected ?? -1, cell: d => (d.kind === 'wifi' && d.connected != null
    ? h('div', { className: 'num' }, fmtDur(d.connected), h('div', { className: 'text-secondary small text-nowrap', title: t('Traffic to the device (↓) and from it (↑)') }, `↓ ${fmtBytes(d.tx_bytes)} ↑ ${fmtBytes(d.rx_bytes)}`)) : muted('–')) },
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
    return sortHead(col.label, active ? state.sort.dir : 0, () => { state.sort = { key: col.key, dir: active ? -state.sort.dir : 1 }; redraw(); });
  });
  const rows = sorted(list).map(d => {
    const tip = t('Details of {name}', { name: d.name });
    const details = h('button', { type: 'button', className: 'btn btn-sm btn-icon btn-ghost-secondary cc-details-btn', title: tip, ariaLabel: tip, onclick: () => openDevice(d) },
      icon('chevron-right', 16));
    return h('tr', { id: `dev-${d.key.replace(/[^a-z0-9]+/gi, '-')}`, className: 'cursor-pointer',
      onclick: e => { if (!e.target.closest('button, a')) openDevice(d); } },
    COLS.map(col => h('td', {}, col.cell(d))), h('td', { className: 'text-end' }, details));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover cc-table' },
    h('thead', {}, h('tr', {}, head, h('th', {}))), h('tbody', {}, rows)));
}

//#endregion

// Opens the unified Client 360° drawer for a device in Connected devices.
function openDevice(d) {
  openClientDrawer({
    mac: d.mac,
    ip: d.ipv4 ?? null,
    ips: [...(d.ipv4 ? [d.ipv4] : []), ...(d.ipv6 ?? [])],
    name: d.name,
    onChanged: reloadPage,
  });
}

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
    const search = searchControl(state, 'q', rerender, 'Filter devices…', { style: 'width: 20rem; max-width: 100%' });
    filters = h('div', { className: 'cc-filters d-flex flex-wrap align-items-center gap-2' }, search, radioSelect.node);
  },

  // The host's reload function, for the view to read the clients again after a disconnect.
  bindReload(reload) { reloadPage = reload; },

  // The selector follows radios that appear or disappear.
  update(data) {
    radioSelect?.setOptions([['all', 'All devices'], ['wired', 'Ethernet'], ['wifi', 'All Wi-Fi'], ...(data.clients?.radios ?? []).map(r => [r.name, `${r.name} (${BAND_LABEL[r.band] ?? r.band ?? '?'})`])]);
    if (radioSelect) radioSelect.node.value = state.radio;
    const box = filters?.querySelector('input');
    if (box) box.value = state.q;
  },

  // Stat cards, the notices, the line with the filter, then the card with the table of the devices (or an empty state).
  view(data, rerender) {
    redraw = rerender;
    const all = data.clients?.radios ?? null;
    const devices = devicesOf(data);
    if (!all && !devices.length) return [emptyState('No connected-device backend is available on this router.')];

    const wifi = devices.filter(d => d.kind === 'wifi'), wired = devices.filter(d => d.kind === 'wired');
    const signals = wifi.map(d => d.signal).filter(s => s != null);
    const avg = signals.length ? Math.round(signals.reduce((a, b) => a + b, 0) / signals.length) : null;
    const wpa3 = wifi.filter(d => /WPA3|OWE/.test(d.security)).length;
    const mlo = wifi.filter(d => d.mlo).length;
    const perBand = [...(all ?? []).map(r => t('{n} on {band}', { n: wifi.filter(d => !d.mlo && d.radio.name === r.name).length, band: BAND_LABEL[r.band] ?? r.band ?? r.name })),
      mlo ? t('{n} on MLO', { n: mlo }) : null].filter(Boolean).join(' · ');
    const summary = statCards(
      statCard('Connected devices', devices.length, t('{wifi} wireless · {wired} Ethernet', { wifi: wifi.length, wired: wired.length }), { iconName: 'laptop', tone: 'primary' }),
      statCard('Wi-Fi', wifi.length, perBand || 'no radio', { iconName: 'wifi', tone: 'azure' }),
      statCard('Ethernet', wired.length, t('{n} learned ports', { n: new Set(wired.map(d => d.port)).size }), { iconName: 'ethernet', tone: 'secondary' }),
      statCard('Average signal', avg == null ? '–' : `${avg} dBm`, avg == null ? 'no Wi-Fi client' : t(signalLabel(avg)).toLowerCase(), { iconName: 'activity', tone: avg == null ? 'secondary' : SIGNAL_KIND(avg) || 'primary' }),
      statCard('WPA3 clients', `${wpa3} / ${wifi.length}`, 'SAE or OWE', { iconName: 'shield-lock', tone: 'success' }));
    // Five cards share one row from the extra-large breakpoint.
    summary.classList.remove('row-cols-xxl-6');
    summary.classList.add('row-cols-xl-5');

    const list = devices.filter(shown);
    const only = state.iface ? alert('info', 'info-circle', null, t('Showing only the devices of {iface}.', { iface: state.iface }),
      button('Show all', 'x-lg', () => { state.iface = null; rerender(); })) : null;
    const count = badge(list.length === devices.length ? String(devices.length) : t('{shown} of {total}', { shown: list.length, total: devices.length }), 'info');
    const guide = wifi.length ? button('Wi-Fi guide', 'info-circle', () => openWifiGuide(data.clients.scoring), 'btn-outline-secondary', { title: 'What the Wi-Fi names mean and how the security score is computed' }) : null;
    const tools = h('div', { className: 'cc-toolbar d-flex flex-wrap align-items-center justify-content-between gap-2' },
      h('div', { className: 'text-secondary' }, t('Click a device to see its addresses, link and security. A device on a port can be behind a switch attached to it.')),
      h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, guide, filters));
    const body = list.length
      ? h('div', { className: 'card cc-card' }, cardHead({ iconName: 'laptop', title: 'Devices', end: count }), deviceTable(list))
      : emptyState(devices.length ? 'No matching devices' : 'No device is connected', devices.length ? button('Clear filters', 'x-lg', () => {
        state.q = '';
        state.radio = 'all';
        state.iface = null;
        if (filters) filters.querySelector('input').value = '';
        if (radioSelect) radioSelect.node.value = 'all';
        rerender();
      }) : null);
    return [summary, only, tools, body].filter(Boolean);
  },
};
