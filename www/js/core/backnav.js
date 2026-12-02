// History entries for the views a page opens without changing the route: a side panel (core/drawer.js), a jump to another tab or to a context (pages/asterisk).
// Each one takes an entry of the browser's history, so the Back button closes the panel or returns to where the user came from instead of leaving the page, and
// closing a panel by hand (the X, Esc) takes its entry away again, so the Back button never has a dead step.
//
//   const id = pushEntry(restore)   adds the entry; `restore()` runs when the user presses Back and must show the view as it was, adding no entry
//   dropEntry(id)                   the page closed the view itself: the entry goes (the browser steps back), unless Back did it already
//   retargetEntry(id, restore)      the view was replaced by another one that takes over the entry (a drawer opened while another is open)
//
// An entry belongs to the route it was made on: once the route changes the entries are forgotten.
const entries = [];
let next = 0;
// Steps back this module made itself and has not seen the browser report yet; history changes wait for them, so they happen in order.
let pending = 0;
const queue = [];

// Queued history changes: a step back is asynchronous, so an entry pushed or dropped before the browser reported it would land in the wrong place.
const flush = () => { while (!pending && queue.length) queue.shift()(); };
const later = fn => { if (pending) queue.push(fn); else fn(); };

export function pushEntry(restore) {
  const id = ++next;
  later(() => {
    history.pushState({ ...history.state, flEntry: id }, '', location.href);
    entries.push({ id, route: location.hash, restore });
  });
  return id;
}

export function retargetEntry(id, restore) {
  later(() => { const entry = entries.find(e => e.id === id); if (entry) entry.restore = restore; });
}

export function dropEntry(id) {
  later(() => {
    const at = entries.findIndex(e => e.id === id);
    if (at < 0) return;
    const [entry] = entries.splice(at, 1);
    // Only the newest entry, still on its own route, can be taken back by stepping back in the history.
    if (at === entries.length && entry.route === location.hash && history.state?.flEntry === id) { pending++; history.back(); }
  });
}

// Back (or Forward) in the browser. Going back past an entry runs its `restore`. (The unit tests import this module without a window.)
if (typeof addEventListener === 'function') addEventListener('popstate', e => {
  if (pending) { pending--; flush(); return; }   // our own history.back(): not the user's Back
  // The route changed (the menu, a link, Back to another page): the entries of the old route no longer apply.
  if (entries.length && entries.at(-1).route !== location.hash) { entries.length = 0; return; }
  const now = e.state?.flEntry ?? null;
  // An entry that is not in the list was already left (Forward to it): nothing to restore.
  if (now !== null && !entries.some(en => en.id === now)) return;
  while (entries.length && entries.at(-1).id !== now) entries.pop().restore();
});
