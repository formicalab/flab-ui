// The overview of the IPsec page: a verdict in words, the map of the tunnels and what they lead to with a what-if, the
// key renewals ahead and one table row per connection. A row or a tunnel opens the connection's section (the page decides
// how, and gives the move its history entry). The search box and the state filter are in the table's card.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { t, tn } from '../../core/i18n.js';
import { badge, button, cardHead, muted, mono, sortHead, GRADE_KIND } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtBps, fmtSpan } from '../../core/format.js';
import { connTitle, stateKind } from './names.js';
import { rateOf } from './rates.js';
import { stateBadges } from './connection.js';
import { vpnMap } from './map.js';
import { rekeyCard } from './timeline.js';
import { isAnyTs, outcome } from './reach.js';
import { fold } from './parts.js';

// Networks listed under a destination before "+N more".
const SHOWN = 12;

// What the state filter offers, as [value, label] pairs.
export const STATES = [['all', 'All connections'], ['up', 'Established'], ['down', 'Down']];

// Up means the IKE SA is established; `names` lists connections by their titles.
const isUp = c => c.state === 'ESTABLISHED';
const names = conns => conns.map(connTitle).join(', ');

// What a destination is called: the network that holds all of its own, else how many there are.
const siteTitle = site => (site.label === 'default' ? t('Everything (default route)')
  : site.label ?? (site.prefixes.length ? tn('{n} network', '{n} networks', site.prefixes.length)
    : [...new Set(site.conns.flatMap(c => [c.ike?.remote_host ?? c.config.remote_addrs[0]]))].filter(Boolean).join(', ') || t('Remote gateway')));

// What the map says under a destination whose own tunnels are all gone while standby tunnels take some of its networks;
// null otherwise.
function takeover(data, site, failed) {
  const gone = new Set([...failed, ...data.connections.filter(c => !isUp(c)).map(c => c.key)]);
  if (!site.prefixes.length || !site.conns.every(c => gone.has(c.key))) return null;
  const { lost, moved } = outcome(site.prefixes, gone);
  if (!moved.length) return null;
  const keys = new Set(site.prefixes.flatMap(p => p.standby).filter(k => !gone.has(k)));
  const via = names(data.connections.filter(c => keys.has(c.key)));
  return lost.length ? t('cut off: {n} · rest over {names}', { n: lost.length, names: via }) : t('over {names} instead', { names: via });
}

// The map's boxes: the destinations when the routing table is known, else one per connection with its selectors.
function mapGroups(data, failed) {
  if (data.routes) {
    return data.sites.map(site => ({
      conns: site.conns,
      title: siteTitle(site),
      sub: site.prefixes.length ? `${tn('{n} network', '{n} networks', site.prefixes.length)} · ${tn('{n} tunnel', '{n} tunnels', site.conns.length)}` : t('nothing routed to it now'),
      takeover: takeover(data, site, failed),
    }));
  }
  return data.connections.map(c => {
    const nets = [...new Set(c.children.flatMap(ch => ch.remote_ts).filter(ts => !isAnyTs(ts)))];
    return { conns: [c], title: nets.join(', ') || t('Remote gateway'), sub: c.ike?.remote_host ?? c.config.remote_addrs[0] ?? '%any' };
  });
}

// The headline: what the VPN does right now, in words.
function verdictCard(data) {
  const conns = data.connections;
  if (!conns.length) return null;
  const down = conns.filter(c => !isUp(c));
  let tone = 'success', iconName = 'shield-check', title, text;
  if (down.length) {
    tone = 'warning';
    iconName = 'exclamation-triangle';
    title = tn('{n} tunnel is down', '{n} tunnels are down', down.length);
    text = down.map(c => {
      const others = data.sites.find(s => s.conns.includes(c))?.conns.filter(o => o !== c && isUp(o)) ?? [];
      if (others.length) return t('{name} is down; the same destination is still reached through {others}.', { name: connTitle(c), others: names(others) });
      if (down.length === conns.length) {
        tone = 'danger';
        iconName = 'x-circle';
      }
      return t('{name} is down.', { name: connTitle(c) });
    }).join(' ');
  } else if (data.prefixes.length) {
    const single = data.prefixes.filter(p => p.carriers.length < 2 && !p.standby.length);
    const count = tn('{n} network', '{n} networks', data.prefixes.length);
    const places = tn('{n} destination', '{n} destinations', data.sites.filter(s => s.prefixes.length).length);
    if (single.length) {
      title = t('Your VPN is up');
      text = t('{networks} at {places} are reachable. {single} have only one tunnel: if it fails, they are cut off.', { networks: count, places, single: tn('{n} network', '{n} networks', single.length) });
    } else {
      title = t('Everything behind your VPN is reachable over at least two tunnels');
      text = t('{networks} at {places}. Losing any one tunnel cuts off none of them.', { networks: count, places });
    }
  } else {
    title = t('All tunnels are up');
    text = t('{up} of {total} connections established.', { up: conns.length, total: conns.length });
  }
  return h('div', { className: `card ipsec-verdict ipsec-verdict-${tone}` },
    h('div', { className: `card-status-start bg-${tone}` }),
    h('div', { className: 'card-body d-flex align-items-center gap-3' },
      h('span', { className: `avatar avatar-lg rounded-circle flex-shrink-0 bg-${tone}-lt text-${tone}` }, icon(iconName, 30)),
      h('div', {}, h('h2', { className: 'mb-1' }, title), h('div', { className: 'text-secondary' }, text))));
}

