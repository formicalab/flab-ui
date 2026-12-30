// Shared helpers for the flab-ui rpcd plugins. Deployed to /usr/share/ucode/flab/util.uc and
// imported as: import { run, fixture } from 'flab.util';

'use strict';

import { mkdir, readfile, rename, unlink, writefile } from 'fs';
import { cursor } from 'uci';
import { command_result as execute, stem } from 'flab.exec';
import { secret_option } from 'flab.redact';

// English month abbreviations of syslog and OpenSSL timestamps -> month number.
export const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

// Test seam: with FLAB_FIXTURES=<dir> set (never the case inside rpcd) run() returns saved command
// output instead of executing anything. The file is named after the command (flab.exec stem()): every run of
// non-alphanumerics turned into "_" and a trailing "2>/dev/null" dropped, e.g.
// "swanctl --list-sas --raw 2>/dev/null" -> swanctl_list_sas_raw.txt
// The helpers below follow the same idea for ubus calls (<object>_<method>.json), UCI
// (uci_<config>.json) and kernel pseudo-files (files.json: path -> contents).
// With FLAB_RECORD=<dir> set (also never inside rpcd) every real call additionally saves its result under
// the same names, so a fixture set is captured by simply running the plugin once on the router. Keys and
// passwords found in recorded ubus/UCI data are blanked before they are written.
//
// Safety: command strings run through `sh -c` (see flab.exec), so only put validated values in them; interface names must
// pass safe_ifname() first.
const FIXTURES = getenv('FLAB_FIXTURES');
const RECORD = getenv('FLAB_RECORD');
// Turns an "object method" string into the file-name stem used by ubus fixtures.
const slug = (s) => replace(s, /[^A-Za-z0-9]+/g, '_');

// Answers that are slow to get and change rarely are kept here (root only, emptied by a reboot). Test runs neither read nor
// write it: fixtures must see every command.
const CACHE_DIR = '/var/run/flab-cache';

// The cached object `name`; {} when it is missing or unreadable.
export function cache_read(name) {
	let raw = FIXTURES || RECORD ? null : readfile(`${CACHE_DIR}/${name}.json`);
	if (!raw)
		return {};
	try { return json(raw) ?? {}; } catch (e) { return {}; }
};

// Stores the object `name`, atomically, so concurrent worker forks never tear reads.
export function cache_write(name, obj) {
	if (FIXTURES || RECORD)
		return;
	mkdir(CACHE_DIR, 0700);
	let pid = match(readfile('/proc/self/stat') ?? '', /^([0-9]+)/)?.[1] ?? `${time()}`;
	let tmp = `${CACHE_DIR}/${name}.${pid}.tmp`;
	if (writefile(tmp, sprintf('%J', obj))) {
		if (!rename(tmp, `${CACHE_DIR}/${name}.json`))
			unlink(tmp);
	}
};

// Why a save is refused when the file is no longer the text the editor started from.
export const STALE_FILE = 'The file changed on the router since it was opened. Discard your edits to load it, then make them again.';

// Whether `path` no longer holds `base`, the text an editor started from (line endings and final newlines aside). False
// without a `base`.
export function file_changed(path, base) {
	if (type(base) != 'string')
		return false;
	let norm = s => rtrim(replace(s, /\r\n?/g, '\n'), '\n');
	return norm(readfile(path) ?? '') != norm(base);
};

// Saves data as <FLAB_RECORD>/<name>; does nothing unless recording.
export function record_file(name, data) {
	if (RECORD && data != null)
		writefile(`${RECORD}/${name}`, data);
};

// Deep copy of recorded ubus/UCI data with key and password-like values replaced by 'REDACTED' (flab.redact's 'record'
// rules: they match the option name and keep `wpa_psk_file`, `ft_psk_generate_local` and `r1_key_holder`).
function scrub(v) {
	if (type(v) == 'array')
		return map(v, scrub);
	if (type(v) != 'object')
		return v;
	let out = {};
	for (let k, x in v)
		out[k] = secret_option(k, 'record') ? 'REDACTED' : scrub(x);
	return out;
}

// Contents of <FLAB_FIXTURES>/<name>, or null when the seam is inactive.
export function fixture(name) {
	return FIXTURES ? (readfile(`${FIXTURES}/${name}`) ?? '') : null;
};

// Replay wall-clock-dependent state against the same instant at which its synthetic timestamps were built.
export function fixture_time() {
	let fixed = FIXTURES ? trim(fixture('clock.txt') ?? '') : '';
	return match(fixed, /^[0-9]+$/) ? +fixed : time();
};

