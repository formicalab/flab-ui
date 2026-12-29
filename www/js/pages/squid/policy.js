// What the Squid page's Access and Settings sections show and change in squid.conf: who may use the proxy, blocked sites,
// allowed ports, the standard protections and cache memory. Only the lines behind those controls are rewritten; everything
// else in the file is kept as written. Pure, no DOM.
import { formatAddress, parseAddress, parseCidr } from '../../core/ip.js';
import { confWords, evaluate, makeRequest, parseConf, PROBE_HOST, redirectSources, sampleAddress, transparentPort } from './rules.js';

const NET_ACL = 'localnet';
const BLOCK_ACL = 'flab_blocked';
const BLOCK_MARKER = '# flab-ui: blocked sites';

// Rules that are part of the standard setup or written by this page; anything else is "custom".
const STANDARD = new Set([
  'deny !Safe_ports', 'deny CONNECT !SSL_ports', 'allow localhost manager', 'deny manager', 'deny to_localhost', 'deny to_linklocal',
  'allow localnet', 'allow localhost', 'deny all', `deny ${BLOCK_ACL}`,
]);

export const customRules = parsed => parsed.rules.map((r, index) => ({ ...r, index })).filter(r => !STANDARD.has(`${r.action} ${r.text}`));

const split = conf => {
  const lines = String(conf ?? '').split('\n');
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines;
};
const join = lines => (lines.length ? `${lines.join('\n')}\n` : '');

const isAcl = (w, name) => w[0] === 'acl' && w[1] === name;
const isRule = (w, action, ...terms) => w[0] === 'http_access' && w[1] === action && w.slice(2).join(' ') === terms.join(' ');
const firstRule = lines => lines.findIndex(l => confWords(l)[0] === 'http_access');

// Before the line at `at`, keeping a comment block with the line it describes.
function insertAt(lines, at, block) {
  let i = at < 0 ? lines.length : at;
  while (i > 0 && lines[i - 1].trim().startsWith('#')) i--;
  lines.splice(i, 0, ...block);
}

// The first allow rule that opens the proxy to clients (the cache manager's own allow rule does not).
const firstClientAllow = lines => lines.findIndex(l => { const w = confWords(l); return w[0] === 'http_access' && w[1] === 'allow' && !w.slice(2).includes('manager'); });

//#region Who may use it

const range = v => parseCidr(v);
const within = (inner, outer) => inner && outer && inner.family === outer.family && inner.network >= outer.network && inner.last <= outer.last;

const allowedValues = conf => parseConf(conf).acls.get(NET_ACL)?.values ?? [];

// How one subnet stands: 'localnet' (by the list the switch edits), 'wider' (through a larger entry `by` of it), 'other'
// (another rule lets it in), 'limited' (let in only under conditions this page's probe does not meet) or 'off'.
function subnetState(parsed, subnet) {
  const address = sampleAddress(subnet);
  const verdict = evaluate(parsed, makeRequest(address, `http://${PROBE_HOST}/`));
  const rule = verdict.index == null ? null : parsed.rules[verdict.index];
  if (verdict.action === 'unknown') return { state: 'limited', rule: verdict.index };
  if (verdict.action === 'allow') {
    if (rule?.text !== NET_ACL) return { state: 'other', rule: verdict.index };
    const sub = range(subnet);
    const hits = (parsed.acls.get(NET_ACL)?.values ?? []).map(v => ({ v, r: range(v) })).filter(x => within(sub, x.r));
    return hits.some(x => within(x.r, sub)) ? { state: 'localnet' } : { state: 'wider', by: hits[0]?.v };
  }
  // An allow rule that names this address together with another condition (a list of sites, a time) lets it in sometimes.
  const src = parseAddress(address);
  const partly = parsed.rules.findIndex(r => r.action === 'allow' && r.terms.length > 1
    && r.terms.some(x => !x.not && parsed.acls.get(x.name)?.type === 'src' && parsed.acls.get(x.name).values.some(v => within({ family: src.family, network: src.value, last: src.value }, range(v)))));
  return partly >= 0 ? { state: 'limited', rule: partly } : { state: 'off' };
}

