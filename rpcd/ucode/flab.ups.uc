#!/usr/bin/ucode
//
// rpcd ucode plugin reporting Network UPS Tools (NUT) status and safe-only instant commands:
//   ubus call flab.ups status
//   ubus call flab.ups command '{"target":"eaton","cmd":"beeper.mute"}'
//
// Supports standalone, netserver, and netclient (`nut_monitor`) topologies. Never returns NUT passwords
// and hard-blocks power-cutting instant commands (only beeper and battery self-test commands are allowed).

'use strict';

import { deferred } from 'flab.worker';
import { as_list, command_result, num, one_line, run, uci_all } from 'flab.util';
import { quote } from 'flab.exec';
import { stat } from 'fs';

const UPS_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const HOST_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

// Hard allowlist of non-disruptive NUT instant commands. Power-cutting commands (load.off, shutdown.*, driver.killpower) are never allowed.
const SAFE_CMDS = [
	'beeper.mute',
	'beeper.enable',
	'beeper.disable',
	'test.battery.start.quick',
	'test.battery.start.deep',
	'test.battery.stop',
];

// Whether `s` is usable as a UPS name in a command line.
function valid_name(s) {
	return one_line(s) && match(s, UPS_NAME_RE) != null && substr(s, 0, 1) != '-';
}

// Whether `s` is usable as a NUT server host in a command line.
function valid_host(s) {
	return one_line(s) && match(s, HOST_RE) != null && substr(s, 0, 1) != '-';
}

// Whether a host or listen address is the router itself.
function is_loopback(h) {
	return h == '' || h == 'localhost' || h == '127.0.0.1' || h == '::1';
}

// Finds a local nut_server user allowed to execute `cmd` (or any safe command when `cmd == null`).
// Credentials stay strictly server-side and are never returned in any JSON payload.
function instcmd_credentials(cmd) {
	for (let name, s in uci_all('nut_server')) {
		if (s['.type'] != 'user' || !s.username || !s.password)
			continue;
		if (!one_line(s.username) || !one_line(s.password))
			continue;
		let allowed = as_list(s.instcmd);
		if (index(allowed, 'all') >= 0 || (cmd != null && index(allowed, cmd) >= 0) || (cmd == null && length(allowed) > 0))
			return { username: s.username, password: s.password };
	}
	return null;
}

// Lists the safe subset of `upscmd -l <target>` supported by a local UPS.
function list_safe_commands(target) {
	let r = command_result(`upscmd -l ${target} 2>/dev/null`, { timeout: 5, max_output: 32768 });
	if (!r.ok || !r.output) return [];
	let out = [];
	for (let line in split(r.output, '\n')) {
		let m = match(trim(line), /^([a-z0-9_.-]+)[ \t]+-/);
		if (m && index(SAFE_CMDS, m[1]) >= 0 && index(out, m[1]) < 0)
			push(out, m[1]);
	}
	return out;
}

// Lists client IP addresses currently monitoring `target` via `upsc -c <target>`.
function list_clients(target) {
	let r = command_result(`upsc -c ${target} 2>/dev/null`, { timeout: 4, max_output: 16384 });
	if (!r.ok || !r.output) return [];
	let out = [];
	for (let line in split(r.output, '\n')) {
		let ip = trim(line);
		if (ip != '' && index(out, ip) < 0)
			push(out, ip);
	}
	return out;
}

