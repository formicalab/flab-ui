// "All sessions": the topology and the sessions side by side, one column each. A value that is not what most sessions
// have (a filter, a route count, a capability) is highlighted.
import { h } from '../../../core/dom.js';
import { badge, cardHead, mono, muted } from '../../../core/ui.js';
import { fmtNum } from '../../../core/format.js';
import { bar, linkTo } from '../parts.js';
import { topologyCard } from './topology.js';
import { ipsecLink, oneSided } from './peer.js';
import { isUp, peerDot, peerTitle, stateKind, stateText } from './util.js';
import { t } from '../../../core/i18n.js';

// Over all channels of a peer: the sum of one route counter, and the distinct names of the filters in one direction.
const routes = (p, key) => p.channels.reduce((n, c) => n + (c.routes?.[key] ?? 0), 0);
const filters = (p, key) => [...new Set(p.channels.map(c => c[key]).filter(Boolean))].join(', ');
// A countdown as a bar; `urgent` turns it amber in the last quarter (a keepalive counting down is normal).
const timer = (tm, urgent = true) => (tm ? h('div', { className: 'vstack gap-1', style: 'min-width: 6rem' }, bar(tm.left, tm.total, urgent && tm.left / tm.total < 0.25 ? 'warning' : 'success', 'Timer'),
  h('div', { className: 'small text-secondary' }, t('{left} s left of {total} s', { left: tm.left.toFixed(0), total: tm.total }))) : muted('–'));

// The rows: a label, the cell of a peer, and (for the rows that are compared) the text that is compared.
function rows(data) {
  const installed = name => data.paths.filter(p => p.peer === name && p.in_kernel).length;
  return [
    ['State', p => badge(stateText(p.state), stateKind(p.state)), p => p.state],
    ['Since', p => p.since ?? '–'],
    ['Neighbor', p => h('span', {}, mono(p.neighbor ?? '–'), h('span', { className: 'text-secondary' }, ` · AS ${p.neighbor_as ?? '–'}`))],
    ['Tunnel', p => h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, p.iface ? mono(p.iface) : muted('–'), ipsecLink(p, data.ipsec))],
    ['Routes received', p => fmtNum(routes(p, 'imported')), p => String(routes(p, 'imported'))],
    ['Routes announced', p => fmtNum(routes(p, 'exported')), p => String(routes(p, 'exported'))],
    ['Best routes', p => fmtNum(routes(p, 'preferred'))],
    ['Installed next hops', p => fmtNum(installed(p.name))],
    ['Hold timer', p => timer(p.hold_timer)],
    ['Keepalive timer', p => timer(p.keepalive_timer, false)],
    ['Import filter', p => filters(p, 'input_filter') || muted(t('none')), p => filters(p, 'input_filter')],
    ['Export filter', p => filters(p, 'output_filter') || muted(t('none')), p => filters(p, 'output_filter')],
    ['Capabilities not used', p => {
      const list = oneSided(p);
      return list.length ? h('div', { className: 'small text-wrap' }, list.join(', ')) : muted(t('none'));
    }, p => oneSided(p).join()],
    ...(data.peers.some(p => p.last_error) ? [['Last error', p => (p.last_error ? h('span', { className: 'text-danger text-wrap' }, p.last_error) : muted('–'))]] : []),
  ];
}

// The comparison table; a column heading opens the session's page.
function compareCard(data, show) {
  if (data.peers.length < 2) return null;
  return h('div', { className: 'card bgp-compare' },
    cardHead({ iconName: 'arrows-exchange', title: t('Side by side'), subtitle: t('Highlighted: a value that most sessions do not have') }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
      h('thead', {}, h('tr', {}, h('th', {}), data.peers.map(p => h('th', { title: peerTitle(p) },
        h('span', { className: 'd-inline-flex align-items-center gap-2 text-nowrap' }, peerDot(data, p.name), linkTo(p.name, 'Show this session', () => show(p.name)),
          h('span', { className: `status-dot status-${isUp(p) ? 'green' : 'red'}` })))))),
      h('tbody', {}, rows(data).map(([label, cell, compare]) => {
        const values = compare ? data.peers.map(compare) : [];
        const common = values.length ? [...values].sort((a, b) => values.filter(v => v === b).length - values.filter(v => v === a).length)[0] : null;
        return h('tr', {}, h('th', { scope: 'row', className: 'text-secondary fw-normal text-nowrap' }, t(label)),
          data.peers.map((p, i) => h('td', { className: compare && values[i] !== common ? 'bg-warning-lt bgp-differs' : '' }, cell(p))));
      })))));
}

// The nodes of the view. `show(name)` opens a session's page.
export function sessionsView(data, show) {
  return [topologyCard(data), compareCard(data, show)];
}