// Bounded compatibility reader for optional probes. Empty output alone cannot distinguish failure from success;
// callers which require success must use command_result(). All real rpcd calls run in deferred workers.
export function run(cmd) {
	// Replay mode: the command is never executed, only looked up by name.
	if (FIXTURES)
		return fixture(stem(cmd) + '.txt');

	let result = execute(cmd);
	if (result.truncated || result.timed_out)
		die(result.truncated ? 'The command output budget was exhausted.' : 'The command timed out.');
	return result.output;
};

// Runs a command and returns { ok, code, output, truncated, timed_out } (flab.exec command_result(), with `timeout` and
// `max_output` options). Unlike run(), a failure is reported, not turned into an exception.
export function command_result(cmd, options) {
	return execute(cmd, options);
};

// Call a ubus object served by another daemon (netifd, hostapd, ...); null on failure. rpcd runs
// plugins in-process, so never use this for objects rpcd serves itself.
export function ubus_call(conn, object, method, args) {
	if (FIXTURES) {
		let raw = fixture(slug(`${object} ${method}`) + '.json');
		return raw ? json(raw) : null;
	}
	let res = conn?.call(object, method, args);
	if (RECORD)
		record_file(slug(`${object} ${method}`) + '.json', res != null ? sprintf('%J', scrub(res)) : '');
	return res;
};

// Every section of a UCI config as { name: { '.type': ..., option: value } }.
export function uci_all(config) {
	if (FIXTURES) {
		let raw = fixture(`uci_${config}.json`);
		return raw ? json(raw).values : {};
	}
	let c = cursor();
	c.load(config);
	let all = c.get_all(config) ?? {};
	if (RECORD)
		record_file(`uci_${config}.json`, sprintf('%J', { values: scrub(all) }));
	return all;
};

// Lazily loaded files.json map (path -> contents), used for both replay and recording.
let saved_files = null;
// Device-tree properties hold binary values, so they are stored hex-encoded.
const is_binary = (path) => index(path, '/proc/device-tree/') == 0;

// Contents of a small kernel pseudo-file such as /sys/class/net/<if>/carrier, exactly as read (device-tree
// properties are binary), or null when it is missing or unreadable (a down link refuses to report its
// speed, for instance). Binary files are recorded hex-encoded ("hex:...") because JSON cannot carry
// arbitrary bytes; the fixture reader decodes them again.
export function sysfs_raw(path) {
	if (FIXTURES) {
		saved_files ??= json(fixture('files.json') || '{}');
		let v = saved_files[path];
		return (type(v) == 'string' && index(v, 'hex:') == 0) ? hexdec(substr(v, 4)) : v;
	}
	let s = readfile(path);
	if (RECORD && s != null) {
		// Several plugins record into one folder, so merge with what an earlier run saved.
		saved_files ??= json(readfile(`${RECORD}/files.json`) ?? '{}');
		saved_files[path] = is_binary(path) ? 'hex:' + hexenc(s) : s;
		writefile(`${RECORD}/files.json`, sprintf('%J', saved_files));
	}
	return s;
};

// Like sysfs_raw(), but with surrounding whitespace (the trailing newline) removed.
export function sysfs(path) {
	let s = sysfs_raw(path);
	return s == null ? null : trim(s);
};

// Seconds a process has been running: field 22 of /proc/<pid>/stat (clock ticks since boot, 100 a second) against /proc/uptime. Both
// are monotonic, so a wall-clock step (a router without a battery clock at boot) does not move them. Null when either cannot be read.
export function process_age(pid) {
	if (type(pid) != 'int' || pid < 1)
		return null;
	let stat = sysfs_raw(`/proc/${pid}/stat`);
	let up = sysfs_raw('/proc/uptime');
	if (!stat || !up)
		return null;
	// The command name sits in parentheses and may hold spaces, so the fields are counted after the last ")".
	let rest = split(trim(substr(stat, rindex(stat, ')') + 1)), /[[:space:]]+/);
	if (length(rest) < 20)
		return null;
	let start = +rest[19];
	let now = +split(trim(up), /[[:space:]]+/)[0];
	if (!(start >= 0) || !(now > 0))
		return null;
	let age = int(now - start / 100.0);
	return age < 0 ? 0 : age;
};

// A failed reply whose sentence holds values: the English `error`, plus the template and the values the page translates it from.
export function invalid(key, vars) {
	let error = key;
	for (let name, value in vars)
		error = replace(error, `{${name}}`, `${value}`);
	return { ok: false, error, key, vars };
};

// True when `s` is a string without a line break. ucode's `^...$` patterns match the first line of a multi-line string, so
// "1.1.1.1\nid" passes /^[0-9.]+$/: test one_line() before any pattern check on a value that reaches a shell string, a command
// argument or a path.
export function one_line(s) {
	return type(s) == 'string' && index(s, '\n') < 0 && index(s, '\r') < 0;
};

// Whether `s` is a string that matches `re` as a whole (the anchors of `^...$` also match at line breaks, so the match must
// cover the entire string).
export function whole(s, re) {
	let m = type(s) == 'string' ? match(s, re) : null;
	return m != null && m[0] == s;
};

