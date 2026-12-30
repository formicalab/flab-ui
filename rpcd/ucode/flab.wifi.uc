#!/usr/bin/ucode
//
// rpcd ucode plugin exposing Wi-Fi client state as JSON:
//   ubus call flab.wifi clients
//   ubus call flab.wifi disconnect '{"ifname":"phy0-ap0","mac":"..."}'   deauthenticate a client, optional `ban` in seconds (on request only)
//   ubus call flab.wifi steer '{"ifname":"phy0-ap0","target":"phy1-ap0","mac":"..."}'   ask a client to move to another interface, optional `force` seconds (on request only)
//
// Only sanitized client data is returned; Wi-Fi keys from `network.wireless status`
// are never copied into the result.
//
// Sources: ubus (network.wireless status, hostapd.<if> get_clients, dhcp
// ipv4leases), `hostapd_cli all_sta`, `iw dev <if> station dump`, UCI wireless/network/dhcp, /proc/net/arp,
// `ip -6 neigh`, /etc/ethers and /tmp/hosts.
//
// rpcd runs plugins in-process, so this must not call ubus objects that rpcd itself
// serves (any rpcd plugin object): the call would block on rpcd's own event loop.

'use strict';
import { deferred } from 'flab.worker';

import { cursor } from 'uci';
import { connect } from 'ubus';
import { readfile } from 'fs';
import { run, safe_ifname, normalize_mac, security_label, dhcpv6_by_mac, odhcpd_leases, as_list, iw_mld_links, freq_band } from 'flab.util';

// IEEE 802.11 AKM suite selectors (OUI-type as hostapd prints them) -> short authentication names.
const AKM_NAMES = {
	'00-0f-ac-1': '802.1X', '00-0f-ac-2': 'PSK', '00-0f-ac-3': 'FT-802.1X',
	'00-0f-ac-4': 'FT-PSK', '00-0f-ac-5': 'WPA-SHA256', '00-0f-ac-6': 'PSK-SHA256',
	'00-0f-ac-8': 'SAE', '00-0f-ac-9': 'FT-SAE', '00-0f-ac-11': 'Suite-B',
	'00-0f-ac-12': 'Suite-B-192', '00-0f-ac-13': 'FT-802.1X-SHA384', '00-0f-ac-18': 'OWE',
	'00-0f-ac-24': 'SAE-EXT', '00-0f-ac-25': 'FT-SAE-EXT',
};
// Pairwise cipher suite selectors -> short cipher names.
const CIPHER_NAMES = {
	'00-0f-ac-2': 'TKIP', '00-0f-ac-4': 'CCMP', '00-0f-ac-8': 'GCMP',
	'00-0f-ac-9': 'GCMP-256', '00-0f-ac-10': 'CCMP-256',
};
// Per-client label for mixed WPA2/WPA3 interfaces, keyed by AKM suite.
const AKM_SECURITY = {
	'00-0f-ac-8': 'WPA3 (SAE)', '00-0f-ac-9': 'WPA3 (FT-SAE)', '00-0f-ac-2': 'WPA2 (PSK)',
	'00-0f-ac-6': 'WPA2 (PSK-256)', '00-0f-ac-4': 'WPA2 (FT-PSK)', '00-0f-ac-18': 'OWE',
	'00-0f-ac-24': 'WPA3 (SAE)', '00-0f-ac-25': 'WPA3 (FT-SAE)',
};
// Security score (see security_score): points per AKM name, pairwise cipher and SAE group (IANA group number as a string), for protected management frames, and the
// lowest score of each grade. The `*_unknown` values are the neutral points of a fact the access point did not report; `no_sae` is what the other AKMs get in place of
// an SAE group. The weights match the CLI utility. The `clients` reply carries the table, so the UI explains the score with the numbers that compute it.
const SCORING = {
	akm: {
		'FT-SAE': 48, 'SAE': 48, 'FT-SAE-EXT': 48, 'SAE-EXT': 48, 'Suite-B-192': 45, 'FT-802.1X-SHA384': 42, 'Suite-B': 40,
		'802.1X': 40, 'FT-802.1X': 38, 'OWE': 35, 'PSK-SHA256': 32, 'FT-PSK': 30, 'WPA-SHA256': 28, 'PSK': 25,
	},
	akm_unknown: 20,
	cipher: { 'GCMP-256': 25, 'GCMP': 23, 'CCMP-256': 20, 'CCMP': 18, 'TKIP': 5 },
	cipher_unknown: 15,
	group: { '21': 15, '20': 12, '19': 10 },
	group_unknown: 10,
	no_sae: 8,
	pmf_on: 10,
	pmf_off: 2,
	pmf_unknown: 5,
	grades: [['A+', 95], ['A', 85], ['B', 70], ['C', 50], ['D', 0]],
};

