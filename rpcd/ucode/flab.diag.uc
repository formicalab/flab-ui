#!/usr/bin/ucode
//
// rpcd ucode plugin that runs network diagnostics (ping, traceroute, mtr, DNS lookups, a DNS trace from the root servers,
// certificate checks, packet captures) and an iperf3 server as background jobs and streams their output:
//   ubus call flab.diag status
//   ubus call flab.diag start '{"tool":"ping","host":"1.1.1.1","count":4}'
//   ubus call flab.diag start '{"tool":"iperf","minutes":2}'
//   ubus call flab.diag read '{"id":"<id from start>","from":0}'
//   ubus call flab.diag download '{"id":"<id of a capture>","from":0}'
//   ubus call flab.diag stop '{"id":"<id from start>"}'
//   ubus call flab.diag wake '{"mac":"aa:bb:cc:dd:ee:ff","iface":"br-lan"}'
//
// `wake` is not a job: it sends one Wake-on-LAN magic packet (etherwake when the router has it, else a UDP broadcast
// through socat) and returns at once. The MAC address is validated as six hex pairs and the interface must be a
// safe name of an existing network device before either reaches a command.
//
// rpcd runs plugins in-process, so a call that waited for a ten-second ping (or a traceroute) would hold up every
// other call, including the page's own polling. `start` therefore launches the tool detached and returns at once
// with a job id; the tool writes into /var/run/flab-diag/<id>/out, and `read` returns what has been written so far, so
// the page shows the output as it arrives. `stop` ends a running job. A finished job is removed ten minutes after it ended, when a
// later `start` sweeps the directory (there is no timer).
// The handlers also run in the deferred workers of flab.worker; `start`, `stop` and `wake` are serialized there.
//
// Everything that reaches the shell is validated first, because the request comes from a browser:
//   - the target is a host name or an address made of letters, digits, ".", ":", "_" and "-", and does not start
//     with "-" (it could be taken for an option);
//   - the source is such an address or an interface name; numbers are checked against fixed ranges (a value outside is refused);
//   - the tool, the address family, the traceroute method and the DNS record type come from allow-lists, and the
//     name-resolution switch must be a real boolean.
// The tools are fixed (busybox ping and traceroute, mtr, the first of dig, kdig, drill and nslookup that exists, openssl and
// tcpdump), the argument list or script is built from validated values only, and the job id is generated here and
// checked again whenever it comes back from the browser. `timeout` caps every job. The script tools (the TLS check, the
// DNS comparison, the DNS trace, a traceroute or mtr run with AS lookups, the packet capture and the connectivity check)
// write a script owned by this plugin into the job directory; the only values in it from the request are the validated
// words above, whose character sets hold no quote, space or other shell metacharacter. The iperf3 server
// is the one job that waits for outside clients: its port is at least 1024, the address it listens on must be one of the
// router's own, only one runs at a time and `timeout` ends it after the minutes chosen. A capture file holds other
// hosts' traffic, which is why `download` is a write-section method of the ACL (as `start` is).

'use strict';
import { deferred } from 'flab.worker';
import { launch_job, MAX_JOB_OUTPUT } from 'flab.jobs';
import { command_line, int_in, is_address, valid_host } from 'flab.diag-validation';
import { download_job, new_job_id, read_job, stop_job, sweep_jobs } from 'flab.diag-jobs';

import { run, command_result, uci_all, ubus_call, as_list, odhcpd_leases, safe_ifname, whole, installed_commands } from 'flab.util';
import { connect } from 'ubus';
import { mkdir, readfile, writefile, lsdir } from 'fs';

// Where the jobs live (tmpfs): one directory per job with `out` (the output), `pid` and `rc` (the exit code).
const ROOT = getenv('FLAB_DIAG_ROOT') ?? '/var/run/flab-diag';
// At most this many jobs run at once, and only this many job directories are kept.
const MAX_RUNNING = 3;
const MAX_JOBS = 12;
// Seconds a finished job stays readable.
const KEEP = 600;
// The most output `read` returns in one reply.
const MAX_OUTPUT = 65536;
// The seconds each tool may run before `timeout` ends it. A ping, an mtr run and an iperf3 server have no fixed limit: it
// follows from the number of pings, the cycles or the minutes asked for, so the `ping` and `mtr` entries are only reported by
// `status` and never applied.
const LIMITS = { ping: 25, traceroute: 60, dns: 15, tls: 25, compare: 60, check: 75, trace: 60, mtr: 15 };
// The tools `start` accepts.
const TOOLS = [ 'ping', 'traceroute', 'dns', 'tls', 'compare', 'check', 'trace', 'mtr', 'iperf', 'capture' ];
// The protocols s_client can upgrade to TLS in (STARTTLS), ALPN offers, group presets, and the most servers one comparison asks.
const STARTTLS = [ 'smtp', 'imap', 'pop3', 'ftp' ];
const TLS_ALPNS = [ 'h2,http/1.1', 'h2', 'http/1.1' ];
const TLS_GROUPS = {
	pq: 'X25519MLKEM768:SecP256r1MLKEM768:SecP384r1MLKEM1024:MLKEM768:X25519:secp256r1:secp384r1',
	'pq-only': 'X25519MLKEM768:SecP256r1MLKEM768:SecP384r1MLKEM1024:MLKEM768:MLKEM1024',
	classical: 'X25519:secp256r1:X448:secp384r1:secp521r1',
};
const MAX_SERVERS = 6;
// The name the connectivity check looks up and connects to when none is given.
const CHECK_HOST = 'example.com';
// DNS record types and query transports the page offers.
const TYPES = [ 'A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA', 'PTR', 'SRV', 'CAA' ];
const DNS_PROTOS = [ 'udp', 'tcp', 'tls', 'quic', 'https' ];
// Refusals shared by the builders. Declared up here: a function sees only the constants declared above it.
const NOT_A_TYPE = {
	error: 'The record type is not one of ' + join(', ', TYPES) + '.',
	key: 'The record type is not one of {types}.', vars: { types: join(', ', TYPES) },
};
const NO_DNS_TOOL = 'The router has no DNS lookup tool (dig, kdig, drill or nslookup).';
// How many pings one run may send, and the range of mtr cycles (one probe per hop and second each).
const MAX_PINGS = 60;
const MTR_CYCLES = [ 3, 60, 10 ];
// The packet sizes mtr accepts here, headers included.
const MTR_SIZE = [ 28, 1400 ];
// The minutes an iperf3 server may stay up (the page offers these), its default port and the lowest port it may use.
const IPERF_MINUTES = [ 1, 2, 5, 15, 30 ];
const IPERF_PORT = 5201;
const IPERF_MIN_PORT = 1024;
// The most hop addresses one traceroute looks up the autonomous system of.
const MAX_ASN = 30;
const MAX_WHOIS = 8;
// What a packet capture may be asked for: the durations and packet counts (the page offers lists, the plugin accepts any
// value up to the maximum), the capture sizes per packet, the protocols of the filter, how many packets are shown as text
// and the size limit of the job's files, in 512 byte blocks. The largest capture (20000 packets of 1514 bytes) is about
// 30 MB, and the limit leaves room for it; the file lives in tmpfs, so only the newest capture is kept.
const CAPTURE_SECONDS = [ 10, 30, 60, 120, 300 ];
const CAPTURE_PACKETS = [ 100, 500, 2000, 10000, 20000 ];
const CAPTURE_SNAPLEN = [ 96, 256, 1514 ];
const CAPTURE_PROTOS = [ 'tcp', 'udp', 'icmp', 'icmp6', 'arp' ];
const CAPTURE_SHOWN = 1000;
const CAPTURE_FSIZE = 70000;
// Minimum free space (KiB) kept untouched in /tmp so a capture in tmpfs cannot starve rpcd, ubus or DHCP leases.
const CAPTURE_MIN_FREE_KB = 8192;
// The advanced filter: a tcpdump (BPF) expression of at most this many characters, made of these characters only (no
// quotes, backslashes, `$`, backticks, `;` or line breaks, so it stays one harmless word inside single quotes), not
// starting with "-" (and passed after `--` anyway, so it can never be taken for an option).
const CAPTURE_FILTER_MAX = 200;
const CAPTURE_FILTER_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .:/_()!&|=<>[],-';
// The bytes of the capture file one `download` reply returns (the reply carries them as base64).
const DOWNLOAD_CHUNK = 196608;
// The process names of everything a job can run (/proc/<pid>/comm), checked before `stop` sends a kill.
const OURS = [ 'timeout', 'ping', 'ping6', 'traceroute', 'traceroute6', 'nslookup', 'dig', 'kdig', 'drill', 'mtr', 'mtr-packet', 'iperf3', 'tcpdump' ];

//#region Tools

// `key` with its {name} placeholders filled from `vars`.
function fill(key, vars) {
	return replace(key, /\{([a-z_]+)\}/g, (m, name) => '' + vars[name]);
}

// A refusal whose sentence carries values: `error` is the English text, `key` and `vars` let the page translate it.
function refuse(key, vars) {
	return { error: fill(key, vars), key, vars };
}

// A command line with words added to it: `display` is the English text, `command_key` and `command_vars` translate it.
function words(key, vars) {
	return { display: fill(key, vars), command_key: key, command_vars: vars };
}

// Whether the command `cmd` is installed. Only fixed names from this file are passed, never a request value.
function have(cmd) {
	return trim(run(`command -v ${cmd} 2>/dev/null`) ?? '') != '';
}