// How the subnets of one network stand, judged by what all the rules do, whatever the ACLs are called: 'on', 'partial',
// 'off', or one the switch cannot change ('wider', 'other', 'limited').
export function networkState(conf, subnets) {
  const parsed = parseConf(conf);
  const all = subnets.map(s => ({ subnet: s, ...subnetState(parsed, s) }));
  for (const state of ['other', 'limited', 'wider']) {
    const hit = all.find(x => x.state === state);
    if (hit) return { state, rule: hit.rule, by: hit.by, missing: [] };
  }
  const missing = all.filter(x => x.state === 'off').map(x => x.subnet);
  return { state: !missing.length ? 'on' : missing.length === subnets.length ? 'off' : 'partial', missing };
}

// Listed addresses that lie in none of the router's networks.
export function otherValues(conf, subnets) {
  const nets = subnets.map(range);
  return allowedValues(conf).filter(v => !nets.some(n => within(range(v), n) || within(n, range(v))));
}

export function addValues(conf, values) {
  const have = new Set(allowedValues(conf));
  const add = values.filter(v => !have.has(v));
  const lines = split(conf);
  if (add.length) {
    let last = -1;
    lines.forEach((l, i) => { if (isAcl(confWords(l), NET_ACL)) last = i; });
    const block = add.map(v => `acl ${NET_ACL} src ${v}`);
    if (last >= 0) lines.splice(last + 1, 0, ...block);
    else insertAt(lines, firstRule(lines), [...block, '']);
  }
  if (!lines.some(l => isRule(confWords(l), 'allow', NET_ACL))) {
    const denyAll = lines.findIndex(l => isRule(confWords(l), 'deny', 'all'));
    insertAt(lines, denyAll, [`http_access allow ${NET_ACL}`]);
  }
  return join(lines);
}

// Drops the listed values for which `match` is true.
export function removeValues(conf, match) {
  let lines = split(conf);
  let emptied = -1;
  lines = lines.flatMap((l, i) => {
    const w = confWords(l);
    if (!isAcl(w, NET_ACL)) return [l];
    const values = w.slice(3);
    const keep = values.filter(v => !match(v));
    if (keep.length === values.length) return [l];
    if (keep.length) return [`acl ${NET_ACL} ${w[2]} ${keep.join(' ')}`];
    emptied = i;
    return [];
  });
  if (!parseConf(join(lines)).acls.has(NET_ACL)) {
    // A rule may not name an ACL that no longer exists.
    lines = lines.filter(l => !isRule(confWords(l), 'allow', NET_ACL));
    const used = lines.some(l => { const w = confWords(l); return w[0] === 'http_access' && w.slice(2).some(x => x.replace(/^!/, '') === NET_ACL); });
    if (used && emptied >= 0) lines.splice(emptied, 0, `acl ${NET_ACL} src 127.0.0.1`);
  }
  return join(lines);
}

export const setNetwork = (conf, subnets, on) => (on ? addValues(conf, subnets) : removeValues(conf, v => subnets.some(s => within(range(v), range(s)))));

// An address or prefix as it goes into the file, or null when the text is neither.
export function cleanAddress(text) {
  const s = String(text ?? '').trim();
  const net = parseCidr(s);
  if (!net) return null;
  if (!s.includes('/')) return formatAddress(net.family, net.value);
  return `${formatAddress(net.family, net.network)}/${net.prefix}`;
}

//#endregion

//#region Blocked sites

export const blockedSites = conf => (parseConf(conf).acls.get(BLOCK_ACL)?.values ?? []).map(v => v.replace(/^\./, ''));

