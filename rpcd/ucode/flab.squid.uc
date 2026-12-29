#!/usr/bin/ucode
//
// rpcd ucode plugin for flab-ui-mod-squid (Squid HTTP proxy):
//   ubus call flab.squid status
//   ubus call flab.squid config_save '{"content":"..."}'
//   ubus call flab.squid config_check '{"content":"..."}'
//   ubus call flab.squid restart
//
// Reads Squid service status, listening ports, clients, /etc/config/squid, /etc/squid/squid.conf, the configuration squid
// runs, and the networks and firewall rules around the proxy. `config_save` validates syntax with `squid -k parse` on a
// temp file before atomically replacing /etc/squid/squid.conf and reloading Squid.

'use strict';

import { deferred } from 'flab.worker';
import { command_result, uci_all, ubus_call, procd_instance, proc_rss_kb, process_age, as_list, normalize_mac, odhcpd_leases, file_changed, STALE_FILE } from 'flab.util';
import { chmod, readfile, realpath, rename, stat, unlink, writefile } from 'fs';
import { connect } from 'ubus';

const DEFAULT_CONF = '/etc/squid/squid.conf';
const RUNNING_CONF = '/tmp/squid/squid.conf';
// The most bytes of squid.conf that `status` returns and `config_save` accepts.
const MAX_CONF = 65536;

// The configuration file to use: the resolved path when it is below /etc/squid/, the default path when unset or not yet
// existing, otherwise null (the uci option is not trusted to name an arbitrary file).
function safe_conf_path(path) {
	let p = path && path != '' ? path : DEFAULT_CONF;
	let real = realpath(p);
	if (real && index(real, '/etc/squid/') == 0)
		return real;
	if (p == DEFAULT_CONF)
		return DEFAULT_CONF;
	return null;
}

// The firewall as far as the proxy is concerned: each zone's input policy, the enabled input rules, and the redirect
// sections the page owns (flab_squid_http*).
function firewall_view() {
	let zones = [];
	let rules = [];
	let redirects = [];
	for (let name, s in uci_all('firewall')) {
		if (s['.type'] == 'zone')
			push(zones, { name: s.name ?? name, input: uc(s.input ?? 'DROP'), masq: s.masq == '1', networks: as_list(s.network) });
		else if (s['.type'] == 'rule' && s.enabled != '0' && s.src && !s.dest)
			push(rules, {
				name: s.name ?? name, src: s.src, family: s.family ?? '', proto: as_list(s.proto),
				dest_port: as_list(s.dest_port), src_ip: as_list(s.src_ip), target: uc(s.target ?? 'DROP'),
			});
		else if (s['.type'] == 'redirect' && index(name, 'flab_squid_http') == 0)
			push(redirects, {
				section: name, enabled: s.enabled != '0', name: s.name ?? '', src: s.src ?? '', src_ip: s.src_ip ?? '',
				src_dip: s.src_dip ?? '', src_dport: s.src_dport ?? '', dest_port: s.dest_port ?? '', proto: s.proto ?? '',
				family: s.family ?? '', target: s.target ?? '',
			});
	}
	return { zones, rules, redirects };
}

// The unique local IPv6 addresses of an interface, from its delegated prefix assignments and addresses. Public addresses
// are left out: their prefix changes with the provider.
function ula_addresses(iface) {
	let out = [];
	let addresses = [
		...map(iface['ipv6-prefix-assignment'] ?? [], a => a['local-address']?.address),
		...map(iface['ipv6-address'] ?? [], a => a.address),
	];
	for (let a in addresses)
		if (a && match(a, /^f[cd]/i) && index(out, a) < 0) push(out, a);
	return out;
}

// The IPv4 subnets of the up interfaces with the zone each belongs to (loopback left out).
function networks(bus, zones) {
	let out = [];
	for (let i in ubus_call(bus, 'network.interface', 'dump')?.interface ?? []) {
		if (i.interface == 'loopback') continue;
		let zone = null;
		for (let z in zones)
			if (index(z.networks, i.interface) >= 0) { zone = z.name; break; }
		if (!zone) continue;
		let ula = ula_addresses(i);
		for (let a in i['ipv4-address'] ?? [])
			push(out, { zone, iface: i.interface, address: a.address, prefix: a.mask, ula });
	}
	return out;
}