// The result of the what-if in words.
function whatIfResult(data, failed) {
  const gone = data.connections.filter(c => failed.has(c.key));
  if (!gone.length) return null;
  if (!data.prefixes.length) return h('div', { className: 'alert alert-warning mb-0 ipsec-whatif-result' }, t('{names} switched off in the picture only; the tunnels are untouched.', { names: names(gone) }));
  const down = new Set([...failed, ...data.connections.filter(c => !isUp(c)).map(c => c.key)]);
  const { lost, moved, reduced } = outcome(data.prefixes, down);
  const movedTo = new Set(data.prefixes.filter(p => moved.includes(p.prefix)).flatMap(p => p.standby).filter(k => !down.has(k)));
  return h('div', { className: `alert alert-${lost.length ? 'danger' : moved.length ? 'warning' : 'success'} mb-0 ipsec-whatif-result`, role: 'status' },
    h('div', { className: 'fw-medium' }, lost.length
      ? tn('Without {names}, {n} network is cut off: {list}', 'Without {names}, {n} networks are cut off: {list}', lost.length, { names: names(gone), list: lost.join(', ') })
      : t('Without {names}, every network is still reachable.', { names: names(gone) })),
    moved.length ? h('div', {}, tn('{n} network moves to a standby path over {others}: {list}', '{n} networks move to a standby path over {others}: {list}', moved.length,
      { others: names(data.connections.filter(c => movedTo.has(c.key))), list: moved.join(', ') })) : null,
    reduced.length ? h('div', {}, tn('{n} network would have one path fewer.', '{n} networks would have one path fewer.', reduced.length)) : null,
    h('div', { className: 'small text-secondary' }, t('A simulation from the routing table and the paths BGP has learned; nothing is changed on the router. After a real failure, traffic moves over once routing (for example the BGP hold time) notices.')));
}

// The connections on standby for every network of a destination, as a list of names ('' when there is none).
function standbyNames(data, site) {
  return names(data.connections.filter(c => !site.conns.includes(c) && site.prefixes.every(p => p.standby.includes(c.key))));
}

// The destinations in full: each network, and the tunnels it goes over.
function destinationList(data, open, ui) {
  const sites = data.sites.filter(s => s.prefixes.length);
  if (!sites.length) return null;
  return h('div', { className: 'card-body border-top' },
    h('div', { className: 'row g-3' }, sites.map(site => {
      const key = `dest-${site.conns.map(c => c.key).join('-')}`;
      const chip = p => h('span', { className: 'badge badge-outline font-monospace', title: t('over {names}', { names: names(data.connections.filter(c => p.carriers.includes(c.key))) }) }, p.prefix);
      const rest = site.prefixes.slice(SHOWN);
      return h('div', { className: `col-md-${sites.length > 1 ? 6 : 12}` },
        h('div', { className: 'border rounded p-3 h-100 ipsec-destination' },
          h('div', { className: 'fw-bold mb-1' }, siteTitle(site)),
          h('div', { className: 'small text-secondary mb-2' }, t('over'), ' ', site.conns.flatMap((c, i) => [i ? ', ' : null, button(connTitle(c), null, () => open(c), 'btn-link p-0 align-baseline')]),
            standbyNames(data, site) ? h('span', { className: 'ipsec-standby' }, ` · ${t('standby: {names}', { names: standbyNames(data, site) })}`) : null),
          h('div', { className: 'badge-list' }, site.prefixes.slice(0, SHOWN).map(chip)),
          rest.length ? fold(ui, key, tn('{n} more network', '{n} more networks', rest.length), h('div', { className: 'badge-list mt-2' }, rest.map(chip))) : null));
    })));
}

