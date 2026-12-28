// What each tunnel carries, worked out from the router's routing table, and what follows from it: the destinations behind
// the tunnels, which networks have a second path, what a failed tunnel would take away, and the way one looked-up
// address goes. DOM-free.
import { formatAddress, parseCidr } from '../../core/ip.js';

// Traffic selectors that match everything: with them the routing table, not IPsec, decides what goes into a tunnel.
export const isAnyTs = ts => ts === '0.0.0.0/0' || ts === '::/0';

// The tunnel interfaces (xfrmN) a connection's child SAs are bound to.
const tunnelDevs = conn => [...new Set(conn.children.flatMap(c => c.sas.map(sa => sa.iface?.name)).filter(Boolean))];

// Every child SA of the connections, flattened to [{ conn, child, sa }].
const sas = conns => conns.flatMap(c => c.children.flatMap(ch => ch.sas.map(sa => ({ conn: c, child: ch, sa }))));

// IPv4 before IPv6, then by network address, the shorter prefix first; text that does not parse is compared as text.
const byAddress = (a, b) => {
  const x = parseCidr(a.prefix), y = parseCidr(b.prefix);
  if (!x || !y) return a.prefix.localeCompare(b.prefix);
  if (x.family !== y.family) return x.family - y.family;
  return x.network < y.network ? -1 : x.network > y.network ? 1 : x.prefix - y.prefix;
};

// The networks reached through the tunnels: [{ prefix, carriers: [connection keys], standby: [connection keys] }],
// sorted by address. A route counts when one of its next hops leaves through a tunnel interface; a tunnel without one
// (policy based) counts its remote traffic selectors. The far end of a tunnel itself and link-local or multicast routes
// are not destinations. `paths` are the BGP paths (flab.bgp status): a tunnel with a path for a network it does not
// carry now is on standby for it.
export function carried(conns, routes = [], paths = []) {
  const owners = new Map();
  const farEnds = new Set();
  for (const { conn, sa } of sas(conns)) {
    if (!sa.iface) continue;
    if (!owners.has(sa.iface.name)) owners.set(sa.iface.name, new Set());
    owners.get(sa.iface.name).add(conn.key);
    if (sa.iface.peer) farEnds.add(sa.iface.peer);
  }
  const out = new Map();
  const add = (prefix, key) => {
    if (!out.has(prefix)) out.set(prefix, new Set());
    out.get(prefix).add(key);
  };
  for (const r of routes) {
    if (r.type !== 'unicast' || r.table === 'local') continue;
    const [addr, len] = r.prefix.split('/');
    if (Number(len) === (r.family === 6 ? 128 : 32) && farEnds.has(addr)) continue;
    if (r.family === 6 && /^(fe80:|ff)/i.test(addr)) continue;
    for (const hop of r.nexthops ?? []) for (const key of owners.get(hop.dev) ?? []) add(r.prefix, key);
  }
  for (const { conn, child, sa } of sas(conns)) {
    if (!sa.iface) for (const ts of child.remote_ts) if (!isAnyTs(ts)) add(ts, conn.key);
  }
  const standby = prefix => [...new Set(paths.filter(p => p.prefix === prefix).flatMap(p => [...(owners.get(p.dev) ?? [])]))]
    .filter(key => !out.get(prefix).has(key));
  return [...out].map(([prefix, keys]) => ({ prefix, carriers: [...keys], standby: standby(prefix) })).sort(byAddress);
}

// The smallest network holding every prefix (one address family, default routes aside), or null when it would be so wide
// that it says nothing (shorter than /8, /16 for IPv6).
export function supernet(prefixes) {
  let list = prefixes.filter(p => !isAnyTs(p)).map(p => parseCidr(p)).filter(Boolean);
  if (list.some(c => c.family === 4)) list = list.filter(c => c.family === 4);
  if (!list.length) return null;
  const { size, family } = list[0];
  let lo = list[0].network, hi = list[0].last;
  for (const c of list) {
    if (c.network < lo) lo = c.network;
    if (c.last > hi) hi = c.last;
  }
  let len = size;
  while (len > 0 && (lo >> BigInt(size - len)) !== (hi >> BigInt(size - len))) len--;
  if (len < (family === 4 ? 8 : 16)) return null;
  const host = BigInt(size - len);
  return `${formatAddress(family, (lo >> host) << host)}/${len}`;
}

// Jaccard similarity of two sets of prefixes.
const similarity = (a, b) => {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
};

// Everything a secret may name the far end by: the configured addresses and the live peer's address and identity.
const remoteNames = c => [...c.config.remote_addrs, c.ike?.remote_host, c.ike?.remote_id].filter(Boolean);