// Parse `hostapd_cli all_sta` into { mac: { key: value } }; the AKM, cipher, SAE group and
// PMF fields are not exposed by ubus get_clients. `link` asks one link of a multi-link (MLO) interface.
function hostapd_all_sta(ifname, link) {
	let result = {};
	if (!safe_ifname(ifname))
		return result;

	let current = null;
	for (let line in split(run('hostapd_cli -i ' + ifname + (link != null ? ' -l ' + +link : '') + ' all_sta 2>/dev/null'), '\n')) {
		let mac = match(line, /^([0-9a-fA-F:]{17})$/);
		if (mac) {
			current = {};
			result[lc(mac[1])] = current;
			continue;
		}
		let kv = current ? match(line, /^([^=]+)=(.*)$/) : null;
		if (kv)
			current[kv[1]] = kv[2];
	}
	return result;
}

// Parse `iw dev <if> station dump` into { mac: raw block }; the only source of channel width.
function iw_stations(ifname) {
	let result = {};
	if (!safe_ifname(ifname))
		return result;

	for (let block in split(run('iw dev ' + ifname + ' station dump 2>/dev/null'), /\nStation /)) {
		let m = match(block, /^(Station )?([0-9a-fA-F:]{17})/);
		if (m)
			result[lc(m[2])] = block;
	}
	return result;
}

// Normalizes the various PMF (802.11w, protected management frames) indications to 1 (in use), 0 (not
// in use) or null (unknown). Precedence: the [MFP] station flag, then hostapd's explicit value, then
// inference from the AKM.
function normalize_pmf(akm_code, raw, flags) {
	if (flags && match(flags, /\[MFP\]/))
		return 1;
	if (raw === true || raw == 'true' || raw == '1')
		return 1;
	if (raw === false || raw == 'false')
		return 0;
	if (raw != null)
		return (+raw >= 1) ? 1 : 0;
	// SAE and OWE mandate PMF, so infer it when hostapd does not report it.
	if (akm_code && match(akm_code, /^00-0f-ac-(8|9|18|24|25)$/))
		return 1;
	return null;
}

// Raw security facts of one client: AKM and cipher selector codes, SAE group and PMF state. `hc` is the
// ubus get_clients entry and `hs` the `hostapd_cli all_sta` entry; either may be undefined, and hostapd_cli
// is preferred because get_clients does not carry these fields.
function security_fields(hc, hs) {
	let akm_code = hs?.AKMSuiteSelector ?? hc?.akm_suite_selector ?? hc?.AKMSuiteSelector;
	let cipher_code = hs?.dot11RSNAStatsSelectedPairwiseCipher ?? hc?.pairwise_cipher;
	let sae_group = hs?.sae_group ?? hc?.sae_group;
	let raw_pmf = hs?.hostapdMFPR ?? hs?.mfp ?? hc?.mfp;

	return {
		akm_code, cipher_code, sae_group,
		pmf: normalize_pmf(akm_code, raw_pmf, hs?.flags),
	};
}

// The 0-100 score of SCORING: its parts, the ones `assumed` because the access point did not report them (then `partial` is set) and the grade.
function security_score(akm, cipher, sae_group, pmf) {
	let assumed = [];
	let part = (name, value, fallback) => {
		if (value != null)
			return value;
		push(assumed, name);
		return fallback;
	};
	let points = {
		akm: part('akm', SCORING.akm[akm], SCORING.akm_unknown),
		cipher: part('cipher', SCORING.cipher[cipher], SCORING.cipher_unknown),
		// Only SAE has a Diffie-Hellman group to rate.
		group: match(akm, /SAE/) ? part('group', SCORING.group['' + sae_group], SCORING.group_unknown) : SCORING.no_sae,
		pmf: part('pmf', pmf == null ? null : (+pmf >= 1) ? SCORING.pmf_on : SCORING.pmf_off, SCORING.pmf_unknown),
	};
	let score = points.akm + points.cipher + points.group + points.pmf;
	let grade = filter(SCORING.grades, g => score >= g[1])[0][0];
	return { score, grade, partial: length(assumed) > 0, points, assumed };
}

