// The Toolbox's model: what the output of the tools means, and what a request may contain. Pure functions with no
// DOM and no network, so they are unit-tested directly (tests/toolbox/model.test.mjs and tools.test.mjs).
// The plugin (rpcd/ucode/flab.diag.uc) only streams the tools' text; everything shown beyond the raw text is
// derived here, which keeps the parsing next to the tests that pin the formats of busybox ping and traceroute.
// The limits and allow-lists of the request are the plugin's, repeated so the form can refuse early; the plugin checks again.
import { t, tn } from '../../core/i18n.js';

//#region Requests

// A host name or an address, as the plugin accepts it: letters, digits, ".", ":", "_" and "-", at most 253
// characters, not starting with "-".
export const isHost = text => /^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,252}$/.test(String(text ?? ''));

// An IPv4 or IPv6 address (the characters an address can hold, with a colon for IPv6).
export const isAddress = text => /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(String(text)) || (String(text).includes(':') && /^[0-9A-Fa-f:.]{2,45}$/.test(String(text)));

// A MAC address: six hex pairs separated by colons or dashes.
export const isMac = text => /^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$/.test(String(text ?? ''));

// A MAC address as lowercase pairs joined by colons (what the plugin sends back); the text itself when it is not one.
export const normMac = text => (isMac(text) ? String(text).toLowerCase().replaceAll('-', ':') : String(text ?? ''));

// The known host with this MAC address from the plugin's host list ({ mac, name, ip, dev }), or null.
export const hostOf = (hosts, mac) => (hosts ?? []).find(x => x.mac === normMac(mac)) ?? null;

// The number limits of each field, as the plugin enforces them: [min, max, default].
const LIMITS = { count: [1, 60, 4], size: [0, 1400, 56], hops: [1, 30, 20], probes: [1, 3, 2], port: [1, 65535, 443], cycles: [3, 60, 10], mtrSize: [28, 1400], mtrPort: [1, 65535], iperfPort: [1024, 65535, 5201] };

// The minutes an iperf3 server may run for, as the plugin allows them (the first is the default).
export const IPERF_MINUTES = [2, 1, 5, 15, 30];

// The DNS record types and query transports the page offers.
export const DNS_TYPES = ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'PTR', 'SRV', 'CAA'];
export const DNS_PROTOS = [
  ['', 'UDP (port 53)'], ['tcp', 'TCP (port 53)'], ['tls', 'DNS-over-TLS (853)'],
  ['quic', 'DNS-over-QUIC (853)'], ['https', 'DNS-over-HTTPS (443)'],
];

// The public resolvers the DNS lookup offers next to the router's own: [address, name].
export const PUBLIC_RESOLVERS = [['1.1.1.1', 'Cloudflare'], ['8.8.8.8', 'Google'], ['9.9.9.9', 'Quad9']];

// The most servers one lookup asks (the plugin enforces the same limit).
export const MAX_SERVERS = 6;

// The protocols the certificate check can upgrade to TLS (STARTTLS), ALPN offers and key-exchange group presets.
export const STARTTLS = ['smtp', 'imap', 'pop3', 'ftp'];
export const TLS_ALPNS = [
  ['', 'none (default)'], ['h2,http/1.1', 'HTTPS (h2, http/1.1)'], ['h2', 'HTTP/2 only (h2)'], ['http/1.1', 'HTTP/1.1 only'],
];
// The key-exchange group presets of the certificate check, as [value, label].
export const TLS_GROUP_PRESETS = [
  ['', 'OpenSSL default'], ['pq', 'Post-quantum (PQ) + classical (ML-KEM + ECDH)'],
  ['pq-only', 'Post-quantum (PQ) only (ML-KEM)'], ['classical', 'Classical only (X25519 / NIST)'],
];

// Types busybox nslookup cannot show in full (it prints "mail exchanger = 0" with no host, for instance).
export const WEAK_NSLOOKUP = ['MX', 'TXT', 'NS', 'CNAME', 'SOA', 'SRV', 'CAA'];

// The packet capture's choices, as the plugin accepts them (the plugin enforces the same lists): durations in seconds, packet
// counts, how many bytes of each packet are kept, and the protocols of the filter with their labels.
export const CAPTURE = {
  seconds: [10, 30, 60, 120, 300], packets: [100, 500, 2000, 10000, 20000], snaplen: [96, 256, 1514],
  protos: [['tcp', 'TCP'], ['udp', 'UDP'], ['icmp', 'ICMP'], ['icmp6', 'ICMPv6'], ['arp', 'ARP']],
  // The advanced filter: at most this long, made of these characters only, not starting with "-" (as the plugin enforces).
  filterMax: 200, filterChars: /^[A-Za-z0-9 .:/_()!&|=<>[\],-]+$/,
};

// The empty form: the values each tool starts with.
export const blankForm = () => ({
  tool: 'check', host: '', family: '', source: '',
  count: String(LIMITS.count[2]), size: String(LIMITS.size[2]),
  hops: String(LIMITS.hops[2]), probes: String(LIMITS.probes[2]), method: 'udp', resolve: '', asn: '1',
  cycles: String(LIMITS.cycles[2]), mtrMethod: 'icmp', mtrSize: '', mtrPort: '',
  type: 'A', dnsProto: '',
  port: '', sni: '', starttls: '', tlsAlpn: '', tlsGroups: '', checkPort: '',
  servers: ['router'], extraServer: '', iface: '', wolOther: false,
  minutes: String(IPERF_MINUTES[0]), iperfPort: String(LIMITS.iperfPort[2]), bind: '',
  capIface: '', capProto: '', capPort: '', capSeconds: '30', capPackets: '2000', capSnap: '96', capFilter: '',
});

// A whole number between the limits of `field`, or null when the text is not one. Empty text is the default.
function numberOf(text, field) {
  const [lo, hi, def] = LIMITS[field];
  const t = String(text ?? '').trim();
  if (t === '') return def;
  return /^\d+$/.test(t) && +t >= lo && +t <= hi ? +t : null;
}

