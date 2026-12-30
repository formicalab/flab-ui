#!/usr/bin/ucode
//
// rpcd ucode plugin reporting Wi-Fi radios, their configuration and their virtual interfaces as JSON:
//   ubus call flab.radio status    live state of every radio and SSID
//   ubus call flab.radio config    the wireless configuration without secrets, for editing it
//   ubus call flab.radio wps '{"ifname":"phy0-ap0","action":"start"}'   open (or "cancel") the WPS push button of an access point (on request only)
//   ubus call flab.radio power '{"radio":"radio0","action":"stop"}'   start, stop or restart a radio without changing its configuration (on request only)
//
// Everything is discovered at run time: radios from UCI wireless, their phy from the kernel, interfaces
// from netifd, so a new radio, SSID or channel shows up on the next poll.
//
// Sources:
//   - UCI wireless: configured radios and SSIDs. Only whitelisted options are copied; keys, passwords,
//     MAC lists and FT key material are never forwarded (only the number of MAC filter entries).
//   - netifd (network.wireless status): radio and interface state
//   - iw / iwinfo: channel, width, tx power, noise, channel survey, antennas, allowed channels, hardware
//   - hostapd (ubus): BSSID, BSS status (ENABLED, DFS, ...), connected client count
//   - sysfs: interface counters
//
// `config` returns the whole wireless configuration (every wifi-device and wifi-iface option) for the page that edits it,
// WITHOUT its secrets: an option that holds a key, password, identity or key-holder list is never returned, only whether
// it is set (`secrets`). Next to it come what the page needs to validate an edit against this hardware: the modes each
// radio supports, the country list, the networks and the encryption features of the installed hostapd.
//
// rpcd runs plugins in-process, so this must not call ubus objects served by rpcd itself (this includes `iwinfo`, which
// is why the iwinfo command is used).

'use strict';
import { deferred } from 'flab.worker';
import { connect } from 'ubus';
import { lsdir, stat } from 'fs';
import { run, station_bytes, ubus_call, uci_all, sysfs, safe_ifname, num, as_list, security_label, iw_channel_info, iw_mld_links, freq_band, cache_read, cache_write } from 'flab.util';
// secret_option(name, 'wireless'): the WPA passphrase and WEP keys, the SAE password, the RADIUS, accounting and DAE secrets,
// EAP identity and passwords, the WPS PIN and the 802.11r key-holder lists. Such options are never returned.
import { secret_option, REDACTED } from 'flab.redact';

//#region Helpers

// UCI option as a string; list options are joined with spaces.
function opt(section, key) {
	let v = section[key];
	return type(v) == 'array' ? join(' ', v) : v;
}

// True when the UCI option is exactly "1".
function flag(section, key) {
	return opt(section, key) == '1';
}

// Number of set bits in `mask` (used to count the antennas in an iw antenna bitmask).
function popcount(mask) {
	let n = 0;
	for (let v = mask ?? 0; v > 0; v >>= 1)
		n += v & 1;
	return n;
}