// Wi-Fi generation of a client: from hostapd's capability flags when present, else from the MCS wording
// of the iw bitrate lines. A plain legacy rate is reported as 802.11a/g. Only hostapd_cli (`hs`) flags
// Wi-Fi 7: ubus get_clients (`hc`) has no EHT flag.
function wifi_standard(hc, hs, block) {
	if (hc?.eht || match(hs?.flags ?? '', /\[EHT\]/)) return '802.11be';
	if (hc?.he) return '802.11ax';
	if (hc?.vht) return '802.11ac';
	if (hc?.ht) return '802.11n';
	if (!block) return null;
	if (match(block, /[rt]x bitrate.*EHT-MCS/)) return '802.11be';
	if (match(block, /[rt]x bitrate.*HE-MCS/)) return '802.11ax';
	if (match(block, /[rt]x bitrate.*VHT-MCS/)) return '802.11ac';
	if (match(block, /[rt]x bitrate.*MCS/)) return '802.11n';
	if (match(block, /rx bitrate.*(54|48|36|24|18|12|9|6) MBit\/s/)) return '802.11a/g';
	return null;
}

// Bitrate in Mbit/s for `dir` ("tx" or "rx"): hostapd reports 10 bit/s units, iw reports Mbit/s text.
function bitrate(hc, block, dir) {
	let raw = hc?.rate?.[dir];
	if (raw != null && +raw > 0)
		return +raw / 100000.0;
	let m = block ? match(block, regexp(dir + ' bitrate:\\s+([0-9.]+)')) : null;
	return m ? +m[1] : null;
}

// Channel width in MHz of a station, from the "NNMHz" token in its iw bitrate lines; a bitrate line
// without one is a 20 MHz legacy rate. Null without iw data.
function channel_width(block) {
	if (!block)
		return null;
	let m = match(block, /([0-9]+)MHz/);
	if (m)
		return +m[1];
	return match(block, /bitrate/) ? 20 : null;
}

// Signal strength in dBm: hostapd's ubus value first, then all_sta, then iw's "signal:" line.
function signal_dbm(hc, hs, block) {
	if (hc?.signal != null) return +hc.signal;
	if (hs?.signal != null) return +hs.signal;
	let m = block ? match(block, /signal:\s+(-?[0-9]+)/) : null;
	return m ? +m[1] : null;
}

// Sort rank of an IPv6 address (higher sorts first via ipv6_by_mac): link-local 10, ULA (fc/fd) 20,
// anything else (global) 30.
function ipv6_rank(addr) {
	return match(addr, /^fe80:/i) ? 10 : match(addr, /^(fc|fd)/i) ? 20 : 30;
}

// Netdevs behind wireless networks ({ device: true }); ARP/neighbor rows on WAN, VPN or service links are ignored.
function wireless_devices(uci) {
	let devices = {};
	uci.foreach('wireless', 'wifi-iface', (s) => {
		let nets = as_list(s.network);
		for (let net in nets) {
			let dev = net ? (uci.get('network', net, 'device') ?? uci.get('network', net, 'ifname')) : null;
			if (dev)
				devices[dev] = true;
		}
	});
	return devices;
}

// IPv4 address per MAC from /proc/net/arp (resolved entries only, flag 0x2 = ATF_COM, restricted to the
// wireless devices when known), overridden by the active DHCP lease.
function ipv4_by_mac(devices, leases) {
	let cache = {};
	let restrict = length(keys(devices)) > 0;
	let arp = split(readfile('/proc/net/arp') ?? '', '\n');
	// Row 0 is the column header; columns: IP, HW type, flags, MAC, mask, device.
	for (let i = 1; i < length(arp); i++) {
		let p = split(arp[i], /\s+/);
		if (length(p) >= 6 && (+p[2] & 0x2) && p[3] != '00:00:00:00:00:00' &&
		    (!restrict || devices[p[5]]))
			cache[lc(p[3])] = p[0];
	}
	// An active DHCP lease is the most authoritative address.
	for (let mac, l in leases)
		if (l.address)
			cache[mac] = l.address;
	return cache;
}

