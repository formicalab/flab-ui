// The Internet section of the Overview: how the router reaches the Internet (IPv4 and IPv6, their DNS servers) and the IPv6 prefixes delegated to it.
// The overall state (connected, offline, behind another router) is the Internet stat card at the top of the page, built from `connectionSummary`.
import { h } from '../../core/dom.js';
import { badge, cardHead, datagridItem } from '../../core/ui.js';
import { fmtDur } from '../../core/format.js';

// The overall state for the Internet stat card: { text, tone, note } (which WAN carries the traffic, or why there is none).
export function connectionSummary(network) {
  if (network.unavailable) return { text: 'Unknown', tone: 'secondary', note: 'Connection data is unavailable' };
  if (network.upstream) return { text: 'Upstream router', tone: 'info', note: `Default route via ${network.ipv4.gateway} on ${network.ipv4.name}` };
  if (network.online) return { text: 'Connected', tone: 'success', note: `Via ${network.sources.join(' + ')}` };
  return { text: 'Offline', tone: 'danger', note: network.sources.length ? `${network.sources.join(' + ')} has no usable address` : 'No WAN default route is installed' };
}

// Items in even columns (one on a narrow screen), so addresses of the same family line up under each other.
const grid = (items, col = 'col-md-6') => h('div', { className: 'row g-4' }, items.filter(Boolean).map(i => h('div', { className: col }, i)));

// What a provider delegated by one prefix: the prefix with its source, and the part handed to each of the router's networks, four to a row.
const prefixBlock = p => grid([
  datagridItem('Provider prefix', [h('span', { className: 'font-monospace' }, `${p.address}/${p.mask}`), ' ', badge('received', 'success')]),
  datagridItem('Source', `${p.source}${p.valid ? ` · valid ${fmtDur(p.valid)}` : ''}`),
  ...p.assigned.map(a => datagridItem(`Delegated to ${a.name}`, h('span', { className: 'font-monospace' }, `${a.address}/${a.mask}`))),
  p.assigned.length ? null : datagridItem('Delegated', 'None: no part of this prefix is delegated to the router\'s networks.')], 'col-md-6 col-xl-3');

// The IPv6 delegation card: every prefix the provider delegated and what the router handed on. Behind another router (an upstream uplink) there is
// nothing to delegate, so it is left out; otherwise a missing delegation says so.
function delegationCard(network) {
  if (network.upstream && !network.prefixes.length) return null;
  const list = network.unavailable ? [] : network.prefixes;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'diagram-3', title: 'IPv6 delegation', subtitle: list.length > 1 ? `${list.length} prefixes` : 'The prefix the provider delegated and where the router hands it on' }),
    h('div', { className: 'card-body' }, list.length
      ? list.flatMap((p, i) => [i ? h('hr', { className: 'my-3' }) : null, prefixBlock(p)]).filter(Boolean)
      : h('div', { className: 'text-secondary' }, network.unavailable ? 'Delegation data is unavailable.' : 'No IPv6 prefix is delegated: no part of a provider prefix goes to this router\'s networks.')));
}

// The Internet cards: IPv4 and IPv6 with their DNS servers, then the IPv6 delegation.
export function internetCards(network) {
  return [
    h('div', { className: 'card' }, cardHead({ iconName: 'globe2', title: 'Internet connectivity', subtitle: 'The address and DNS servers of each IP version' }),
      h('div', { className: 'card-body' }, grid([
        protocol('IPv4', network.ipv4, network.unavailable),
        datagridItem('IPv4 DNS', dnsContent(network, 4)),
        protocol('IPv6', network.ipv6, network.unavailable),
        datagridItem('IPv6 DNS', dnsContent(network, 6))]))),
    delegationCard(network),
  ];
}

// One address family: its address (flagged when private), or why the family is not available. Only addresses that
// came from a provider say "received"; a configured one says "static".
function protocol(label, wan, unknown) {
  const state = unknown ? ['unknown', ''] : !wan ? ['unavailable', ''] : !wan.address ? ['no address', 'warning']
    : wan.static ? ['static', 'info'] : ['received', 'success'];
  return datagridItem(label, unknown ? 'Not reported'
    : wan ? [
      h('div', {}, h('span', { className: 'font-monospace' }, wan.address ? `${wan.address}${wan.mask != null ? `/${wan.mask}` : ''}` : 'no address'), ' ', badge(...state)),
      h('div', { className: 'text-secondary small' }, `${wan.name} · ${wan.proto}${wan.private ? ' · private address' : ''}${wan.gateway ? ` · via ${wan.gateway}` : ''}${wan.uptime != null ? ` · up ${fmtDur(wan.uptime)}` : ''}`),
    ] : `No ${label} default route`);
}

// The DNS servers of one family, one per line in monospace, or why there are none. Servers that were received but are not used say why under the list.
function dnsContent(network, family) {
  const wan = family === 4 ? network.ipv4 : network.ipv6;
  const active = family === 4 ? network.dns4 : network.dns6;
  const inactive = family === 4 ? network.inactiveDns4 : network.inactiveDns6;
  const lines = list => list.map(s => h('div', { className: 'font-monospace' }, s));
  if (network.unavailable) return h('span', { className: 'text-secondary' }, 'unknown');
  if (active.length) return lines(active);
  if (inactive.length) return [h('div', { className: 'text-secondary' }, lines(inactive)),
    h('div', { className: 'text-secondary small mt-1' }, 'Received but inactive: netifd is using another DNS data source.')];
  return h('span', { className: 'text-secondary' }, wan ? 'not received from provider' : `no IPv${family} connection`);
}