// Parses `upsc <target>` key: value output into structured summary fields, outlets (including Main Outlet), and raw map.
function parse_upsc(meta, text, clients, safe_commands) {
	let raw = {};
	for (let line in split(text ?? '', '\n')) {
		let m = match(line, /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/);
		if (m)
			raw[m[1]] = trim(m[2]);
	}
	let status = raw['ups.status'] ?? '';
	let status_codes = filter(split(status, /[ \t]+/), (s) => s != '');

	// Collect Main Outlet (`outlet.<field>`) at slot 0 plus numbered outlets (`outlet.<n>.<field>`) at slot n.
	let outlets_map = {};
	for (let k, v in raw) {
		let om = match(k, /^outlet\.([0-9]+)\.([A-Za-z0-9_.-]+)$/);
		if (om) {
			let slot = +om[1];
			outlets_map[slot] ??= { slot };
			if (om[2] == 'id') outlets_map[slot].outlet_id = v;
			else outlets_map[slot][om[2]] = v;
			continue;
		}
		let top = match(k, /^outlet\.(desc|id|status|switchable|ecocontrol|alarm)$/);
		if (top) {
			outlets_map[0] ??= { slot: 0 };
			if (top[1] == 'id') outlets_map[0].outlet_id = v;
			else outlets_map[0][top[1]] = v;
		}
	}
	let outlets = sort(values(outlets_map), (a, b) => a.slot - b.slot);

	let realpower = num(raw['ups.realpower']);
	let power = num(raw['ups.power']);
	let power_factor = (realpower != null && power != null && power > 0) ? ((realpower * 1.0) / power) : null;
	let timer_shutdown = num(raw['ups.timer.shutdown']);

	return {
		target: meta.target,
		name: meta.name,
		local: meta.local,
		monitor_role: meta.monitor_role ?? null,
		status,
		status_codes,
		alarm: raw['ups.alarm'] ?? null,
		test_result: raw['ups.test.result'] ?? null,
		mfr: raw['device.mfr'] ?? raw['ups.mfr'] ?? null,
		model: raw['device.model'] ?? raw['ups.model'] ?? null,
		serial: raw['device.serial'] ?? raw['ups.serial'] ?? null,
		firmware: raw['ups.firmware'] ?? null,
		driver: raw['driver.name'] ?? null,
		driver_version: raw['driver.version'] ?? null,
		battery_charge: num(raw['battery.charge']),
		battery_charge_low: num(raw['battery.charge.low']),
		battery_runtime: num(raw['battery.runtime']),
		battery_runtime_low: num(raw['battery.runtime.low']),
		battery_type: raw['battery.type'] ?? null,
		battery_voltage: num(raw['battery.voltage']),
		battery_voltage_nominal: num(raw['battery.voltage.nominal']),
		temperature: num(raw['ups.temperature']),
		load: num(raw['ups.load']),
		power,
		realpower,
		power_nominal: num(raw['ups.power.nominal']) ?? num(raw['ups.realpower.nominal']),
		power_factor,
		input_voltage: num(raw['input.voltage']),
		input_frequency: num(raw['input.frequency']),
		input_transfer_low: num(raw['input.transfer.low']),
		input_transfer_high: num(raw['input.transfer.high']),
		output_voltage: num(raw['output.voltage']),
		output_voltage_nominal: num(raw['output.voltage.nominal']),
		output_frequency: num(raw['output.frequency']),
		delay_shutdown: num(raw['ups.delay.shutdown']),
		delay_start: num(raw['ups.delay.start']),
		timer_shutdown: (timer_shutdown != null && timer_shutdown >= 0) ? timer_shutdown : null,
		beeper_status: raw['ups.beeper.status'] ?? null,
		outlets,
		clients,
		safe_commands,
		vars: raw,
	};
}

// Discovers UPS targets from local `upsc -l` and `/etc/config/nut_monitor` (supporting standalone, netserver, and netclient setups).
function discover_targets(has_upsc) {
	let targets = [];
	let by_key = {};
	let local_ok = false;

	if (has_upsc) {
		let list_r = command_result('upsc -l 2>/dev/null', { timeout: 5 });
		if (list_r.ok) {
			local_ok = true;
			for (let line in split(list_r.output ?? '', '\n')) {
				let name = trim(line);
				if (!valid_name(name)) continue;
				let entry = { target: name, name, local: true, monitor_role: null };
				by_key[`${name}@localhost:3493`] = entry;
				push(targets, entry);
			}
		}
	}

	for (let sec_name, s in uci_all('nut_monitor')) {
		let stype = s['.type'];
		if (stype != 'monitor' && stype != 'master' && stype != 'slave')
			continue;
		let name = s.upsname;
		let host = s.hostname ?? 'localhost';
		let port = num(s.port) ?? 3493;
		if (!valid_name(name) || !valid_host(host) || port < 1 || port > 65535)
			continue;
		let role = s.type ?? (stype == 'master' ? 'primary' : stype == 'slave' ? 'secondary' : null);
		let local = is_loopback(host);
		let key = `${name}@${local ? 'localhost' : host}:${port}`;
		if (by_key[key]) {
			by_key[key].monitor_role ??= role;
			continue;
		}
		let target = (local && port == 3493) ? name : (port == 3493 ? `${name}@${host}` : `${name}@${host}:${port}`);
		let entry = { target, name, local, monitor_role: role };
		by_key[key] = entry;
		push(targets, entry);
	}

	return { targets, local_ok };
}

