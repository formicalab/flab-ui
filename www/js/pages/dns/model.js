// Pure model of the DNS page: what the reply of flab.dns status means. No DOM access, unit-tested in
// tests/dns/model.test.mjs. The summary cards, the findings, the forwarders (grouped and filtered), the activity rows and the
// configuration fields are all worked out here; the view only draws them.
import { fmtNum, fmtSpan } from '../../core/format.js';
import { valueOf } from '../../core/fields.js';
import { t, tn } from '../../core/i18n.js';
import { DNSMASQ_AREAS, DNSMASQ_FIELDS, UNBOUND_AREAS, UNBOUND_FIELDS, ZONE_FIELDS } from './schema.js';

// Display name of each engine.
const NAMES = { unbound: 'Unbound', dnsmasq: 'dnsmasq' };
// The minimum number of answers (or forwarded queries) before a percentage is called a problem.
const MIN_SAMPLE = 20;

//#region Addresses and percentages

// The engine's name for display ("Unbound"), or "None".
export const engineName = engine => NAMES[engine] ?? 'None';

// The address of a forwarder entry without its port or TLS name: "1.1.1.1@853#cloudflare-dns.com" and
// "127.0.0.1#5053" give the bare address.
export function serverAddress(s) {
  return String(s ?? '').replace(/[@#].*$/, '');
}

// Whether an address is a public one: not private, loopback, link-local, shared (CGNAT), multicast or unique-local.
// A host name (it is not an address) is not called public, since nothing is known about where it leads.
export function isPublicIp(addr) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (!addr.includes(':')) return false;
  const v6 = addr.toLowerCase();
  if (v6 === '::' || v6 === '::1') return false;
  return !/^(fe[89ab]|f[cd]|ff)/.test(v6);
}

// Percentage (0 to 100) of n in d, or null when either is unknown or d is zero.
export function pct(n, d) {
  return n == null || !d ? null : n / d * 100;
}

// A percentage as text: one decimal below 10, whole numbers above ("4.2%", "59%"), "<0.1%" for a trace.
export function fmtPct(p) {
  if (p == null) return '–';
  if (p > 0 && p < 0.1) return '<0.1%';
  return `${p >= 10 || p === 0 ? Math.round(p) : p.toFixed(1)}%`;
}

// Milliseconds as text: whole above 100, one decimal below.
export function fmtMs(ms) {
  return ms >= 100 ? String(Math.round(ms)) : ms.toFixed(1);
}

// The effective value of a configuration option: the one that is set, else the known default.
export function effective(data, key) {
  return data.config?.[key] ?? data.defaults?.[key];
}

// What Unbound's `ip-ratelimit` (queries per second from one client) is for the `rate_limit` option. OpenWrt writes
// `ratelimit: N` (a limit on queries to one zone) and `ip-ratelimit: N/2` (half of it, to leave head room), and only
// when N is above 10 and below 100000; otherwise Unbound has no limit. Returns null when there is none.
export function clientRateLimit(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 10 && n < 100000 ? Math.floor(n / 2) : null;
}

// The engine the page describes: the running one, else the installed engine that is configured.
export const subject = data => data.engine ?? data.configured ?? null;

//#endregion

//#region Summary cards

// Queries answered in total: Unbound counts them; dnsmasq's total is what it forwarded plus what it answered itself.
function totalQueries(data) {
  const s = data.stats;
  if (!s) return null;
  if (data.engine === 'unbound') return s.queries;
  if (s.forwarded == null || s.local_answered == null) return null;
  return s.forwarded + s.local_answered + (s.auth_answered ?? 0);
}

// Queries per minute since the counters started, or null when the age is not known.
export function perMinute(total, since) {
  return total == null || !(since > 0) ? null : total / (since / 60);
}

// The share of answers that needed no upstream query: { label, pct, sub }. Unbound: cache hits against hits and misses;
// dnsmasq: its own answers (cache and local names) against those and the forwarded queries.
function cacheShare(data) {
  const s = data.stats;
  if (data.engine === 'dnsmasq') {
    const p = s ? pct(s.local_answered, s.forwarded + s.local_answered) : null;
    return { label: t('Answered locally'), pct: p, sub: s ? t('from the cache and local names · {n} forwarded', { n: fmtNum(s.forwarded) }) : t('counters not available') };
  }
  const p = s ? pct(s.cache_hits, s.cache_hits + s.cache_misses) : null;
  return { label: t('Answered from cache'), pct: p, sub: s && s.cache_hits != null ? t('{hits} hits · {misses} misses', { hits: fmtNum(s.cache_hits), misses: fmtNum(s.cache_misses) }) : (data.engine ? t('statistics not available') : t('no resolver is running')) };
}

// The default forwarders (the servers of the "." zone), without a "local only" marker.
export function defaultForwarders(data) {
  const row = (data.forwards ?? []).find(f => f.zone === '.');
  return row && !row.flags.includes('local-only') ? row.servers : [];
}

// Whether the resolver really asks the resolvers the WAN handed to the router (resolv.conf.auto): { servers: [{ addr, used }],
// verdict, zones }. The verdict is 'none' (the WAN gave none), 'used' (all of them), 'partly' or 'unused'; `zones` are the
// forwarder zones that include one of them (Unbound). dnsmasq asks them unless its option noresolv is set. Unbound asks them
// only through a forward zone that has `resolv_conf '1'`, so the test is whether they are among the servers in force.
export function wanResolvers(data) {
  const wan = data.upstream ?? [];
  const rows = data.forwards ?? [];
  const zones = new Set();
  let servers;
  if (subject(data) === 'dnsmasq') {
    const used = data.upstream_used !== false;
    servers = wan.map(addr => ({ addr, used }));
  } else {
    const inForce = new Set();
    for (const r of rows) for (const s of r.servers) if (wan.includes(serverAddress(s))) { inForce.add(serverAddress(s)); zones.add(r.zone); }
    servers = wan.map(addr => ({ addr, used: inForce.has(addr) }));
  }
  const n = servers.filter(s => s.used).length;
  return { servers, verdict: !wan.length ? 'none' : n === wan.length ? 'used' : n ? 'partly' : 'unused', zones: [...zones] };
}

// A sentence that says whether the resolver really asks the resolvers from the WAN, and why (see wanResolvers).
export function wanNote(data) {
  const w = wanResolvers(data);
  if (w.verdict === 'none') return t('The WAN connection (DHCP, PPP or router advertisements) gave no resolver, or the router has no WAN lease, so there is nothing to ask.');
  if (subject(data) === 'dnsmasq') {
    return w.verdict === 'used'
      ? t('dnsmasq asks them in addition to its own servers (option noresolv is not set).')
      : t('dnsmasq ignores them: option noresolv is set, so it asks only its own servers.');
  }
  if (w.verdict === 'unused') {
    return defaultForwarders(data).length
      ? t('Unbound does not ask them: it sends queries to its own forwarders. To use them, set option resolv_conf \'1\' on a forward zone.')
      : t('Unbound does not ask them: it resolves names itself, from the root servers. To use them, set option resolv_conf \'1\' on a forward zone.');
  }
  const names = w.zones.map(z => (z === '.' ? t('every name without a zone of its own') : z));
  const shown = names.length > 3 ? t('{list} and {n} more', { list: names.slice(0, 3).join(', '), n: names.length - 3 }) : names.join(', ');
  return w.verdict === 'used'
    ? t('Unbound asks them through a forward zone with option resolv_conf \'1\', for {zones}.', { zones: shown })
    : t('Unbound asks some of them through a forward zone with option resolv_conf \'1\', for {zones}.', { zones: shown });
}

// How many upstream servers the resolver can use: the default forwarders and the ones learned from the WAN that it really
// asks (counted once each; see wanResolvers).
function upstreamCounts(data) {
  const defaults = defaultForwarders(data);
  const wan = wanResolvers(data).servers.filter(s => s.used).map(s => s.addr);
  const all = new Set([...defaults.map(serverAddress), ...wan]);
  return { defaults: defaults.length, wan: wan.length, total: all.size };
}

// DNSSEC as { text, sub, kind } for its summary card: Validating, Off, Not supported, or unknown.
function dnssecInfo(data) {
  const d = data.dnssec ?? {};
  if (!subject(data) || d.supported == null) return { text: '–', sub: t('no resolver'), kind: '' };
  if (d.supported === false) return { text: t('Not supported'), sub: t('this build of dnsmasq has no DNSSEC'), kind: 'none' };
  if (d.enabled) return { text: t('Validating'), sub: t('answers are checked against their signatures'), kind: 'on' };
  return { text: t('Off'), sub: t('answers are not checked'), kind: 'off' };
}

// The six summary cards as [{ label, value, sub, cls }], from the reply (any engine, or none).
export function summary(data) {
  const e = data.engine;
  const name = engineName(e ?? data.configured);
  const s = data.stats;

  let resolver;
  if (e) {
    const other = e === 'unbound' ? 'dnsmasq' : 'unbound';
    const also = data.engines?.[other]?.running ? ` · ${t('{name} also runs (port {port})', { name: engineName(other), port: data.engines[other].port })}` : '';
    resolver = { label: t('Resolver'), value: name, sub: [data.version, data.uptime != null ? t('up {dur}', { dur: fmtSpan(data.uptime) }) : null].filter(Boolean).join(' · ') + also, cls: '' };
  } else if (data.configured) {
    resolver = { label: t('Resolver'), value: t('Stopped'), sub: t('{name} is installed but not running', { name }), cls: 'text-danger' };
  } else {
    resolver = { label: t('Resolver'), value: t('None'), sub: t('no DNS resolver is installed'), cls: 'text-danger' };
  }

  const total = totalQueries(data);
  const rate = perMinute(total, s?.since);
  const queries = {
    label: t('Queries'), value: total == null ? '–' : fmtNum(total),
    sub: total == null ? (e ? t('counters not available') : t('nothing is counting')) : `${t('since start')}${rate != null ? ` · ${t('{rate} per minute', { rate: rate < 10 ? rate.toFixed(1) : fmtNum(Math.round(rate)) })}` : ''}`, cls: '',
  };

  const cache = cacheShare(data);
  const answered = { label: cache.label, value: fmtPct(cache.pct), sub: cache.sub, cls: '' };

  let timing;
  if (e === 'dnsmasq') {
    timing = { label: t('Forwarded upstream'), value: s?.forwarded != null ? fmtNum(s.forwarded) : '–', sub: t('dnsmasq does not report resolution times'), cls: '' };
  } else {
    const avg = s?.recursion_avg_ms;
    timing = {
      label: t('Resolution time'), value: avg != null ? `${fmtMs(avg)} ms` : '–',
      sub: avg != null ? t('median {ms} ms · for answers that were not cached', { ms: fmtMs(s.recursion_median_ms) }) : (e ? (s ? t('no upstream answer yet') : t('statistics not available')) : t('no resolver is running')), cls: '',
    };
  }

  const up = upstreamCounts(data);
  const fromWan = () => t('{n} from the WAN', { n: up.wan });
  let upstream;
  if (!subject(data)) upstream = { label: t('Upstream servers'), value: '–', sub: t('no resolver'), cls: '' };
  else if (subject(data) === 'unbound' && !up.defaults) upstream = { label: t('Upstream servers'), value: t('Recursive'), sub: `${t('asks the root servers itself')}${up.wan ? ` · ${fromWan()}` : ''}`, cls: '' };
  else upstream = { label: t('Upstream servers'), value: fmtNum(up.total), sub: `${tn('{n} default forwarder', '{n} default forwarders', up.defaults)} · ${fromWan()}`, cls: up.total ? '' : 'text-danger' };

  const d = dnssecInfo(data);
  const dnssec = { label: 'DNSSEC', value: d.text, sub: d.sub, cls: d.kind === 'off' ? 'text-warning' : '' };
  return [resolver, queries, answered, timing, upstream, dnssec];
}

//#endregion

//#region Findings

// Whether a forwarder row sends queries in clear text to a public address. dnsmasq cannot encrypt, so every public
// server is clear text; for Unbound only a clause known not to use TLS counts (an unknown one is not accused).
function clearText(f, engine) {
  const isPublic = f.servers.some(s => isPublicIp(serverAddress(s)));
  return isPublic && (engine === 'dnsmasq' ? true : f.tls === false);
}

// What needs attention, worst first: [{ level: 'bad' | 'warn' | 'info', key, text }].
export function findings(data) {
  const list = [];
  // Appends one finding to the list.
  const add = (level, key, text) => list.push({ level, key, text });
  const engines = data.engines ?? {};
  const e = data.engine;
  const installed = ['unbound', 'dnsmasq'].filter(n => engines[n]?.installed);

  if (!e) {
    const stopped = installed.map(engineName);
    if (stopped.length > 1) add('bad', 'stopped', t('{first} and {second} are installed but not running, so this router answers no DNS queries. Start the service from the Services page.', { first: stopped[0], second: stopped[1] }));
    else if (stopped.length) add('bad', 'stopped', t('{name} is installed but not running, so this router answers no DNS queries. Start the service from the Services page.', { name: stopped[0] }));
    else add('bad', 'none', t('No DNS resolver is running or installed (neither Unbound nor dnsmasq), so clients cannot resolve names through this router.'));
    return finish(list, data);
  }

  const other = e === 'unbound' ? 'dnsmasq' : 'unbound';
  if (!data.listeners?.some(l => l.port === 53)) add('warn', 'no-port-53', t('{name} is running, but nothing listens on port 53, so clients cannot use it unless another rule redirects their queries.', { name: engineName(e) }));
  if (engines[other]?.running) {
    const o = engines[other];
    const vars = { other: engineName(other), port: o.port, name: engineName(e) };
    add('info', 'both', e === 'unbound' && o.port !== 53
      ? t('{other} also runs (port {port}) next to {name}, which answers on port 53; it only sees queries that are forwarded to it.', vars)
      : t('{other} also runs (port {port}) next to {name}.', vars));
  }

  const dn = data.dnssec ?? {};
  if (dn.supported === false) add('info', 'dnssec-unsupported', t('This build of {name} has no DNSSEC support, so answers are not validated.', { name: engineName(e) }));
  else if (dn.supported && !dn.enabled) add('warn', 'dnssec-off', e === 'unbound'
    ? t('DNSSEC validation is off: {name} cannot tell a forged answer from a real one (option validator \'1\' in /etc/config/unbound turns it on).', { name: engineName(e) })
    : t('DNSSEC validation is off: {name} cannot tell a forged answer from a real one (option dnssec \'1\' in /etc/config/dhcp turns it on).', { name: engineName(e) }));

  if (String(effective(data, 'rebind_protection')) === '0') add('warn', 'rebind-off', t('Rebind protection is off: a public name can be made to resolve to a private address, which lets a web page reach devices on the LAN.'));

  const up = upstreamCounts(data);
  if (e === 'dnsmasq' && !up.total) add('bad', 'no-upstream', t('dnsmasq has no upstream servers (no server option, and the WAN resolvers are ignored or missing), so it can only answer local names.'));

  const forwards = data.forwards ?? [];
  const clearDefault = forwards.find(f => f.zone === '.' && clearText(f, e));
  if (clearDefault) {
    const servers = `${clearDefault.servers.slice(0, 3).join(', ')}${clearDefault.servers.length > 3 ? ', …' : ''}`;
    add('info', 'clear-text', e === 'unbound'
      ? t('Queries are forwarded in clear text to a public resolver ({servers}): everyone on the path can read every name looked up (option tls_upstream \'1\' on the forward zone turns on DNS over TLS).', { servers })
      : t('Queries are forwarded in clear text to a public resolver ({servers}): everyone on the path can read every name looked up.', { servers }));
  }
  const clearZones = forwards.filter(f => f.zone !== '.' && clearText(f, e));
  if (clearZones.length) add('info', 'clear-text-zones', tn('{n} conditional zone ({zones}) is forwarded in clear text to public addresses.', '{n} conditional zones ({zones}) are forwarded in clear text to public addresses.', clearZones.length, { zones: `${clearZones.slice(0, 3).map(z => z.zone).join(', ')}${clearZones.length > 3 ? ', …' : ''}` }));

  const s = data.stats;
  if (e === 'unbound' && engines.unbound?.control === false) add('warn', 'no-stats', t('unbound-control is not enabled, so the counters, the forwarders and the local names cannot be read. Set option unbound_control \'1\' in /etc/config/unbound and restart unbound.'));
  if (e === 'dnsmasq' && !s) add('info', 'no-stats', t('dnsmasq reports no counters: its ubus object dnsmasq.metrics did not answer (dnsmasq must be built with UBus).'));

  if (s && e === 'unbound') {
    const answers = Object.values(s.rcodes ?? {}).reduce((a, b) => a + b, 0);
    if (s.rcodes?.SERVFAIL && answers >= MIN_SAMPLE && s.rcodes.SERVFAIL / answers > 0.05) add('warn', 'servfail', t('{pct} of the answers are SERVFAIL ({count} of {total}): an upstream server fails or does not answer, or DNSSEC validation fails.', { pct: fmtPct(pct(s.rcodes.SERVFAIL, answers)), count: fmtNum(s.rcodes.SERVFAIL), total: fmtNum(answers) }));
    if (s.bogus > 0) add('warn', 'bogus', tn('{n} answer failed DNSSEC validation (bogus): a zone is misconfigured, the clock is wrong, or an answer was forged.', '{n} answers failed DNSSEC validation (bogus): a zone is misconfigured, the clock is wrong, or an answer was forged.', s.bogus, { n: fmtNum(s.bogus) }));
    if (s.ratelimited > 0) add('warn', 'ratelimited', tn('{n} query was dropped by rate limiting ({limit} per second and client).', '{n} queries were dropped by rate limiting ({limit} per second and client).', s.ratelimited, { n: fmtNum(s.ratelimited), limit: clientRateLimit(effective(data, 'rate_limit')) ?? '?' }));
  }
  if (s && e === 'dnsmasq' && s.forwarded >= MIN_SAMPLE && s.unanswered / s.forwarded > 0.02)
    add('warn', 'unanswered', t('{count} of {total} forwarded queries ({pct}) got no answer from the upstream servers.', { count: fmtNum(s.unanswered), total: fmtNum(s.forwarded), pct: fmtPct(pct(s.unanswered, s.forwarded)) }));
  return finish(list, data);
}

// The plugin's own warnings that no rule above explains are added as information, and so is a cut list. The list is then
// ordered worst first (the order inside a level is kept).
function finish(list, data) {
  const covered = /unbound-control is not enabled|dnsmasq reported no counters/;
  for (const w of data.warnings ?? []) if (!covered.test(w)) list.push({ level: 'info', key: 'plugin', text: w });
  if (data.truncated?.forwards) list.push({ level: 'info', key: 'truncated-forwards', text: t('The router has more forwarders than the page lists; only the first 500 are shown.') });
  const rank = { bad: 0, warn: 1, info: 2 };
  return list.map((f, i) => [f, i]).sort((a, b) => rank[a[0].level] - rank[b[0].level] || a[1] - b[1]).map(x => x[0]);
}

//#endregion

//#region Listeners

// The listening sockets as chips: one per address and port, with its protocols. { addr, port, protos, wildcard, family,
// engine, text }; the wildcard address is marked, IPv6 addresses are bracketed. Sorted by port, wildcards first, then IPv4.
export function listenerChips(data) {
  const by = new Map();
  for (const l of data.listeners ?? []) {
    const key = `${l.addr}|${l.port}`;
    if (!by.has(key)) by.set(key, { addr: l.addr, port: l.port, protos: [], engine: l.engine });
    const c = by.get(key);
    if (!c.protos.includes(l.proto)) c.protos.push(l.proto);
  }
  const chips = [...by.values()].map(c => {
    const family = c.addr.includes(':') ? 6 : 4;
    return { ...c, protos: c.protos.sort(), wildcard: c.addr === '0.0.0.0' || c.addr === '::', family, text: family === 6 ? `[${c.addr}]:${c.port}` : `${c.addr}:${c.port}` };
  });
  return chips.sort((a, b) => a.port - b.port || Number(b.wildcard) - Number(a.wildcard) || a.family - b.family || a.addr.localeCompare(b.addr));
}

//#endregion

//#region Forwarding

// Plain-language meaning of the flags Unbound prints after the "+" in list_forwards, and of the markers dnsmasq adds.
export const FLAG_WORDS = {
  i: 'not DNSSEC-validated', t: 'TCP only', f: 'falls back to recursion',
  'local-only': 'answered locally, never forwarded', 'default-servers': 'uses the default servers',
};

// The words for a list of flags (an unknown flag is shown as it is).
export const flagWords = flags => flags.map(f => (FLAG_WORDS[f] ? t(FLAG_WORDS[f]) : f));

// What each flag means to the person reading the table (the tooltip of its badge and a line of the legend).
export const FLAG_HINTS = {
  i: 'Unbound does not check DNSSEC signatures for this zone: its domain is in the list "Domains without DNSSEC" (option domain_insecure of the unbound section; Configuration, Security and privacy). It is needed for a local domain whose servers do not sign their answers; names under it are accepted as the servers give them.',
  t: 'Unbound asks the servers of this zone over TCP only.',
  f: 'When the servers of this zone do not answer, Unbound falls back to resolving the name itself (option fallback).',
  'local-only': 'dnsmasq answers this domain from its local data only and never forwards it (an entry /domain/).',
  'default-servers': 'dnsmasq sends this domain to its default servers (an entry /domain/#).',
};

// What "clear text" means, for the tooltip of the badge and the legend. A server counts as public when its address is not private
// (not 10.x, 172.16 to 31.x, 192.168.x, loopback, link-local, shared 100.64.x or unique-local IPv6).
export const clearTextHint = engine => (engine === 'dnsmasq'
  ? t('This server has a public address and dnsmasq sends it the queries unencrypted: everyone on the path (your provider and anyone between) can read every name looked up. dnsmasq cannot encrypt them itself; forward to a local DNS over HTTPS or TLS proxy instead (a server on 127.0.0.1 is not flagged).')
  : t('This server has a public address and the zone does not use TLS, so the queries are sent unencrypted: everyone on the path (your provider and anyone between) can read every name looked up. Turn on "Use TLS" in the zone (the server must support DNS over TLS). Servers on private addresses are not flagged, because that traffic stays inside your networks.'));

// The values a form for one Unbound zone section starts from (the fields are ZONE_FIELDS in schema.js), from an entry of the
// reply's `forward_uci`: one value per field as core/fields.js reads them. zones.js builds its draft of the zones from it.
export function zoneDraft(entry) {
  const raw = { zone_type: entry.type ?? '', enabled: entry.enabled ? '1' : '0', zone_name: entry.zones, server: entry.servers, ...(entry.options ?? {}) };
  return Object.fromEntries(ZONE_FIELDS.map(f => [f.key, valueOf(f, raw[f.key])]));
}

//#endregion

//#region Activity

// What each answer code means.
const RCODE_HINTS = {
  NOERROR: 'The name exists (an answer, or an empty one when it has no record of that type).',
  NXDOMAIN: 'The name does not exist.',
  SERVFAIL: 'The resolver could not get an answer: an upstream failure or a DNSSEC failure.',
  REFUSED: 'The query was refused.',
  FORMERR: 'The query was malformed.',
  NOTIMPL: 'The query type is not implemented.',
};

// A row of the Activity card: { key, label, value, fraction (0 to 1, or null: no bar), level (good | fair | weak | ''), hint }.
const row = (key, label, value, fraction, level, hint) => ({ key, label, value, fraction, level, hint });

// The rows of the counters card and, for Unbound with extended statistics, the answer codes:
// { rows, codes, since, note }. Counters the engine does not report are left out, never shown as zero.
export function activity(data) {
  const s = data.stats;
  if (!s) return { rows: [], codes: [], since: null, note: data.engine ? 'The resolver reports no counters.' : 'No resolver is running.' };
  if (data.engine === 'dnsmasq') {
    const total = totalQueries(data);
    // A share of the total query count (null when either number is unknown or the total is zero).
    const f = (n, d) => (n == null || !d ? null : n / d);
    const rows = [
      row('forwarded', 'Forwarded upstream', s.forwarded, f(s.forwarded, total), '', 'Queries dnsmasq had to ask an upstream server.'),
      row('local', 'Answered locally', s.local_answered, f(s.local_answered, total), 'good', 'From the cache or from local names (hosts files, DHCP leases).'),
      row('auth', 'Answered as authoritative', s.auth_answered, f(s.auth_answered, total), '', 'From zones dnsmasq is authoritative for.'),
      row('stale', 'Answered from stale cache', s.stale_answered, null, '', 'Expired cache entries served while a fresh answer was fetched.'),
      row('unanswered', 'No answer from upstream', s.unanswered, f(s.unanswered, s.forwarded), s.unanswered > 0 && pct(s.unanswered, s.forwarded) > 2 ? 'weak' : (s.unanswered > 0 ? 'fair' : ''), 'Forwarded queries no upstream server answered.'),
      row('inserted', 'Cache insertions', s.cache_inserted, null, '', 'Names added to the cache since start.'),
      row('freed', 'Live entries evicted', s.cache_live_freed, null, s.cache_live_freed > 0 ? 'fair' : '', 'Cache entries removed before they expired because the cache was full. A value above zero means the cache is too small.'),
      row('size', 'Cache size', s.cache_size, null, '', 'Names the cache can hold (the configured size).'),
    ].filter(r => r.value != null);
    return { rows, codes: [], since: s.since, note: 'Counters since dnsmasq started. dnsmasq counts what it forwarded and what it answered itself; it reports neither answer codes nor resolution times.' };
  }
  const total = s.queries;
  // A share of the query count (null when the count is unknown or zero).
  const f = n => (n == null || !total ? null : n / total);
  const rows = [
    row('queries', 'Queries received', s.queries, null, '', 'Every query a client sent to Unbound.'),
    row('hits', 'Answered from the cache', s.cache_hits, f(s.cache_hits), 'good', 'Answers that needed no upstream query.'),
    row('misses', 'Needed an upstream query', s.cache_misses, f(s.cache_misses), '', 'Answers Unbound had to fetch by forwarding or by recursion.'),
    row('prefetch', 'Prefetched', s.prefetch, null, '', 'Entries refreshed shortly before they expired, so the next client gets a cached answer.'),
    row('expired', 'Served expired', s.expired, null, '', 'Expired entries served while a fresh answer was fetched.'),
    row('timeouts', 'Timed out', s.timed_out, f(s.timed_out), s.timed_out > 0 ? 'fair' : '', 'Queries that took too long and were abandoned.'),
    row('ratelimited', 'Rate limited', s.ratelimited, f(s.ratelimited), s.ratelimited > 0 ? 'weak' : '', 'Queries dropped because a client sent too many per second.'),
    row('secure', 'DNSSEC secure answers', s.secure, f(s.secure), 'good', 'Answers whose signatures were verified.'),
    row('bogus', 'DNSSEC bogus answers', s.bogus, f(s.bogus), s.bogus > 0 ? 'weak' : '', 'Answers that failed DNSSEC validation and were refused.'),
    row('unwanted-queries', 'Unwanted queries', s.unwanted_queries, null, '', 'Queries Unbound refused to answer (clients outside its access list).'),
    row('unwanted-replies', 'Unwanted replies', s.unwanted_replies, null, s.unwanted_replies > 0 ? 'fair' : '', 'Replies nobody asked for: stray or spoofed packets.'),
    row('cache-msgs', 'Cached messages', s.cache_msgs, null, '', 'Answers held in the message cache.'),
    row('cache-rrsets', 'Cached record sets', s.cache_rrsets, null, '', 'Record sets held in the record cache.'),
  ].filter(r => r.value != null);
  const entries = Object.entries(s.rcodes ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const sum = entries.reduce((n, [, v]) => n + v, 0);
  const LEVEL = { NOERROR: 'good', SERVFAIL: 'weak', REFUSED: 'fair', FORMERR: 'fair', NOTIMPL: 'fair' };
  const codes = entries.map(([code, count]) => row(`rcode-${code}`, code, count, sum ? count / sum : null, code === 'SERVFAIL' && pct(count, sum) <= 5 ? 'fair' : (LEVEL[code] ?? ''), RCODE_HINTS[code] ?? ''));
  return { rows, codes, since: s.since, note: 'Counters since Unbound started (summed over its threads).' };
}

//#endregion

//#region Configuration

// The options the page shows for the engine it describes, as the fields of schema.js in the order of their groups, with
// the options of the section that the table does not know last (a list when the router holds several values, otherwise a
// text box), under their own names.
export function configFields(data) {
  return configAreas(data).flatMap(a => a.sections.flatMap(s => s.fields));
}

// The same, in areas: [{ id, title, legend, sections: [{ title, fields }], count, summary }] for the areas that have
// options. `count` is how many options an area holds and `summary` a line about its state, for its subtitle. The options
// the tables do not know form a last area, "Other options".
export function configAreas(data) {
  const e = subject(data);
  const known = e === 'unbound' ? UNBOUND_FIELDS : e === 'dnsmasq' ? DNSMASQ_FIELDS : [];
  const draft = Object.fromEntries(known.map(f => [f.key, valueOf(f, data.config?.[f.key])]));
  const areas = (e === 'unbound' ? UNBOUND_AREAS : e === 'dnsmasq' ? DNSMASQ_AREAS : []).map(a => {
    const sections = a.sections.map(s => ({ title: s.title, fields: s.keys.map(k => known.find(f => f.key === k)).filter(Boolean) })).filter(s => s.fields.length);
    return { id: a.id, title: a.title, legend: a.legend, sections, count: sections.reduce((n, s) => n + s.fields.length, 0), summary: areaSummary(e, a.id, known, draft) };
  });
  const placed = new Set(areas.flatMap(a => a.sections.flatMap(s => s.fields.map(f => f.key))));
  const strays = known.filter(f => !placed.has(f.key));
  const unknown = Object.entries(data.config ?? {}).filter(([key]) => !known.some(f => f.key === key))
    .map(([key, value]) => ({ key, type: Array.isArray(value) ? 'list' : 'string', label: key, hint: '', unknown: true }));
  const rest = [...strays, ...unknown];
  return [...areas, ...(rest.length ? [{ id: 'other', title: 'Other options', legend: 'Options of this section that the page has no description for.', sections: [{ title: '', fields: rest }], count: rest.length, summary: '' }] : [])];
}

// A line about the state of an area, shown under its title in the panel and the list of sections: the port, the interfaces
// and the monitoring for General, the switches that matter for Security and privacy, nothing for the others.
function areaSummary(engine, id, fields, draft) {
  // The field of this area with the given key.
  const field = key => fields.find(f => f.key === key);
  // The value in force: the one set, else the package's default.
  const eff = key => (draft[key] === '' ? field(key)?.default : draft[key]);
  // The value in force as text: its label when the field has one for it, else the raw value.
  const word = key => { const f = field(key); const v = eff(key); return f?.labels?.[v] ? t(f.labels[v]) : String(v ?? ''); };
  // A switch of an area in words.
  const dnssec = on => (on ? t('DNSSEC on') : t('DNSSEC off'));
  const clients = local => (local ? t('local clients only') : t('any client'));
  if (engine === 'unbound' && id === 'general') {
    const lan = draft.iface_lan?.length ?? 0;
    return [
      t('port {port}', { port: eff('listen_port') }),
      lan ? tn('{n} LAN interface', '{n} LAN interfaces', lan) : t('LAN interfaces from DHCP'),
      t('remote control: {value}', { value: word('unbound_control').toLowerCase() }),
      eff('extended_stats') ? t('extended statistics') : t('basic statistics'),
    ].join(' · ');
  }
  if (engine === 'unbound' && id === 'security') {
    const limit = clientRateLimit(eff('rate_limit'));
    return [
      dnssec(eff('validator')),
      t('rebind protection: {value}', { value: word('rebind_protection').toLowerCase() }),
      clients(eff('localservice')),
      limit ? t('{n} queries/s per client', { n: limit }) : t('no rate limit'),
    ].join(' · ');
  }
  if (engine === 'dnsmasq' && id === 'general') {
    const n = draft.interface?.length ?? 0;
    return [
      t('port {port}', { port: eff('port') }),
      n ? tn('{n} interface', '{n} interfaces', n) : t('every interface'),
      eff('noresolv') ? t('its own servers only') : t('WAN resolvers used'),
    ].join(' · ');
  }
  if (engine === 'dnsmasq' && id === 'security') {
    return [
      dnssec(eff('dnssec')),
      eff('rebind_protection') ? t('rebind protection on') : t('rebind protection off'),
      clients(eff('localservice')),
    ].join(' · ');
  }
  return '';
}

// The values the controls start from: one per field, as core/fields.js reads them (a boolean with the package's default
// when the option is absent, a list, or a string that is '' when the option is not set). edit.js keeps them as the draft.
export function configDraft(data) {
  return Object.fromEntries(configFields(data).map(f => [f.key, valueOf(f, data.config?.[f.key])]));
}

//#endregion