// The request for `flab.diag start` from the form, or { error } when the form is not valid. Only the fields the
// chosen tool uses are sent.
export function requestOf(form) {
  const host = String(form.host ?? '').trim();
  // Wake-on-LAN takes a MAC address in the host field and an optional interface (empty: the one the host was seen on).
  if (form.tool === 'wol') {
    if (!isMac(host)) return { error: t('Enter a MAC address such as aa:bb:cc:dd:ee:ff.') };
    const iface = String(form.iface ?? '').trim();
    if (iface && !/^[A-Za-z0-9_.:-]{1,15}$/.test(iface)) return { error: t('The interface must be a network device name.') };
    return { args: iface ? { tool: 'wol', mac: normMac(host), iface } : { tool: 'wol', mac: normMac(host) } };
  }
  // The connectivity check works without a host (it uses the plugin's default name). The port of its last step is optional:
  // empty and 443 are the same (a TLS handshake); another port is sent. An optional source interface tests a specific WAN/tunnel.
  if (form.tool === 'check') {
    if (host && !isHost(host)) return { error: t('Enter a host name, or leave it empty to use the default.') };
    const text = String(form.checkPort ?? '').trim();
    const port = text === '' ? LIMITS.port[2] : numberOf(text, 'port');
    if (port == null) return { error: t('The port must be a whole number from {lo} to {hi}.', { lo: LIMITS.port[0], hi: LIMITS.port[1] }) };
    const iface = String(form.source ?? '').trim();
    if (iface && (!/^[A-Za-z0-9_.:-]{1,15}$/.test(iface) || iface.startsWith('-') || iface === '.' || iface === '..')) {
      return { error: t('The source must be a network interface name.') };
    }
    return { args: { tool: 'check', ...(host ? { host } : {}), ...(port !== LIMITS.port[2] ? { port } : {}), ...(iface ? { source: iface } : {}) } };
  }
  // The iperf3 server has no host: it listens for a chosen number of minutes on a port, on every address or on one of the
  // router's own.
  if (form.tool === 'iperf') {
    const minutes = +form.minutes;
    if (!IPERF_MINUTES.includes(minutes)) return { error: t('The server may run for {minutes} minutes.', { minutes: [...IPERF_MINUTES].sort((a, b) => a - b).join(', ') }) };
    const port = numberOf(form.iperfPort, 'iperfPort');
    if (port == null) return { error: t('The port must be a whole number from {lo} to {hi}.', { lo: LIMITS.iperfPort[0], hi: LIMITS.iperfPort[1] }) };
    const bind = String(form.bind ?? '').trim();
    if (bind && !isAddress(bind)) return { error: t('The address to listen on must be an IP address of the router.') };
    return { args: { tool: 'iperf', minutes, ...(port !== LIMITS.iperfPort[2] ? { port } : {}), ...(bind ? { bind } : {}) } };
  }
  // A packet capture has no target: it listens on an interface (or all of them), for the packets that match an optional
  // protocol, address and port, until the time or the packet count is used up. The port only applies to TCP, UDP or all.
  if (form.tool === 'capture') {
    const iface = String(form.capIface ?? '');
    if (iface !== 'any' && !/^[A-Za-z0-9_.:-]{1,15}$/.test(iface)) return { error: t('Choose the interface to capture on.') };
    const proto = String(form.capProto ?? '');
    if (proto && !CAPTURE.protos.some(([p]) => p === proto)) return { error: t('Choose one of the protocols, or all.') };
    if (host && !isAddress(host)) return { error: t('A capture filters by IP address: enter an IPv4 or IPv6 address, or leave the host empty.') };
    const text = String(form.capPort ?? '').trim();
    let port = null;
    if (text !== '' && (!proto || proto === 'tcp' || proto === 'udp')) {
      if (!/^\d+$/.test(text) || +text < 1 || +text > 65535) return { error: t('The port must be a whole number from {lo} to {hi}.', { lo: 1, hi: 65535 }) };
      port = +text;
    }
    const seconds = +form.capSeconds, packets = +form.capPackets, snaplen = +form.capSnap;
    if (!CAPTURE.seconds.includes(seconds) || !CAPTURE.packets.includes(packets) || !CAPTURE.snaplen.includes(snaplen)) return { error: t('Choose the duration, the number of packets and how much of each to keep from the lists.') };
    const filter = String(form.capFilter ?? '').trim();
    if (filter) {
      if (filter.length > CAPTURE.filterMax) return { error: t('The advanced filter may be at most {max} characters.', { max: CAPTURE.filterMax }) };
      if (filter.startsWith('-')) return { error: t('The advanced filter must not start with "-".') };
      if (!CAPTURE.filterChars.test(filter)) return { error: t('The advanced filter may only hold letters, digits, spaces and . : / _ ( ) ! & | = < > [ ] , -') };
    }
    return { args: { tool: 'capture', iface, ...(proto ? { proto } : {}), ...(host ? { host } : {}), ...(port != null ? { port } : {}), ...(filter ? { filter } : {}), seconds, packets, snaplen } };
  }
  if (!isHost(host)) return { error: t('Enter a host name or an IPv4 or IPv6 address.') };
  const source = String(form.source ?? '').trim();
  if (source && !isAddress(source) && !/^[A-Za-z0-9_.:-]{1,15}$/.test(source)) return { error: t('The source must be an address or an interface name.') };
  const args = { tool: form.tool, host };
  // The refusal of a numeric option outside its limits.
  const outside = (label, [lo, hi]) => t('{label} must be a whole number from {lo} to {hi}.', { label, lo, hi });
  // Validates one numeric option against LIMITS and stores it in `args`; returns an error message, or null when valid.
  const need = (field, label) => {
    const n = numberOf(form[field], field);
    if (n == null) return outside(label, LIMITS[field]);
    args[field] = n;
    return null;
  };
  let problem = null;
  if (form.tool === 'ping') {
    problem = need('count', t('The number of pings')) ?? need('size', t('The packet size'));
  } else if (form.tool === 'traceroute') {
    problem = need('hops', t('The maximum number of hops')) ?? need('probes', t('The number of probes'));
    if (form.method === 'icmp') args.method = 'icmp';
    if (form.resolve === '1') args.resolve = true;
    if (form.asn === '1') args.asn = true;
  } else if (form.tool === 'mtr') {
    problem = need('cycles', t('The number of rounds'));
    if (form.mtrMethod === 'udp' || form.mtrMethod === 'tcp') args.method = form.mtrMethod;
    // The port and the packet size are optional (empty: the tool's own default); the port needs UDP or TCP and TCP has no size.
    const optional = (field, label, used) => {
      const text = String(form[field] ?? '').trim();
      if (!used || text === '') return null;
      const [lo, hi] = LIMITS[field];
      if (!/^\d+$/.test(text) || +text < lo || +text > hi) return outside(label, LIMITS[field]);
      args[field === 'mtrPort' ? 'port' : 'size'] = +text;
      return null;
    };
    problem ??= optional('mtrPort', t('The port'), Boolean(args.method)) ?? optional('mtrSize', t('The packet size'), args.method !== 'tcp');
    if (form.resolve === '1') args.resolve = true;
    if (form.asn === '1') args.asn = true;
  } else if (form.tool === 'trace') {
    if (!DNS_TYPES.includes(form.type)) return { error: t('Choose a record type.') };
    args.type = form.type;
  } else if (form.tool === 'dns') {
    // One server is a plain lookup (the router's own resolver is the default, so "router" sends no server); two or more
    // are a comparison, which the plugin runs as its own tool.
    if (!DNS_TYPES.includes(form.type)) return { error: t('Choose a record type.') };
    args.type = form.type;
    const proto = String(form.dnsProto ?? '').trim();
    if (proto && proto !== 'udp') {
      if (!DNS_PROTOS.some(([p]) => p === proto)) return { error: t('Choose one of the DNS protocols.') };
      args.proto = proto;
    }
    const servers = [...(form.servers ?? [])];
    const extra = String(form.extraServer ?? '').trim();
    if (extra && !isHost(extra)) return { error: t('The extra DNS server must be a host name or an address.') };
    if (extra && !servers.includes(extra)) servers.push(extra);
    if (!servers.length) return { error: t('Choose at least one DNS server.') };
    if (servers.length > MAX_SERVERS) return { error: t('Choose at most {max} DNS servers.', { max: MAX_SERVERS }) };
    if (!servers.every(s => s === 'router' || isHost(s))) return { error: t('Every DNS server must be a host name or an address.') };
    if (servers.length > 1) {
      args.tool = 'compare';
      args.servers = servers;
    } else if (servers[0] !== 'router') {
      args.server = servers[0];
    }
  } else if (form.tool === 'tls') {
    problem = need('port', t('The port'));
    const sni = String(form.sni ?? '').trim();
    if (sni && (!isHost(sni) || isAddress(sni))) return { error: t('The server name must be a host name.') };
    if (sni) args.sni = sni;
    if (form.starttls) {
      if (!STARTTLS.includes(form.starttls)) return { error: t('Choose one of the STARTTLS protocols, or none.') };
      args.starttls = form.starttls;
    }
    const alpn = String(form.tlsAlpn ?? '').trim();
    if (alpn) {
      if (!TLS_ALPNS.some(([v]) => v === alpn)) return { error: t('Choose one of the ALPN options, or none.') };
      args.alpn = alpn;
    }
    const groups = String(form.tlsGroups ?? '').trim();
    if (groups) {
      if (!TLS_GROUP_PRESETS.some(([v]) => v === groups)) return { error: t('Choose one of the key-exchange group presets.') };
      args.groups = groups;
    }
  } else {
    return { error: t('Choose a tool.') };
  }
  if (problem) return { error: problem };
  if (['ping', 'traceroute', 'mtr', 'trace'].includes(form.tool) && (form.family === '4' || form.family === '6')) args.family = form.family;
  if (['ping', 'traceroute', 'mtr'].includes(form.tool) && source) args.source = source;
  return { args };
}

//#endregion

//#region Ping

// The largest reply sequence number taken into account: far above any count the plugin allows (a ping is at most 60), so that
// a bogus `seq=` in the output cannot make the latency chart draw millions of points.
const MAX_PING_SEQ = 1000;

// What a ping's output says: the target, each reply, an error line, the summary the tool prints at the end and
// figures derived from the replies (they are available while the ping still runs).
//   { target: { name, ip } | null, replies: [{ seq, ttl, rtt, from }], dups, error, summary: { sent, received, loss } | null,
//     stats: { min, avg, max, jitter } | null, sent, lost, lossPct }
// `sent` and `lost` come from the summary when the tool printed it, otherwise from the sequence numbers seen so far
// (busybox prints nothing for a lost packet, so a gap in the sequence is the only sign of it).
export function parsePing(text) {
  const out = { target: null, replies: [], dups: 0, error: null, summary: null, stats: null, sent: 0, lost: 0, lossPct: null };
  for (const line of String(text ?? '').split('\n')) {
    let m;
    if ((m = line.match(/^PING (\S+) \(([^)]+)\)/))) out.target = { name: m[1], ip: m[2] };
    else if ((m = line.match(/^(\d+) bytes from (\S+?):? seq=(\d+) ttl=(\d+) time=([\d.]+) ms(.*)$/))) {
      if (/DUP!/.test(m[6])) out.dups++;
      else if (+m[3] < MAX_PING_SEQ) out.replies.push({ seq: +m[3], ttl: +m[4], rtt: +m[5], from: m[2].replace(/:$/, '') });
    } else if ((m = line.match(/^(\d+) packets transmitted, (\d+) packets received.*?(\d+)% packet loss/))) out.summary = { sent: +m[1], received: +m[2], loss: +m[3] };
    else if (/^ping: /.test(line)) out.error = line.replace(/^ping: /, '').trim();
  }
  const rtts = out.replies.map(r => r.rtt);
  if (rtts.length) {
    const jitter = rtts.length > 1 ? rtts.slice(1).reduce((s, v, i) => s + Math.abs(v - rtts[i]), 0) / (rtts.length - 1) : 0;
    out.stats = { min: Math.min(...rtts), avg: rtts.reduce((s, v) => s + v, 0) / rtts.length, max: Math.max(...rtts), jitter };
  }
  if (out.summary) {
    out.sent = out.summary.sent;
    out.lost = out.summary.sent - out.summary.received;
    out.lossPct = out.summary.loss;
  } else if (out.replies.length) {
    out.sent = Math.max(...out.replies.map(r => r.seq)) + 1;
    out.lost = Math.max(0, out.sent - out.replies.length);
    out.lossPct = out.sent ? Math.round(out.lost / out.sent * 100) : null;
  }
  return out;
}

