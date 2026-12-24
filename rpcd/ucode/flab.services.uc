#!/usr/bin/ucode
//
// rpcd ucode plugin that lists the init scripts of /etc/init.d and starts, stops, restarts, enables or disables one of them:
//   ubus call flab.services list
//   ubus call flab.services control '{"name":"dnsmasq","action":"restart"}'
//   ubus call flab.services result '{"name":"dnsmasq"}'
//
// procd's `service` object only reports running daemons; it cannot start or stop anything. The init scripts
// are what OpenWrt itself uses to do that, so they are what this plugin runs.
//
// Sources:
//   - /etc/init.d: every executable file directly in it is a service (listed by one shell loop).
//   - /etc/rc.d: an `S<NN><name>` link means <name> starts at boot, in position NN.
//   - `netstat -lntup` and /proc/sys/net/ipv4/ip_local_port_range: the listening sockets with the pid that owns each, which
//     the page matches to the pids procd reports (read only).
//
// `control` is the only thing here that changes the router, so it is strict about what it runs:
//   - the name must look like a plain file name AND be in the list of installed init scripts (no path
//     separators, no shell characters, nothing that is not an executable in /etc/init.d);
//   - the action must be one of start, stop, restart, enable and disable;
//   - the boot-sequence scripts (PROTECTED) are refused, because running them again would redo the boot or
//     unmount the filesystems.
// A validated name and action are the only strings that reach the shell command line.
//
// A script that carries this reply (rpcd, uhttpd) or the connection to the browser (network) is stopped or
// restarted in the background after a short delay, so the reply is out before the service goes away; the
// outcome of such a call cannot be reported, and `detached` says so. Every other call runs the script as a job of its
// own: `control` waits WAIT_SECONDS for it and returns its exit code and output, or says `pending`, and `result` is
// then asked until it has ended. A script still running after RUN_TIMEOUT seconds is stopped.
//
// rpcd runs plugins in-process, so this must not call ubus objects served by rpcd itself.

'use strict';
import { deferred } from 'flab.worker';

import { run, command_result, one_line } from 'flab.util';

// Actions `control` accepts. enable and disable only add or remove the start-at-boot links (the script's own `enable` and
// `disable`); they never start or stop the running service.
const ACTIONS = [ 'start', 'stop', 'restart', 'enable', 'disable' ];
// Init scripts that are part of the boot and shutdown sequence; running one again is never what a user wants.
const PROTECTED = [ 'boot', 'done', 'umount' ];
// Init scripts whose stop or restart cuts the reply or the browser connection: run detached.
const DETACHED = [ 'rpcd', 'uhttpd', 'network' ];
// How long an init script may run before it is stopped, in seconds.
const RUN_TIMEOUT = 180;
// How long `control` waits for the script before answering that it is still running; the page then asks `result`. Well
// below the request deadline, also for a request that had to wait for a worker.
const WAIT_SECONDS = 12;
// Where a running script keeps its process id, its output and its exit code, one directory per service. It is below
// /var/run, where only root can create entries.
const JOB_ROOT = '/var/run/flab-services';
// Seconds a detached call waits before running the script, so the reply can leave first.
const DETACH_DELAY = 2;
// The most output of an init script that is returned.
const MAX_OUTPUT = 4096;

// A plain file name: starts with a letter or digit, then letters, digits, "_", "." and "-". No "/", no spaces
// and no shell metacharacters.
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

// Whether `name` is a plain file name. one_line() comes first: `^` and `$` also match at line breaks, so a pattern alone would
// accept "dropbear\nreboot" through its first line.
function valid_name(name) {
	return one_line(name) && match(name, NAME) != null;
}

// The names of the executable files in /etc/init.d, sorted; names that are not plain file names are dropped.
function installed() {
	let out = run('for f in /etc/init.d/*; do [ -f "$f" ] && [ -x "$f" ] && echo "${f##*/}"; done 2>/dev/null');
	return sort(filter(split(out ?? '', '\n'), valid_name));
}

