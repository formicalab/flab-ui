#!/usr/bin/ucode
//
// rpcd ucode plugin reporting the firewall (firewall4 / nftables) as JSON:
//   ubus call flab.firewall status
//
// Everything is discovered at run time, so a new zone, rule or port forward shows up on the next poll.
//
// Sources:
//   - UCI firewall: the configuration (defaults, zones, forwardings, traffic rules, port forwards, NAT, includes)
//   - UCI network: interface names, to find interfaces that are in no zone and to offer them to the zone editor
//   - ubus network.interface dump (netifd): the router's own addresses on each interface, so the page can tell which
//     interface the administrator reaches the router through
//   - `nft -j list ruleset`: what is actually loaded: the hit counters of each rule (matched to the UCI rule by
//     the `!fw4: <name>` comment firewall4 puts on every rule), the packets rejected or dropped per zone, the
//     kernel devices behind each zone, the zones that have a chain set (so a change can be checked against what
//     the firewall really loaded) and the flow-offload devices
//   - procfs: connection tracking usage
//
// Every rule and port forward carries its UCI section name (`section`), the identity the editing page uses.
//
// rpcd runs plugins in-process, so this must not call ubus objects served by rpcd itself.

'use strict';
import { deferred } from 'flab.worker';

import { connect } from 'ubus';
import { command_result, ubus_call, uci_all, sysfs, num, as_list, whole } from 'flab.util';
import { lsdir, readfile } from 'fs';

// Adds the packet and byte counts of the nft counter `c` to the accumulator `acc` ({ packets, bytes }).
const sum_counter = (acc, c) => {
	acc.packets += c.packets ?? 0;
	acc.bytes += c.bytes ?? 0;
};

//#region nftables

// The nft counter expression of a rule ({ packets, bytes }), or null when the rule has no counter.
function counter_of(rule) {
	for (let e in rule.expr ?? [])
		if (e.counter)
			return e.counter;
	return null;
}

// Devices named by an `iifname` / `oifname` match, whether a single name or a set.
function match_devices(rule) {
	let out = [];
	for (let e in rule.expr ?? []) {
		let key = e.match?.left?.meta?.key;
		if (key != 'iifname' && key != 'oifname')
			continue;
		let r = e.match.right;
		for (let d in (type(r) == 'object' ? r.set : [ r ]) ?? [])
			if (type(d) == 'string')
				push(out, d);
	}
	return out;
}

// What the kernel has loaded, from `nft -j list ruleset`, restricted to firewall4's inet "fw4" table:
// chain/rule counts, base-chain policies, per-comment and per-chain hit counters, the devices behind each
// zone and the flowtable. Null when nftables or the fw4 table is not there.
function nft_state(text) {
	let doc = json(text || 'null');
	if (!doc?.nftables)
		return null;

	let st = { chains: 0, rules: 0, policy: {}, hits: {}, chain_hits: {}, devices: {}, zones: {}, flowtable: null };
	let found = false;
	for (let item in doc.nftables) {
		if (item.chain?.table == 'fw4' && item.chain.family == 'inet') {
			found = true;
			st.chains++;
			if (item.chain.policy)
				st.policy[item.chain.name] = item.chain.policy;
		}
		else if (item.flowtable?.table == 'fw4') {
			st.flowtable = { devices: item.flowtable.dev ?? [] };
		}
		else if (item.rule?.table == 'fw4' && item.rule.family == 'inet') {
			let rule = item.rule;
			st.rules++;
			// firewall4 puts at least the zone's default verdict rule in input_<zone>. Checking rules (not just chain
			// existence) ignores empty ghost chains left behind when `fw4 reload` runs `flush table inet fw4` after a zone is deleted.
			let z = match(rule.chain ?? '', /^input_(.+)$/);
			if (z)
				st.zones[z[1]] = true;
			let c = counter_of(rule);
			if (c) {
				let comment = rule.comment;
				// Only rules firewall4 generated carry the "!fw4: <name>" comment; their counters are
				// summed per comment because one UCI section can expand to several nft rules.
				if (comment && index(comment, '!fw4: ') == 0) {
					st.hits[comment] ??= { packets: 0, bytes: 0 };
					sum_counter(st.hits[comment], c);
				}
				st.chain_hits[rule.chain] ??= { packets: 0, bytes: 0 };
				sum_counter(st.chain_hits[rule.chain], c);
			}
			// The base chains jump to the per-zone chains by device, which tells which devices a zone covers.
			for (let e in rule.expr ?? []) {
				let m = match(e.jump?.target ?? '', /^(input|forward|output)_(.+)$/);
				if (m)
					for (let d in match_devices(rule)) {
						st.devices[m[2]] ??= {};
						st.devices[m[2]][d] = true;
					}
			}
		}
	}
	return found ? st : null;
}