// The first of `list` that is installed ('' when none is). `known` is an optional { command: bool } map from an earlier
// probe, so `status` does not spawn a shell for a command it has already looked for.
function first_tool(list, known) {
	for (let t in list)
		if (known?.[t] ?? have(t))
			return t;
	return '';
}

// The DNS tool the router uses: dig, kdig and drill answer every record type properly; busybox nslookup is the last
// resort and cannot show MX, SRV and similar records in full.
function dns_tool(known) {
	return first_tool([ 'dig', 'kdig', 'drill', 'nslookup' ], known);
}

// Which DNS query transports this router's installed tools support ('udp' is always available when any DNS tool exists;
// 'tcp' needs dig or kdig; 'tls', 'quic' and 'https' are probed from `kdig -h`).
function dns_protos(tools) {
	if (dns_tool(tools) == '')
		return [];
	let out = [ 'udp' ];
	if (tools.dig || tools.kdig)
		push(out, 'tcp');
	if (tools.kdig) {
		let help = run('kdig -h 2>&1') ?? '';
		for (let p in [ 'tls', 'quic', 'https' ])
			if (index(help, `+[no]${p}`) >= 0)
				push(out, p);
	}
	return out;
}

// Validates the requested DNS transport (`a.proto`, default 'udp') and selects the matching lookup binary.
function resolve_dns_proto(a) {
	let proto = (a.proto == null || a.proto == '') ? 'udp' : a.proto;
	if (type(proto) != 'string' || index(DNS_PROTOS, proto) < 0)
		return refuse('The DNS protocol must be one of {protos}.', { protos: join(', ', DNS_PROTOS) });
	if (proto == 'udp') {
		let tool = dns_tool();
		return tool == '' ? { error: NO_DNS_TOOL } : { tool, proto };
	}
	if (proto == 'tcp') {
		let tool = first_tool([ 'dig', 'kdig' ]);
		return tool == '' ? { error: 'DNS over TCP needs dig or kdig, which this router does not have.' } : { tool, proto };
	}
	if (!have('kdig') || index(run('kdig -h 2>&1') ?? '', `+[no]${proto}`) < 0)
		return refuse('DNS over {name} needs kdig with +{proto} support, which this router does not have.', { name: uc(proto), proto });
	return { tool: 'kdig', proto };
}

// The argument list of a ping from the request: [ argv ] or { error }. The run lasts `count` seconds (one ping a second)
// plus a margin, so the deadline and the time limit follow the count.
function build_ping(a) {
	let count = int_in(a.count, 1, MAX_PINGS, 4), size = int_in(a.size, 0, 1400, 56);
	if (count == null)
		return refuse('The number of pings must be between 1 and {max}.', { max: MAX_PINGS });
	if (size == null)
		return { error: 'The packet size must be between 0 and 1400 bytes.' };
	let argv = [ 'ping', '-c', count, '-W', 2, '-w', count + 5, '-s', size ];
	if (a.family == '4' || a.family == '6')
		push(argv, `-${a.family}`);
	if (a.source != null && a.source != '') {
		if (!is_address(a.source) && !safe_ifname(a.source))
			return { error: 'The source must be an address or an interface name.' };
		push(argv, '-I', a.source);
	}
	push(argv, a.host);
	return { argv, limit: count + 10 };
}

//#region iperf3 server

// The firewall zones as fw4 sees them, each with `input` set to what it does with traffic addressed to the router
// (ACCEPT, REJECT or DROP; the firewall default when the zone sets none).
function firewall_zones() {
	let fallback = 'REJECT';
	let zones = [];
	for (let name, s in uci_all('firewall')) {
		if (s['.type'] == 'defaults')
			fallback = s.input ?? fallback;
		else if (s['.type'] == 'zone')
			push(zones, s);
	}
	return map(zones, (z) => ({ ...z, input: uc(z.input ?? fallback) }));
}

// The router's own addresses with the firewall zone each one is in and what that zone does with traffic addressed to the
// router: [{ iface, device, ip, family, zone, input }] (an interface in no zone gets REJECT, which is what fw4 does with
// it). `zones` is firewall_zones(). Loopback and link-local addresses are left out, and so are interfaces that are down.
function own_addresses(zones) {
	let dump = ubus_call(connect(), 'network.interface', 'dump', {}) ?? {};
	let out = [];
	for (let i in dump.interface ?? []) {
		if (i.interface == 'loopback' || !i.up)
			continue;
		let zone = null;
		for (let z in zones)
			if (index(as_list(z.network), i.interface) >= 0)
				zone = z;
		let base = { iface: i.interface, device: i.l3_device ?? i.device, zone: zone?.name, input: zone?.input ?? 'REJECT' };
		for (let a in i['ipv4-address'] ?? [])
			push(out, { ...base, ip: a.address, family: 4 });
		for (let a in i['ipv6-address'] ?? [])
			if (!match(a.address, /^fe[89ab]/i))
				push(out, { ...base, ip: a.address, family: 6 });
	}
	return out;
}

// What the page needs to offer an iperf3 server: the minutes it may run, the default port, the addresses clients would
// connect to, and `exposed`: the zones that masquerade (the ones facing the internet) and still accept traffic addressed to
// the router, because a server listening on every address would be reachable from outside through them.
function iperf_info() {
	let zones = firewall_zones();
	let exposed = map(filter(zones, (z) => (z.masq == '1' || z.name == 'wan') && z.input == 'ACCEPT'), (z) => z.name);
	return { minutes: IPERF_MINUTES, port: IPERF_PORT, min_port: IPERF_MIN_PORT, addresses: own_addresses(zones), exposed };
}

// The argument list of an iperf3 server that stops by itself after the chosen minutes. It prints one JSON event per line
// (--json-stream: the start of a test, an event per second, the end), flushed as it is produced. `bind` may name one of
// the router's own addresses to listen on only that one; without it the server listens on every address and the firewall
// decides who can reach it. Only one server runs at a time.
function build_iperf(a) {
	let minutes = int_in(a.minutes, 1, 30, 2);
	if (minutes == null || index(IPERF_MINUTES, minutes) < 0)
		return refuse('The server may run for {minutes} minutes.', { minutes: join(', ', IPERF_MINUTES) });
	let port = int_in(a.port, IPERF_MIN_PORT, 65535, IPERF_PORT);
	if (port == null)
		return refuse('The port must be between {min} and {max}.', { min: IPERF_MIN_PORT, max: 65535 });
	if (!have('iperf3'))
		return { error: 'The router has no iperf3.' };
	let argv = [ 'iperf3', '-s', '-p', port, '--json-stream', '--forceflush' ];
	if (a.bind != null && a.bind != '') {
		let own = filter(own_addresses(firewall_zones()), (x) => x.ip == a.bind);
		if (!length(own))
			return { error: 'The address to listen on must be one of the router\'s own addresses.' };
		push(argv, '-B', a.bind);
	}
	if (trim(run('pidof iperf3 2>/dev/null') ?? '') != '')
		return { error: 'An iperf3 server is already running on this router. Stop it first.' };
	let stops = minutes == 1 ? 'iperf3 -s -p {port}{bind} (stops after 1 minute)' : 'iperf3 -s -p {port}{bind} (stops after {minutes} minutes)';
	return { argv, limit: minutes * 60, ...words(stops, { port, bind: a.bind ? ` -B ${a.bind}` : '', minutes }) };
}

//#endregion

// The argument list of a DNS query with `tool` for `host` and record type `type_`, against `server` (null: the router's
// own resolver) over `proto` ('udp', 'tcp', 'tls', 'quic', 'https'). PTR on an address becomes a reverse lookup.
function dns_argv(tool, host, type_, server, proto) {
	let reverse = type_ == 'PTR' && is_address(host);
	if (tool == 'nslookup') {
		let argv = [ 'nslookup', `-type=${type_}`, host ];
		if (server != null)
			push(argv, server);
		return argv;
	}
	let argv = tool == 'dig' ? [ 'dig', '+time=3', '+tries=1' ] : (tool == 'kdig' ? [ 'kdig', '+time=3', '+retry=0' ] : [ 'drill' ]);
	if (proto != null && proto != '' && proto != 'udp')
		push(argv, `+${proto}`);
	if (server != null)
		push(argv, `@${server}`);
	if (reverse)
		push(argv, '-x', host);
	else
		push(argv, host, type_);
	return argv;
}

// The record type of a request: the requested one in upper case, 'A' when none is given, null when it is not in TYPES.
function record_type(a) {
	let t = a.type == null || a.type == '' ? 'A' : uc(a.type);
	return index(TYPES, t) < 0 ? null : t;
}

// The argument list of a DNS lookup with the best tool the router has. A server may be named (it must be a host
// name or an address), and `proto` may select TCP or encrypted DNS (DoT/DoQ/DoH via kdig).
function build_dns(a) {
	let dp = resolve_dns_proto(a);
	if (dp.error != null)
		return dp;
	let type_ = record_type(a);
	if (type_ == null)
		return NOT_A_TYPE;
	let server = a.server == null || a.server == '' ? null : a.server;
	if (server != null && !valid_host(server))
		return { error: 'The DNS server must be a host name or an address.' };
	return { argv: dns_argv(dp.tool, a.host, type_, server, dp.proto), limit: LIMITS.dns, tool: dp.tool };
}

//#endregion

//#region Scripts