// IPv6 addresses per MAC from `ip -6 neigh show` and the DHCPv6 leases (`assigned`, dhcpv6_by_mac) as { mac: [address, ...] }, skipping failed/incomplete
// entries and non-wireless devices, with global addresses ordered before ULA and link-local ones.
function ipv6_by_mac(devices, assigned) {
	let cache = {};
	let restrict = length(keys(devices)) > 0;
	for (let line in split(run('ip -6 neigh show 2>/dev/null'), '\n')) {
		let p = split(line, /\s+/);
		// Lines look like "<addr> dev <if> lladdr <mac> <STATE>"; locate the keyword positions.
		let dev = index(p, 'dev'), ll = index(p, 'lladdr');
		if (dev < 0 || ll < 0 || ll + 1 >= length(p) || dev + 1 >= length(p))
			continue;
		let state = p[length(p) - 1];
		if (state == 'FAILED' || state == 'INCOMPLETE' ||
		    (restrict && !devices[p[dev + 1]]))
			continue;
		let mac = lc(p[ll + 1]);
		cache[mac] ??= [];
		if (index(cache[mac], p[0]) < 0)
			push(cache[mac], p[0]);
	}
	// What DHCPv6 assigned completes it: an address the router has not talked to lately is not in the neighbor table.
	for (let mac, a in assigned) {
		cache[mac] ??= [];
		for (let addr in a.addresses)
			if (index(cache[mac], addr) < 0)
				push(cache[mac], addr);
	}
	// Rank globally routable addresses first; ties keep neighbor-table order like the CLI utility.
	for (let mac, list in cache) {
		let seen = slice(list);
		cache[mac] = sort(list, (a, b) => (ipv6_rank(b) - ipv6_rank(a)) || (index(seen, a) - index(seen, b)));
	}
	return cache;
}

// Active DHCPv4 leases as { normalized mac: lease }, from the dhcp ubus object (served by odhcpd, not rpcd).
function lease_map(ubus) {
	let map = {};
	let res = ubus.call('dhcp', 'ipv4leases') ?? {};
	for (let l in odhcpd_leases(res)) {
		let mac = normalize_mac(l.mac ?? '');
		if (mac)
			map[mac] = l;
	}
	return map;
}

// Display name per MAC, in order of precedence: static dhcp host entries, DHCP lease hostnames, then
// /etc/ethers ("<mac> <name>" lines).
function name_by_mac(uci, leases) {
	let names = {};
	uci.load('dhcp');
	uci.foreach('dhcp', 'host', (s) => {
		// A host entry may list several MACs.
		for (let raw in as_list(s.mac)) {
			let mac = normalize_mac(raw);
			if (mac && s.name)
				names[mac] = s.name;
		}
	});
	for (let mac, l in leases)
		if (!names[mac] && l.hostname && l.hostname != '*')
			names[mac] = l.hostname;
	for (let line in split(readfile('/etc/ethers') ?? '', '\n')) {
		let p = split(line, /\s+/);
		let mac = length(p) >= 2 ? normalize_mac(p[0]) : null;
		if (mac && !names[mac])
			names[mac] = p[1];
	}
	return names;
}

// Assembles the JSON object of one client from the three data sources (`hc` ubus get_clients entry, `hs`
// hostapd_cli all_sta entry, `block` iw station text; any may be undefined) and the address/name maps
// in `net`. On a mixed WPA2/WPA3 interface the client's own AKM decides the security label. The rating is
// only computed when both AKM and cipher are known; hostname has any domain suffix stripped.
function build_client(mac, base_security, hc, hs, block, net) {
	let sec = security_fields(hc, hs);
	let akm = sec.akm_code ? (AKM_NAMES[sec.akm_code] ?? sec.akm_code) : null;
	let cipher = sec.cipher_code ? (CIPHER_NAMES[sec.cipher_code] ?? sec.cipher_code) : null;

	let security = base_security;
	if (match(base_security, /Mixed/)) {
		if (sec.akm_code && AKM_SECURITY[sec.akm_code])
			security = AKM_SECURITY[sec.akm_code];
		else if (sec.sae_group != null)
			security = 'WPA3 (SAE)';
	}

	let client = {
		mac,
		ipv4: net.ipv4[mac],
		ipv6: net.ipv6[mac] ?? [],
		ipv6_prefixes: net.assigned[mac]?.prefixes ?? [],
		hostname: net.names[mac] ?? (net.ipv4[mac] ? net.hosts[net.ipv4[mac]] : null),
		signal: signal_dbm(hc, hs, block),
		standard: wifi_standard(hc, hs, block),
		width: channel_width(block),
		tx: bitrate(hc, block, 'tx'),
		rx: bitrate(hc, block, 'rx'),
		security,
		akm, cipher,
		sae_group: sec.sae_group != null ? +sec.sae_group : null,
		pmf: sec.pmf,
		connected: hs?.connected_time != null ? +hs.connected_time : null,
		rx_bytes: hc?.bytes?.rx,
		tx_bytes: hc?.bytes?.tx,
	};

	if (client.hostname) {
		let dot = index(client.hostname, '.');
		if (dot > 0)
			client.hostname = substr(client.hostname, 0, dot);
	}
	if (akm && cipher)
		client.rating = security_score(akm, cipher, sec.sae_group, sec.pmf);
	return client;
}

