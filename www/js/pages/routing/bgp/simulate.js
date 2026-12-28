// What BIRD would do if some BGP sessions were gone: its selection rules (routemodel.js) applied again to the routes it
// has now, without those peers. Nothing is sent to the router, and what the neighbors would advertise after a real failure
// cannot be known. Pure functions.
import { candidates, decidedBy } from './routemodel.js';
import { cmpPrefix } from './util.js';

// The peers whose path for `prefix` the kernel forwards over now.
const installed = (data, prefix) => new Set(data.paths.filter(p => p.prefix === prefix && p.in_kernel).map(p => p.peer));

// The routes BIRD would pick for `prefix` without the peers in `down`: { peers (the next hops it would install), local
// (a route of another protocol won), lost }. With `merge` (merge paths), paths that tie up to the router ID share.
function choose(data, prefix, down, merge) {
  const all = candidates(data, prefix).filter(c => c.kind === 'local' || !down.has(c.peer));
  if (!all.length) return { peers: new Set(), local: false, lost: true };
  let best = all[0];
  for (const c of all.slice(1)) if (decidedBy(c, best)?.rule) best = c;
  if (best.kind === 'local') return { peers: new Set(), local: true, lost: false };
  const tied = merge ? all.filter(c => {
    if (c === best || c.kind !== 'bgp') return c === best;
    const verdict = decidedBy(best, c);
    return !verdict || verdict.rule?.id === 'router_id';
  }) : [best];
  return { peers: new Set(tied.map(c => c.peer)), local: false, lost: false };
}

// Set equality.
const same = (a, b) => a.size === b.size && [...a].every(x => b.has(x));

// One row per learned prefix: { prefix, offers: Map peer -> path, now: Set, after: Set, status } with status 'same',
// 'reduced' (fewer of the same next hops), 'moved' (another next hop takes over) or 'lost'.
export function simulate(data, down = new Set()) {
  const merge = data.paths.some(p => p.kernel_paths > 1);
  return [...new Set(data.paths.map(p => p.prefix))].sort(cmpPrefix).map(prefix => {
    const offers = new Map(data.paths.filter(p => p.prefix === prefix).map(p => [p.peer, p]));
    const now = installed(data, prefix);
    if (!down.size) return { prefix, offers, now, after: now, status: 'same' };
    const pick = choose(data, prefix, down, merge);
    const status = pick.lost ? 'lost' : same(pick.peers, now) ? 'same' : [...pick.peers].every(p => now.has(p)) && pick.peers.size ? 'reduced' : 'moved';
    return { prefix, offers, now, after: pick.peers, status };
  });
}

// How many prefixes each status of a simulation has: { same, reduced, moved, lost }.
export const outcome = rows => rows.reduce((n, r) => { n[r.status]++; return n; }, { same: 0, reduced: 0, moved: 0, lost: 0 });

// The prefixes that only some of the peers offer, grouped by that set of peers: [{ peers, prefixes }]. Losing all the peers of a
// group leaves no BGP path for its prefixes, although each of them has more than one.
export function coverage(data) {
  const total = new Set(data.paths.map(p => p.peer)).size;
  const groups = new Map();
  for (const { prefix, offers } of simulate(data)) {
    if (offers.size < 2 || offers.size >= total) continue;
    const peers = [...offers.keys()].sort();
    const key = peers.join();
    if (!groups.has(key)) groups.set(key, { peers, prefixes: [] });
    groups.get(key).prefixes.push(prefix);
  }
  return [...groups.values()];
}