// The functions every job script starts with. A job script prints its output in blocks: `blk <id> [detail ...]` opens
// one (`### BEGIN <id> <uptime> <detail>`), the command's output follows, and `end <exit code>` closes it
// (`### END <exit code> <uptime>`). `run <seconds> cmd ...`
// runs a command under `timeout` in the background and waits for it, so that a TERM sent to the script (Stop) ends the
// command at once instead of after it finishes. `cap <file> <seconds> cmd ...` does the same with the output kept in a
// file (and not printed). Nothing here uses a value from the browser.
const PRELUDE = `u() { cut -d' ' -f1 /proc/uptime; }
cpid=
trap 'kill $cpid 2>/dev/null; exit 143' TERM
blk() { id=$1; shift; printf '### BEGIN %s %s %s\\n' "$id" "$(u)" "$*"; }
end() { printf '\\n### END %s %s\\n' "$1" "$(u)"; }
run() { t=$1; shift; timeout "$t" "$@" 2>&1 & cpid=$!; wait $cpid; rc=$?; end $rc; }
cap() { f=$1; t=$2; shift 2; timeout "$t" "$@" >"$f" 2>&1 & cpid=$!; wait $cpid; return $?; }
`;

// The shell text that runs `argv` (validated words) under a time limit as one block: single quotes around every word
// keep it one word each, and the validators already refuse quotes.
function block(id, detail, seconds, argv) {
	return `blk ${id} ${detail ?? ''}\nrun ${seconds} ${join(' ', map(argv, (w) => `'${w}'`))}\n`;
}

// The option that makes s_client check the certificate against the name asked for: -verify_ip for an address,
// -verify_hostname for a name. An address is not sent as the SNI name.
function verify_options(name) {
	return is_address(name) ? `-verify_ip '${name}'` : `-servername '${name}' -verify_hostname '${name}'`;
}

// The `-connect` argument of s_client: an IPv6 address needs brackets, or openssl calls "host:port" ambiguous.
function connect_target(host, port) {
	return is_address(host) && index(host, ':') >= 0 ? `[${host}]:${port}` : `${host}:${port}`;
}

// The script of the connectivity check: the default routes (or the route on `iface` when a specific interface/tunnel is
// tested), the next hop (found the way the kernel would route to 1.1.1.1; a PPP link has no gateway address, so its peer
// address is used), pings of the gateway and of two public addresses, a lookup through the router's resolver and through a
// public one, the IPv6 equivalents, and a TLS handshake that also shows a wrong clock.
function check_script(tool, name, port, iface) {
	let s = PRELUDE;
	if (iface != null) {
		s += `blk route4
r4=$(/sbin/ip -4 route show default dev '${iface}' 2>/dev/null)
if [ -z "$r4" ]; then
  rg=$(/sbin/ip -4 route get 1.1.1.1 oif '${iface}' 2>/dev/null | head -n 1)
  gw4=$(echo "$rg" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
  if [ -n "$rg" ]; then
    if [ -n "$gw4" ]; then r4="default via $gw4 dev ${iface}"; else r4="default dev ${iface}"; fi
  fi
fi
[ -n "$r4" ] && printf '%s\\n' "$r4"
end 0
blk route6
r6=$(/sbin/ip -6 route show default dev '${iface}' 2>/dev/null)
if [ -z "$r6" ]; then
  rg6=$(/sbin/ip -6 route get 2606:4700:4700::1111 oif '${iface}' 2>/dev/null | head -n 1)
  gw6=$(echo "$rg6" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
  if [ -n "$rg6" ]; then
    if [ -n "$gw6" ]; then r6="default via $gw6 dev ${iface}"; else r6="default dev ${iface}"; fi
  fi
fi
[ -n "$r6" ] && printf '%s\\n' "$r6"
end 0
route=$(/sbin/ip -4 route get 1.1.1.1 oif '${iface}' 2>/dev/null)
dev='${iface}'
gw=$(echo "$route" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
if [ -z "$gw" ]; then gw=$(/sbin/ip -4 addr show dev "$dev" 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="peer") {sub("/.*","",$(i+1)); print $(i+1); exit}}'); fi
blk gateway "$gw" "$dev"
if [ -n "$gw" ]; then run 8 ping -I '${iface}' -c 2 -W 2 -w 6 "$gw"; else echo "no next hop address"; end 2; fi
`;
		s += block('internet4', '1.1.1.1', 8, [ 'ping', '-4', '-I', iface, '-c', 2, '-W', 2, '-w', 6, '1.1.1.1' ]);
		s += block('internet4', '8.8.8.8', 8, [ 'ping', '-4', '-I', iface, '-c', 2, '-W', 2, '-w', 6, '8.8.8.8' ]);
		s += block('dns_router', name, 8, dns_argv(tool, name, 'A', null, 'udp'));
		if (tool == 'dig' || tool == 'kdig') {
			let pub = join(' ', map(dns_argv(tool, name, 'A', '1.1.1.1', 'udp'), (w) => `'${w}'`));
			s += `src4=$(/sbin/ip -4 -o addr show dev '${iface}' scope global 2>/dev/null | awk '{sub("/.*","",$4); print $4; exit}')\nblk dns_public '${name}'\nif [ -n "$src4" ]; then run 8 ${tool} -b "$src4" +time=3 ${tool == 'dig' ? '+tries=1' : '+retry=0'} '@1.1.1.1' '${name}' A; else run 8 ${pub}; fi\n`;
		} else {
			s += block('dns_public', name, 8, dns_argv(tool, name, 'A', '1.1.1.1', 'udp'));
		}
		s += block('internet6', '2606:4700:4700::1111', 8, [ 'ping', '-6', '-I', iface, '-c', 2, '-W', 2, '-w', 6, '2606:4700:4700::1111' ]);
		s += block('dns6', name, 8, dns_argv(tool, name, 'AAAA', null, 'udp'));
	} else {
		s += `blk route4\n/sbin/ip -4 route show default 2>&1\nend 0\n`;
		s += `blk route6\n/sbin/ip -6 route show default 2>&1\nend 0\n`;
		s += `route=$(/sbin/ip -4 route get 1.1.1.1 2>/dev/null)
dev=$(echo "$route" | awk '{for(i=1;i<=NF;i++) if($i=="dev") {print $(i+1); exit}}')
gw=$(echo "$route" | awk '{for(i=1;i<=NF;i++) if($i=="via") {print $(i+1); exit}}')
if [ -z "$gw" ] && [ -n "$dev" ]; then gw=$(/sbin/ip -4 addr show dev "$dev" 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="peer") {sub("/.*","",$(i+1)); print $(i+1); exit}}'); fi
blk gateway "$gw" "$dev"
if [ -n "$gw" ]; then run 8 ping -c 2 -W 2 -w 6 "$gw"; else echo "no next hop address"; end 2; fi
`;
		s += block('internet4', '1.1.1.1', 8, [ 'ping', '-4', '-c', 2, '-W', 2, '-w', 6, '1.1.1.1' ]);
		s += block('internet4', '8.8.8.8', 8, [ 'ping', '-4', '-c', 2, '-W', 2, '-w', 6, '8.8.8.8' ]);
		s += block('dns_router', name, 8, dns_argv(tool, name, 'A', null, 'udp'));
		s += block('dns_public', name, 8, dns_argv(tool, name, 'A', '1.1.1.1', 'udp'));
		s += block('internet6', '2606:4700:4700::1111', 8, [ 'ping', '-6', '-c', 2, '-W', 2, '-w', 6, '2606:4700:4700::1111' ]);
		s += block('dns6', name, 8, dns_argv(tool, name, 'AAAA', null, 'udp'));
	}
	s += `blk tls ${name} ${port}\ncap tls.raw 12 openssl s_client -connect '${connect_target(name, port)}' ${verify_options(name)} </dev/null\nrc=$?\ncat tls.raw\nend $rc\n`;
	return s;
}

// The script of the DNS comparison: the same question put to each server in turn, one block per server.
function compare_script(tool, name, type_, servers, proto) {
	let s = PRELUDE;
	for (let server in servers)
		s += block('server', server, 8, dns_argv(tool, name, type_, server == 'router' ? null : server, proto));
	return s;
}

