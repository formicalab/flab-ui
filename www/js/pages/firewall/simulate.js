// Pure client-side packet simulator for firewall4 (fw4).
// Evaluates a hypothetical packet { src, dest, proto, port } against the effective firewall view in exact fw4 order:
//   1. Enabled DNAT port forwards (redirects) matching src, dest, proto, and src_dport
//   2. Enabled traffic rules in configuration order matching src, dest, proto, and dest_port
//   3. Zone policy (input / output / intra-zone forward), inter-zone forwarding, or global defaults fallback.
import { ROUTER } from './model.js';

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

// Checks whether a protocol matches a rule's proto list (empty or containing 'all'/'any' matches everything).
function protoMatches(protos, proto) {
  if (!protos?.length) return true;
  const list = protos.map(p => String(p).toLowerCase());
  if (list.includes('all') || list.includes('any')) return true;
  return list.includes(String(proto || 'tcp').toLowerCase());
}

// Evaluates { src, dest, proto, port } against `fw` (an effectiveView or plugin status object).
// Returns { verdict, source, name, field, fromDefault } where:
//   verdict: 'ACCEPT' | 'REJECT' | 'DROP' | 'DNAT' | 'MARK' | 'NOTRACK'
//   source:  'redirect' | 'rule' | 'forwarding' | 'zone' | 'default'
export function simulatePacket(fw, { src, dest, proto = 'tcp', port = null }) {
  const zones = (fw.zones ?? []).filter(z => z.enabled);
  const byName = new Map(zones.map(z => [z.name, z]));
  const names = zones.map(z => z.name);
  const hasSrc = r => (r.src === '*' ? names.includes(src) : r.src ? r.src === src : src === ROUTER);
  const hasDest = r => (r.dest === '*' ? names.includes(dest) : r.dest ? r.dest === dest : dest === ROUTER);

  // 1. Enabled DNAT port forwards (evaluated in prerouting before forward/input).
  for (const r of fw.redirects ?? []) {
    if (!r.enabled || r.kind === 'nat' || r.target !== 'DNAT') continue;
    if (!hasSrc(r) || !hasDest(r)) continue;
    if (!protoMatches(r.proto, proto)) continue;
    if (!portMatches(r.src_dport, port)) continue;
    return { verdict: 'DNAT', source: 'redirect', name: r.name || r.key || r.id || 'redirect', destIp: [].concat(r.dest_ip ?? []).join(', '), destPort: [].concat(r.dest_port ?? []).join(', ') };
  }

  // 2. Enabled traffic rules in configuration order.
  for (const r of fw.rules ?? []) {
    if (!r.enabled) continue;
    if (!hasSrc(r) || !hasDest(r)) continue;
    if (!protoMatches(r.proto, proto)) continue;
    if (!portMatches(r.dest_port, port)) continue;
    return { verdict: String(r.target || 'ACCEPT').toUpperCase(), source: 'rule', name: r.name || r.key || r.id || 'rule' };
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
