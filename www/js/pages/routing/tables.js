// The kernel-routing cards of the Routing page: the routing tables overview, the policy rules, and the route list
// (every route of the selected table, with its next hops, interface, protocol and metric). Tabler's card tables and badges.
import { h, onActivate } from '../../core/dom.js';
import { badge, cardHead, mono, muted } from '../../core/ui.js';
import { legend } from '../../core/forms.js';
import { fmtSpan } from '../../core/format.js';
import { deviceText } from './lookup.js';
import { moreFooter, rich, sortHead, tag } from './parts.js';
import { DROPS, destination, filterRoutes, isDownHop, routeKey, ruleOrigin, sortRoutes, tableLabel, tablesOf } from './model.js';
import { t, tn } from '../../core/i18n.js';

// Rows of the route list shown before "Show all": a router with a large routing table would otherwise draw thousands.
const ROW_LIMIT = 400;

// Badge kind per route type (a plain unicast route needs no badge).
const TYPE_KIND = { local: 'info', broadcast: 'info', multicast: 'info', anycast: 'info', blackhole: 'danger', unreachable: 'danger', prohibit: 'danger', throw: 'warning' };

//#region How the kernel decides

// The short explanation above the rules and tables: the order the kernel works in, and the cases that do not simply
// fall through to the next rule. Priority and table number are different things, which is easy to mix up because the
// well-known ones (0 and 255 for the local table, 32766 and 254 for main) are close. It is always shown, in the Next-hop lookup section.
export function howCard() {
  // One numbered step of the explanation.
  const item = (...kids) => h('li', { className: 'mb-2' }, ...kids);
  return h('div', { className: 'card' },
    cardHead({ iconName: 'info-circle', title: t('How the kernel picks a route') }),
    h('div', { className: 'rt-how card-body' },
      h('ol', { className: 'ps-4 mb-3' },
        item(h('strong', {}, t('Rules first.')), ' ', rich(t('The policy rules are checked from the lowest priority number to the highest. The first rule whose conditions match names a routing table to consult. A priority is only an order; it is not a table number (rule 0 looks up table 255, {local}).'), { local: mono('local') })),
        item(h('strong', {}, t('Routes live in tables.')), ' ', t('Every route, whatever its origin (static, connected, DHCP, BGP), sits in exactly one table, and it is considered only when a rule sends the lookup to that table.')),
        item(h('strong', {}, t('Then the longest prefix.')), ' ', t('Within the table the most specific matching destination wins, whatever its metric. A daemon such as BIRD first chooses its own best paths before exporting them to the kernel.')),
        item(h('strong', {}, t('Then the metric.')), ' ', t('Only between routes to the same destination in the same table, the lower metric wins; a higher metric makes a backup route that is used when the better one is gone (for example because its interface went down). A metric is never compared across tables: the table a rule selects is searched first, whatever the metrics elsewhere. A blank metric on a static route inherits the interface\'s.')),
        item(h('strong', {}, t('No route in that table?')), ' ', t('The kernel goes on to the next rule. If no rule produces a route, the destination is unreachable.')),
        item(h('strong', {}, t('Exceptions.')), ' ', rich(t('A matching blackhole, unreachable or prohibit route, or a rule with such an action, ends the lookup at once. A throw route means "not in this table, keep going". {suppress} counts a too-short match, such as a default route, as a miss.'), { suppress: mono('suppress_prefixlength') }))),
      h('p', { className: 'mb-0' },
        h('strong', {}, t('Where static routes fit.')), ' ',
        rich(t('Static routes are not a stage before or after the rules: each is an entry in one table, shown in the Consulted by column with the rules that look that table up. Its table is the Table option or, when blank, its interface\'s table: {main} unless the interface sets {ip4table} or {ip6table}. Rule 32766 consults {main} after every lower-numbered rule, so a lower-numbered rule that matches and whose table has a matching route wins over all static routes in {main}, even more specific ones, and a table no rule consults is never used. Once applied, netifd installs enabled routes while their interface is up; they compete with the other routes of the same table by longest prefix, then metric (give a backup route a higher metric). Disabled or not-installed entries are labeled and carry no traffic.'), { main: mono('main'), ip4table: mono('ip4table'), ip6table: mono('ip6table') }))));
}

//#endregion

//#region Routing tables