//#endregion

//#region UCI

// The name firewall4 puts into the nft comment of a section: its `name` option, else `@<type>[N]` for an
// anonymous section (N counts sections of that type in configuration order) or the section name.
function comment_key(s, index_of_type) {
	if (s.name)
		return s.name;
	return s['.anonymous'] ? `@${s['.type']}[${index_of_type}]` : s['.name'];
}

// Hit counters ({ packets, bytes }) of the nft rules generated for the section named `key`; null when
// nftables is not loaded, the section is disabled or no rule has hit counters.
function hits_of(nft, key, enabled) {
	if (!nft || !enabled)
		return null;
	return nft.hits[`!fw4: ${key}`] ?? null;
}

// Traffic rejected or dropped for a zone: `dir` is "from" or "to", and firewall4 names the chains
// reject_<dir>_<zone> / drop_<dir>_<zone>. Returns { action, packets, bytes } for the first chain that
// exists, or null when the zone has neither.
function blocked(nft, dir, zone) {
	if (!nft)
		return null;
	for (let action in [ 'reject', 'drop' ]) {
		let c = nft.chain_hits[`${action}_${dir}_${zone}`];
		if (c || nft.policy[`${action}_${dir}_${zone}`] != null)
			return { action, packets: c?.packets ?? 0, bytes: c?.bytes ?? 0 };
	}
	return null;
}

// JSON view of a UCI zone section: policies (a zone without its own takes the ones of the defaults section),
// the zones it forwards to and the kernel devices behind it. `all` is the whole firewall config (for forwardings).
function zone_view(s, all, nft, defaults) {
	let name = s.name;
	let forwards = [];
	for (let n, f in all)
		if (f['.type'] == 'forwarding' && f.src == name && f.dest && f.enabled != '0')
			push(forwards, f.dest);
	let devices = nft?.devices[name] ? sort(keys(nft.devices[name])) : [];
	return {
		name,
		networks: as_list(s.network),
		devices,
		input: uc(s.input ?? defaults.input), output: uc(s.output ?? defaults.output), forward: uc(s.forward ?? defaults.forward),
		masq: s.masq == '1', mtu_fix: s.mtu_fix == '1',
		forwards,
		enabled: s.enabled != '0',
		// Packets the zone's reject/drop chains turned away: traffic from the zone to the router (`from`) and
		// traffic forwarded toward the zone (`to`).
		blocked_from: blocked(nft, 'from', name),
		blocked_to: blocked(nft, 'to', name),
	};
}

// JSON view of a traffic rule section; `key` is its nft comment name (see comment_key). `scheduled` is
// true when the rule only applies at certain times (start/stop time or weekdays).
function rule_view(s, key, nft) {
	let enabled = s.enabled != '0';
	return {
		name: s.name ?? null, key, section: s['.name'],
		src: s.src, dest: s.dest,
		proto: s.proto ? as_list(s.proto) : [],
		src_ip: as_list(s.src_ip), dest_ip: as_list(s.dest_ip),
		src_port: as_list(s.src_port), dest_port: as_list(s.dest_port),
		icmp_type: as_list(s.icmp_type),
		family: s.family ?? 'any',
		target: uc(s.target ?? 'DROP'),
		limit: s.limit,
		scheduled: s.start_time != null || s.stop_time != null || s.weekdays != null,
		enabled,
		hits: hits_of(nft, key, enabled),
	};
}