// The destinations behind the tunnels: connections that carry (mostly) the same networks form one. A connection that
// carries nothing now (down) joins the one whose members share its pre-shared key, when there is exactly one such.
// `secrets` are the configured ones ([{ id: [...] }]). Returns [{ conns, prefixes, label }], label being a network that
// holds them all, 'default' when everything goes there, or null.
export function sites(conns, prefixes, secrets = []) {
  const own = new Map(conns.map(c => [c.key, new Set(prefixes.filter(p => p.carriers.includes(c.key)).map(p => p.prefix))]));
  const groups = [];
  for (const c of conns) {
    const set = own.get(c.key);
    if (!set.size) continue;
    const group = groups.find(g => similarity(set, g.seed) >= 0.5);
    if (group) group.conns.push(c);
    else groups.push({ seed: set, conns: [c] });
  }
  const sharesKey = (a, b) => secrets.some(s => remoteNames(a).some(x => s.id?.includes(x)) && remoteNames(b).some(x => s.id?.includes(x)));
  for (const c of conns.filter(c => !own.get(c.key).size)) {
    const matching = groups.filter(g => g.conns.some(o => sharesKey(c, o)));
    if (matching.length === 1) matching[0].conns.push(c);
    else groups.push({ seed: new Set(), conns: [c] });
  }
  const order = new Map(conns.map((c, i) => [c.key, i]));
  return groups.map(g => {
    const list = g.conns.sort((a, b) => order.get(a.key) - order.get(b.key));
    const keys = new Set(list.map(c => c.key));
    const mine = prefixes.filter(p => p.carriers.some(k => keys.has(k)));
    const names = mine.map(p => p.prefix);
    return { conns: list, prefixes: mine, label: names.some(isAnyTs) ? 'default' : supernet(names) };
  }).sort((a, b) => order.get(a.conns[0].key) - order.get(b.conns[0].key));
}

// What happens to the networks when the connections in `failed` (keys) are gone: `lost` have no tunnel left, `moved`
// go over to a standby one, `reduced` lose one of several.
export function outcome(prefixes, failed) {
  const lost = [], moved = [], reduced = [];
  for (const p of prefixes) {
    const left = p.carriers.filter(k => !failed.has(k)).length;
    if (!left) (p.standby.some(k => !failed.has(k)) ? moved : lost).push(p.prefix);
    else if (left < p.carriers.length) reduced.push(p.prefix);
  }
  return { lost, moved, reduced };
}

// Whether `address` is inside the CIDR `prefix`.
const covers = (prefix, address) => {
  const net = parseCidr(prefix), a = parseCidr(address);
  return Boolean(net && a && net.family === a.family && a.value >= net.network && a.value <= net.last);
};

// Where a looked-up address goes (`res` is the flab.routing lookup reply), seen from the tunnels:
//   tunnel  through a child SA ({ conn, child, sa, others: connections that may take it as well, network })
//   broken  into a tunnel interface that has no SA
//   outside not through IPsec
//   local, none or error
export function pathTo(res, conns) {
  if (!res) return null;
  if (!res.ok) return { kind: 'error', error: res.error };
  const get = res.get ?? {};
  if (['local', 'broadcast', 'multicast', 'anycast'].includes(get.type)) return { kind: 'local', dst: res.dst };
  if (!get.ok || ['blackhole', 'unreachable', 'prohibit'].includes(res.match?.type)) return { kind: 'none', dst: res.dst, error: get.error };
  const devs = res.match?.nexthops?.map(n => n.dev) ?? [get.dev];
  const network = res.match?.prefix ?? null;
  const bound = sas(conns).find(x => x.sa.iface?.name === get.dev);
  // A policy-based tunnel has no interface: its selectors take the packet whatever route it has.
  const policy = bound ? null : sas(conns).find(x => !x.sa.iface && x.child.remote_ts.some(ts => !isAnyTs(ts) && covers(ts, res.dst)));
  const hit = bound ?? policy;
  if (hit) {
    const others = bound ? conns.filter(c => c !== hit.conn && tunnelDevs(c).some(d => devs.includes(d))) : [];
    return { kind: 'tunnel', dst: res.dst, dev: get.dev, src: get.src, network, ...hit, others };
  }
  if (/^(xfrm|ipsec)/.test(get.dev ?? '')) return { kind: 'broken', dst: res.dst, dev: get.dev, network };
  return { kind: 'outside', dst: res.dst, dev: get.dev, via: get.via, network };
}