// awk filter for `openssl s_client -trace -showcerts`: strips verbose TLS record/ASN.1 dumps so Raw output stays clean
// while summarizing the exact ClientHello offers (and ServerHello IANA cipher + HelloRetryRequest) under `### OFFERED`.
// Contains no single quotes so the shell can wrap it in single quotes.
const TLS_TRACE_AWK = `
/^(Sent|Received) TLS Record$/ { intrace = 1; sec = ""; ext = ""; next }
intrace && /^---$/ { intrace = 0 }
intrace && (/^depth=/ || /^verify / || /^[0-9A-Fa-f]+:error:/ || /^connect:/ || /^Can.t use /) { print; next }
intrace {
  if (/^    ClientHello,/) { ch++; cur_ch = ch; in_sh = 0; sec = ""; ext = ""; next }
  if (/^    ServerHello,/) { cur_ch = 0; in_sh = 1; sec = ""; ext = ""; next }
  if (in_sh && /^      cipher_suite [{]0x/) {
    sc = $0; sub(/^.*[}] /, "", sc); sub(/ +$/, "", sc)
    picked_cipher = sc; next
  }
  if (in_sh && /^    [A-Za-z]/) { in_sh = 0 }
  if (cur_ch == 1) {
    if (/^      client_version=.*[(]TLS /) {
      cv = $0; sub(/^.*[(]/, "", cv); sub(/[)].*$/, "", cv); fallback_ver = cv; next
    }
    if (/^      cipher_suites /) { sec = "ciphers"; ext = ""; next }
    if (/^      compression_methods /) { sec = ""; next }
    if (/^      extensions,/) { sec = "ext"; ext = ""; next }
    if (sec == "ciphers" && match($0, /[{]0x[0-9A-Fa-f]+, 0x[0-9A-Fa-f]+[}] [^ ]+/)) {
      line = $0; sub(/^.*[}] /, "", line); sub(/ +$/, "", line)
      ciphers = ciphers ? ciphers "|" line : line; next
    }
    if (sec == "ext" && /^        extension_type=/) {
      ext = $0; sub(/^        extension_type=/, "", ext); sub(/[(].*/, "", ext); next
    }
    if (sec == "ext" && ext == "supported_groups" && /^          [^ ]/) {
      g = $0; sub(/^ +/, "", g); sub(/ [(][0-9]+[)]$/, "", g); sub(/ [(]P-[0-9]+[)]$/, "", g)
      groups = groups ? groups "|" g : g; next
    }
    if (sec == "ext" && ext == "signature_algorithms" && /^          [^ ]/) {
      sa = $0; sub(/^ +/, "", sa); sub(/ [(]0x[0-9A-Fa-f]+[)]$/, "", sa)
      sigalgs = sigalgs ? sigalgs "|" sa : sa; next
    }
    if (sec == "ext" && ext == "supported_versions" && /^          TLS /) {
      v = $0; sub(/^ +/, "", v); sub(/ [(][0-9]+[)]$/, "", v)
      versions = versions ? versions "|" v : v; next
    }
    if (sec == "ext" && ext == "application_layer_protocol_negotiation" && /^          [^ ]/) {
      a = $0; sub(/^ +/, "", a)
      alpn = alpn ? alpn "|" a : a; next
    }
    if (sec == "ext" && ext == "key_share" && /^            NamedGroup: /) {
      ks = $0; sub(/^            NamedGroup: /, "", ks); sub(/ [(][0-9]+[)]$/, "", ks); sub(/ [(]P-[0-9]+[)]$/, "", ks)
      kshares = kshares ? kshares "|" ks : ks; next
    }
  }
  next
}
{ print }
END {
  if (ciphers || groups) {
    print "### OFFERED"
    if (!versions && fallback_ver) versions = fallback_ver
    if (versions) print "versions: " versions
    if (groups) print "groups: " groups
    if (kshares) print "key_shares: " kshares
    if (ciphers) print "ciphers: " ciphers
    if (picked_cipher) print "picked_cipher: " picked_cipher
    if (sigalgs) print "sigalgs: " sigalgs
    if (alpn) print "alpn: " alpn
    if (ch > 1) print "hrr: 1"
  }
}`;

// The script of the certificate check: the handshake with the full chain (plus ClientHello offers when `s_client -trace` is
// available), then `openssl x509` on every certificate the server sent (serial, SHA-256 fingerprint, alternative names, CA
// flag), each under a `### CERT n` line. s_client lists the certificates received, in the order received, even when the
// router's CA store could complete the chain. `sni` is the name sent to the server (null for an address), `starttls`, `alpn`
// and `groups` are allow-listed options or null.
function tls_script(host, port, sni, starttls, alpn, groups) {
	let s = PRELUDE;
	// The certificate is checked against the server name when there is one (also when the host is an address, as with a
	// server reached by its IP address that serves a certificate for its name), else against the address.
	let extra = sni != null ? `-servername '${sni}' -verify_hostname '${sni}'` : `-verify_ip '${host}'`;
	if (starttls != null)
		extra += ' -starttls ' + starttls;
	if (alpn != null)
		extra += ` -alpn '${alpn}'`;
	if (groups != null)
		extra += ` -groups '${groups}'`;
	s += `blk tls ${host} ${port}\necho "Client: $(openssl version 2>&1 | head -n 1)"\n`;
	s += `tflag=""\nif openssl s_client -help 2>&1 | grep -q -- '-trace'; then tflag="-trace"; fi\n`;
	s += `cap tls.raw 15 openssl s_client -connect '${connect_target(host, port)}' ${extra} $tflag -showcerts </dev/null\nrc=$?\n`;
	s += `if [ -n "$tflag" ]; then awk '${TLS_TRACE_AWK}' tls.raw > tls.clean; else cp tls.raw tls.clean; fi\ncat tls.clean\n`;
	s += `awk 'BEGIN{n=0} /-----BEGIN CERTIFICATE-----/{n++; f="cert" n ".pem"} f{print > f} /-----END CERTIFICATE-----/{close(f); f=""}' tls.clean\n`;
	s += `n=$(ls cert*.pem 2>/dev/null | wc -l); i=1\nwhile [ $i -le $n ]; do echo "### CERT $i"; openssl x509 -in cert$i.pem -noout -serial -fingerprint -sha256 2>&1; openssl x509 -in cert$i.pem -noout -ext subjectAltName,basicConstraints 2>&1; i=$((i + 1)); done\nend $rc\n`;
	return s;
}

// The first of dig and kdig that is installed ('' when neither is): the AS lookups use `+short`, which drill and nslookup
// do not have.
function asn_tool(known) {
	return first_tool([ 'kdig', 'dig' ], known);
}

// The awk program helpers of the AS lookup: priv4() marks addresses not worth looking up, rev4()/rev6() build the Team Cymru
// query name. The awk program that picks the addresses of a traceroute's output that are worth looking up: every public IPv4 and IPv6
// address once, each followed by the name of its Team Cymru origin record (the reversed address under
// origin.asn.cymru.com, or the reversed nibbles under origin6.asn.cymru.com). Private, shared, loopback, link-local and
// multicast addresses are skipped. It contains no single quote, so the shell can wrap it in single quotes.
const ASN_AWK = `function priv4(a,   p) { split(a, p, "."); return (p[1] == 10 || p[1] == 127 || p[1] == 0 || p[1] >= 224 || (p[1] == 172 && p[2] >= 16 && p[2] <= 31) || (p[1] == 192 && p[2] == 168) || (p[1] == 169 && p[2] == 254) || (p[1] == 100 && p[2] >= 64 && p[2] <= 127)) }
function rev4(a,   p) { split(a, p, "."); return p[4] "." p[3] "." p[2] "." p[1] ".origin.asn.cymru.com" }
function rev6(a,   k, head, tail, nh, nt, h, t, i, x, r) {
  k = index(a, "::")
  if (k) { head = substr(a, 1, k - 1); tail = substr(a, k + 2) } else { head = a; tail = "" }
  nh = (head == "") ? 0 : split(head, h, ":")
  nt = (tail == "") ? 0 : split(tail, t, ":")
  x = ""
  for (i = 1; i <= nh; i++) x = x substr("0000" h[i], length(h[i]) + 1)
  if (k) for (i = 1; i <= 8 - nh - nt; i++) x = x "0000"
  for (i = 1; i <= nt; i++) x = x substr("0000" t[i], length(t[i]) + 1)
  r = ""
  for (i = 32; i >= 1; i--) r = r substr(x, i, 1) "."
  return r "origin6.asn.cymru.com"
}
/^###/ { next }
/^traceroute to / { next }
{ for (i = 1; i <= NF; i++) { t = $i; gsub(/[()]/, "", t)
    if (t in seen) continue
    if (t ~ /^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+$/) { seen[t] = 1; if (!priv4(t)) print t, rev4(t) }
    else if (index(t, ":") && t ~ /^[0-9A-Fa-f:]+$/) { seen[t] = 1; if (t !~ /^(fe[89abAB]|f[cdCD])/ && t != "::1") print t, rev6(t) } } }`;

// The awk program that keeps, of a whois answer, the first object's range, network name, country and first description.
// It contains no single quote.
const WHOIS_AWK = `NF == 0 { if (n) exit; next }
/^%/ { next }
{ n = 1 }
/^(inetnum|inet6num|netname|country):/ || (/^descr:/ && !d) { if (/^descr:/) d = 1; print }`;

