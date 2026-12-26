// What this router announces: a prefix x peer matrix and the export-filter results per peer. (The routes of the non-BGP protocols
// are drawn under their rows of the protocols card; localRoutesTable below makes the table.) Tabler's card tables and badges.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { badge, cardHead, muted } from '../../../core/ui.js';
import { fmtNum } from '../../../core/format.js';
import { peerDot, peerLabel, peerTitle, cmpPrefix, isUp, peerLabels } from './util.js';
import { rich } from '../parts.js';
import { t, tn } from '../../../core/i18n.js';

// Matrix cell contents: a check mark when the prefix is announced to the peer, a dash otherwise.
const yes = () => h('span', { className: 'd-inline-flex align-middle', title: t('Announced') }, icon('check-circle', 17, 'text-success'));
// Matrix cell for a prefix that is not announced to the peer.
const no = () => h('span', { className: 'text-secondary', title: t('Not announced') }, '–');

// Table with one row per announced prefix and one column per peer; a prefix appears once even when
// several peers receive it. Rows come from each peer's `exported` list (routes passing its export filter).
function matrix(data) {
  const byPrefix = new Map();
  for (const p of data.peers) {
    for (const e of p.exported) {
      const row = byPrefix.get(e.prefix) ?? { prefix: e.prefix, protocol: e.protocol, kind: e.kind, peers: new Set() };
      row.peers.add(p.name);
      byPrefix.set(e.prefix, row);
    }
  }
  const rows = [...byPrefix.values()].sort((a, b) => cmpPrefix(a.prefix, b.prefix));
  const labels = peerLabels(data.peers);

  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
    h('thead', {}, h('tr', {}, h('th', {}, t('Prefix')), h('th', {}, t('Origin')),
      data.peers.map(p => h('th', { className: 'text-center', title: peerTitle(p) }, h('span', { className: 'd-inline-flex align-items-center gap-2' }, peerDot(data, p.name), labels.get(p.name)))))),
    h('tbody', {}, rows.length ? rows.map(r => h('tr', {},
      h('td', {}, h('span', { className: 'font-monospace fw-semibold' }, r.prefix)),
      h('td', {}, badge(`${r.protocol} · ${r.kind}`, 'info')),
      data.peers.map(p => h('td', { className: 'text-center' }, r.peers.has(p.name) ? yes() : no())))) :
      h('tr', {}, h('td', { colSpan: 2 + data.peers.length, className: 'text-secondary' }, t('Nothing is announced to any peer'))))));
}

// Export statistics shown per channel: [key in channel.stats.export_updates, column heading, what it counts].
const FILTER_COLS = [
  ['received', 'Considered', 'Export updates BIRD offered to the export filter since the session came up (a route counts again each time it is re-sent: a refresh, a change of its attributes, a refeed of the table)'],
  ['filtered', 'Blocked by filter', 'Of those, the updates the export filter rejected on purpose'],
  ['rejected', 'Rejected', 'Of those, the updates the BGP protocol itself refused before the export filter was applied (for example a route that was learned from that same peer, which is never sent back)'],
  ['accepted', 'Accepted', 'Of those, the updates that were sent to the peer, counted each time, so one route can add several'],
];

// How a route blocked, refused or sent share of the considered updates looks as a stacked bar.
function funnel(s) {
  const total = s.received || 0;
  if (!total) return muted('–');
  const part = (value, tone, label) => (value ? h('div', { className: `progress-bar bg-${tone}`, style: `width:${(value / total * 100).toFixed(1)}%`, title: `${label}: ${value}` }) : null);
  return h('div', { className: 'progress progress-separated bgp-funnel', style: 'min-width: 8rem', role: 'img', ariaLabel: t('{filtered} blocked, {rejected} rejected, {accepted} sent of {received} considered', { filtered: s.filtered ?? 0, rejected: s.rejected ?? 0, accepted: s.accepted ?? 0, received: total }) },
    part(s.filtered, 'orange', t('Blocked by filter')), part(s.rejected, 'secondary', t('Rejected')), part(s.accepted, 'green', t('Accepted')));
}

