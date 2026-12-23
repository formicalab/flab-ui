// Browser test of the Toolbox page. A real browser opens the deployed UI; the flab.diag calls (status, start, read,
// stop) are answered by a small scripted job engine built from the real tool output in samples.mjs and
// samples-tools.mjs, so every tool can be driven through running, finishing, failing, stopping and a refused start
// WITHOUT running anything on a router. Everything else (login, system board) goes to the real router; the page only
// reads.
// Usage: node live.mjs   (env: FLAB_SID, FLAB_ACLS, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { DRILL, KDIG, KDIG_NX, NSLOOKUP, PING_DOWN, PING_LOSSY, PING_OK, PING_V6, PING_BAD, TRACE, TRACE6, TRACE6_NAMES, TRACE_NAMES } from './samples.mjs';
import { CHECK_OK, COMPARE, COMPARE_NX, TLS_EXAMPLE, TLS_EXPIRED, TLS_GAP, TLS_LEAFONLY, TLS_REFUSED, TLS_RESET, TLS_SELFSIGNED } from './samples-tools.mjs';

const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;
const acls = JSON.parse(process.env.FLAB_ACLS);
const shots = process.env.FLAB_SHOTS;
// A deep copy of `o`, so each scenario can mutate its own state.
const clone = o => JSON.parse(JSON.stringify(o));
// The real capture fixtures/`f` (output of the tools on the router), with LF line endings.
const fx = f => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', f), 'utf8').replace(/\r/g, '');

let failed = 0;
// Records one assertion: prints PASS/FAIL with the message (plus `extra` diagnostics on failure) and counts failures.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };
const j = JSON.stringify;

//#region The mock router
const HOSTS = [{ mac: '34:c6:dd:35:4d:db', name: 'H7c', ip: '192.168.1.7', dev: 'br-lan', reserved: true }, { mac: 'dc:cd:2f:a8:b1:7a', name: 'Epson', ip: '192.168.1.21', reserved: true }, { mac: 'a4:5e:60:00:00:01', name: 'Tablet', ip: '192.168.1.50', dev: 'br-lan' }, { mac: '02:11:22:33:44:55' }];
const LIMITS = { ping: 25, traceroute: 60, dns: 15, tls: 25, compare: 60, check: 75, trace: 60, mtr: 15 };
const IPERF_ADDRESSES = [{ iface: 'lan', device: 'br-lan', ip: '192.168.1.1', family: 4, zone: 'lan', input: 'ACCEPT' }, { iface: 'lan6', device: 'br-lan', ip: '2001:db8:1::1', family: 6, zone: 'lan', input: 'ACCEPT' }, { iface: 'wan', device: 'wan', ip: '203.0.113.9', family: 4, zone: 'wan', input: 'REJECT' }];
// The mock `status` reply: available tools, limits, devices, and hosts, reflecting the current `mock` switches.
const STATUS = () => ({ generated: 1, tools: { ping: true, traceroute: true, nslookup: true, dig: false, kdig: mock.kdig, drill: true, openssl: mock.openssl, mtr: mock.mtr, iperf3: mock.iperf3 }, dns_tool: mock.dnsTool, dns_protos: mock.dnsTool === 'nslookup' ? ['udp'] : mock.kdig ? ['udp', 'tcp', 'tls', 'quic'] : ['udp', 'tcp'], asn: true, types: ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'PTR', 'SRV', 'CAA'], devices: ['br-lan', 'lo', 'wan'], limits: LIMITS, max_pings: 60, mtr_cycles: [3, 60, 10], starttls: ['smtp', 'imap', 'pop3', 'ftp'], tls_pq: true, upstream: ['2a01:8d0:601:5002:91:80:35:166', '1.1.1.1'], check_host: 'example.com', capture: mock.capture ? { seconds: [10, 30, 60, 120, 300], packets: [100, 500, 2000, 10000, 20000], snaplen: [96, 256, 1514], protos: ['tcp', 'udp', 'icmp', 'icmp6', 'arp'], shown: 1000, tmp_free_kb: 488000 } : null, wol: mock.wol, hosts: mock.noHosts ? [] : HOSTS, iperf: mock.iperf3 ? { minutes: [1, 2, 5, 15, 30], port: 5201, min_port: 1024, addresses: IPERF_ADDRESSES, exposed: mock.exposed ? ['wan'] : [] } : null });

