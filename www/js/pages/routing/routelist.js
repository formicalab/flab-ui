// The route lists of the Routing page: "All routes" (sortable, filtered by the command bar) and the list of one routing
// table (in the order a lookup prefers them, with the repeated IPv6 entries folded away). Devices, tables, BIRD routes
// and static routes are links to where they are explained or edited. Tabler's card tables and badges.
import { h } from '../../core/dom.js';
import { badge, cardHead, mono, muted } from '../../core/ui.js';
import { legend } from '../../core/forms.js';
import { fmtSpan } from '../../core/format.js';
import { badgeButton, linkTo, moreFooter, originBadge, sortHead, tag } from './parts.js';
import { DROPS, ORIGINS, destination, filterRoutes, isDownHop, isNoise, matchOrder, originOf, routeKey, sortRoutes, tableLabel } from './model.js';
import { t, tn } from '../../core/i18n.js';

// Rows of a route list shown before "Show all": a router with a large routing table would otherwise draw thousands.
const ROW_LIMIT = 400;

// Badge kind per route type (a plain unicast route needs no badge).
const TYPE_KIND = { local: 'info', broadcast: 'info', multicast: 'info', anycast: 'info', blackhole: 'danger', unreachable: 'danger', prohibit: 'danger', throw: 'warning' };

// Columns of "All routes"; `sort` names the sort key.
const ALL_COLS = [
  { key: 'prefix', label: 'Destination', sort: 'prefix' },
  { key: 'type', label: 'Type', sort: 'type' },
  { key: 'next_hop', label: 'Next hop', sort: 'next_hop' },
  { key: 'dev', label: 'Interface', sort: 'dev' },
  { key: 'proto', label: 'Protocol', sort: 'proto' },
  { key: 'metric', label: 'Metric', sort: 'metric' },
  { key: 'src', label: 'Source address' },
  { key: 'table', label: 'Table', sort: 'table' },
  { key: 'details', label: 'Details' },
];

// Columns of one table's list: the same facts without the table, with the origin in words.
const TABLE_COLS = [
  { key: 'prefix', label: 'Destination' },
  { key: 'next_hop', label: 'Next hop' },
  { key: 'dev', label: 'Interface' },
  { key: 'origin', label: 'Learned from' },
  { key: 'metric', label: 'Metric' },
  { key: 'type', label: 'Type' },
  { key: 'src', label: 'Source address' },
  { key: 'details', label: 'Details' },
];

//#region Cells

// A device and, as a link to the Interfaces view, its logical interface name.
export function deviceLink(dev, names, nav) {
  if (!dev) return muted('–');
  const logical = names.get(dev);
  return h('span', { className: 'd-inline-flex align-items-center gap-2 text-nowrap' }, mono(dev),
    logical ? badgeButton(logical, 'Show this interface', () => nav.openInterface(logical)) : null);
}

// A flag of a next hop that means trouble is red, the rest are neutral.
const flagChip = flag => {
  const bad = flag === 'dead' || flag === 'linkdown';
  return tag(flag, flag === 'linkdown' ? t('The link of this next hop is down') : flag === 'dead' ? t('The kernel considers this next hop dead') : '', bad ? 'text-danger' : '');
};

// One line of a multi-line cell (a next hop, a device). The lines of the next hop and interface columns stay level with each other.
const hopLine = (...kids) => h('div', { className: 'd-flex align-items-center gap-1', style: 'min-height: 1.75rem' }, ...kids);

// The cells of one route. `ctx` is { data, names, nav }.
function cell(key, r, { data, names, nav }) {
  switch (key) {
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
    case 'dev': return r.nexthops.length ? h('div', {}, r.nexthops.map(n => hopLine(deviceLink(n.dev, names, nav)))) : muted('–');
    case 'proto': {
      const color = ORIGINS[originOf(r)].color;
      return h('span', { className: 'd-inline-flex align-items-center gap-2' }, h('span', { className: `legend bg-${color}` }),
        originOf(r) === 'bgp' && nav.openBgp ? linkTo(r.proto, 'Show this route in the BGP view', () => nav.openBgp(r)) : r.proto ?? muted('–'));
    }
    case 'origin': {
      const origin = originOf(r);
      const open = origin === 'bgp' && nav.openBgp ? () => nav.openBgp(r) : origin === 'static' && r.configured ? () => nav.editStatic(r.configured[0]) : null;
      return originBadge(origin, open, r.proto ? `proto ${r.proto}` : '');
    }
    case 'metric': return r.metric ?? muted('–');
    case 'src': return r.src ? mono(r.src) : muted('–');
    case 'table': return linkTo(tableLabel(r.table, data.table_ids), 'Show this table', () => nav.openTable(r.table, routeKey(r)));
    default: {
      const bits = [
        r.scope && r.scope !== 'universe' ? tag(`scope ${r.scope}`) : null,
        r.expires != null ? tag(t('expires in {time}', { time: fmtSpan(r.expires) })) : null,
        r.pref ? tag(`pref ${r.pref}`) : null,
        r.mtu != null ? tag(`mtu ${r.mtu}`) : null,
        ...(r.configured ? [badgeButton('configured static', 'Edit this static route', () => nav.editStatic(r.configured[0]), ''), badge(t(r.configState ?? 'installed'), r.configState === 'disabled' ? '' : r.configState ? 'warning' : 'success')] : []),
        ...[...new Set(r.nexthops.flatMap(n => n.flags))].map(flagChip),
      ].filter(Boolean);
      return bits.length ? h('span', { className: 'badge-list' }, bits) : muted('–');
    }
  }
}

