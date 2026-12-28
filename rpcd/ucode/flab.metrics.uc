#!/usr/bin/ucode
//
// rpcd ucode plugin serving historical collectd RRD time-series data as downsampled JSON:
//   ubus call flab.metrics list
//   ubus call flab.metrics series '{"host":"openwrt","plugin":"load","range":"6h"}'
//
// Read-only. Discovers hosts and plugins from collectd's RRD directory (default /tmp/rrd, restricted to
// /tmp, /var or /mnt) and strictly allowlists every path component against actual lsdir() entries before
// calling `rrdtool fetch`.

'use strict';

import { deferred } from 'flab.worker';
import { command_result, one_line, run, uci_all } from 'flab.util';
import { lsdir, realpath, stat } from 'fs';

// The time ranges `series` offers, in seconds.
const RANGES = { '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800, '30d': 2592000 };
// Points per chart after downsampling.
const MAX_BUCKETS = 140;
// Host and plugin names (one directory level each).
const SAFE_SEG = /^[A-Za-z0-9_.@+-]{1,96}$/;
const RRD_FILE = /^[A-Za-z0-9_.+-]+\.rrd$/;

// collectd's RRD directory (luci_statistics DataDir, else /tmp/rrd), resolved; null when it is missing or outside /tmp,
// /var and /mnt.
function rrd_root() {
	let real = realpath(uci_all('luci_statistics').collectd_rrdtool?.DataDir || '/tmp/rrd');
	if (!real) return null;
	if (index(real, '/tmp/') != 0 && real != '/tmp' && index(real, '/var/') != 0 && index(real, '/mnt/') != 0)
		return null;
	return real;
}

// The page group, kind and title of a collectd plugin directory such as "cpu-0" or "interface-br-lan".
function classify_plugin(id) {
	if (id == 'load') return { group: 'System', kind: 'load', title: 'System load' };
	if (id == 'memory') return { group: 'System', kind: 'memory', title: 'Memory' };
	if (match(id, /^cpu-[0-9]+$/)) return { group: 'System', kind: 'cpu', title: `CPU ${substr(id, 4)}` };
	if (match(id, /^sensors-/)) return { group: 'System', kind: 'sensors', title: replace(substr(id, 8), /-virtual-0|-isa-[0-9a-f]+/, '') };
	if (match(id, /^interface-/)) return { group: 'Network', kind: 'interface', title: substr(id, 10) };
	if (match(id, /^iwinfo-/)) return { group: 'Network', kind: 'iwinfo', title: substr(id, 7) };
	if (match(id, /^nut-/)) return { group: 'Power', kind: 'nut', title: `UPS ${substr(id, 4)}` };
	return { group: 'Other', kind: 'other', title: id };
}

// The sorted .rrd files of a plugin directory.
function rrd_files(pdir) {
	return sort(filter(lsdir(pdir) ?? [], (f) => match(f, RRD_FILE) != null));
}

// The reply of `list`: every host and plugin directory that holds RRD files.
function list_metrics() {
	let has_rrd = trim(run('command -v rrdtool 2>/dev/null') ?? '') != '';
	let root = rrd_root();
	if (!has_rrd || !root) {
		return { generated: time(), installed: has_rrd, dir: root, hosts: [] };
	}
	let hosts = [];
	for (let host in sort(lsdir(root) ?? [])) {
		if (!match(host, SAFE_SEG)) continue;
		let hdir = `${root}/${host}`;
		if (stat(hdir)?.type != 'directory') continue;
		let plugins = [];
		for (let plug in sort(lsdir(hdir) ?? [])) {
			if (!match(plug, SAFE_SEG)) continue;
			let pdir = `${hdir}/${plug}`;
			if (stat(pdir)?.type != 'directory') continue;
			let files = rrd_files(pdir);
			if (!length(files)) continue;
			let meta = classify_plugin(plug);
			push(plugins, { id: plug, group: meta.group, title: meta.title, files });
		}
		if (length(plugins))
			push(hosts, { host, plugins });
	}
	return { generated: time(), installed: true, dir: root, hosts };
}

// One `rrdtool fetch` value as a number, or null for "nan" and anything unreadable.
function parse_float(tok) {
	return tok != null && match(tok, /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/) ? +tok : null;
}

// Runs `rrdtool fetch` on one validated .rrd file and downsamples to at most MAX_BUCKETS points. Returns
// { timestamps, series: [{ name, values, min, avg, max, last }] }, or null without data.
function fetch_rrd(file_path, seconds) {
	let r = command_result(`rrdtool fetch '${file_path}' AVERAGE -s -${seconds} 2>/dev/null`, { timeout: 6, max_output: 262144 });
	if (!r.ok || !r.output)
		return null;
	let lines = split(r.output, '\n');
	let cols = [];
	let raw_ts = [];
	let raw_vals = [];
	for (let line in lines) {
		let t = trim(line);
		if (t == '') continue;
		if (!length(cols)) {
			let parts = filter(split(t, /[ \t]+/), (x) => x != '');
			// OpenWrt rrdtool prints "timestamp col1 col2..." or just "col1 col2..."
			cols = (parts[0] == 'timestamp') ? slice(parts, 1) : parts;
			for (let i = 0; i < length(cols); i++) push(raw_vals, []);
			continue;
		}
		let ci = index(t, ':');
		if (ci <= 0) continue;
		let ts_str = substr(t, 0, ci);
		if (!match(ts_str, /^[0-9]+$/)) continue;
		let vals = filter(split(trim(substr(t, ci + 1)), /[ \t]+/), (x) => x != '');
		if (length(vals) < length(cols)) continue;
		push(raw_ts, +ts_str);
		for (let i = 0; i < length(cols); i++)
			push(raw_vals[i], parse_float(vals[i]));
	}
	let n = length(raw_ts);
	if (!n || !length(cols))
		return null;

	// Downsample into at most MAX_BUCKETS buckets by averaging non-null samples per bucket.
	let stride = n > MAX_BUCKETS ? int((n + MAX_BUCKETS - 1) / MAX_BUCKETS) : 1;
	let ts_out = [];
	let series_out = [];
	for (let c = 0; c < length(cols); c++)
		push(series_out, { name: cols[c], values: [], min: null, avg: null, max: null, last: null, _sum: 0, _cnt: 0 });

	for (let i = 0; i < n; i += stride) {
		let end = (i + stride < n) ? i + stride : n;
		push(ts_out, raw_ts[int((i + end - 1) / 2)]);
		for (let c = 0; c < length(cols); c++) {
			let sum = 0, cnt = 0;
			for (let j = i; j < end; j++) {
				let v = raw_vals[c][j];
				if (v != null) { sum += v; cnt++; }
			}
			let avg = cnt > 0 ? sum / cnt : null;
			let s = series_out[c];
			push(s.values, avg);
			if (avg != null) {
				if (s.min == null || avg < s.min) s.min = avg;
				if (s.max == null || avg > s.max) s.max = avg;
				s.last = avg;
				s._sum += avg;
				s._cnt++;
			}
		}
	}
	for (let s in series_out) {
		s.avg = s._cnt > 0 ? s._sum / s._cnt : null;
		delete s._sum;
		delete s._cnt;
	}
	return { timestamps: ts_out, series: series_out };
}

// The unit of the values of an RRD file, from collectd's type naming.
function unit_of(file) {
	if (match(file, /^percent-/)) return '%';
	if (match(file, /^memory-/)) return 'bytes';
	if (file == 'if_octets.rrd') return 'B/s';
	if (file == 'if_packets.rrd') return 'pkt/s';
	if (file == 'if_errors.rrd' || file == 'if_dropped.rrd') return 'err/s';
	if (match(file, /^temperature-/)) return 'C';
	if (match(file, /^fanspeed-/)) return 'rpm';
	if (match(file, /^voltage-/)) return 'V';
	if (match(file, /^frequency-/)) return 'Hz';
	if (match(file, /^timeleft-/)) return 's';
	if (match(file, /^power-/)) return 'W';
	if (file == 'signal_power.rrd' || file == 'signal_noise.rrd') return 'dBm';
	if (file == 'bitrate.rrd') return 'bit/s';
	if (file == 'stations.rrd') return 'clients';
	return '';
}

// The series name of an RRD file: its name without ".rrd" and the type prefix.
function label_of(file) {
	return replace(replace(file, /\.rrd$/, ''), /^percent-|^memory-|^temperature-|^fanspeed-/, '');
}

// Combines multiple single-column RRDs (e.g. memory-*.rrd or percent-*.rrd) into one multi-series chart.
function merge_single_series(pdir, files, seconds, title, unit) {
	let timestamps = null;
	let series = [];
	for (let f in files) {
		let d = fetch_rrd(`${pdir}/${f}`, seconds);
		if (!d || !length(d.series)) continue;
		if (!timestamps) timestamps = d.timestamps;
		if (length(d.timestamps) != length(timestamps)) continue;
		let s = d.series[0];
		s.name = label_of(f);
		push(series, s);
	}
	return (timestamps && length(series)) ? { title, unit, timestamps, series } : null;
}

// The reply of `series`: the charts of one plugin of one host over a range, picking and merging its files by kind.
function fetch_series(request) {
	let args = request?.args;
	let range = args?.range ?? '6h';
	let seconds = RANGES[range];
	if (!one_line(range) || !seconds)
		return { ok: false, error: 'Range must be 1h, 6h, 24h, 7d or 30d.' };
	let host = args?.host;
	let plugin = args?.plugin;
	if (!one_line(host) || !match(host, SAFE_SEG) || !one_line(plugin) || !match(plugin, SAFE_SEG))
		return { ok: false, error: 'Host or plugin name is invalid.' };
	let root = rrd_root();
	if (!root)
		return { ok: false, error: 'No RRD directory found.' };

	// Strictly allowlist host and plugin against actual directory listings.
	if (index(lsdir(root) ?? [], host) < 0)
		return { ok: false, error: 'Unknown host.' };
	let hdir = `${root}/${host}`;
	if (index(lsdir(hdir) ?? [], plugin) < 0)
		return { ok: false, error: 'Unknown plugin.' };
	let pdir = `${hdir}/${plugin}`;
	let files = rrd_files(pdir);
	let meta = classify_plugin(plugin);
	// The files of `names` that exist, in that order.
	let present = (names) => filter(names, (f) => index(files, f) >= 0);
	let charts = [];
	// One chart merging several single-series files, or nothing when none has data.
	let merged = (names, title, unit, extra) => {
		let c = merge_single_series(pdir, present(names), seconds, title, unit);
		if (c) push(charts, { ...c, ...(extra ?? {}) });
	};
	// One chart per file.
	let single = (names) => {
		for (let f in names) {
			let d = fetch_rrd(`${pdir}/${f}`, seconds);
			if (d) push(charts, { title: label_of(f), unit: unit_of(f), timestamps: d.timestamps, series: d.series });
		}
	};

	if (meta.kind == 'memory')
		merged(['memory-used.rrd', 'memory-cached.rrd', 'memory-buffered.rrd', 'memory-free.rrd'], 'Memory usage', 'bytes');
	else if (meta.kind == 'cpu')
		merged(['percent-user.rrd', 'percent-system.rrd', 'percent-softirq.rrd', 'percent-wait.rrd', 'percent-idle.rrd'], `${meta.title} utilization`, '%',
			{ key: '{name} utilization', vars: { name: meta.title } });
	else if (meta.kind == 'iwinfo') {
		merged(['signal_power.rrd', 'signal_noise.rrd'], 'Signal & noise', 'dBm');
		single(present(['stations.rrd', 'bitrate.rrd']));
	} else if (meta.kind == 'interface')
		single(present(['if_octets.rrd', 'if_packets.rrd', 'if_errors.rrd', 'if_dropped.rrd']));
	else if (meta.kind == 'nut')
		single(present(['percent-charge.rrd', 'percent-load.rrd', 'timeleft-battery.rrd', 'voltage-input.rrd', 'voltage-output.rrd', 'frequency-input.rrd']));
	else
		single(slice(files, 0, 6));

	return { ok: true, generated: time(), charts };
}

// rpcd registration: ubus object flab.metrics (`list` and `series`, both read-only).
return deferred({
	'flab.metrics': {
		// Hosts and plugins with data.
		list: { call: list_metrics },
		// The charts of one plugin over a range.
		series: { args: { host: '', plugin: '', range: '' }, call: fetch_series },
	},
});
