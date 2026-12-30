// Pure interpretation of network.interface dump for the Overview page.
import { isTunnel } from '../../core/netifd.js';

// Whether an IPv6 address is globally routable (not unspecified/loopback, link-local or unique local).
const isGlobalV6 = address => {
  const a = address.toLowerCase();
  return !a.startsWith('::') && !a.startsWith('fe80:') && !a.startsWith('fc') && !a.startsWith('fd');
};

// Whether an IPv4 address is public: not private, loopback, link-local or carrier-grade NAT.
const isGlobalV4 = address => {
  const [a, b] = address.split('.').map(Number);
  return !(a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
    a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127);
};

// The default route of an interface for one IP family, or null.
const routeOf = (iface, family) => {
  const route = (iface.route ?? []).find(r =>
    family === 4 ? r.target === '0.0.0.0' && Number(r.mask) === 0 :
      r.target === '::' && Number(r.mask) === 0);
  return route ? { gateway: route.nexthop, metric: Number(route.metric ?? 0) } : null;
};

// The first address of `iface[key]` that passes `predicate`.
const addressOf = (iface, key, predicate) => (iface[key] ?? []).find(a => predicate(a.address));

// The interface carrying the default route of one IP family (lowest metric), with its address, gateway and DNS, or null.
function wanOf(ifaces, family) {
  const candidates = ifaces
    .filter(i => i.up && !['loopback', 'lo'].includes(i.interface))
    .map(i => {
      const route = routeOf(i, family);
      const key = family === 4 ? 'ipv4-address' : 'ipv6-address';
      // IPv4: prefer a public address, but accept a private one (router behind a modem, CGNAT): the link is still
      // the path to the Internet. IPv6 needs a global address; link-local and ULA do not reach it.
      const address = addressOf(i, key, family === 4 ? isGlobalV4 : isGlobalV6) ?? (family === 4 ? (i[key] ?? [])[0] : null);
      return route ? {
        name: i.interface,
        proto: i.proto,
        uptime: i.uptime,
        address: address?.address ?? null,
        mask: address?.mask ?? null,
        private: Boolean(address) && family === 4 && !isGlobalV4(address.address),
        static: i.proto === 'static',
        gateway: route.gateway,
        metric: route.metric,
        dns: i['dns-server'] ?? [],
        inactiveDns: i.inactive?.['dns-server'] ?? [],
      } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.metric - b.metric || a.name.localeCompare(b.name));
  return candidates[0] ?? null;
}

// The global IPv6 prefixes delegated to the router (each once), with the parts assigned to its interfaces.
function prefixStatus(ifaces) {
  const prefixes = ifaces.flatMap(i =>
    (i['ipv6-prefix'] ?? [])
      .filter(p => isGlobalV6(p.address))
      .map(p => ({
        address: p.address,
        mask: p.mask,
        source: i.interface,
        preferred: p.preferred,
        valid: p.valid,
        assigned: Object.entries(p.assigned ?? {}).map(([name, a]) => ({
          name,
          address: a.address,
          mask: a.mask,
        })).sort((a, b) => a.name.localeCompare(b.name)),
      })));
  const unique = prefixes.filter((p, i) => prefixes.findIndex(x => x.address === p.address && x.mask === p.mask) === i);
  // Largest delegation first (the smallest mask), then by the interface that got it.
  return unique.sort((a, b) => a.mask - b.mask || a.source.localeCompare(b.source));
}

// Protocols whose address comes from the other end of the link (a provider or an upstream router).
export const UPSTREAM_PROTOS = ['pppoe', 'pptp', 'l2tp', 'ppp', 'dhcp', 'dhcpv6', 'qmi', 'mbim', 'ncm', '3g', 'modemmanager', 'wwan'];
const isLoopback = i => ['loopback', 'lo'].includes(i.interface);

// The links to the provider (or the upstream router): every interface that holds a default route or gets its address from the other end, those with a default route first.
// Tunnels are neither an uplink nor a local network.
function uplinksOf(ifaces, prefixes) {
  return ifaces
    .filter(i => i.up && !isLoopback(i) && !isTunnel(i) && (routeOf(i, 4) || routeOf(i, 6) || UPSTREAM_PROTOS.includes(i.proto)))
    .map(i => ({
      name: i.interface,
      proto: i.proto,
      uptime: i.uptime,
      route4: routeOf(i, 4),
      route6: routeOf(i, 6),
      ipv4: (i['ipv4-address'] ?? []).map(a => ({ address: a.address, mask: a.mask })),
      ipv6: (i['ipv6-address'] ?? []).filter(a => isGlobalV6(a.address)).map(a => ({ address: a.address, mask: a.mask })),
      prefixes: prefixes.filter(p => p.source === i.interface),
      dns: i['dns-server'] ?? [],
      inactiveDns: i.inactive?.['dns-server'] ?? [],
    }))
    .filter(u => u.route4 || u.route6 || u.ipv4.length || u.ipv6.length || u.prefixes.length)
    .sort((a, b) => Boolean(b.route4 || b.route6) - Boolean(a.route4 || a.route6) || a.name.localeCompare(b.name));
}

// The uplinks that carry the traffic to the Internet: those of the default routes; when a tunnel holds one, also those with a default route of their own (the
// provider's, under the tunnel); all of them when none is found.
export function internetUplinks({ uplinks, sources }) {
  const tunnelled = sources.some(n => !uplinks.some(u => u.name === n));
  const main = uplinks.filter(u => sources.includes(u.name) || (tunnelled && (u.route4 || u.route6)));
  return main.length ? main : uplinks;
}

// What the Overview shows about the Internet connection, from a network.interface dump (null when the call failed).
export function readOverviewNetwork(dump) {
  // No dump at all (call failed or not permitted) is not the same as "no WAN": say so instead of claiming Offline.
  const unavailable = !Array.isArray(dump?.interface);
  const ifaces = unavailable ? [] : dump.interface;
  const ipv4 = wanOf(ifaces, 4);
  const ipv6 = wanOf(ifaces, 6);
  const prefixes = prefixStatus(ifaces);
  const uplinks = uplinksOf(ifaces, prefixes);
  const sources = [...new Set([ipv4, ipv6].filter(Boolean).map(w => w.name))];
  const online = Boolean(ipv4?.address || ipv6?.address);

  return {
    unavailable,
    // A statically addressed private uplink (repeater, access point or router behind another one): there is no
    // provider here, only an upstream router that supplies the Internet.
    upstream: Boolean(ipv4?.static && ipv4.private),
    online,
    state: unavailable ? 'Unavailable' : online ? 'Online' : sources.length ? 'WAN up' : 'Offline',
    ipv4,
    ipv6,
    // Every prefix a provider delegated (one per DHCPv6-PD interface, often just one); `prefix` is the first.
    prefixes,
    prefix: prefixes[0] ?? null,
    uplinks,
    sources,
    dns4: ipv4?.dns ?? [],
    inactiveDns4: ipv4?.inactiveDns ?? [],
    dns6: ipv6?.dns ?? [],
    inactiveDns6: ipv6?.inactiveDns ?? [],
  };
}
