// The clients card of the DHCP page: the static leases (the `host` sections of /etc/config/dhcp) and the leases handed out right
// now, as one list with one row per client (model.js clientList). A row shows the client's name and identity, its DHCPv4 address
// and its DHCPv6 addresses and delegated prefixes, whether it is static or dynamic, and when its lease expires. The options of a static lease are edited in the
// side panel (drawers.js), which the cogwheel of its row opens; a dynamic client has a Make static button that opens the same panel with what is known of it. Editing
// happens in the draft (see model.js); nothing is written until the review in the bell is saved.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { fmtSpan, ipNum } from '../../core/format.js';
import { badge, button, cardHead, mono, muted, rollbackBadge } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { t } from '../../core/i18n.js';
import { openTool, toolboxAvailable } from '../index.js';
import { openClientDrawer } from '../../core/clientdrawer.js';
import { clientList, hostNorm, staticFrom } from './model.js';
import { rowClass, settingsButton } from './rows.js';

// What the type filter offers, as [value, label] pairs.
export const CLIENT_TYPES = [['all', 'All clients'], ['static', 'Static leases'], ['dynamic', 'Dynamic leases'], ['idle', 'Static, no lease now']];

// Whether a client passes the filter ({ q, iface, type }): the interface and the type must match, and every word of the text
// must appear somewhere in the client's texts.
export function passes(filter, client, texts) {
  const held = client.v4.length + client.v6.length > 0;
  if (filter.iface !== 'all' && filter.iface !== client.iface) return false;
  if (filter.type === 'static' && !client.row) return false;
  if (filter.type === 'dynamic' && client.row) return false;
  if (filter.type === 'idle' && !(client.row && !held)) return false;
  const hay = texts.join(' ').toLowerCase();
  return filter.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

// How long a lease or lifetime still lasts.
const expires = seconds => (seconds == null ? muted('–') : fmtSpan(Math.max(0, seconds)));

// How many ordinary /64 LAN prefixes fit in a delegated prefix. Very large legacy allocations are left unlabelled.
const prefixSize = length => Number.isInteger(length) && length >= 48 && length <= 64
  ? `${2 ** (64 - length)} × /64`
  : '';

// The preferred and valid lifetimes of an address or prefix, as a readable line.
const lifetimes = x => `preferred ${x.preferred == null ? '–' : fmtSpan(Math.max(0, x.preferred))}, valid ${x.valid == null ? '–' : fmtSpan(Math.max(0, x.valid))}`;

// The words a client can be found by in the search box.
function searchText(c) {
  const v6 = c.v6.flatMap(l => [...l.addresses.map(a => a.address), ...l.prefixes.map(p => `${p.address}/${p.length}`)]);
  return [c.name, c.iface, c.ip, ...c.macs, ...c.duids, ...c.v4.map(l => l.address), ...v6, c.row ? 'static' : 'dynamic',
    c.v6.some(l => l.addresses.length) ? 'IA_NA' : '', c.v6.some(l => l.prefixes.length) ? 'IA_PD' : ''];
}

// The first cell: the name and, under it, the MAC address (or the DUID of a client known only by DHCPv6); clicking opens Client 360°.
function identity(c) {
  const id = c.macs.length ? c.macs.join(' ') : c.duids[0] ?? '';
  const open = () => openClientDrawer({
    mac: c.macs[0] ?? null,
    ip: c.v4[0]?.address ?? (c.ip && c.ip !== 'ignore' ? c.ip : null),
    ips: [...c.v4.map(l => l.address), ...c.v6.flatMap(l => l.addresses.map(a => a.address))],
    name: c.name || null,
  });
  return h('div', { className: 'd-flex flex-column cursor-pointer', style: 'min-width: 9rem', role: 'button', tabIndex: 0, title: t('Inspect client 360°'), onclick: open, onkeydown: onActivate(open) },
    h('span', { className: 'fw-medium text-truncate', style: 'max-width: 16rem' }, c.name || muted('Unknown device')),
    id ? h('span', { className: 'dhcp-client-id font-monospace small text-secondary text-truncate d-block', style: 'max-width: 13rem', title: c.macs.length ? t('MAC address') : t('DHCPv6 client identifier (DUID)') }, id) : null);
}

// The DHCPv4 cell: the addresses the client holds, or the address its static lease gives it.
function addressV4(c) {
  if (c.v4.length) return h('div', { className: 'd-flex flex-column gap-1 text-nowrap' }, c.v4.map(l => h('div', { title: l.iface }, copyValue(l.address))));
  if (c.ip === 'ignore') return badge('ignored', 'warning', 'odhcpd ignores DHCPv4 requests from this client');
  if (c.ip) return h('div', { className: 'text-nowrap', title: t('The address this static lease gives the client') }, copyValue(c.ip));
  return muted('–');
}

// The DHCPv6 cell: addresses (IA_NA) and delegated prefixes (IA_PD) with their size, or the host ID a static lease gives.
function addressV6(c) {
  const rows = c.v6.flatMap(l => [
    ...l.addresses.map(a => h('div', { className: 'd-flex align-items-baseline flex-wrap gap-2', title: lifetimes(a) },
      copyValue(a.address), h('span', { className: 'text-secondary small text-nowrap', title: t('IPv6 address association (IA_NA)') }, 'IA_NA'))),
    ...l.prefixes.map(p => h('div', { className: 'd-flex align-items-baseline flex-wrap gap-2', title: lifetimes(p) },
      copyValue(`${p.address}/${p.length}`), h('span', { className: 'text-secondary small text-nowrap', title: t('Delegated IPv6 prefix (IA_PD)') }, [prefixSize(p.length), 'IA_PD'].filter(Boolean).join(' · ')))),
  ]);
  if (rows.length) return h('div', { className: 'd-flex flex-column gap-1 text-nowrap' }, rows);
  const hostid = c.row ? hostNorm(c.row.values).hostid : '';
  if (hostid === 'ignore') return badge('ignored', 'warning', 'odhcpd ignores DHCPv6 requests from this client');
  return hostid ? h('div', { title: t('The interface identifier this static lease gives the client') }, mono(`::${hostid}`)) : muted('–');
}

// The state cell: prioritized draft state, static/dynamic lease kind, and attention warnings (DHCPv6 IA_NA/IA_PD live in the IPv6 column).
function states(c) {
  const row = c.row;
  const held = c.v4.length + c.v6.length > 0;
  return h('span', { className: 'badge-list' },
    row?.removed ? badge('to be removed', 'danger', 'Will be deleted when changes are saved') : null,
    row && row.section == null && !row.removed ? badge('new', 'info', 'not saved yet') : null,
    row ? badge([icon('pin-angle-fill', 11), t('static')], 'success', 'a static lease in the configuration') : badge('dynamic', 'info', 'handed out from a pool'),
    row && !held && !row.removed && row.section != null ? badge('no lease now', '', 'the client does not hold a lease at the moment') : null,
    c.v4.some(l => l.flags.includes('broken-hostname')) || c.v6.some(l => l.flags.includes('broken-hostname')) ? badge('bad hostname', 'warning', 'the client sent a hostname that odhcpd could not use') : null);
}

// A small icon-only button of a row.
const iconButton = (name, onclick, label, props = {}, variant = 'btn-ghost-secondary') => button('', name, onclick, `btn-icon ${variant}`, { title: label, ariaLabel: label, ...props });

// The Toolbox buttons of a client (the Toolbox is an optional package): Ping when it holds an IPv4 address, and Wake for a saved
// static lease with a MAC address that holds no lease now.
function toolButtons(c) {
  if (!toolboxAvailable()) return [];
  const address = c.v4[0]?.address;
  const mac = c.row && c.row.section != null && !c.row.removed && !c.v4.length && !c.v6.length ? c.macs[0] : null;
  return [
    address ? iconButton('activity', () => openTool('ping', address), `Ping ${address}`, { title: `Ping ${address} in the Toolbox` }) : null,
    mac ? iconButton('lightning-charge-fill', () => openTool('wol', mac), 'Wake this client', { title: 'Send a Wake-on-LAN packet to this client in the Toolbox' }) : null,
  ];
}

// The buttons of a row: the Toolbox ones, then the cogwheel and remove (or undo) for a static lease, Make static for a dynamic client.
function actions(ctx, c) {
  const row = c.row;
  const tools = toolButtons(c);
  const list = (...nodes) => h('span', { className: 'btn-list flex-nowrap justify-content-end' }, ...nodes);
  if (!row) return list(...tools, ctx.canEdit ? button('Make static', 'pin-angle-fill', () => ctx.openHost(null, staticFrom({ hosts: [], next: 0 }, c).values), 'btn-outline-secondary', { title: 'Keep this client\'s address and name with a static lease' }) : null);
  if (row.removed) return button('Undo', 'arrow-counterclockwise', () => { row.removed = false; ctx.touched(); ctx.redraw(); });
  const settings = settingsButton(() => ctx.openHost(row.key), 'Static lease settings', { disabled: !ctx.canEdit });
  const remove = iconButton('x-lg', () => {
    if (row.section == null) ctx.draft.hosts.splice(ctx.draft.hosts.indexOf(row), 1);
    else row.removed = true;
    ctx.touched();
    ctx.redraw();
  }, 'Remove this static lease', { disabled: !ctx.canEdit }, 'btn-ghost-danger');
  return list(...tools, settings, remove);
}

// Persistent column sort for the DHCP clients table.
const sortState = { key: null, dir: 1 };
const expiryOf = c => c.v4[0]?.valid ?? c.v6[0]?.valid ?? null;
const SORT_COLS = [
  ['name', 'Client', c => (c.name || '').toLowerCase()],
  ['iface', 'Interface', c => (c.iface || '').toLowerCase()],
  ['v4', 'IPv4', c => ipNum(c.v4[0]?.address ?? (c.ip && c.ip !== 'ignore' ? c.ip : ''))],
  [null, 'IPv6', null],
  ['state', 'State', c => (c.row ? (c.v4.length + c.v6.length ? 0 : 1) : 2)],
  ['expiry', 'Expires in', c => expiryOf(c) ?? -1],
];

// One client's row.
function clientRow(ctx, c) {
  const expiry = expires(expiryOf(c));
  const attrs = c.row ? { id: `dhcp-host-${c.row.key}` } : {};
  return h('tr', { className: c.row ? rowClass(c.row, ctx.active === `host:${c.row.key}`) : '', ...attrs },
    h('td', {}, identity(c)), h('td', {}, c.iface || muted('–')), h('td', {}, addressV4(c)), h('td', {}, addressV6(c)),
    h('td', {}, states(c)), h('td', { className: 'num' }, expiry), h('td', { className: 'text-end' }, actions(ctx, c)));
}

// The whole card. `filter` is { q, iface, type }, `controls` the search box and the two selects that edit it.
export function clientsCard(ctx, filter, { controls }) {
  const all = clientList(ctx.data, ctx.draft);
  const filtered = all.filter(c => passes(filter, c, searchText(c)));
  const activeCol = SORT_COLS.find(([k]) => k && k === sortState.key);
  const shown = activeCol
    ? [...filtered].sort((a, b) => {
      const x = activeCol[2](a), y = activeCol[2](b);
      return (x < y ? -1 : x > y ? 1 : 0) * sortState.dir;
    })
    : filtered;
  const add = button('Add static lease', 'plus-lg', () => ctx.openHost(null), 'btn-outline-primary', { disabled: !ctx.canEdit });
  const statics = all.filter(c => c.row && !c.row.removed).length;
  const clearFilters = () => {
    filter.q = '';
    filter.iface = 'all';
    filter.type = 'all';
    const box = controls.search?.querySelector?.('input');
    if (box) { box.value = ''; controls.search.classList.remove('has-value'); }
    if (controls.iface?.node) controls.iface.node.value = 'all';
    if (controls.type?.node) controls.type.node.value = 'all';
    ctx.redraw();
  };
  const body = shown.length
    ? shown.map(c => clientRow(ctx, c))
    : [h('tr', {}, h('td', { colSpan: 7, className: 'text-secondary py-3' },
      all.length
        ? h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('No client matches the filter.'), button('Clear filters', 'x-lg', clearFilters))
        : t('No clients and no static leases.')))];
  const head = [
    ...SORT_COLS.map(([key, label]) => {
      if (!key) return h('th', {}, t(label));
      const active = sortState.key === key;
      return h('th', {}, h('button', {
        type: 'button',
        className: `table-sort${active ? (sortState.dir > 0 ? ' asc' : ' desc') : ''}`,
        title: t('Sort'),
        onclick: () => { sortState.dir = active ? -sortState.dir : 1; sortState.key = key; ctx.redraw(); },
      }, t(label)));
    }),
    h('th', {}),
  ];
  return h('div', { className: 'card' },
    cardHead({ iconName: 'laptop', title: 'DHCP clients', subtitle: `${shown.length} of ${all.length} · ${statics} static lease${statics === 1 ? '' : 's'}`, end: [rollbackBadge(30), add] }),
    h('div', { className: 'card-body border-bottom d-flex flex-wrap align-items-center gap-2' },
      h('div', { className: 'flex-grow-1', style: 'min-width: 14rem; max-width: 28rem' }, controls.search), controls.iface.node, controls.type.node),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover dhcp-clients' },
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, body))),
    h('p', { className: 'text-secondary small card-footer mb-0' },
      t('Each client is one row: the DHCPv4 and DHCPv6 leases it holds now, joined to its static lease when it has one. Make static keeps a dynamic client\'s name and address; the cogwheel opens every option of a static lease. Changes are applied with the review in the bell at the top.')));
}