// The NUT services of this router: mode (netserver, standalone, netclient, stopped or none), upsd listeners and the
// upsmon settings.
function daemon_info(local_ok, targets) {
	let listeners = [];
	let non_local = false;
	for (let name, s in uci_all('nut_server')) {
		if (s['.type'] != 'listen_address' || !s.address) continue;
		let port = num(s.port) ?? 3493;
		push(listeners, `${s.address}:${port}`);
		if (!is_loopback(s.address)) non_local = true;
	}
	let mon_cfg = null;
	for (let name, s in uci_all('nut_monitor')) {
		if (s['.type'] == 'upsmon') {
			mon_cfg = {
				pollfreq: num(s.pollfreq),
				deadtime: num(s.deadtime),
				notifycmd: s.notifycmd ?? null,
			};
			break;
		}
	}
	let server_installed = stat('/etc/init.d/nut-server') != null;
	let server_running = local_ok || trim(run('pidof upsd 2>/dev/null') ?? '') != '';
	let monitor_installed = stat('/etc/init.d/nut-monitor') != null;
	let monitor_running = trim(run('pidof upsmon 2>/dev/null') ?? '') != '';
	let has_remote = length(filter(targets, (t) => !t.local)) > 0;
	let mode = (server_running && non_local) ? 'netserver'
		: server_running ? 'standalone'
		: has_remote ? 'netclient'
		: server_installed ? 'stopped' : 'none';
	return {
		mode,
		server_installed,
		server_running,
		listeners,
		monitor_installed,
		monitor_running,
		monitor: mon_cfg,
	};
}

// The reply of `status`: the daemons and every reachable UPS with its readings, clients and (for local ones) the safe
// commands it accepts.
function collect() {
	let upsc_bin = trim(run('command -v upsc 2>/dev/null') ?? '') != '';
	let disc = discover_targets(upsc_bin);
	let daemon = daemon_info(disc.local_ok, disc.targets);
	if (!upsc_bin) {
		return { generated: time(), installed: false, running: false, daemon, units: [] };
	}
	// Instant commands need a nut_server user that may run them, and the upscmd program.
	let can_command = instcmd_credentials(null) != null && trim(run('command -v upscmd 2>/dev/null') ?? '') != '';
	let units = [];
	for (let meta in disc.targets) {
		let r = command_result(`upsc ${meta.target} 2>/dev/null`, { timeout: 6, max_output: 65536 });
		if (!r.ok || !r.output) continue;
		let clients = list_clients(meta.target);
		let safe_cmds = (meta.local && can_command) ? list_safe_commands(meta.target) : [];
		push(units, parse_upsc(meta, r.output, clients, safe_cmds));
	}
	return {
		generated: time(),
		installed: true,
		running: daemon.server_running || length(units) > 0,
		daemon,
		units,
	};
}

// Executes one safe-only NUT instant command on a local UPS using server-side nut_server credentials.
function run_command(args) {
	let target = args?.target;
	let cmd = args?.cmd;
	let fail = (error) => ({ ok: false, output: '', error });
	if (!valid_name(target))
		return fail('The UPS target name is not valid.');
	if (!one_line(cmd) || index(SAFE_CMDS, cmd) < 0)
		return fail('Only safe beeper and battery self-test commands are allowed.');

	// Verify target exists on local upsd and actually advertises `cmd`.
	let disc = discover_targets(true);
	let local_match = filter(disc.targets, (t) => t.local && t.target == target)[0];
	if (!local_match)
		return fail('Unknown local UPS target.');
	if (index(list_safe_commands(target), cmd) < 0)
		return fail('This UPS does not advertise that command.');

	let creds = instcmd_credentials(cmd);
	if (!creds)
		return fail('No nut_server user with instant-command permission is configured.');

	let r = command_result(`upscmd -u ${quote(creds.username)} -p ${quote(creds.password)} -w -t 10 ${target} ${cmd} 2>&1`, { timeout: 14 });
	let out = trim(r.output ?? '');
	return {
		ok: r.ok,
		output: out,
		error: r.ok ? null : (out || 'upscmd returned an error.'),
	};
}

// rpcd registration: ubus object flab.ups (`status` reads, `command` runs safe-only instant commands).
return deferred({
	'flab.ups': {
		// Daemons and UPS readings.
		status: { call: collect },
		// One safe instant command on a local UPS.
		command: {
			args: { target: '', cmd: '' },
			write: true,
			call: function(request) {
				return run_command(request?.args);
			},
		},
	},
});