// Hostname per IP address from the dnsmasq/odhcpd hosts files in /tmp/hosts (first entry wins).
function ip_hosts() {
	let map = {};
	for (let f in split(run('ls /tmp/hosts 2>/dev/null'), '\n')) {
		if (!match(f, /^[A-Za-z0-9._-]+$/))
			continue;
		for (let line in split(readfile('/tmp/hosts/' + f) ?? '', '\n')) {
			let p = split(line, /\s+/);
			if (length(p) >= 2 && p[1] != '' && !map[p[0]])
				map[p[0]] = p[1];
		}
	}
	return map;
}

// The clients of a multi-link (MLO) interface spanning the radios `devices` (`bands` maps a radio to its band), each once, as
// { radio: [client] }. A client is listed under the radio of the link it associated on and carries the radios of all its links
// in `links`: hostapd lists a client that uses several links on every one of them, and a single-link device on the link it joined.
function mld_clients(ubus, ifname, devices, bands, security, net) {
	let radio_of = {}, ids = [];
	for (let l in iw_mld_links(ifname)) {
		let radio = filter(devices, (d) => bands[d] == freq_band(l.freq))[0];
		if (radio != null) {
			radio_of[l.link_id] = radio;
			push(ids, l.link_id);
		}
	}

	let hc_all = {};
	for (let m, c in ubus.call('hostapd.' + ifname, 'get_clients')?.clients ?? {})
		hc_all[lc(m)] = c;
	let hs_all = {}, on = {};
	for (let id in ids)
		for (let mac, sta in hostapd_all_sta(ifname, id)) {
			hs_all[mac] ??= sta;
			on[mac] ??= [];
			push(on[mac], id);
		}
	let iw_all = iw_stations(ifname);

	let macs = {};
	for (let m in hc_all) macs[m] = true;
	for (let m in hs_all) macs[m] = true;
	for (let m in iw_all) macs[m] = true;

	let out = {};
	for (let mac in sort(keys(macs))) {
		let hc = hc_all[mac];
		let links = length(hc?.links) ? map(hc.links, (l) => l.link_id) : on[mac] ?? [];
		let home = radio_of[hc?.assoc_link_id ?? links[0]] ?? devices[0];
		let client = build_client(mac, security, hc, hs_all[mac], iw_all[mac], net);
		client.links = filter(map(links, (id) => radio_of[id]), (r) => r != null);
		out[home] ??= [];
		push(out[home], client);
	}
	return out;
}