// One row; the lookup's route is green, a route with a dead next hop red, a route that is only configured is faded.
function row(r, cols, ctx, hitKey) {
  const hit = !r.configState && hitKey === routeKey(r);
  const down = r.nexthops.some(isDownHop);
  const tr = h('tr', {
    className: [hit ? 'rt-hit table-success' : '', down ? 'rt-down table-danger' : '', r.configState ? 'rt-configured-only' : ''].filter(Boolean).join(' '),
  }, cols.map(c => h('td', { className: c.key === 'details' ? 'text-wrap' : '' }, cell(c.key, r, ctx))));
  if (!r.configState) tr.dataset.rtKey = routeKey(r);
  return tr;
}

// The table element of a route list.
const listTable = (cls, head, body) => h('div', { className: 'table-responsive' }, h('table', { className: `table table-vcenter card-table table-hover text-nowrap ${cls}` },
  h('thead', {}, h('tr', {}, head)), h('tbody', {}, body)));

// The row shown instead of an empty list.
const emptyRow = (cols, text) => h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, text));

//#endregion

//#region All routes

// The route list sorted by one column, kept from the last draw: typing in the filter box redraws the card from the same
// data, and sorting tens of thousands of routes again for each keystroke would be wasted work.
let sortMemo = { routes: null, key: '', dir: 0, list: [] };

// `routes` sorted by `sort` ({ key, dir }), from the memo when the same list and order were drawn last.
function sortedRoutes(routes, sort) {
  if (sortMemo.routes !== routes || sortMemo.key !== sort.key || sortMemo.dir !== sort.dir) {
    sortMemo = { routes, key: sort.key, dir: sort.dir, list: sortRoutes(routes, sort) };
  }
  return sortMemo.list;
}

// Every route that passes the page's filters (family, table, text), sorted by the clicked column.
export function allRoutesCard(data, state, rerender, ctx, hitKey) {
  const filtered = filterRoutes(sortedRoutes(data.routes, state.rsort), { q: state.rq, family: state.family, table: state.table }, ctx.names);
  const shown = state.all ? filtered : filtered.slice(0, ROW_LIMIT);
  const head = ALL_COLS.map(col => (col.sort ? sortHead(t(col.label), col.sort, state.rsort, sort => { state.rsort = sort; rerender(); }) : h('th', {}, t(col.label))));
  const rows = shown.map(r => row(r, ALL_COLS, ctx, hitKey));
  const scope = state.table === 'all' ? t('all tables') : t('table {name}', { name: tableLabel(state.table, data.table_ids) });
  return h('div', { className: 'card' },
    cardHead({ iconName: 'list-ul', title: t('All routes'), subtitle: t('{shown} of {total} routes · {scope}', { shown: filtered.length, total: data.routes.length, scope }) }),
    legend([t('Installed routes of every origin, plus configured static routes. Entries labeled disabled, not installed or state unknown are configuration only, not active forwarding entries. The table and family filters also apply to static routes.')]),
    listTable('rt-routes', head, rows.length ? rows : emptyRow(ALL_COLS, t('No routes match the filter'))),
    filtered.length > shown.length
      ? moreFooter(t('Showing the first {shown} of {total} routes.', { shown: shown.length, total: filtered.length }), t('Show all {total}', { total: filtered.length }), () => { state.all = true; rerender(); })
      : null);
}

//#endregion

//#region One table

// The routes of one table in match order, with a row per address family and the repeated link-local and multicast
// entries behind a button. `name` is the table's name.
export function tableRoutesCard(data, state, rerender, ctx, name, hitKey) {
  const filtering = Boolean(state.rq.trim());
  const routes = matchOrder(filterRoutes(data.routes, { q: state.rq, family: state.family, table: name }, ctx.names));
  const open = filtering || state.unfold.has(name);
  const noise = filtering ? [] : routes.filter(isNoise);
  const main = noise.length ? routes.filter(r => !isNoise(r)) : routes;
  const shown = state.all ? main : main.slice(0, ROW_LIMIT);

  const body = [];
  for (const family of [4, 6]) {
    const list = shown.filter(r => r.family === family);
    const extra = family === 6 ? noise : [];
    if (!list.length && !extra.length) continue;
    body.push(h('tr', { className: 'rt-family' }, h('td', { colSpan: TABLE_COLS.length, className: 'subheader bg-surface-secondary' },
      `IPv${family} · ${tn('{n} route', '{n} routes', routes.filter(r => r.family === family).length)}`)));
    body.push(...list.map(r => row(r, TABLE_COLS, ctx, hitKey)));
    if (extra.length) {
      body.push(h('tr', { className: 'rt-fold' }, h('td', { colSpan: TABLE_COLS.length },
        linkTo(tn('{n} link-local or multicast entry, one per interface', '{n} link-local and multicast entries, repeated on every interface', extra.length) + ` — ${open ? t('hide') : t('show')}`,
          'These let each interface talk to its neighbors; they rarely matter', () => {
            if (state.unfold.has(name)) state.unfold.delete(name); else state.unfold.add(name);
            rerender();
          }))));
      if (open) body.push(...extra.map(r => row(r, TABLE_COLS, ctx, hitKey)));
    }
  }
  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('Routes in this table'), subtitle: t('Most specific first: the first line that covers an address wins') }),
    listTable('rt-table-routes', TABLE_COLS.map(c => h('th', {}, t(c.label))), body.length ? body : emptyRow(TABLE_COLS, filtering || state.family !== 'all' ? t('No routes match the filter') : t('This table holds no routes, so rules that look it up move on to the next rule.'))),
    main.length > shown.length
      ? moreFooter(t('Showing the first {shown} of {total} routes.', { shown: shown.length, total: main.length }), t('Show all {total}', { total: main.length }), () => { state.all = true; rerender(); })
      : null);
}

//#endregion