// The map, the what-if switches and the destinations.
function mapCard(data, state, open, rerender) {
  const conns = data.connections;
  const map = vpnMap(mapGroups(data, state.failed), state.failed, open);
  if (!map) return null;
  const toggle = c => () => { if (!state.failed.delete(c.key)) state.failed.add(c.key); rerender(); };
  const whatIf = h('div', { className: 'card-body border-top vstack gap-2 ipsec-whatif' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
      h('span', { className: 'fw-medium me-1' }, t('What if a tunnel fails?')),
      conns.map(c => button(connTitle(c), state.failed.has(c.key) ? 'x-circle' : null, toggle(c), state.failed.has(c.key) ? 'btn-warning' : 'btn-outline-secondary', { ariaPressed: String(state.failed.has(c.key)) })),
      state.failed.size ? button('Restore all', 'arrow-counterclockwise', () => { state.failed.clear(); rerender(); }, 'btn-ghost-secondary') : null),
    whatIfResult(data, state.failed));
  return h('div', { className: 'card ipsec-mapcard' },
    cardHead({ iconName: 'diagram-3', title: t('Where your tunnels lead'), subtitle: data.routes ? t('Networks routed into each tunnel; moving dots are live tunnels') : t('Moving dots are live tunnels') }),
    h('div', { className: 'card-body' }, map),
    whatIf,
    data.routes ? destinationList(data, open, state) : null);
}