// The script of a traceroute or mtr run with AS lookups: the run itself (its output streams as usual, inside a block named
// `id`, for `seconds`), then parallel waves of TXT lookups at Team Cymru (`asn` blocks: the AS number, the prefix and the
// registry), parallel RIPE whois queries for the first MAX_WHOIS unannounced addresses (`net` blocks), and parallel AS-name
// lookups (`asname` blocks), emitted in deterministic order so `parseAsn` sees the exact block sequence without waiting for
// sequential timeouts. `argv` is the validated traceroute or mtr command, `tool` dig or kdig.
function trace_asn_script(tool, argv, id, seconds) {
	let s = PRELUDE;
	s += `set -f\nbgpids=\ntrap 'kill $bgpids $cpid 2>/dev/null; exit 143' TERM\n`;
	s += `blk ${id}\nrun ${seconds} ${join(' ', map(argv, (w) => `'${w}'`))}\n`;
	s += `awk '${ASN_AWK}' out > ips.all\nhead -n ${MAX_ASN} ips.all > ips.txt\nmkdir -p asn_q net_q asname_q\n`;
	s += `idx=0; batch=0; bgpids=\nwhile read ip rev; do\n  idx=$((idx + 1))\n  (timeout 4 ${tool} +short TXT "$rev" >"asn_q/$idx.out" 2>&1; echo $? >"asn_q/$idx.rc") &\n  bgpids="$bgpids $!"; batch=$((batch + 1))\n  if [ $batch -ge 10 ]; then wait; batch=0; bgpids=; fi\ndone < ips.txt\nwait; bgpids=\n`;
	s += `: > asns.txt; idx=0; nw=0\nwhile read ip rev; do\n  idx=$((idx + 1))\n  awk -F'|' 'NR == 1 { gsub(/[^0-9]/, "", $1); if ($1 != "") print $1 }' "asn_q/$idx.out" >> asns.txt\n  if ! grep -q '^"[0-9]' "asn_q/$idx.out" && [ $nw -lt ${MAX_WHOIS} ]; then\n    nw=$((nw + 1))\n    (timeout 6 sh -c '(printf "%s\\n" "$0"; sleep 1) | nc -w 4 whois.ripe.net 43' "$ip" </dev/null >"net_q/$idx.raw" 2>&1; echo $? >"net_q/$idx.rc") &\n    bgpids="$bgpids $!"\n  fi\ndone < ips.txt\nwait; bgpids=\n`;
	s += `idx=0\nwhile read ip rev; do\n  idx=$((idx + 1))\n  blk asn "$ip"\n  cat "asn_q/$idx.out"\n  read rc <"asn_q/$idx.rc" || rc=1\n  end "$rc"\n  if [ -f "net_q/$idx.rc" ]; then\n    blk net "$ip"\n    awk '${WHOIS_AWK}' "net_q/$idx.raw"\n    read wrc <"net_q/$idx.rc" || wrc=1\n    end "$wrc"\n  fi\ndone < ips.txt\n`;
	s += `sort -u asns.txt > asns.uniq\nbatch=0\nfor asn in $(cat asns.uniq); do\n  (timeout 4 ${tool} +short TXT "AS$asn.asn.cymru.com" >"asname_q/$asn.out" 2>&1; echo $? >"asname_q/$asn.rc") &\n  bgpids="$bgpids $!"; batch=$((batch + 1))\n  if [ $batch -ge 10 ]; then wait; batch=0; bgpids=; fi\ndone\nwait; bgpids=\n`;
	s += `for asn in $(cat asns.uniq); do\n  blk asname "$asn"\n  cat "asname_q/$asn.out"\n  read nrc <"asname_q/$asn.rc" || nrc=1\n  end "$nrc"\ndone\n`;
	return s;
}

// The awk program that reads one answer of a DNS query and says what the trace does next, one line per candidate: `done`
// (an answer, or a negative answer from the authority), `fail <rcode>` (REFUSED, SERVFAIL, ...), `cname <target>` (the
// answer is an alias to start over for), or the name servers of a referral, those with an address in the additional
// section first as `next <address> <name> <zone>`, then the others as `lookup <name> <zone>`. `want` is the record type
// asked for, `fam` the -4 or -6 that picks which glue addresses count. It contains no single quote.
const TRACE_AWK = `/^;; ->>HEADER<<-/ { st = $0; sub(/.*status: /, "", st); sub(/;.*/, "", st); next }
/^;; ANSWER SECTION:/ { s = "an"; next }
/^;; AUTHORITY SECTION:/ { s = "au"; next }
/^;; ADDITIONAL SECTION:/ { s = "ad"; next }
/^;/ { s = ""; next }
NF < 5 { next }
s == "an" && $4 != "RRSIG" { an++; if ($4 == want) hit = 1; else if ($4 == "CNAME") cn = $5 }
s == "au" && $4 == "NS" { ns[++nn] = $5; zone = $1 }
s == "ad" && (($4 == "A" && fam == "-4") || ($4 == "AAAA" && fam == "-6")) { if (!($1 in glue)) glue[$1] = $5 }
END {
  if (st == "REFUSED" || st == "SERVFAIL" || st == "FORMERR" || st == "NOTIMP") { print "fail " st; exit }
  if (hit) { print "done"; exit }
  if (an && cn) { print "cname " cn; exit }
  if (an || !nn) { print "done"; exit }
  for (i = 1; i <= nn; i++) if (ns[i] in glue) print "next " glue[ns[i]] " " ns[i] " " zone
  for (i = 1; i <= nn; i++) if (!(ns[i] in glue)) print "lookup " ns[i] " " zone
}`;

// The body of the DNS trace script (the name, the record type and the address family are set in front of it). It asks a
// root server, then follows the referrals down to the server that answers, one `step` block per query (the raw answer of
// kdig, which prints who answered and how long it took), a `lookup` block for a name server that came without an address
// (asked of the router's own resolver), a `cname` block when the answer is an alias and the trace starts over for its
// target, and at the end a `resolver` block with what the router's own resolver says. A server that does not answer is
// replaced by the next one of the same referral; three failures in a row end the trace. Names that came from the network
// are only ever used inside double quotes and never start a command line option.
const TRACE_BODY = `set -f
roots() {
  if [ "$F" = "-6" ]; then
    { echo "next 2001:503:ba3e::2:30 a.root-servers.net ."; echo "next 2001:500:2::c c.root-servers.net ."; echo "next 2001:500:2f::f f.root-servers.net ."; echo "next 2001:dc3::35 m.root-servers.net ."; } > cand
  else
    { echo "next 198.41.0.4 a.root-servers.net ."; echo "next 192.33.4.12 c.root-servers.net ."; echo "next 192.5.5.241 f.root-servers.net ."; echo "next 202.12.27.33 m.root-servers.net ."; } > cand
  fi
}
if [ "$F" = "-6" ]; then RT=AAAA; else RT=A; fi
n=0; cn=0; fails=0
roots
while [ $n -lt 18 ] && [ -s cand ]; do
  line=$(head -n 1 cand)
  tail -n +2 cand > cand.t; mv cand.t cand
  set -- $line
  if [ "$1" = "lookup" ]; then
    case "$2" in -*) continue ;; esac
    blk lookup "$2" "$3"
    cap l.out 6 kdig +short "$2" $RT
    rc=$?
    cat l.out
    end $rc
    addr=$(grep -E '^[0-9a-fA-F:.]+$' l.out | head -n 1)
    if [ -z "$addr" ]; then continue; fi
    set -- next "$addr" "$2" "$3"
  fi
  n=$((n + 1))
  blk step "$n" "$2" "$3" "$4"
  cap q.out 6 kdig $F +norecurse +dnssec +time=3 +retry=0 "@$2" "$Q" "$T"
  rc=$?
  cat q.out
  end $rc
  if [ $rc -ne 0 ]; then
    fails=$((fails + 1))
    if [ $fails -ge 3 ]; then break; fi
    continue
  fi
  fails=0
  awk -v want="$T" -v fam="$F" '${TRACE_AWK}' q.out > dec
  kind=$(head -n 1 dec | cut -d' ' -f1)
  case "$kind" in
    next|lookup) cp dec cand ;;
    cname)
      cn=$((cn + 1))
      if [ $cn -gt 4 ]; then break; fi
      Q=$(head -n 1 dec | cut -d' ' -f2)
      case "$Q" in -*) break ;; esac
      blk cname "$Q"
      end 0
      roots ;;
    *) break ;;
  esac
done
blk resolver "$O"
cap r.out 8 kdig +dnssec +time=3 +retry=0 "$O" "$T"
rc=$?
cat r.out
end $rc
`;

// The script of the DNS trace for `name` and record type `type_` (a validated name and an allow-listed type) over IPv4
// (`fam` is -4) or IPv6 (-6).
function trace_script(name, type_, fam) {
	return PRELUDE + `Q='${name}'\nO='${name}'\nT='${type_}'\nF=${fam}\n` + TRACE_BODY;
}

//#endregion

//#region Request builders for the script tools

// The certificate check: host, port (default 443), the name sent as SNI (default the host; none for an address), and
// optional STARTTLS, ALPN and key-exchange group preset options.
function build_tls(a) {
	let port = int_in(a.port, 1, 65535, 443);
	if (port == null)
		return { error: 'The port must be between 1 and 65535.' };
	let sni = a.sni == null || a.sni == '' ? null : a.sni;
	if (sni != null && (!valid_host(sni) || is_address(sni)))
		return { error: 'The server name must be a host name.' };
	let starttls = a.starttls == null || a.starttls == '' ? null : a.starttls;
	if (starttls != null && index(STARTTLS, starttls) < 0)
		return refuse('STARTTLS must be one of {list}.', { list: join(', ', STARTTLS) });
	let alpn = a.alpn == null || a.alpn == '' ? null : a.alpn;
	if (alpn != null && (type(alpn) != 'string' || index(TLS_ALPNS, alpn) < 0))
		return refuse('ALPN must be one of {list}.', { list: join(' | ', TLS_ALPNS) });
	let gkey = a.groups == null || a.groups == '' ? null : a.groups;
	if (gkey != null && (type(gkey) != 'string' || !(gkey in TLS_GROUPS)))
		return { error: 'The key-exchange group preset is not valid.' };
	if (!have('openssl'))
		return { error: 'The router has no openssl, which this check needs.' };
	if ((gkey == 'pq' || gkey == 'pq-only') && index(run('openssl list -tls-groups 2>/dev/null') ?? '', 'X25519MLKEM768') < 0)
		return { error: 'This router\'s OpenSSL does not support ML-KEM post-quantum groups.' };
	let groups = gkey != null ? TLS_GROUPS[gkey] : null;
	// A name is sent as SNI (the host itself when none is given); an address is not.
	let name = sni ?? (is_address(a.host) ? null : a.host);
	let display = `openssl s_client -connect ${a.host}:${port}`
		+ (starttls != null ? ` -starttls ${starttls}` : '')
		+ (alpn != null ? ` -alpn ${alpn}` : '')
		+ (gkey != null ? ` -groups ${gkey}` : '');
	return { script: tls_script(a.host, port, name, starttls, alpn, groups), limit: LIMITS.tls, display };
}

