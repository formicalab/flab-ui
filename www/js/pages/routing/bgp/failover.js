// "Who carries what": every learned prefix against every peer (in use, standing by, not offered), a what-if that switches
// sessions off and shows what BIRD would then do (simulate.js; nothing is sent to the router), what each single failure
// and the failure of both peers of a region would do, and how the next hops are spread over the peers.
import { h } from '../../../core/dom.js';
import { alert, badge, button, cardHead } from '../../../core/ui.js';
import { bar } from '../parts.js';
import { peerColor, peerDot, peerLabel, peerLabels, peerTitle } from './util.js';
import { coverage, outcome, simulate } from './simulate.js';
import { openRouteDetail } from './routedetail.js';
import { t, tn } from '../../../core/i18n.js';

// The status of a simulated prefix, as a badge.
const STATUS = {
  same: ['unchanged', ''],
  reduced: ['fewer paths', 'warning'],
  moved: ['moves', 'info'],
  lost: ['unreachable', 'danger'],
};

// One cell: what `peer` does for the prefix of `row`, with the length of the AS path it offers.
function cell(data, row, peer, down) {
  const path = row.offers.get(peer);
  if (!path) return h('td', { className: 'text-center text-secondary bgp-none', title: t('Not offered by this peer') }, '–');
  if (down.has(peer)) return h('td', { className: 'text-center text-secondary opacity-50 bgp-off', title: t('This session is switched off in the simulation') }, '✕');
  const active = row.after.has(peer);
  const taken = active && !row.now.has(peer);
  const color = peerColor(data, peer);
  const hops = path.as_path.length;
  return h('td', { className: `text-center ${active ? 'bgp-active' : 'bgp-standby'}${taken ? ' bgp-taken bg-warning-lt' : ''}` },
    h('button', {
      type: 'button', className: 'btn btn-link p-0 border-0 text-decoration-none d-inline-flex flex-column align-items-center lh-1',
      title: active ? t('In use: {hops} AS in the path', { hops }) : t('Standing by: {hops} AS in the path', { hops }),
      onclick: () => openRouteDetail(row.prefix, data),
    },
    h('span', { className: `fs-2 lh-1 ${active ? `text-${color}` : 'text-secondary'}` }, active ? '●' : '○'),
    h('span', { className: 'small text-secondary' }, taken ? t('takes over') : `${hops} AS`)));
}

// The switches that take sessions down in the simulation, in the column headings.
function peerHead(data, peer, label, state, rerender) {
  const off = state.down.has(peer.name);
  const input = h('input', {
    type: 'checkbox', className: 'form-check-input', checked: !off, ariaLabel: t('{name} is up', { name: peer.name }),
    onchange: () => { if (off) state.down.delete(peer.name); else state.down.add(peer.name); rerender(); },
  });
  return h('th', { className: 'text-center', title: peerTitle(peer) },
    h('div', { className: 'd-flex flex-column align-items-center gap-1' },
      h('span', { className: 'd-inline-flex align-items-center gap-2' }, peerDot(data, peer.name), label),
      h('label', { className: 'form-check form-switch m-0 bgp-switch', title: t('Switch off to see what happens if this session fails') }, input)));
}

// The matrix card.
function matrix(data, state, rerender) {
  const labels = peerLabels(data.peers);
  const down = state.down;
  const rows = simulate(data, down);
  const count = outcome(rows);
  const simulating = down.size > 0;
  const names = [...down].map(n => labels.get(n) ?? n).join(', ');
  const banner = simulating ? alert(count.lost ? 'danger' : 'warning', count.lost ? 'x-circle' : 'info-circle',
    t('Simulation: {names} switched off', { names }),
    h('div', {},
      h('div', {}, t('Move to another path: {moved} · fewer paths: {reduced} · unreachable through BGP: {lost} · unchanged: {same}', count)),
      h('div', { className: 'small text-secondary' }, t('Nothing is sent to the router: BIRD\'s selection rules are applied to the routes it has now, so what the neighbors would advertise after a real failure is not known.'))),
    button(t('Switch all on'), 'arrow-counterclockwise', () => { state.down.clear(); rerender(); }), { className: 'bgp-sim m-3 mb-0' }) : null;

  return h('div', { className: 'card bgp-matrix' },
    cardHead({ iconName: 'shield-check', title: t('Who carries what'), subtitle: t('Switch a session off to see what would happen if it failed') }),
    banner,
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover text-nowrap' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Prefix')), data.peers.map(p => peerHead(data, p, labels.get(p.name), state, rerender)), simulating ? h('th', {}, t('Then')) : null)),
      h('tbody', {}, rows.length ? rows.map(row => h('tr', { className: row.status === 'lost' ? 'table-danger bgp-lost' : '' },
        h('td', {}, h('button', { type: 'button', className: 'btn btn-link p-0 border-0 font-monospace fw-semibold', title: t('How BIRD chose the route for this prefix'), onclick: () => openRouteDetail(row.prefix, data) }, row.prefix)),
        data.peers.map(p => cell(data, row, p.name, down)),
        simulating ? h('td', {}, badge(t(STATUS[row.status][0]), STATUS[row.status][1])) : null))
        : h('tr', {}, h('td', { colSpan: data.peers.length + 2, className: 'text-secondary' }, t('No prefix was learned.')))))),
    h('div', { className: 'card-footer small text-secondary d-flex flex-wrap gap-3' },
      h('span', {}, h('b', { className: 'text-primary' }, '●'), ' ', t('in use (forwarding now)')),
      h('span', {}, h('b', {}, '○'), ' ', t('standing by, used if the better paths go')),
      h('span', {}, '– ', t('not offered by that peer'))));
}

