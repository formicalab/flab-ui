// History entries for the views a page opens without changing the route: a side panel (core/drawer.js), a jump to another tab or to a context (pages/asterisk).
// Each one takes an entry of the browser's history, so the Back button closes the panel or returns to where the user came from instead of leaving the page, and
// closing a panel by hand (the X, Esc) takes its entry away again, so the Back button never has a dead step.
//
//   const id = pushEntry(restore)   adds the entry; `restore()` runs when the user presses Back and must show the view as it was, adding no entry
//   dropEntry(id)                   the page closed the view itself: the entry goes (the browser steps back), unless Back did it already
//   retargetEntry(id, restore)      the view was replaced by another one that takes over the entry (a drawer opened while another is open)
//   stepBack(fallback)              an in-page Back button: like the browser's Back when this route has an entry, else runs `fallback`
//
// An entry belongs to the route it was made on: once the route changes the entries are forgotten.
const entries = [];
let next = 0;
// Steps back this module made itself and has not seen the browser report yet; history changes wait for them, so they happen in order.
let pending = 0;
const queue = [];
// Last observed route and the orphaned flDepth on it (when returning via Back from another route whose previous page had in-page entries).
let lastRoute = typeof location !== 'undefined' ? location.hash : '';
let deadDepth = 0;

// Queued history changes: a step back is asynchronous, so an entry pushed or dropped before the browser reported it would land in the wrong place.
const flush = () => { while (!pending && queue.length) queue.shift()(); };
const later = fn => { if (pending) queue.push(fn); else fn(); };

// Adds a history entry whose Back runs `restore`, and returns its id (the push itself may wait for a pending step back).
export function pushEntry(restore) {
  const id = ++next;
  later(() => {
    const route = location.hash;
    if (lastRoute !== route) { entries.length = 0; lastRoute = route; deadDepth = history.state?.flDepth ?? 0; }
    const depth = (history.state?.flDepth ?? 0) + 1;
    history.pushState({ ...history.state, flEntry: id, flDepth: depth }, '', location.href);
    entries.push({ id, route, depth, restore });
  });
  return id;
}

// Makes Back run another `restore` for the entry `id` (the view that replaced the one it was made for).
export function retargetEntry(id, restore) {
  later(() => { const entry = entries.find(e => e.id === id); if (entry) entry.restore = restore; });
}

// Forgets the entry `id` because the page closed that view itself, stepping back over it when it is the newest one.
export function dropEntry(id) {
  later(() => {
    const at = entries.findIndex(e => e.id === id);
    if (at < 0) return;
    const [entry] = entries.splice(at, 1);
    // Only the newest entry, still on its own route, can be taken back by stepping back in the history.
    if (at === entries.length && entry.route === location.hash && history.state?.flEntry === id) { pending++; history.back(); }
  });
}

// Steps back through the top live backnav entry when it belongs to this route; otherwise runs `fallback` directly so
// an in-page Back button never accidentally leaves the current page or hits a dead history step.
export function stepBack(fallback) {
  if (entries.length && entries.at(-1).route === location.hash && history.state?.flEntry === entries.at(-1).id) {
    history.back();
  } else {
    fallback?.();
  }
}

// Back (or Forward) in the browser. Going back past an entry runs its `restore`; stepping backward across orphaned
// entries left over from a previous visit to the same route skips straight to the real previous page.
if (typeof addEventListener === 'function') {
  addEventListener('hashchange', () => {
    if (location.hash !== lastRoute) {
      entries.length = 0;
      lastRoute = location.hash;
      deadDepth = history.state?.flDepth ?? 0;
    }
  });
  addEventListener('popstate', e => {
    if (pending) { pending--; flush(); return; }   // our own history.back()/go(): not the user's Back
    const route = location.hash;
    // The route changed (the menu, a link, Back to another page): the entries of the old route no longer apply.
    if (route !== lastRoute || (entries.length && entries.at(-1).route !== route)) {
      entries.length = 0;
      lastRoute = route;
      deadDepth = e.state?.flDepth ?? 0;
      return;
    }
    const nowDepth = e.state?.flDepth ?? 0;
    // Stepping back past orphaned in-page entries from an earlier visit to this route: skip straight to the real previous page.
    if (!entries.length && deadDepth > 0 && nowDepth < deadDepth) {
      deadDepth = 0;
      pending++;
      if (typeof history.go === 'function') history.go(-(nowDepth + 1));
      else history.back();
      return;
    }
    // Every entry made deeper than where the browser now is has been left: restore them, newest first. Forward lands deeper, so it restores nothing. The depth, not the
    // id, decides, because the browser may land on an orphaned entry of an earlier visit, whose id is in no list.
    while (entries.length && entries.at(-1).depth > nowDepth) entries.pop().restore();
  });
}
