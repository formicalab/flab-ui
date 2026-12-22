// Pure client-side packet simulator for firewall4 (fw4).
// Evaluates a hypothetical packet { src, dest, proto, port } against the effective firewall view in exact fw4 order:
//   1. Enabled DNAT port forwards (redirects) matching src, dest, proto, and src_dport
//   2. Enabled traffic rules in configuration order matching src, dest, proto, and dest_port
//   3. Zone policy (input / output / intra-zone forward), inter-zone forwarding, or global defaults fallback.
import { covers, ROUTER } from './model.js';

// Canonical IP protocol name <-> IANA number map so rules using either form (e.g. "esp" or "50") match identically.
const PROTO_NUM = {
  icmp: '1', igmp: '2', ipip: '4', ipencap: '4', tcp: '6', udp: '17', ipv6: '41',
  gre: '47', esp: '50', ah: '51', icmpv6: '58', 'ipv6-icmp': '58', ospf: '89',
  vrrp: '112', sctp: '132', udplite: '136',
};
const PORT_PROTO_NUMS = new Set(['6', '17', '132', '136']);

// The IANA number of a protocol name, or the trimmed lower-case input when it is not in the table (it may already be a number).
export function normalizeProto(p) {
  const s = String(p ?? '').trim().toLowerCase();
  return PROTO_NUM[s] ?? s;
}

// Whether the protocol (name or number) has ports, so a port can be given for it.
export function protoHasPort(p) {
  return PORT_PROTO_NUMS.has(normalizeProto(p));
}

// Checks whether a port number matches a list of port specs (e.g. ["80", "443", "8000-8080"]). Empty list matches any port.
function portMatches(specs, port) {
  if (!specs?.length) return true;
  if (port == null || port === '') return false;
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return false;
  return specs.some(s => {
    const str = String(s).trim();
    const range = str.match(/^(\d+)\s*[-:]\s*(\d+)$/);
    if (range) return p >= Number(range[1]) && p <= Number(range[2]);
    return Number(str) === p;
  });
}

// Checks whether a protocol matches a rule's proto list and IP family.
// In OpenWrt fw4, UCI `proto 'icmp'` with `family 'ipv6'` compiles to ICMPv6, and with `family 'ipv4'` to ICMPv4.
function protoMatches(protos, proto, ruleFamily = '') {
  const fam = String(ruleFamily || '').toLowerCase();
  const want = normalizeProto(proto || 'tcp');
  if (want === '58' && fam === 'ipv4') return false;
  if (want === '1' && fam === 'ipv6') return false;
  if (!protos?.length) return true;
  const raw = protos.map(p => String(p).trim().toLowerCase());
  if (raw.includes('all') || raw.includes('any')) return true;
  if (!want) return true;
  return raw.some(r => {
    if (r === 'tcpudp') return want === '6' || want === '17';
    const rn = normalizeProto(r);
    if (rn === want) return true;
    // OpenWrt UCI uses proto='icmp' + family='ipv6' (or 'any'/unset) for ICMPv6 rules.
    if (want === '58' && rn === '1' && fam !== 'ipv4') return true;
    return false;
  });
}

// Evaluates { src, dest, proto, port } against `fw` (an effectiveView or plugin status object).
// Returns { verdict, source, name, field, fromDefault } where:
//   verdict: 'ACCEPT' | 'REJECT' | 'DROP' | 'DNAT' | 'MARK' | 'NOTRACK'
//   source:  'redirect' | 'rule' | 'forwarding' | 'zone' | 'default'
export function simulatePacket(fw, { src, dest, proto = 'tcp', port = null }) {
  const zones = (fw.zones ?? []).filter(z => z.enabled);
  const byName = new Map(zones.map(z => [z.name, z]));
  const names = zones.map(z => z.name);

  // 1. Enabled DNAT port forwards (evaluated in prerouting before forward/input).
  let redirNum = 0;
  for (const r of fw.redirects ?? []) {
    if (!r.removed) redirNum++;
    if (!r.enabled || r.kind === 'nat' || r.target !== 'DNAT') continue;
    if (!covers(r, src, dest, names)) continue;
    if (!protoMatches(r.proto, proto, r.family)) continue;
    if (!portMatches(r.src_dport, port)) continue;
    return { verdict: 'DNAT', source: 'redirect', id: r.id, num: redirNum, name: r.name || r.key || r.id || 'redirect', destIp: [].concat(r.dest_ip ?? []).join(', '), destPort: [].concat(r.dest_port ?? []).join(', ') };
  }

  // 2. Enabled traffic rules in configuration order.
  let ruleNum = 0;
  for (const r of fw.rules ?? []) {
    if (!r.removed) ruleNum++;
    if (!r.enabled) continue;
    if (!covers(r, src, dest, names)) continue;
    if (!protoMatches(r.proto, proto, r.family)) continue;
    if (!portMatches(r.dest_port, port)) continue;
    return { verdict: String(r.target || 'ACCEPT').toUpperCase(), source: 'rule', id: r.id, num: ruleNum, name: r.name || r.key || r.id || 'rule' };
  }

  // 3. Zone policy, inter-zone forwarding, or global defaults fallback.
  if (src === ROUTER && dest === ROUTER) return { verdict: 'ACCEPT', source: 'default', name: 'loopback', fromDefault: true };
  if (src === ROUTER) {
    const z = byName.get(dest);
    const fromDefault = z?.values ? !(z.values.output ?? '').trim() : false;
    return { verdict: (z?.output ?? fw.defaults?.output ?? 'DROP').toUpperCase(), source: fromDefault ? 'default' : 'zone', name: dest, field: 'output', fromDefault };
  }
  if (dest === ROUTER) {
    const z = byName.get(src);
    const fromDefault = z?.values ? !(z.values.input ?? '').trim() : false;
    return { verdict: (z?.input ?? fw.defaults?.input ?? 'DROP').toUpperCase(), source: fromDefault ? 'default' : 'zone', name: src, field: 'input', fromDefault };
  }
  if (src === dest) {
    const z = byName.get(src);
    const fromDefault = z?.values ? !(z.values.forward ?? '').trim() : false;
    return { verdict: (z?.forward ?? fw.defaults?.forward ?? 'DROP').toUpperCase(), source: fromDefault ? 'default' : 'zone', name: src, field: 'forward', fromDefault };
  }
  const srcZone = byName.get(src);
  if (srcZone?.forwards?.includes(dest)) return { verdict: 'ACCEPT', source: 'forwarding', name: `${src} → ${dest}`, fromDefault: false };
  return { verdict: (fw.defaults?.forward ?? 'REJECT').toUpperCase(), source: 'default', name: 'defaults.forward', field: 'forward', fromDefault: true };
}