// The DNS comparison: the name, the record type, optional protocol and one to MAX_SERVERS servers (host names or addresses,
// or "router" for the router's own resolver).
function build_compare(a) {
	let dp = resolve_dns_proto(a);
	if (dp.error != null)
		return dp;
	let type_ = record_type(a);
	if (type_ == null)
		return NOT_A_TYPE;
	if (type(a.servers) != 'array' || length(a.servers) < 1 || length(a.servers) > MAX_SERVERS)
		return refuse('Choose between 1 and {max} servers.', { max: MAX_SERVERS });
	let servers = [];
	for (let s in a.servers) {
		if (!valid_host(s))
			return { error: 'A DNS server must be "router", a host name or an address.' };
		if (index(servers, s) < 0)
			push(servers, s);
	}
	let pflag = dp.proto != 'udp' ? ` +${dp.proto}` : '';
	return { script: compare_script(dp.tool, a.host, type_, servers, dp.proto), limit: LIMITS.compare, tool: dp.tool, display: `${dp.tool}${pflag} ${a.host} ${type_} @${join(' @', servers)}` };
}

// The connectivity check, which takes an optional host (default CHECK_HOST) to look up and connect to, an optional port
// (default 443) for the last step, and an optional source interface (`a.source`) to test a specific WAN or tunnel.
function build_check(a) {
	let tool = dns_tool();
	if (tool == '')
		return { error: NO_DNS_TOOL };
	let port = int_in(a.port, 1, 65535, 443);
	if (port == null)
		return { error: 'The port must be between 1 and 65535.' };
	let iface = (a.source == null || a.source == '') ? null : a.source;
	if (iface != null && (!safe_ifname(iface) || index(lsdir('/sys/class/net') ?? [], iface) < 0))
		return { error: 'The source interface must be a network device of this router.' };
	return {
		script: check_script(tool, a.host, port, iface), limit: LIMITS.check, tool,
		...words(iface != null ? 'connectivity check ({target} via {iface})' : 'connectivity check ({target})', { target: port != 443 ? `${a.host}:${port}` : a.host, iface }),
	};
}

// Why the `resolve` and `asn` switches of a traceroute or mtr request are not usable (each must be a real boolean when
// present), or null.
function flags_error(a) {
	if (a.resolve != null && a.resolve !== true && a.resolve !== false)
		return 'Resolving names must be true or false.';
	if (a.asn != null && a.asn !== true && a.asn !== false)
		return 'Looking up the networks must be true or false.';
	return null;
}

// The argument list of a traceroute. Output is numeric unless `resolve` is true: busybox then looks up a host name for
// every router that answers, which can slow a trace down when the resolver is slow or has no reverse records. With
// `asn` set the tool becomes a script that follows the trace with the AS lookups of the routers that answered.
function build_traceroute(a) {
	let hops = int_in(a.hops, 1, 30, 20), probes = int_in(a.probes, 1, 3, 2);
	if (hops == null)
		return { error: 'The maximum number of hops must be between 1 and 30.' };
	if (probes == null)
		return { error: 'The number of probes per hop must be between 1 and 3.' };
	let flags = flags_error(a);
	if (flags != null)
		return { error: flags };
	let argv = [ 'traceroute', '-w', 2, '-q', probes, '-m', hops ];
	if (a.resolve !== true)
		splice(argv, 1, 0, '-n');
	if (a.method == 'icmp')
		push(argv, '-I');
	if (a.family == '4' || a.family == '6')
		push(argv, `-${a.family}`);
	if (a.source != null && a.source != '') {
		if (is_address(a.source))
			push(argv, '-s', a.source);
		else if (safe_ifname(a.source))
			push(argv, '-i', a.source);
		else
			return { error: 'The source must be an address or an interface name.' };
	}
	push(argv, a.host);
	if (a.asn !== true)
		return { argv, limit: LIMITS.traceroute };
	let tool = asn_tool();
	if (tool == '')
		return { error: 'Looking up the networks needs dig or kdig, which this router does not have.' };
	return { script: trace_asn_script(tool, argv, 'trace', LIMITS.traceroute), limit: LIMITS.traceroute + MAX_ASN * 2 + MAX_WHOIS * 6, ...words('{command} (with AS lookups)', { command: join(' ', argv) }) };
}

// The argument list of an mtr run: `cycles` rounds of one probe per hop, in raw mode (a line per probe, which the page
// turns into the live table). Addresses only unless `resolve` is true: a name lookup per hop slows the first rounds down.
// The method is ICMP (the default), UDP or TCP SYN; a port applies to the last two, a packet size to all but TCP, and a
// source is an address (-a) or an interface (-I). With `asn` set the run becomes a script that follows it with the AS
// lookups of the routers that answered, as a traceroute does.
function build_mtr(a) {
	let cycles = int_in(a.cycles, MTR_CYCLES[0], MTR_CYCLES[1], MTR_CYCLES[2]);
	if (cycles == null)
		return refuse('The number of rounds must be between {min} and {max}.', { min: MTR_CYCLES[0], max: MTR_CYCLES[1] });
	let method = a.method == null || a.method == '' ? 'icmp' : a.method;
	if (index([ 'icmp', 'udp', 'tcp' ], method) < 0)
		return { error: 'The method must be icmp, udp or tcp.' };
	// 0 stands for "not given": int_in returns it only for an absent value, and a literal 0 is out of range.
	let port = int_in(a.port, 1, 65535, 0);
	if (port == null)
		return { error: 'The port must be between 1 and 65535.' };
	if (port != 0 && method == 'icmp')
		return { error: 'A port needs UDP or TCP probes.' };
	let size = int_in(a.size, MTR_SIZE[0], MTR_SIZE[1], 0);
	if (size == null)
		return refuse('The packet size must be between {min} and {max} bytes.', { min: MTR_SIZE[0], max: MTR_SIZE[1] });
	if (size != 0 && method == 'tcp')
		return { error: 'TCP probes carry no payload, so they have no packet size.' };
	let flags = flags_error(a);
	if (flags != null)
		return { error: flags };
	if (!have('mtr'))
		return { error: 'The router has no mtr.' };
	let argv = [ 'mtr', '--raw', '-c', cycles, '-i', 1, '-G', 2 ];
	if (a.resolve !== true)
		splice(argv, 2, 0, '-n');
	if (a.family == '4' || a.family == '6')
		push(argv, `-${a.family}`);
	if (method == 'udp')
		push(argv, '-u');
	else if (method == 'tcp')
		push(argv, '-T');
	if (port != 0)
		push(argv, '-P', port);
	if (size != 0)
		push(argv, '-s', size);
	if (a.source != null && a.source != '') {
		if (is_address(a.source))
			push(argv, '-a', a.source);
		else if (safe_ifname(a.source))
			push(argv, '-I', a.source);
		else
			return { error: 'The source must be an address or an interface name.' };
	}
	push(argv, a.host);
	let limit = cycles + 15;
	if (a.asn !== true)
		return { argv, limit };
	let tool = asn_tool();
	if (tool == '')
		return { error: 'Looking up the networks needs dig or kdig, which this router does not have.' };
	return { script: trace_asn_script(tool, argv, 'mtr', limit), limit: limit + MAX_ASN * 2 + MAX_WHOIS * 6, ...words('{command} (with AS lookups)', { command: join(' ', argv) }) };
}

// The DNS trace: the name, a record type and the address family (4 or 6, default 4). It needs kdig, whose output names the
// server that answered and the time it took.
function build_trace(a) {
	if (!have('kdig'))
		return { error: 'The DNS trace needs kdig (knot-dig), which this router does not have.' };
	let type_ = record_type(a);
	if (type_ == null)
		return NOT_A_TYPE;
	let fam = a.family == '6' ? '-6' : '-4';
	return { script: trace_script(a.host, type_, fam), limit: LIMITS.trace, tool: 'kdig', ...words('DNS trace {host} {type}', { host: a.host, type: type_ }) };
}

//#endregion

//#region Packet capture

// The script of a packet capture. tcpdump writes the capture into a FIFO; `tee` keeps it in cap.pcap and passes it on to a
// second tcpdump that prints one line per packet (the first CAPTURE_SHOWN lines reach the page, awk counts and drops the
// rest), so the page shows packets while the capture runs and the file is the whole capture. Everything ends by itself
// when the writer ends (time, packet count or Stop: the TERM sent to the script is passed on to it). A writer that failed
// before opening the FIFO would leave `tee` waiting for it, so the FIFO is opened once to let it go. `iface` is "any" or an
// existing device name and `bpf` is made of allow-listed words and validated values only.
function capture_script(iface, bpf, seconds, packets, snaplen) {
	let s = PRELUDE;
	s += `set -f\nmkfifo f1\nstopped=0\nwpid=\ntrap 'stopped=1; kill $wpid 2>/dev/null' TERM\n`;
	s += `blk capture '${iface}'${bpf != '' ? ` '${bpf}'` : ''}\n`;
	s += `timeout -k 2 ${seconds} tcpdump -i '${iface}' -n -s ${snaplen} -c ${packets} -U -Z root -w f1${bpf != '' ? ` -- '${bpf}'` : ''} 2>w.err &\nwpid=$!\n`;
	s += `(tee cap.pcap < f1 | tcpdump -r - -nn -tt -l 2>/dev/null | awk 'NR <= ${CAPTURE_SHOWN} { print substr($0, 1, 180); fflush() } END { if (NR > ${CAPTURE_SHOWN}) printf "### MORE %d\\n", NR - ${CAPTURE_SHOWN} }') &\nrpid=$!\n`;
	s += `while kill -0 $wpid 2>/dev/null; do wait $wpid; done\n`;
	s += `[ -e cap.pcap ] || timeout 1 sh -c ': >f1' 2>/dev/null\n`;
	s += `wait $rpid\nend 0\n`;
	s += `blk stats\ngrep -v '^dropped privs' w.err\nend 0\n`;
	s += `[ "$stopped" = 1 ] && exit 143\nexit 0\n`;
	return s;
}

