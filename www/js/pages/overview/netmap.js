// The home network map of the Overview, drawn like the Routing page's map (core/fan.js): the router at the left and a card per part of the network at the right,
// the Internet first and largest. It shows connections and interfaces (state, addresses, traffic); where destinations go is the Routing page's.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { fanCard, fanHub, fanMap } from '../../core/fan.js';
import { copyValue } from '../../core/clipboard.js';
import { badge, datagridItem } from '../../core/ui.js';
import { fmtDur, fmtLine } from '../../core/format.js';
import { isModem, protoText } from '../../core/netifd.js';
import { t, tn } from '../../core/i18n.js';
import { internetUplinks } from './model.js';
import { generations } from './netmap-model.js';

// Below this many bytes per second a direction is taken as idle (housekeeping chatter).
const IDLE = 5000;

// Carrier-grade NAT (RFC 6598): a mobile or fibre provider's address shared with other customers.
const isCarrierNat = address => {
  const [a, b] = String(address).split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
};

const rateText = rate => `↓ ${fmtLine(rate.down)}  ↑ ${fmtLine(rate.up)}`;
const muted = (...content) => h('div', { className: 'small text-secondary' }, content);
// Tabler's placeholder for a figure still being measured, as wide as the figure.
const pending = width => h('span', { className: 'placeholder-glow d-block' }, h('span', { className: 'placeholder rounded', style: `width: ${width}` }));

// Packets on a card's line and its width, from its traffic. `downIn`: download comes from the card into the router (Internet, tunnels), not out to it (Wi-Fi).
function traffic(rate, downIn) {
  const down = (rate?.down ?? 0) > IDLE, up = (rate?.up ?? 0) > IDLE;
  const flow = down && up ? 'both' : down ? (downIn ? 'in' : 'out') : up ? (downIn ? 'out' : 'in') : null;
  return { flow, width: 1.5 + Math.min(4, Math.max(0, Math.log10(((rate?.down ?? 0) + (rate?.up ?? 0)) / 1000 + 1))) };
}

// A link to `page` when the menu offers it, else just the text.
const pageLink = (page, content) => (document.querySelector(`a[href="#${page}"]`) ? h('a', { href: `#${page}` }, content) : content);

// An address with its prefix length; a single IPv4 host address (/32) reads without it.
const cidr = a => (a.mask == null || (a.mask === 32 && !a.address.includes(':')) ? a.address : `${a.address}/${a.mask}`);
const values = list => (list.length ? h('div', {}, list.map(v => h('div', {}, copyValue(v)))) : null);

// One connection or interface inside a card: a dot for its state, name and protocol, then what it sits on, its addresses and whatever else.
function entry({ name, proto, up = true, pending = false, on = null, addresses = [], extra = null, page = 'interfaces' }) {
  const el = h('div', { className: 'fl-netmap-entry' },
    h('div', { className: 'd-flex align-items-center gap-2' },
      h('span', { className: `status-dot bg-${up ? 'green' : pending ? 'yellow' : 'red'}` }),
      h('span', { className: 'fw-bold' }, pageLink(page, name)),
      proto ? h('span', { className: 'small text-secondary' }, proto) : null,
      up ? null : badge(pending ? t('pending') : t('down'), pending ? 'warning' : 'danger')),
    on ? muted(on) : null,
    addresses.map(a => h('div', { className: 'small' }, copyValue(a))),
    extra);
  el.dataset.iface = name;
  return el;
}
const entries = list => h('div', { className: 'fl-netmap-body d-flex flex-wrap align-items-start column-gap-4 row-gap-3' }, list);

// The DNS servers the Internet connections brought, or the received but inactive ones, marked as such.
function dnsFact(uplinks) {
  const active = [...new Set(uplinks.flatMap(u => u.dns))];
  if (active.length) return values(active);
  const unused = [...new Set(uplinks.flatMap(u => u.inactiveDns))];
  if (unused.length) return h('div', { title: t('Received but inactive: netifd is using another DNS data source.') }, values(unused), muted(t('not used')));
  return uplinks.some(u => u.route4 || u.route6) ? muted(t('not received from provider')) : null;
}

// The facts side by side, each as wide as its longest line: a fact that does not fit moves to the next line whole, and an address breaks only on a screen
// narrower than itself.
const facts = rows => h('div', { className: 'd-flex flex-wrap column-gap-4 row-gap-3 my-2' }, rows.map(([title, content]) => datagridItem(title, content)));

// The modem of an interface: the one that names it, or the only one for an interface whose protocol drives a modem.
const modemOf = (modems, u) => modems.find(m => m.interface === u.name) ?? (modems.length === 1 && isModem(u.proto) ? modems[0] : null);

