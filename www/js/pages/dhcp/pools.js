// The panels of the interface pools (one `dhcp` section of /etc/config/dhcp each) and of the odhcpd daemon on the DHCP page. A pool's panel shows what it
// serves; its options are edited in the side panel (drawers.js), as the zones of the DNS resolver are. The daemon's few options are in its panel.
import { h } from '../../core/dom.js';
import { alert, badge, button, cardHead, datagrid, extraOptions, mono, muted, rollbackBadge } from '../../core/ui.js';
import { DAEMON_FIELDS, GLOBAL_FIELDS } from './schema.js';
import { poolRange, poolValue, removePool, restorePool } from './model.js';
import { controlFor, inColumns } from './fields.js';

// The options of a section that the option tables do not describe, read only: options of other programs that read the same
// file, and ones odhcpd reads without documenting them.
const extras = extra => extraOptions(extra.map(e => [e.key, e.value]), '/etc/config/dhcp', 'dhcp-extra');

// The address range a pool's DHCPv4 server hands out (start and limit are offsets in the subnet), or null when it is not a server or has no subnet.
function rangeOf(ctx, pool) {
  const v4 = pool.info?.v4;
  if (!v4 || poolValue(ctx.draft, pool.section, 'dhcpv4') !== 'server') return null;
  const r = poolRange(v4.address, v4.mask, +poolValue(ctx.draft, pool.section, 'start'), +poolValue(ctx.draft, pool.section, 'limit'));
  return r && !r.outside ? r : null;
}

// The one-line description of a pool: subnet, then each service with its mode.
function describe(ctx, pool) {
  const val = key => poolValue(ctx.draft, pool.section, key);
  const v4 = pool.info?.v4;
  const r = rangeOf(ctx, pool);
  const parts = [v4 ? `${v4.address}/${v4.mask}` : 'no IPv4 address', r ? `DHCPv4 ${r.first} – ${r.last} (${r.count})` : `DHCPv4 ${val('dhcpv4')}`, `DHCPv6 ${val('dhcpv6')}`, `RA ${val('ra')}`];
  if (val('ndp') !== 'disabled') parts.push(`NDP ${val('ndp')}`);
  return parts.join(' · ');
}

// The words under a pool's name in the list on the left: the services it is a server for.
export function poolBlurb(ctx, pool) {
  if (pool.removed) return 'removed when saved';
  if (pool.isNew) return 'new, not saved yet';
  const on = [['dhcpv4', 'DHCPv4'], ['dhcpv6', 'DHCPv6'], ['ra', 'RA']].filter(([k]) => poolValue(ctx.draft, pool.section, k) === 'server').map(([, t]) => t);
  return on.length ? on.join(' · ') : 'serves nothing';
}

// The header of a pool's panel: its name and what it serves, its state, and the buttons for its options and for removing it (or taking the removal back).
export function poolHead(ctx, pool) {
  const off = pool.removed;
  const state = pool.isNew ? badge('new', 'info', 'not saved yet') : off ? badge('to be removed', 'danger') : null;
  const settings = button('Settings', 'gear', () => ctx.openPool(pool.section), 'btn-outline-secondary', { disabled: off, title: `Every option of the pool ${pool.iface}` });
  const remove = off
    ? button('Undo', 'arrow-counterclockwise', () => { restorePool(ctx.draft, pool.section); ctx.touched(); ctx.redraw(); })
    : button(pool.isNew ? 'Discard' : 'Remove', 'trash', () => { removePool(ctx.draft, pool.section); ctx.touched(); ctx.redraw(); }, 'btn-outline-secondary',
      { disabled: !ctx.canEdit, title: pool.isNew ? 'Throw this pool away' : `Stop serving ${pool.iface} and delete this pool` });
  return cardHead({ iconName: off ? 'trash' : 'ethernet', tone: off ? 'danger' : 'primary', title: `Pool ${pool.iface}`, subtitle: off ? null : describe(ctx, pool), end: [rollbackBadge(30), state, settings, remove] });
}

// The body of a pool's panel: what it serves and who holds a lease on it now. The options are in the side panel.
export function poolBody(ctx, pool) {
  if (pool.removed) return muted(`Pool ${pool.iface} is removed when you save: DHCP and router advertisements stop on that interface.`);
  const val = key => poolValue(ctx.draft, pool.section, key);
  const v4 = pool.info?.v4;
  const range = rangeOf(ctx, pool);
  const leases4 = ctx.data.leases4.filter(l => l.iface === pool.iface).length;
  const leases6 = ctx.data.leases6.filter(l => l.iface === pool.iface).length;
  return h('div', { className: 'vstack gap-3' },
    pool.isNew ? alert('info', 'info-circle', null, 'This pool is not saved yet. Review it in the bell at the top and save, and odhcpd serves it; the leases show here once it does. Settings changes it before that.') : null,
    datagrid([
      ['Network device', pool.info?.device ? mono(pool.info.device) : muted('not known')],
      ['IPv4 subnet', v4 ? mono(`${v4.address}/${v4.mask}`) : muted('no IPv4 address')],
      ['DHCPv4', val('dhcpv4')],
      range ? ['Address range', h('span', {}, mono(`${range.first} – ${range.last}`), h('span', { className: 'text-secondary small ms-2' }, `${range.count} addresses`))] : null,
      ['DHCPv6', val('dhcpv6')],
      ['Router advertisements', val('ra')],
      ['Neighbor discovery proxy', val('ndp')],
      pool.isNew ? null : ['Leases now', `${leases4} DHCPv4 · ${leases6} DHCPv6`],
    ]),
    h('div', { className: 'text-secondary small' }, pool.isNew ? 'A new dhcp section.' : `The dhcp section "${pool.section}" of /etc/config/dhcp.`),
    extras(pool.extra));
}

// The header of the daemon's panel: whether odhcpd runs, and the main switches.
export function daemonHead(ctx) {
  const running = ctx.data.daemonRunning;
  const d = ctx.draft.daemon;
  return cardHead({
    iconName: 'cpu', title: 'odhcpd daemon',
    subtitle: `${d.maindhcp ? 'main DHCPv4 server' : 'not the main DHCPv4 server'} · log level ${d.loglevel === '' ? `${DAEMON_FIELDS.find(f => f.key === 'loglevel').default} (default)` : d.loglevel}`,
    end: [rollbackBadge(30), running == null ? muted('state not available') : badge(running ? 'running' : 'not running', running ? 'success' : 'danger')],
  });
}

// The daemon's options, in its panel: the odhcpd section of /etc/config/dhcp and the server DUID (kept in the network config).
export function daemonBody(ctx) {
  const fields = [
    ...DAEMON_FIELDS.map(f => controlFor(ctx, f, `daemon:${f.key}`, ctx.draft.daemon)),
    ...GLOBAL_FIELDS.map(f => controlFor(ctx, f, `globals:${f.key}`, ctx.draft.globals)),
  ];
  return h('div', { className: 'vstack gap-3' },
    h('p', { className: 'text-secondary small mb-0' }, 'The daemon that serves DHCPv4, DHCPv6 and router advertisements. These are the odhcpd section of /etc/config/dhcp, and the server DUID of /etc/config/network; the pools are the dhcp sections.'),
    h('div', { className: 'row g-3' }, inColumns(fields)),
    extras(ctx.data.daemon.extra));
}