// Available KiB in /tmp (tmpfs), or null when `df` cannot report it.
function tmp_free_kb() {
	let lines = split(trim(run('df -Pk /tmp 2>/dev/null') ?? ''), '\n');
	if (length(lines) < 2)
		return null;
	let f = split(trim(lines[length(lines) - 1]), /[ \t]+/);
	return length(f) >= 4 && match(f[3], /^[0-9]+$/) ? +f[3] : null;
}

// A packet capture: the interface ("any" or one of the router's devices), an optional filter (a protocol, an address and a
// port, and an advanced tcpdump expression made of safe characters only, joined with "and" into one filter expression) how
// long, at most how many packets
// and how much of each packet to keep. Only one capture runs at a time, and the files of earlier captures are removed when a
// new one starts, because they live in memory.
function build_capture(a) {
	if (!have('tcpdump'))
		return { error: 'The router has no tcpdump.' };
	let iface = a.iface;
	// The name must be listed by the kernel: a bare stat() of /sys/class/net/<name> would also accept "." and "..".
	if (type(iface) != 'string' || (iface != 'any' && !(safe_ifname(iface) && index(lsdir('/sys/class/net') ?? [], iface) >= 0)))
		return { error: 'The interface must be "any" or a network device of this router.' };
	let seconds = int_in(a.seconds, 1, CAPTURE_SECONDS[length(CAPTURE_SECONDS) - 1], 30);
	if (seconds == null)
		return refuse('The duration must be between 1 and {max} seconds.', { max: CAPTURE_SECONDS[length(CAPTURE_SECONDS) - 1] });
	let packets = int_in(a.packets, 1, CAPTURE_PACKETS[length(CAPTURE_PACKETS) - 1], 2000);
	if (packets == null)
		return refuse('The number of packets must be between 1 and {max}.', { max: CAPTURE_PACKETS[length(CAPTURE_PACKETS) - 1] });
	let snaplen = int_in(a.snaplen, 1, 65535, CAPTURE_SNAPLEN[0]);
	if (snaplen == null || index(CAPTURE_SNAPLEN, snaplen) < 0)
		return refuse('The size kept of each packet must be one of {sizes} bytes.', { sizes: join(', ', CAPTURE_SNAPLEN) });
	let proto = a.proto == null ? '' : a.proto;
	if (proto != '' && index(CAPTURE_PROTOS, proto) < 0)
		return refuse('The protocol must be one of {protos}.', { protos: join(', ', CAPTURE_PROTOS) });
	let host = a.host == null ? '' : a.host;
	if (host != '' && !is_address(host))
		return { error: 'The host to filter on must be an IPv4 or IPv6 address.' };
	// 0 stands for "not given": int_in returns it only for an absent value, and a literal 0 is out of range.
	let port = int_in(a.port, 1, 65535, 0);
	if (port == null)
		return { error: 'The port must be between 1 and 65535.' };
	if (port != 0 && proto != '' && proto != 'tcp' && proto != 'udp')
		return { error: 'A port needs TCP or UDP, or no protocol.' };
	let custom = a.filter == null ? '' : a.filter;
	if (type(custom) != 'string' || length(custom) > CAPTURE_FILTER_MAX)
		return refuse('The advanced filter must be text of at most {max} characters.', { max: CAPTURE_FILTER_MAX });
	custom = trim(custom);
	if (custom != '') {
		if (substr(custom, 0, 1) == '-')
			return { error: 'The advanced filter must not start with "-".' };
		for (let c in split(custom, ''))
			if (index(CAPTURE_FILTER_CHARS, c) < 0)
				return { error: 'The advanced filter may only hold letters, digits, spaces and . : / _ ( ) ! & | = < > [ ] , -' };
	}
	if (trim(run('pidof tcpdump 2>/dev/null') ?? '') != '')
		return { error: 'A packet capture is already running on this router. Stop it first.' };
	// Reclaim any finished capture file before checking free tmpfs space (captures live in memory and only one runs at a time).
	run(`rm -f ${ROOT}/*/cap.pcap`);
	let free_kb = tmp_free_kb();
	if (free_kb != null && free_kb < CAPTURE_MIN_FREE_KB + 1024)
		return refuse('Not enough free memory in /tmp ({mb} MB available) to start a packet capture.', { mb: int(free_kb / 1024) });
	let fsize = CAPTURE_FSIZE;
	if (free_kb != null) {
		let max_blocks = (free_kb - CAPTURE_MIN_FREE_KB) * 2;
		if (max_blocks < fsize)
			fsize = max_blocks;
	}
	let terms = [];
	if (proto != '')
		push(terms, proto);
	if (host != '')
		push(terms, `host ${host}`);
	if (port != 0)
		push(terms, `port ${port}`);
	if (custom != '')
		push(terms, length(terms) ? `(${custom})` : custom);
	let bpf = join(' and ', terms);
	return {
		script: capture_script(iface, bpf, seconds, packets, snaplen), limit: seconds + 20, fsize,
		...words('tcpdump -i {iface}{filter} ({seconds} s, up to {packets} packets, {bytes} bytes each)', { iface, filter: bpf != '' ? ` ${bpf}` : '', seconds, packets, bytes: snaplen }),
	};
}

//#endregion

//#region Jobs

// The name servers the router was told to use by its upstream (the DHCP or PPP server of the ISP), from the
// resolv.conf that netifd writes: addresses only, loopback and duplicates left out, at most four.
function upstream_resolvers() {
	let out = [];
	for (let file in [ '/tmp/resolv.conf.d/resolv.conf.auto', '/tmp/resolv.conf.auto' ]) {
		for (let line in split(readfile(file) ?? '', '\n')) {
			let m = match(line, /^[ \t]*nameserver[ \t]+([0-9A-Fa-f:.]+)[ \t]*$/);
			if (m && is_address(m[1]) && !match(m[1], /^(127\.|::1$)/) && index(out, m[1]) < 0 && length(out) < 4)
				push(out, m[1]);
		}
		if (length(out))
			break;
	}
	return out;
}

// The reply of `start`: validates the request, then launches the tool in the background.
function start(request) {
	let a = request?.args ?? {};
	let tool = a.tool;
	if (index(TOOLS, tool) < 0)
		return { ok: false, ...refuse('The tool must be one of {tools}.', { tools: join(', ', TOOLS) }) };
	// The connectivity check has a default host; the iperf3 server and a packet capture have none (a capture filters by an
	// address of its own); every other tool needs one.
	if (tool == 'check' && (a.host == null || a.host == ''))
		a.host = CHECK_HOST;
	if (tool != 'iperf' && tool != 'capture' && !valid_host(a.host))
		return { ok: false, error: 'Enter a host name or an IPv4 or IPv6 address.' };
	let builders = { ping: build_ping, traceroute: build_traceroute, dns: build_dns, tls: build_tls, compare: build_compare, check: build_check, trace: build_trace, mtr: build_mtr, iperf: build_iperf, capture: build_capture };
	let built = builders[tool](a);
	if (built.error != null)
		return { ok: false, ...built };

	mkdir(ROOT, 0700);
	if (sweep_jobs(ROOT, KEEP, MAX_JOBS) >= MAX_RUNNING)
		return { ok: false, ...refuse('{n} diagnostics are already running. Stop one or wait for it to end.', { n: MAX_RUNNING }) };
	let id = new_job_id(ROOT);
	if (id == null)
		return { ok: false, error: 'Could not create a job.' };

	// A simple tool is its validated words joined by spaces; a script tool writes its script (built from validated
	// values only) into the job directory and runs that. The subshell records the pid of `timeout` (which forwards a
	// kill to the tool) and the exit code, and is detached from this call.
	let command = built.script != null ? 'sh job.sh' : command_line(built.argv);
	if (command == null)
		return { ok: false, error: 'The diagnostic command contains an invalid argument.' };
	// A script is written with LF line endings only: BusyBox sh rejects a carriage return, and the source file may carry CRLF
	// (a Windows checkout) inside the multi-line parts of the templates.
	if (built.script != null)
		writefile(`${ROOT}/${id}/job.sh`, replace(built.script, /\r/g, ''));
	let launched = command_result(`cd ${ROOT}/${id} || exit 1\n${launch_job(command, built.limit, built.fsize)}`);
	if (!launched.ok)
		return { ok: false, error: 'Could not launch the diagnostic job.' };
	let translation = built.command_key != null ? { command_key: built.command_key, command_vars: built.command_vars } : {};
	return { ok: true, id, tool, command: built.display ?? command, ...translation, limit: built.limit, max_output: MAX_JOB_OUTPUT, dns_tool: built.tool ?? null };
}

// The reply of `read`: the output of a job from byte offset `from` (at most MAX_OUTPUT bytes, ending at a line break when
// there is more to come), and whether it still runs. `size` is the offset to ask for next, so a job whose output outgrows
// one reply (an iperf3 server that stays up for minutes) is read in pieces.
function read(request) {
	return read_job(ROOT, request?.args?.id, request?.args?.from, MAX_OUTPUT, MAX_JOB_OUTPUT);
}

