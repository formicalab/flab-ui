#!/usr/bin/ucode
//
// rpcd ucode plugin for flab-ui-mod-squid (Squid HTTP proxy):
//   ubus call flab.squid status
//   ubus call flab.squid config_save '{"content":"..."}'
//
// Reads Squid service status, process RSS, listening port connections, /etc/config/squid, and
// /etc/squid/squid.conf (with parsed ACL/http_access summary). `config_save` validates syntax with
// `squid -k parse` on a temp file before atomically replacing /etc/squid/squid.conf and reloading Squid.

'use strict';

import { deferred } from 'flab.worker';
import { command_result, uci_all } from 'flab.util';
import { chmod, readfile, realpath, rename, stat, unlink, writefile } from 'fs';
import { connect } from 'ubus';

const DEFAULT_CONF = '/etc/squid/squid.conf';

function proc_rss_kb(pid) {
	if (!pid) return null;
	let txt = readfile(`/proc/${pid}/status`, 4096) ?? '';
	let m = match(txt, /VmRSS:[ \t]+([0-9]+)[ \t]+kB/);
	return m ? +m[1] : null;
}

function safe_conf_path(path) {
	let p = path && path != '' ? path : DEFAULT_CONF;
	let real = realpath(p);
	if (real && index(real, '/etc/squid/') == 0)
		return real;
	if (p == DEFAULT_CONF)
		return DEFAULT_CONF;
	return null;
}

function parse_squid_conf(text) {
	let acls = [];
	let access = [];
	let access_log = null;
	let cache_log = null;
	for (let line in split(text ?? '', '\n')) {
		let t = trim(line);
		if (t == '' || substr(t, 0, 1) == '#') continue;
		let m_acl = match(t, /^acl[ \t]+([^ \t]+)[ \t]+([^ \t]+)[ \t]+(.*)$/);
		if (m_acl) {
			push(acls, { name: m_acl[1], type: m_acl[2], value: trim(m_acl[3]) });
			continue;
		}
		let m_acc = match(t, /^http_access[ \t]+(allow|deny)[ \t]+(.*)$/);
		if (m_acc) {
			push(access, { action: m_acc[1], rule: trim(m_acc[2]) });
			continue;
		}
		let m_al = match(t, /^access_log[ \t]+(.*)$/);
		if (m_al) { access_log = trim(m_al[1]); continue; }
		let m_cl = match(t, /^cache_log[ \t]+(.*)$/);
		if (m_cl) { cache_log = trim(m_cl[1]); continue; }
	}
	return { acls, http_access: access, access_log, cache_log };
}

function active_clients(port) {
	let p = `${port ?? '3128'}`;
	if (!match(p, /^[0-9]{1,5}$/)) return { total: 0, clients: [] };
	let r = command_result('netstat -ant 2>/dev/null', { timeout: 3 });
	let by_ip = {};
	let total = 0;
	let suf = `:${p}`;
	let slen = length(suf);
	for (let line in split(r.output ?? '', '\n')) {
		if (index(line, 'ESTABLISHED') < 0) continue;
		let cols = split(trim(line), /[ \t]+/);
		if (length(cols) < 6) continue;
		let loc = cols[3];
		let rem = cols[4];
		if (length(loc) < slen || substr(loc, length(loc) - slen) != suf) continue;
		let ip = replace(rem, /:[0-9]+$/, '');
		ip = replace(ip, /^::ffff:/, '');
		by_ip[ip] = (by_ip[ip] ?? 0) + 1;
		total++;
	}
	let clients = [];
	for (let ip, count in by_ip) push(clients, { ip, connections: count });
	clients = sort(clients, (a, b) => b.connections - a.connections);
	return { total, clients };
}

function status() {
	let installed = trim(command_result('command -v squid 2>/dev/null', { timeout: 3 }).output ?? '') != '';
	let version = null;
	if (installed) {
		let vr = command_result('squid -v 2>&1', { timeout: 5 });
		let vm = match(vr.output ?? '', /Version[ \t]+([0-9A-Za-z._-]+)/);
		if (vm) version = vm[1];
	}

	let running = false;
	let pid = null;
	let respawn_count = 0;
	let bus = connect();
	if (bus) {
		let svc = bus.call('service', 'list', { name: 'squid' });
		for (let _, inst in (svc?.squid?.instances ?? {})) {
			if (inst.running) {
				running = true;
				pid = inst.pid ?? null;
				respawn_count = inst.respawn_count ?? 0;
				break;
			}
		}
		bus.disconnect();
	}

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
	let squid_conf = conf_path ? (readfile(conf_path, 65536) ?? '') : '';
	let parsed = parse_squid_conf(squid_conf);
	let active = active_clients(config?.http_port ?? '3128');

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
		conf_path,
		squid_conf,
		parsed,
		active,
	};
}

function config_save(request) {
	let content = request?.args?.content;
	if (type(content) != 'string')
		return { ok: false, error: 'content must be a string.' };
	if (length(content) > 65536)
		return { ok: false, error: 'squid.conf exceeds 64 KiB limit.' };
	if (index(content, '\0') >= 0)
		return { ok: false, error: 'squid.conf contains invalid NUL bytes.' };

	let cfg_all = uci_all('squid');
	let target_raw = DEFAULT_CONF;
	for (let _, val in cfg_all)
		if (val['.type'] == 'squid' && val.config_file) { target_raw = val.config_file; break; }
	let conf_path = safe_conf_path(target_raw);
	if (!conf_path)
		return { ok: false, error: 'Configured squid.conf path is outside /etc/squid/.' };

	let norm = replace(content, /\r\n/g, '\n');
	norm = replace(norm, /\r/g, '\n');
	if (length(norm) > 0 && substr(norm, length(norm) - 1, 1) != '\n')
		norm += '\n';

	// Validate syntax with squid -k parse before replacing the live config.
	let check_file = '/tmp/flab-squid-check.conf';
	if (!writefile(check_file, norm))
		return { ok: false, error: 'Could not write temporary validation file.' };
	let vr = command_result(`squid -k parse -f ${check_file} 2>&1`, { timeout: 10 });
	unlink(check_file);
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

return deferred({
	'flab.squid': {
		status: {
			call: function() {
				return status();
			},
		},
		config_save: {
			args: { content: '' },
			call: function(request) {
				return config_save(request);
			},
		},
	},
});
