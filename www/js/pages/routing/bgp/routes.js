// "Learned routes": every BGP path in the table, grouped by prefix, with best/ECMP/backup status. By default one row per
// prefix with its paths as pills and what BIRD decided, opening to every column; or every path as a row of Tabler's card
// table, where a best path has a bar in its peer's color at the start of its row and further paths are tinted.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { badge, button, cardHead, muted } from '../../../core/ui.js';
import { copyValue } from '../../../core/clipboard.js';
import { fmtNum } from '../../../core/format.js';
import { moreFooter, sortHead, tag } from '../parts.js';
import { peerLabel, peerLabels, peerClass, peerColor, asPath, communityText, prefixKey, firstAddress } from './util.js';
import { openRouteDetail } from './routedetail.js';
import { candidates, decidedBy } from './routemodel.js';
import { t, tn } from '../../../core/i18n.js';

// Rows drawn before "Show all": a router that learns a large table would otherwise draw tens of thousands of rows.
const ROW_LIMIT = 400;

// Best + installed -> Best (and ECMP when several next hops are installed); installed only -> ECMP; else Backup.
function status(r) {
  if (r.best && !r.in_kernel) return badge(t('Best · not in kernel'), 'danger', 'BIRD selected this path but the kernel has no matching next hop');
  if (r.best) return badge(r.kernel_paths > 1 ? t('Best · ECMP ×{n}', { n: r.kernel_paths }) : t('Best'), 'success', r.kernel_paths > 1 ? t('Traffic is load-shared over all installed next hops') : t('Installed in the kernel'));
  if (r.in_kernel) return badge('ECMP', 'info', 'Not the selected path, but installed as an equal-cost next hop');
  return badge(t('Backup'), '', 'Valid path, used only if the better paths disappear');
}

// Columns of a path: `sort` returns the sort key of a path, and `optional` hides the column when no path has data for it
// (MED, communities).
const COLS = [
  { key: 'prefix', label: 'Prefix', sort: r => prefixKey(r.prefix) },
  { key: 'status', label: 'Status', sort: r => (r.best ? 0 : r.in_kernel ? 1 : 2) },
  { key: 'peer', label: 'Peer', sort: r => r.peer },
  // Next hops sort numerically by reusing the prefix key on the first address (as a /0).
  { key: 'next_hop', label: 'Next hop', sort: r => prefixKey(`${firstAddress(r.next_hop) || '0.0.0.0'}/0`) },
  { key: 'dev', label: 'Interface', sort: r => r.dev ?? '' },
  { key: 'as_path', label: 'AS path', sort: r => r.as_path.length },
  { key: 'origin', label: 'Origin', sort: r => r.origin ?? '' },
  { key: 'local_pref', label: 'Local pref', sort: r => r.local_pref ?? -1 },
  { key: 'med', label: 'MED', sort: r => r.med ?? -1, optional: paths => paths.some(r => r.med != null) },
  { key: 'communities', label: 'Communities', sort: r => r.communities.length + r.large_communities.length + r.ext_communities.length,
    optional: paths => paths.some(r => r.communities.length || r.large_communities.length || r.ext_communities.length) },
  { key: 'since', label: 'Since', sort: r => r.since ?? '' },
];

// Cell content for column `col` of path `r`; `first` is true for the first row of a prefix, where the
// prefix is shown in bold and repeated rows of the same prefix are dimmed.
function cell(col, r, data, first) {
  switch (col.key) {
    case 'prefix': return h('button', {
      type: 'button', className: `link-prefix btn btn-link border-0 p-0 text-start font-monospace ${first ? 'fw-semibold' : 'text-secondary'}`, title: t('How BIRD chose the route for this prefix'),
      onclick: () => openRouteDetail(r.prefix, data),
    }, r.prefix);
    case 'status': return status(r);
    case 'peer': return peerLabel(data, r.peer);
    case 'next_hop': return r.next_hop ? copyValue(r.next_hop) : muted('–');
    case 'dev': return h('span', { className: 'font-monospace' }, r.dev ?? '–');
    case 'as_path': return asPath(r.as_path);
    case 'origin': return r.origin ?? '–';
    case 'local_pref': return r.local_pref ?? '–';
    case 'med': return r.med ?? '–';
    case 'communities': {
      // Standard communities plain, large ones prefixed "L", extended ones "E".
      const all = [...r.communities.map(communityText), ...r.large_communities.map(c => 'L ' + communityText(c)), ...r.ext_communities.map(c => 'E ' + communityText(c))];
      return all.length ? h('span', { className: 'badge-list' }, all.map(c => tag(c, t('BGP community')))) : muted('–');
    }
    default: return r.since ?? '–';
  }
}