// Names for client addresses, from static DHCP hosts, leases and the neighbor table (which ties IPv6 addresses to them).
function client_names(bus, addresses) {
	let by_ip = {}, by_mac = {};
	for (let _, s in uci_all('dhcp')) {
		if (s['.type'] != 'host' || !s.name) continue;
		if (s.ip) by_ip[s.ip] = s.name;
		for (let raw in as_list(s.mac)) {
			let mac = normalize_mac(raw);
			if (mac) by_mac[mac] = s.name;
		}
	}
	let learn = (ip, mac, name) => {
		if (!name || name == '*') return;
		if (ip) by_ip[ip] ??= name;
		let m = mac ? normalize_mac(mac) : null;
		if (m) by_mac[m] ??= name;
	};
	for (let line in split(readfile('/tmp/dhcp.leases') ?? '', '\n')) {
		let p = split(line, /\s+/);
		if (length(p) >= 4) learn(p[2], p[1], p[3]);
	}
	for (let l in odhcpd_leases(ubus_call(bus, 'dhcp', 'ipv4leases', {})))
		learn(l.address, l.mac, l.hostname);
	for (let l in odhcpd_leases(ubus_call(bus, 'dhcp', 'ipv6leases', {})))
		for (let a in l['ipv6-addr'] ?? [])
			learn(a.address, null, l.hostname);
	let macs = {};
	for (let line in split(command_result('ip neigh show 2>/dev/null', { timeout: 3 }).output ?? '', '\n')) {
		let m = match(line, /^([0-9a-fA-F.:]+) .*lladdr ([0-9a-fA-F:]+)/);
		if (m) macs[m[1]] = normalize_mac(m[2]);
	}
	let out = {};
	for (let ip in addresses) {
		let name = by_ip[ip] ?? (macs[ip] ? by_mac[macs[ip]] : null);
		if (name) out[ip] = name;
	}
	return out;
}

// The TCP ports squid listens on.
function listening_ports() {
	let ports = [];
	for (let line in split(command_result('netstat -lntp 2>/dev/null', { timeout: 3 }).output ?? '', '\n')) {
		let cols = split(trim(line), /[ \t]+/);
		if (length(cols) < 7 || !match(cols[6], /\/(\(squid\)|squid)/)) continue;
		let m = match(cols[3], /:([0-9]+)$/);
		if (m && index(ports, +m[1]) < 0) push(ports, +m[1]);
	}
	return ports;
}

// Per-client request counts from squid's cache manager, which answers only the router itself; this page's own query
// (from the loopback address) is left out. Null when squid does not answer.
function client_stats(port) {
	if (!match(`${port}`, /^[0-9]{1,5}$/)) return null;
	let r = command_result(`wget -q -T 3 -O - http://127.0.0.1:${port}/squid-internal-mgr/client_list 2>/dev/null`, { timeout: 5 });
	if (!r.ok) return null;
	let out = [];
	let cur = null;
	for (let line in split(r.output ?? '', '\n')) {
		let a = match(line, /^Address:[ \t]+([^ \t]+)/);
		if (a) {
			cur = a[1] == '127.0.0.1' || a[1] == '::1' ? null : { ip: a[1], requests: 0, hits: 0, denied: 0 };
			if (cur) push(out, cur);
			continue;
		}
		if (index(line, 'TOTALS') == 0) break;
		if (!cur) continue;
		let m = match(line, /^[ \t]+HTTP Requests[ \t]+([0-9]+)/);
		if (m) { cur.requests = +m[1]; continue; }
		let c = match(line, /^[ \t]+(TCP_[A-Z_]+)[ \t]+([0-9]+)/);
		if (!c) continue;
		if (index(c[1], 'HIT') >= 0) cur.hits += +c[2];
		if (index(c[1], 'DENIED') >= 0) cur.denied += +c[2];
	}
	return out;
}