// The routing tables as a list: how many routes each holds and which rules consult it. A click selects the table
// in the route list below (the selector in the command bar changes with it).
export function tablesCard(data, state, rerender) {
  const rows = tablesOf(data).map(entry => {
    const active = state.table === entry.name;
    const pick = () => { state.table = entry.name; rerender(); };
    return h('tr', {
      className: `rt-pick cursor-pointer${active ? ' active table-active' : ''}`, tabIndex: 0, title: t('Show the routes of this table'),
      onclick: pick, onkeydown: onActivate(pick),
    },
    h('td', {}, h('strong', {}, entry.name), entry.id != null && String(entry.id) !== entry.name ? h('span', { className: 'text-secondary' }, ` (${entry.id})`) : null),
    h('td', { className: 'text-secondary' }, entry.role ? t(entry.role) : '–'),
    h('td', {}, entry.rules.length ? h('span', { className: 'badge-list' }, entry.rules.map(p => tag(t('rule {priority}', { priority: p }), t('A policy rule that consults this table')))) : muted(t('none'))),
    h('td', { className: 'num text-end' }, String(entry.v4)),
    h('td', { className: 'num text-end' }, String(entry.v6)));
  });
  return h('div', { className: 'card' },
    cardHead({ iconName: 'list-ul', title: t('Routing tables'), subtitle: tn('{n} table · installed + configured entries · click to list', '{n} tables · installed + configured entries · click to list', rows.length) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover rt-tables' },
      h('thead', {}, h('tr', {}, [t('Table'), t('Used for'), t('Consulted by'), 'IPv4', 'IPv6'].map((c, i) => h('th', { className: i > 2 ? 'text-end' : '' }, c)))),
      h('tbody', {}, rows))));
}

//#endregion

//#region Policy rules

// One rule's matching conditions as outline badges ("from 192.168.1.0/24", "iif br-lan"); a rule matching every packet says so.
function conditions(rule) {
  const sel = rule.selectors.filter(([k, v]) => !(k === 'from' && v === 'all') && !(k === 'to' && v === 'all'));
  if (!sel.length) return muted(t('every packet'));
  return h('span', { className: 'badge-list' }, sel.map(([k, v]) => tag(`${k} ${v}`)));
}

// What a rule does: consult a table, jump to another rule, or drop the packet.
function action(rule, ids) {
  if (rule.action === 'lookup') {
    return h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('look up'), ' ', mono(tableLabel(rule.table, ids)),
      rule.suppress_prefixlength != null ? tag(t('ignore prefixes /{length} or shorter', { length: rule.suppress_prefixlength }), t('Routes with a prefix this short or shorter are ignored')) : null);
  }
  if (rule.action === 'goto') return h('span', {}, t('continue at rule'), ' ', mono(String(rule.goto)));
  return badge(rule.action, rule.action === 'l3mdev' ? 'info' : 'danger', 'Matching packets are not routed');
}

// The policy rules in the order the kernel applies them (lowest priority number first; IPv4 and IPv6 each have
// their own list). The last column says who added each rule, as far as that can be told (see ruleOrigin).
export function rulesCard(data) {
  const rules = [...data.rules].sort((a, b) => a.priority - b.priority || a.family - b.family);
  // The "Added by" cell: muted text for the kernel's own rules, otherwise a badge with the inferred author.
  const origin = rule => {
    const o = ruleOrigin(rule, data);
    return o.kind === 'kernel' ? h('span', { className: 'text-secondary', title: o.title }, t('kernel default')) : badge(o.label === 'unknown' ? t('unknown') : o.label, o.kind === 'unknown' ? 'warning' : 'info', o.title);
  };
  const rows = rules.map(r => h('tr', {},
    h('td', { className: 'num font-monospace' }, String(r.priority)),
    h('td', {}, badge(`IPv${r.family}`, 'info')),
    h('td', {}, conditions(r)),
    h('td', {}, action(r, data.table_ids)),
    h('td', {}, origin(r))));
  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('Policy rules'), subtitle: t('Checked in this order; the first rule that matches decides which table is consulted') }),
    legend([t('Static routes are not listed here: they are routes inside the tables named in the Then column, edited in the static routes below.')]),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover rt-rules' },
      h('thead', {}, h('tr', {}, [t('Priority'), t('Family'), t('Matches'), t('Then'), t('Added by')].map(c => h('th', {}, c)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, className: 'text-secondary' }, t('No policy rules')))))));
}

//#endregion

//#region Route list

// Columns of the route list: `sort` names the sort key (none: the column cannot be sorted) and `w` is the relative width.
const COLS = [
  { key: 'prefix', label: 'Destination', sort: 'prefix', w: 14 },
  { key: 'type', label: 'Type', sort: 'type', w: 7 },
  { key: 'next_hop', label: 'Next hop', sort: 'next_hop', w: 14 },
  { key: 'dev', label: 'Interface', sort: 'dev', w: 12 },
  { key: 'proto', label: 'Protocol', sort: 'proto', w: 8 },
  { key: 'metric', label: 'Metric', sort: 'metric', w: 8 },
  { key: 'src', label: 'Source address', w: 12 },
  { key: 'table', label: 'Table', sort: 'table', w: 7 },
  { key: 'details', label: 'Details', w: 18 },
];

// A flag of a next hop that means trouble is red, the rest are neutral.
const flagChip = flag => {
  const bad = flag === 'dead' || flag === 'linkdown';
  return tag(flag, flag === 'linkdown' ? t('The link of this next hop is down') : flag === 'dead' ? t('The kernel considers this next hop dead') : '', bad ? 'text-danger' : '');
};

// One line of a multi-line cell (a next hop, a device). The lines of the next hop and interface columns stay level with each other.
const hopLine = (...kids) => h('div', { className: 'd-flex align-items-center gap-1', style: 'min-height: 1.75rem' }, ...kids);