// One row per peer and channel. "Announced now" is how many routes the peer is sent at this moment; the other columns are BIRD's
// counters of export updates, cumulative since the session came up, so they differ from peer to peer (each session has its own age,
// refreshes and refeeds) and one route announced again adds to "Accepted" again.
function filterResults(data) {
  const rows = data.peers.flatMap(p => (p.channels.length ? p.channels : [null]).map(ch => ({ p, ch })));
  return [
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Peer')), h('th', {}, t('Export filter')),
        h('th', { className: 'text-end', title: t('How many routes this peer is sent right now') }, t('Announced now')),
        FILTER_COLS.map(([, l, tip]) => h('th', { className: 'text-end', title: t(tip) }, t(l))),
        h('th', { title: t('Of the considered updates: blocked, rejected and sent') }, t('Where they went')))),
      h('tbody', {}, rows.map(({ p, ch }) => {
        const s = ch?.stats?.export_updates ?? {};
        const now = ch?.routes?.exported;
        return h('tr', {},
          h('td', {}, peerLabel(data, p.name, ch && p.channels.length > 1 ? h('small', { className: 'text-secondary' }, ch.afi) : null)),
          h('td', {}, ch?.output_filter ? badge(ch.output_filter, 'info') : muted(t('none'))),
          h('td', { className: 'text-end fw-semibold' }, now == null ? '–' : fmtNum(now)),
          FILTER_COLS.map(([k]) => h('td', { className: 'text-end' }, s[k] == null ? '–' : fmtNum(s[k]))),
          h('td', {}, funnel(s)));
      })))),
    h('div', { className: 'card-body' }, h('p', { className: 'text-secondary small mb-0', id: 'bgp-export-note' },
      rich(t('"Announced now" is the number of routes the peer is sent at this moment. The four columns after it are counters of export {updates} since the session came up: a route that is sent again (after a refresh, a change of its attributes or a refeed of the table) is counted again, and each session has its own age, so the figures differ from peer to peer and are larger than the number of routes.'), { updates: h('i', {}, t('updates')) }))),
  ];
}

// Card combining the announcement matrix with the per-peer export filter results; the subtitle counts
// distinct announced prefixes against the peers whose session is established.
export function announcedCard(data) {
  const total = new Set(data.peers.flatMap(p => p.exported.map(e => e.prefix))).size;
  return h('div', { className: 'card h-100' },
    cardHead({ iconName: 'megaphone', title: t('Announced routes'), subtitle: t('{prefixes} to {peers}', { prefixes: tn('{n} prefix', '{n} prefixes', total), peers: tn('{n} established peer', '{n} established peers', data.peers.filter(isUp).length) }) }),
    matrix(data),
    h('div', { className: 'border-top' }, h('div', { className: 'card-body pb-0' }, h('div', { className: 'subheader mb-0' }, t('Export filter results'))), filterResults(data)));
}

// The routes of one non-BGP protocol (direct, static, ...) as a small table: the prefix, its kind, the device it points at and whether
// the kernel has it. The protocols card shows it under the protocol's own row.
export function localRoutesTable(routes) {
  const rows = [...routes].sort((a, b) => cmpPrefix(a.prefix, b.prefix)).map(r => h('tr', {},
    h('td', {}, h('span', { className: 'font-monospace fw-semibold' }, r.prefix)),
    h('td', {}, badge(r.kind, r.kind === 'blackhole' ? 'warning' : ''), ' ', r.source ? h('small', { className: 'text-secondary' }, r.source) : null),
    h('td', {}, r.dev ? h('span', { className: 'font-monospace' }, r.dev) : muted('–')),
    h('td', {}, r.in_kernel ? h('span', { className: 'd-inline-flex align-middle', title: t('Installed in the Linux kernel\'s routing table by the kernel protocol: the system really forwards with this route') }, icon('check-circle', 17, 'text-success')) : muted('–'))));
  // The column headings explain themselves: what the kind and the source are, and what "Kernel" means.
  const heads = [
    [t('Prefix'), t('The network the route is for'), '28%'],
    [t('Type'), t('The kind of route (unicast: forward; blackhole: discard) and where BIRD got it: device = from an interface, static = from the configuration'), '30%'],
    [t('Device'), t('The network interface the route points at'), '24%'],
    ['Kernel', t('Whether the route is also installed in the Linux kernel\'s routing table (BIRD\'s kernel protocol copies the table there). Only routes installed there are used to forward packets'), '18%'],
  ];
  // The width of the wrapper does not depend on the table, so a table nested in a table row cannot widen the columns of the outer one.
  return h('div', { className: 'table-responsive', style: 'width: 0; min-width: 100%' }, h('table', { className: 'table table-sm table-vcenter bgp-local mb-0', style: 'table-layout: fixed' },
    h('thead', {}, h('tr', {}, heads.map(([c, tip, w]) => h('th', { title: tip, style: `width: ${w}` }, c)))),
    h('tbody', {}, rows)));
}
