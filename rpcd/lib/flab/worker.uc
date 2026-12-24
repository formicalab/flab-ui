'use strict';

// Runs every method of a plugin in a forked worker (uloop task), so a slow command never blocks rpcd's event loop.
// A plugin ends with `return deferred({ 'flab.<name>': { <method>: { args, write?, call(request) { ... } } } });`. The handler
// gets { args } and returns the reply object; throwing is turned into { error: ... }. A method that changes something on the
// router is declared with `write: true`. A request that finds every worker in use waits for one. See docs/backend.md.
import { task, timer } from 'uloop';
import { STATUS_NO_DATA, STATUS_TIMEOUT, STATUS_NO_MEMORY, STATUS_UNKNOWN_ERROR } from 'ubus';
import { lsdir, mkdir, rmdir, stat } from 'fs';
import { begin_budget } from 'flab.exec';

// Seconds; stay below rpcd's default 30-second request timeout, including cleanup. The time a request waited for a worker
// counts against it, and its commands share what is left minus 2 seconds (flab.exec begin_budget()), so the worker can
// still answer when they ran out.
const DEADLINE = 24;
// Bytes of JSON a reply may have.
const MAX_REPLY = 1048576;
// One bounded pool per plugin module, shared by its requests.
const MAX_WORKERS = 4;
// Process-wide guard across independently loaded plugin modules. A router polling many pages must not create
// four forks per plugin at once.
const MAX_TOTAL_WORKERS = 8;
// How long a request waits for a free worker (seconds), how often it looks (ms), and how many may wait per plugin module.
const QUEUE_SECONDS = 6;
const QUEUE_POLL_MS = 100;
const MAX_QUEUED = 32;
const SLOT_ROOT = '/var/run/flab-workers';

// Reserves one of the process-wide worker slots using an atomic mkdir. A slot cannot outlive the worker's
// 24-second deadline; older directories are leftovers from a process crash and may be reclaimed.
function reserve_worker_slot() {
	mkdir(SLOT_ROOT, 0700);
	for (let name in lsdir(SLOT_ROOT) ?? []) {
		let info = stat(`${SLOT_ROOT}/${name}`);
		if (match(name, /^[0-9]+$/) && info && time() - info.mtime > DEADLINE + 5)
			rmdir(`${SLOT_ROOT}/${name}`);
	}
	for (let slot = 0; slot < MAX_TOTAL_WORKERS; slot++) {
		let path = `${SLOT_ROOT}/${slot}`;
		if (mkdir(path, 0700))
			return path;
	}
	return null;
};

// Seconds on the monotonic clock.
function now() {
	let t = clock(true);
	return t[0] + t[1] / 1000000000;
}

// Wraps the `call` of every method in `objects` ({ object: { method: { args, write, alone, call } } }) and returns `objects`.
// Methods declared with `write: true` change something on the router: at most one per object at a time, a second one is
// refused while the first waits or runs. A write also declared `alone: true` has its own such limit instead of its
// object's, so that one anyone may call does not keep the others out.
export function deferred(objects) {
	let active = 0, queued = 0, mutations = {};
	// The waiting timers, referenced here so that they are not collected while they are armed.
	let waiting = {}, sequence = 0;
	for (let object, methods in objects)
		for (let name, method in methods) {
			let handler = method.call;
			// ucode reuses for-in bindings: capture method classification and object identity before closing over them.
			let mutating = method.write == true;
			// The lock a write holds: its object's, or its own.
			let lock = method.alone ? `${object}.${name}` : object;
			delete method.write;
			delete method.alone;
			method.call = function(request) {
				// Fixture/direct-call harnesses intentionally keep their synchronous API.
				if (type(request?.defer) != 'function')
					return handler(request);
				if ((mutating && mutations[lock]) || queued >= MAX_QUEUED) {
					request.reply({ error: 'This object is busy. Try again shortly.' }, STATUS_UNKNOWN_ERROR);
					return null;
				}
				let args = request.args;
				let pending = request.defer();
				let arrived = now(), id = `${sequence++}`;
				let finished = false, slot = null, guard, child, retry;
				let finish = (result, status) => {
					if (finished)
						return;
					finished = true;
					if (slot != null) {
						active--;
						rmdir(slot);
					}
					if (mutating)
						delete mutations[lock];
					guard?.cancel();
					request.reply(result, status);
				};
				if (mutating)
					mutations[lock] = true;
				// Forks the worker in the slot just reserved; `left` is what remains of the request deadline, in seconds.
				let start = (left) => {
					active++;
					child = task(() => {
						// Module caches are private fork snapshots. Results are returned, never merged into rpcd's VM.
						begin_budget(left - 2);
						try {
							let result = handler({ args });
							if (type(result) != 'object')
								return { response: { error: 'The backend worker returned no result.' }, status: STATUS_NO_DATA };
							if (length(sprintf('%J', result)) > MAX_REPLY)
								return { response: { error: 'The request result exceeded its output budget.', truncated: true }, status: STATUS_NO_MEMORY };
							// Keep transport failures separate from deliberate handler payloads such as { ok: false }.
							return { response: result, status: 0 };
						} catch (e) {
							return { response: { error: `The backend request failed: ${e}` }, status: STATUS_UNKNOWN_ERROR };
						}
					}, (message) => {
						if (type(message?.response) != 'object' || type(message?.status) != 'int')
							finish({ error: 'The backend worker returned an invalid response.' }, STATUS_UNKNOWN_ERROR);
						else
							finish(message.response, message.status);
					});
					if (!child) {
						finish({ error: 'Could not start the backend worker.' }, STATUS_NO_MEMORY);
						return;
					}
					guard = timer(int(left * 1000), () => {
						child.kill();
						finish({ error: 'The backend request timed out.', timed_out: true }, STATUS_TIMEOUT);
					});
					if (!guard) {
						child.kill();
						finish({ error: 'Could not arm the backend worker deadline.' }, STATUS_NO_MEMORY);
					}
				};
				// Starts the worker when this module and the whole process have one free.
				let try_start = () => {
					if (active >= MAX_WORKERS)
						return false;
					slot = reserve_worker_slot();
					if (slot == null)
						return false;
					start(DEADLINE - (now() - arrived));
					return true;
				};
				if (try_start())
					return pending;
				// No worker is free. Other plugin modules hold slots without telling this one, so look again shortly.
				queued++;
				let done = () => {
					queued--;
					delete waiting[id];
				};
				retry = () => {
					if (try_start())
						return done();
					if (now() - arrived >= QUEUE_SECONDS) {
						done();
						return finish({ error: 'The backend worker budget is busy. Try again shortly.' }, STATUS_UNKNOWN_ERROR);
					}
					waiting[id] = timer(QUEUE_POLL_MS, retry);
				};
				waiting[id] = timer(QUEUE_POLL_MS, retry);
				return pending;
			};
		}
	return objects;
};