// UCI sections of type `kind` in configuration order.
function sections_of(all, kind) {
	return sort(filter(values(all), (s) => s['.type'] == kind), (a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
}
//#endregion

//#region Kernel and driver data

// Radios and the sysfs device path of each phy, e.g. phy1 -> "platform/soc/18000000.wifi", read in one shell pass.
function phy_paths() {
	let out = {};
	let raw = run('for d in /sys/class/ieee80211/*; do [ -e "$d" ] && printf "%s\\t%s\\n" "${d##*/}" "$(readlink -f "$d/device" 2>/dev/null)"; done');
	for (let line in split(raw ?? '', '\n')) {
		let tab = index(line, '\t');
		if (tab < 1)
			continue;
		let phy = substr(line, 0, tab);
		if (!safe_ifname(phy))
			continue;
		let m = match(trim(substr(line, tab + 1)), /\/sys\/devices\/(.*)$/);
		out[phy] = m ? m[1] : null;
	}
	return out;
}

// UCI "path" of a radio may carry a "+N" suffix when one device hosts several phys (N-th phy by name). It is
// the sysfs device path relative to /sys/devices/platform for a platform device ("soc/18000000.wifi", though
// OpenWrt also writes "platform/soc/18000000.wifi") and relative to /sys/devices for others ("pci0000:00/..."), while
// phy_paths() keeps the path relative to /sys/devices: so the "platform/" prefix is ignored on both sides. A PCIe
// radio behind a platform controller is "soc/40000000.pcie/pci0000:00/..." in UCI.
function phy_for_path(paths, path) {
	let m = match(path ?? '', /^(.*)\+([0-9]+)$/);
	let base = replace(m ? m[1] : path ?? '', /^platform\//, ''), idx = m ? +m[2] : 0;
	let bare = (p) => replace(p ?? '', /^platform\//, '');
	let matching = filter(sort(keys(paths)), (phy) => paths[phy] != null && (bare(paths[phy]) == base || index(bare(paths[phy]), base + '/') == 0));
	return matching[idx];
}

// The htmodes a band of a phy supports, from the markers in its "Band N:" block of `iw phy info`: HT20/HT40 from the HT
// capabilities, VHT from the VHT capabilities (80 MHz off 2.4 GHz, 160 MHz when the width field says so), HE from the
// HE PHY capability strings ("HE40/", "HE80/", "HE160/") and EHT likewise (320 MHz when it is named).
function band_htmodes(block, band) {
	let has = (re) => match(block, re) != null;
	let modes = [];
	if (has(/\n\t\tCapabilities: 0x/)) {
		push(modes, 'HT20');
		if (has(/HT20\/HT40/))
			push(modes, 'HT40');
	}
	if (has(/VHT Capabilities/)) {
		push(modes, 'VHT20', 'VHT40');
		if (band != '2g')
			push(modes, 'VHT80');
		if (has(/Supported Channel Width: (160|80\+80)/))
			push(modes, 'VHT160');
	}
	// The width flags of the HE (and EHT) capabilities that gate each mode.
	let widths = [['20', true], ['40', has(/HE40\//)], ['80', has(/HE80\//)], ['160', has(/HE160\//)]];
	if (has(/HE Iftypes/))
		for (let w in widths)
			if (w[1])
				push(modes, 'HE' + w[0]);
	if (has(/EHT Iftypes/)) {
		for (let w in widths)
			if (w[1])
				push(modes, 'EHT' + w[0]);
		if (has(/320 ?MHz/i))
			push(modes, 'EHT320');
	}
	return modes;
}

// Sort rank of an htmode: the generation (HT, VHT, HE, EHT) first, then the width.
function htmode_rank(mode) {
	let m = match(mode, /^([A-Z]+)([0-9]+)$/);
	return m ? (index(['HT', 'VHT', 'HE', 'EHT'], m[1]) + 1) * 1000 + +m[2] : 9000;
}

// The interface modes a phy supports ("AP", "managed", "mesh point", "monitor", ...), from the "Supported interface modes:" list of the phy header.
function iface_modes(head) {
	let out = [], on = false;
	for (let line in split(head, '\n')) {
		if (index(line, 'Supported interface modes:') >= 0) {
			on = true;
			continue;
		}
		if (!on)
			continue;
		let m = match(line, /^\t\t \* (.+)$/);
		if (!m)
			break;
		push(out, trim(m[1]));
	}
	return out;
}

// How many interfaces a phy runs at once, from the first of its "valid interface combinations": { ap, total, channels } (access points and mesh points together, all
// interfaces, channels in use at the same time); a key is only set when the line has it.
function iface_limits(text) {
	let seg = match(text, /valid interface combinations:\n\t\t \* ([^\n]*\n[^\n]*)/);
	if (!seg)
		return null;
	let out = {};
	let ap = match(seg[1], /#\{ [^}]*AP[^}]*\} <= ([0-9]+)/);
	let total = match(seg[1], /total <= ([0-9]+)/);
	let channels = match(seg[1], /#channels <= ([0-9]+)/);
	if (ap) out.ap = +ap[1];
	if (total) out.total = +total[1];
	if (channels) out.channels = +channels[1];
	return out;
}

// What a band of a phy can do, from its "Band N:" block: the widest channel (MHz), the spatial streams (the most the VHT rate sets list), beamforming, MU-MIMO and
// target wake time. A key is only set when the block says so, so an absent one means "not reported", not "no".
function band_caps(block, band) {
	let has = (re) => match(block, re) != null;
	let out = {};
	let width = 20;
	if (has(/HT20\/HT40/)) width = 40;
	if (has(/VHT Capabilities/) && band != '2g') width = 80;
	if (has(/HE80\//) && width < 80) width = 80;
	if (has(/HE40\//) && width < 40) width = 40;
	if (has(/Supported Channel Width: (160|80\+80)/) || has(/HE160\//)) width = 160;
	if (has(/320 ?MHz/i) && has(/EHT Iftypes/)) width = 320;
	out.width = width;
	let streams = 0;
	for (let line in split(block, '\n')) {
		// The VHT list is indented by three tabs, the HE lists (the only ones of a 6 GHz band) by four.
		let m = match(line, /^\t\t\t\t?([1-8]) streams: MCS/);
		if (m && +m[1] > streams)
			streams = +m[1];
	}
	if (streams)
		out.streams = streams;
	if (has(/SU Beamformer/)) out.su_beamformer = true;
	if (has(/MU Beamformer/) || has(/MU-MIMO/)) out.mu_mimo = true;
	if (has(/TWT Responder/)) out.twt = true;
	return out;
}

// The band a frequency (MHz) belongs to.
function band_of(mhz) {
	return mhz < 2500 ? '2g' : mhz < 5925 ? '5g' : mhz <= 7125 ? '6g' : '60g';
}

// The 802.11 generations a phy dump (or one band block of it) advertises.
function standards_of(text) {
	let out = [];
	if (match(text, /HT20\/HT40/)) push(out, '802.11n');
	if (match(text, /VHT Capabilities/)) push(out, '802.11ac');
	if (match(text, /HE Iftypes/)) push(out, '802.11ax');
	if (match(text, /EHT Iftypes/)) push(out, '802.11be');
	return out;
}

// The radios of a phy that holds several (Wi-Fi 7 chips such as MT7996 register one phy for all their bands), from the
// "Supported wiphy radios:" list: [{ index, ranges: [[from, to]] }] in MHz. Empty for a phy that is one radio.
function phy_radios(text) {
	let out = [];
	let list = split(text, '\tSupported wiphy radios:')[1] ?? '';
	for (let block in split(split(list, '\tGlobally valid')[0], '* Idx ')) {
		let idx = match(block, /^([0-9]+):/);
		let ranges = map(match(block, /Frequency Range: ([0-9]+) MHz - ([0-9]+) MHz/g) ?? [], (m) => [ +m[1], +m[2] ]);
		if (idx && length(ranges))
			push(out, { index: +idx[1], ranges });
	}
	return out;
}

// The frequency ranges of wifi-device `r` on a phy with several radios, or null when the phy is this radio's alone (or the
// radio cannot be told): the one its `radio` option numbers, else the first whose range is in its band.
function radio_ranges(info, r) {
	if (length(info.radios) < 2)
		return null;
	let mine = r.radio != null
		? filter(info.radios, (x) => x.index == +r.radio)[0]
		: filter(info.radios, (x) => band_of((x.ranges[0][0] + x.ranges[0][1]) / 2) == r.band)[0];
	return mine?.ranges;
}

// Whether `mhz` lies in one of `ranges`; every frequency does when there are none.
function in_ranges(mhz, ranges) {
	return ranges == null || length(filter(ranges, (x) => mhz >= x[0] && mhz <= x[1])) > 0;
}

// Capabilities, antennas and the channel list (with DFS and disabled flags) of a phy, parsed from
// `iw phy <phy> info`. Antenna counts come from the "Available Antennas" bitmasks. `standards` lists
// the 802.11 generations the phy advertises, `bands` what each band supports (the `htmodes` a radio on
// that band may be configured with) and `radios` the radios of a phy that holds several.
function phy_info(phy) {
	let out = { channels: [], standards: [], bands: [], radios: [] };
	let text = run('iw phy ' + phy + ' info 2>/dev/null');
	if (text == '')
		return out;
	out.modes = iface_modes(text);
	out.limits = iface_limits(text);
	out.radios = phy_radios(text);

	// Each "Band N:" block of the dump describes one band; the text before the first one is the phy header.
	let blocks = split(text, /\n\tBand [0-9]+:/);
	for (let i = 1; i < length(blocks); i++) {
		let f = match(blocks[i], /\* ([0-9]+)(\.[0-9]+)? MHz/);
		if (!f)
			continue;
		let band = band_of(+f[1]);
		push(out.bands, { band, htmodes: band_htmodes(blocks[i], band), caps: band_caps(blocks[i], band), standards: standards_of(blocks[i]) });
	}

	let m = match(text, /Available Antennas: TX 0x([0-9a-f]+) RX 0x([0-9a-f]+)/);
	if (m)
		out.antennas = { tx: popcount(hex(m[1])), rx: popcount(hex(m[2])) };

	for (let line in split(text, '\n')) {
		// e.g. "* 5180 MHz [36] (23.0 dBm) (no IR)": f[1] MHz, f[3] channel, f[4] max power or
		// "disabled", f[5] trailing flags (radar detection = DFS).
		let f = match(line, /\* ([0-9]+)(\.[0-9]+)? MHz \[([0-9]+)\] \((disabled|[0-9.]+ dBm)\)(.*)$/);
		if (!f)
			continue;
		let off = f[4] == 'disabled';
		push(out.channels, {
			channel: +f[3], freq: +f[1],
			max_power: off ? null : +replace(f[4], / dBm/, ''),
			disabled: off,
			dfs: index(f[5], 'radar') >= 0,
			no_ir: index(f[5], 'no IR') >= 0,
		});
	}

	// Capability markers in the phy dump; each is only present when the phy supports that generation.
	out.standards = standards_of(text);
	return out;
}

// Cumulative airtime counters of the channel in use (milliseconds) from `iw dev <if> survey dump`, or
// null when no channel is marked "[in use]". The UI turns two samples into a utilization percentage,
// so this stays a plain counter dump. A phy with several radios marks one channel in use per radio, so
// `ranges` (see radio_ranges()) picks this radio's.
function survey(ifname, ranges) {
	// `current` is true while inside the survey block of the channel in use.
	let current = false, out = null;
	for (let line in split(run('iw dev ' + ifname + ' survey dump 2>/dev/null'), '\n')) {
		if (match(line, /^Survey data from/)) {
			current = false;
			continue;
		}
		let m = match(line, /frequency:[[:space:]]+([0-9]+) MHz( \[in use\])?/);
		if (m) {
			current = m[2] != null && in_ranges(+m[1], ranges);
			if (current)
				out = { freq: +m[1] };
			continue;
		}
		if (!current)
			continue;
		if ((m = match(line, /noise:[[:space:]]+(-?[0-9]+) dBm/))) out.noise = +m[1];
		else if ((m = match(line, /channel active time:[[:space:]]+([0-9]+) ms/))) out.active = +m[1];
		else if ((m = match(line, /channel busy time:[[:space:]]+([0-9]+) ms/))) out.busy = +m[1];
		else if ((m = match(line, /channel receive time:[[:space:]]+([0-9]+) ms/))) out.rx = +m[1];
		else if ((m = match(line, /channel transmit time:[[:space:]]+([0-9]+) ms/))) out.tx = +m[1];
	}
	return out;
}

// Hardware name and supported modes ("hwmodes", e.g. "ac/n") from `iwinfo <if> info`; keys are only set
// when iwinfo reports them (an "unknown" hardware name is skipped).
function hardware(ifname) {
	let out = {};
	for (let line in split(run('iwinfo ' + ifname + ' info 2>/dev/null'), '\n')) {
		let m = match(line, /Hardware: (.*[^ ])/);
		// "0x14c3:0x7990 0x14c3:0x6639 [MediaTek MT7996E]": the name in brackets says it; the ids are in the driver column.
		let named = m ? match(m[1], /^0x[0-9a-fA-F]+:0x[0-9a-fA-F]+.*\[([^]]+)\]$/) : null;
		if (m && m[1] != 'unknown')
			out.hardware = named ? named[1] : m[1];
		if ((m = match(line, /HW Mode\(s\): ([^ ]+)/)))
			out.hwmodes = m[1];
	}
	return out;
}

// Where a phy sits and which driver runs it, from sysfs: the kernel driver and the bus (platform, pci, usb), the device-tree compatible string of a SoC radio,
// the PCI id (vendor:device) of a card and the USB id of a stick. Keys are only set when the device reports them. This works for a radio that is down too.
function phy_device(phy) {
	let out = {};
	let base = `/sys/class/ieee80211/${phy}/device`;
	for (let line in split(sysfs(base + '/uevent') ?? '', '\n')) {
		let m = match(line, /^([A-Z0-9_]+)=(.*)$/);
		if (!m)
			continue;
		if (m[1] == 'DRIVER') out.driver = m[2];
		else if (m[1] == 'PCI_ID') out.pci_id = lc(m[2]);
		else if (m[1] == 'PRODUCT') out.usb_id = m[2];
		else if (m[1] == 'OF_COMPATIBLE_0') out.compatible = m[2];
	}
	let bus = match(trim(run(`readlink ${base}/subsystem 2>/dev/null`) ?? ''), /\/([a-z0-9_-]+)$/);
	if (bus)
		out.bus = bus[1];
	if (out.driver && match(out.driver, /^[A-Za-z0-9_-]+$/)) {
		let wed = sysfs(`/sys/module/${out.driver}/parameters/wed_enable`);
		if (wed == null && match(out.driver, /^mt7/)) {
			// Platform drivers (e.g. mt798x-wmac, mt7622-wmac) expose wed_enable on the loaded mt76*/mt79* module.
			for (let mod in sort(lsdir('/sys/module') ?? [])) {
				let v = sysfs(`/sys/module/${mod}/parameters/wed_enable`);
				if (v != null) { wed = v; break; }
			}
		}
		if (wed != null)
			out.wed = (wed == 'Y' || wed == '1');
	}
	return out;
}

// Regulatory domain from `iw reg get`: { country, dfs } (dfs is the DFS region such as "DFS-ETSI"), or null.
function regdomain() {
	let m = match(run('iw reg get 2>/dev/null'), /country ([A-Z0-9]+): (DFS-[A-Z]+|[A-Za-z-]+)/);
	return m ? { country: m[1], dfs: m[2] } : null;
}
//#endregion

//#region Interfaces

// The links of the multi-link (MLO) interface `ifname`, each with its band, the state hostapd reports for it and how many
// stations are on it (hostapd lists a station that uses several links on each of them).
function mld_links(ifname) {
	return map(iw_mld_links(ifname), (link) => {
		let cli = `hostapd_cli -i ${ifname} -l ${link.link_id}`;
		link.band = freq_band(link.freq);
		link.status = match(run(cli + ' status 2>/dev/null'), /(^|\n)state=([A-Z_0-9]+)/)?.[2];
		link.clients = length(filter(split(run(cli + ' all_sta 2>/dev/null'), '\n'), (line) => match(line, /^[0-9a-fA-F:]{17}$/) != null));
		return link;
	});
}

// Narrows the view of an MLO interface to the link on the radio of `band`: its BSSID, state and clients. The traffic counters
// cover the whole interface; `mlo.clients` is the number of stations on all links. `links` caches mld_links() by interface.
function mlo_view(view, ifname, band, links) {
	links[ifname] ??= mld_links(ifname);
	view.mlo.links = links[ifname];
	view.mlo.clients = view.clients;
	let mine = filter(links[ifname], (l) => l.band == band)[0];
	if (!mine)
		return;
	view.link_id = mine.link_id;
	view.bssid = mine.bssid;
	view.bss_status = mine.status ?? view.bss_status;
	view.clients = mine.clients;
}

// JSON view of one wifi-iface section `s` on the radio of `band`, joined with netifd's entry `wl_iface` (null when the interface
// is not up) and hostapd's live status. Only whitelisted options are copied; the MAC filter list is reduced
// to its entry count and no keys are included.
function interface_view(conn, s, wl_iface, band, links) {
	let ifname = wl_iface?.ifname;
	let mode = s.mode ?? 'ap';
	let view = {
		section: s['.name'],
		ifname,
		mode,
		ssid: mode == 'mesh' ? s.mesh_id : s.ssid,
		networks: filter(as_list(s.network), (n) => n != ''),
		encryption: s.encryption ?? 'none',
		security: security_label(s.encryption),
		enabled: !flag(s, 'disabled'),
		macfilter: s.macfilter ? { policy: s.macfilter, entries: length(type(s.maclist) == 'array' ? s.maclist : (s.maclist ? [s.maclist] : [])) } : null,
		features: { wps: flag(s, 'wps_pushbutton') },
		// Whether netifd brought the interface up (an enabled interface without an ifname is not running).
		up: ifname != null,
	};
	// A multi-link (MLO) network is one interface on several radios.
	if (flag(s, 'mlo'))
		view.mlo = { radios: as_list(s.device), links: [] };

	if (ifname && safe_ifname(ifname)) {
		let hs = ubus_call(conn, 'hostapd.' + ifname, 'get_status');
		view.bssid = hs?.bssid ?? sysfs(`/sys/class/net/${ifname}/address`);
		view.bss_status = hs?.status;
		let clients = ubus_call(conn, 'hostapd.' + ifname, 'get_clients')?.clients;
		view.clients = clients != null ? length(keys(clients)) : null;
		view.stations = clients != null ? station_bytes(clients) : null;
		view.rx_bytes = num(sysfs(`/sys/class/net/${ifname}/statistics/rx_bytes`));
		view.tx_bytes = num(sysfs(`/sys/class/net/${ifname}/statistics/tx_bytes`));
		if (view.mlo)
			mlo_view(view, ifname, band, links);
	}
	return view;
}
//#endregion

// What iw, iwinfo and hostapd say about the hardware and the build takes a few hundred ms to read for every radio and follows
// the config and the driver, so it is kept for up to a minute (beacons heard can lift channel flags).
function radio_cache() {
	let key = `${int(time() / 60)}:${stat('/etc/config/wireless')?.mtime}`;
	let cache = cache_read('radio');
	return cache.key == key ? cache : { key };
}

// cache[kind][id], reading it with `read` the first time.
function remember(cache, kind, id, read) {
	cache[kind] ??= {};
	if (cache[kind][id] == null) {
		cache[kind][id] = read();
		cache.changed = true;
	}
	return cache[kind][id];
}

function save_radio_cache(cache) {
	if (!cache.changed)
		return;
	delete cache.changed;
	cache_write('radio', cache);
}

// The running interface of a radio that iw and iwinfo are asked through, from netifd's state `st`: one of this radio alone when
// there is one, since an MLO interface reports no single channel.
function radio_ifname(st) {
	let up = filter(st.interfaces ?? [], (i) => i.ifname != null && safe_ifname(i.ifname));
	return (filter(up, (i) => !i.config?.mlo)[0] ?? up[0])?.ifname;
}

// The phy of radio `r` (a wifi-device section) with netifd's state `st`: the phy of a running interface, else the one the
// device path names (a radio that is down).
function radio_phy(r, st, paths) {
	let phy = null;
	for (let i in st.interfaces ?? [])
		phy ??= i.ifname ? sysfs(`/sys/class/net/${i.ifname}/phy80211/name`) : null;
	return phy ?? phy_for_path(paths, r.path);
}

// Builds the flab.radio status reply: every wifi-device with its configuration, interfaces and, for radios
// that are up, live channel, survey and hardware data.
function collect() {
	let conn = connect();
	let all = uci_all('wireless');
	let wl = ubus_call(conn, 'network.wireless', 'status') ?? {};
	let paths = phy_paths();
	let ifaces = sections_of(all, 'wifi-iface');
	let cache = radio_cache();

	let radios = [], links = {};
	for (let r in sections_of(all, 'wifi-device')) {
		let name = r['.name'];
		let st = wl[name] ?? {};
		let phy = radio_phy(r, st, paths);

		let views = [];
		for (let s in ifaces) {
			if (index(as_list(s.device), name) < 0)
				continue;
			let match_iface = filter(st.interfaces ?? [], (i) => i.section == s['.name'])[0];
			push(views, interface_view(conn, s, match_iface, r.band, links));
		}

		let radio = {
			name, phy,
			band: r.band,
			enabled: !flag(r, 'disabled'),
			up: st.up ?? false,
			pending: st.pending ?? false,
			retry_failed: st.retry_setup_failed ?? false,
			config: {
				channel: r.channel ?? 'auto', htmode: r.htmode, country: r.country, txpower: num(r.txpower), path: r.path,
			},
			interfaces: views,
		};

		let ranges = null;
		if (phy && safe_ifname(phy)) {
			// The index is new after a driver reload.
			let info = remember(cache, 'phys', `${phy}:${sysfs(`/sys/class/ieee80211/${phy}/index`)}`, () => phy_info(phy));
			ranges = radio_ranges(info, r);
			// What the chip can do in this radio's band: the widest channel, streams, beamforming and the like, and what the phy supports as a whole.
			let mine = filter(info.bands, (b) => b.band == radio.band)[0] ?? (length(info.bands) == 1 ? info.bands[0] : null);
			// One radio of a phy with several has only its own channels and standards, and as many antennas as its band uses streams.
			radio.antennas = ranges ? (mine?.caps.streams ? { tx: mine.caps.streams, rx: mine.caps.streams } : null) : info.antennas;
			radio.standards = ranges && mine ? mine.standards : info.standards;
			radio.channels = filter(info.channels, (c) => in_ranges(c.freq, ranges));
			radio.caps = { ...(mine?.caps ?? {}), modes: info.modes, limits: info.limits };
		}

		// Live values come from the first interface that is actually up, one of this radio alone when there is one: an MLO
		// interface reports a channel per link.
		let up = filter(views, (v) => v.ifname != null);
		let first = filter(up, (v) => !v.mlo)[0] ?? up[0];
		let live_if = first?.ifname;
		if (live_if && safe_ifname(live_if)) {
			let link = first.mlo ? filter(first.mlo.links, (l) => l.link_id == first.link_id)[0] : null;
			radio.live = first.mlo ? (link ? { channel: link.channel, freq: link.freq, width: link.width, center: link.center, txpower: link.txpower } : {}) : iw_channel_info(live_if);
			radio.survey = survey(live_if, ranges);
			radio.hardware = { ...remember(cache, 'ifaces', live_if, () => hardware(live_if)) };
		}
		// The device the phy sits on (driver, bus, ids) is known whether the radio is up or not.
		let hw = radio.hardware ?? {};
		if (phy && safe_ifname(phy))
			for (let k, v in phy_device(phy))
				hw[k] = v;
		radio.hardware = hw;
		// Only WED makes the interface counters miss traffic; without it they also count broadcasts, which stations do not.
		if (!hw.wed)
			for (let v in views)
				delete v.stations;
		push(radios, radio);
	}

	save_radio_cache(cache);
	return { generated: time(), regdomain: regdomain(), radios };
}

//#region Configuration

// Whether a UCI value is set: an empty string and an empty list are not.
function is_set(v) {
	return type(v) == 'array' ? length(v) > 0 : (v != null && '' + v != '');
}

// `key=value` entries of the raw hostapd and wpa_supplicant options (`hostapd_options`, `supplicant_options`) whose key names a
// secret: the wireless secret options, plus the PSK and WEP key names that only these lists use (`wpa_psk`, `psk`, `wep_key0`;
// `wpa_psk_file` is a path).
const RAW_OPTION_LISTS = [ 'hostapd_options', 'supplicant_options' ];
const SECRET_ENTRY = /(^|_)psk$|^wep_key[0-9]$/i;

// The raw option list `v` (a list, or a single entry as a string) with the value of every secret entry replaced by REDACTED:
// `sae_password=hunter2` becomes `sae_password=<redacted>`. Entries that name no secret, and entries without "=", are kept.
function redact_entries(v) {
	let one = (entry) => {
		let m = type(entry) == 'string' ? match(entry, /^[[:space:]]*([A-Za-z0-9_]+)[[:space:]]*=/) : null;
		return m && (secret_option(m[1], 'wireless') || match(m[1], SECRET_ENTRY)) ? m[1] + '=' + REDACTED : entry;
	};
	return type(v) == 'array' ? map(v, one) : one(v);
}

// A UCI section for the `config` reply: its name, type and position, the options that may be shown (every one but the
// secrets) and which secrets are set: { values, secrets: { option: true } }. A secret's value is never copied. The raw
// hostapd and wpa_supplicant option lists can hold a secret as an entry (`sae_password=...`): the entry stays, with
// its value replaced by REDACTED, so the page can show that it is there (see redact_entries()).
function section_view(s) {
	let values = {}, secrets = {};
	for (let k, v in s) {
		if (index(k, '.') == 0)
			continue;
		if (secret_option(k, 'wireless')) {
			if (is_set(v))
				secrets[k] = true;
			continue;
		}
		values[k] = index(RAW_OPTION_LISTS, k) >= 0 ? redact_entries(v) : v;
	}
	return { section: s['.name'], anonymous: s['.anonymous'] == true, index: s['.index'] ?? 0, type: s['.type'], values, secrets };
}

// The htmodes radio `r` may be set to: what iwinfo lists for one of its running interfaces (the list netifd and hostapd
// work from), else what the phy's capabilities for the radio's band allow. { source, modes }; the list is empty when the
// hardware could not be asked (a radio that is down and whose phy is unknown).
function radio_htmodes(r, phy, live_if) {
	let listed = [];
	if (live_if && safe_ifname(live_if))
		listed = filter(split(trim(run('iwinfo ' + live_if + ' htmodelist 2>/dev/null')), /[[:space:]]+/), (m) => m != '');
	if (length(listed))
		return { source: 'iwinfo', modes: sort(listed, (a, b) => htmode_rank(a) - htmode_rank(b)) };

	let bands = phy && safe_ifname(phy) ? phy_info(phy).bands : [];
	let band = filter(bands, (b) => b.band == r.band)[0] ?? (r.band == null && length(bands) == 1 ? bands[0] : null);
	return { source: band ? 'phy' : null, modes: band ? band.htmodes : [] };
}

// The countries the driver knows, as [{ code, name }], from `iwinfo <ifname> countrylist` (it needs a running interface).
function country_list(ifname) {
	let out = [];
	if (!ifname || !safe_ifname(ifname))
		return out;
	for (let line in split(run('iwinfo ' + ifname + ' countrylist 2>/dev/null'), '\n')) {
		let m = match(line, /^[[:space:]]*([A-Z0-9]{2}) "(.*)"$/);
		if (m)
			push(out, { code: m[1], name: m[2] });
	}
	return out;
}

// What the installed hostapd was built with, as { eap, sae, owe, ft, wps } booleans, from `hostapd -v<feature>` (exit status 0
// when supported) probed in a single shell invocation; every value is null when hostapd is not installed, so the page does not
// restrict anything it cannot know.
function hostapd_features() {
	let raw = run('if hostapd -v 2>&1 | grep -q "hostapd v"; then echo present; for f in eap sae owe 11r wps; do hostapd -v$f >/dev/null 2>&1 && echo $f; done; fi');
	let supported = {};
	for (let line in split(raw ?? '', '\n')) {
		let k = trim(line);
		if (k != '')
			supported[k] = true;
	}
	let known = supported.present == true;
	let out = {};
	for (let f in [['eap', 'eap'], ['sae', 'sae'], ['owe', 'owe'], ['ft', '11r'], ['wps', 'wps']])
		out[f[0]] = known ? supported[f[1]] == true : null;
	return out;
}

// The logical interfaces of /etc/config/network that a wireless network can be attached to (loopback left out).
function network_list() {
	let out = [];
	for (let s in sections_of(uci_all('network'), 'interface'))
		if (s['.name'] != 'loopback')
			push(out, { name: s['.name'], proto: s.proto });
	return out;
}

// Builds the flab.radio config reply: every wifi-device and wifi-iface of /etc/config/wireless without secrets, what each
// radio supports, and the lists the page offers in its drop-downs. Sections of other types (wifi-vlan, wifi-station) are
// only listed by name: they hold keys and the page does not edit them.
function config() {
	let conn = connect();
	let all = uci_all('wireless');
	let wl = ubus_call(conn, 'network.wireless', 'status') ?? {};
	let paths = phy_paths();

	let radios = [], country_if = null, cache = radio_cache();
	for (let r in sections_of(all, 'wifi-device')) {
		let st = wl[r['.name']] ?? {};
		let live_if = radio_ifname(st);
		country_if ??= live_if;
		let view = section_view(r);
		view.phy = radio_phy(r, st, paths);
		view.htmodes = remember(cache, 'htmodes', `${r['.name']}:${view.phy}:${live_if}`, () => radio_htmodes(r, view.phy, live_if));
		push(radios, view);
	}

	let others = [];
	for (let name, s in all)
		if (s['.type'] != 'wifi-device' && s['.type'] != 'wifi-iface')
			push(others, { section: s['.name'] ?? name, type: s['.type'] });

	let countries = remember(cache, 'countries', country_if ?? '', () => country_list(country_if));
	let features = remember(cache, 'features', 'hostapd', hostapd_features);
	save_radio_cache(cache);
	return {
		generated: time(),
		radios,
		interfaces: map(sections_of(all, 'wifi-iface'), section_view),
		others,
		networks: network_list(),
		countries,
		features,
	};
}
//#endregion

//#region WPS push button

// The reply of `wps`: starts or cancels the WPS push button of the access point on `ifname` through hostapd's ubus object
// (`wps_start`, `wps_cancel`). While it is on (hostapd keeps it for two minutes) a device in range whose WPS button is pressed joins the
// network without the password, so it is only called on request. The interface must be an access point of the wireless config that
// has `wps_pushbutton` set; anything else is refused before hostapd is asked.
//   { ok, ifname, action } or { ok: false, ifname, action, error }
function wps(request) {
	let ifname = request?.args?.ifname;
	let action = request?.args?.action ?? 'start';
	let name = type(ifname) == 'string' && safe_ifname(ifname) ? ifname : null;
	let fail = (error) => ({ ok: false, ifname: name, action, error });
	if (name == null)
		return fail('The interface name is not valid.');
	if (action != 'start' && action != 'cancel')
		return fail('The action must be start or cancel.');
	let conn = connect();
	let all = uci_all('wireless');
	let wl = ubus_call(conn, 'network.wireless', 'status') ?? {};
	let section = null;
	for (let radio, st in wl)
		for (let i in st.interfaces ?? [])
			if (i.ifname == name)
				section = all[i.section];
	if (!section)
		return fail('That is not a running wireless interface.');
	if ((section.mode ?? 'ap') != 'ap' || !flag(section, 'wps_pushbutton'))
		return fail('The WPS push button is not enabled on that access point.');
	ubus_call(conn, 'hostapd.' + name, action == 'start' ? 'wps_start' : 'wps_cancel');
	let error = conn.error();
	if (error != null)
		return { ...fail(`hostapd refused: ${error}. The WPS push button needs the full wpad and a WPA2-Personal network.`),
			key: 'hostapd refused: {error}. The WPS push button needs the full wpad and a WPA2-Personal network.', vars: { error } };
	return { ok: true, ifname: name, action };
}
//#endregion

//#region Stopping and starting a radio

// The reply of `power`: stops, starts or restarts the radio `radio` (a wifi-device section of the wireless config) through netifd's `network.wireless`
// (`down`, `up`: what `wifi down` and `wifi up` call). It acts on the running radio only and changes no configuration, so a stopped radio comes back at the next boot or
// start; a radio that is disabled in the configuration is not started (netifd would not bring it up). A restart stops the radio, waits up to 8 seconds for netifd to
// report it down, then starts it. Only called on request.
//   { ok, radio, action } or { ok: false, radio, action, error }
function power(request) {
	let radio = request?.args?.radio;
	let action = request?.args?.action;
	let name = type(radio) == 'string' && safe_ifname(radio) ? radio : null;
	let fail = (error) => ({ ok: false, radio: name, action, error });
	if (name == null)
		return fail('The radio name is not valid.');
	if (action != 'start' && action != 'stop' && action != 'restart')
		return fail('The action must be start, stop or restart.');
	let section = uci_all('wireless')[name];
	if (!section || section['.type'] != 'wifi-device')
		return fail('That is not a radio of the wireless configuration.');
	if (action != 'stop' && flag(section, 'disabled'))
		return fail('The radio is disabled in the configuration; enable it in its settings first.');
	let conn = connect();
	let call = (method) => {
		ubus_call(conn, 'network.wireless', method, { device: name });
		return conn.error();
	};
	let error = null;
	if (action != 'start') {
		error = call('down');
		if (error == null && action == 'restart') {
			for (let waited = 0; waited < 8000; waited += 500) {
				let st = ubus_call(conn, 'network.wireless', 'status', { device: name });
				if (!st?.[name]?.up)
					break;
				sleep(500);
			}
		}
	}
	if (error == null && action != 'stop')
		error = call('up');
	if (error != null)
		return { ...fail(`netifd refused: ${error}.`), key: 'netifd refused: {error}.', vars: { error } };
	return { ok: true, radio: name, action };
}
//#endregion

//#region Neighbor scan

// Channel number from frequency in MHz when DS Parameter set is absent (5 GHz and 6 GHz).
function channel_from_freq(freq) {
	if (freq == 2484)
		return 14;
	if (freq >= 2412 && freq <= 2472)
		return (freq - 2407) / 5;
	if (freq >= 5180 && freq <= 5885)
		return (freq - 5000) / 5;
	if (freq >= 5955 && freq <= 7115)
		return (freq - 5950) / 5;
	return null;
}

// Center frequency (MHz) from channel number in the same band as `freq`.
function freq_from_channel(ch, ref_freq) {
	if (ch == null)
		return null;
	if (ref_freq >= 5925)
		return 5950 + ch * 5;
	if (ref_freq >= 5000)
		return 5000 + ch * 5;
	if (ch == 14)
		return 2484;
	return 2407 + ch * 5;
}

// Parses `iw dev <if> scan` output into an array of neighbor APs ({ bssid, ssid, freq, channel, signal, width,
// center_freq, security }), strongest first.
function parse_scan(raw) {
	let list = [];
	let cur = null;
	let in_vht = false, in_ht = false, in_rsn = false;

	// Fills the gaps of the finished BSS block and keeps it.
	let finish = () => {
		if (!cur || cur.freq == null)
			return;
		if (cur.channel == null)
			cur.channel = channel_from_freq(cur.freq);
		if (cur.center_freq == null)
			cur.center_freq = cur.freq;
		if (!cur.security)
			cur.security = 'Open';
		push(list, cur);
	};

	for (let line in split(raw ?? '', '\n')) {
		let bss = match(line, /^BSS ([0-9a-f:]{17})\(/i);
		if (bss) {
			finish();
			cur = { bssid: lc(bss[1]), ssid: '', freq: null, channel: null, signal: null, width: 20, center_freq: null, security: null };
			in_vht = in_ht = in_rsn = false;
			continue;
		}
		if (!cur)
			continue;

		let m;
		if ((m = match(line, /^\tfreq: ([0-9]+)/))) {
			cur.freq = +m[1];
			in_vht = in_ht = in_rsn = false;
		}
		else if ((m = match(line, /^\tsignal: (-?[0-9.]+) dBm/))) {
			cur.signal = +m[1];
			in_vht = in_ht = in_rsn = false;
		}
		else if ((m = match(line, /^\tSSID: (.*)$/))) {
			let s = m[1];
			cur.ssid = match(s, /^\\x00/) ? '' : s;
			in_vht = in_ht = in_rsn = false;
		}
		else if ((m = match(line, /^\tDS Parameter set: channel ([0-9]+)/))) {
			cur.channel = +m[1];
		}
		else if (match(line, /^\tHT operation:/)) {
			in_ht = true; in_vht = in_rsn = false;
		}
		else if (match(line, /^\tVHT operation:/)) {
			in_vht = true; in_ht = in_rsn = false;
		}
		else if (match(line, /^\tRSN:/)) {
			in_rsn = true; in_ht = in_vht = false;
			if (!cur.security) cur.security = 'WPA2';
		}
		else if (match(line, /^\tWPA:/)) {
			in_ht = in_vht = in_rsn = false;
			if (!cur.security) cur.security = 'WPA';
		}
		else if (match(line, /^\t[A-Za-z0-9]/)) {
			in_ht = in_vht = in_rsn = false;
		}
		else if (in_ht && (m = match(line, /^\t\t \* secondary channel offset: (above|below)/))) {
			if (cur.width < 40 && cur.freq != null) {
				cur.width = 40;
				cur.center_freq = m[1] == 'above' ? cur.freq + 10 : cur.freq - 10;
			}
		}
		else if (in_vht && (m = match(line, /^\t\t \* channel width: ([0-9]+)/))) {
			let code = +m[1];
			if (code == 1) cur.width = 80;
			else if (code == 2 || code == 3) cur.width = 160;
		}
		else if (in_vht && (m = match(line, /^\t\t \* center freq segment 1: ([0-9]+)/))) {
			let cf = freq_from_channel(+m[1], cur.freq ?? 5000);
			if (cf != null && cur.width >= 80)
				cur.center_freq = cf;
		}
		else if (in_rsn && match(line, /SAE/)) {
			cur.security = 'WPA3';
		}
	}
	finish();
	return sort(list, (a, b) => (b.signal ?? -999) - (a.signal ?? -999));
}

// On-demand neighbor AP scan for a running radio: `ubus call flab.radio scan '{"radio":"radio0"}'`.
function scan(request) {
	let radio = request?.args?.radio;
	let name = type(radio) == 'string' && safe_ifname(radio) ? radio : null;
	let fail = (error) => ({ ok: false, radio: name, error });
	if (name == null)
		return fail('The radio name is not valid.');
	let section = uci_all('wireless')[name];
	if (!section || section['.type'] != 'wifi-device')
		return fail('That is not a radio of the wireless configuration.');
	let conn = connect();
	let st = (ubus_call(conn, 'network.wireless', 'status', { device: name }) ?? {})[name] ?? {};
	let ifname = radio_ifname(st);
	if (!ifname)
		return fail('The radio has no running interface to scan with.');
	let raw = run('iw dev ' + ifname + ' scan ap-force 2>/dev/null');
	if (raw == null || trim(raw) == '')
		raw = run('iw dev ' + ifname + ' scan 2>/dev/null');
	if (raw == null || trim(raw) == '')
		return fail('The driver did not return any scan results.');
	// A phy with several radios may report neighbors of its other bands.
	let phy = sysfs(`/sys/class/net/${ifname}/phy80211/name`);
	let ranges = phy && safe_ifname(phy) ? radio_ranges(phy_info(phy), section) : null;
	return { ok: true, radio: name, ifname, neighbors: filter(parse_scan(raw), (n) => in_ranges(n.freq, ranges)) };
}
//#endregion

// rpcd registration: ubus object flab.radio with the methods `status`, `config` (no arguments), `scan` (radio), `wps` (ifname, action) and `power` (radio, action).
return deferred({
	'flab.radio': {
		// Live state of radios and SSIDs.
		status: { call: collect },
		// The wireless configuration without secrets, plus what each radio supports.
		config: { call: config },
		// Neighbor access points heard by a radio.
		scan: { args: { radio: '' }, call: scan },
		// Open or cancel the WPS push button.
		wps: { args: { ifname: '', action: '' }, write: true, call: wps },
		// Stop, start or restart a radio.
		power: { args: { radio: '', action: '' }, write: true, call: power },
	},
});
