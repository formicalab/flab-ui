// The Internet section of the Overview: how the router reaches the Internet (IPv4 and IPv6, their DNS servers) and the IPv6 prefixes delegated to it.
// The overall state (connected, offline, behind another router) is the Internet stat card at the top of the page, built from `connectionSummary`.
import { h } from '../../core/dom.js';
import { badge, cardHead, datagridItem } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtDur } from '../../core/format.js';
import { t } from '../../core/i18n.js';

// The overall state for the Internet stat card: { text, tone, note } (which WAN carries the traffic, or why there is none).
export function connectionSummary(network) {
  if (network.unavailable) return { text: t('Unknown'), tone: 'secondary', note: t('Connection data is unavailable') };
  if (network.upstream) return { text: t('Upstream router'), tone: 'info', note: t('Default route via {gateway} on {name}', { gateway: network.ipv4.gateway, name: network.ipv4.name }) };
  if (network.online) return { text: t('Connected'), tone: 'success', note: t('Via {sources}', { sources: network.sources.join(' + ') }) };
  return { text: t('Offline'), tone: 'danger', note: network.sources.length ? t('{sources} has no usable address', { sources: network.sources.join(' + ') }) : t('No WAN default route is installed') };
}

// Items in even columns (one on a narrow screen), so addresses of the same family line up under each other.
const grid = (items, col = 'col-md-6') => h('div', { className: 'row g-4' }, items.filter(Boolean).map(i => h('div', { className: col }, i)));

// What a provider delegated by one prefix: the prefix with its source, and the part handed to each of the router's networks, four to a row.
const prefixBlock = p => grid([
  datagridItem(t('Provider prefix'), [copyValue(`${p.address}/${p.mask}`), ' ', badge(t('received'), 'success')]),
  datagridItem(t('Source'), `${p.source}${p.valid ? ` · ${t('valid {dur}', { dur: fmtDur(p.valid) })}` : ''}`),
  ...p.assigned.map(a => datagridItem(t('Delegated to {name}', { name: a.name }), copyValue(`${a.address}/${a.mask}`))),
  p.assigned.length ? null : datagridItem(t('Delegated'), t('None: no part of this prefix is delegated to the router\'s networks.'))], 'col-md-6 col-xl-3');

// The IPv6 delegation card: every prefix the provider delegated and what the router handed on. Behind another router (an upstream uplink) there is
// nothing to delegate, so it is left out; otherwise a missing delegation says so.
function delegationCard(network) {
  if (network.upstream && !network.prefixes.length) return null;
  const list = network.unavailable ? [] : network.prefixes;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'diagram-3', title: t('IPv6 delegation'), subtitle: list.length > 1 ? t('{n} prefixes', { n: list.length }) : t('The prefix the provider delegated and where the router hands it on') }),
    h('div', { className: 'card-body' }, list.length
      ? list.flatMap((p, i) => [i ? h('hr', { className: 'my-3' }) : null, prefixBlock(p)]).filter(Boolean)
      : h('div', { className: 'text-secondary' }, network.unavailable ? t('Delegation data is unavailable.') : t('No IPv6 prefix is delegated: no part of a provider prefix goes to this router\'s networks.'))));
}

// The Internet cards: IPv4 and IPv6 with their DNS servers, then the IPv6 delegation.
export function internetCards(network) {
  return [
    h('div', { className: 'card' }, cardHead({ iconName: 'globe2', title: t('Internet connectivity'), subtitle: t('The address and DNS servers of each IP version') }),
      h('div', { className: 'card-body' }, grid([
        protocol('IPv4', network.ipv4, network.unavailable),
        datagridItem(t('IPv4 DNS'), dnsContent(network, 4)),
        protocol('IPv6', network.ipv6, network.unavailable),
        datagridItem(t('IPv6 DNS'), dnsContent(network, 6))]))),
    delegationCard(network),
  ];
}

// One address family: its address (flagged when private), or why the family is not available. Only addresses that
// came from a provider say "received"; a configured one says "static".
function protocol(label, wan, unknown) {
  const state = unknown ? [t('unknown'), ''] : !wan ? [t('unavailable'), ''] : !wan.address ? [t('no address'), 'warning']
    : wan.static ? [t('static'), 'info'] : [t('received'), 'success'];
  return datagridItem(label, unknown ? t('Not reported')
    : wan ? [
      h('div', {}, wan.address ? copyValue(`${wan.address}${wan.mask != null ? `/${wan.mask}` : ''}`, wan.address) : h('span', { className: 'font-monospace' }, t('no address')), ' ', badge(...state)),
      h('div', { className: 'text-secondary small' }, `${wan.name} · ${wan.proto}${wan.private ? ` · ${t('private address')}` : ''}${wan.gateway ? ` · ${t('via {gw}', { gw: wan.gateway })}` : ''}${wan.uptime != null ? ` · ${t('up {dur}', { dur: fmtDur(wan.uptime) })}` : ''}`),
    ] : t('No {label} default route', { label }));
}

// The DNS servers of one family, one per line in monospace, or why there are none. Servers that were received but are not used say why under the list.
function dnsContent(network, family) {
  const wan = family === 4 ? network.ipv4 : network.ipv6;
  const active = family === 4 ? network.dns4 : network.dns6;
  const inactive = family === 4 ? network.inactiveDns4 : network.inactiveDns6;
  const lines = list => list.map(s => h('div', {}, copyValue(s)));
  if (network.unavailable) return h('span', { className: 'text-secondary' }, t('unknown'));
  if (active.length) return lines(active);
  if (inactive.length) return [h('div', { className: 'text-secondary' }, lines(inactive)),
    h('div', { className: 'text-secondary small mt-1' }, t('Received but inactive: netifd is using another DNS data source.'))];
  return h('span', { className: 'text-secondary' }, wan ? t('not received from provider') : t('no IPv{family} connection', { family }));
}