// The reply of `download`: the capture file of a packet-capture job from byte offset `from`, DOWNLOAD_CHUNK bytes at most,
// as base64 (the page asks again from `from + length` until `done`, and puts the pieces together into a .pcap file). The
// file is whatever has been written so far while the capture still runs.
function download(request) {
	return download_job(ROOT, request?.args?.id, request?.args?.from, DOWNLOAD_CHUNK);
}

// The reply of `stop`: ends a running job (a kill for `timeout`, which passes it on to the tool).
function stop(request) {
	return stop_job(ROOT, request?.args?.id, OURS);
}

//#endregion

//#region Wake-on-LAN

// The most hosts `status` lists for Wake-on-LAN.
const MAX_HOSTS = 300;

// A MAC address written as six hex pairs separated by ":" or "-", as lowercase pairs joined by ":"; null for anything else.
function norm_mac(s) {
	if (!whole(s, /^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$/))
		return null;
	return lc(replace(s, '-', ':'));
}

// How a magic packet can be sent from this router: "etherwake" (a raw Ethernet frame), "socat" (a UDP broadcast to
// port 9) or "" when neither is installed.
function wol_method(known) {
	return first_tool([ 'etherwake', 'socat' ], known);
}

// The hosts a magic packet can be sent to, as [{ mac, name, ip, dev, reserved }] sorted by name then address. The MACs come
// from the static DHCP hosts (`reserved`: true), the leases (odhcpd through ubus, dnsmasq's lease file), /etc/ethers and the
// ARP table; `dev` is the interface a host was last seen on (ARP), which is where its packet has to go.
function wol_hosts() {
	let by = {};
	// Records a field of a host; the first non-empty value for a field wins, so the sources are listed by precedence.
	let put = (mac, field, value) => {
		mac = norm_mac(mac ?? '');
		if (mac == null || value == null || value == '')
			return;
		by[mac] ??= { mac };
		by[mac][field] ??= '' + value;
	};
	for (let name, s in uci_all('dhcp')) {
		if (s['.type'] != 'host' || s.mac == null)
			continue;
		for (let mac in as_list(s.mac)) {
			put(mac, 'name', s.name);
			put(mac, 'ip', s.ip);
			// A static DHCP host is a reservation: the router hands this host this address, so it is the list's first choice.
			let key = norm_mac(mac);
			if (key != null) {
				by[key] ??= { mac: key };
				by[key].reserved = true;
			}
		}
	}
	let v4 = ubus_call(connect(), 'dhcp', 'ipv4leases', {}) ?? {};
	for (let l in odhcpd_leases(v4)) {
		put(l.mac, 'name', l.hostname);
		put(l.mac, 'ip', l.address);
	}
	for (let line in split(readfile('/tmp/dhcp.leases') ?? '', '\n')) {
		let f = split(trim(line), /[ \t]+/);
		if (length(f) >= 4 && index(f[2], ':') < 0) {
			put(f[1], 'name', f[3] == '*' ? null : f[3]);
			put(f[1], 'ip', f[2]);
		}
	}
	for (let line in split(readfile('/etc/ethers') ?? '', '\n')) {
		let f = split(trim(line), /[ \t]+/);
		if (length(f) >= 2 && substr(f[0], 0, 1) != '#') {
			put(f[0], is_address(f[1]) ? 'ip' : 'name', f[1]);
		}
	}
	let arp = split(readfile('/proc/net/arp') ?? '', '\n');
	for (let i = 1; i < length(arp); i++) {
		let f = split(trim(arp[i]), /[ \t]+/);
		// Flag 0x2 is a complete entry; an incomplete one has the all-zero MAC.
		if (length(f) >= 6 && (hex(substr(f[2], 2)) & 2) && safe_ifname(f[5])) {
			put(f[3], 'ip', f[0]);
			put(f[3], 'dev', f[5]);
		}
	}
	let key = (h) => lc(h.name ?? '~');
	let list = sort(values(by), (a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : (a.ip ?? '') < (b.ip ?? '') ? -1 : 1);
	return length(list) > MAX_HOSTS ? slice(list, 0, MAX_HOSTS) : list;
}

// The bytes of a magic packet for `mac` (six 0xff, then the MAC sixteen times) as the escapes `printf` turns back into bytes.
function magic_format(mac) {
	let bytes = split(mac, ':');
	let s = '\\xff\\xff\\xff\\xff\\xff\\xff';
	for (let i = 0; i < 16; i++)
		for (let b in bytes)
			s += '\\x' + b;
	return s;
}

// The reply of `wake`: sends a magic packet for a MAC address out of an interface (the one the host was last seen on, or
// br-lan, when none is given).
function wake(request) {
	let a = request?.args ?? {};
	let mac = norm_mac(a.mac);
	if (mac == null)
		return { ok: false, error: 'Enter a MAC address such as aa:bb:cc:dd:ee:ff.' };
	let method = wol_method();
	if (method == '')
		return { ok: false, error: 'The router has neither etherwake nor socat, so it cannot send a magic packet.' };
	let devices = lsdir('/sys/class/net') ?? [];
	let iface = a.iface;
	if (iface == null || iface == '') {
		iface = null;
		for (let h in wol_hosts())
			if (h.mac == mac && h.dev != null)
				iface = h.dev;
		if (iface == null && index(devices, 'br-lan') >= 0)
			iface = 'br-lan';
		if (iface == null)
			return { ok: false, error: 'Choose the interface the host is connected to.' };
	}
	if (!safe_ifname(iface) || index(devices, iface) < 0)
		return { ok: false, error: 'The interface must be a network device of this router.' };

	let command, display, translation = {};
	if (method == 'etherwake') {
		command = `timeout 5 etherwake -i '${iface}' '${mac}' 2>&1`;
		display = `etherwake -i ${iface} ${mac}`;
	} else {
		command = `printf '${magic_format(mac)}' | timeout 5 socat - UDP-DATAGRAM:255.255.255.255:9,broadcast,so-bindtodevice=${iface} 2>&1`;
		let said = words('UDP broadcast to 255.255.255.255:9 on {iface} (socat)', { iface });
		display = said.display;
		translation = { command_key: said.command_key, command_vars: said.command_vars };
	}
	let result = command_result(command, { timeout: 7, max_output: 4096 });
	let output = trim(result.output);
	if (!result.ok)
		return { ok: false, error: output != '' ? output : 'The magic packet could not be sent.', method, iface, mac, command: display, ...translation };
	return { ok: true, mac, iface, method, command: display, ...translation, output, sent: time() };
}

//#endregion

//#region Status

// The reply of `status`: which tools exist, which DNS tool is used, the resolvers the router asks upstream, the
// interface names, how a Wake-on-LAN packet can be sent and the hosts it can be sent to, and (when iperf3 is installed)
// what an iperf3 server needs to be offered.
function status() {
	let names = [ 'ping', 'traceroute', 'nslookup', 'dig', 'kdig', 'drill', 'openssl', 'mtr', 'iperf3', 'tcpdump' ];
	// One shell probes everything, including the Wake-on-LAN senders, which are not reported as tools.
	let found = installed_commands([ ...names, 'etherwake', 'socat' ]);
	let tools = {};
	for (let t in names)
		tools[t] = found[t];
	let devices = sort(filter(lsdir('/sys/class/net') ?? [], safe_ifname));
	let tls_pq = tools.openssl ? (index(run('openssl list -tls-groups 2>/dev/null') ?? '', 'X25519MLKEM768') >= 0) : false;
	return {
		generated: time(), tools, dns_tool: dns_tool(tools), dns_protos: dns_protos(tools), asn: asn_tool(tools) != '', types: TYPES, devices, limits: LIMITS, max_pings: MAX_PINGS, mtr_cycles: MTR_CYCLES,
		starttls: STARTTLS, tls_pq, upstream: upstream_resolvers(), check_host: CHECK_HOST, wol: wol_method(found), hosts: wol_hosts(), iperf: tools.iperf3 ? iperf_info() : null,
		capture: tools.tcpdump ? { seconds: CAPTURE_SECONDS, packets: CAPTURE_PACKETS, snaplen: CAPTURE_SNAPLEN, protos: CAPTURE_PROTOS, shown: CAPTURE_SHOWN, tmp_free_kb: tmp_free_kb() } : null,
	};
}

//#endregion

// rpcd registration: ubus object flab.diag.
return deferred({
	'flab.diag': {
		// Tools, devices, resolvers, Wake-on-LAN hosts and the options each tool offers.
		status: { call: status },
		// Validate a request and launch it as a background job.
		start: {
			args: { tool: '', host: '', count: 0, size: 0, hops: 0, probes: 0, resolve: false, asn: false, family: '', source: '', method: '', type: '', server: '', port: 0, sni: '', starttls: '', alpn: '', groups: '', servers: [], cycles: 0, minutes: 0, bind: '', iface: '', proto: '', seconds: 0, packets: 0, snaplen: 0, filter: '' },
			write: true,
			call: start,
		},
		// The job's output from an offset.
		read: { args: { id: '', from: 0 }, call: read },
		// A chunk of a capture file.
		download: { args: { id: '', from: 0 }, call: download },
		// End a running job.
		stop: { args: { id: '' }, write: true, call: stop },
		// Send a Wake-on-LAN packet.
		wake: { args: { mac: '', iface: '' }, write: true, call: wake },
	},
});
