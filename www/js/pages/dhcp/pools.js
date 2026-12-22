// The panels of the interface pools (one `dhcp` section of /etc/config/dhcp each) and of the odhcpd daemon on the DHCP page. A pool's panel shows what it
// serves; its options are edited in the side panel (drawers.js), as the zones of the DNS resolver are. The daemon's few options are in its panel.
import { h } from '../../core/dom.js';
import { alert, badge, button, cardHead, datagrid, extraOptions, mono, muted, rollbackBadge } from '../../core/ui.js';
import { DAEMON_FIELDS, GLOBAL_FIELDS } from './schema.js';
import { poolRange, poolValue, removePool, restorePool } from './model.js';
import { controlFor, inColumns } from './fields.js';
import { t, tn } from '../../core/i18n.js';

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
  const parts = [v4 ? `${v4.address}/${v4.mask}` : t('no IPv4 address'), r ? `DHCPv4 ${r.first} – ${r.last} (${r.count})` : `DHCPv4 ${t(val('dhcpv4'))}`, `DHCPv6 ${t(val('dhcpv6'))}`, `RA ${t(val('ra'))}`];
  if (val('ndp') !== 'disabled') parts.push(`NDP ${t(val('ndp'))}`);
  return parts.join(' · ');
}

// The words under a pool's name in the list on the left: the services it is a server for.
export function poolBlurb(ctx, pool) {
  if (pool.removed) return t('removed when saved');
  if (pool.isNew) return t('new, not saved yet');
  const on = [['dhcpv4', 'DHCPv4'], ['dhcpv6', 'DHCPv6'], ['ra', 'RA']].filter(([k]) => poolValue(ctx.draft, pool.section, k) === 'server').map(([, name]) => name);
  return on.length ? on.join(' · ') : t('serves nothing');
}

// The header of a pool's panel: its name and what it serves, its state, and the buttons for its options and for removing it (or taking the removal back).
export function poolHead(ctx, pool) {
  const off = pool.removed;
  const state = pool.isNew ? badge(t('new'), 'info', 'not saved yet') : off ? badge(t('to be removed'), 'danger') : null;
  const settings = button(t('Settings'), 'gear', () => ctx.openPool(pool.section), 'btn-outline-secondary', { disabled: off, title: t('Every option of the pool {name}', { name: pool.iface }) });
  const remove = off
    ? button(t('Undo'), 'arrow-counterclockwise', () => { restorePool(ctx.draft, pool.section); ctx.touched(); ctx.redraw(); })
    : button(pool.isNew ? t('Discard') : t('Remove'), 'trash', () => { removePool(ctx.draft, pool.section); ctx.touched(); ctx.redraw(); }, 'btn-outline-secondary',
      { disabled: !ctx.canEdit, title: pool.isNew ? t('Throw this pool away') : t('Stop serving {name} and delete this pool', { name: pool.iface }) });
  return cardHead({ iconName: off ? 'trash' : 'ethernet', tone: off ? 'danger' : 'primary', title: t('Pool {name}', { name: pool.iface }), subtitle: off ? null : describe(ctx, pool), end: [state, settings, remove] });
}

// The body of a pool's panel: what it serves and who holds a lease on it now. The options are in the side panel.
export function poolBody(ctx, pool) {
  if (pool.removed) return muted(t('Pool {name} is removed when you save: DHCP and router advertisements stop on that interface.', { name: pool.iface }));
  const val = key => poolValue(ctx.draft, pool.section, key);
  const v4 = pool.info?.v4;
  const range = rangeOf(ctx, pool);
  const leases4 = ctx.data.leases4.filter(l => l.iface === pool.iface).length;
  const leases6 = ctx.data.leases6.filter(l => l.iface === pool.iface).length;
  return h('div', { className: 'vstack gap-3' },
    pool.isNew ? alert('info', 'info-circle', null, t('This pool is not saved yet. Review it in the bell at the top and save, and odhcpd serves it; the leases show here once it does. Settings changes it before that.')) : null,
    datagrid([
      [t('Network device'), pool.info?.device ? mono(pool.info.device) : muted(t('not known'))],
      [t('IPv4 subnet'), v4 ? mono(`${v4.address}/${v4.mask}`) : muted(t('no IPv4 address'))],
      ['DHCPv4', t(val('dhcpv4'))],
      range ? [t('Address range'), h('span', {}, mono(`${range.first} – ${range.last}`), h('span', { className: 'text-secondary small ms-2' }, tn('{n} address', '{n} addresses', range.count)))] : null,
      ['DHCPv6', t(val('dhcpv6'))],
      [t('Router advertisements'), t(val('ra'))],
      [t('Neighbor discovery proxy'), t(val('ndp'))],
      pool.isNew ? null : [t('Leases now'), `${leases4} DHCPv4 · ${leases6} DHCPv6`],
    ]),
    h('div', { className: 'text-secondary small' }, pool.isNew ? t('A new dhcp section.') : t('The dhcp section "{section}" of /etc/config/dhcp.', { section: pool.section })),
    extras(pool.extra));
}

// The header of the daemon's panel: whether odhcpd runs, and the main switches.
export function daemonHead(ctx) {
  const running = ctx.data.daemonRunning;
  const d = ctx.draft.daemon;
  return cardHead({
    iconName: 'cpu', title: t('odhcpd daemon'),
    subtitle: `${d.maindhcp ? t('main DHCPv4 server') : t('not the main DHCPv4 server')} · ${t('log level {level}', { level: d.loglevel === '' ? t('{value} (default)', { value: DAEMON_FIELDS.find(f => f.key === 'loglevel').default }) : d.loglevel })}`,
    end: [rollbackBadge(30), running == null ? muted(t('state not available')) : badge(running ? t('running') : t('not running'), running ? 'success' : 'danger')],
  });
}

// The daemon's options, in its panel: the odhcpd section of /etc/config/dhcp and the server DUID (kept in the network config).
export function daemonBody(ctx) {
  const fields = [
    ...DAEMON_FIELDS.map(f => controlFor(ctx, f, `daemon:${f.key}`, ctx.draft.daemon)),
    ...GLOBAL_FIELDS.map(f => controlFor(ctx, f, `globals:${f.key}`, ctx.draft.globals)),
  ];
  return h('div', { className: 'vstack gap-3' },
    h('p', { className: 'text-secondary small mb-0' }, t('The daemon that serves DHCPv4, DHCPv6 and router advertisements. These are the odhcpd section of /etc/config/dhcp, and the server DUID of /etc/config/network; the pools are the dhcp sections.')),
    h('div', { className: 'row g-3' }, inColumns(fields)),
    extras(ctx.data.daemon.extra));
}
