// Topology diagram: this router -> BGP peers -> remote AS, drawn with flex boxes (Tabler cards, badges and status dots) plus SVG connectors.
//
// The connectors use a 0..100 viewBox stretched over the whole column, so every peer cell must have
// the same height and the cells must touch (padding, not gaps); then a peer's vertical center is
// exactly (index + 0.5) / count of the column height. The connectors take their color from the peer's Tabler color (`currentColor`
// under a text-* class) and carry moving packet dots while the session is up; they are hidden on a narrow screen, where the diagram
// stacks.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { packets } from '../../../core/packets.js';
import { badge, cardHead } from '../../../core/ui.js';
import { fmtNum } from '../../../core/format.js';
import { peerClass, peerColor, peerTitle, isUp, stateKind, stateText, isPrivateAs, cmpPrefix, stateDot } from './util.js';
import { t, tn } from '../../../core/i18n.js';

// SVG namespace for the connector elements, the cap on announced prefixes listed in the router node, and the cap on the further
// prefixes its "+N more" tooltip lists (a router can announce thousands).
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_ANNOUNCE_CHIPS = 6;
const MAX_TOOLTIP_PREFIXES = 50;
// Sum of a per-channel route counter (`imported` or `exported`) over all channels of a peer.
const sumRoutes = (p, key) => p.channels.reduce((n, c) => n + (c.routes?.[key] ?? 0), 0);

// One connector per peer, in a column that only shows from the extra-large breakpoint up. `toPeer` selects the curve direction;
// `width` is the column's width in pixels.
function links(items, toPeer, width) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'bgp-links w-100 h-100 d-block');
  svg.setAttribute('aria-hidden', 'true');
  items.forEach(({ color, up }, i) => {
    const y = ((i + 0.5) / items.length * 100).toFixed(2);
    const d = toPeer ? `M0,50 C45,50 55,${y} 100,${y}` : `M0,${y} C45,${y} 55,50 100,50`;
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', `link ${up ? 'up' : 'down'} text-${color}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    if (up) {
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('opacity', '.6');
    } else {
      path.setAttribute('stroke', 'var(--tblr-border-color)');
      path.setAttribute('stroke-dasharray', '3 6');
    }
    svg.append(path);
    if (up) svg.append(...packets(d, { both: true, cls: `text-${color}` }));
  });
  return h('div', { className: 'd-none d-xl-block flex-shrink-0', style: `width: ${width}px; min-height: 100px` }, svg);
}

// What the peers actually receive from this router, whichever protocol it comes from.
function announcedPrefixes(data) {
  const seen = new Map();
  for (const p of data.peers) for (const e of p.exported) if (!seen.has(e.prefix)) seen.set(e.prefix, e);
  return [...seen.values()].sort((a, b) => cmpPrefix(a.prefix, b.prefix));
}

// A node box (the local router, a remote AS): a centered column of icon, name and facts on Tabler's secondary surface.
const nodeBox = (extra, ...kids) => h('div', { className: `bgp-node border rounded-3 bg-surface-secondary p-3 d-flex flex-column align-items-center gap-1 text-center ${extra}` }, ...kids);

// A node's icon, in the primary color.
const nodeIcon = name => icon(name, 30, 'text-primary');

// Left node: this router with its local AS number(s), BIRD version, router ID, a sample of announced
// prefixes (the next ones in a tooltip) and the number of prefixes learned.
function routerNode(data) {
  const localAs = [...new Set(data.peers.map(p => p.local_as).filter(v => v != null))];
  const announced = announcedPrefixes(data);
  const shown = announced.slice(0, MAX_ANNOUNCE_CHIPS);
  const learned = new Set(data.paths.map(p => p.prefix)).size;
  return nodeBox('router border-primary',
    nodeIcon('router'),
    h('b', {}, data.daemon.hostname ?? 'Router'),
    h('div', { className: 'badge-list justify-content-center' }, localAs.length ? badge(`AS ${localAs.join(' / ')}`, 'info') : null, badge('BIRD ' + (data.daemon.version ?? ''))),
    h('div', { className: 'text-secondary small' }, `Router ID ${data.daemon.router_id ?? '–'}`),
    h('hr', { className: 'w-75 my-1' }),
    h('div', { className: 'text-secondary small' }, t('Announces')),
    shown.length
      ? h('div', { className: 'badge-list justify-content-center' }, shown.map(r => h('span', { className: 'badge bg-info-lt font-monospace', title: `${r.protocol} · ${r.kind}` }, r.prefix)),
        announced.length > shown.length ? h('span', { className: 'text-secondary small', title: announced.slice(shown.length, shown.length + MAX_TOOLTIP_PREFIXES).map(r => r.prefix).join('\n') + (announced.length > shown.length + MAX_TOOLTIP_PREFIXES ? '\n…' : '') }, t('+{n} more', { n: announced.length - shown.length })) : null)
      : h('span', { className: 'text-secondary small' }, t('nothing')),
    h('div', { className: 'text-secondary small mt-1' }, tn('Learns {n} prefix', 'Learns {n} prefixes', learned, { n: fmtNum(learned) })));
}