// JSON view of a port forward (`redirect`, DNAT by default) or `nat` (SNAT by default) section. A nat
// section's snat_ip/snat_port are reported in the dest_ip/dest_port fields; proto defaults to tcp and udp.
function redirect_view(s, key, nft) {
	let enabled = s.enabled != '0';
	let snat = s['.type'] == 'nat';
	return {
		name: s.name ?? null, key, section: s['.name'], kind: s['.type'],
		src: s.src, dest: s.dest,
		proto: s.proto ? as_list(s.proto) : [ 'tcp', 'udp' ],
		src_ip: as_list(s.src_ip), src_dip: as_list(s.src_dip), src_dport: as_list(s.src_dport),
		dest_ip: s.dest_ip ?? s.snat_ip, dest_port: as_list(s.dest_port ?? s.snat_port),
		family: s.family ?? 'any',
		target: uc(s.target ?? (snat ? 'SNAT' : 'DNAT')),
		enabled,
		hits: hits_of(nft, key, enabled),
	};
}

// The router's interfaces (netifd, from /etc/config/network) as [{ name, disabled, proto, addrs }], sorted by name: `addrs` are the
// router's own addresses on the interface (ubus network.interface dump, which only lists interfaces that are up). The zone editor
// offers these, and the page recognizes the interface it is reached through by an address.
function networks(conn) {
	let addrs = {};
	let dump = conn ? ubus_call(conn, 'network.interface', 'dump', {}) : null;
	for (let i in dump?.interface ?? []) {
		let list = [];
		for (let a in i['ipv4-address'] ?? [])
			push(list, a.address);
		for (let a in i['ipv6-address'] ?? [])
			push(list, a.address);
		addrs[i.interface] = list;
	}
	let out = [];
	for (let n, s in uci_all('network'))
		if (s['.type'] == 'interface')
			push(out, { name: n, disabled: s.disabled == '1', proto: s.proto, addrs: addrs[n] ?? [] });
	return sort(out, (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Interfaces (netifd) that no zone contains: traffic from them reaches the final reject of the base chains.
function unzoned(nets, all_zone_networks) {
	let out = [];
	for (let n in nets)
		if (n.name != 'loopback' && !n.disabled && index(all_zone_networks, n.name) < 0)
			push(out, n.name);
	return sort(out);
}

//#endregion

// Why a command_result() failed, as the end of a sentence.
function describe_failure(result) {
	if (result.timed_out)
		return 'timed out';
	if (result.truncated)
		return 'returned more output than allowed';
	return `failed (exit ${result.code ?? 'unknown'})`;
}

// Builds the flab.firewall status reply from the UCI firewall config (in configuration order) joined with
// the loaded nftables state.
function collect() {
	let all = uci_all('firewall');
	let kernel = command_result('nft -j list ruleset 2>/dev/null');
	let nft = kernel.ok ? nft_state(kernel.output) : null;
	let sections = sort(values(all), (a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));

	// Only the first defaults section counts. Without one, or without a policy in it, firewall4 drops.
	let defaults = {
		input: 'DROP', output: 'DROP', forward: 'DROP',
		synflood_protect: false, flow_offloading: false, flow_offloading_hw: false, drop_invalid: false,
	};
	for (let s in sections)
		if (s['.type'] == 'defaults') {
			defaults = {
				input: uc(s.input ?? 'DROP'), output: uc(s.output ?? 'DROP'), forward: uc(s.forward ?? 'DROP'),
				// syn_flood is the older name of synflood_protect.
				synflood_protect: (s.synflood_protect ?? s.syn_flood) == '1',
				flow_offloading: s.flow_offloading == '1', flow_offloading_hw: s.flow_offloading_hw == '1',
				drop_invalid: s.drop_invalid == '1',
			};
			break;
		}

	let zones = [], rules = [], redirects = [], includes = [], ipsets = 0;
	// counts[type] is the number of earlier sections of that type, the N in firewall4's "@rule[N]" names.
	let counts = {};
	for (let s in sections) {
		let t = s['.type'];
		let n = counts[t] ?? 0;
		counts[t] = n + 1;
		if (t == 'zone')
			push(zones, zone_view(s, all, nft, defaults));
		else if (t == 'rule')
			push(rules, rule_view(s, comment_key(s, n), nft));
		else if (t == 'redirect' || t == 'nat')
			push(redirects, redirect_view(s, comment_key(s, n), nft));
		else if (t == 'include' && s.path)
			push(includes, { path: s.path, type: s.type ?? 'script', enabled: s.enabled != '0' });
		else if (t == 'ipset')
			ipsets++;
	}

	let zoned = [];
	for (let z in zones)
		for (let n in z.networks)
			push(zoned, n);
	let nets = networks(connect());

	return {
		generated: time(),
		...(kernel.ok ? {} : { ok: false, error: `The firewall state query ${describe_failure(kernel)}.` }),
		engine: kernel.ok ? (nft ? 'nftables' : 'none') : 'unknown',
		running: kernel.ok ? nft != null : null,
		defaults, zones, rules, redirects, includes, ipsets,
		hooks: nft ? { input: nft.policy.input, forward: nft.policy.forward, output: nft.policy.output } : null,
		flowtable: nft?.flowtable,
		nft: nft ? { chains: nft.chains, rules: nft.rules } : null,
		// The zones the firewall has loaded (a chain set each), or null when nftables has no fw4 table.
		loaded_zones: nft ? sort(keys(nft.zones)) : null,
		conntrack: {
			count: num(sysfs('/proc/sys/net/netfilter/nf_conntrack_count')),
			max: num(sysfs('/proc/sys/net/nf_conntrack_max')),
		},
		networks: nets,
		unzoned: unzoned(nets, zoned),
	};
}

//#endregion

//#region Custom nftables files

// The files firewall4 includes into its table; at most MAX_CUSTOM of them, MAX_CUSTOM_BYTES of each.
const CUSTOM_DIR = '/etc/nftables.d';
const MAX_CUSTOM = 20;
const MAX_CUSTOM_BYTES = 65536;

// The `custom` method: { files: [{ name, path, text, truncated }] }, the *.nft files of /etc/nftables.d in fw4's order.
function custom() {
	let names = sort(filter(lsdir(CUSTOM_DIR) ?? [], n => whole(n, /[A-Za-z0-9._-]+\.nft/)));
	return {
		files: map(slice(names, 0, MAX_CUSTOM), function(name) {
			let path = `${CUSTOM_DIR}/${name}`;
			let text = readfile(path) ?? '';
			return { name, path, text: substr(text, 0, MAX_CUSTOM_BYTES), truncated: length(text) > MAX_CUSTOM_BYTES };
		}),
	};
}

// The `custom_check` method: `fw4 check`, which renders the whole ruleset with these files and has nft check it without
// loading it. Returns { ok, output }.
function custom_check() {
	let r = command_result('fw4 check 2>&1', { timeout: 20 });
	return { ok: r.ok, output: r.output };
}

//#endregion

// rpcd registration: ubus object flab.firewall. No method takes arguments.
return deferred({
	'flab.firewall': {
		// Configuration joined with the loaded ruleset.
		status: { call: collect },
		// The custom nftables files and their check.
		custom: { call: custom },
		custom_check: { call: custom_check },
	},
});