// Established TCP connections to the proxy ports, per client address: { total, clients: [{ ip, connections }] }.
function active_clients(ports) {
	let r = command_result('netstat -ant 2>/dev/null', { timeout: 3 });
	let by_ip = {};
	let total = 0;
	for (let line in split(r.output ?? '', '\n')) {
		if (index(line, 'ESTABLISHED') < 0) continue;
		let cols = split(trim(line), /[ \t]+/);
		if (length(cols) < 6) continue;
		let m = match(cols[3], /:([0-9]+)$/);
		if (!m || index(ports, +m[1]) < 0) continue;
		let ip = replace(cols[4], /:[0-9]+$/, '');
		ip = replace(ip, /^::ffff:/, '');
		if (ip == '127.0.0.1' || ip == '::1') continue;
		by_ip[ip] = (by_ip[ip] ?? 0) + 1;
		total++;
	}
	let clients = [];
	for (let ip, count in by_ip) push(clients, { ip, connections: count });
	clients = sort(clients, (a, b) => b.connections - a.connections);
	return { total, clients };
}

// The reply of `status`: installation, procd instance, uci settings, squid.conf and the configuration squid runs, clients,
// and the networks and firewall rules around the proxy.
function status() {
	let installed = trim(command_result('command -v squid 2>/dev/null', { timeout: 3 }).output ?? '') != '';
	let version = null;
	if (installed) {
		let vr = command_result('squid -v 2>&1', { timeout: 5 });
		let vm = match(vr.output ?? '', /Version[ \t]+([0-9A-Za-z._-]+)/);
		if (vm) version = vm[1];
	}

	let bus = connect();
	let inst = procd_instance(bus, 'squid');
	let fw = firewall_view();
	let nets = networks(bus, fw.zones);

	let cfg_all = uci_all('squid');
	let sec_name = null;
	let s = null;
	for (let name, val in cfg_all) {
		if (val['.type'] == 'squid') {
			sec_name = name;
			s = val;
			break;
		}
	}

	let config = s ? {
		section: sec_name,
		http_port: s.http_port ?? '3128',
		http_port_options: s.http_port_options ?? '',
		visible_hostname: s.visible_hostname ?? '',
		config_file: s.config_file ?? DEFAULT_CONF,
		coredump_dir: s.coredump_dir ?? '/tmp/squid',
		mime_table: s.mime_table ?? '/etc/squid/mime.conf',
		ssldb: s.ssldb ?? '',
		ssldb_options: s.ssldb_options ?? '',
	} : null;

	let conf_path = safe_conf_path(config?.config_file);
	let squid_conf = conf_path ? (readfile(conf_path, MAX_CONF) ?? '') : '';
	let listening = inst ? listening_ports() : [];
	let port = config?.http_port ?? '3128';
	let hostname = trim(readfile('/proc/sys/kernel/hostname') ?? '');
	let active = active_clients(length(listening) ? listening : [+port]);
	let stats = inst ? client_stats(port) : null;
	let names = client_names(bus, uniq([...map(active.clients, c => c.ip), ...map(stats ?? [], c => c.ip)]));
	bus?.disconnect();

	return {
		generated: time(),
		installed,
		version,
		hostname,
		service: {
			running: inst != null,
			pid: inst?.pid ?? null,
			rss_kb: proc_rss_kb(inst?.pid),
			uptime: process_age(inst?.pid),
		},
		config,
		conf_path,
		squid_conf,
		// The file the init script builds from squid.conf and the uci options.
		effective: readfile(RUNNING_CONF, MAX_CONF * 2) ?? '',
		listening,
		active,
		stats,
		names,
		networks: nets,
		zones: map(fw.zones, z => ({ name: z.name, input: z.input, masq: z.masq })),
		rules: fw.rules,
		redirects: fw.redirects,
	};
}