// A block of the connectivity check's output with its body replaced (the END line keeps the given exit code).
function swapBlock(text, id, body, exit = 1) {
  return text.replace(new RegExp(`(### BEGIN ${id} [^\\n]*\\n)[\\s\\S]*?(\\n### END )\\d+`), (m, a, b) => `${a}${body}\n${b}${exit}`);
}
const DNS_TIMEOUT = ';; WARNING: response timeout for 127.0.0.1@53(UDP)\n;; ERROR: failed to query server 127.0.0.1@53(UDP)\n';
// The check when the router's resolver is broken but a public one works, and when the link to the provider is dead.
const CHECK_DNSFAIL = swapBlock(CHECK_OK, 'dns_router', DNS_TIMEOUT);
const DEAD = '--- x ping statistics ---\n2 packets transmitted, 0 packets received, 100% packet loss\n';
const CHECK_NOLINK = ['gateway'].reduce((t, id) => swapBlock(t, id, DEAD), CHECK_OK).replace(/(### BEGIN internet4 [^\n]*\n)[\s\S]*?(\n### END )\d+/g, (m, a, b) => `${a}${DEAD}\n${b}1`);

// The filter of a capture request as the plugin joins it: the protocol, the address and the port, and the advanced expression in brackets.
const capFilter = a => [a.proto, a.host && `host ${a.host}`, a.port && `port ${a.port}`, a.filter && (a.proto || a.host || a.port ? `(${a.filter})` : a.filter)].filter(Boolean).join(' and ');
// A capture as the plugin prints it: the packets, the count of those left out, and tcpdump's summary.
const CAPTURE_SAMPLE = `### BEGIN capture 100.00 br-lan tcp and host 192.168.1.50 and port 443
1794843326.000000 IP 192.168.1.50.54321 > 93.184.216.34.443: Flags [S], seq 1, win 64240, options [mss 1460,sackOK,TS val 1 ecr 0,nop,wscale 7], length 0
1794843326.020000 IP 93.184.216.34.443 > 192.168.1.50.54321: Flags [S.], seq 10, ack 2, win 65535, length 0
1794843326.020100 IP 192.168.1.50.54321 > 93.184.216.34.443: Flags [.], ack 1, win 502, length 0
1794843326.030000 IP 192.168.1.50.54321 > 93.184.216.34.443: Flags [P.], seq 1:518, ack 1, win 502, length 517
1794843326.500000 IP 192.168.1.50.54400 > 10.0.0.5.22: Flags [R.], seq 1, ack 1, win 0, length 0
1794843326.600000 IP 192.168.1.50.5353 > 224.0.0.251.5353: 0 PTR (QM)? _services._dns-sd._udp.local. (46)
1794843326.700000 IP 192.168.1.50.40000 > 192.168.1.1.53: 12345+ A? example.com. (29)
1794843326.800000 IP 192.168.1.1 > 192.168.1.50: ICMP echo reply, id 1, seq 1, length 64
1794843326.900000 IP6 fe80::1 > ff02::1: ICMP6, router advertisement, length 56
1794843327.000000 ARP, Request who-has 192.168.1.1 tell 192.168.1.50, length 28
1794843327.100000 wan In IP 1.2.3.4.51820 > 5.6.7.8.51820: UDP, length 148
1794843327.300000 IP6 2001:db8::1.443 > 2001:db8::2.51234: Flags [S.], seq 5, ack 1, win 65535, length 0
### MORE 12

### END 0 110.00
### BEGIN stats 110.01 
tcpdump: listening on br-lan, link-type EN10MB (Ethernet), snapshot length 96 bytes
24 packets captured
30 packets received by filter
0 packets dropped by kernel

### END 0 110.02
`;
// The bytes the mock's `download` returns, in two pieces: a recognizable pattern, so the page's assembly can be checked.
const PCAP_BYTES = Buffer.from(Array.from({ length: 200 }, (_, i) => (i * 7) % 251));

// The text of a sample revealed in `steps` cumulative pieces (a job that prints as it goes), at line boundaries.
function reveal(text, steps) {
  const lines = text.split('\n');
  const body = lines.slice(0, -1);
  const per = Math.max(1, Math.ceil(body.length / steps));
  const pieces = [];
  for (let n = per; n < body.length; n += per) pieces.push(body.slice(0, n).join('\n') + '\n');
  pieces.push(text);
  return pieces;
}

// The scripted job for a start request: { chunks (cumulative output per read), exit, endless }.
function script(a) {
  const h = a.host;
  if (a.tool === 'check') {
    if (h === 'broken.example.com') return { chunks: ['job.sh: line 37: syntax error: unexpected end of file (expecting "fi")\n'], exit: 2 };
    if (h === 'dnsfail.example.com') return { chunks: reveal(CHECK_DNSFAIL, 3), exit: 0 };
    if (h === 'nolink.example.com') return { chunks: reveal(CHECK_NOLINK, 3), exit: 0 };
    // The last step against another port: closed, a service that is not TLS, or TLS (the healthy sample).
    if (a.port === 25) return { chunks: reveal(swapBlock(CHECK_OK, 'tls', 'Connecting to 93.184.216.34\nconnect:errno=111'), 3), exit: 0 };
    if (a.port === 22) return { chunks: reveal(swapBlock(CHECK_OK, 'tls', 'Connecting to 93.184.216.34\nCONNECTED(00000003)\n40F7:error:0A00010B:SSL routines:tls_validate_record_header:wrong version number:ssl/record/methods/tlsany_meth.c:77:\n---\nno peer certificate available\n---'), 3), exit: 0 };
    return { chunks: reveal(CHECK_OK, 8), exit: 0 };
  }
  if (a.tool === 'compare') return { chunks: reveal(h === 'nx.example' ? COMPARE_NX : COMPARE, 4), exit: 0 };
  // A capture that ends by itself, or (the longest duration) one that keeps running until it is stopped, as a real one does.
  if (a.tool === 'capture') {
    if (a.seconds === 300) return { chunks: reveal(CAPTURE_SAMPLE, 4), hold: true, capture: true };
    return { chunks: reveal(CAPTURE_SAMPLE, 5), exit: 0 };
  }
  if (a.tool === 'tls') {
    const base = { 'expired.example': TLS_EXPIRED, 'self-signed.example': TLS_SELFSIGNED, 'leaf-only.example': TLS_LEAFONLY, 'gap.example': TLS_GAP, 'reset.example': TLS_RESET, 'closed.example': TLS_REFUSED }[h] ?? TLS_EXAMPLE;
    const groups = a.groups === 'classical' ? 'ecdh_x25519|secp256r1|secp384r1' : a.groups === 'pq' ? 'X25519MLKEM768|SecP256r1MLKEM768|SecP384r1MLKEM1024|MLKEM768|ecdh_x25519|secp256r1' : 'X25519MLKEM768|ecdh_x25519|secp256r1|ecdh_x448|secp384r1|secp521r1|ffdhe2048|ffdhe3072';
    const offered = `### OFFERED\nversions: TLS 1.3|TLS 1.2\ngroups: ${groups}\nkey_shares: X25519MLKEM768|ecdh_x25519\nciphers: TLS_AES_256_GCM_SHA384|TLS_CHACHA20_POLY1305_SHA256|TLS_AES_128_GCM_SHA256|TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384|TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384|TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256\nsigalgs: mldsa65|mldsa87|mldsa44|ecdsa_secp256r1_sha256|ecdsa_secp384r1_sha384|ed25519|rsa_pss_rsae_sha256|rsa_pkcs1_sha256\n${a.alpn ? `alpn: ${a.alpn.replace(/,/g, '|')}\n` : ''}`;
    let sample = base.includes('### CERT 1') ? base.replace('### CERT 1', `${offered}### CERT 1`) : base;
    if (a.alpn) sample = sample.replace('No ALPN negotiated', `ALPN protocol: ${a.alpn.split(',')[0]}`);
    return { chunks: reveal(sample, 3), exit: 0 };
  }
  if (a.tool === 'ping') {
    if (h === 'slow.example') return { endless: true, header: `PING slow.example (10.1.1.1): 56 data bytes\n`, line: i => `64 bytes from 10.1.1.1: seq=${i} ttl=58 time=${(4 + i % 3).toFixed(3)} ms\n` };
    if (h === '192.0.2.77') return { chunks: [PING_DOWN], exit: 1 };
    if (h === 'no-such-host.invalid') return { chunks: [PING_BAD], exit: 1 };
    if (h === 'lossy.example') return { chunks: reveal(PING_LOSSY, 3), exit: 0 };
    if (h === '2606:4700:4700::1111') return { chunks: reveal(PING_V6, 2), exit: 0 };
    return { chunks: reveal(PING_OK, 4), exit: 0 };
  }
  if (a.tool === 'traceroute') {
    // With the AS lookups on (the default) the job is a script; the plain samples are wrapped in the one block it starts with.
    const wrap = t => a.asn ? `### BEGIN trace 1.0 \n${t}\n### END 0 2.0\n` : t;
    if (h === 'asn.example') return { chunks: reveal(fx('traceroute-asn.txt'), 5), exit: 0 };
    if (h === 'asn-net.example') return { chunks: reveal(fx('traceroute-asn-timeout.txt'), 4), exit: 0 };
    if (h === 'unreached.example') return { chunks: reveal(wrap(TRACE.split('\n').slice(0, 6).join('\n') + '\n'), 3), exit: 0 };
    if (h === 'v6.example') return { chunks: reveal(wrap(a.resolve ? TRACE6_NAMES : TRACE6), 3), exit: 0 };
    return { chunks: reveal(wrap(a.resolve ? TRACE_NAMES : TRACE), 4), exit: 0 };
  }
  if (a.tool === 'mtr') {
    // With the AS lookups on (the default) the job is a script: the run in one block, then the lookups of the routers that
    // answered (the same path as the traceroute fixture's).
    const asnTail = fx('traceroute-asn.txt').slice(fx('traceroute-asn.txt').indexOf('### BEGIN asn'));
    const run = fx('mtr.txt') + (a.resolve ? 'd 0 gw.example.net\nd 6 one.one.one.one\n' : '');
    return { chunks: reveal(a.asn ? `### BEGIN mtr 1.0 \n${run}\n### END 0 2.0\n${asnTail}` : run, 5), exit: 0 };
  }
  if (a.tool === 'trace') {
    const sample = { 'www.ibm.com': 'trace-ibm.txt', 'www.github.com': 'trace-github.txt', 'nope-flab-test.example.com': 'trace-nxdomain.txt' }[h] ?? (a.family === '6' ? 'trace-v6.txt' : 'trace-example.txt');
    return { chunks: reveal(fx(sample), 6), exit: 0 };
  }
  if (a.tool === 'iperf') {
    // One minute: the server runs out of time after the tests; otherwise it keeps listening until it is stopped.
    return a.minutes === 1 ? { chunks: reveal(fx('iperf-tests.txt'), 4), exit: 124, timedOut: true } : { chunks: reveal(fx('iperf-tests.txt'), 5), hold: true, exit: 0 };
  }
  if (h === 'no-such-host.invalid') return { chunks: [KDIG_NX], exit: 0 };
  if (mock.dnsTool === 'nslookup') return { chunks: [NSLOOKUP], exit: 0 };
  return { chunks: [a.type === 'MX' ? DRILL : KDIG], exit: 0 };
}

const mock = { dnsTool: 'kdig', kdig: true, mtr: true, iperf3: true, capture: true, exposed: false, openssl: true, wol: 'etherwake', noHosts: false, wakes: [], jobs: new Map(), starts: [], stops: [], downloads: [], reads: 0, next: 1, writes: [] };

// The text of an endless job after its current read: the header and one line per read.
function textOf(job) {
  return job.script.header + Array.from({ length: Math.max(0, job.pos) }, (_, i) => job.script.line(i)).join('');
}

// The JSON-RPC answer for a request the mock handles, or null to let it through to the real router.
function answer(body) {
  const [, obj, method, args] = body.params;
  // A successful JSON-RPC reply carrying `data`.
  const ok = data => ({ jsonrpc: '2.0', id: body.id, result: [0, data] });
  if (obj === 'uci' && ['set', 'add', 'delete', 'apply', 'commit'].includes(method)) { mock.writes.push(`${obj}.${method}`); return { jsonrpc: '2.0', id: body.id, result: [6] }; }
  if (obj === 'flab.diag') {
    if (method === 'status') return ok(STATUS());
    if (method === 'start') {
      mock.starts.push(args);
      if (args.host === 'refused.example') return ok({ ok: false, error: '3 diagnostics are already running. Stop one or wait for it to end.' });
      const id = String(mock.next++).padStart(12, '0');
      const cmd = {
        ping: () => `ping -c ${args.count} -W 2 -w 20 -s ${args.size} ${args.host}`,
        traceroute: () => `traceroute ${args.resolve ? '' : '-n '}-w 2 -q ${args.probes} -m ${args.hops} ${args.host}`,
        dns: () => `${mock.dnsTool} ${args.host} ${args.type}`,
        compare: () => `${mock.dnsTool} ${args.host} ${args.type} @${args.servers.join(' @')}`,
        tls: () => `openssl s_client -connect ${args.host}:${args.port}${args.starttls ? ` -starttls ${args.starttls}` : ''}${args.alpn ? ` -alpn ${args.alpn}` : ''}${args.groups ? ` -groups ${args.groups}` : ''}`,
        check: () => `connectivity check (${args.host ?? 'example.com'}${args.port ? `:${args.port}` : ''})`,
        mtr: () => ['mtr --raw', ...(args.resolve ? [] : ['-n']), `-c ${args.cycles} -i 1 -G 2`, ...(args.family ? [`-${args.family}`] : []), ...(args.method ? [{ udp: '-u', tcp: '-T' }[args.method]] : []), ...(args.port ? [`-P ${args.port}`] : []), ...(args.size ? [`-s ${args.size}`] : []), ...(args.source ? [`${/^[\d.]+$|:/.test(args.source) ? '-a' : '-I'} ${args.source}`] : []), args.host].join(' ') + (args.asn ? ' (with AS lookups)' : ''),
        trace: () => `DNS trace ${args.host} ${args.type ?? 'A'}`,
        iperf: () => `iperf3 -s -p ${args.port ?? 5201}${args.bind ? ` -B ${args.bind}` : ''} (stops after ${args.minutes} minute${args.minutes === 1 ? '' : 's'})`,
        capture: () => `tcpdump -i ${args.iface}${capFilter(args) ? ` ${capFilter(args)}` : ''} (${args.seconds} s, up to ${args.packets} packets, ${args.snaplen} bytes each)`,
      }[args.tool]();
      const s = script(args);
      mock.jobs.set(id, { id, args, script: s, pos: 0, reads: 0, stopped: false });
      return ok({ ok: true, id, tool: args.tool, command: cmd, limit: args.tool === 'iperf' ? args.minutes * 60 : args.tool === 'capture' ? args.seconds + 20 : LIMITS[args.tool], dns_tool: args.tool === 'dns' ? mock.dnsTool : null, started: 1 });
    }
    if (method === 'download') {
      mock.downloads.push(args);
      const from = args.from ?? 0, piece = PCAP_BYTES.subarray(from, from + 100);
      return ok({ ok: true, id: args.id, from, size: PCAP_BYTES.length, length: piece.length, data: piece.toString('base64'), done: from + piece.length >= PCAP_BYTES.length, running: false });
    }
    if (method === 'read') {
      mock.reads++;
      const job = mock.jobs.get(args.id);
      if (!job) return ok({ ok: false, error: 'There is no such job.' });
      job.reads++;
      // A finite script shows its pieces one per read, the first read showing the first piece; an endless one
      // (a ping that never ends on its own) gains a line per read.
      let text, running;
      if (job.script.endless) {
        if (!job.stopped) job.pos++;
        text = textOf(job);
        running = !job.stopped;
      } else {
        const last = job.script.chunks.length - 1;
        const cur = job.pos;
        text = job.stopped && job.script.capture ? job.script.chunks[last] : job.script.chunks[cur];
        running = !job.stopped && (cur < last || job.script.hold === true);
        if (!job.stopped && cur < last) job.pos++;
      }
      const timedOut = !running && !job.stopped && job.script.timedOut === true;
      return ok({ ok: true, id: job.id, running, exit: running ? null : job.stopped ? (job.script.hold && !job.script.capture ? 0 : 143) : job.script.exit, size: text.length, text: text.slice(args.from ?? 0), truncated: false, timed_out: timedOut, stopped: job.stopped && (!job.script.hold || job.script.capture === true) });
    }
    if (method === 'wake') {
      mock.wakes.push(args);
      if (args.mac === '02:00:00:00:00:99') return ok({ ok: false, error: 'The interface must be a network device of this router.' });
      const iface = args.iface ?? (args.mac === '34:c6:dd:35:4d:db' ? 'br-lan' : 'br-lan');
      return ok({ ok: true, mac: args.mac, iface, method: mock.wol, command: mock.wol === 'etherwake' ? `etherwake -i ${iface} ${args.mac}` : `UDP broadcast to 255.255.255.255:9 on ${iface} (socat)`, output: '', sent: 1 });
    }
    if (method === 'stop') {
      mock.stops.push(args.id);
      const job = mock.jobs.get(args.id);
      if (job) job.stopped = true;
      return ok({ ok: true, id: args.id, running: false });
    }
  }
  return null;
}
//#endregion

// Whole waits: several checks are that the page reads nothing during one.
const browser = await launchBrowser({ idle: false });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light' });
// Certificates are judged by the date: it is held at the day the samples were captured so "days left" does not drift.
await ctx.clock.setFixedTime('2026-11-12T08:00:00Z');
const errors = [];
await ctx.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  const reply = body ? answer(body) : null;
  return reply ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(reply) }) : route.continue();
});
// Opens a page with a session in sessionStorage, the way a real sign-in leaves the tab.
const open = async granted => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.addInitScript(([id, a]) => { sessionStorage.setItem('sid', id); sessionStorage.setItem('acls', JSON.stringify(a)); }, [sid, granted ?? acls]);
  await p.goto(`${baseUrl}#toolbox`);
  await p.waitForSelector('.rt-diag', { timeout: 20000 });
  return p;
};
let page = await open();

