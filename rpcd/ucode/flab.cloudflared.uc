#!/usr/bin/ucode
//
// rpcd ucode plugin for flab-ui-mod-cloudflared (Cloudflare Tunnel):
//   ubus call flab.cloudflared status
//
// Reads service state (without exposing command-line --token arguments), non-secret /etc/config/cloudflared
// options (token reported only as token_set boolean), process memory, and sanitized structured JSON log entries
// (edge PoP registrations and precheck status).

'use strict';

import { deferred } from 'flab.worker';
import { command_result, uci_all } from 'flab.util';
import { open, readfile, realpath, stat } from 'fs';
import { connect } from 'ubus';

function proc_rss_kb(pid) {
	if (!pid) return null;
	let txt = readfile(`/proc/${pid}/status`, 4096) ?? '';
	let m = match(txt, /VmRSS:[ \t]+([0-9]+)[ \t]+kB/);
	return m ? +m[1] : null;
}

function redact_msg(s) {
	if (type(s) != 'string') return '';
	s = replace(s, /(token|secret|key|authorization|bearer)[=: ]+[^ \t"',}]+/gi, '$1=<redacted>');
	return length(s) > 400 ? substr(s, 0, 400) + '…' : s;
}

function read_tail(path, max_bytes) {
	let real = realpath(path);
	if (!real) return '';
	if (index(real, '/var/log/') != 0 && index(real, '/tmp/') != 0)
		return '';
	let st = stat(real);
	if (!st || st.type != 'file') return '';
	let fd = open(real, 'r');
	if (!fd) return '';
	let size = st.size ?? 0;
	if (size > max_bytes)
		fd.seek(size - max_bytes, 0);
	let chunk = fd.read(max_bytes) ?? '';
	fd.close();
	return chunk;
}

function parse_logs(path) {
	let raw = read_tail(path, 65536);
	let lines = split(raw, '\n');
	let conns = {};
	let precheck = { suggested_protocol: null, hard_fail: null, time: null, checks: [] };
	let ingress = { version: null, warp_routing: false, fallback: null, rules: [] };
	let latest_run = null;
	let recent = [];

	for (let line in lines) {
		let t = trim(line);
		if (t == '' || substr(t, 0, 1) != '{') continue;
		let obj = null;
		try { obj = json(t); } catch (e) { obj = null; }
		if (type(obj) != 'object') continue;

		let msg = obj.message ?? '';
		if (match(msg, /^Starting tunnel/i)) {
			conns = {};
		} else if (obj.connIndex != null && (obj.location || match(msg, /Registered tunnel connection/i))) {
			let idx = `${obj.connIndex}`;
			conns[idx] = {
				index: +obj.connIndex,
				location: obj.location ?? '',
				protocol: obj.protocol ?? '',
				ip: obj.ip ?? '',
				time: obj.time ?? '',
			};
		} else if (msg == 'Updated to new configuration' && type(obj.config) == 'string') {
			let cfg_obj = null;
			try { cfg_obj = json(obj.config); } catch (e) { cfg_obj = null; }
			if (type(cfg_obj) == 'object') {
				let rules = [];
				let fallback = null;
				for (let r in (cfg_obj.ingress ?? [])) {
					if (type(r) != 'object' || !r.service) continue;
					if (r.hostname) {
						push(rules, {
							hostname: `${r.hostname}`,
							path: r.path ? `${r.path}` : '',
							service: `${r.service}`,
						});
					} else {
						fallback = `${r.service}`;
					}
				}
				ingress = {
					version: obj.version ?? null,
					warp_routing: cfg_obj['warp-routing']?.enabled == true,
					fallback,
					rules,
				};
			}
		} else if (msg == 'precheck' && obj.component) {
			if (obj.run_id && obj.run_id != latest_run) {
				latest_run = obj.run_id;
				precheck.checks = [];
			}
			push(precheck.checks, {
				component: obj.component,
				target: obj.target ?? '',
				status: obj.status ?? '',
				details: obj.details ?? '',
			});
		} else if (msg == 'precheck complete') {
			precheck.suggested_protocol = obj.suggested_protocol ?? null;
			precheck.hard_fail = obj.hard_fail == true;
			precheck.time = obj.time ?? null;
		}

		if (msg != '' && !match(msg, /^[\|+][- ]/)) {
			push(recent, {
				time: obj.time ?? '',
				level: obj.level ?? 'info',
				message: redact_msg(msg),
			});
		}
	}

	let conn_list = [];
	for (let k, c in conns) push(conn_list, c);
	conn_list = sort(conn_list, (a, b) => a.index - b.index);
	if (length(recent) > 30) recent = slice(recent, length(recent) - 30);

	return { connections: conn_list, ingress, precheck, recent };
}

function status() {
	let installed = trim(command_result('command -v cloudflared 2>/dev/null', { timeout: 3 }).output ?? '') != '';
	let version = null;
	if (installed) {
		let vr = command_result('cloudflared --version 2>&1', { timeout: 5 });
		let vm = match(vr.output ?? '', /version[ \t]+([0-9A-Za-z._-]+)/);
		if (vm) version = vm[1];
	}

	let running = false;
	let pid = null;
	let respawn_count = 0;
	let bus = connect();
	if (bus) {
		let svc = bus.call('service', 'list', { name: 'cloudflared' });
		for (let _, inst in (svc?.cloudflared?.instances ?? {})) {
			if (inst.running) {
				running = true;
				pid = inst.pid ?? null;
				respawn_count = inst.respawn_count ?? 0;
				break;
			}
		}
		bus.disconnect();
	}

	let cfg_all = uci_all('cloudflared');
	let sec_name = null;
	let s = null;
	for (let name, val in cfg_all) {
		if (val['.type'] == 'cloudflared') {
			sec_name = name;
			s = val;
			break;
		}
	}

	let config = s ? {
		section: sec_name,
		enabled: s.enabled == '1',
		token_set: s.token != null && trim(`${s.token}`) != '',
		protocol: s.protocol ?? 'auto',
		loglevel: s.loglevel ?? 'info',
		logfile: s.logfile ?? '/var/log/cloudflared.log',
		metrics: s.metrics ?? '',
		region: s.region ?? '',
		edge_ip_version: s.edge_ip_version ?? '',
		edge_bind_address: s.edge_bind_address ?? '',
		grace_period: s.grace_period ?? '',
		retries: s.retries ?? '',
		tag: s.tag ?? '',
		config: s.config ?? '',
		origincert: s.origincert ?? '',
	} : null;

	let log_path = config?.logfile && config.logfile != '' ? config.logfile : '/var/log/cloudflared.log';
	let logs = parse_logs(log_path);

	return {
		generated: time(),
		installed,
		version,
		service: {
			running,
			pid,
			rss_kb: proc_rss_kb(pid),
			respawn_count,
		},
		config,
		connections: logs.connections,
		ingress: logs.ingress,
		precheck: logs.precheck,
		logs: logs.recent,
	};
}

return deferred({
	'flab.cloudflared': {
		status: {
			call: function() {
				return status();
			},
		},
	},
});