// The boot position of every service that starts at boot: { name: NN }, from the S<NN><name> links of /etc/rc.d.
function boot_order() {
	let order = {};
	for (let l in split(run('ls -1 /etc/rc.d 2>/dev/null') ?? '', '\n')) {
		let m = match(l, /^S([0-9]+)(.+)$/);
		if (m)
			order[m[2]] = +m[1];
	}
	return order;
}

// The listening sockets that belong to a process, from `netstat -lntup`: [{ proto, address, port, pid }], sorted by port.
// The local address is split at its last colon, so "::" is the IPv6 wildcard (":::53") and an IPv6 address keeps its own
// colons. UDP sockets in the range of ephemeral ports (the kernel's choice for an outgoing query, not a service) and
// sockets that no process owns (the kernel's, such as WireGuard) are left out.
function listening() {
	let range = split(trim(run('cat /proc/sys/net/ipv4/ip_local_port_range 2>/dev/null') ?? ''), /[[:space:]]+/);
	let ephemeral = +range[0] > 0 ? +range[0] : 32768;
	let seen = {};
	let out = [];
	for (let line in split(run('netstat -lntup 2>/dev/null') ?? '', '\n')) {
		let m = match(trim(line), /^(tcp|udp)6?[[:space:]]+[0-9]+[[:space:]]+[0-9]+[[:space:]]+([^[:space:]]+)[[:space:]]+[^[:space:]]+[[:space:]]*(LISTEN)?[[:space:]]*([0-9]+)\//);
		let ci = m ? rindex(m[2], ':') : -1;
		if (ci < 0)
			continue;
		let port = +substr(m[2], ci + 1), address = substr(m[2], 0, ci);
		if (m[1] == 'udp' && port >= ephemeral)
			continue;
		let key = `${m[1]} ${address} ${port} ${m[4]}`;
		if (seen[key])
			continue;
		seen[key] = true;
		push(out, { proto: m[1], address, port, pid: +m[4] });
	}
	return sort(out, (a, b) => a.port - b.port || (a.proto == b.proto ? 0 : (a.proto < b.proto ? -1 : 1)) || (a.address < b.address ? -1 : (a.address > b.address ? 1 : 0)));
}

// The reply of `list`: one entry per init script with its boot state, and the listening sockets of the router.
function list() {
	let order = boot_order();
	return {
		generated: time(),
		listening: listening(),
		services: map(installed(), (name) => ({
			name,
			enabled: order[name] != null,
			start: order[name] ?? null,
			protected: index(PROTECTED, name) >= 0,
		})),
	};
}

// A failed reply of `control`.
function refuse(name, action, error) {
	return { name, action, ok: false, code: null, detached: false, output: '', error };
}

// Runs a script in the background after DETACH_DELAY seconds and returns at once.
function control_detached(name, action) {
	run(`(sleep ${DETACH_DELAY}; timeout -k 1 ${RUN_TIMEOUT} /etc/init.d/${name} ${action}) </dev/null >/dev/null 2>&1 &`);
	return { name, action, ok: true, code: null, detached: true, output: '', error: null };
}

// The shell command that starts `action` on `name` as a job of its own, so that nothing kills it halfway, and waits up to
// WAIT_SECONDS for it. The name and action come first: they tell one command from another in test fixtures. It prints
// "busy" (a job of this service is running), "running <action>" or "rc <exit code> <action>" followed by the output.
// The process id is tested for being there first: busybox `kill -0 ""` succeeds.
function job_command(name, action) {
	return `n=${name} a=${action}; d=${JOB_ROOT}/$n; mkdir -p -m 0700 ${JOB_ROOT}; mkdir -p $d || exit 1
p=$(cat $d/pid 2>/dev/null); if [ ! -f $d/rc ] && [ -n "$p" ] && kill -0 $p 2>/dev/null; then echo busy; exit 0; fi
rm -f $d/rc $d/out; echo $a >$d/action
(timeout -k 5 ${RUN_TIMEOUT} /etc/init.d/$n $a </dev/null >$d/out 2>&1; echo $? >$d/rc.new; mv $d/rc.new $d/rc) </dev/null >/dev/null 2>&1 &
echo $! >$d/pid; i=0
while [ ! -f $d/rc ] && [ $i -lt ${WAIT_SECONDS} ]; do sleep 1; i=$((i+1)); done
if [ -f $d/rc ]; then echo "rc $(cat $d/rc) $a"; head -c ${MAX_OUTPUT} $d/out; else echo "running $a"; fi`;
}

// The shell command that reads the last job of `name`: what job_command() prints, or "none" when there is none.
function result_command(name) {
	return `n=${name}; d=${JOB_ROOT}/$n; p=$(cat $d/pid 2>/dev/null)
if [ -f $d/rc ]; then echo "rc $(cat $d/rc) $(cat $d/action)"; head -c ${MAX_OUTPUT} $d/out
elif [ -n "$p" ] && kill -0 $p 2>/dev/null; then echo "running $(cat $d/action)"
else echo none; fi`;
}

// Runs one of the two commands above and turns what it printed into the reply. `action` is null for `result`.
function job_reply(name, action, command) {
	let printed = command_result(command, { max_output: MAX_OUTPUT + 256 });
	let lines = split(printed.output ?? '', '\n');
	let head = split(trim(lines[0] ?? ''), ' ');
	if (printed.ok && head[0] == 'busy')
		return refuse(name, action, 'This service already has an action running.');
	if (printed.ok && head[0] == 'running')
		return { name, action: action ?? head[1], ok: true, pending: true, code: null, detached: false, output: '', error: null };
	if (!printed.ok || head[0] != 'rc' || !match(head[1] ?? '', /^[0-9]+$/))
		return refuse(name, action, 'The service script did not report a result.');
	let code = +head[1];
	// timeout ends a script that ran too long with 124, or with the signal it sent (TERM, then KILL).
	let timed_out = index([ 124, 137, 143 ], code) >= 0;
	let reply = {
		name,
		action: action ?? head[2],
		ok: code == 0,
		code,
		detached: false,
		output: trim(join('\n', slice(lines, 1))),
		error: code == 0 ? null : (timed_out ? `The service script did not finish within ${RUN_TIMEOUT} seconds.` : `The service script failed with exit code ${code}.`),
	};
	// A sentence with a value also carries its template and values, so that the page can translate it.
	if (code != 0) {
		reply.key = timed_out ? 'The service script did not finish within {seconds} seconds.' : 'The service script failed with exit code {code}.';
		reply.vars = timed_out ? { seconds: RUN_TIMEOUT } : { code };
	}
	return reply;
}

// The reply of `control`: validates the request and runs the init script.
function control(request) {
	let name = request?.args?.name;
	let action = request?.args?.action;
	if (!valid_name(name))
		return refuse(name, action, 'The service name is not valid.');
	if (type(action) != 'string' || index(ACTIONS, action) < 0)
		return refuse(name, action, 'The action must be start, stop, restart, enable or disable.');
	if (index(installed(), name) < 0)
		return refuse(name, action, 'There is no such service.');
	if (index(PROTECTED, name) >= 0)
		return refuse(name, action, 'This service belongs to the boot sequence and cannot be controlled here.');
	return ((action == 'stop' || action == 'restart') && index(DETACHED, name) >= 0) ? control_detached(name, action) : job_reply(name, action, job_command(name, action));
}

// The reply of `result`: how the last job of a service went, or that it is still running.
function result(request) {
	let name = request?.args?.name;
	if (!valid_name(name))
		return refuse(name, null, 'The service name is not valid.');
	return job_reply(name, null, result_command(name));
}

return deferred({
	'flab.services': {
		// Init scripts with their boot state, and listening sockets.
		list: { call: list },
		// Start, stop, restart, enable or disable one init script.
		control: { args: { name: '', action: '' }, write: true, call: control },
		// The outcome of a `control` that answered before its script ended.
		result: { args: { name: '' }, call: result },
	},
});