// The kind of verdict for a finished ping ('ok', 'lossy', 'down', 'error'), for the badge and the colors.
export function pingVerdict(p) {
  if (p.error && !p.replies.length) return 'error';
  if (!p.replies.length) return p.summary || p.sent ? 'down' : 'error';
  return p.lossPct > 0 ? 'lossy' : 'ok';
}

//#endregion

//#region Traceroute

// One traceroute line after its hop number: the probes in order. A probe is { addr, name, rtt, flags } or null for "*".
// The tool prints a router once per run of probes it answered: "address", or "name (address)" when it resolves names
// (and "address (address)" for a router with no reverse record, which means no name), then the round-trip time;
// "!H", "!N" and similar annotations follow a time.
function probesOf(rest) {
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const probes = [];
  let addr = null, name = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '*') { probes.push(null); continue; }
    if (t === 'ms') continue;
    if (/^!/.test(t)) { if (probes.at(-1)) probes.at(-1).flags.push(t); continue; }
    if (/^[\d.]+$/.test(t) && tokens[i + 1] === 'ms') { probes.push({ addr, name, rtt: +t, flags: [] }); continue; }
    const paren = t.match(/^\((.+)\)$/);
    if (paren) { name = addr && addr !== paren[1] ? addr : null; addr = paren[1]; continue; }
    addr = t;
    name = null;
  }
  return probes;
}

// What a traceroute's output says: the target, the hops so far and whether the destination answered.
//   { target: { name, ip } | null, maxHops, hops: [{ n, probes, addrs, routers: [{ addr, name }], rtts, avg, silent }],
//     reached, error }
export function parseTraceroute(text) {
  const out = { target: null, maxHops: null, hops: [], reached: false, error: null };
  for (const line of String(text ?? '').split('\n')) {
    let m;
    if ((m = line.match(/^traceroute to (\S+) \(([^)]+)\), (\d+) hops max/))) { out.target = { name: m[1], ip: m[2] }; out.maxHops = +m[3]; }
    else if ((m = line.match(/^\s*(\d+)\s+(.*)$/))) {
      const probes = probesOf(m[2]);
      const rtts = probes.filter(Boolean).map(p => p.rtt);
      const routers = [];
      for (const p of probes.filter(Boolean)) {
        const seen = routers.find(r => r.addr === p.addr);
        if (!seen) routers.push({ addr: p.addr, name: p.name });
        else if (!seen.name && p.name) seen.name = p.name;
      }
      out.hops.push({
        n: +m[1], probes, rtts, silent: !rtts.length, routers,
        addrs: routers.map(r => r.addr).filter(Boolean),
        avg: rtts.length ? rtts.reduce((s, v) => s + v, 0) / rtts.length : null,
      });
    } else if (/^traceroute: /.test(line)) out.error = line.replace(/^traceroute: /, '').trim();
  }
  out.reached = Boolean(out.target) && out.hops.some(h => h.addrs.includes(out.target.ip));
  return out;
}

//#endregion

//#region DNS

// What a DNS lookup's output says: 'ok' with the number of answers, 'nxdomain', 'servfail', 'refused', 'timeout' or
// 'empty' (a valid reply with no answer), with the name of the tool that printed it ('dig' and 'kdig' print a header,
// 'drill' likewise, busybox 'nslookup' prints answer lines).
export function parseDns(text) {
  const t = String(text ?? '');
  const out = { verdict: 'ok', answers: 0, server: null };
  const server = t.match(/^(?:Server:\s+(\S+)|;; SERVER: (\S+)|;; From (\S+?)@)/m);
  out.server = server ? server[1] ?? server[2] ?? server[3] : null;
  if (/NXDOMAIN/.test(t)) out.verdict = 'nxdomain';
  else if (/SERVFAIL/.test(t)) out.verdict = 'servfail';
  else if (/REFUSED/.test(t)) out.verdict = 'refused';
  else if (/timed out|no servers could be reached|connection timed out|;; No response|response timeout|failed to query/i.test(t)) out.verdict = 'timeout';
  const header = t.match(/ANSWER: (\d+)/);
  if (header) {
    out.answers = +header[1];
  } else {
    // busybox nslookup: the "Server:/Address:" block names the resolver; every later "Address:" line, and every
    // "<name> <type> = <data>" line (PTR, MX, TXT, NS, CNAME, SRV), is an answer.
    const body = t.replace(/^Server:.*\n(?:Address:.*\n)?/m, '');
    out.answers = (body.match(/^Address: /gm) ?? []).length + (body.match(/\s(?:name|text|nameserver|canonical name|service|mail exchanger)\s=\s/g) ?? []).length;
  }
  if (out.verdict === 'ok' && out.answers === 0 && /\S/.test(t)) out.verdict = 'empty';
  return out;
}

//#endregion

//#region Blocks