// Applies the peer selector, best-only toggle and the free-text filter; every whitespace-separated term
// must appear (case-insensitive) in the prefix, peer, next hop, interface, AS path, communities or origin.
function filterPaths(paths, state) {
  const q = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  return paths.filter(r => {
    if (state.peer !== 'all' && r.peer !== state.peer) return false;
    if (state.best && !r.best) return false;
    if (!q.length) return true;
    const hay = [r.prefix, r.peer, r.next_hop, r.dev, r.as_path.join(' '), ...r.communities, r.origin].join(' ').toLowerCase();
    return q.every(term => hay.includes(term));
  });
}

// The paths sorted by the selected column (state.sort.dir is 1 or -1) into a new array; an unknown key falls back to
// the first column. Sort keys and prefix keys are computed once per path, not on every comparison.
function sortPaths(paths, state, cols) {
  const col = cols.find(c => c.key === state.sort.key) ?? cols[0];
  return paths.map(r => ({ r, x: col.sort(r), p: prefixKey(r.prefix) }))
    .sort((a, b) => {
      const primary = (a.x < b.x ? -1 : a.x > b.x ? 1 : 0) * state.sort.dir;
      // Ties keep each prefix together with its best path first.
      return primary || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0) || (b.r.best - a.r.best) || a.r.peer.localeCompare(b.r.peer);
    })
    .map(e => e.r);
}

// The sorted list of the last draw: changing the filter redraws from the same data, and sorting a large table again for each
// keystroke would be wasted work. Filtering a sorted list gives the same order as sorting the filtered list.
let sortMemo = { paths: null, key: '', dir: 0, cols: '', list: [] };

// `paths` sorted by the selected column, from the memo when the same list, column set and order were drawn last.
function sorted(paths, state, cols) {
  const colKeys = cols.map(c => c.key).join();
  if (sortMemo.paths !== paths || sortMemo.key !== state.sort.key || sortMemo.dir !== state.sort.dir || sortMemo.cols !== colKeys) {
    sortMemo = { paths, key: state.sort.key, dir: state.sort.dir, cols: colKeys, list: sortPaths(paths, state, cols) };
  }
  return sortMemo.list;
}

// Sort keys of the columns that are shown, and the card header's view switch.
function viewSwitch(state, rerender) {
  const item = (value, label) => h('button', {
    type: 'button', className: `nav-link py-1 px-2${state.routeView === value ? ' active' : ''}`, ariaPressed: String(state.routeView === value),
    onclick: () => { state.routeView = value; rerender(); },
  }, label);
  return h('div', { className: 'nav nav-segmented nav-sm bgp-view', role: 'group', ariaLabel: t('View') }, item('prefix', t('By prefix')), item('path', t('Every path')));
}

// The short words for the rule a standby path lost on.
const WHY = {
  preference: 'lower preference', local_pref: 'lower local preference', as_path: 'longer AS path', origin: 'worse origin',
  med: 'higher MED', ebgp: 'not eBGP', router_id: 'higher router ID',
};

// "2 in use · 2 standing by (longer AS path)" for the paths of one prefix.
function decision(data, prefix) {
  const all = candidates(data, prefix);
  const best = all.find(c => c.best);
  const used = all.filter(c => c.kind === 'bgp' && c.inKernel).length;
  const waiting = all.filter(c => c.kind === 'bgp' && !c.inKernel);
  const why = best ? [...new Set(waiting.map(c => decidedBy(best, c)?.rule?.id).filter(Boolean))].map(id => t(WHY[id])) : [];
  return [
    h('span', {}, tn('{n} in use', '{n} in use', used)),
    waiting.length ? h('span', { className: 'text-secondary' }, ` · ${tn('{n} standing by', '{n} standing by', waiting.length)}${why.length ? ` (${why.join(', ')})` : ''}`) : null,
  ];
}

// One peer's path as a pill: its color, short name and part.
function pill(r, data, labels) {
  const [role, tone] = r.best && !r.in_kernel ? [t('not in kernel'), 'danger'] : r.best ? [t('best'), 'success'] : r.in_kernel ? ['ECMP', 'info'] : [t('backup'), 'secondary'];
  return h('span', { className: `bgp-pill badge bg-${tone}-lt d-inline-flex align-items-center gap-1`, title: `${r.peer}: ${r.next_hop ?? ''} ${r.as_path.join(' ')}` },
    h('span', { className: `legend bg-${peerColor(data, r.peer)}` }), `${labels.get(r.peer) ?? r.peer} ${role}`);
}

// The full table of paths: every column, sortable when `head` is given.
function pathTable(rows, cols, data, head, cls = '') {
  let previous = null;
  // One row per path, styled as the start of a prefix group or as a further path of the same prefix. The first cell carries the bar in the
  // peer's color: thick for the best path, thin for the others.
  const body = rows.map(r => {
    const first = r.prefix !== previous;
    previous = r.prefix;
    const edge = `box-shadow: inset ${r.best ? 4 : 2}px 0 0 var(--tblr-${peerColor(data, r.peer)})`;
    return h('tr', { className: `rt-path-row ${first ? 'group-start' : 'group-more bg-surface-secondary'} ${r.best ? 'is-best' : ''} ${peerClass(data, r.peer)}` },
      cols.map((c, i) => h('td', { className: c.key === 'communities' ? 'text-wrap' : '', ...(i === 0 ? { style: edge } : {}) }, cell(c, r, data, first))));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: `table table-vcenter card-table table-hover text-nowrap ${cls}` },
    h('thead', {}, h('tr', {}, head ?? cols.map(c => h('th', {}, t(c.label))))),
    h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, t('No routes match the filter'))))));
}

