// The zone matrix as data: for every source (a zone or the router itself) and destination, whether traffic
// flows by default, and which rules or port forwards change that. Pure data in, plain objects out, so it is
// unit-tested without a browser.
//
// firewall4 semantics this follows:
//   zone -> router     the zone's `input` policy          (rule with a `src` and no `dest`)
//   router -> zone     the zone's `output` policy         (rule with a `dest` and no `src`)
//   zone -> same zone  the zone's `forward` policy
//   zone -> other zone allowed by a `forwarding` section (ACCEPT); otherwise falls through to the global `defaults.forward` verdict (REJECT, DROP or ACCEPT)
// A rule or port forward can open a blocked path ("partial") or close part of an open one.

import { t } from '../../core/i18n.js';

// Pseudo-zone name for the router itself in matrix rows and columns.
export const ROUTER = 'router';

// Whether a rule or port forward covers traffic from `src` to `dest`: "*" is every zone of `zones` (their names), a missing side is the router itself.
export function covers(r, src, dest, zones) {
  // Whether one side of the rule (`value`) covers the matrix end `end`.
  const side = (value, end) => (value === '*' ? zones.includes(end) : value ? value === end : end === ROUTER);
  return side(r.src, src) && side(r.dest, dest);
}

// Whether a path's base verdict comes from the global `defaults.*` rather than an explicit zone policy or forwarding. `zoneByName` maps zone
// names to the zones of the view (their form `values` and `forwards`).
export function isFromDefault(src, dest, zoneByName) {
  if (src === ROUTER) return !(zoneByName.get(dest)?.values?.output ?? '').trim();
  if (dest === ROUTER) return !(zoneByName.get(src)?.values?.input ?? '').trim();
  if (src === dest) return !(zoneByName.get(src)?.values?.forward ?? '').trim();
  return !(zoneByName.get(src)?.forwards ?? []).includes(dest);
}

// Builds { ends, rows }: `ends` lists the router and the enabled zones; `rows[n].cells[m]` is
// { src, dest, policy, state, accepts, blocks } for src -> dest, or null on the router/router diagonal.
// `policy` is the exact fw4 default verdict (ACCEPT, REJECT or DROP); `state` is open when
// the policy accepts, partial when it blocks but a rule or port forward accepts, otherwise closed. `accepts`
// and `blocks` are the labels of the rules that open or close that path.
export function buildMatrix(fw) {
  const zones = fw.zones.filter(z => z.enabled);
  const names = zones.map(z => z.name);
  const ends = [ROUTER, ...names];
  const byName = new Map(zones.map(z => [z.name, z]));

  // Expands "*" and a missing side into the matching ends of the matrix.
  const sources = r => r.src === '*' ? names : r.src ? [r.src] : [ROUTER];
  // Same expansion for the destination side.
  const dests = r => r.dest === '*' ? names : r.dest ? [r.dest] : [ROUTER];

  const accepts = new Map(), blocks = new Map();
  // Records `label` under the "src>dest" key of `map`.
  const note = (map, src, dest, label) => {
    const k = `${src}>${dest}`;
    map.set(k, [...(map.get(k) ?? []), label]);
  };
  // Registers a rule under every (source, destination) pair it covers: as an accept when `open`, else as a
  // block. Pairs naming unknown or disabled zones are skipped.
  const apply = (r, label, open) => {
    // A rule with neither side set is invalid and is ignored by the firewall.
    if (!r.src && !r.dest) return;
    for (const s of sources(r)) for (const d of dests(r)) {
      if (s === d && s === ROUTER) continue;
      if (s !== ROUTER && !byName.has(s)) continue;
      if (d !== ROUTER && !byName.has(d)) continue;
      note(open ? accepts : blocks, s, d, label);
    }
  };
  for (const r of fw.rules) if (r.enabled) apply(r, r.name ?? r.key, r.target === 'ACCEPT');
  // A port forward lets traffic from the zone reach the destination zone (or the router, with no dest).
  for (const r of fw.redirects) if (r.enabled && r.kind !== 'nat' && r.target === 'DNAT') apply({ src: r.src, dest: r.dest }, t('{name} (port forward)', { name: r.name ?? r.key }), true);

  // In fw4, forward_<src> only matches same-zone (oifname @<src>_devs) at its end; cross-zone packets with no
  // forwarding return to `chain forward` and hit the global `defaults.forward` verdict (REJECT, DROP or ACCEPT).
  const defaultForward = fw.defaults?.forward ?? 'REJECT';
  // Exact default verdict for src -> dest, following fw4 nftables evaluation.
  const policy = (src, dest) => {
    if (src === ROUTER) return byName.get(dest).output;
    if (dest === ROUTER) return byName.get(src).input;
    if (src === dest) return byName.get(src).forward;
    return byName.get(src).forwards.includes(dest) ? 'ACCEPT' : defaultForward;
  };

  const rows = ends.map(src => ({
    src,
    cells: ends.map(dest => {
      if (src === ROUTER && dest === ROUTER) return null;
      const pol = policy(src, dest);
      const a = accepts.get(`${src}>${dest}`) ?? [], b = blocks.get(`${src}>${dest}`) ?? [];
      const state = pol === 'ACCEPT' ? 'open' : a.length ? 'partial' : 'closed';
      return { src, dest, policy: pol, state, accepts: a, blocks: b };
    }),
  }));
  return { ends, rows };
}