// What each single failure does, and what losing every peer that offers a prefix does, with a button that simulates it.
function failures(data, state, rerender) {
  if (data.peers.length < 2 || !data.paths.length) return null;
  const labels = peerLabels(data.peers);
  const show = names => { state.down = new Set(names); rerender(); };
  const line = (key, names, text, tone) => h('li', { className: 'list-group-item d-flex align-items-center flex-wrap gap-3' },
    h('span', { className: `status-dot status-${tone}` }),
    h('div', { className: 'flex-fill' }, h('div', { className: 'fw-medium' }, key), h('div', { className: 'small text-secondary' }, text)),
    button(t('Simulate'), 'play-fill', () => show(names)));
  const single = data.peers.map(p => {
    const n = outcome(simulate(data, new Set([p.name])));
    const text = n.lost ? tn('{n} prefix would become unreachable.', '{n} prefixes would become unreachable.', n.lost)
      : t('Nothing is lost. Move to another path: {moved} · fewer paths: {reduced}', n);
    return line(t('If {name} fails', { name: labels.get(p.name) }), [p.name], text, n.lost ? 'red' : 'green');
  });
  const groups = coverage(data).map(g => {
    const names = g.peers.map(n => labels.get(n)).join(' + ');
    return line(t('If {names} all fail', { names }), g.peers, t('{prefixes} would have no BGP route left: only they offer it.', { prefixes: g.prefixes.join(', ') }), 'orange');
  });
  return h('div', { className: 'card bgp-failures' },
    cardHead({ iconName: 'activity', title: t('What each failure would do'), subtitle: t('Worked out from the routes BIRD has now') }),
    h('ul', { className: 'list-group list-group-flush' }, single, groups));
}

// How many prefixes use each peer as an installed (active) next hop: shows how traffic is spread.
function share(data) {
  const total = new Set(data.paths.map(p => p.prefix)).size;
  if (!total) return null;
  const installed = new Map();
  for (const r of data.paths) if (r.in_kernel) installed.set(r.peer, (installed.get(r.peer) ?? 0) + 1);
  return h('div', { className: 'card share' },
    cardHead({ iconName: 'arrows-exchange', title: t('Active next hops per peer'), subtitle: t('Prefixes whose traffic can leave through each peer (equal-cost multipath).') }),
    h('div', { className: 'card-body vstack gap-2' }, data.peers.map(p => {
      const active = installed.get(p.name) ?? 0;
      return h('div', { className: 'row g-2 align-items-center' },
        h('div', { className: 'col-12 col-sm-4' }, peerLabel(data, p.name)),
        h('div', { className: 'col-8 col-sm-5' }, bar(active, total, active ? 'success' : 'danger', t('{name}: prefixes with an installed next hop', { name: p.name }))),
        h('div', { className: 'col-4 col-sm-3 text-end small text-secondary', title: t('Prefixes for which this peer is an installed next hop') }, `${active} / ${total}`));
    })));
}

// The nodes of the view. `state.down` is the set of sessions switched off.
export function failoverView(data, { state, rerender }) {
  for (const name of [...state.down]) if (!data.peers.some(p => p.name === name)) state.down.delete(name);
  return [matrix(data, state, rerender), failures(data, state, rerender), share(data)];
}