// The text of squid.conf in the form it is saved in: { error } or { text }.
function normalize(content) {
	if (type(content) != 'string')
		return { error: 'content must be a string.' };
	if (length(content) > MAX_CONF)
		return { error: 'squid.conf exceeds 64 KiB limit.' };
	if (index(content, '\0') >= 0)
		return { error: 'squid.conf contains invalid NUL bytes.' };
	let text = replace(replace(content, /\r\n/g, '\n'), /\r/g, '\n');
	if (length(text) > 0 && substr(text, length(text) - 1, 1) != '\n')
		text += '\n';
	return { text };
}

// Runs `squid -k parse` on a copy of the text in `file`, in /var/run where only root can create it first: the command's
// result, or null when the copy could not be written.
function parse_copy(file, text) {
	if (!writefile(file, text))
		return null;
	let r = command_result(`squid -k parse -f ${file} 2>&1`, { timeout: 10 });
	unlink(file);
	return r;
}

// The `config_check` method: what `squid -k parse` says about { content }, without saving it. Returns { ok, output } or
// { error }.
function config_check(request) {
	let n = normalize(request?.args?.content);
	if (n.error) return n;
	let r = parse_copy('/var/run/flab-squid-lint.conf', n.text);
	return r ? { ok: r.ok, output: r.output } : { error: 'Could not write temporary validation file.' };
}

// The `config_save` method: validates { content } with `squid -k parse`, then atomically replaces squid.conf and reloads.
// Returns { ok, error } or { ok: true, warning } when the file was saved but the reload failed.
function config_save(request) {
	let n = normalize(request?.args?.content);
	if (n.error) return { ok: false, error: n.error };
	let norm = n.text;

	let cfg_all = uci_all('squid');
	let target_raw = DEFAULT_CONF;
	for (let _, val in cfg_all)
		if (val['.type'] == 'squid' && val.config_file) { target_raw = val.config_file; break; }
	let conf_path = safe_conf_path(target_raw);
	if (!conf_path)
		return { ok: false, error: 'Configured squid.conf path is outside /etc/squid/.' };
	// `status` returned only the first MAX_CONF bytes of a larger file, so saving that text would cut it off.
	if ((stat(conf_path)?.size ?? 0) > MAX_CONF)
		return { ok: false, error: 'squid.conf on the router is larger than 64 KiB; edit it there.' };
	if (file_changed(conf_path, request?.args?.base))
		return { ok: false, error: STALE_FILE };

	// Validate syntax before replacing the live config.
	let vr = parse_copy('/var/run/flab-squid-check.conf', norm);
	if (!vr)
		return { ok: false, error: 'Could not write temporary validation file.' };
	if (!vr.ok)
		return { ok: false, error: trim(vr.output ?? '') || 'squid -k parse reported a syntax error.' };

	let tmp = `${conf_path}.flab.tmp`;
	if (!writefile(tmp, norm))
		return { ok: false, error: 'Could not write temporary squid.conf file.' };
	chmod(tmp, 0644);
	if (!rename(tmp, conf_path)) {
		unlink(tmp);
		return { ok: false, error: 'Could not replace squid.conf.' };
	}

	if (stat('/etc/init.d/squid')) {
		let rr = command_result('/etc/init.d/squid reload 2>&1 || /etc/init.d/squid restart 2>&1', { timeout: 15 });
		if (!rr.ok)
			return { ok: true, warning: trim(rr.output ?? '') || 'Saved squid.conf, but reload returned an error.' };
	}
	return { ok: true };
}

// The `restart` method: restarts the service (open connections are cut). Returns { ok, error }.
function restart() {
	let r = command_result('/etc/init.d/squid restart 2>&1', { timeout: 15 });
	return r.ok ? { ok: true } : { ok: false, error: trim(r.output ?? '') || 'Squid did not restart.' };
}

return deferred({
	'flab.squid': {
		// Service, settings, configuration, clients and the firewall around the proxy.
		status: { call: status },
		// Validate and replace squid.conf.
		config_save: { args: { content: '', base: '' }, write: true, call: config_save },
		// What squid says about a text, without saving it; its own lock, so that a check never holds up a save.
		config_check: { args: { content: '' }, write: true, alone: true, call: config_check },
		// Restart Squid.
		restart: { write: true, call: restart },
	},
});