// Whether a connection passes the state filter and the search text: every word must appear in its name, state, remote addresses, remote ID or child names.
function passes(conn, { q, filter }) {
  if (filter === 'up' && !isUp(conn)) return false;
  if (filter === 'down' && isUp(conn)) return false;
  const hay = [conn.name, conn.state, conn.config.remote_addrs.join(' '), conn.ike?.remote_host, conn.ike?.remote_id, ...conn.children.map(x => x.name)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(word => hay.includes(word));
}

// The soonest rekey of the IKE SA and of the tunnels, in seconds, or null.
const nextRekey = conn => {
  const times = [conn.ike?.rekey_time, ...conn.children.flatMap(c => c.sas.map(sa => sa.rekey_time))].filter(s => s != null);
  return times.length ? Math.min(...times) : null;
};

// The tunnels of a connection as badges: the child name, green when installed.
const tunnels = conn => conn.children.length
  ? h('div', { className: 'badge-list' }, conn.children.map(c => badge(c.sas.length ? c.name : `${c.name} · ${t('not installed')}`, c.sas.length ? 'success' : 'danger', c.sas.length ? 'Tunnel installed' : 'No child SA is installed')))
  : muted('none');

// One connection's row.
function row(conn, data, open) {
  const cfg = conn.config;
  const remote = conn.ike ? `${conn.ike.remote_host}:${conn.ike.remote_port}` : cfg.remote_addrs[0] ?? '%any';
  const rate = rateOf(conn);
  const rekey = nextRekey(conn);
  const mine = data.prefixes.filter(p => p.carriers.includes(conn.key));
  const site = data.sites.find(s => s.conns.includes(conn));
  const go = () => open(conn);
  const tip = t('Show everything about {name}', { name: connTitle(conn) });
  return h('tr', { className: 'ipsec-row cursor-pointer', tabIndex: 0, title: tip, onclick: go, onkeydown: onActivate(go) },
    h('td', {}, h('div', { className: 'fw-bold' }, connTitle(conn)), h('div', { className: 'badge-list mt-1' }, stateBadges(conn, false))),
    h('td', {}, badge(conn.state, stateKind(conn.state))),
    h('td', {}, copyValue(remote)),
    h('td', {}, tunnels(conn), mine.length ? h('div', { className: 'ipsec-leads small text-secondary mt-1' }, '→ ', site?.label && site.label !== 'default' ? mono(site.label) : siteTitle(site), ` · ${tn('{n} network', '{n} networks', mine.length)}`) : null),
    h('td', { className: 'text-end num text-nowrap' }, rate ? [h('div', {}, `↓ ${fmtBps(rate.rx)}`), h('div', { className: 'text-secondary' }, `↑ ${fmtBps(rate.tx)}`)] : muted('–')),
    h('td', { className: 'text-end num text-nowrap' }, rekey != null ? fmtSpan(rekey) : muted('–')),
    h('td', {}, h('span', { className: `badge bg-${GRADE_KIND[conn.rating.grade] ?? 'secondary'}-lt`, title: t('Security score {score}/100', { score: conn.rating.score }) }, `${conn.rating.grade} · ${conn.rating.score}`)),
    h('td', { className: 'text-end' }, button('', 'chevron-right', e => { e.stopPropagation(); go(); }, 'btn-icon btn-ghost-secondary', { title: tip, ariaLabel: tip })));
}

// Persistent column sort for the IPsec overview table.
const ipsecSort = { key: null, dir: 1 };
// The table's columns as [sort key or null, heading, value to sort by, right aligned].
const IPSEC_COLS = [
  ['name', 'Connection', c => connTitle(c).toLowerCase()],
  ['state', 'State', c => (isUp(c) ? 0 : 1)],
  [null, 'Remote gateway'],
  [null, 'Tunnels'],
  ['rate', 'Live rate', c => { const r = rateOf(c); return r ? r.rx + r.tx : -1; }, true],
  ['rekey', 'Next rekey', c => nextRekey(c) ?? 1e12, true],
  ['grade', 'Grade', c => c.rating?.score ?? -1],
  [null, ''],
];

// The table of connections with its search box and state filter (their state survives the redraws of the poll).
function tableCard(data, { search, filter }, state, open, rerender) {
  const all = data.connections;
  const filtered = all.filter(c => passes(c, state));
  const activeCol = IPSEC_COLS.find(([k]) => k && k === ipsecSort.key);
  const shown = activeCol
    ? [...filtered].sort((a, b) => {
      const x = activeCol[2](a), y = activeCol[2](b);
      return (x < y ? -1 : x > y ? 1 : 0) * ipsecSort.dir;
    })
    : filtered;
  const up = all.filter(isUp).length;
  const natt = all.filter(c => isUp(c) && (c.ike?.nat || c.ike?.floated)).length;
  const clearFilters = () => {
    state.q = '';
    state.filter = 'all';
    const box = search?.querySelector?.('input');
    if (box) { box.value = ''; search.classList.remove('has-value'); }
    filter.node.value = 'all';
    rerender();
  };
  const body = shown.length
    ? shown.map(c => row(c, data, open))
    : [h('tr', {}, h('td', { colSpan: IPSEC_COLS.length, className: 'text-secondary py-3' },
      all.length
        ? h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('No connection matches the filter.'), button('Clear filters', 'x-lg', clearFilters))
        : t('No IPsec connections are configured. Add them in /etc/config/ipsec.')))];
  const head = IPSEC_COLS.map(([key, col, , right]) => {
    const cls = right ? 'text-end' : '';
    if (!key) return h('th', { className: cls }, col ? t(col) : '');
    const active = ipsecSort.key === key;
    return sortHead(col, active ? ipsecSort.dir : 0, () => { ipsecSort.dir = active ? -ipsecSort.dir : (key === 'rate' || key === 'grade' ? -1 : 1); ipsecSort.key = key; rerender(); }, { cls });
  });
  return h('div', { className: 'card ipsec-table' },
    cardHead({
      iconName: 'shield-lock',
      title: t('IPsec connections'),
      subtitle: t('{shown} of {total} shown · {up} established', { shown: shown.length, total: all.length, up }),
      end: all.length ? [
        natt ? badge(t('{n} NAT-T', { n: natt }), 'warning') : null,
        badge(t('{up} / {total} up', { up, total: all.length }), up === all.length ? 'success' : up === 0 ? 'danger' : 'info'),
      ] : null,
    }),
    h('div', { className: 'card-body border-bottom d-flex flex-wrap align-items-center gap-2' },
      h('div', { className: 'flex-grow-1', style: 'min-width: 14rem; max-width: 28rem' }, search), filter.node),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter card-table table-hover', style: 'min-width: 48rem' },
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, body))),
    h('p', { className: 'card-footer text-secondary mb-0' }, t('Each row is one IKE SA with its tunnels (child SAs). Click a row for the IKE and tunnel details, the traffic and the score. Live rates are measured in this browser between polls.')));
}

// The cards of the overview. `data` carries the connections, the destinations and networks (see index.js), `controls`
// the search box and state selector, `open(conn)` shows a connection's section.
export function overviewCards(data, controls, state, open, rerender) {
  return [
    verdictCard(data),
    mapCard(data, state, open, rerender),
    rekeyCard(data.connections),
    tableCard(data, controls, state, open, rerender),
  ];
}