// Helpers.
const tool = name => page.locator('.rt-seg .seg-tab', { has: page.locator('.rt-tool-name', { hasText: name }) });
// The names of the tools the list offers, in order.
const toolNames = () => page.locator('.rt-seg .rt-tool-name').allInnerTexts();
// The target host input.
const host = () => page.locator('.rt-host input');
// The form field (diagnostic options or DNS servers) labeled `label`.
const fieldOf = label => page.locator(`.rt-diagform label:has(span:text-is("${label}")), .rt-servers label:has(span:text-is("${label}"))`);
// Chooses the DNS tab's method ('dns' asks servers, 'trace' traces from the root); routers without kdig have no such choice.
const routeMethod = v => dnsMethod(v);
const dnsMethod = async v => { const sel = fieldOf('Method').locator('select'); if (await sel.count()) await sel.selectOption(v); };
// The Run button.
const runBtn = () => page.locator('.rt-diag button:has-text("Run")');
// The Stop button.
const stopBtn = () => page.locator('.rt-diag button:has-text("Stop")');
// The run state badge text, whitespace collapsed.
const badgeText = () => page.locator('.rt-state').innerText().then(t => t.replace(/\s+/g, ' ').trim());
// The text of the result area, whitespace collapsed.
const resultText = () => page.locator('.rt-result-slot').innerText().then(t => t.replace(/\s+/g, ' '));
// The value of the summary stat labeled `label`.
const stat = label => page.locator(`.rt-stat:has(.l:text-is("${label}")) .v`).innerText();
// Waits until the run state badge shows an end state (or `text`).
const waitDone = (text = /Finished|Stopped|Failed|Ended|limit/) => page.locator('.rt-state .badge', { hasText: text }).waitFor({ timeout: 20000 });
// Saves a full-page screenshot named after `label`, only when a screenshot directory is configured.
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `diag-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// Runs `tool` against `h` with the form's defaults and waits for the end.
const runFor = async (t, h, wait = true) => {
  await tool(t).click();
  await host().fill(h);
  await runBtn().click();
  if (wait) await waitDone();
};

console.log('== the page and the form ==');
check(await page.getByRole('heading', { level: 2, name: 'Toolbox' }).count() === 1, 'the Toolbox is its own page');
check((await toolNames()).join() === 'Connectivity check,Ping,Traceroute / MTR,DNS,TLS certificate,Packet capture,iperf3 server,Wake-on-LAN', 'the Toolbox offers the connectivity check, ping, one traceroute / MTR tab (a single pass or repeated rounds), one DNS tab (a lookup, also for comparing servers, or a trace), the certificate check and Wake-on-LAN');
check(await tool('Connectivity check').getAttribute('class').then(c => c.includes('active')) && await runBtn().isEnabled() && await page.locator('.rt-result-slot > *').count() === 0, 'the page opens on the connectivity check, and nothing is shown before the first run');
await tool('Traceroute').click();
check(await tool('Traceroute').getAttribute('class').then(c => c.includes('active')) && await fieldOf('Method').locator('select').inputValue() === 'mtr' && await host().inputValue() === '' && await fieldOf('Rounds').locator('input').inputValue() === '10' && await runBtn().isEnabled(), 'the Traceroute / MTR tab opens on MTR, with its defaults');
await tool('Ping').click();
check(await tool('Ping').getAttribute('class').then(c => c.includes('active')) && await host().inputValue() === '' && await fieldOf('Pings').locator('input').inputValue() === '4' && await fieldOf('Size (bytes)').locator('input').inputValue() === '56' && await runBtn().isEnabled() && await page.locator('.rt-result-slot > *').count() === 0, 'ping has its defaults');
check((await fieldOf('From').locator('option').evaluateAll(o => o.map(x => x.value))).join() === ',br-lan,lo,wan' && await fieldOf('From').locator('select').inputValue() === '', 'the router\'s interfaces are offered as sources in a dropdown, automatic being the default');
await shot('empty');
check((await page.locator('.rt-seg .list-group-header').evaluateAll(e => e.map(x => x.textContent))).join() === 'Reachability,Names and certificates,Traffic,Wake' && (await page.locator('.rt-seg').evaluate(l => { const n = []; for (const c of l.children) { if (c.classList.contains('list-group-header')) n.push(0); else n[n.length - 1]++; } return n.join(); })) === '3,2,2,1', 'the tools are in four groups: reachability, names and certificates, traffic and Wake-on-LAN');
check(await page.locator('#rt-host-list option').count() > 0 && await host().getAttribute('list') === 'rt-host-list', 'the host box suggests the clients the router knows');
await host().fill('9.9.9.9'); await fieldOf('Pings').locator('input').fill('7');
await tool('TLS certificate').click();
check(await host().inputValue() === '9.9.9.9', 'a tool seen for the first time starts from the current host');
await host().fill('two.example');
await tool('Ping').click();
check(await host().inputValue() === '9.9.9.9' && await fieldOf('Pings').locator('input').inputValue() === '7', 'going back to a tool brings its form back as it was left');
await tool('TLS certificate').click();
check(await host().inputValue() === 'two.example', 'and so does the other one');
const noHelp = [];
for (const name of ['Connectivity check', 'Ping', 'Traceroute / MTR', 'DNS', 'TLS certificate', 'Packet capture', 'iperf3 server', 'Wake-on-LAN']) {
  await tool(name).click();
  if (await page.locator('.rt-about:visible').count() !== 1) noHelp.push(name);
}
check(noHelp.length === 0, 'every tool says what it is for, in plain sight (no fold)', noHelp.join());
await tool('Ping').click();
await host().fill(''); await fieldOf('Pings').locator('input').fill('4');

console.log('\n== the form refuses bad input before asking the router ==');
await runBtn().click();
check(/Enter a host name or an IPv4 or IPv6 address/.test(await page.locator('.rt-error').innerText()) && mock.starts.length === 0, 'an empty host is refused in the form');
for (const bad of ['a b', '-c1', '1.1.1.1; reboot', '$(id)']) {
  await host().fill(bad); await runBtn().click();
  if (!/Enter a host name/.test(await page.locator('.rt-error').innerText())) check(false, `"${bad}" is refused`);
}
check(mock.starts.length === 0, 'hosts with spaces, a leading "-" or shell characters never reach the router');
await host().fill('1.1.1.1');
await fieldOf('Pings').locator('input').fill('61'); await runBtn().click();
check(/number of pings must be a whole number from 1 to 60/.test(await page.locator('.rt-error').innerText()) && mock.starts.length === 0, 'a number outside its limits is refused with the limits named');
await fieldOf('Pings').locator('input').fill('4');

console.log('\n== a ping, live ==');
await runBtn().click();
const seen = [];
for (let i = 0; i < 60; i++) {
  seen.push({ running: await page.locator('.rt-running').count() > 0, received: await page.locator('.rt-stat:has(.l:text-is("Received")) .v').count() ? await stat('Received') : null });
  if (await page.locator('.rt-state .badge').count()) break;
  await page.waitForTimeout(120);
}
await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'ping', host: '1.1.1.1', count: 4, size: 56 }), 'the request carries the tool, the host, the count and the size', j(mock.starts.at(-1)));
check(seen.some(s => s.running && /^[1-3]$/.test(s.received ?? '')) && await page.locator('.rt-running').count() === 0, 'the figures update while the ping runs (a running state with some of the replies), and it ends', j(seen.filter((s, i, a) => i === 0 || s.received !== a[i - 1].received)));
check(await stat('Sent') === '4' && await stat('Received') === '4' && await stat('Loss') === '0%' && await stat('Fastest') === '3.8 ms' && await stat('Average') === '4.2 ms' && await stat('Slowest') === '4.4 ms', 'sent, received, loss, fastest, average and slowest', [await stat('Sent'), await stat('Loss'), await stat('Average')].join());
check(/^Finished \d+ s$/.test(await badgeText()) && /Ping · 1\.1\.1\.1\s+ping -c 4 -W 2 -w 20 -s 56 1\.1\.1\.1/.test((await page.locator('.rt-result-slot .rt-result > .card-header').innerText()).replace(/\s+/g, ' ')), 'the header shows the command that ran; the status says Finished and how long it took');
check(await page.locator('.rt-chart .rt-pt').count() === 4 && await page.locator('.rt-chart .rt-pt-lost').count() === 0 && await stat('Loss').then(async () => (await page.locator('.rt-stat.ok').count()) === 1), 'one point per ping on the chart, none lost, and the loss figure is green');
check(await runBtn().isVisible() && await stopBtn().count() === 0 && await page.locator('.rt-diag button:has-text("Clear")').isVisible(), 'afterwards Run and Clear are offered again');
await page.locator('.rt-rawtabs button:has-text("Raw output")').click();
check(/round-trip min\/avg\/max = 3\.782\/4\.164\/4\.434 ms/.test(await page.locator('.rt-result-slot .rt-raw-out').innerText()), 'the raw output is one click away');
await page.locator('.rt-rawtabs button:has-text("Result")').click();
const readsAfter = mock.reads;
await page.waitForTimeout(1500);
check(mock.reads === readsAfter, 'the page stops reading when the job has ended');
await shot('ping');

console.log('\n== loss, no reply, errors ==');
await runFor('Ping', 'lossy.example');
check(await stat('Sent') === '4' && await stat('Received') === '3' && await stat('Loss') === '25%' && await page.locator('.rt-pt').count() === 3 && await page.locator('.rt-pt-lost').count() === 1 && /25% of the pings were lost/.test(await resultText()) && await page.locator('.rt-stat.warn').count() === 1, '25% loss: the lost ping is a red mark on the chart, the figure is amber, and the page says so');
await runFor('Ping', '192.0.2.77');
check(await stat('Loss') === '100%' && await page.locator('.rt-chart').count() === 0 && /No reply from 192\.0\.2\.77/.test(await resultText()) && await page.locator('.rt-stat.bad').count() === 1 && await stat('Fastest') === '–', 'no reply at all: 100% loss in red, no statistics and no chart (nothing to plot), a plain explanation');
await runFor('Ping', 'no-such-host.invalid');
check(/ping failed: bad address 'no-such-host\.invalid'/.test(await resultText()) && await page.locator('.rt-stats').count() === 0, 'a name that does not resolve is reported as the tool\'s error');

console.log('\n== the options of a ping ==');
await tool('Ping').click(); await host().fill('2606:4700:4700::1111');
await fieldOf('Pings').locator('input').fill('2'); await fieldOf('Size (bytes)').locator('input').fill('1400');
await fieldOf('Address family').locator('select').selectOption('6'); await fieldOf('From').locator('select').selectOption('br-lan');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'ping', host: '2606:4700:4700::1111', count: 2, size: 1400, family: '6', source: 'br-lan' }), 'count, size, family and source are sent when set', j(mock.starts.at(-1)));
check(await stat('Received') === '2', 'an IPv6 ping');

console.log('\n== stopping a ping ==');
await tool('Ping').click(); await host().fill('slow.example');
await fieldOf('Pings').locator('input').fill('10'); await fieldOf('Size (bytes)').locator('input').fill('56');
await fieldOf('Address family').locator('select').selectOption(''); await fieldOf('From').locator('select').selectOption('');
await runBtn().click();
await page.waitForFunction(() => document.querySelectorAll('.rt-pt').length >= 3, null, { timeout: 15000 });
check(await page.locator('.rt-running').count() === 1 && await stopBtn().isVisible() && await runBtn().count() === 0 && await host().isDisabled() && await fieldOf('Pings').locator('input').isDisabled(), 'while it runs the form is locked, Stop replaces Run and the status shows it running');
const slowId = [...mock.jobs.values()].at(-1).id;
await stopBtn().click();
await waitDone(/Stopped/);
check(mock.stops.at(-1) === slowId && /^Stopped \d+ s$/.test(await badgeText()) && await runBtn().isVisible(), 'Stop asks the router to end the job; the next read shows it as stopped and the form is free again');
const rs = mock.reads; await page.waitForTimeout(1200);
check(mock.reads === rs, 'no more reads after a stop');

console.log('\n== traceroute ==');
await tool('Traceroute').click(); await routeMethod('traceroute'); await host().fill('1.1.1.1');
check(await fieldOf('Max hops').locator('input').inputValue() === '20' && await fieldOf('Probes per hop').locator('input').inputValue() === '2' && await fieldOf('Probe type').locator('select').inputValue() === 'udp' && await fieldOf('Pings').count() === 0, 'a traceroute has its own options and defaults');
await fieldOf('Max hops').locator('input').fill('8'); await fieldOf('Probe type').locator('select').selectOption('icmp');
await runBtn().click();
let sawPartial = false;
for (let i = 0; i < 60 && !(await page.locator('.rt-state .badge').count()); i++) { if (await page.locator('.rt-trace tbody tr').count() > 0 && await page.locator('.rt-running').count()) sawPartial = true; await page.waitForTimeout(100); }
await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'traceroute', host: '1.1.1.1', hops: 8, probes: 2, method: 'icmp', asn: true }), 'hops, probes, the ICMP method and the AS lookups are sent', j(mock.starts.at(-1)));
check(sawPartial, 'the hops appear one after another while the trace runs');
const rows = await page.locator('.rt-trace tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(rows.length === 7 && /^1 37\.179\.98\.1 4\.9 ms 3\.4 ms 4\.2 ms$/.test(rows[0]) && /^2 no reply \* \* –$/.test(rows[1]) && /^7 1\.1\.1\.1 5\.7 ms 6\.2 ms 5\.9 ms\s+destination$/.test(rows[6]), 'seven hops: the router with its probe times and average, silent hops marked, the destination last', rows.join(' | '));
check(await page.locator('.rt-trace tr.rt-hit').count() === 1 && await page.locator('.rt-bar').count() === 5 && await page.locator('.rt-error').count() === 0, 'the destination row is highlighted; each answering hop has a bar for its average');
await shot('traceroute');
await runFor('Traceroute', 'unreached.example');
check(/The destination did not answer within 8 hops/.test(await resultText()) && await page.locator('.rt-trace tr.rt-hit').count() === 0, 'a trace that does not reach the destination says so');
await runFor('Traceroute', 'v6.example');
const v6 = await page.locator('.rt-trace tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(v6.length === 5 && /^4 2a01:8d0:90e:a:1::a 2001:7f8:10::3:722 27 ms 5\.4 ms/.test(v6[3]) && /^5 2a01:8d0:90e:a:1::b 5\.5 ms \*/.test(v6[4]), 'IPv6 hops; a hop answered by two routers lists both; a lost probe among answers shows as *', v6.join(' | '));

console.log('\n== traceroute with host names ==');
check(await fieldOf('Host names').locator('select').inputValue() === '' && (await fieldOf('Host names').locator('option').allInnerTexts()).join() === 'addresses only,look up names', 'host names are off by default (addresses only), with the option to look them up');
check(await page.locator('.rt-rname').count() === 0, 'a numeric trace shows no names');
await tool('Traceroute').click(); await routeMethod('traceroute'); await host().fill('1.1.1.1');
await fieldOf('Host names').locator('select').selectOption('1');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'traceroute', host: '1.1.1.1', hops: 8, probes: 2, method: 'icmp', resolve: true, asn: true }), 'asking for names sends resolve: true', j(mock.starts.at(-1)));
const named = await page.locator('.rt-trace tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(named.length === 7 && /^1 net-37-179-98-1\.cust\.vodafonedsl\.it 37\.179\.98\.1 5\.5 ms 16 ms/.test(named[0]) && /^4 185\.210\.48\.76 7\.4 ms 5\.7 ms/.test(named[3]) && /^5 185\.210\.48\.77 \* 5\.4 ms/.test(named[4]) && /^7 one\.one\.one\.one 1\.1\.1\.1 5\.2 ms 4\.4 ms .* destination$/.test(named[6]), 'each router shows its name with the address beneath; a router with no reverse record shows just the address; the destination is still marked', named.join(' | '));
check(await page.locator('.rt-rname').count() === 2 && await page.locator('.rt-raddr').count() === 2 && await page.locator('.rt-trace tr.rt-hit').count() === 1, 'two routers have names; the destination row is still highlighted');
await shot('traceroute-names');
await runFor('Traceroute', 'v6.example');
check(await page.locator('.rt-rname').allInnerTexts().then(t => t.join()) === 'vodafone.rom.namex.it,cloudflare.rom.namex.it', 'IPv6 routers with names');
await fieldOf('Host names').locator('select').selectOption('');

console.log('\n== DNS lookup ==');
await tool('DNS').click(); await dnsMethod('dns'); await host().fill('example.com');
check(await fieldOf('Method').locator('select').inputValue() === 'dns' && await fieldOf('Address family').count() === 0 && await fieldOf('Record type').locator('select').inputValue() === 'A' && (await fieldOf('Record type').locator('option').allInnerTexts()).join() === 'A,AAAA,MX,TXT,NS,CNAME,SOA,PTR,SRV,CAA' && await fieldOf('From').count() === 0 && await fieldOf('DNS server (optional)').count() === 0 && await page.locator('.rt-check input:checked').count() === 1 && /Using kdig\./.test(await page.locator('.rt-note').innerText()), 'a lookup has a record type and the server choices (the router\'s resolver to begin with); the tool in use is named');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'dns', host: 'example.com', type: 'A' }), 'a lookup asks for the host and the type only', j(mock.starts.at(-1)));
check(/2 answers/.test(await page.locator('.rt-dnshead').innerText()) && /answered by 127\.0\.0\.1/.test(await page.locator('.rt-dnshead').innerText()) && await page.locator('.rt-answers-table tbody tr').count() === 2 && await page.locator('.rt-rawtabs button:has-text("Raw output")').click().then(async () => /ANSWER SECTION/.test(await page.locator('.rt-result-slot .rt-raw-out').innerText())), 'the answer count and the server, the answers as a table, then the tool\'s own output');
await page.locator('.rt-rawtabs button:has-text("Result")').click();
await fieldOf('Record type').locator('select').selectOption('MX');
await page.locator('.rt-check', { hasText: 'router' }).locator('input').click(); await fieldOf('One more (optional)').locator('input').fill('9.9.9.9');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'dns', host: 'example.com', type: 'MX', server: '9.9.9.9' }), 'one server other than the router\'s is a plain lookup with that server', j(mock.starts.at(-1)));
await host().fill('no-such-host.invalid'); await runBtn().click(); await waitDone();
check(/Name does not exist \(NXDOMAIN\)/.test(await page.locator('.rt-dnshead').innerText()), 'NXDOMAIN is spelled out');
await shot('dns');
await fieldOf('One more (optional)').locator('input').fill(''); await page.locator('.rt-check', { hasText: 'router' }).locator('input').click();

console.log('\n== the connectivity check ==');
await tool('Connectivity check').click(); await host().fill('');
check(await fieldOf('Host to test (optional)').count() === 1 && await fieldOf('Port').locator('input').getAttribute('placeholder') === '443' && await fieldOf('From').locator('select').inputValue() === '' && /Walks down the stack/.test(await page.locator('.rt-about').textContent()) && await page.locator('.rt-diagform label').count() === 3, 'the check asks for an optional host, an optional port and an optional source interface');
await runBtn().click();
let stepsSeen = false;
for (let i = 0; i < 80 && !(await page.locator('.rt-state .badge').count()); i++) {
  if (await page.locator('.rt-step.ok').count() > 0 && await page.locator('.rt-step.pending').count() > 0) stepsSeen = true;
  await page.waitForTimeout(80);
}
await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'check' }) && stepsSeen, 'no host is sent; steps turn from waiting to done while the check runs');
check((await page.locator('.rt-step-title').allInnerTexts()).join() === 'Default route,Next hop,Internet (IPv4),DNS through the router,DNS through a public resolver,Internet (IPv6),DNS (IPv6 records),Secure connection (TLS)' && await page.locator('.rt-step.ok').count() === 8, 'eight steps, all ok on a healthy router');
check(/Everything works/.test(await page.locator('.rt-verdict.ok').innerText()) && /via 37\.179\.98\.1 on pppoe-wan/.test(await resultText()) && /certificate for example\.com is trusted/.test(await resultText()), 'a good verdict, and each step says what it found');
check(await page.locator('.rt-result-slot .rt-result > .card-header').innerText().then(t => /Connectivity check · example\.com/.test(t.replace(/\s+/g, ' '))), 'the header names the host used by default');
await shot('check');
await host().fill('dnsfail.example.com'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'check', host: 'dnsfail.example.com' }) && await page.locator('.rt-verdict.bad').count() === 1 && /router's DNS resolver fails while a public one answers/.test(await page.locator('.rt-verdict').innerText()) && await page.locator('.rt-step.bad').count() === 1, 'a broken router resolver with a working public one is the verdict, with one red step', `${j(mock.starts.at(-1))} ${await page.locator('.rt-verdict').allInnerTexts()} bad=${await page.locator('.rt-step.bad').count()}`);
await host().fill('nolink.example.com'); await runBtn().click(); await waitDone();
check(/next hop 37\.179\.98\.1 does not answer/.test(await page.locator('.rt-verdict').innerText()) && await page.locator('.rt-step.bad').count() >= 2, 'a dead next hop is blamed first');
await host().fill('broken.example.com'); await runBtn().click(); await waitDone(/Failed/);
check(/The job script could not run: job\.sh: line 37: syntax error/.test(await page.locator('.rt-result-slot .rt-error').innerText()) && /^Failed \(exit code 2\)/.test(await badgeText()) && await page.locator('.rt-step').count() === 0, 'a script that cannot run is reported with the shell\'s message and the failed status, not an empty checklist');
await host().fill('a b'); await runBtn().click();
check(/Enter a host name, or leave it empty/.test(await page.locator('.rt-diag .rt-error').innerText()), 'a bad host is refused in the form');
await host().fill('ports.example');
await fieldOf('Port').locator('input').fill('25'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'check', host: 'ports.example', port: 25 }) && /Connectivity check · ports\.example:25/.test((await page.locator('.rt-result-slot .rt-result > .card-header').innerText()).replace(/\s+/g, ' ')), 'another port is sent with the host and shown with it');
check((await page.locator('.rt-step-title').allInnerTexts()).at(-1) === 'Connection to ports.example:25' && await page.locator('.rt-step.bad').count() === 1 && /^The router reaches the internet and resolves names, but ports\.example:25 refused the connection/.test(await page.locator('.rt-verdict').innerText()), 'a closed port is the one red step and the verdict');
await fieldOf('Port').locator('input').fill('22'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-step.ok').count() === 8 && /ports\.example:22 accepts connections\. It does not speak TLS/.test(await resultText()) && /connects to ports\.example:22/.test(await page.locator('.rt-verdict.ok').innerText()), 'a service that is not TLS is a plain connection that works');
await fieldOf('Port').locator('input').fill('8443'); await runBtn().click(); await waitDone();
check((await page.locator('.rt-step-title').allInnerTexts()).at(-1) === 'Connection to ports.example:8443' && await page.locator('.rt-step.ok').count() === 8 && /makes secure connections/.test(await page.locator('.rt-verdict.ok').innerText()), 'a TLS service on another port is judged as TLS');
await fieldOf('Port').locator('input').fill('70000'); await runBtn().click();
check(/port must be a whole number from 1 to 65535/.test(await page.locator('.rt-diag .rt-error').innerText()), 'a port outside 1 to 65535 is refused in the form');
await fieldOf('Port').locator('input').fill('');
await fieldOf('From').locator('select').selectOption('wan'); await host().fill(''); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'check', source: 'wan' }) && (await page.locator('.rt-step-title').first().innerText()) === 'Route on wan' && await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'connectivity check accepts a source interface and offers Copy report', j(mock.starts.at(-1)));
await fieldOf('From').locator('select').selectOption('');

console.log('\n== the DNS lookup of several servers (a comparison) ==');
await tool('DNS').click(); await dnsMethod('dns'); await host().fill('example.com');
check(await page.locator('.rt-check').allInnerTexts().then(t => t.map(x => x.trim()).join('|')) === 'The router\'s resolver|2a01:8d0:601:5002:91:80:35:166 (upstream)|1.1.1.1 (Cloudflare)|8.8.8.8 (Google)|9.9.9.9 (Quad9)', 'the choices: the router, its upstream resolver (public ones are not repeated), and three public resolvers');
check(await page.locator('.rt-check input:checked').count() === 1 && await fieldOf('One more (optional)').count() === 1, 'only the router\'s resolver is chosen to begin with');
await page.locator('.rt-check input').evaluateAll(b => b.forEach(x => x.checked && x.click()));
await runBtn().click();
check(/Choose at least one DNS server/.test(await page.locator('.rt-diag .rt-error').innerText()), 'with no server chosen the form refuses');
await page.locator('.rt-check', { hasText: 'router' }).locator('input').click();
await page.locator('.rt-check', { hasText: '1.1.1.1' }).locator('input').click();
await page.locator('.rt-check', { hasText: '8.8.8.8' }).locator('input').click();
await fieldOf('One more (optional)').locator('input').fill('192.0.2.1');
await fieldOf('Record type').locator('select').selectOption('A');
await runBtn().click();
let rowCounts = new Set();
for (let i = 0; i < 80 && !(await page.locator('.rt-state .badge').count()); i++) { rowCounts.add(await page.locator('.rt-compare tbody tr').count()); await page.waitForTimeout(80); }
await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'compare', host: 'example.com', type: 'A', servers: ['router', '1.1.1.1', '8.8.8.8', '192.0.2.1'] }), 'the chosen servers and the extra one are sent in order', j(mock.starts.at(-1)));
check([1, 2, 3].some(n => rowCounts.has(n)) && await page.locator('.rt-compare tbody tr').count() === 4, 'rows appear as the servers answer', j([...rowCounts]));
const cmpRows = await page.locator('.rt-compare tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(/^The router's resolver what the clients on this network use Answers ?DNSSEC 104\.20\.23\.154 172\.66\.147\.243 0\.50 ms fastest$/.test(cmpRows[0]) && /^1\.1\.1\.1 Cloudflare Answers ?DNSSEC .* 9\.4 ms$/.test(cmpRows[1]) && /^192\.0\.2\.1 No reply – –$/.test(cmpRows[3]), 'each server with its answers, DNSSEC flag and time; the fastest is marked; a silent one says No reply', cmpRows.join(' | '));
check(await page.locator('.rt-compare tr.rt-down').count() === 1 && /Every server that answered gave the same addresses/.test(await resultText()) && await page.locator('.rt-differs').count() === 0, 'the failure is highlighted, and the agreement is stated');
await shot('compare');
await host().fill('nx.example'); await fieldOf('One more (optional)').locator('input').fill(''); await runBtn().click(); await waitDone();
check(await page.locator('.rt-compare tbody tr').count() === 2 && await page.locator('.rt-compare tbody tr').first().innerText().then(t => /No answer/.test(t)), 'a name that gives no answer is shown as "No answer" for each server');
await fieldOf('Record type').locator('select').selectOption('AAAA'); await runBtn().click(); await waitDone();
check(mock.starts.at(-1).type === 'AAAA' && await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'the record type is sent and comparison offers Copy report');
await host().fill('1.1.1.1');
check(await fieldOf('Record type').locator('select').inputValue() === 'PTR', 'typing an IP address switches Record type to PTR automatically');
await host().fill('example.com');
check(await fieldOf('Record type').locator('select').inputValue() === 'A', 'typing a host name after auto-PTR switches Record type back to A');
await fieldOf('Protocol').locator('select').selectOption('tls'); await runBtn().click(); await waitDone();
check(mock.starts.at(-1).proto === 'tls', 'choosing DNS-over-TLS sends proto=tls', j(mock.starts.at(-1)));
await fieldOf('Protocol').locator('select').selectOption('');

console.log('\n== the certificate check ==');
await tool('TLS certificate').click(); await host().fill('example.com');
check(await fieldOf('Port').locator('input').getAttribute('placeholder') === '443' && await fieldOf('Server name (optional)').count() === 1 && (await fieldOf('STARTTLS').locator('option').allInnerTexts()).join() === 'none (TLS from the start),SMTP,IMAP,POP3,FTP', 'port, server name and STARTTLS are offered');
await fieldOf('Port').locator('input').fill('0'); await runBtn().click();
check(/The port must be a whole number from 1 to 65535/.test(await page.locator('.rt-diag .rt-error').innerText()), 'a bad port is refused in the form');
await fieldOf('Port').locator('input').fill('');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'tls', host: 'example.com', port: 443 }), 'the port defaults to 443 and nothing else is sent', j(mock.starts.at(-1)));
check(await page.locator('.rt-finding.ok').count() === 5 && await page.locator('.rt-finding.bad, .rt-finding.warn').count() === 0 && await page.locator('.rt-result-slot .rt-result > .card-header').innerText().then(t => /TLS certificate · example\.com:443/.test(t.replace(/\s+/g, ' '))), 'a good certificate: trusted, in order, covers the name, valid, post-quantum key exchange; the header names host and port');
check(await page.locator('.rt-chain-missing').count() === 0 && /exactly as the server sent them/.test(await page.locator('.rt-chain-note').innerText()), 'the chain is said to be exactly what the server sent, and a complete one has no missing marker');
check(await stat('Protocol') === 'TLSv1.3' && await stat('Cipher') === 'TLS_AES_256_GCM_SHA384' && await stat('Key exchange') === 'X25519MLKEM768' && await stat('Post-quantum') === 'Yes (hybrid ML-KEM)', 'the protocol, cipher, key exchange and whether it is post-quantum');
check(await page.locator('.rt-cert').count() === 4 && await page.locator('.rt-cert.leaf').count() === 1 && /Certificate chain sent by the server \(4\)/.test(await page.locator('.rt-chain h4:has-text("Certificate chain sent")').innerText()), 'the chain shows all four certificates, the first one marked');
const leafText = (await page.locator('.rt-cert.leaf').innerText()).replace(/\s+/g, ' ');
check(/CN=example\.com Server certificate \d+ days left/.test(leafText) && /Issued by C=US, O=SSL Corporation, CN=Cloudflare TLS Issuing ECC CA 3/i.test(leafText) && /Key EC prime256v1 · signed with ecdsa-with-SHA256/i.test(leafText) && /Valid 2026-09-26 to 2026-12-25/i.test(leafText) && /Names example\.com \*\.example\.com/i.test(leafText) && /Serial 01EEE6AABB521D5E14FC315FD9985690/i.test(leafText) && /SHA-256 85:CA:6A:B0/i.test(leafText) && /Certificate authority no/i.test(leafText), 'the server certificate: issuer, key, dates, names, serial and fingerprint', leafText);
check(await page.locator('.rt-cert').nth(1).innerText().then(t => t.replace(/\s+/g, ' ')).then(t => /Intermediate/.test(t) && /Certificate authority yes/i.test(t)), 'the issuers are labeled as intermediates and certificate authorities');
await page.locator('.rt-cert.leaf .rt-raw .accordion-button').click(); await page.waitForTimeout(400);
check(/^-----BEGIN CERTIFICATE-----/.test(await page.locator('.rt-cert.leaf .rt-raw pre').innerText()), 'the PEM text is available');
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
await page.locator('.rt-cert.leaf button:has-text("Copy PEM")').click();
await page.locator('.rt-cert.leaf button:has-text("Copied")').waitFor({ timeout: 5000 });
check((await page.evaluate(() => navigator.clipboard.readText())).startsWith('-----BEGIN CERTIFICATE-----'), 'Copy PEM puts the certificate on the clipboard');
check(await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'finished TLS check offers Copy report');
check(await page.locator('.rt-handshake').count() === 1 && /Handshake negotiation/.test(await page.locator('.rt-handshake').innerText()) && (await page.locator('.rt-handshake .bg-success').allInnerTexts()).some(t => /X25519MLKEM768/.test(t)) && await page.locator('.rt-handshake .bg-success').count() >= 4, 'Handshake negotiation card shows offered items and marks the picked version, group, cipher and signature');
await fieldOf('ALPN').locator('select').selectOption('h2,http/1.1');
await fieldOf('Key exchange').locator('select').selectOption('pq');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'tls', host: 'example.com', port: 443, alpn: 'h2,http/1.1', groups: 'pq' }) && await stat('ALPN') === 'h2' && /SecP256r1MLKEM768/.test(await page.locator('.rt-handshake').innerText()), 'ALPN and key-exchange group preset are sent and reflected in session stats and Handshake negotiation', j(mock.starts.at(-1)));
await fieldOf('ALPN').locator('select').selectOption('');
await fieldOf('Key exchange').locator('select').selectOption('');
await shot('tls');
await fieldOf('Server name (optional)').locator('input').fill('expired.badssl.com'); await host().fill('expired.example'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'tls', host: 'expired.example', port: 443, sni: 'expired.badssl.com' }) && await page.locator('.rt-finding.bad').count() === 1 && /expired \d+ days ago/.test(await page.locator('.rt-finding.bad').innerText()) && /expired \d+ days ago/.test(await page.locator('.rt-cert.leaf .card-actions .badge').last().innerText()), 'an expired certificate: said once as a finding and as a badge; the server name is sent', await page.locator('.rt-findings').innerText());
await host().fill('self-signed.example'); await fieldOf('Server name (optional)').locator('input').fill('self-signed.badssl.com'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-cert').count() === 1 && /self-signed/.test(await page.locator('.rt-finding.bad').innerText()) && /Issued by itself \(self-signed\)/i.test((await page.locator('.rt-cert').innerText()).replace(/\s+/g, ' ')), 'a self-signed certificate is called out');
await host().fill('leaf-only.example'); await fieldOf('Server name (optional)').locator('input').fill(''); await runBtn().click(); await waitDone();
check(await page.locator('.rt-cert').count() === 1 && /only its own certificate, without the certificate of its issuer/.test(await page.locator('.rt-finding.warn').innerText()) && /Issuer not sent\. The server sent no certificate for O=Example Lab, CN=Example Lab Issuing CA/.test((await page.locator('.rt-chain-missing').innerText()).replace(/\s+/g, ' ')), 'a server that sends only its own certificate: a warning and a marker where the issuer should be');
await shot('tls-leaf-only');
await host().fill('gap.example'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-cert').count() === 2 && /incomplete or out of order/.test(await page.locator('.rt-finding.warn').innerText()) && await page.locator('.rt-chain:has(.rt-cert) > *').evaluateAll(n => n.map(x => x.className.split(' ').filter(c => ['rt-chain-note', 'rt-cert', 'leaf', 'rt-chain-missing'].includes(c)).join(' ')).join()) === ',rt-chain-note,rt-cert leaf,rt-chain-missing,rt-cert', 'a gap in the chain is marked between the two certificates');
await fieldOf('Server name (optional)').locator('input').fill(''); await host().fill('reset.example'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-cert').count() === 0 && /closed the connection during the handshake/.test(await page.locator('.rt-finding.bad').innerText()), 'a server that hangs up has no chain and a plain explanation');
await host().fill('closed.example'); await fieldOf('Port').locator('input').fill('9'); await runBtn().click(); await waitDone();
check(/closed\.example:9 refused the connection/.test(await page.locator('.rt-finding.bad').innerText()), 'a closed port is "refused", with the host and port');
await host().fill('mail.example'); await fieldOf('Port').locator('input').fill('465'); await fieldOf('STARTTLS').locator('select').selectOption('smtp'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'tls', host: 'mail.example', port: 465, starttls: 'smtp' }) && /-starttls smtp/.test(await page.locator('.rt-result-slot .rt-result > .card-header').innerText()), 'a STARTTLS check sends the protocol');
await fieldOf('Port').locator('input').fill(''); await fieldOf('STARTTLS').locator('select').selectOption('');

console.log('\n== Wake-on-LAN ==');
// The Wake-on-LAN host picker.
const wolSelect = () => page.locator('.rt-host select');
await tool('Wake-on-LAN').click();
check(await fieldOf('Host to wake').count() === 1 && (await fieldOf('Interface').locator('option').allInnerTexts()).join() === 'automatic,br-lan,lo,wan' && /Sends one magic packet as an Ethernet frame \(etherwake\)/.test(await page.locator('.rt-about').textContent()) && await fieldOf('Pings').count() === 0, 'the form asks for a host and an interface, and says how the packet is sent');
check((await page.locator('.rt-host optgroup').evaluateAll(g => g.map(x => `${x.label}: ${[...x.querySelectorAll('option')].map(o => o.textContent).join(' / ')}`))).join(' | ') === 'Reservations: H7c · 192.168.1.7 · 34:c6:dd:35:4d:db / Epson · 192.168.1.21 · dc:cd:2f:a8:b1:7a | Seen on the network: Tablet · 192.168.1.50 · a4:5e:60:00:00:01 / unnamed · 02:11:22:33:44:55', 'the list offers the DHCP reservations first, then the other hosts the router has seen, by name, address and MAC');
check((await wolSelect().locator('> option').allInnerTexts()).join('|') === 'Choose a host…|Another MAC address…' && await host().count() === 0 && await wolSelect().inputValue() === '', 'it starts with nothing chosen, and no text field for a MAC');
await runBtn().click();
check(/Choose a host from the list/.test(await page.locator('.rt-diag .rt-error').innerText()) && mock.wakes.length === 0, 'running with nothing chosen is refused in the form');
await wolSelect().selectOption('dc:cd:2f:a8:b1:7a'); await runBtn().click(); await waitDone();
check(j(mock.wakes.at(-1)) === j({ mac: 'dc:cd:2f:a8:b1:7a' }) && mock.starts.every(s => s.tool !== 'wol'), 'the chosen host\'s MAC is sent, with no interface when it is left on automatic, and no job is started');
check(/^Wake-on-LAN · dc:cd:2f:a8:b1:7a\s+etherwake -i br-lan dc:cd:2f:a8:b1:7a/.test((await page.locator('.rt-result-slot .rt-result > .card-header').innerText()).replace(/\s+/g, ' ')) && /^Finished/.test(await badgeText()), 'the header shows the MAC and the command that ran');
const wolText = await resultText();
check(/Magic packet sent to Epson \(dc:cd:2f:a8:b1:7a\)\./.test(wolText) && /left the router on br-lan as an Ethernet frame \(etherwake\)/.test(wolText) && /whether it woke up has to be checked/.test(wolText) && await page.locator('.rt-verdict.ok').count() === 1, 'the result names the host, the interface and the method, and says the router cannot know whether it woke', wolText);
await shot('wol');
await page.locator('.rt-wolbody button', { hasText: 'Ping 192.168.1.21' }).click();
await page.locator('.rt-result-slot .rt-result > .card-header', { hasText: 'Ping · 192.168.1.21' }).waitFor({ timeout: 10000 });
await waitDone();
check(mock.starts.at(-1).tool === 'ping' && mock.starts.at(-1).host === '192.168.1.21' && await tool('Ping').getAttribute('class').then(c => c.includes('active')) && await host().inputValue() === '192.168.1.21', 'the Ping button runs a ping of the host\'s address', j(mock.starts.at(-1)));
await tool('Wake-on-LAN').click();
check(await wolSelect().inputValue() === '' && await wolSelect().locator('option:checked').innerText() === 'Choose a host…', 'a host address left in the form by the Ping button is not taken for a choice');
await wolSelect().selectOption('02:11:22:33:44:55'); await fieldOf('Interface').locator('select').selectOption('lo'); await runBtn().click(); await waitDone();
check(j(mock.wakes.at(-1)) === j({ mac: '02:11:22:33:44:55', iface: 'lo' }) && /Magic packet sent to 02:11:22:33:44:55\./.test(await resultText()) && /does not know this host's address/.test(await resultText()) && await page.locator('.rt-wolbody button').count() === 0, 'a chosen interface is sent; a host without an address has no Ping button');
await wolSelect().selectOption('__other');
check(await host().count() === 1 && await host().inputValue() === '' && await host().getAttribute('placeholder') === 'aa:bb:cc:dd:ee:ff', '"Another MAC address…" brings up a text field');
await host().fill('192.168.1.21'); await runBtn().click();
check(/Enter a MAC address such as aa:bb:cc:dd:ee:ff/.test(await page.locator('.rt-diag .rt-error').innerText()) && mock.wakes.length === 2, 'an address instead of a MAC is refused in the form');
await host().fill('AA-BB-CC-DD-EE-FF'); await runBtn().click(); await waitDone();
check(j(mock.wakes.at(-1)) === j({ mac: 'aa:bb:cc:dd:ee:ff', iface: 'lo' }) && /Magic packet sent to aa:bb:cc:dd:ee:ff\./.test(await resultText()), 'a typed MAC is normalized and sent');
await host().fill('02:00:00:00:00:99'); await runBtn().click(); await waitDone(/Failed/);
check(/The interface must be a network device of this router\./.test(await page.locator('.rt-result-slot .rt-error').innerText()) && await page.locator('.rt-verdict').count() === 0, 'a refusal from the router is shown as a failure, not as success');
mock.wol = 'socat';
page = await open();
await tool('Wake-on-LAN').click();
check(/UDP broadcast to port 9 \(socat\)/.test(await page.locator('.rt-about').textContent()), 'with only socat the note says the packet is a UDP broadcast');
await wolSelect().selectOption('34:c6:dd:35:4d:db'); await runBtn().click(); await waitDone();
check(/UDP broadcast to 255\.255\.255\.255:9 on br-lan \(socat\)/.test(await page.locator('.rt-result-slot .rt-result > .card-header').innerText()) && /as a UDP broadcast to port 9 \(socat\)/.test(await resultText()), 'the result names the UDP broadcast');
mock.wol = 'etherwake';
mock.noHosts = true;
page = await open();
await tool('Wake-on-LAN').click();
check(await wolSelect().count() === 0 && await host().isVisible(), 'a router that knows no hosts shows only the MAC field');
mock.noHosts = false;
page = await open();

console.log('\n== ping chart, compare chart, certificate diagram ==');
await runFor('Ping', 'lossy.example');
check(await page.locator('.rt-chart').count() === 1 && await page.locator('.rt-chart .rt-ch-line').count() === 1 && await page.locator('.rt-chart .rt-ch-avg').count() === 1, 'the ping chart is a line through the replies with the average marked');
await shot('ping-chart');
await tool('DNS').click(); await dnsMethod('dns'); await host().fill('example.com');
if (await page.locator('.rt-check input:checked').count() < 2) await page.locator('.rt-check', { hasText: '1.1.1.1' }).locator('input').click();
await runBtn().click(); await waitDone();
check(await page.locator('.rt-hchart .rt-hrow').count() >= 2 && await page.locator('.rt-hchart .rt-hbar.best').count() === 1 && await page.locator('.rt-hchart .rt-hval').count() >= 2, 'the comparison draws a bar per server with its time, the fastest marked');
await shot('compare-chart');
await tool('TLS certificate').click(); await host().fill('example.com'); await runBtn().click(); await waitDone();
const certs = await page.locator('.rt-cdiagram .rt-cd-node:not(.missing)').count();
check(certs >= 2 && await page.locator('.rt-timeline .rt-tl-row').count() === certs && await page.locator('.rt-cd-node.leaf').count() === 1 && await page.locator('.rt-tl-now').count() === certs, 'the certificates are drawn as a chain (leaf first) and as bars on a timeline with a mark for today', String(certs));
await shot('tls-diagram');
await tool('TLS certificate').click(); await host().fill('expired.example'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-tl-bar.bad').count() >= 1 && await page.locator('.rt-cd-node.bad').count() >= 1, 'an expired certificate is red in both pictures');
await tool('TLS certificate').click(); await host().fill('gap.example'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-cd-node.missing').count() >= 1, 'a certificate the server did not send is drawn as a placeholder in the chain');
await shot('tls-gap');

console.log('\n== traceroute with the networks of the hops ==');
await tool('Traceroute').click(); await routeMethod('traceroute'); await host().fill('asn.example');
check(await fieldOf('Networks (AS)').locator('select').inputValue() === '1', 'looking up the networks is on by default');
await runBtn().click(); await waitDone();
const asnRows = await page.locator('.rt-trace tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(mock.starts.at(-1).asn === true && /^1 37\.179\.98\.1 AS30722 Fastweb SpA · IT/.test(asnRows[0]) && /^4 185\.210\.48\.76 no AS data/.test(asnRows[3]) && /^7 1\.1\.1\.1 AS13335 Cloudflare, Inc\./.test(asnRows[6]), 'each router that answered is followed by its AS number, organization and country; one with no record says so', asnRows.join(' | '));
check(/Crosses 2 networks:\s*AS30722 Fastweb SpA\s*→\s*AS13335 Cloudflare, Inc\./.test((await page.locator('.rt-aspath').innerText()).replace(/\s+/g, ' ')), 'the networks the path crosses are listed in order');
await shot('traceroute-asn');
await host().fill('asn-net.example'); await runBtn().click(); await waitDone();
const netRows = await page.locator('.rt-trace tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(/^1 37\.179\.98\.1 AS30722 Fastweb SpA · IT/.test(netRows[0]) && /^4 185\.210\.48\.132 not announced · VODAFONE-IT · IT/.test(netRows[3]), 'an address no AS announces is shown with the network name the registry lists it under', netRows.slice(0, 4).join(' | '));
await host().fill('asn.example');
await fieldOf('Networks (AS)').locator('select').selectOption(''); await runBtn().click(); await waitDone();
check(!('asn' in mock.starts.at(-1)) && await page.locator('.rt-asn').count() === 0 && await page.locator('.rt-aspath').count() === 0, 'with the lookups off nothing is asked and no network is shown');
await fieldOf('Networks (AS)').locator('select').selectOption('1');

console.log('\n== mtr ==');
await tool('Traceroute').click(); await routeMethod('mtr'); await host().fill('1.1.1.1');
check(await fieldOf('Rounds').locator('input').inputValue() === '10' && await fieldOf('Probe type').locator('select').inputValue() === 'icmp', 'mtr offers the number of rounds (10) and ICMP by default');
check(await fieldOf('Port').count() === 0 && await fieldOf('Size (bytes)').locator('input').inputValue() === '' && await fieldOf('Host names').locator('select').inputValue() === '' && await fieldOf('Networks (AS)').locator('select').inputValue() === '1' && await fieldOf('From').locator('select').inputValue() === '' && await fieldOf('Address family').count() === 1, 'with ICMP there is no port; the size is empty, names are off, the networks are looked up, and the family and the source are offered');
await fieldOf('Networks (AS)').locator('select').selectOption('');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'mtr', host: '1.1.1.1', cycles: 10 }), 'mtr sends the host and the rounds', j(mock.starts.at(-1)));
const mrows = await page.locator('.rt-mtrtable tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(mrows.length === 7 && /^1 37\.179\.98\.1 0% 6 /.test(mrows[0]) && /^2 no reply no reply 6 /.test(mrows[1]) && /^5 185\.210\.48\.77 33\.3% 6 /.test(mrows[4]) && /^7 1\.1\.1\.1 0% 6 /.test(mrows[6]) && await page.locator('.rt-mtrtable tr.rt-hit').count() === 1, 'seven hops with loss, the silent ones marked and the destination highlighted', mrows.join(' | '));
check(/No probe to the destination was lost/.test(await page.locator('.rt-findings').innerText()) && /limits its own replies/.test(await page.locator('.rt-findings').innerText()) && await page.locator('.rt-loss').count() === 5, 'the findings say the destination lost nothing and that hop 5 only limits its own replies');
check(await page.locator('.rt-asn').count() === 0 && await page.locator('.rt-route').count() === 0 && await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'with the lookups off no network is shown, but the finished run can still be copied as a report');
await shot('mtr');
await fieldOf('Rounds').locator('input').fill('2'); await runBtn().click();
check(/rounds must be a whole number from 3 to 60/.test(await page.locator('.rt-error').innerText()), 'a number of rounds outside its limits is refused', await page.locator('.rt-error').innerText());
await fieldOf('Rounds').locator('input').fill('10');

console.log('\n== mtr: networks, names, TCP, size and source ==');
await host().fill('asn.example');
await fieldOf('Networks (AS)').locator('select').selectOption('1'); await runBtn().click(); await waitDone();
const masn = await page.locator('.rt-mtrtable tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(mock.starts.at(-1).asn === true && /^1 37\.179\.98\.1 AS30722 Fastweb SpA · IT 0% /.test(masn[0]) && /^4 185\.210\.48\.76 no AS data /.test(masn[3]) && /^7 1\.1\.1\.1 AS13335 Cloudflare, Inc\./.test(masn[6]) && masn.length === 7, 'each router that answered is followed by its network, as in a traceroute, and the table is still complete', masn.join(' | '));
const strip = (await page.locator('.rt-route > *').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
check(strip.length === 5 && /^AS30722 Fastweb SpA · IT hop 1 · \+\d/.test(strip[0]) && strip[1] === '→' && /^no reply hops 2–5$/.test(strip[2]) && /^AS13335 Cloudflare, Inc\. · .* hops 6–7$/.test(strip[4]) && await page.locator('.rt-route-card.gap').count() === 1 && await page.locator('.rt-aspath').count() === 0, 'the route strip groups the hops by network: the ISP, a stretch that never answers, and Cloudflare, with the delay each adds', strip.join(' | '));
check(/mtr --raw -n -c 10 .* \(with AS lookups\)/.test(await page.locator('.rt-result-slot .rt-result > .card-header .card-subtitle').innerText()) && await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'the header says the lookups ran, and the finished run offers a copy of the report');
await shot('mtr-asn');
await fieldOf('Networks (AS)').locator('select').selectOption('');
await fieldOf('Host names').locator('select').selectOption('1'); await runBtn().click(); await waitDone();
const mnames = await page.locator('.rt-mtrtable tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(mock.starts.at(-1).resolve === true && /^1 gw\.example\.net 37\.179\.98\.1 /.test(mnames[0]) && /^7 one\.one\.one\.one 1\.1\.1\.1 /.test(mnames[6]) && /^4 185\.210\.48\.76 /.test(mnames[3]), 'with names asked for, a hop mtr could name shows the name above its address', mnames.join(' | '));
await fieldOf('Host names').locator('select').selectOption('');
await fieldOf('Probe type').locator('select').selectOption('tcp');
check(await fieldOf('Port').locator('input').getAttribute('placeholder') === '80' && await fieldOf('Size (bytes)').count() === 0, 'TCP offers a port (80 by default) and no packet size');
await fieldOf('Port').locator('input').fill('443'); await fieldOf('From').locator('select').selectOption('lo'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'mtr', host: 'asn.example', cycles: 10, method: 'tcp', port: 443, source: 'lo' }) && /mtr --raw -n -c 10 -i 1 -G 2 -T -P 443 -I lo asn\.example$/.test(await page.locator('.rt-result-slot .rt-result > .card-header .card-subtitle').innerText()), 'TCP sends the port and the interface as the source', j(mock.starts.at(-1)));
await fieldOf('Port').locator('input').fill('70000'); await runBtn().click();
check(/port must be a whole number from 1 to 65535/.test(await page.locator('.rt-error').innerText()), 'a port outside 1 to 65535 is refused', await page.locator('.rt-error').innerText());
await fieldOf('Port').locator('input').fill('');
await fieldOf('Probe type').locator('select').selectOption('udp');
await fieldOf('Size (bytes)').locator('input').fill('27'); await runBtn().click();
check(/packet size must be a whole number from 28 to 1400/.test(await page.locator('.rt-error').innerText()), 'a packet size outside 28 to 1400 is refused', await page.locator('.rt-error').innerText());
await fieldOf('Size (bytes)').locator('input').fill('100'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'mtr', host: 'asn.example', cycles: 10, method: 'udp', size: 100, source: 'lo' }), 'UDP sends the size and no port when it is empty', j(mock.starts.at(-1)));
await fieldOf('Probe type').locator('select').selectOption('icmp');
await fieldOf('Size (bytes)').locator('input').fill(''); await fieldOf('From').locator('select').selectOption('');
await fieldOf('Networks (AS)').locator('select').selectOption('1');

console.log('\n== the method of the Traceroute / MTR tab ==');
await tool('Traceroute').click();
check((await fieldOf('Method').locator('option').allInnerTexts()).join() === 'MTR (rounds),Traceroute (one pass)' && await page.locator('.rt-note button:has-text("Use MTR")').count() === 0, 'the tab offers MTR and a single traceroute pass as its two methods');
await host().fill('1.1.1.1');
await routeMethod('traceroute');
check(await fieldOf('Max hops').count() === 1 && await fieldOf('Rounds').count() === 0 && await host().inputValue() === '1.1.1.1' && await page.locator('.rt-seg .seg-tab.active .rt-tool-name').innerText() === 'Traceroute / MTR', 'the single pass has its hops and probes, keeps the host and stays on the same tab');
await routeMethod('mtr');
check(await fieldOf('Rounds').count() === 1 && await fieldOf('Max hops').count() === 0, 'and MTR has its rounds');
console.log('\n== DNS trace ==');
await tool('DNS').click(); await dnsMethod('trace'); await host().fill('www.example.com');
check((await fieldOf('Method').locator('option').allInnerTexts()).join() === 'ask servers,trace from the root' && await fieldOf('Method').locator('select').inputValue() === 'trace' && await page.locator('.rt-seg .seg-tab.active .rt-tool-name').innerText() === 'DNS' && await fieldOf('Address family').count() === 1 && await page.locator('.rt-servers').count() === 0, 'the DNS tab offers its two methods; the trace has the address family and no server list, and the tab stays on DNS');
await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'trace', host: 'www.example.com', type: 'A' }), 'the trace asks for the name and the type', j(mock.starts.at(-1)));
check(await page.locator('.rt-hop').count() === 3 && (await page.locator('.rt-zone').allInnerTexts()).join() === '. (root),com,example.com' && await page.locator('.rt-tseg').count() === 3 && await page.locator('.rt-resolver').count() === 1, 'three servers are asked in turn (root, .com, the zone itself), with a time bar and the router\'s resolver at the end', (await page.locator('.rt-zone').allInnerTexts()).join());
const dtText = await resultText();
check(/Signed delegation: DS record for com/.test(dtText) && /a\.root-servers\.net/.test(dtText) && /hera\.ns\.cloudflare\.com/.test(dtText) && /172\.66\.147\.243/.test(dtText), 'each step names the server and what it said: signed delegations, then the answer');
await shot('dnstrace');
await host().fill('www.ibm.com'); await runBtn().click(); await waitDone();
check(await page.locator('.rt-alias').count() === 2 && await page.locator('.rt-hop').count() === 10, 'a name behind two aliases is followed, restarting from the root each time', String(await page.locator('.rt-hop').count()));
await shot('dnstrace-aliases');
await host().fill('nope-flab-test.example.com'); await runBtn().click(); await waitDone();
check(/does not exist/.test(await resultText()), 'a name that does not exist is reported as such');
await host().fill('www.example.com'); await fieldOf('Address family').locator('select').selectOption('6'); await fieldOf('Record type').locator('select').selectOption('AAAA'); await runBtn().click(); await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'trace', host: 'www.example.com', type: 'AAAA', family: '6' }) && /2001:503:ba3e::2:30/.test(await resultText()) && await page.locator('.rt-actions button:has-text("Copy report")').count() === 1, 'over IPv6 the servers are IPv6 and trace offers Copy report', j(mock.starts.at(-1)));

console.log('\n== the iperf3 server ==');
await tool('iperf3 server').click();
// The Start server button of the iperf3 server's form.
const startBtn = () => page.locator('.rt-diag button:has-text("Start server")');
check(await page.locator('.rt-host').count() === 0 && await startBtn().isEnabled() && await fieldOf('Run for').locator('select').inputValue() === '2' && await fieldOf('Port').locator('input').inputValue() === '5201' && (await fieldOf('Run for').locator('option').allInnerTexts()).join() === '1 minute,2 minutes,5 minutes,15 minutes,30 minutes', 'the iperf3 server needs no host: a time (2 minutes by default), a port and an address', [await page.locator('.rt-host').count(), await startBtn().isEnabled(), await fieldOf('Run for').locator('select').inputValue(), await fieldOf('Port').locator('input').inputValue(), (await fieldOf('Run for').locator('option').allInnerTexts()).join()].join(' | '));
check((await fieldOf('Listen on').locator('option').allInnerTexts()).join() === 'every address,192.168.1.1 (lan, lan),2001:db8:1::1 (lan6, lan),203.0.113.9 (wan, wan)', 'the addresses of the router are offered, with their zone');
await startBtn().click();
await page.waitForSelector('.rt-iperf-head');
check(j(mock.starts.at(-1)) === j({ tool: 'iperf', minutes: 2 }), 'only the time is sent when the rest is default', j(mock.starts.at(-1)));
check(/Listening on port 5201 on every address/.test((await page.locator('.rt-iperf-head').innerText()).replace(/\s+/g, ' ')) && /left/.test(await page.locator('.rt-iperf-left').innerText()) && await page.locator('.rt-countdown').count() === 1 && await page.locator('.rt-diag button:has-text("Stop server")').isVisible(), 'a running server says where it listens and for how long, and offers Stop server', [await page.locator('.rt-iperf-head').innerText(), await page.locator('.rt-iperf-left').innerText(), await page.locator('.rt-countdown').count(), await page.locator('.rt-diag button:has-text("Stop server")').isVisible()].join(' | '));
check(/iperf3 -c 192\.168\.1\.1/.test(await page.locator('.rt-connect').innerText()) && /Addresses the firewall blocks \(1\)/.test(await page.locator('.rt-connect').innerText()) && await page.locator('.rt-connect .rt-cmd button').count() >= 1, 'the page tells a client what to type, with a copy button, and sets aside the addresses the firewall blocks');
await page.waitForFunction(() => document.querySelectorAll('.rt-iperf-history tbody tr').length >= 3, null, { timeout: 20000 });
check(await page.locator('.rt-iperf-test').count() === 1 && await page.locator('.rt-iperf-history tbody tr').count() === 3 && /UDP/.test(await page.locator('.rt-iperf-test').innerText()), 'the newest test is shown in full and the earlier ones in a table', String(await page.locator('.rt-iperf-history tbody tr').count()));
await shot('iperf-live');
await page.locator('.rt-diag button:has-text("Stop server")').click();
await waitDone(/Stopped/);
check(mock.stops.length > 0 && await page.locator('.rt-iperf-state.ended').count() === 1 && await page.locator('.rt-iperf-history tbody tr').count() === 3, 'Stop ends the server; the tests it saw stay on the page');
await shot('iperf-stopped');
await fieldOf('Run for').locator('select').selectOption('1');
await fieldOf('Listen on').locator('select').selectOption('192.168.1.1');
await fieldOf('Port').locator('input').fill('5300');
await startBtn().click();
await waitDone(/Time is up/);
check(j(mock.starts.at(-1)) === j({ tool: 'iperf', minutes: 1, port: 5300, bind: '192.168.1.1' }) && /The time was up/.test(await page.locator('.rt-iperf-state.ended').innerText()), 'a different time, port and address are sent; a server that runs out of time ends with the time-up note', j(mock.starts.at(-1)));
await fieldOf('Port').locator('input').fill('80'); await startBtn().click();
check(/port must be a whole number from 1024 to 65535/.test(await page.locator('.rt-error').innerText()), 'a port below 1024 is refused in the form', await page.locator('.rt-error').innerText());
await fieldOf('Port').locator('input').fill('');
mock.exposed = true;
page = await open();
await tool('iperf3 server').click();
await startBtn().click();
await page.waitForSelector('.rt-iperf-head');
check(/zone wan accepts traffic for the router/.test(await page.locator('.rt-iperf').innerText()), 'a server that the internet could reach is flagged while it runs');
await page.locator('.rt-diag button:has-text("Stop server")').click(); await waitDone(/Stopped/);
mock.exposed = false;

// The Start capture button (the other tools' is Run).
const capBtn = () => page.locator('.rt-diag button:has-text("Start capture")');
console.log('\n== the packet capture ==');
await tool('Packet capture').click(); await host().fill('');
check(await fieldOf('Device (optional)').count() === 1 && /477 MB available/.test(await page.locator('.rt-note').last().innerText()), 'packet capture offers the known-device picker and shows free /tmp memory');
await fieldOf('Device (optional)').locator('select').selectOption('mac:34:c6:dd:35:4d:db');
check(await fieldOf('Advanced filter (optional)').locator('input').inputValue() === 'ether host 34:c6:dd:35:4d:db' && await host().inputValue() === '', 'picking a device by MAC sets ether host <mac>');
await fieldOf('Device (optional)').locator('select').selectOption('ip:34:c6:dd:35:4d:db');
check(await host().inputValue() === '192.168.1.7' && await fieldOf('Advanced filter (optional)').locator('input').inputValue() === '', 'picking a device by IP sets the host filter and clears the MAC filter');
await fieldOf('Device (optional)').locator('select').selectOption('');
check(await fieldOf('Interface').locator('select').inputValue() === 'br-lan' && (await fieldOf('Interface').locator('option').evaluateAll(o => o.map(x => x.value))).join() === 'any,br-lan,lo,wan' && await fieldOf('Duration').locator('select').inputValue() === '30' && await fieldOf('Packets').locator('select').inputValue() === '2000' && await fieldOf('Keep per packet').locator('select').inputValue() === '96' && await fieldOf('Port').count() === 1 && await fieldOf('Host to filter on (optional)').count() === 1 && /Start capture/.test(await capBtn().innerText()) && /sees everyone's traffic/.test(await page.locator('.rt-note').last().innerText()), 'the form offers the interface (the LAN bridge to begin with), the filter, the limits and Start capture, and warns what a capture sees');
await fieldOf('Protocol').locator('select').selectOption('icmp');
check(await fieldOf('Port').count() === 0, 'a protocol with no ports hides the port');
await fieldOf('Protocol').locator('select').selectOption('tcp');
await host().fill('example.com'); await capBtn().click();
check(/filters by IP address/.test(await page.locator('.rt-diag .rt-error').innerText()) && !mock.starts.some(s => s.tool === 'capture'), 'a name is refused in the form: a capture filters by address');
await host().fill('192.168.1.50'); await fieldOf('Port').locator('input').fill('443');
check(await fieldOf('Advanced filter (optional)').count() === 1 && await fieldOf('Advanced filter (optional)').locator('input').getAttribute('placeholder') === 'e.g. not port 443', 'the form has an advanced filter field for a tcpdump expression');
await fieldOf('Advanced filter (optional)').locator('input').fill('port 80; reboot'); await capBtn().click();
check(/advanced filter may only hold letters/.test(await page.locator('.rt-diag .rt-error').innerText()) && !mock.starts.some(s => s.tool === 'capture'), 'shell characters in the advanced filter are refused in the form');
await fieldOf('Advanced filter (optional)').locator('input').fill('-w /tmp/x'); await capBtn().click();
check(/must not start with "-"/.test(await page.locator('.rt-diag .rt-error').innerText()), 'an expression that starts like an option is refused');
await fieldOf('Advanced filter (optional)').locator('input').fill('not port 22');
await capBtn().click();
const capCounts = new Set();
for (let i = 0; i < 100 && !(await page.locator('.rt-state .badge').count()); i++) { capCounts.add(await page.locator('.rt-captable tbody tr').count()); await page.waitForTimeout(60); }
await waitDone();
check(j(mock.starts.at(-1)) === j({ tool: 'capture', iface: 'br-lan', proto: 'tcp', host: '192.168.1.50', port: 443, filter: 'not port 22', seconds: 30, packets: 2000, snaplen: 96 }), 'the interface, the filter (with the advanced expression) and the limits are sent', j(mock.starts.at(-1)));
check([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].some(n => capCounts.has(n)) && await page.locator('.rt-captable tbody tr').count() === 12, 'packets appear in the table as they arrive', j([...capCounts]));
check(/Packet capture · br-lan · tcp and host 192\.168\.1\.50 and port 443 and \(not port 22\)/.test((await page.locator('.rt-result-slot .rt-result > .card-header').innerText()).replace(/\s+/g, ' ')) && /tcpdump -i br-lan tcp and host 192\.168\.1\.50 and port 443 and \(not port 22\) \(30 s, up to 2000 packets, 96 bytes each\)/.test(await page.locator('.rt-result-slot .rt-result > .card-header .card-subtitle').innerText()), 'the header names the interface and the filter, and shows the limits');
check(await stat('Packets captured') === '24' && await stat('Matched the filter') === '30' && await stat('Dropped by the kernel') === '0' && await stat('New connections (SYN)') === '1' && await stat('Resets (RST)') === '1' && await page.locator('.rt-stat.ok').count() === 1, 'the summary: packets captured, matched by the filter, dropped by the kernel (none, in green), connection attempts and resets');
const capRows = await page.locator('.rt-captable tbody tr').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
check(/^0\.000000 TCP 192\.168\.1\.50:54321 93\.184\.216\.34:443 0 Flags \[S\]/.test(capRows[0]) && /^0\.500000 TCP 192\.168\.1\.50:54400 10\.0\.0\.5:22 0 Flags \[R\.\]/.test(capRows[4]) && /ARP 192\.168\.1\.50 192\.168\.1\.1 28 Request who-has/.test(capRows[9]) && /^1\.100000 UDP 1\.2\.3\.4:51820 5\.6\.7\.8:51820 148 wan In UDP, length 148/.test(capRows[10]) && await page.locator('.rt-captable tr.rt-rst').count() === 1, 'each packet shows its time, protocol, both endpoints with ports and length; the reset is marked', capRows.slice(0, 3).join(' | '));
check(/Busiest conversations/.test(await page.locator('.rt-cap-talkers').innerText()) && /192\.168\.1\.50 ↔ 93\.184\.216\.34 · 4 packets · 517 B/.test((await page.locator('.rt-cap-talkers').innerText()).replace(/\s+/g, ' ')) && /TCP 6/.test((await page.locator('.rt-cap-protos').innerText()).replace(/\s+/g, ' ')), 'the busiest conversations and the protocols are listed');
check(/table and the figures cover the first 12 packets; the file has all 24/.test(await page.locator('.rt-findings').innerText()), 'when the table holds fewer packets than the file, the page says so');
await shot('capture');
const dlWait = page.waitForEvent('download');
await page.locator('button:has-text("Download .pcap")').click();
const dl = await dlWait;
check(/^capture-br-lan-\d{8}-\d{6}\.pcap$/.test(dl.suggestedFilename()) && j(mock.downloads.map(d => d.from)) === j([0, 100]) && Buffer.compare(fs.readFileSync(await dl.path()), PCAP_BYTES) === 0, 'Download .pcap fetches the file in two pieces and hands the browser the same bytes', j([dl.suggestedFilename(), mock.downloads]));
await page.waitForFunction(() => /Downloaded|Download \.pcap/.test(document.querySelector('.rt-mtr-actions .btn')?.textContent ?? ''), null, { timeout: 5000 });
await fieldOf('Duration').locator('select').selectOption('300');
await capBtn().click();
await page.locator('.rt-captable tbody tr').first().waitFor({ timeout: 10000 });
check(await page.locator('.rt-running').count() === 1 && await stopBtn().isVisible() && /Stop capture/.test(await stopBtn().innerText()) && await page.locator('button:has-text("Download .pcap")').count() === 0, 'a running capture shows Stop capture, the packets so far, and no download yet');
await stopBtn().click(); await waitDone(/Stopped/);
check(/^Stopped/.test(await badgeText()) && await page.locator('button:has-text("Download .pcap")').count() === 1, 'Stop ends it as stopped, and the file can be downloaded');
await fieldOf('Duration').locator('select').selectOption('30');
await host().fill('');

console.log('\n== tools the router does not have ==');
mock.mtr = false; mock.kdig = false; mock.iperf3 = false; mock.capture = false;
page = await open();
check((await toolNames()).join() === 'Connectivity check,Ping,Traceroute / MTR,DNS,TLS certificate,Wake-on-LAN', 'the DNS trace, the packet capture and the iperf3 server are not offered without mtr, kdig, tcpdump and iperf3');
mock.mtr = true; mock.kdig = true; mock.iperf3 = true; mock.capture = true;
page = await open();

console.log('\n== a refused start ==');
await tool('Ping').click(); await host().fill('refused.example'); await runBtn().click();
await page.locator('.rt-result-slot .rt-error').waitFor({ timeout: 10000 });
check(/3 diagnostics are already running/.test(await resultText()) && /^Failed \d+ s$/.test(await badgeText()) && await runBtn().isVisible(), 'the plugin\'s refusal is shown as the result (status Failed, the reason in the body) and the form is free again');

console.log('\n== leaving the page and coming back ==');
await runFor('Ping', 'slow.example', false);
await page.waitForFunction(() => document.querySelectorAll('.rt-pt').length >= 2, null, { timeout: 15000 });
await page.evaluate(() => { location.hash = '#routing'; });
await page.waitForSelector('.rt-lookup button:has-text("Look up")');
await page.waitForTimeout(800);
const away = mock.reads; await page.waitForTimeout(1600);
check(mock.reads === away, 'polling stops while another page is open');
await page.evaluate(() => { location.hash = '#toolbox'; });
await page.waitForSelector('.rt-running');
const back = mock.reads; const barsBefore = await page.locator('.rt-pt').count();
await page.waitForFunction(n => document.querySelectorAll('.rt-pt').length > n, barsBefore, { timeout: 10000 });
check(mock.reads > back && /Ping · slow\.example/.test(await resultText()) && await host().inputValue() === 'slow.example' && await stopBtn().isVisible(), 'the job and the form are still there, and the reading resumes');

console.log('\n== a job in the middle of the page ==');
await page.waitForTimeout(600);
check(await page.locator('.rt-running').count() === 1 && await stopBtn().isVisible(), 'the job carries on');
await stopBtn().click(); await waitDone(/Stopped/);

console.log('\n== a login that may not run diagnostics ==');
const limited = clone(acls);
limited.ubus['flab.diag'] = (limited.ubus['flab.diag'] ?? []).filter(m => !['start', 'stop'].includes(m));
const p2 = await open(limited);
check(await p2.locator('.rt-diag button:has-text("Run")').isDisabled() && /not allowed to run diagnostics/.test(await p2.locator('.rt-diag').innerText()), 'Run is disabled and the page says why');
await p2.locator('.rt-seg .seg-tab', { has: p2.locator('.rt-tool-name', { hasText: 'Wake-on-LAN' }) }).click();
check(await p2.locator('.rt-diag button:has-text("Run")').isEnabled(), 'waking a host is its own permission: a login that may not start tools can still use it');
await p2.close();
const noWake = clone(acls);
noWake.ubus['flab.diag'] = (noWake.ubus['flab.diag'] ?? []).filter(m => m !== 'wake');
const p3 = await open(noWake);
await p3.locator('.rt-seg .seg-tab', { has: p3.locator('.rt-tool-name', { hasText: 'Wake-on-LAN' }) }).click();
check(await p3.locator('.rt-diag button:has-text("Run")').isDisabled() && /not allowed to run diagnostics/.test(await p3.locator('.rt-diag').innerText()), 'a login without the wake permission cannot run it');
await p3.close();

console.log('\n== a router without openssl ==');
mock.openssl = false;
page = await open();
check((await toolNames()).join() === 'Connectivity check,Ping,Traceroute / MTR,DNS,Packet capture,iperf3 server,Wake-on-LAN', 'the certificate check is not offered without openssl');
mock.openssl = true;
mock.wol = '';
page = await open();
check((await toolNames()).join() === 'Connectivity check,Ping,Traceroute / MTR,DNS,TLS certificate,Packet capture,iperf3 server', 'Wake-on-LAN is not offered on a router that has neither etherwake nor socat');
mock.wol = 'etherwake';
mock.openssl = true;

console.log('\n== busybox nslookup only ==');
mock.dnsTool = 'nslookup';
page = await open();
await tool('DNS').click(); await dnsMethod('dns');
check(await page.locator('.rt-note').count() === 0, 'no note for a record type nslookup can show (A)');
await fieldOf('Record type').locator('select').selectOption('MX');
check(/only has busybox nslookup, which cannot show MX records in full/.test(await page.locator('.rt-note').innerText()), 'for MX the page explains the limit and how to fix it');
await fieldOf('Record type').locator('select').selectOption('PTR');
check(await page.locator('.rt-note').count() === 0, 'PTR works in nslookup, so no note');
await host().fill('example.com'); await fieldOf('Record type').locator('select').selectOption('A'); await runBtn().click(); await waitDone();
check(/4 answers/.test(await page.locator('.rt-dnshead').innerText()), 'nslookup output is counted too', await page.locator('.rt-dnshead').innerText());

console.log('\n== dark theme ==');
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForTimeout(300);
await shot('dark');
await runFor('Ping', 'lossy.example'); await shot('dark-ping');
await tool('DNS').click(); await dnsMethod('trace'); await host().fill('www.example.com'); await runBtn().click(); await waitDone(); await shot('dark-dnstrace');
await tool('Traceroute').click(); await routeMethod('mtr'); await host().fill('1.1.1.1'); await runBtn().click(); await waitDone(); await shot('dark-mtr');
await tool('TLS certificate').click(); await host().fill('example.com'); await runBtn().click(); await waitDone(); await shot('dark-tls');
await tool('iperf3 server').click(); await page.locator('.rt-diag button:has-text("Start server")').click(); await page.waitForFunction(() => document.querySelectorAll('.rt-iperf-history tbody tr').length >= 3, null, { timeout: 20000 }); await shot('dark-iperf');
await page.locator('.rt-diag button:has-text("Stop server")').click(); await waitDone(/Stopped/);
await page.emulateMedia({ colorScheme: 'light' });

check(mock.writes.length === 0, 'nothing was written to the router', mock.writes.join());
check(errors.length === 0, 'no console or page errors', errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall Toolbox browser checks passed');
process.exit(failed ? 1 : 0);