// Builds the flab.wifi clients reply: for every enabled radio and interface, the union of the clients seen
// by hostapd (ubus and all_sta) and iw, keyed by MAC.
function collect() {
	let uci = cursor();
	let ubus = connect();
	uci.load('wireless');
	uci.load('network');

	let wl = ubus.call('network.wireless', 'status') ?? {};
	let devices = wireless_devices(uci);
	let leases = lease_map(ubus);
	let names = name_by_mac(uci, leases);
	// DHCPv6 leases are by DUID: a hostname ties the ones that have no MAC in their DUID to a device.
	let by_name = {};
	for (let mac, name in names)
		by_name[lc(split(name, '.')[0])] = mac;
	let assigned = dhcpv6_by_mac(ubus, by_name);
	let net = {
		ipv4: ipv4_by_mac(devices, leases),
		ipv6: ipv6_by_mac(devices, assigned),
		assigned,
		names,
		hosts: ip_hosts(),
	};

	let radios = [], bands = {}, mld = {};
	uci.foreach('wireless', 'wifi-device', (r) => {
		if (r.disabled != '1')
			bands[r['.name']] = r.band ?? wl[r['.name']]?.config?.band;
	});

	uci.foreach('wireless', 'wifi-device', (r) => {
		if (r.disabled == '1')
			return;
		let name = r['.name'];
		let cfg = wl[name]?.config ?? {};
		let radio = {
			name,
			band: r.band ?? cfg.band,
			channel: cfg.channel ?? r.channel ?? 'auto',
			htmode: cfg.htmode ?? r.htmode,
			interfaces: [],
		};

		uci.foreach('wireless', 'wifi-iface', (s) => {
			let devices = as_list(s.device);
			if (index(devices, name) < 0 || s.disabled == '1')
				return;

			// Match the netifd interface by section, or by SSID as a fallback; the UCI ifname is the last resort.
			let ifname = null;
			for (let i in wl[name]?.interfaces ?? []) {
				if (i.section == s['.name'] || (i.config?.ssid == s.ssid && i.ifname)) {
					ifname = i.ifname ?? i.config?.ifname;
					break;
				}
			}
			ifname ??= s.ifname;

			let iface = {
				section: s['.name'],
				ssid: s.ssid,
				mode: s.mode ?? 'ap',
				security: security_label(s.encryption),
				ifname,
				clients: [],
			};

			if (s.mlo == '1')
				iface.mlo = { radios: devices };

			if (ifname && safe_ifname(ifname) && iface.mlo) {
				mld[ifname] ??= mld_clients(ubus, ifname, filter(devices, (d) => bands[d] != null), bands, iface.security, net);
				iface.clients = mld[ifname][name] ?? [];
			} else if (ifname && safe_ifname(ifname)) {
				let hc_all = ubus.call('hostapd.' + ifname, 'get_clients')?.clients ?? {};
				let hs_all = hostapd_all_sta(ifname);
				let iw_all = iw_stations(ifname);

				// Union of the MACs known to any of the three sources.
				let macs = {};
				for (let m in hc_all) macs[lc(m)] = true;
				for (let m in hs_all) macs[m] = true;
				for (let m in iw_all) macs[m] = true;

				for (let mac in sort(keys(macs)))
					push(iface.clients, build_client(mac, iface.security, hc_all[mac], hs_all[mac], iw_all[mac], net));
			}
			push(radio.interfaces, iface);
		});

		push(radios, radio);
	});

	return { radios, scoring: SCORING };
}

//#region Disconnecting a client

// The reply of `disconnect`: sends the client `mac` on the access point `ifname` a deauthentication through hostapd's ubus object (`del_client`, reason 3, "leaving").
// The client can reconnect at once unless `ban` is a number of seconds (1 to 3600), in which case hostapd also refuses it for that long (a runtime ban, lost when hostapd
// restarts). The interface must be a running access point of the wireless status and the client must be associated with it; anything else is refused before hostapd is
// asked. Only called on request.
//   { ok, ifname, mac, ban } or { ok: false, ifname, mac, error }
function disconnect(request) {
	let ifname = request?.args?.ifname;
	let name = type(ifname) == 'string' && safe_ifname(ifname) ? ifname : null;
	let mac = type(request?.args?.mac) == 'string' ? normalize_mac(request.args.mac) : null;
	let ban = request?.args?.ban;
	let fail = (error) => ({ ok: false, ifname: name, mac, error });
	if (name == null)
		return fail('The interface name is not valid.');
	if (mac == null)
		return fail('The MAC address is not valid.');
	if (ban != null && (type(ban) != 'int' || ban < 1 || ban > 3600))
		return fail('The block time must be between 1 and 3600 seconds.');
	let conn = connect();
	let wl = conn.call('network.wireless', 'status') ?? {};
	let is_ap = false;
	for (let radio, st in wl)
		for (let i in st.interfaces ?? [])
			if (i.ifname == name && (i.config?.mode ?? 'ap') == 'ap')
				is_ap = true;
	if (!is_ap)
		return fail('That is not a running access point.');
	let clients = conn.call('hostapd.' + name, 'get_clients')?.clients ?? {};
	// hostapd keeps the entry of a device that left for a while (assoc and authorized false): only a device that is associated now counts.
	if (!clients[mac]?.assoc || !clients[mac]?.authorized)
		return fail('That device is not connected to this access point.');
	let args = { addr: mac, reason: 3, deauth: true };
	if (ban != null)
		args.ban_time = ban * 1000;
	conn.call('hostapd.' + name, 'del_client', args);
	let error = conn.error();
	if (error != null)
		return { ...fail(`hostapd refused: ${error}.`), key: 'hostapd refused: {error}.', vars: { error } };
	return { ok: true, ifname: name, mac, ban: ban ?? null };
}
//#endregion

