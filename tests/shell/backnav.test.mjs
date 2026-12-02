// History entries of in-page views (core/backnav.js): Back runs the restore of the entry it leaves, closing a view by hand takes its entry away again, and the
// changes are made in order while the browser's own step back is still on its way. A fake window stands in for the browser.
import assert from 'node:assert/strict';
import test from 'node:test';

// The session history of the fake window: the entries, where the user is, and the listeners of `popstate`.
const entries = [{ state: null }];
let at = 0;
const listeners = [];
globalThis.location = { hash: '#page' };
globalThis.addEventListener = (type, fn) => { if (type === 'popstate') listeners.push(fn); };
const dispatch = () => { for (const fn of listeners) fn({ state: entries[at].state }); };
globalThis.history = {
  get state() { return entries[at].state; },
  pushState(state) { entries.splice(at + 1); entries.push({ state }); at++; },
  // The browser reports a step back later, not at once.
  back() { at--; queueMicrotask(dispatch); },
};
const user = { back() { at--; dispatch(); }, forward() { at++; dispatch(); } };
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

const { dropEntry, pushEntry } = await import('../../www/js/core/backnav.js');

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
  location.hash = '#other';
  user.back();
  location.hash = '#page';
  assert.deepEqual(log, []);
});