// The mobile network a modem is on: the operator, the technology and the signal (a percentage from ModemManager, else the power uqmi reports).
function modemInfo(m) {
  const signal = m.signal != null ? t('signal {pct}%', { pct: m.signal }) : m.rsrp != null ? `RSRP ${m.rsrp} dBm` : m.rssi != null ? `RSSI ${m.rssi} dBm` : null;
  const registration = m.registration === 'home' || m.registration === 'registered' ? null : m.registration;
  return h('div', m.model ? { title: m.model } : {},
    h('div', {}, m.operator ?? t('Unknown'), registration ? h('span', { className: 'ms-2' }, badge(registration === 'roaming' ? t('roaming') : registration, 'warning')) : null),
    muted([generations(m.technologies), signal].filter(Boolean).join(' · ')));
}

// Behind carrier-grade or other NAT, the address the Internet sees (the router asked for it).
function publicFact(address) {
  if (address === undefined) return pending('8rem');
  return address ? h('div', {}, copyValue(address), muted(t('as seen by cloudflare.com'))) : muted(t('not available'));
}

// What the provider sent over the connections that carry the default routes, and what did not come.
function internetFacts(network, uplinks, { modems, publicAddress }, natted) {
  if (network.unavailable)
    return [muted(t('Connection data is unavailable')), facts([['IPv4', t('Not reported')], ['IPv6', t('Not reported')]]), muted(t('Delegation data is unavailable.'))];
  const ipv4 = uplinks.flatMap(u => u.ipv4.map(cidr));
  const noAddress = !ipv4.length && uplinks.some(u => u.route4);
  const prefixes = network.prefixes.length ? h('div', {}, network.prefixes.map(p => h('div', {},
    copyValue(`${p.address}/${p.mask}`),
    p.valid ? muted(t('valid {dur}', { dur: fmtDur(p.valid) })) : null,
    p.assigned.length ? null : muted(t('Not delegated to any network'))))) : null;
  const gateways = [...new Set(uplinks.flatMap(u => [u.route4?.gateway, u.route6?.gateway]).filter(g => g && g !== '0.0.0.0' && g !== '::'))];
  const missing = [
    network.ipv4 ? null : t('No {label} default route', { label: 'IPv4' }),
    network.ipv6 ? null : t('No {label} default route', { label: 'IPv6' }),
    network.prefixes.length || network.upstream ? null : t('No IPv6 prefix is delegated'),
  ].filter(Boolean);
  return [
    facts([
      [t('Mobile network'), uplinks.map(u => modemOf(modems, u)).filter(Boolean).map(modemInfo)[0] ?? null],
      [t('Public address'), natted ? publicFact(publicAddress) : null],
      ['IPv4', noAddress ? h('span', { className: 'text-warning' }, t('no address')) : values(ipv4)],
      ['IPv6', values(uplinks.flatMap(u => u.ipv6.map(a => `${a.address}/${a.mask}`)))],
      [t('Delegated prefix'), prefixes],
      [t('Gateway'), values(gateways)],
      ['DNS', dnsFact(uplinks)],
    ]),
    missing.length ? muted(missing.join(' · ')) : null,
  ];
}

// The Internet card: the connections that carry the traffic to it, the traffic in large figures and what the provider sent. A default route held by a tunnel
// (a VPN for all traffic) is named in a badge.
function internetCard(network, uplinks, rate, measuring, provider) {
  const tone = network.unavailable ? 'secondary' : network.online ? 'primary' : 'danger';
  const names = uplinks.length ? uplinks.map(u => u.name) : network.sources;
  const tunnelled = network.sources.filter(n => !network.uplinks.some(u => u.name === n));
  const protos = [...new Set(uplinks.map(u => protoText(u.proto)))].join(' + ');
  const uptime = uplinks.find(u => u.uptime != null)?.uptime;
  const figure = (label, value) => h('div', {}, muted(label), h('div', { className: 'h2 mb-0 text-nowrap' }, value));
  // The WAN's own address is not public: behind carrier-grade NAT, or another router or modem.
  const natted = Boolean(network.ipv4?.private && !network.upstream);
  return fanCard({
    cls: 'fl-netmap-internet', color: tone, tint: network.online || network.unavailable ? '' : ' bg-danger-lt', iconName: 'globe2',
    heading: network.upstream ? t('Upstream router') : t('The internet'),
    name: names.length ? names.map((n, i) => [i ? ' + ' : null, pageLink('interfaces', n)]) : t('Offline'),
    note: [protos, uptime != null ? t('up {dur}', { dur: fmtDur(uptime) }) : null].filter(Boolean).join(' · '),
    badges: [network.unavailable ? badge(t('Unknown'), 'secondary') : network.online ? badge(t('Connected'), 'success') : badge(t('Offline'), 'danger'),
      tunnelled.length ? badge(t('Default route via {name}', { name: tunnelled.join(' + ') }), 'info') : null,
      network.ipv4?.private && !network.upstream && !tunnelled.includes(network.ipv4.name)
        ? badge(isCarrierNat(network.ipv4.address) ? t('carrier-grade NAT') : t('private address'), 'warning') : null],
    body: h('div', { className: 'fl-netmap-body' },
      rate || measuring ? h('div', { className: 'd-flex flex-wrap column-gap-4 mb-2' },
        figure(t('Download'), rate ? fmtLine(rate.down) : pending('6rem')), figure(t('Upload'), rate ? fmtLine(rate.up) : pending('6rem'))) : null,
      internetFacts(network, uplinks, provider, natted)),
  });
}