// Interface names reach shell command lines and sysfs paths, so restrict them to a safe alphabet. A leading "-" (an option to
// the command) and the path components "." and ".." are refused too.
export function safe_ifname(name) {
	return one_line(name) && length(name) > 0 && match(name, /^[A-Za-z0-9_.:-]+$/) != null &&
		substr(name, 0, 1) != '-' && name != '.' && name != '..';
};

// Return a lowercase colon-separated MAC from any common spelling, or null.
export function normalize_mac(raw) {
	let hex = lc(replace(raw, /[^0-9a-fA-F]/g, ''));
	if (length(hex) != 12)
		return null;
	// Split the 12 hex digits into six pairs; slice() drops the full-match element.
	return join(':', slice(match(hex, /(..)(..)(..)(..)(..)(..)/), 1));
};

// All leases from an odhcpd `dhcp ipv4leases` / `dhcp ipv6leases` ubus reply.
// Accepts both the current `interface.<name>.leases` shape and the legacy `device.<dev>.leases` shape.
export function odhcpd_leases(reply) {
	let out = [];
	for (let _, d in reply?.interface ?? reply?.device ?? {})
		for (let l in d.leases ?? [])
			push(out, l);
	return out;
};

// What odhcpd's DHCPv6 server has handed out, per client MAC, as { mac: { addresses: [...], prefixes: ['2001:db8:1::/64', ...] } }: the addresses of the IA_NA leases and the
// prefixes delegated through IA_PD (a phone that shares its connection, a router behind this one). A lease is by DUID, not by MAC, so it is tied to a device two ways: a
// link-layer DUID (type 1, LLT, or type 3, LL, with an Ethernet address) has the MAC in its last six bytes, and any other DUID is matched through its hostname with
// `hosts` ({ lowercase hostname: mac }, from the DHCPv4 leases and the static hosts). A lease that matches neither is left out. The neighbor table only knows what the router
// talked to lately, and has no prefixes at all, so this is what completes the list of addresses of a device.
export function dhcpv6_by_mac(conn, hosts) {
	let out = {};
	let reply = ubus_call(conn, 'dhcp', 'ipv6leases', {}) ?? {};
	for (let l in odhcpd_leases(reply)) {
		let mac = null;
		let duid = lc(l.duid ?? '');
		let m = match(duid, /^00010001[0-9a-f]{8}([0-9a-f]{12})$/) ?? match(duid, /^00030001([0-9a-f]{12})$/);
		if (m)
			mac = normalize_mac(m[1]);
		let name = l.hostname ? lc(split(l.hostname, '.')[0]) : null;
		if (!mac && name && hosts?.[name])
			mac = hosts[name];
		if (!mac)
			continue;
		out[mac] ??= { addresses: [], prefixes: [] };
		for (let a in l['ipv6-addr'] ?? [])
			if (a.address && index(out[mac].addresses, a.address) < 0)
				push(out[mac].addresses, a.address);
		for (let p in l['ipv6-prefix'] ?? []) {
			let text = p.address + '/' + (p['prefix-length'] ?? 64);
			if (p.address && index(out[mac].prefixes, text) < 0)
				push(out[mac].prefixes, text);
		}
	}
	return out;
};

// Which of the commands `names` are installed, as { name: bool }, with one shell instead of one per command. Only pass
// fixed names, never a request value.
export function installed_commands(names) {
	let found = {};
	for (let name in names)
		found[name] = false;
	for (let line in split(run(`for t in ${join(' ', names)}; do command -v $t >/dev/null 2>&1 && echo $t; done`) ?? '', '\n'))
		if (trim(line) in found)
			found[trim(line)] = true;
	return found;
};

// Numeric value of a string field, or null when absent or empty.
export function num(v) {
	return (v == null || v == '') ? null : +v;
};

// The byte counters of the stations in a hostapd get_clients reply's `clients`, { mac: [rx, tx] } as the access point
// counts them; they include traffic offloaded past the Wi-Fi netdev (WED).
export function station_bytes(clients) {
	let out = {};
	for (let mac, c in clients)
		if (c.bytes)
			out[lc(mac)] = [ c.bytes.rx, c.bytes.tx ];
	return out;
};

// The first running instance of the procd service `name` ({ pid, respawn_count, ... }), or null. `conn` is a ubus connection
// (or null when connecting failed).
export function procd_instance(conn, name) {
	let reply = ubus_call(conn, 'service', 'list', { name });
	for (let _, inst in reply?.[name]?.instances ?? {})
		if (inst.running)
			return inst;
	return null;
};

// Resident memory of a process in KiB (VmRSS), or null without a pid or when it cannot be read.
export function proc_rss_kb(pid) {
	let m = pid ? match(sysfs_raw(`/proc/${pid}/status`) ?? '', /VmRSS:[ \t]+([0-9]+)[ \t]+kB/) : null;
	return m ? +m[1] : null;
};