//#region Steering a client to another radio

// The reply of `steer`: asks the client `mac`, associated with the access point `ifname`, to move to the access point `target` (an 802.11v BSS transition request through
// hostapd's ubus object, with the neighbor report of the target as the candidate). Both must be running access points of the wireless status, on different radios, with the same
// SSID (so a move is a roam, not a change of network). It is a request: the device decides. With `force` (a number of seconds, 1 to 60) the request also says the device is about to
// be disassociated, and hostapd sends it away after that time if it has not moved. Only called on request.
//   { ok, ifname, target, mac, force } or { ok: false, ifname, target, mac, error }
function steer(request) {
	let args = request?.args ?? {};
	let name = type(args.ifname) == 'string' && safe_ifname(args.ifname) ? args.ifname : null;
	let target = type(args.target) == 'string' && safe_ifname(args.target) ? args.target : null;
	let mac = type(args.mac) == 'string' ? normalize_mac(args.mac) : null;
	let force = args.force;
	let fail = (error) => ({ ok: false, ifname: name, target, mac, error });
	if (name == null || target == null || name == target)
		return fail('The interface names are not valid.');
	if (mac == null)
		return fail('The MAC address is not valid.');
	if (force != null && force != 0 && (type(force) != 'int' || force < 1 || force > 60))
		return fail('The time before the device is sent away must be between 1 and 60 seconds.');
	let conn = connect();
	let wl = conn.call('network.wireless', 'status') ?? {};
	let found = {};
	for (let radio, st in wl)
		for (let i in st.interfaces ?? [])
			if ((i.config?.mode ?? 'ap') == 'ap' && (i.ifname == name || i.ifname == target))
				found[i.ifname] = { radio, ssid: i.config?.ssid, mlo: i.config?.mlo };
	if (!found[name] || !found[target])
		return fail('Both must be running access points.');
	if (found[name].mlo || found[target].mlo)
		return fail('Multi-link (MLO) networks are not steered: the device chooses its links itself.');
	if (found[name].radio == found[target].radio || found[name].ssid != found[target].ssid)
		return fail('The target must be the same network on another radio.');
	let clients = conn.call('hostapd.' + name, 'get_clients')?.clients ?? {};
	// hostapd keeps the entry of a device that left for a while (assoc and authorized false): only a device that is associated now counts.
	if (!clients[mac]?.assoc || !clients[mac]?.authorized)
		return fail('That device is not connected to this access point.');
	let own = conn.call('hostapd.' + target, 'rrm_nr_get_own')?.value;
	if (type(own) != 'array' || type(own[2]) != 'string')
		return fail('The target access point does not report its neighbor information (802.11k is off on it).');
	let req = { addr: mac, neighbors: [own[2]] };
	if (force) {
		// The time is in beacon intervals (about 1.024 ms per time unit).
		let bi = conn.call('hostapd.' + name, 'get_status')?.beacon_interval ?? 100;
		req.disassociation_imminent = true;
		req.disassociation_timer = int(force * 1000 / (bi * 1.024)) + 1;
	}
	conn.call('hostapd.' + name, 'bss_transition_request', req);
	let error = conn.error();
	if (error != null)
		return { ...fail(`hostapd refused: ${error}. The device may have just left, or the access point lacks 802.11v (bss_transition).`),
			key: 'hostapd refused: {error}. The device may have just left, or the access point lacks 802.11v (bss_transition).', vars: { error } };
	return { ok: true, ifname: name, target, mac, force: force || null };
}
//#endregion

// rpcd registration: ubus object flab.wifi with the method `clients` (no arguments), `disconnect` (ifname, mac, ban) and `steer` (ifname, target, mac, force), which only run on request.
return deferred({
	'flab.wifi': {
		// Every radio, interface and connected client.
		clients: { call: collect },
		// Deauthenticate (and optionally ban) a client.
		disconnect: { args: { ifname: '', mac: '', ban: 0 }, write: true, call: disconnect },
		// Ask a client to roam to another radio.
		steer: { args: { ifname: '', target: '', mac: '', force: 0 }, write: true, call: steer },
	},
});