// `view`: { nodes, rates (mapRates), network (readOverviewNetwork), interfaces (interfaceRows), router: { name, model }, health: 'success' | 'warning' | 'danger',
// measuring: the rates wait for a second sample; provider: { modems (flab.system modem), publicAddress (undefined until asked) } }.
export function networkMap({ nodes, rates, network, interfaces, router, health, measuring = false, provider = { modems: [] } }) {
  const rateLine = rate => (rate ? muted(rateText(rate)) : measuring ? pending('9rem') : null);
  const main = internetUplinks(network);
  const others = network.uplinks.filter(u => !main.includes(u));
  const covered = new Set(network.uplinks.map(u => u.name));
  const rest = interfaces.filter(i => !covered.has(i.name));
  const item = i => entry({ name: i.name, proto: i.proto, up: i.up, pending: i.pending, on: i.on, addresses: [...i.v4, ...i.v6, ...i.delegated],
    extra: i.tunnel ? rateLine(rates.tunnels?.[i.name]) : null });

  const online = network.online || network.unavailable;
  const rows = [{ card: internetCard(network, main, rates.internet, measuring, provider), color: online ? 'primary' : 'danger', dead: !online, ...traffic(rates.internet, true) }];

  // Connections besides the ones of the default routes (a voice line, say), and provider connections that are down.
  const extra = [...others.map(u => entry({
    name: u.name, proto: [protoText(u.proto), u.uptime != null ? t('up {dur}', { dur: fmtDur(u.uptime) }) : null].filter(Boolean).join(' · '),
    addresses: [...u.ipv4.map(cidr), ...u.ipv6.map(a => `${a.address}/${a.mask}`)],
    extra: [modemOf(provider.modems, u) ? modemInfo(modemOf(provider.modems, u)) : null,
      u.dns.length || u.inactiveDns.length ? muted(`DNS ${(u.dns.length ? u.dns : u.inactiveDns).join(', ')}${u.dns.length ? '' : ` (${t('not used')})`}`) : null],
  })), ...rest.filter(i => i.upstream && !i.tunnel).map(item)];
  if (extra.length)
    rows.push({ card: fanCard({ color: 'purple', iconName: 'arrow-left-right', heading: t('Other connections'), name: tn('{n} connection', '{n} connections', extra.length), body: entries(extra) }), color: 'purple' });

  const local = rest.filter(i => !i.tunnel && !i.upstream);
  const clients = nodes.wifi?.clients;
  const wifi = nodes.wifi && entry({ name: 'Wi-Fi', page: 'radios', on: clients == null ? t('wireless networks') : tn('{n} device', '{n} devices', clients),
    extra: rateLine(rates.wifi) });
  if (local.length || wifi)
    rows.push({ card: fanCard({ color: 'green', iconName: 'network', heading: t('Local networks'), name: local.length ? local.map(i => i.name).join(' + ') : 'Wi-Fi',
      body: entries([...local.map(item), wifi]) }), color: 'green', ...traffic(rates.wifi, false) });

  const tunnels = rest.filter(i => i.tunnel);
  if (tunnels.length) {
    const sum = tunnels.map(i => rates.tunnels?.[i.name]).filter(Boolean).reduce((s, r) => ({ down: s.down + r.down, up: s.up + r.up }), { down: 0, up: 0 });
    rows.push({ card: fanCard({ color: 'cyan', iconName: 'shield-lock', heading: t('VPN tunnels'), name: t('{n} of {total} up', { n: tunnels.filter(i => i.up).length, total: tunnels.length }),
      body: entries(tunnels.map(item)) }), color: 'cyan', ...traffic(sum, true) });
  }

  const hub = fanHub(health === 'success' ? 'primary' : health,
    icon('router', 56, 'text-primary'),
    h('div', { className: 'fw-bold fs-2 text-break' }, router.name),
    router.model ? muted(router.model) : null);
  const map = fanMap(hub, rows);
  map.classList.add('fl-netmap');
  return map;
}