// One row per prefix: its paths as pills and what BIRD decided; a click opens the paths with every column.
function prefixTable(groups, cols, data, state, rerender) {
  const labels = peerLabels(data.peers);
  const rows = groups.flatMap(([prefix, paths]) => {
    const open = state.openPrefixes.has(prefix);
    const toggle = () => { if (open) state.openPrefixes.delete(prefix); else state.openPrefixes.add(prefix); rerender(); };
    const best = paths.find(r => r.best) ?? paths[0];
    const row = h('tr', { className: 'bgp-prefix-row cursor-pointer', onclick: e => { if (!e.target.closest('button, a')) toggle(); } },
      h('td', { className: 'w-1' }, h('button', {
        type: 'button', className: 'btn btn-icon btn-sm btn-ghost-secondary', ariaExpanded: String(open), ariaLabel: t('Show the paths of {prefix}', { prefix }), onclick: toggle,
      }, icon(open ? 'chevron-down' : 'chevron-right', 16))),
      h('td', {}, h('button', { type: 'button', className: 'link-prefix btn btn-link border-0 p-0 font-monospace fw-semibold', title: t('How BIRD chose the route for this prefix'), onclick: () => openRouteDetail(prefix, data) }, prefix)),
      h('td', { className: 'text-wrap' }, h('div', { className: 'd-flex flex-wrap gap-1' }, paths.map(r => pill(r, data, labels)))),
      h('td', { className: 'text-wrap' }, decision(data, prefix)),
      h('td', {}, asPath(best.as_path)));
    return open ? [row, h('tr', { className: 'bgp-prefix-paths' }, h('td', { colSpan: 5, className: 'bg-surface-secondary p-0' }, pathTable(paths, cols, data, null, 'table-sm mb-0')))] : [row];
  });
  const prefixHead = sortHead(t('Prefix'), 'prefix', state.sort.key === 'prefix' ? state.sort : { key: 'prefix', dir: 1 }, sort => { state.sort = sort; rerender(); });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover bgp-prefixes' },
    h('thead', {}, h('tr', {}, h('th', {}), prefixHead, h('th', {}, t('Paths')), h('th', {}, t('Decision')), h('th', {}, t('Best AS path')))),
    h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, className: 'text-secondary' }, t('No routes match the filter'))))));
}

// The learned-routes card, by prefix or every path. Clicking a header sets the sort in the page's `state` (clicking the
// active column reverses it) and calls `rerender` to redraw from the cached data.
export function routesCard(data, state, rerender) {
  const cols = COLS.filter(c => !c.optional || c.optional(data.paths));
  const flat = state.routeView === 'path';
  // By prefix, the list is in prefix order, whatever the sort of the other view.
  const order = flat ? state : { sort: { key: 'prefix', dir: state.sort.key === 'prefix' ? state.sort.dir : 1 } };
  const filtered = filterPaths(sorted(data.paths, order, cols), state);
  const groups = new Map();
  for (const r of filtered) { if (!groups.has(r.prefix)) groups.set(r.prefix, []); groups.get(r.prefix).push(r); }
  const list = flat ? filtered : [...groups];
  const shown = state.bgpAll ? list : list.slice(0, ROW_LIMIT);

  // Clickable column headers; the active sort column shows an arrow for its direction.
  const head = cols.map(col => sortHead(t(col.label), col.key, state.sort, sort => { state.sort = sort; rerender(); }));
  const allOpen = groups.size && [...groups.keys()].every(p => state.openPrefixes.has(p));
  const expand = flat ? null : button(allOpen ? t('Collapse all') : t('Expand all'), allOpen ? 'chevron-up' : 'chevron-down',
    () => { state.openPrefixes = allOpen ? new Set() : new Set(groups.keys()); rerender(); });

  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('Learned routes'), subtitle: t('{shown} of {total} paths · {prefixes}', { shown: filtered.length, total: data.paths.length, prefixes: tn('{n} prefix', '{n} prefixes', groups.size) }), end: [expand, viewSwitch(state, rerender)] }),
    flat ? pathTable(shown, cols, data, head, 'routes-table') : prefixTable(shown, cols, data, state, rerender),
    list.length > shown.length
      ? moreFooter(flat ? t('Showing the first {shown} of {total} paths.', { shown: fmtNum(shown.length), total: fmtNum(list.length) }) : t('Showing the first {shown} of {total} prefixes.', { shown: fmtNum(shown.length), total: fmtNum(list.length) }),
        t('Show all {total}', { total: fmtNum(list.length) }), () => { state.bgpAll = true; rerender(); })
      : null);
}
