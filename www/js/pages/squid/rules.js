// squid.conf and firewall logic of the Squid page: parse ACLs, http_access, http_port and access_log, decide which rule a request
// matches, whether the firewall lets a network reach the proxy, and edit the few lines the page manages. Pure, no DOM.
import { formatAddress, parseAddress, parseCidr } from '../../core/ip.js';

// The words of a line; like Squid, a word starting with '#' ends it.
export function confWords(line) {
  const all = line.trim().split(/\s+/).filter(Boolean);
  const cut = all.findIndex(w => w.startsWith('#'));
  return cut < 0 ? all : all.slice(0, cut);
}

// { acls: Map name -> { type, values }, rules: [{ action, terms, text }], ports: [{ port, options }], accessLog, cacheLog,
//   cacheDir, include }
export function parseConf(text) {
  const acls = new Map();
  const rules = [];
  const ports = [];
  let accessLog = null;
  let cacheLog = null;
  let cacheDir = null;
  let include = false;
  for (const line of String(text ?? '').split('\n')) {
    const w = confWords(line);
    if (!w.length) continue;
    if (w[0] === 'acl' && w.length >= 3) {
      const [, name, type] = w;
      const values = w.slice(3).filter(v => !v.startsWith('-'));
      const old = acls.get(name);
      if (old && old.type === type) old.values.push(...values);
      else acls.set(name, { type, values });
    } else if (w[0] === 'http_access' && (w[1] === 'allow' || w[1] === 'deny') && w.length >= 3) {
      rules.push({ action: w[1], terms: w.slice(2).map(x => (x.startsWith('!') ? { name: x.slice(1), not: true } : { name: x, not: false })), text: w.slice(2).join(' ') });
    } else if ((w[0] === 'http_port' || w[0] === 'https_port') && w[1]) {
      const m = /(\d+)$/.exec(w[1]);
      if (m) ports.push({ port: Number(m[1]), options: w.slice(2) });
    } else if (w[0] === 'access_log') accessLog ??= w.slice(1).join(' ');
    else if (w[0] === 'cache_log') cacheLog = w.slice(1).join(' ');
    else if (w[0] === 'cache_dir') cacheDir = w.slice(1).join(' ');
    else if (w[0] === 'include') include = true;
  }
  return { acls, rules, ports, accessLog, cacheLog, cacheDir, include };
}

// Whether an address lies in "addr", "addr/prefix" or "first-last[/prefix]"; null when the value is not an address.
function inRange(addr, value) {
  const dash = value.indexOf('-');
  if (dash >= 0) {
    const slash = value.indexOf('/', dash);
    const prefix = slash < 0 ? '' : value.slice(slash);
    const a = parseCidr(value.slice(0, dash) + prefix);
    const b = parseCidr(value.slice(dash + 1, slash < 0 ? undefined : slash) + prefix);
    if (!a || !b) return null;
    return addr.family === a.family && addr.value >= a.network && addr.value <= b.last;
  }
  const net = parseCidr(value);
  if (!net) return null;
  return addr.family === net.family && addr.value >= net.network && addr.value <= net.last;
}

// OR over results: true wins, then unknown (null), else false.
const any = results => (results.includes(true) ? true : results.includes(null) ? null : false);

const LOOPBACK = ['127.0.0.0/8', '::1', '0.0.0.0', '::'];
const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

// Host names are not resolved here: they are taken to be public, except "localhost".
function builtin(name, req) {
  const dst = parseAddress(req.host);
  if (name === 'all') return true;
  if (name === 'localhost') return any([inRange(req.src, '127.0.0.1'), inRange(req.src, '::1')]);
  if (name === 'to_localhost') return req.host === 'localhost' || (dst ? any(LOOPBACK.map(v => inRange(dst, v))) : false);
  if (name === 'to_linklocal') return dst ? any(LINK_LOCAL.map(v => inRange(dst, v))) : false;
  if (name === 'manager') return req.path.startsWith('/squid-internal-mgr/');
  return null;
}

function matchPort(port, value) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(value);
  return m ? port >= Number(m[1]) && port <= Number(m[2] ?? m[1]) : null;
}

function matchDomain(host, value) {
  const v = value.toLowerCase();
  return v.startsWith('.') ? host === v.slice(1) || host.endsWith(v) : host === v;
}

// true, false, or null when the ACL cannot be judged here (a type, file or name this page does not evaluate).
function matchAcl(name, req, acls) {
  const acl = acls.get(name);
  if (!acl) return builtin(name, req);
  if (acl.values.some(v => v.startsWith('"'))) return null;
  switch (acl.type) {
    case 'src': return any(acl.values.map(v => inRange(req.src, v)));
    case 'dst': {
      const dst = parseAddress(req.host);
      return dst ? any(acl.values.map(v => inRange(dst, v))) : null;
    }
    case 'dstdomain': return any(acl.values.map(v => matchDomain(req.host, v)));
    case 'port': return any(acl.values.map(v => matchPort(req.port, v)));
    case 'method': return acl.values.some(v => v.toUpperCase() === req.method);
    default: return null;
  }
}

// A request from a client address for a URL (no scheme means http); null when either is not usable.
export function makeRequest(client, url) {
  const src = parseAddress(client);
  const raw = String(url ?? '').trim();
  if (!src || !raw) return null;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { return null; }
  const scheme = u.protocol.slice(0, -1);
  const port = Number(u.port) || { http: 80, https: 443, ftp: 21 }[scheme];
  if (!port || !u.hostname) return null;
  // HTTPS reaches a forward proxy as CONNECT: the URL path stays inside the tunnel.
  return { src, method: scheme === 'https' ? 'CONNECT' : 'GET', port, host: u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), path: scheme === 'https' ? '' : u.pathname };
}