// Splits the output of a script job into its blocks: `### BEGIN <id> <uptime> <detail>` … `### END <exit> <uptime>`.
//   [{ id, detail, output, running, exit, secs }]
// A block with no END line is still running (`exit` and `secs` are null). Text outside any block is ignored.
export function parseBlocks(text) {
  const blocks = [];
  let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    let m;
    if ((m = line.match(/^### BEGIN (\S+) ([\d.]+)\s*(.*)$/))) {
      cur = { id: m[1], detail: m[3].trim(), output: [], running: true, exit: null, secs: null, t0: +m[2] };
      blocks.push(cur);
    } else if (cur && (m = line.match(/^### END (\d+) ([\d.]+)$/))) {
      cur.running = false;
      cur.exit = +m[1];
      cur.secs = Math.max(0, +m[2] - cur.t0);
      cur = null;
    } else if (cur) {
      cur.output.push(line);
    }
  }
  return blocks.map(({ t0, output, ...b }) => ({ ...b, output: output.join('\n').replace(/\n+$/, '') }));
}

// The lines of a script job's output that are not inside any block (the shell's own complaints, such as a syntax error in
// the script), with blank lines left out.
export function outsideBlocks(text) {
  const out = [];
  let inside = false;
  for (const line of String(text ?? '').split('\n')) {
    if (/^### BEGIN \S+ [\d.]+/.test(line)) inside = true;
    else if (inside && /^### END \d+ [\d.]+$/.test(line)) inside = false;
    else if (!inside && /\S/.test(line)) out.push(line.trim());
  }
  return out;
}

// What went wrong with a finished script job (the connectivity check, the comparison, the certificate check, the DNS trace
// or a traceroute with AS lookups) in words, or null: the shell's own complaint when the script could not run, or a note
// that nothing was produced. A job that was stopped or hit its time limit is not a failure of the script.
export function scriptProblem(job) {
  const script = ['check', 'compare', 'tls', 'trace', 'capture'].includes(job.tool) || (['traceroute', 'mtr'].includes(job.tool) && job.asn);
  if (job.running || job.stopped || job.timedOut || !script) return null;
  const stray = outsideBlocks(job.text);
  if (stray.length) return t('The job script could not run: {lines}', { lines: stray.slice(0, 3).join(' ') });
  if (!parseBlocks(job.text).length && !job.error) return t('The job produced no output.');
  return null;
}

//#endregion

//#region DNS comparison

// What one DNS reply says, whichever tool printed it (kdig, dig and drill print a header and an answer section, busybox
// nslookup prints "Address:" lines).
//   { verdict, answers: [{ name, ttl, type, data }], data: [sorted answer data], ms, ad }
// `verdict` is as in parseDns. `ms` is the query time the tool reports, or null; `ad` says the resolver validated the
// answer with DNSSEC.
export function dnsReply(text) {
  const t = String(text ?? '');
  const out = { ...parseDns(t), answers: [], ms: null, ad: false };
  let section = false;
  for (const line of t.split('\n')) {
    if (/^;; ANSWER SECTION/.test(line)) { section = true; continue; }
    if (section && !/\S/.test(line)) section = false;
    const m = section && line.match(/^(\S+)\s+(\d+)\s+IN\s+(\S+)\s+(.+?)\s*$/);
    if (m) out.answers.push({ name: m[1], ttl: +m[2], type: m[3], data: m[4] });
  }
  if (!out.answers.length && !/ANSWER:/.test(t)) {
    // busybox nslookup: the first "Address:" belongs to the server.
    const addrs = [...t.matchAll(/^Address:\s+(\S+)/gm)].map(x => x[1].replace(/#\d+$/, '')).slice(1);
    for (const data of addrs) out.answers.push({ name: null, ttl: null, type: null, data });
  }
  const flags = t.match(/;; flags:\s*([a-z ]*?)\s*;/i);
  out.ad = Boolean(flags && flags[1].split(/\s+/).includes('ad'));
  const ms = t.match(/;; From \S+ in ([\d.]+) ms/) ?? t.match(/;; Query time: (\d+) msec/);
  out.ms = ms ? +ms[1] : null;
  out.data = out.answers.map(a => a.data).sort();
  return out;
}

// The DNS comparison: one row per server in the order asked, and whether the servers agree.
//   { rows: [{ server, running, verdict, answers, data, ms, ad, secs, text }], agree, fastest, done }
// `agree` is true when every server that answered gave the same set of answers, false when two sets differ, and null
// when fewer than two servers answered. (A name behind a CDN can give each resolver a different, correct set.)
export function parseCompare(text, total = null) {
  const blocks = parseBlocks(text).filter(b => b.id === 'server');
  const rows = blocks.map(b => {
    if (b.running) return { server: b.detail, running: true, verdict: null, answers: [], data: [], ms: null, ad: false, secs: null, text: b.output };
    const r = dnsReply(b.output);
    return { server: b.detail, running: false, verdict: r.verdict, answers: r.answers, data: r.data, ms: r.ms ?? (r.verdict === 'timeout' ? null : Math.round(b.secs * 1000)), ad: r.ad, secs: b.secs, text: b.output };
  });
  const answered = rows.filter(r => r.verdict === 'ok');
  const sets = new Set(answered.map(r => r.data.join('|')));
  const timed = answered.filter(r => r.ms != null);
  return {
    rows,
    agree: answered.length < 2 ? null : sets.size === 1,
    fastest: timed.length > 1 ? timed.reduce((a, b) => (b.ms < a.ms ? b : a)).server : null,
    done: rows.length > 0 && rows.every(r => !r.running) && (total == null || rows.length >= total),
  };
}

//#endregion

//#region TLS certificate

// Month names as openssl prints them.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// A date as openssl prints it ("Sep  3 00:00:00 2025 GMT") as a time in milliseconds, or null when it is not one.
export function parseCertDate(text) {
  const m = String(text ?? '').trim().match(/^([A-Za-z]{3})\s+(\d{1,2})\s+(\d\d):(\d\d):(\d\d)\s+(\d{4})\s+GMT$/);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return month < 0 ? null : Date.UTC(+m[6], month, +m[2], +m[3], +m[4], +m[5]);
}

// Whether `name` is covered by one of the certificate names: an exact match, or a wildcard ("*.example.com") standing
// for exactly one label. Case does not matter.
export function nameMatches(name, names) {
  const n = String(name).toLowerCase();
  return names.some(entry => {
    const e = entry.toLowerCase();
    if (e === n) return true;
    const dot = n.indexOf('.');
    return e.startsWith('*.') && dot > 0 && e.slice(2) === n.slice(dot + 1);
  });
}

// What each openssl verification code means here, in the words of the page.
const VERIFY_TEXT = {
  9: 'The certificate is not valid yet. Its start date is still in the future, which is also what a router with a wrong clock sees.',
  10: 'The certificate has expired.',
  18: 'The certificate is self-signed: no authority vouches for it.',
  19: 'The chain ends in a self-signed certificate that the router does not trust.',
  20: 'The router does not know the issuer of this certificate. Either the server did not send its whole chain, or the router has no CA bundle (ca-bundle package).',
  21: 'The chain cannot be completed: the server probably did not send its intermediate certificate.',
  62: 'The certificate does not cover the name that was asked for.',
  64: 'The certificate does not cover the address that was asked for. If the server\'s certificate is for a name, enter that name as the server name to check it by name.',
};

// The short key description of an s_client "a:" line: "RSA 2048 bit", "EC prime256v1".
function keyOf(text) {
  const m = text.match(/PKEY:\s*([^,;]+),\s*\(?([^;)]+?)(?:\))?\s*(\(bit\))?\s*;/);
  if (!m) return null;
  return m[3] ? `${m[1]} ${m[2].trim()} bit` : `${m[1]} ${m[2].trim()}`;
}

// Signature algorithms that are post-quantum: ML-DSA (FIPS 204) and SLH-DSA (FIPS 205), and the names they had before.
const PQ_SIG_RE = /ML-?DSA|SLH-?DSA|Dilithium|SPHINCS/i;
// Whether an algorithm name, as OpenSSL prints it, is one of them; false for a missing name.
export const isPqSig = text => PQ_SIG_RE.test(String(text ?? ''));

// Readable name of an OpenSSL `-trace` group ("ecdh_x25519" -> "X25519", "ecdh_x448" -> "X448").
function normGroupName(group) {
  const g = String(group ?? '').trim();
  if (/^ecdh_x25519$/i.test(g)) return 'X25519';
  if (/^ecdh_x448$/i.test(g)) return 'X448';
  return g;
}

// Canonical lowercase key for matching an offered ClientHello group against s_client's negotiated group / Temp Key.
function groupKey(group) {
  const g = String(group ?? '').replace(/^ECDH,\s*/i, '').replace(/,\s*\d+\s*bits$/i, '').replace(/\s*\(P-\d+\)$/i, '').trim().toLowerCase();
  if (g === 'ecdh_x25519') return 'x25519';
  if (g === 'ecdh_x448') return 'x448';
  if (g === 'prime256v1' || g === 'p-256') return 'secp256r1';
  if (g === 'p-384') return 'secp384r1';
  if (g === 'p-521') return 'secp521r1';
  return g;
}

// Whether an offered ClientHello group (`a`) is the group the server picked (`b`).
export const sameGroup = (a, b) => Boolean(a && b) && groupKey(a) === groupKey(b);

// Whether an offered ClientHello version ("TLS 1.3") matches s_client's negotiated protocol ("TLSv1.3").
export const sameTlsVersion = (offeredVer, protocol) => Boolean(offeredVer && protocol)
  && String(offeredVer).replace(/\s+/g, '').replace(/^TLS/, 'TLSv').toLowerCase() === String(protocol).replace(/\s+/g, '').toLowerCase();

// The kind of a key exchange group as s_client names it: 'hybrid' (ML-KEM, FIPS 203, combined with X25519 or a NIST curve:
// X25519MLKEM768), 'pure' (ML-KEM alone), 'draft' (X25519Kyber768Draft00, the pre-standard form) or 'classical'.
export function kexKind(group) {
  if (/Kyber/i.test(group)) return 'draft';
  if (!/ML-?KEM/i.test(group)) return 'classical';
  return /^ML-?KEM\d+$/i.test(group) ? 'pure' : 'hybrid';
}

// Whether the session protects against a quantum computer, from the key exchange (the part that matters for traffic recorded
// today and decrypted later): 'hybrid', 'pure', 'draft', or for a classical one why: 'legacy' (TLS 1.2 or older has no
// post-quantum key exchange), 'no' (the router offered ML-KEM and the server did not take it), 'not-offered' (the ClientHello
// intentionally offered classical groups only), 'untested' (the router's OpenSSL is older than 3.5 and cannot offer it) or
// 'unknown' (the router's version was not read). null without a handshake.
function pqState(t) {
  if (!t.cipher || !t.protocol) return null;
  const kind = t.group ? kexKind(t.group) : 'classical';
  if (kind !== 'classical') return kind;
  if (/^(SSL|TLSv1(\.[0-2])?$)/.test(t.protocol)) return 'legacy';
  if (t.offered?.groups?.length) {
    return t.offered.groups.some(g => kexKind(g) !== 'classical') ? 'no' : 'not-offered';
  }
  return t.client == null ? 'unknown' : t.client.pq ? 'no' : 'untested';
}

// What a certificate check's output says: the connection, what ClientHello offered, what the server picked, the chain and findings.
//   { running, error, address, protocol, cipher, group, sigtype, alpn, helloRetry, offered, client, pq, verify, chain, gaps, findings, level }
export function parseTls(text, ctx = {}, now = Date.now()) {
  const block = parseBlocks(text).find(b => b.id === 'tls');
  const out = {
    running: !block || block.running, error: null, address: null, protocol: null, cipher: null, group: null, sigtype: null,
    alpn: null, helloRetry: false, offered: null, client: null, pq: null, verify: null, chain: [], gaps: [], findings: [], level: 'ok',
  };
  if (!block) return out;
  const lines = block.output.split('\n');
  let section = '';
  let cert = null, pem = null, extra = null, field = '', offered = null;
  const detail = new Map();
  const splitPipe = v => v.split('|').map(x => x.trim()).filter(Boolean);
  for (const line of lines) {
    let m;
    if ((m = line.match(/^Connecting to (\S+)/))) out.address = m[1];
    else if ((m = line.match(/^Client:\s*OpenSSL (\d+)\.(\d+)[^\n]*$/))) out.client = { text: m[0].slice(8), pq: +m[1] > 3 || (+m[1] === 3 && +m[2] >= 5) };
    if (/^Certificate chain/.test(line)) { section = 'chain'; continue; }
    if (/^### OFFERED\s*$/.test(line)) {
      section = 'offered';
      offered = { versions: [], groups: [], keyShares: [], ciphers: [], pickedCipher: null, sigalgs: [], alpn: [] };
      continue;
    }
    if (/^### CERT (\d+)/.test(line)) { section = 'cert'; extra = {}; detail.set(+line.match(/(\d+)/)[1], extra); field = ''; continue; }
    if (section === 'offered') {
      if ((m = line.match(/^versions:\s*(.+)$/))) { offered.versions = splitPipe(m[1]); continue; }
      if ((m = line.match(/^groups:\s*(.+)$/))) { offered.groups = splitPipe(m[1]).map(normGroupName); continue; }
      if ((m = line.match(/^key_shares:\s*(.+)$/))) { offered.keyShares = splitPipe(m[1]).map(normGroupName); continue; }
      if ((m = line.match(/^ciphers:\s*(.+)$/))) { offered.ciphers = splitPipe(m[1]); continue; }
      if ((m = line.match(/^picked_cipher:\s*(\S+)$/))) { offered.pickedCipher = m[1]; continue; }
      if ((m = line.match(/^sigalgs:\s*(.+)$/))) { offered.sigalgs = splitPipe(m[1]); continue; }
      if ((m = line.match(/^alpn:\s*(.+)$/))) { offered.alpn = splitPipe(m[1]); continue; }
      if (/^hrr:\s*1\b/.test(line)) { out.helloRetry = true; continue; }
      section = '';
    }
    if (section === 'chain') {
      if ((m = line.match(/^\s*(\d+) s:(.*)$/))) { cert = { n: +m[1], subject: m[2].trim(), issuer: '', key: null, bits: null, sigalg: null, notBefore: null, notAfter: null, pem: '' }; out.chain.push(cert); pem = null; }
      else if (cert && (m = line.match(/^\s+i:(.*)$/))) cert.issuer = m[1].trim();
      else if (cert && (m = line.match(/^\s+a:(.*)$/))) {
        cert.key = keyOf(m[1]);
        const bits = m[1].match(/(\d+) \(bit\)/);
        cert.bits = bits ? +bits[1] : null;
        cert.sigalg = (m[1].match(/sigalg:\s*(\S+)/) ?? [])[1] ?? null;
        cert.pqSignature = PQ_SIG_RE.test(m[1]);
      } else if (cert && (m = line.match(/^\s+v:NotBefore:\s*(.*?);\s*NotAfter:\s*(.*)$/))) {
        cert.notBefore = parseCertDate(m[1]);
        cert.notAfter = parseCertDate(m[2]);
      } else if (cert && /^-----BEGIN CERTIFICATE-----/.test(line)) { pem = [line]; }
      else if (pem) { pem.push(line); if (/^-----END CERTIFICATE-----/.test(line)) { cert.pem = pem.join('\n'); pem = null; } }
      else if (/^---/.test(line)) section = '';
      continue;
    }
    if (section === 'cert') {
      if ((m = line.match(/^serial=(\S+)/))) extra.serial = m[1];
      else if ((m = line.match(/^sha256 Fingerprint=(\S+)/i))) extra.sha256 = m[1];
      else if (/^X509v3 Subject Alternative Name/.test(line)) field = 'sans';
      else if (/^X509v3 Basic Constraints/.test(line)) field = 'ca';
      else if (field === 'sans' && /^\s+\S/.test(line)) extra.sans = [...(extra.sans ?? []), ...line.split(',').map(s => s.trim()).filter(Boolean)];
      else if (field === 'ca' && (m = line.match(/CA:(TRUE|FALSE)/))) extra.ca = m[1] === 'TRUE';
      continue;
    }
    if ((m = line.match(/^Protocol:\s*(\S+)/))) out.protocol = m[1];
    else if ((m = line.match(/Cipher is (\S+)/)) && m[1] !== '(NONE)') out.cipher = m[1];
    else if ((m = line.match(/^Negotiated TLS1\.3 group:\s*(\S+)/)) && m[1] !== '<NULL>') out.group = m[1];
    else if ((m = line.match(/^(?:Server|Peer) Temp Key:\s*(.*)$/))) out.group = m[1].trim();
    else if ((m = line.match(/^Peer signature type:\s*(\S+)/))) out.sigtype = m[1];
    else if ((m = line.match(/^ALPN protocol:\s*(\S+)/))) out.alpn = m[1];
    else if ((m = line.match(/^\s*Verify return code:\s*(\d+) \((.*)\)/))) out.verify = { code: +m[1], text: m[2] };
  }
  if (offered && (offered.ciphers.length || offered.groups.length)) out.offered = offered;
  for (const c of out.chain) {
    const d = detail.get(c.n + 1) ?? {};
    Object.assign(c, { serial: d.serial ?? null, sha256: d.sha256 ?? null, sans: d.sans ?? [], ca: d.ca ?? null });
    c.selfSigned = c.subject === c.issuer;
    c.daysLeft = c.notAfter == null ? null : Math.floor((c.notAfter - now) / 86400000);
    c.role = c.n === 0 ? t('Server certificate') : c.selfSigned ? t('Root') : t('Intermediate');
  }
  // The chain as the server sent it, judged on its own: each certificate should have been issued by the next one. The
  // router's CA store plays no part here (s_client lists the certificates received, not the ones it verified).
  out.gaps = out.chain.flatMap((c, i) => (i + 1 < out.chain.length && c.issuer !== out.chain[i + 1].subject ? [i] : []));
  if (!out.chain.length && !block.running) {
    out.error = connectionError(block.output, ctx);
    out.verify = null;
    out.findings = [{ level: 'bad', text: out.error }];
  } else if (!block.running) {
    out.pq = pqState(out);
    out.findings = findingsOf(out, ctx, now);
  }
  // The post-quantum findings say how well the session is protected for the future; they do not make the connection a failure.
  const judged = out.findings.filter(f => !f.pq);
  out.level = judged.some(f => f.level === 'bad') ? 'bad' : judged.some(f => f.level === 'warn') ? 'warn' : 'ok';
  return out;
}

// s_client's wording of a refused connection and of a name that does not resolve (musl prints "Name does not resolve" or
// "Try again", glibc "Name or service not known" or "Temporary failure in name resolution").
const REFUSED_RE = /errno=111|Connection refused/;
const UNRESOLVED_RE = /Name does not resolve|Name or service not known|getaddrinfo|Temporary failure in name resolution|bad address|Try again/i;

// Why no certificate came back, in words: the refusal, the timeout, the unknown name or a server that hung up.
function connectionError(output, ctx) {
  const target = ctx.target ?? t('the server');
  if (REFUSED_RE.test(output)) return t('{target} refused the connection. Nothing is listening on that port.', { target });
  if (/errno=110|errno=113|timed out|Operation timed out/i.test(output)) return t('{target} did not answer in time.', { target });
  if (UNRESOLVED_RE.test(output)) return t('The name {name} could not be resolved.', { name: ctx.name ?? target });
  if (/errno=104|no peer certificate/.test(output)) return t('{target} closed the connection during the handshake without sending a certificate. A server that picks its certificate by name often does this when it does not know the name asked for.', { target });
  return t('No certificate was received from {target}.', { target });
}

// What the certificates the server sent say about the chain itself, whatever the router's CA store would add: a lone
// certificate without its issuer, a gap or a wrong order, or a chain in order. Each finding has `chain: true`.
function chainFindings(tls, leaf) {
  const sent = tls.chain.length;
  const last = tls.chain[sent - 1];
  const trusted = tls.verify?.code === 0;
  if (tls.gaps.length) {
    const i = tls.gaps[0];
    return [{ level: 'warn', chain: true, text: t('The chain the server sent is incomplete or out of order: certificate {i} was issued by {issuer}, but the next certificate it sent is {subject}.', { i, issuer: tls.chain[i].issuer, subject: tls.chain[i + 1].subject }) + (trusted ? ` ${t('The router only trusts it because its own CA store fills the gap.')}` : '') }];
  }
  if (sent === 1 && !leaf.selfSigned)
    return [{ level: 'warn', chain: true, text: t('The server sent only its own certificate, without the certificate of its issuer ({issuer}). A client that does not already have that issuer cannot verify it.', { issuer: leaf.issuer }) + (trusted ? ` ${t('The router only trusts it because its own CA store holds that issuer.')}` : '') }];
  if (sent > 1 && last.selfSigned)
    return [{ level: 'ok', chain: true, text: t('The server sent {n} certificates in order, up to the root {subject}.', { n: sent, subject: last.subject }) }];
  if (sent > 1 && tls.verify?.code !== 20 && tls.verify?.code !== 21)
    return [{ level: 'ok', chain: true, text: t('The server sent {n} certificates in order, ending with {subject}; the root that issued it is not part of the chain, as usual.', { n: sent, subject: last.subject }) }];
  return [];
}

// What the chain and the session mean: the trust verdict, the name, the dates, weak algorithms and old protocols.
function findingsOf(tls, ctx, now) {
  const f = [];
  const leaf = tls.chain[0];
  if (!leaf) return f;
  const name = ctx.name ?? null;
  const names = leaf.sans.length ? leaf.sans.map(s => s.replace(/^(DNS|IP Address):/i, '').trim()) : [(leaf.subject.match(/CN\s*=\s*([^,]+)/) ?? [])[1]?.trim()].filter(Boolean);
  const namesKnown = leaf.sans.length > 0;
  // Without the names list (the connectivity check does not read it) openssl's own verdict on the name stands in.
  const covered = name == null ? null : namesKnown ? nameMatches(name, names) : tls.verify ? !(tls.verify.code === 62 || tls.verify.code === 64) : null;
  if (tls.verify) {
    if (tls.verify.code === 0) f.push({ level: 'ok', text: t('The chain is trusted: it leads to a certificate authority in the router\'s store.') });
    else if (!(tls.verify.code === 62 || tls.verify.code === 64) || covered !== false) {
      // An expiry the dates below already report is not said twice.
      if (!(tls.verify.code === 10 && leaf.daysLeft != null && leaf.daysLeft < 0)) f.push({ level: 'bad', text: VERIFY_TEXT[tls.verify.code] ? t(VERIFY_TEXT[tls.verify.code]) : t('The certificate is not trusted: {text}.', { text: tls.verify.text }) });
    }
  }
  f.push(...chainFindings(tls, leaf));
  if (covered === true) f.push({ level: 'ok', text: t('The certificate covers {name}.', { name }) });
  else if (covered === false) f.push({ level: 'bad', text: t('The certificate does not cover {name}. It is valid for {names}.', { name, names: names.join(', ') || t('no name') }) });
  if (leaf.notBefore != null && leaf.notBefore > now) f.push({ level: 'bad', text: t('The certificate is not valid until {date}.', { date: new Date(leaf.notBefore).toISOString().slice(0, 10) }) });
  else if (leaf.daysLeft != null && leaf.daysLeft < 0) f.push({ level: 'bad', text: tn('The certificate expired {n} day ago.', 'The certificate expired {n} days ago.', -leaf.daysLeft) });
  else if (leaf.daysLeft != null && leaf.daysLeft <= 14) f.push({ level: 'warn', text: tn('The certificate expires in {n} day.', 'The certificate expires in {n} days.', leaf.daysLeft) });
  else if (leaf.daysLeft != null) f.push({ level: 'ok', text: t('The certificate is valid for {days} more days.', { days: leaf.daysLeft }) });
  for (const c of tls.chain) {
    if (c.bits != null && /^RSA/.test(c.key ?? '') && c.bits < 2048) f.push({ level: 'warn', text: t('Certificate {n} has a weak {bits} bit RSA key.', { n: c.n, bits: c.bits }) });
    if (/sha1|md5/i.test(c.sigalg ?? '') && !c.selfSigned) f.push({ level: 'warn', text: t('Certificate {n} is signed with {alg}, which is no longer considered safe.', { n: c.n, alg: c.sigalg }) });
  }
  if (tls.protocol && /^(SSL|TLSv1(\.[01])?$)/.test(tls.protocol)) f.push({ level: 'warn', text: t('The server negotiated {protocol}, which is older than TLS 1.2.', { protocol: tls.protocol }) });
  f.push(...pqFindings(tls));
  return f;
}

// What the session means against a quantum computer (NIST FIPS 203 ML-KEM for key exchange, FIPS 204 ML-DSA and FIPS 205
// SLH-DSA for signatures). The key exchange decides whether traffic recorded today can be read later; signatures only
// have to hold while the connection is made, so classical ones are noted, not warned about. Each finding has `pq: true`.
function pqFindings(tls) {
  const f = [];
  const group = tls.group?.replace(/,\s*\d+ bits$/, '') ?? t('a classical key exchange');
  const offeredPq = tls.offered?.groups?.filter(g => kexKind(g) !== 'classical') ?? [];
  const offeredNames = offeredPq.length ? `${offeredPq.join(', ')} (ML-KEM, NIST FIPS 203)` : 'X25519MLKEM768 (ML-KEM, NIST FIPS 203)';
  const say = (level, text) => f.push({ level, pq: true, text });
  if (tls.pq === 'hybrid') say('ok', t('Post-quantum key exchange: {group} combines a classical algorithm with ML-KEM (NIST FIPS 203), so recorded traffic stays confidential even if a quantum computer is built later.', { group: tls.group }));
  else if (tls.pq === 'pure') say('ok', t('Post-quantum key exchange: {group} uses ML-KEM (NIST FIPS 203), so recorded traffic stays confidential even if a quantum computer is built later.', { group: tls.group }));
  else if (tls.pq === 'draft') say('warn', t('The key exchange {group} is post-quantum, but it is the draft that ML-KEM (NIST FIPS 203) replaced. The server should move to X25519MLKEM768.', { group: tls.group }));
  else if (tls.pq === 'legacy') say('warn', t('No post-quantum key exchange: {protocol} cannot use ML-KEM, which needs TLS 1.3. Traffic recorded today could be decrypted by a future quantum computer.', { protocol: tls.protocol }));
  else if (tls.pq === 'no') say('warn', t('No post-quantum key exchange: the router offered {offered} and the server chose {group}. Traffic recorded today could be decrypted by a future quantum computer.', { offered: offeredNames, group }));
  else if (tls.pq === 'not-offered') say('info', t('The key exchange is classical ({group}): this check offered classical groups only, so post-quantum support was not requested.', { group }));
  else if (tls.pq === 'untested') say('info', t('The key exchange is classical ({group}). The router\'s {client} cannot offer post-quantum key exchange (ML-KEM needs OpenSSL 3.5), so this does not show whether the server supports it.', { group, client: tls.client.text }));
  else if (tls.pq === 'unknown') say('info', t('The key exchange is classical ({group}). Whether the router offered a post-quantum one could not be told.', { group }));
  if (tls.helloRetry) say('info', t('The server sent a HelloRetryRequest because {group} was not among the initial key shares ({shares}), adding one extra round trip.', { group, shares: tls.offered?.keyShares?.join(', ') || t('none') }));
  const pqSignature = tls.chain.some(c => c.pqSignature) || PQ_SIG_RE.test(tls.sigtype ?? '');
  if (pqSignature) say('ok', t('The certificates or the handshake use a post-quantum signature (ML-DSA or SLH-DSA, NIST FIPS 204 and 205).'));
  else if (tls.pq) say('info', t('The certificate chain and the handshake are signed with classical algorithms ({algorithms}). Post-quantum signatures are not in common use yet; they matter once a quantum computer can forge a signature while the connection is made.', { algorithms: [tls.chain[0]?.key, tls.sigtype].filter(Boolean).join(', ') || t('RSA or elliptic curve') }));
  return f;
}

//#endregion

//#region Connectivity check

// The checks in the order they run: [id, title].
export const CHECK_STEPS = [
  ['route', 'Default route'], ['gateway', 'Next hop'], ['internet', 'Internet (IPv4)'], ['dns_router', 'DNS through the router'],
  ['dns_public', 'DNS through a public resolver'], ['ipv6', 'Internet (IPv6)'], ['dns6', 'DNS (IPv6 records)'], ['tls', 'Secure connection (TLS)'],
];

// The summary of a ping block: { ok, partial, lossPct, avg, p } with `ok` when every ping was answered.
function pingOf(block) {
  const p = parsePing(block.output);
  return { p, ok: p.replies.length > 0 && p.lossPct === 0, partial: p.replies.length > 0 && p.lossPct > 0, avg: p.stats?.avg ?? null };
}

// How the connection of the check's last step went, from the s_client block: 'refused', 'timeout', 'name' (could not be
// resolved), 'plain' (the TCP connection was made but the service does not speak TLS: a reply that is not a TLS record, or
// silence until the time ran out, without a certificate) or 'tls' (everything else, including a TLS server that refused the
// handshake). s_client prints `CONNECTED(` once the TCP connection is made.
export function portOutcome(block) {
  const o = block.output;
  if (REFUSED_RE.test(o)) return 'refused';
  if (/errno=110|errno=113|Operation timed out/i.test(o) || (block.exit === 124 && !/^CONNECTED\(/m.test(o))) return 'timeout';
  if (UNRESOLVED_RE.test(o)) return 'name';
  if (/^CONNECTED\(/m.test(o) && !/^Certificate chain|-----BEGIN CERTIFICATE-----/m.test(o)) {
    if (/wrong version number|packet length too long|unknown protocol|record layer failure|http request/i.test(o)) return 'plain';
    if (block.exit === 124 && !/alert/i.test(o)) return 'plain';
  }
  return 'tls';
}

// The connectivity check: the steps with their state and the verdict.
//   { steps: [{ id, title, state: 'pending' | 'running' | 'ok' | 'warn' | 'bad' | 'skip', text, output, tls? }], verdict, done }
// `verdict` is { level, text, notes: [text] } once the check is far enough to tell, otherwise null. `running` says whether
// the job is still going (a missing block is then pending rather than skipped). `now` is the time for the certificate.
export function parseCheck(text, running, ctx = {}, now = Date.now()) {
  const blocks = parseBlocks(text);
  // All blocks with the given id (a step can have several, such as one per public address).
  const of = id => blocks.filter(b => b.id === id);
  // The first block with the given id, or null.
  const first = id => of(id)[0] ?? null;
  const steps = CHECK_STEPS.map(([id, title]) => ({ id, title: t(title), state: running ? 'pending' : 'skip', text: '', output: '' }));
  // A port other than 443 turns the last step into "Connection to host:port": a TLS service is judged as usual, a service that
  // does not speak TLS is a plain TCP connection that works, and a refusal or silence is a failure of its own.
  const port = ctx.port && ctx.port !== 443 ? ctx.port : null;
  const target = port ? `${ctx.name}:${port}` : ctx.name;
  if (ctx.source) steps.find(s => s.id === 'route').title = t('Route on {iface}', { iface: ctx.source });
  if (port) steps.find(s => s.id === 'tls').title = t('Connection to {target}', { target });
  let plain = false;
  // The step with the given id.
  const step = id => steps.find(s => s.id === id);
  // Records the outcome of a step: its state, message and the output of the blocks it was judged from.
  const set = (id, state, msg, blocksUsed = []) => {
    const s = step(id);
    s.state = state;
    s.text = msg;
    s.output = blocksUsed.map(b => b.output).join('\n');
  };
  // Marks `id` as running when one of its blocks (named `from`, the step id by default) has no END line yet.
  const busy = (id, from = id) => { const bs = of(from); if (bs.some(b => b.running)) { step(id).state = 'running'; step(id).output = bs.map(b => b.output).join('\n'); return true; } return false; };

  // Default route
  const r4 = first('route4');
  const via = r4?.output.match(/^default(?: via (\S+))? dev (\S+)/m);
  if (r4 && !r4.running) set('route', via ? 'ok' : 'bad', via ? (via[1] ? t('via {gateway} on {iface}', { gateway: via[1], iface: via[2] }) : t('on {iface}', { iface: via[2] })) : ctx.source ? t('Interface {iface} has no IPv4 route to the internet.', { iface: ctx.source }) : t('The router has no default IPv4 route, so it does not know where to send internet traffic.'), [r4]);

  // Next hop
  const gw = first('gateway');
  const gwAddr = gw?.detail.split(/\s+/)[0] ?? '';
  if (gw && gw.running) busy('gateway');
  else if (gw) {
    if (!gwAddr) set('gateway', 'skip', t('No next hop address could be found.'), [gw]);
    else {
      const g = pingOf(gw);
      set('gateway', g.ok ? 'ok' : g.partial ? 'warn' : 'bad', g.ok ? t('{addr} answers ({time})', { addr: gwAddr, time: fmtMs(g.avg) }) : g.partial ? t('{addr} loses some pings', { addr: gwAddr }) : t('{addr} does not answer', { addr: gwAddr }), [gw]);
    }
  }

  // Internet over IPv4: two public addresses, so that one unreachable service does not decide it.
  const inet = of('internet4');
  if (inet.some(b => b.running)) busy('internet', 'internet4');
  else if (inet.length >= 2) {
    const res = inet.map(b => [b.detail, pingOf(b)]);
    const up = res.filter(([, g]) => g.ok || g.partial);
    const both = list => list.reduce((a, b) => t('{a} and {b}', { a, b }));
    let msg;
    if (up.length) {
      const list = both(up.map(([a, g]) => `${a} (${fmtMs(g.avg)})`));
      msg = tn('{list} answers', '{list} answer', up.length, { list });
      if (up.length < res.length) msg = t('{answering}; {silent} does not', { answering: msg, silent: both(res.filter(([, g]) => !g.ok && !g.partial).map(([a]) => a)) });
    } else {
      const [first, ...others] = res.map(([a]) => a);
      msg = t('Neither {a} nor {b} answers.', { a: first, b: others.join(' nor ') });
    }
    set('internet', up.length === res.length && res.every(([, g]) => g.ok) ? 'ok' : up.length ? 'warn' : 'bad', msg, inet);
  }

  // DNS through the router and through a public resolver
  for (const [id, label] of [['dns_router', 'The router\'s resolver'], ['dns_public', 'The public resolver 1.1.1.1']]) {
    const b = first(id);
    if (!b) continue;
    if (b.running) { busy(id); continue; }
    const r = dnsReply(b.output);
    const resolver = t(label);
    const vars = { resolver, time: r.ms != null ? fmtMs(r.ms) : null };
    const count = r.answers.length;
    const msg = {
      ok: () => (r.ms != null ? tn('{resolver} answers with {n} address in {time}', '{resolver} answers with {n} addresses in {time}', count, vars)
        : tn('{resolver} answers with {n} address', '{resolver} answers with {n} addresses', count, vars)),
      empty: () => t('{resolver} answers, but with no address', vars),
      nxdomain: () => t('{resolver} says the name does not exist', vars),
      servfail: () => t('{resolver} fails (SERVFAIL)', vars),
      refused: () => t('{resolver} refuses the query', vars),
      timeout: () => t('{resolver} does not answer', vars),
    }[r.verdict]();
    set(id, r.verdict === 'ok' ? 'ok' : r.verdict === 'empty' ? 'warn' : 'bad', msg, [b]);
  }

  // IPv6: no default route means IPv6 is simply not in use, which is not a fault.
  const r6 = first('route6');
  const i6 = first('internet6');
  if (r6 && !r6.running && !/^default/m.test(r6.output)) set('ipv6', 'skip', t('No IPv6 default route: IPv6 is not in use on this router.'), [r6]);
  else if (i6 && i6.running) busy('ipv6', 'internet6');
  else if (i6) {
    const g = pingOf(i6);
    set('ipv6', g.ok ? 'ok' : g.partial ? 'warn' : 'bad', g.ok ? t('{addr} answers ({time})', { addr: i6.detail, time: fmtMs(g.avg) }) : g.partial ? t('{addr} loses some pings', { addr: i6.detail }) : t('{addr} does not answer over IPv6', { addr: i6.detail }), [i6]);
  }
  const d6 = first('dns6');
  if (d6 && d6.running) busy('dns6');
  else if (d6) {
    const r = dnsReply(d6.output);
    set('dns6', r.verdict === 'ok' ? 'ok' : 'warn', r.verdict === 'ok' ? tn('{n} IPv6 address found', '{n} IPv6 addresses found', r.answers.length) : r.verdict === 'empty' ? t('The name has no IPv6 address.') : t('The lookup for IPv6 addresses failed.'), [d6]);
  }

  // TLS
  const tlsBlock = first('tls');
  let tls = null;
  let portFailed = false;
  if (tlsBlock && tlsBlock.running) busy('tls');
  else if (tlsBlock) {
    const outcome = port ? portOutcome(tlsBlock) : 'tls';
    if (outcome === 'tls') {
      tls = parseTls(text, { name: ctx.name, target }, now);
      const leaf = tls.chain[0];
      const bad = tls.findings.find(x => x.level === 'bad') ?? tls.findings.find(x => x.level === 'warn' && x.chain);
      set('tls', tls.error ? 'bad' : tls.level, tls.error ?? (bad ? bad.text : leaf ? t('{protocol} · certificate for {name} is trusted, {days} days left', { protocol: tls.protocol ?? 'TLS', name: ctx.name ?? t('the server'), days: leaf.daysLeft }) : t('No certificate was received.')), [tlsBlock]);
      step('tls').tls = tls;
    } else if (outcome === 'plain') {
      plain = true;
      set('tls', 'ok', t('{target} accepts connections. It does not speak TLS, so it is a plain TCP service.', { target }), [tlsBlock]);
    } else {
      portFailed = true;
      set('tls', 'bad', outcome === 'refused' ? t('{target} refused the connection. Nothing is listening on that port, or a firewall rejects it.', { target })
        : outcome === 'timeout' ? t('{target} did not answer in time. The service may be down, or a firewall drops the traffic.', { target })
          : t('The name {name} could not be resolved.', { name: ctx.name }), [tlsBlock]);
    }
  }

  // The state of a step once it has been judged.
  const state = id => step(id).state;
  const notes = [];
  if (state('ipv6') === 'bad') notes.push(t('IPv4 works, but IPv6 does not: the router has an IPv6 default route that does not lead anywhere. Applications that prefer IPv6 can be slow.'));
  let verdict = null;
  const anyPending = steps.some(s => s.state === 'pending' || s.state === 'running');
  if (state('route') === 'bad') verdict = { level: 'bad', text: ctx.source ? t('Interface {iface} has no IPv4 route to the internet. Check that {iface} is up and has an address or tunnel peer.', { iface: ctx.source }) : t('The router has no default route, so it cannot reach the internet. Check that the WAN interface is up and has an address.') };
  else if (state('internet') === 'bad' && state('gateway') === 'bad') verdict = { level: 'bad', text: t('The next hop {addr} does not answer. The link to the provider (the modem, the cable or the PPP session) is the first thing to check.', { addr: gwAddr }) };
  else if (state('internet') === 'bad') verdict = { level: 'bad', text: state('gateway') === 'ok' ? t('The next hop answers, but nothing on the internet does. The provider may have an outage, or a firewall or routing rule is blocking the traffic.') : t('Nothing on the internet does. The provider may have an outage, or a firewall or routing rule is blocking the traffic.') };
  else if (state('dns_router') === 'bad' && state('dns_public') === 'ok') verdict = { level: 'bad', text: t('The internet works, but the router\'s DNS resolver fails while a public one answers. Check the resolver on the router (Unbound or dnsmasq) and the servers it asks.') };
  else if (state('dns_router') === 'bad' && state('dns_public') === 'bad' && state('internet') === 'ok') verdict = { level: 'bad', text: t('The internet works, but no name can be looked up through either the router or a public resolver. DNS traffic (port 53) may be blocked.') };
  else if (portFailed) verdict = { level: 'bad', text: t('The router reaches the internet and resolves names, but {problem}', { problem: step('tls').text }) };
  else if (tls && (tls.error || tls.level === 'bad')) {
    const code = tls.verify?.code;
    verdict = { level: 'warn', text: (code === 9 || code === 10) ? t('Connections work, but the certificate looks out of date: this often means the router\'s clock is wrong. Check the time on the System page.') : tls.error ? t('Connections work, but the secure connection test failed.') : t('Connections and names work, but the certificate of the test server is not trusted. The router may be missing its CA bundle, or something on the path is intercepting TLS.') };
  } else if (!anyPending && steps.every(s => s.state === 'ok' || s.state === 'skip')) verdict = { level: 'ok', text: plain ? t('Everything works: the router reaches the internet, resolves names and connects to {target}.', { target }) : t('Everything works: the router reaches the internet, resolves names and makes secure connections.') };
  else if (!anyPending) verdict = { level: 'warn', text: t('The router is online, with some warnings in the steps above.') };
  return { steps, verdict: verdict ? { ...verdict, notes } : null, done: !anyPending && !running };
}

//#endregion

//#region Job state

// How a finished job ended, as text for the status line: { kind: 'ok' | 'stopped' | 'limit' | 'failed', text }.
// `limit` is the number of seconds the tool was allowed to run. An iperf3 server is meant to run until its time is up (the
// timeout ends it with code 124) or until the user stops it (it then exits with 0, so the page's own note of the Stop is used).
export function endOf(job, limit) {
  if (job.error) return { kind: 'failed', text: t('Failed') };
  if (job.stopped || job.stopRequested) return { kind: 'stopped', text: t('Stopped') };
  if (job.timedOut) return job.tool === 'iperf' ? { kind: 'ok', text: t('Time is up') } : { kind: 'limit', text: t('Stopped at the {limit} second limit', { limit }) };
  if (job.exit === 0 || job.exit === 1) return { kind: 'ok', text: t('Finished') };
  return { kind: 'failed', text: job.exit == null ? t('Ended') : t('Failed (exit code {code})', { code: job.exit }) };
}

// A time in milliseconds, with the precision that suits its size ("0.12 ms", "4.3 ms", "120 ms").
export function fmtMs(n) {
  if (n == null) return '–';
  return `${n < 10 ? n.toFixed(n < 1 ? 2 : 1) : Math.round(n)} ms`;
}

//#endregion

//#region Plain-text reports

// The fixed-width tag of a state or level in the plain-text reports.
const STATE_TAG = { ok: 'OK  ', warn: 'WARN', bad: 'FAIL', skip: 'SKIP', running: 'RUN ', pending: 'WAIT', info: 'INFO' };

// Plain-text summary of a connectivity check for a ticket or chat.
export function checkReport({ host, port, source, command, when, check }) {
  let target = `${host}${port && port !== 443 ? `:${port}` : ''}`;
  if (source) target = t('{target} via {iface}', { target, iface: source });
  const out = [t('Connectivity check ({target})', { target }), command, when].filter(Boolean);
  if (check.verdict) {
    out.push('', t('Verdict [{level}]: {text}', { level: (STATE_TAG[check.verdict.level] ?? 'INFO').trim(), text: check.verdict.text }));
    for (const n of check.verdict.notes ?? []) out.push(t('Note: {note}', { note: n }));
  }
  out.push('');
  const width = Math.max(...check.steps.map(s => s.title.length));
  for (const s of check.steps) {
    out.push(`[${STATE_TAG[s.state] ?? '    '}] ${s.title.padEnd(width)}  ${s.text || '–'}`);
  }
  return out.join('\n');
}

// Plain-text summary of a TLS certificate check (session, ClientHello offers vs picked, chain and findings, without PEM blobs).
export function tlsReport({ host, port, sni, command, when, tls }) {
  const target = `${host}${port ? `:${port}` : ''}${sni && sni !== host ? ` (SNI ${sni})` : ''}`;
  const out = [t('TLS certificate check for {target}', { target }), command, when].filter(Boolean);
  out.push('');
  // A labelled line, the value in a column of its own.
  const row = (label, width, value) => `${label.padEnd(width - 1)} ${value}`;
  if (tls.error) out.push(t('Error: {error}', { error: tls.error }));
  if (tls.address || tls.protocol || tls.cipher) {
    const parts = [tls.protocol, tls.cipher, tls.group, tls.sigtype, tls.alpn && `ALPN ${tls.alpn}`].filter(Boolean);
    if (tls.address) out.push(row(t('Server:'), 10, tls.address));
    if (parts.length) out.push(row(t('Session:'), 10, parts.join(' · ')));
  }
  if (tls.verify) out.push(row(t('Verify:'), 10, t('code {code} ({text})', { code: tls.verify.code, text: tls.verify.text })));
  if (tls.offered) {
    const o = tls.offered;
    const offered = (label, value) => out.push(`  ${row(label, 12, value)}`);
    const none = t('none');
    const more = n => t('(+{n} more)', { n });
    out.push('', t('Handshake negotiation (offered -> picked):'));
    if (o.versions.length) offered(t('Versions:'), `${o.versions.join(', ')} -> ${tls.protocol ?? none}`);
    if (o.groups.length) offered(t('Groups:'), `${o.groups.join(', ')}${o.keyShares.length ? ` (key_share: ${o.keyShares.join(', ')})` : ''}${tls.helloRetry ? ' [HRR]' : ''} -> ${tls.group ?? none}`);
    if (o.ciphers.length) offered(t('Ciphers:'), `${o.ciphers.slice(0, 6).join(', ')}${o.ciphers.length > 6 ? ` ${more(o.ciphers.length - 6)}` : ''} -> ${tls.cipher ?? o.pickedCipher ?? none}`);
    if (o.sigalgs.length) offered(t('Signatures:'), `${o.sigalgs.slice(0, 8).join(', ')}${o.sigalgs.length > 8 ? ` ${more(o.sigalgs.length - 8)}` : ''} -> ${tls.sigtype ?? none}`);
    if (o.alpn.length || tls.alpn) offered('ALPN:', `${o.alpn.join(', ') || none} -> ${tls.alpn ?? none}`);
  }
  if (tls.chain.length) {
    out.push('', t('Certificate chain:'));
    for (const c of tls.chain) {
      const exp = c.notAfter != null ? new Date(c.notAfter).toISOString().slice(0, 10) : null;
      const days = c.daysLeft != null ? ` (${c.daysLeft < 0 ? t('expired {n}d ago', { n: -c.daysLeft }) : t('{n}d left', { n: c.daysLeft })})` : '';
      const meta = [c.key, exp ? `${t('until {date}', { date: exp })}${days}` : null].filter(Boolean).join(', ');
      out.push(`  #${c.n} ${c.subject || t('(no subject)')} <- ${c.issuer || t('(no issuer)')}${meta ? ` [${meta}]` : ''}`);
    }
  }
  if (tls.findings.length) {
    out.push('', t('Findings:'));
    for (const f of tls.findings) out.push(`  [${STATE_TAG[f.level] ?? 'INFO'}] ${f.text}`);
  }
  return out.join('\n');
}

// "Time" as a duration (a response time): the shared key "Time" means the time of day in other places.
export const durationLabel = () => t('Time{span}', { span: '' });

// Plain-text summary of a multi-server DNS comparison.
export function compareReport({ host, type, proto, command, when, cmp }) {
  const query = `${host} ${type ?? 'A'}${proto && proto !== 'udp' ? ` (${proto.toUpperCase()})` : ''}`;
  const out = [t('DNS comparison for {query}', { query }), command, when].filter(Boolean);
  out.push('');
  const fastest = cmp.fastest ? ` ${t('(fastest: {server})', { server: cmp.fastest })}` : '';
  if (cmp.agree === true) out.push(`${t('Summary: All answering servers returned the same records')}${fastest}.`);
  else if (cmp.agree === false) out.push(`${t('Summary: Servers returned different answers')}${fastest}.`);
  const head = [t('Server'), t('Status'), durationLabel(), 'DNSSEC', t('Answers')];
  const rows = cmp.rows.map(r => [
    r.server === 'router' ? 'router (127.0.0.1)' : r.server,
    r.running ? t('running') : (r.verdict ?? '-').toUpperCase(),
    r.ms != null ? fmtMs(r.ms) : '-',
    r.ad ? 'AD' : '-',
    r.data.length ? r.data.join(', ') : '-',
  ]);
  const widths = head.map((c, i) => Math.max(c.length, ...rows.map(r => r[i].length)));
  const line = cells => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  out.push('', line(head), ...rows.map(line));
  return out.join('\n');
}

//#endregion