// Normalized object key for a label of a program's text output: lower case, runs of non-alphanumerics become "_"
// ("Neighbor AS" -> "neighbor_as").
export function key_of(text) {
	return lc(replace(trim(text), /[^A-Za-z0-9]+/g, '_'));
};

// A UCI option as a list: UCI stores multi-value options as arrays but a single value as a plain string
// ("a b c" is also accepted); null becomes an empty list.
export function as_list(v) {
	return v == null ? [] : (type(v) == 'array' ? v : split(trim(v), /[[:space:]]+/));
};

// The options of a UCI section split into { values, secrets }: `values` holds the options that are not secret (not the
// bookkeeping keys that start with a dot), `secrets` maps each secret option that has a value to true. `config` is the
// secret_option() rule set of the config the section belongs to.
export function section_options(sec, config) {
	let values = {}, secrets = {};
	for (let k, v in sec ?? {}) {
		if (substr(k, 0, 1) == '.')
			continue;
		if (secret_option(k, config)) {
			if (type(v) == 'array' ? length(v) > 0 : (v != null && v != ''))
				secrets[k] = true;
		} else
			values[k] = v;
	}
	return { values, secrets };
};

// Channel, frequency, width, center frequency and TX power of a wireless interface, from `iw dev <if> info`.
// Only the keys iw reports are set. The interface name must already have passed safe_ifname().
export function iw_channel_info(ifname) {
	let out = {};
	for (let line in split(run(`iw dev ${ifname} info 2>/dev/null`), '\n')) {
		// e.g. "channel 36 (5180 MHz), width: 80 MHz, center1: 5210 MHz"; center1 is absent for 20 MHz.
		let m = match(line, /channel ([0-9]+) \(([0-9]+) MHz\), width: ([0-9]+) MHz(, center1: ([0-9]+) MHz)?/);
		if (m) {
			out.channel = +m[1];
			out.freq = +m[2];
			out.width = +m[3];
			out.center = num(m[5]);
		}
		if ((m = match(line, /txpower ([0-9.]+) dBm/)))
			out.txpower = +m[1];
	}
	return out;
};

// The band of a frequency in MHz: '2g', '5g' or '6g'; null without one.
export function freq_band(freq) {
	return freq == null ? null : freq < 3000 ? '2g' : freq < 5925 ? '5g' : '6g';
};

// The links of a multi-link (MLO) access point, from the "MLD with links" blocks of `iw dev <if> info`:
// [{ link_id, bssid, channel, freq, width, center, txpower }] in link order (channel data only for the links iw reports it
// for); empty for a single-link interface. The interface name must already have passed safe_ifname().
export function iw_mld_links(ifname) {
	let links = [], link = null;
	for (let line in split(run(`iw dev ${ifname} info 2>/dev/null`), '\n')) {
		let m = match(line, /link ID +([0-9]+) link addr ([0-9a-fA-F:]{17})/);
		if (m) {
			link = { link_id: +m[1], bssid: lc(m[2]) };
			push(links, link);
			continue;
		}
		if (!link)
			continue;
		m = match(line, /channel ([0-9]+) \(([0-9]+) MHz\), width: ([0-9]+) MHz(, center1: ([0-9]+) MHz)?/);
		if (m) {
			link.channel = +m[1];
			link.freq = +m[2];
			link.width = +m[3];
			link.center = num(m[5]);
		}
		if ((m = match(line, /txpower ([0-9.]+) dBm/)))
			link.txpower = +m[1];
	}
	return links;
};

// Human label for a UCI wireless `encryption` value. Order matters: the more specific patterns
// (psk2+psk3, psk-mixed) are tested before the substrings they contain (psk2, psk). An unrecognized
// value is returned unchanged.
export function security_label(enc) {
	enc ??= '';
	if (enc == '' || enc == 'none') return 'Open/None';
	if (match(enc, /owe/)) return 'OWE (Enhanced Open)';
	if (match(enc, /psk2\+psk3|sae-mixed/)) return 'WPA2/WPA3 Mixed';
	if (match(enc, /psk3|sae/)) return 'WPA3-Personal (SAE)';
	if (match(enc, /psk2/)) return 'WPA2-PSK';
	if (match(enc, /psk-mixed/)) return 'WPA/WPA2 Mixed';
	if (match(enc, /psk/)) return 'WPA-PSK';
	if (match(enc, /wpa3/)) return 'WPA3-Enterprise';
	if (match(enc, /wpa2/)) return 'WPA2-Enterprise';
	if (match(enc, /wpa/)) return 'WPA-Enterprise';
	if (match(enc, /wep/)) return 'WEP (Legacy)';
	return enc;
};