// { action: 'allow' | 'deny' | 'unknown', index } — index of the deciding rule, or null when no rule matched.
export function evaluate(parsed, req) {
  for (const [index, rule] of parsed.rules.entries()) {
    const results = rule.terms.map(term => {
      const r = matchAcl(term.name, req, parsed.acls);
      return r == null ? null : term.not ? !r : r;
    });
    if (results.includes(false)) continue;
    return { action: results.includes(null) ? 'unknown' : rule.action, index };
  }
  // With no match Squid does the opposite of the last rule.
  const last = parsed.rules.at(-1);
  return { action: last && last.action === 'deny' ? 'allow' : 'deny', index: null };
}

// A name nobody blocks or allows (".invalid" is reserved), for asking the rules about "some ordinary site".
export const PROBE_HOST = 'flab-check.invalid';

// An address inside a subnet that is unlikely to be the router's own.
export function sampleAddress(cidr) {
  const net = parseCidr(cidr);
  if (!net) return null;
  const value = net.last - net.network > 3n ? net.network + 2n : net.network;
  return formatAddress(net.family, value);
}

// Whether the firewall lets `client` (or a whole zone when no subnet is given) reach the router on `port`:
// { target: 'ACCEPT' | 'REJECT' | 'DROP', rule: name | null }.
export function firewallVerdict(fw, zone, cidr, port) {
  const net = cidr ? parseCidr(cidr) : null;
  for (const r of fw?.rules ?? []) {
    if (r.src !== zone && r.src !== '*') continue;
    if (r.dest) continue;
    if (r.family === 'ipv6') continue;
    if (r.proto.length && !r.proto.some(p => ['tcp', 'all', 'tcpudp', 'any', '*'].includes(p))) continue;
    if (r.dest_port.length && !r.dest_port.some(p => matchPort(port, p.replace(':', '-')) === true)) continue;
    if (r.src_ip.length) {
      if (!net) continue;
      // Only a rule that covers the whole subnet decides for it.
      const covers = r.src_ip.some(v => { const s = parseCidr(v); return s && s.family === net.family && s.network <= net.network && s.last >= net.last; });
      if (!covers) continue;
    }
    if (['ACCEPT', 'REJECT', 'DROP'].includes(r.target)) return { target: r.target, rule: r.name };
  }
  return { target: fw?.zones?.find(z => z.name === zone)?.input ?? 'DROP', rule: null };
}

// The zone and router address of the network that contains an IPv4 subnet, or null.
export function zoneOf(networks, cidr) {
  const sub = parseCidr(cidr, { family: 4 });
  if (!sub) return null;
  for (const n of networks ?? []) {
    const net = parseCidr(`${n.address}/${n.prefix}`, { family: 4 });
    if (net && net.network <= sub.network && net.last >= sub.last) return n;
  }
  return null;
}

// The IPv4 subnets that the rules allow to browse: the ones transparent mode may redirect.
export function redirectSources(parsed) {
  const out = [];
  const used = new Set(parsed.rules.filter(r => r.action === 'allow').flatMap(r => r.terms.filter(x => !x.not).map(x => x.name)));
  for (const name of used) {
    const acl = parsed.acls.get(name);
    if (acl?.type !== 'src') continue;
    for (const v of acl.values) {
      const net = parseCidr(v, { family: 4 });
      if (!net || net.network >> 24n === 127n) continue;
      const cidr = `${formatAddress(4, net.network)}/${net.prefix}`;
      const req = makeRequest(sampleAddress(cidr), `http://${PROBE_HOST}/`);
      if (evaluate(parsed, req).action === 'allow' && !out.includes(cidr)) out.push(cidr);
    }
  }
  return out;
}

const MARKER = '# flab-ui: transparent HTTP (with a firewall redirect of port 80)';

// The port of the intercept line the page added, or null.
export function transparentPort(conf) {
  const lines = String(conf ?? '').split('\n');
  const at = lines.findIndex(l => l.trim() === MARKER);
  const m = at < 0 ? null : /^http_port\s+(\d+)\s+intercept\b/.exec(lines[at + 1]?.trim() ?? '');
  return m ? Number(m[1]) : null;
}

// squid.conf with the page's intercept line added (on a free port after `httpPort`) or removed.
export function setTransparent(conf, on, httpPort) {
  const lines = String(conf ?? '').split('\n');
  const at = lines.findIndex(l => l.trim() === MARKER);
  if (at >= 0) lines.splice(at, /^http_port\s/.test(lines[at + 1]?.trim() ?? '') ? 2 : 1);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (on) {
    const used = new Set([...parseConf(lines.join('\n')).ports.map(p => p.port), Number(httpPort)]);
    let port = (Number(httpPort) || 3128) + 1;
    while (used.has(port)) port++;
    lines.push('', MARKER, `http_port ${port} intercept`);
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// The access log goes to the system log (kept in RAM), or nowhere.
export function setAccessLog(conf, on) {
  const line = on ? 'access_log syslog:daemon.info squid' : 'access_log none';
  let done = false;
  const lines = String(conf ?? '').split('\n').flatMap(l => {
    if (confWords(l)[0] !== 'access_log') return [l];
    if (done) return [];
    done = true;
    return [line];
  });
  if (done) return lines.join('\n');
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return `${[...lines, line].join('\n')}\n`;
}