// The cells of one route.
function cell(col, r, data, names) {
  switch (col.key) {
    case 'prefix':
      return h('span', {}, h('span', { className: `font-monospace ${r.len === 0 ? 'fw-semibold' : ''}` }, destination(r)),
        r.from ? h('div', { className: 'text-secondary small' }, t('from {source}', { source: r.from })) : null);
    case 'type': return r.type === 'unicast' ? muted('unicast') : badge(r.type, TYPE_KIND[r.type] ?? '');
    case 'next_hop':
      if (DROPS.includes(r.type)) return muted(t('dropped'));
      if (r.type === 'local') return muted(t('this router'));
      if (['broadcast', 'multicast', 'anycast'].includes(r.type)) return muted('–');
      return r.nexthops.length
        ? h('div', {}, r.nexthops.map(n => hopLine(n.via ? mono(n.via) : muted(t('directly connected')),
          r.nexthops.length > 1 && n.weight != null ? muted(` ×${n.weight}`) : null)))
        : muted('–');
    case 'dev': return r.nexthops.length ? h('div', {}, r.nexthops.map(n => hopLine(deviceText(n.dev, names)))) : muted('–');
    case 'proto': return r.proto ?? muted('–');
    case 'metric': return r.metric ?? muted('–');
    case 'src': return r.src ? mono(r.src) : muted('–');
    case 'table': return tableLabel(r.table, data.table_ids);
    default: {
      const bits = [
        r.scope && r.scope !== 'universe' ? tag(`scope ${r.scope}`) : null,
        r.expires != null ? tag(t('expires in {time}', { time: fmtSpan(r.expires) })) : null,
        r.pref ? tag(`pref ${r.pref}`) : null,
        r.mtu != null ? tag(`mtu ${r.mtu}`) : null,
        ...(r.configured ? [tag(t('configured static'), r.configured.join(', ')), badge(t(r.configState ?? 'installed'), r.configState === 'disabled' ? '' : r.configState ? 'warning' : 'success')] : []),
        ...[...new Set(r.nexthops.flatMap(n => n.flags))].map(flagChip),
      ].filter(Boolean);
      return bits.length ? h('span', { className: 'badge-list' }, bits) : muted('–');
    }
  }
}

// The route list sorted by one column, kept from the last draw: typing in the filter box or switching the table redraws the card
// from the same data, and sorting tens of thousands of routes again for each keystroke would be wasted work. Filtering a sorted
// list gives the same order as sorting the filtered list, so only the filter runs per draw.
let sortMemo = { routes: null, key: '', dir: 0, list: [] };

// `routes` sorted by `sort` ({ key, dir }), from the memo when the same list and order were drawn last.
function sortedRoutes(routes, sort) {
  if (sortMemo.routes !== routes || sortMemo.key !== sort.key || sortMemo.dir !== sort.dir) {
    sortMemo = { routes, key: sort.key, dir: sort.dir, list: sortRoutes(routes, sort) };
  }
  return sortMemo.list;
}

// The route list card: the routes that pass the page's filters (family, table, text), sorted by the clicked
// column. `hitKey` is the key of the route the next-hop lookup matched; that row is highlighted.
export function routesCard(data, state, rerender, names, hitKey) {
  const filtered = filterRoutes(sortedRoutes(data.routes, state.rsort), { q: state.rq, family: state.family, table: state.table }, names);
  const shown = state.all ? filtered : filtered.slice(0, ROW_LIMIT);
  const total = COLS.reduce((n, c) => n + c.w, 0);

  const head = COLS.map(col => (col.sort ? sortHead(t(col.label), col.sort, state.rsort, sort => { state.rsort = sort; rerender(); }) : h('th', {}, t(col.label))));
  const rows = shown.map(r => {
    const hit = !r.configState && hitKey === routeKey(r);
    const down = r.nexthops.some(isDownHop);
    return h('tr', { className: `${hit ? 'rt-hit table-success' : ''} ${down ? 'rt-down table-danger' : ''}`.trim() },
      COLS.map(c => h('td', { className: c.key === 'details' ? '' : 'text-truncate' }, cell(c, r, data, names))));
  });

  const scope = state.table === 'all' ? t('all tables') : t('table {name}', { name: tableLabel(state.table, data.table_ids) });
  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('Routes'), subtitle: t('{shown} of {total} routes · {scope}', { shown: filtered.length, total: data.routes.length, scope }) }),
    legend([t('Installed routes of every origin, plus configured static routes. Entries labeled disabled, not installed or state unknown are configuration only, not active forwarding entries. The table and family filters also apply to static routes.')]),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover rt-routes', style: 'table-layout: fixed; min-width: 1100px' },
      h('colgroup', {}, COLS.map(c => h('col', { style: `width:${(c.w / total * 100).toFixed(2)}%` }))),
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: COLS.length, className: 'text-secondary' }, t('No routes match the filter')))))),
    filtered.length > shown.length
      ? moreFooter(t('Showing the first {shown} of {total} routes.', { shown: shown.length, total: filtered.length }), t('Show all {total}', { total: filtered.length }), () => { state.all = true; rerender(); })
      : null);
}

//#endregion