// A domain from what the user typed ("https://www.Example.com/x" gives "www.example.com"), or null.
export function cleanDomain(text) {
  const s = String(text ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^\*?\./, '');
  return /^([a-z0-9_]([a-z0-9_-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(s) ? s : null;
}

// Whether `domain` is already covered by an entry of `list` (an entry also blocks its subdomains).
export const covered = (list, domain) => list.some(d => domain === d || domain.endsWith(`.${d}`));

export function setBlockedSites(conf, list) {
  // Squid rejects an entry that lies inside another one.
  const sites = list.filter((d, i) => list.indexOf(d) === i && !covered(list.filter(x => x !== d), d));
  const lines = split(conf);
  const marker = lines.findIndex(l => l.trim() === BLOCK_MARKER);
  let at = -1;
  if (marker >= 0) {
    let end = marker + 1;
    while (end < lines.length && (isAcl(confWords(lines[end]), BLOCK_ACL) || isRule(confWords(lines[end]), 'deny', BLOCK_ACL))) end++;
    if (end < lines.length && !lines[end].trim()) end++;
    lines.splice(marker, end - marker);
    at = marker;
  }
  // Lines written by hand under the same name move under the marker.
  for (let i = lines.length - 1; i >= 0; i--) {
    const w = confWords(lines[i]);
    if (isAcl(w, BLOCK_ACL) || isRule(w, 'deny', BLOCK_ACL)) lines.splice(i, 1);
  }
  if (sites.length) {
    const block = [BLOCK_MARKER, `acl ${BLOCK_ACL} dstdomain ${sites.map(d => `.${d}`).join(' ')}`, `http_access deny ${BLOCK_ACL}`, ''];
    if (at >= 0) lines.splice(at, 0, ...block);
    else insertAt(lines, firstClientAllow(lines), block);
  }
  return join(lines);
}

//#endregion

//#region Ports

export const portList = (conf, name) => parseConf(conf).acls.get(name)?.values ?? [];

// The ports and ranges of a comma or space separated text, or null when one is not valid.
export function cleanPorts(text) {
  const items = String(text ?? '').split(/[\s,]+/).filter(Boolean);
  const ok = items.every(v => {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(v);
    return m && +m[1] >= 1 && +m[1] <= +(m[2] ?? m[1]) && +(m[2] ?? m[1]) <= 65535;
  });
  return items.length && ok ? items : null;
}

// Rewrites a port ACL as one line, where its first line was.
export function setPortList(conf, name, ports) {
  const lines = split(conf);
  const first = lines.findIndex(l => isAcl(confWords(l), name));
  if (first < 0) return conf;
  const out = lines.flatMap((l, i) => (i === first ? [`acl ${name} port ${ports.join(' ')}`] : isAcl(confWords(l), name) ? [] : [l]));
  return join(out);
}

//#endregion

//#region Protections

// The standard protections, judged by what the rules do rather than by how they are written. State: true, false or null
// (the rules use something the page cannot evaluate).
export function protections(conf) {
  const parsed = parseConf(conf);
  const lan = redirectSources(parsed)[0];
  const client = lan ? sampleAddress(lan) : '192.168.1.2';
  const refused = (url, from = client) => {
    const a = evaluate(parsed, makeRequest(from, url)).action;
    return a === 'unknown' ? null : a === 'deny';
  };
  const host = `http://${PROBE_HOST}`;
  // Several ports are tried, so that a port someone added to a list does not look like a missing rule.
  const unsafe = [25, 23, 19].map(port => refused(`${host}:${port}/`));
  const https = new Set((parsed.acls.get('SSL_ports')?.values ?? []));
  const tunnels = [12345, 23456, 34567, 45678, 80].filter(port => !https.has(String(port))).map(port => refused(`https://${PROBE_HOST}:${port}/`));
  return [
    { key: 'ports', ok: unsafe.includes(true) ? true : unsafe.includes(null) ? null : false },
    { key: 'connect', ok: !tunnels.length || tunnels.includes(false) ? false : tunnels.includes(null) ? null : true },
    { key: 'local', ok: refused('http://127.0.0.1/') },
    { key: 'manager', ok: refused(`${host}/squid-internal-mgr/info`) },
    { key: 'others', ok: refused(`${host}/`, '203.0.113.9') },
  ];
}

const SAFE_PORTS = ['80', '21', '443', '70', '210', '1025-65535', '280', '488', '591', '777'];
const MANAGER_RULES = ['# Only the router itself may use the cache manager.', 'http_access allow localhost manager', 'http_access deny manager', ''];

function addManagerRules(lines) {
  if (lines.some(l => isRule(confWords(l), 'deny', 'manager'))) return;
  const local = lines.findIndex(l => isRule(confWords(l), 'deny', 'to_localhost'));
  insertAt(lines, local >= 0 ? local : firstClientAllow(lines), MANAGER_RULES);
}

// Adds the standard lines of one protection.
export function addProtection(conf, key) {
  const lines = split(conf);
  const has = name => lines.some(l => isAcl(confWords(l), name));
  const define = block => insertAt(lines, firstRule(lines), [...block, '']);
  if (key === 'ports') {
    if (!has('Safe_ports')) define([`acl Safe_ports port ${SAFE_PORTS.join(' ')}`]);
    insertAt(lines, firstRule(lines), ['# Deny requests to unsafe ports.', 'http_access deny !Safe_ports', '']);
  } else if (key === 'connect') {
    if (!has('SSL_ports')) define(['acl SSL_ports port 443']);
    if (!has('CONNECT')) define(['acl CONNECT method CONNECT']);
    const after = lines.findIndex(l => isRule(confWords(l), 'deny', '!Safe_ports'));
    const block = ['# Deny CONNECT to ports other than HTTPS.', 'http_access deny CONNECT !SSL_ports', ''];
    if (after >= 0) lines.splice(after + 1, 0, '', ...block.slice(0, 2));
    else insertAt(lines, firstRule(lines), block);
  } else if (key === 'manager') {
    addManagerRules(lines);
  } else if (key === 'local') {
    // The page reads its statistics from 127.0.0.1, so the manager's allow rule must come first.
    addManagerRules(lines);
    insertAt(lines, firstClientAllow(lines), ["# Never proxy to the router's own loopback services or to link-local addresses.", 'http_access deny to_localhost', 'http_access deny to_linklocal', '']);
  } else if (key === 'others') {
    // A "deny all" after an "allow all" would never be reached.
    for (let i = lines.length - 1; i >= 0; i--) if (isRule(confWords(lines[i]), 'allow', 'all')) lines.splice(i, 1);
    let last = -1;
    lines.forEach((l, i) => { if (confWords(l)[0] === 'http_access') last = i; });
    if (last < 0 || !isRule(confWords(lines[last]), 'deny', 'all')) lines.splice(last < 0 ? lines.length : last + 1, 0, 'http_access deny all');
  }
  return join(lines);
}

//#endregion

//#region Networks and findings

// The router's networks a proxy user can be on: those of zones that do not masquerade (the WAN), with their IPv4 subnet
// and unique local IPv6 prefixes.
export function lanNetworks(data) {
  const wan = new Set((data.zones ?? []).filter(z => z.masq).map(z => z.name));
  return (data.networks ?? []).filter(n => !wan.has(n.zone)).map(n => {
    const net = parseCidr(`${n.address}/${n.prefix}`, { family: 4 });
    const v4 = net ? `${formatAddress(4, net.network)}/${net.prefix}` : null;
    const v6 = [...new Set((n.ula ?? []).map(a => parseCidr(`${a}/64`, { family: 6 })).filter(Boolean).map(p => `${formatAddress(6, p.network)}/64`))];
    return { iface: n.iface, zone: n.zone, v4, v6, subnets: [v4, ...v6].filter(Boolean) };
  });
}

// What the operator should look at, as keys with their data; the page words them.
export function findings(data, conf, uciPort) {
  const parsed = parseConf(conf);
  const out = [];
  for (const p of protections(conf)) if (p.ok === false) out.push({ key: `missing-${p.key}`, level: 'warn' });
  for (const n of lanNetworks(data)) {
    const v4 = n.v4 ? networkState(conf, [n.v4]).state : 'off';
    // Only the switch of a plainly allowed network can add the IPv6 part; otherwise the file has to be edited.
    if (v4 !== 'off' && n.v6.length && ['off', 'partial'].includes(networkState(conf, n.v6).state)) out.push({ key: 'ipv6', level: 'warn', iface: n.iface, bySwitch: v4 === 'on' });
  }
  if (parsed.ports.some(p => p.port === Number(uciPort))) out.push({ key: 'dupport', level: 'warn', port: Number(uciPort) });
  const port = transparentPort(conf);
  const wanted = port ? redirectSources(parsed) : [];
  const have = (data.redirects ?? []).filter(r => r.enabled);
  const matches = wanted.length === have.length && wanted.every(c => have.some(r => r.src_ip === c && Number(r.dest_port) === port));
  // An unsaved squid.conf is expected to differ from the firewall.
  const saved = String(conf).replace(/\r\n/g, '\n') === String(data.squid_conf ?? '').replace(/\r\n/g, '\n');
  if (saved && !matches) out.push({ key: 'halfset', level: 'warn' });
  if (parsed.include) out.push({ key: 'include', level: 'info' });
  return out;
}

//#endregion

// Memory for cached objects in MB; '' is Squid's default.
export function cacheMem(conf) {
  const line = split(conf).map(confWords).findLast(w => w[0] === 'cache_mem');
  const m = line && /^(\d+)$/.exec(line[1] ?? '');
  return m && (!line[2] || line[2].toUpperCase() === 'MB') ? m[1] : '';
}

export function setCacheMem(conf, mb) {
  let done = false;
  const lines = split(conf).flatMap(l => {
    if (confWords(l)[0] !== 'cache_mem') return [l];
    if (done || !mb) return [];
    done = true;
    return [`cache_mem ${mb} MB`];
  });
  if (mb && !done) lines.push(`cache_mem ${mb} MB`);
  return join(lines);
}
