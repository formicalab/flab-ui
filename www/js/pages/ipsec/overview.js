// The overview of the IPsec page: one row per connection with its state, remote gateway, tunnels, live rate, next rekey and security grade. A row opens the
// connection's section (the page decides how, and gives the move its history entry). The search box and the state filter are in the card.
import { h, onActivate } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, button, cardHead, muted, GRADE_KIND } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtBps, fmtSpan } from '../../core/format.js';
import { stateKind } from './names.js';
import { series, latest } from './rates.js';
import { connTitle, stateBadges } from './connection.js';
import { topologyDiagram } from './diagram.js';

// What the state filter offers, as [value, label] pairs.
export const STATES = [['all', 'All connections'], ['up', 'Established'], ['down', 'Down']];

// Whether a connection passes the state filter and the search text: every word must appear in its name, state, remote addresses, remote ID or child names.
function passes(conn, { q, filter }) {
  if (filter === 'up' && conn.state !== 'ESTABLISHED') return false;
  if (filter === 'down' && conn.state === 'ESTABLISHED') return false;
  const hay = [conn.name, conn.state, conn.config.remote_addrs.join(' '), conn.ike?.remote_host, conn.ike?.remote_id, ...conn.children.map(x => x.name)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
}

// The live rate of a connection: the browser-measured rates of its tunnels added up, or null before two samples exist.
function rateOf(conn) {
  let rx = 0, tx = 0, any = false;
  for (const child of conn.children) {
    const r = latest(series(conn, child));
    if (r.rx != null) { rx += r.rx; tx += r.tx; any = true; }
  }
  return any ? { rx, tx } : null;
}

// The soonest rekey of the IKE SA and of the tunnels, in seconds, or null.
const nextRekey = conn => {
  const times = [conn.ike?.rekey_time, ...conn.children.flatMap(c => c.sas.map(sa => sa.rekey_time))].filter(t => t != null);
  return times.length ? Math.min(...times) : null;
};

// The tunnels of a connection as badges: the child name, green when installed.
const tunnels = conn => conn.children.length
  ? h('div', { className: 'badge-list' }, conn.children.map(c => badge(c.sas.length ? c.name : `${c.name} · ${t('not installed')}`, c.sas.length ? 'success' : 'danger', c.sas.length ? 'Tunnel installed' : 'No child SA is installed')))
  : muted('none');

// One connection's row.
function row(conn, open) {
  const cfg = conn.config;
  const remote = conn.ike ? `${conn.ike.remote_host}:${conn.ike.remote_port}` : cfg.remote_addrs[0] ?? '%any';
  const rate = rateOf(conn);
  const rekey = nextRekey(conn);
  const go = () => open(conn);
  const tip = t('Show everything about {name}', { name: connTitle(conn) });
  return h('tr', { className: 'ipsec-row cursor-pointer', tabIndex: 0, title: tip, onclick: go, onkeydown: onActivate(go) },
    h('td', {}, h('div', { className: 'fw-bold' }, connTitle(conn)), h('div', { className: 'badge-list mt-1' }, stateBadges(conn, false))),
    h('td', {}, badge(conn.state, stateKind(conn.state))),
    h('td', {}, copyValue(remote)),
    h('td', {}, tunnels(conn)),
    h('td', { className: 'text-end num text-nowrap' }, rate ? [h('div', {}, `↓ ${fmtBps(rate.rx)}`), h('div', { className: 'text-secondary' }, `↑ ${fmtBps(rate.tx)}`)] : muted('–')),
    h('td', { className: 'text-end num text-nowrap' }, rekey != null ? fmtSpan(rekey) : muted('–')),
    h('td', {}, h('span', { className: `badge bg-${GRADE_KIND[conn.rating.grade] ?? 'secondary'}-lt`, title: t('Security score {score}/100', { score: conn.rating.score }) }, `${conn.rating.grade} · ${conn.rating.score}`)),
    h('td', { className: 'text-end' }, button('', 'chevron-right', e => { e.stopPropagation(); go(); }, 'btn-icon btn-ghost-secondary', { title: tip, ariaLabel: tip })));
}

// Persistent column sort for the IPsec overview table.
const ipsecSort = { key: null, dir: 1 };
const IPSEC_COLS = [
  ['name', 'Connection', c => connTitle(c).toLowerCase()],
  ['state', 'State', c => (c.state === 'ESTABLISHED' ? 0 : 1)],
  [null, 'Remote gateway', null],
  [null, 'Tunnels', null],
  ['rate', 'Live rate', c => { const r = rateOf(c); return r ? r.rx + r.tx : -1; }],
  ['rekey', 'Next rekey', c => nextRekey(c) ?? 1e12],
  ['grade', 'Grade', c => c.rating?.score ?? -1],
  [null, '', null],
];

// The card. `all` is every connection, `controls` the search box and the state selector (their state survives the redraws of the poll), `open(conn)` shows a connection's section.
export function overviewCard(all, { search, filter }, state, open, rerender = null) {
  const filtered = all.filter(c => passes(c, state));
  const activeCol = IPSEC_COLS.find(([k]) => k && k === ipsecSort.key);
  const shown = activeCol
    ? [...filtered].sort((a, b) => {
      const x = activeCol[2](a), y = activeCol[2](b);
      return (x < y ? -1 : x > y ? 1 : 0) * ipsecSort.dir;
    })
    : filtered;
  const up = all.filter(c => c.state === 'ESTABLISHED').length;
  const topo = topologyDiagram(all, open);
  const clearFilters = () => {
    state.q = '';
    state.filter = 'all';
    const box = search?.querySelector?.('input');
    if (box) { box.value = ''; search.classList.remove('has-value'); }
    if (filter?.node) filter.node.value = 'all';
    rerender?.();
  };
  const body = shown.length
    ? shown.map(c => row(c, open))
    : [h('tr', {}, h('td', { colSpan: 8, className: 'text-secondary py-3' },
      all.length
        ? h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('No connection matches the filter.'), rerender ? button('Clear filters', 'x-lg', clearFilters) : null)
        : t('No IPsec connections are configured. Add them in /etc/config/swanctl.')))];
  const head = IPSEC_COLS.map(([key, col], i) => {
    const cls = i === 4 || i === 5 ? 'text-end' : '';
    if (!key || !rerender) return h('th', { className: cls }, col ? t(col) : '');
    const active = ipsecSort.key === key;
    return h('th', { className: cls }, h('button', {
      type: 'button',
      className: `table-sort${active ? (ipsecSort.dir > 0 ? ' asc' : ' desc') : ''}`,
      title: t('Sort'),
      onclick: () => { ipsecSort.dir = active ? -ipsecSort.dir : (key === 'rate' || key === 'grade' ? -1 : 1); ipsecSort.key = key; rerender(); },
    }, t(col)));
  });
  return h('div', { className: 'card' },
    cardHead({
      iconName: 'shield-lock',
      title: 'IPsec connections',
      subtitle: t('{shown} of {total} shown · {up} established', { shown: shown.length, total: all.length, up }),
      end: topo ? [
        topo.nattCount ? badge(t('{n} NAT-T', { n: topo.nattCount }), 'warning') : null,
        badge(t('{up} / {total} up', { up: topo.upCount, total: all.length }), topo.upCount === all.length ? 'success' : topo.upCount === 0 && all.length ? 'danger' : 'info'),
      ] : null,
    }),
    topo ? h('div', { className: 'card-body border-bottom' }, topo.svg) : null,
    h('div', { className: 'card-body border-bottom d-flex flex-wrap align-items-center gap-2' },
      h('div', { className: 'flex-grow-1', style: 'min-width: 14rem; max-width: 28rem' }, search), filter.node),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover', style: 'min-width: 52rem' },
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, body))),
    h('p', { className: 'card-footer text-secondary mb-0' }, t('Each row is one IKE SA with its tunnels (child SAs). Click a peer, link, or row for the IKE and tunnel details, the traffic and the score. Live rates are measured in this browser between polls.')));
}