// Middle node for one peer: neighbor address, interface, imported/exported route counts and session state. A Tabler card with a status
// edge in the peer's color (red, with a red tint, when the session is down).
function peerNode(data, p) {
  const up = isUp(p);
  return h('div', { className: 'd-flex flex-fill py-2' },
    h('div', { className: `bgp-peer card card-sm flex-fill mb-0 ${peerClass(data, p.name)} ${up ? 'is-up' : 'is-down bg-danger-lt'}` },
      h('div', { className: `card-status-start bg-${up ? peerColor(data, p.name) : 'danger'}` }),
      h('div', { className: 'card-body d-flex flex-wrap align-items-center column-gap-3 row-gap-1', style: 'min-height: 96px' },
        stateDot(up),
        // The least width of the name: when there is less, the counts and the state go to a second line. The card's height holds both lines,
        // so the cells stay equal, as the connectors need.
        h('div', { className: 'flex-fill overflow-hidden', style: 'flex-basis: 9rem' },
          h('b', { className: 'd-block text-truncate', title: p.name }, peerTitle(p)),
          h('div', { className: 'font-monospace small text-secondary text-truncate' }, `${p.neighbor ?? '–'}${p.iface ? ' · ' + p.iface : ''}`)),
        h('div', { className: 'd-flex align-items-center gap-3 ms-auto' },
          h('div', { className: 'small d-flex gap-2' },
            h('div', { className: 'd-flex align-items-center gap-1', title: t('Routes received from this peer') }, icon('download', 14), fmtNum(sumRoutes(p, 'imported'))),
            h('div', { className: 'd-flex align-items-center gap-1', title: t('Routes announced to this peer') }, icon('upload', 14), fmtNum(sumRoutes(p, 'exported')))),
          badge(stateText(p.state), stateKind(p.state))))));
}

// Right node for a remote AS: how many of its peers are up and how many prefixes were learned from them.
function asNode(asn, peers, data) {
  const prefixes = new Set(data.paths.filter(r => peers.some(p => p.name === r.peer)).map(r => r.prefix)).size;
  const upCount = peers.filter(isUp).length;
  return nodeBox('remote',
    nodeIcon('cloud'),
    h('b', {}, `AS ${asn}`),
    h('div', { className: 'badge-list justify-content-center' }, badge('eBGP', 'info'), isPrivateAs(asn) ? badge(t('private ASN'), '', 'Private-use AS number (RFC 6996)') : null),
    h('div', { className: 'text-secondary small' }, t('{up}/{total} peers up', { up: upCount, total: peers.length })),
    h('div', { className: 'text-secondary small' }, tn('{n} prefix', '{n} prefixes', prefixes, { n: fmtNum(prefixes) })));
}

// The diagram card. Peers are grouped by neighbor AS; the router-to-peers connector spans all peers at
// once, while each AS block draws its own peers-to-AS connector.
export function topologyCard(data) {
  // The card with the given header facts and body.
  const wrap = (subtitle, body) => h('div', { className: 'card' }, cardHead({ iconName: 'diagram-2', title: t('BGP topology'), subtitle }), body);
  if (!data.peers.length) return wrap(null, h('div', { className: 'card-body text-secondary' }, t('No BGP sessions are configured.')));

  const groups = new Map();
  for (const p of data.peers) {
    const key = p.neighbor_as ?? '?';
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  const items = data.peers.map(p => ({ color: peerColor(data, p.name), up: isUp(p) }));
  const blocks = [...groups].map(([asn, peers], i) => h('div', { className: `bgp-block d-flex flex-column flex-xl-row align-items-stretch${i ? ' border-top' : ''}` },
    h('div', { className: 'd-flex flex-column flex-fill overflow-hidden' }, peers.map(p => peerNode(data, p))),
    links(peers.map(p => ({ color: peerColor(data, p.name), up: isUp(p) })), false, 70),
    h('div', { className: 'align-self-xl-center flex-shrink-0 py-2 py-xl-0 mx-auto mx-xl-0', style: 'width: min(100%, 170px)' }, asNode(asn, peers, data))));

  return wrap(`${tn('{n} session', '{n} sessions', data.peers.length)} · ${t('{n} remote AS', { n: groups.size })}`,
    h('div', { className: 'card-body d-flex flex-column flex-xl-row align-items-stretch' },
      h('div', { className: 'align-self-xl-center flex-shrink-0 pb-3 pb-xl-0 mx-auto mx-xl-0', style: 'width: min(100%, 200px)' }, routerNode(data)),
      links(items, true, 80),
      h('div', { className: 'd-flex flex-column flex-fill overflow-hidden' }, blocks)));
}
