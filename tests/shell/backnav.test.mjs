// History entries of in-page views (core/backnav.js): Back runs the restore of the entry it leaves, closing a view by hand takes its entry away again, and the
// changes are made in order while the browser's own step back is still on its way. A fake window stands in for the browser.
import assert from 'node:assert/strict';
import test from 'node:test';

const entries = [{ hash: '#page', state: null }];
let at = 0;
const listeners = { popstate: [], hashchange: [] };
globalThis.location = { get hash() { return entries[at].hash; }, set hash(v) { entries[at].hash = v; } };
globalThis.addEventListener = (type, fn) => { if (listeners[type]) listeners[type].push(fn); };
const dispatch = (type = 'popstate') => { for (const fn of listeners[type]) fn({ state: entries[at].state }); };
globalThis.history = {
  get state() { return entries[at].state; },
  pushState(state) { entries.splice(at + 1); entries.push({ hash: entries[at].hash, state }); at++; },
  // The browser reports a step back later, not at once.
  back() { at--; queueMicrotask(() => dispatch('popstate')); },
  go(delta) { at += delta; queueMicrotask(() => dispatch('popstate')); },
};
const user = {
  visit(hash) { entries.splice(at + 1); entries.push({ hash, state: null }); at++; dispatch('hashchange'); },
  back() { const prev = entries[at].hash; at--; if (entries[at].hash !== prev) dispatch('hashchange'); dispatch('popstate'); },
  forward() { const prev = entries[at].hash; at++; if (entries[at].hash !== prev) dispatch('hashchange'); dispatch('popstate'); },
};
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

const { dropEntry, pushEntry, stepBack } = await import('../../www/js/core/backnav.js');

test('Back past an entry runs its restore once, and Forward to it does nothing', async () => {
  const log = [];
  pushEntry(() => log.push('first'));
  pushEntry(() => log.push('second'));
  assert.equal(at, 2);
  user.back();
  assert.deepEqual(log, ['second']);
  user.back();
  assert.deepEqual(log, ['second', 'first']);
  user.forward();
  assert.deepEqual(log, ['second', 'first']);
  user.back();
  assert.deepEqual(log, ['second', 'first']);
  assert.equal(at, 0);
});

test('closing a view by hand steps the history back without restoring anything', async () => {
  const log = [];
  const id = pushEntry(() => log.push('restore'));
  assert.equal(at, 1);
  dropEntry(id);
  await settle();
  assert.equal(at, 0);
  assert.deepEqual(log, []);
});

test('an entry made right after one was dropped lands in the right place', async () => {
  const log = [];
  const first = pushEntry(() => log.push('first'));
  dropEntry(first);
  const second = pushEntry(() => log.push('second'));
  await settle();
  assert.equal(at, 1);
  assert.equal(entries[at].state.flEntry, second);
  user.back();
  assert.deepEqual(log, ['second']);
});

test('a new route forgets the entries of the old one', async () => {
  const log = [];
  pushEntry(() => log.push('restore'));
  user.visit('#other');
  user.back();
  assert.equal(location.hash, '#page');
  assert.deepEqual(log, []);
});

test('returning to a previous page with orphaned in-page entries skips them in one Back press', async () => {
  entries.splice(0, entries.length, { hash: '#overview', state: null });
  at = 0;
  dispatch('hashchange');
  user.visit('#firewall');
  pushEntry(() => {});
  pushEntry(() => {});
  pushEntry(() => {});
  user.visit('#dns');
  // First Back returns to #firewall (landing on orphaned flDepth=3).
  user.back();
  assert.equal(location.hash, '#firewall');
  // Second Back must skip all orphaned #firewall entries and reach #overview in one press.
  user.back();
  await settle();
  assert.equal(location.hash, '#overview');
  assert.equal(at, 0);
});

test('an entry made after returning to a page with orphaned entries is restored by Back', async () => {
  const log = [];
  user.visit('#firewall');
  pushEntry(() => {});
  user.visit('#dns');
  user.back();
  pushEntry(() => log.push('restore'));
  await settle();
  user.back();
  assert.deepEqual(log, ['restore']);
});

test('stepBack uses fallback when no live entry is on top', () => {
  let fellBack = false;
  stepBack(() => { fellBack = true; });
  assert.equal(fellBack, true);
});
