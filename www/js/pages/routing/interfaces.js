// The Interfaces view of the Routing page: what each network interface contributes to routing (connected networks,
// default route, its tables, static routes and every route that leaves through it), and the programs that add routes.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, cardHead, datagrid, mono, muted } from '../../core/ui.js';
import { interfacesAvailable } from '../index.js';
import { linkTo, originBadge } from './parts.js';
import { originMix } from './model.js';
import { t, tn } from '../../core/i18n.js';

// The icon of an interface, from its protocol and name.
function interfaceIcon(row) {
  if (['pppoe', 'pptp', 'qmi', 'ncm', 'mbim', 'modemmanager'].includes(row.proto) || /wan/.test(row.name)) return 'globe2';
  if (['wireguard', 'xfrm', 'vti', 'gre', 'l2tp'].includes(row.proto)) return 'shield-lock';
  return /^br-/.test(row.device ?? '') || /lan/.test(row.name) ? 'network' : 'ethernet';
}

// The default-route line: each default it contributes, "turned off" when the interface says so, or none.
function defaultText(row, nav) {
  if (row.defaults.length) {
    return h('div', {}, row.defaults.map(r => {
      const via = r.nexthops.find(n => n.dev === row.device)?.via;
      return h('div', {}, badge(`IPv${r.family}`, 'info'), ' ', via ? mono(via) : muted(t('directly')), r.metric != null ? muted(` · ${t('metric {metric}', { metric: r.metric })}`) : null,
        r.table !== 'main' ? [' ', linkTo(r.table, 'Show this table', () => nav.openTable(r.table))] : null,
        r.from ? h('div', { className: 'text-secondary small text-break' }, t('from {source}', { source: r.from })) : null);
    }));
  }
  return row.defaultOff ? badge(t('turned off'), 'warning', 'The interface sets defaultroute to 0, so it adds no default route') : muted(t('none'));
}

// The table a family's routes of this interface go to, as a link.
function tablesText(row, nav) {
  const link = name => linkTo(String(name), 'Show this table', () => nav.openTable(String(name)));
  if (!row.table4 && !row.table6) return link('main');
  return h('span', {}, 'IPv4 ', link(row.table4 ?? 'main'), ' · IPv6 ', link(row.table6 ?? 'main'));
}

// One address per line, or a dash for none.
const addressList = list => (list.length ? h('div', {}, list.map(a => h('div', { className: 'font-monospace text-break' }, a))) : muted('–'));

// One interface.
function interfaceCard(row, statics, nav) {
  const mine = statics.filter(r => r.values.interface === row.name);
  const mix = originMix(row.via);
  return h('div', { className: 'col-xxl-6' }, h('div', { className: 'card h-100 rt-iface', id: `rt-if-${row.name}` },
    cardHead({
      iconName: interfaceIcon(row), title: row.name, subtitle: [row.device, row.proto].filter(Boolean).join(' · ') || null,
      end: h('span', { className: 'd-inline-flex align-items-center gap-2 text-secondary' }, h('span', { className: `status-dot ${row.up ? 'status-dot-animated status-green' : 'status-red'}` }), row.up ? t('up') : t('down')),
    }),
    h('div', { className: 'card-body vstack gap-3' },
      datagrid([
        [t('Connected networks'), addressList(row.subnets)],
        row.delegated.length ? [t('Delegated IPv6 prefix'), addressList(row.delegated)] : null,
        row.assigned.length ? [t('Assigned IPv6 prefix'), addressList(row.assigned)] : null,
        [t('Default route'), defaultText(row, nav)],
        [t('Routing table'), tablesText(row, nav)],
        [t('Metric'), row.metric != null ? String(row.metric) : muted('0')],
        mine.length ? [t('Static routes'), linkTo(tn('{n} route', '{n} routes', mine.length), 'Edit the static routes', () => nav.openStatic())] : null,
      ].filter(Boolean)),
      h('div', { className: 'vstack gap-1' },
        h('div', { className: 'subheader' }, t('Routes leaving through it')),
        row.via.length
          ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, mix.map(([key, count]) => h('span', { className: 'd-inline-flex align-items-center gap-1' },
            originBadge(key), h('span', { className: 'text-secondary small' }, String(count)))),
          linkTo(tn('list {n} route', 'list all {n} routes', row.via.length), 'Show them in All routes', () => nav.openAll({ q: row.device })))
          : muted(t('none'))),
      row.shared.length ? h('div', { className: 'small text-secondary' }, t('Shares the device {device} with {names}.', { device: row.device, names: row.shared.join(', ') })) : null)));
}

// The programs that add routes and rules of their own.
function daemonsCard(data, nav) {
  const bgp = data.routes.filter(r => r.proto === 'bird' && !r.configState).length;
  const sswan = data.rules.find(r => r.table === '220' && r.action === 'lookup');
  const line = (iconName, name, text, action) => h('li', { className: 'list-group-item d-flex align-items-center gap-3' },
    h('span', { className: 'avatar avatar-sm bg-primary-lt' }, icon(iconName, 18)),
    h('div', { className: 'flex-fill' }, h('div', { className: 'fw-medium' }, name), h('div', { className: 'text-secondary small' }, text)), action);
  return h('div', { className: 'card' },
    cardHead({ iconName: 'cpu', title: t('Programs that add routes and rules'), subtitle: t('Besides the interfaces and the static routes') }),
    h('ul', { className: 'list-group list-group-flush' },
      line('router', 'netifd', t('OpenWrt\'s network manager: installs connected, DHCP, PPPoE, VPN and static routes, and their rules.'), null),
      data.bird ? line('diagram-2', 'BIRD', tn('The BGP routing daemon: {n} route in the kernel.', 'The BGP routing daemon: {n} routes in the kernel.', bgp), linkTo(t('open BGP'), 'Show the BGP view', () => nav.openBgp(null))) : null,
      sswan ? line('shield-lock', 'strongSwan', data.charon ? t('IPsec: adds a rule for table 220.') : t('IPsec is not running; its rule for table 220 may be left over.'), linkTo(t('rule {priority}', { priority: sswan.priority }), 'Show this rule', () => nav.openRule(sswan.family, sswan.priority))) : null));
}

// The nodes of the Interfaces view; `rows` come from interfaceRows(), `statics` are the configured static routes.
export function interfacesView(rows, data, statics, nav) {
  return [
    rows.length ? h('div', { className: 'row row-cards' }, rows.map(r => interfaceCard(r, statics, nav))) : h('div', { className: 'card card-body text-secondary' }, t('The router did not report its interfaces.')),
    interfacesAvailable() ? h('div', {}, linkTo(t('Change these settings on the Interfaces page'), 'Open Devices and Interfaces', () => { location.hash = '#interfaces'; })) : null,
    daemonsCard(data, nav),
  ];
}
