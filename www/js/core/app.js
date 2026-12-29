// Application shell: hash routing and the session around the pages. Exports start() and watchSession(), called by main.js. The frame around
// every page is core/frame.js, a page is run by core/pagerunner.js, and the pages are plain modules registered in js/pages/index.js, which
// documents their contract.

import { h, byId, disposeWidgets } from './dom.js';
import { ubus, hasSession, logout, clearSession, AuthError } from './ubus.js';
import { showLogin } from './login.js';
import { ensureCurrent } from './freshness.js';
import { button, card, spinner } from './ui.js';
import { buildFrame } from './frame.js';
import { columns, runPage } from './pagerunner.js';
import { createSessionNotice } from './sessionnotice.js';
import { onShortcut, openShortcutsDialog } from './shortcuts.js';
import { loadLocale, setInstalledLocales, setLocale, t } from './i18n.js';
import { uci } from './uci.js';
import { basePages, installedPages, aliases, buildMenu, groupName } from '../pages/index.js';

// Module-level state: the open page (core/pagerunner.js); the number of the current route (a route that was superseded while it awaited the
// router must not install itself); the last `system board` reply; whether the cache check ran; the registered pages (the base ones until the
// installed modules are known) and whether they were read.
let running = null;
let routeNo = 0;
let board = null;
let freshnessChecked = false;
let pages = basePages;
let modulesLoaded = false;
// The frame (see ensureShell); null until the first page is shown, and replaced after a sign-in screen took the mount point.
let shell = null;

// The first registered page opens when the URL has no hash.
const defaultPageId = basePages[0].id;

// Per-route scroll positions so returning to a page via browser Back restores where the user was.
const scrollByRoute = new Map();
let activeRoute = null;

// The skip link is written in index.html, so it is translated here.
const translateSkipLink = () => {
  const link = document.querySelector?.('.skip-link');
  if (link) link.textContent = t('Skip to main content');
};

// Another language rebuilds the whole frame and the page, since both translate while building.
async function switchLocale(id) {
  await setLocale(id);
  shell = null;
  route();
}

// The frame, built the first time, again when the sign-in screen has replaced it, and again when the installed modules turned out to be
// other than the ones its menu was built from (module discovery failed on the first route and worked on a later one).
function ensureShell() {
  if (!shell || !shell.root.isConnected || shell.builtFor !== pages) {
    shell = { ...buildFrame(buildMenu(pages), {
      home: defaultPageId,
      onRefresh: () => running?.reload(),
      onInterval: () => running?.reschedule(),
      onLocale: switchLocale,
      onShortcuts: openShortcutsDialog,
      onSignOut: () => signOut(),
    }), builtFor: pages };
  }
  return shell;
}

// Reads the uptime and the staged changes for the top row. Called after a page load, and at most every 10 s, so that a paused page
// also stops the traffic and the session can end for inactivity as before.
let statusAt = 0;
// See above; a failed call just leaves that part as it was.
async function updateStatus() {
  if (Date.now() - statusAt < 10_000) return;
  statusAt = Date.now();
  const [info, pending] = await Promise.all([ubus('system', 'info').catch(() => null), uci.pending().catch(() => null)]);
  shell?.setStatus({ info, pending });
}

// Stops the open page: its poll timer and its page-owned timers.
function stopPage() {
  running?.stop();
  running = null;
}

// Renders the page named by the URL hash (shell, menu, page header) and starts its refresh loop.
// Runs on start and on every hashchange; shows the login form first when there is no session.
async function route() {
  if (activeRoute && typeof window !== 'undefined') scrollByRoute.set(activeRoute, window.scrollY);
  stopPage();
  const mine = ++routeNo;
  // Invalidate pending imports and requests even when this navigation opens login or redirects an alias.
  const current = () => mine === routeNo;
  translateSkipLink();
  if (!hasSession()) return showLogin(route);
  // Once per page load, after sign-in (the check is an authenticated call): replace browser-cached files that
  // the router no longer has; when that reloads the page, this route is abandoned.
  if (!freshnessChecked) {
    freshnessChecked = true;
    if (await ensureCurrent()) return;
    if (!current()) return;
  }
  if (!modulesLoaded) {
    try {
      const reply = await ubus('flab.system', 'modules');
      pages = installedPages(reply?.modules);
      setInstalledLocales(reply?.languages);
      await loadLocale();
      translateSkipLink();
      modulesLoaded = true;
    } catch (e) {
      if (e instanceof AuthError) return expire();
      pages = basePages;
    }
    if (!current()) return;
  }
  // A route that moved to another page (see `aliases` in pages/index.js): the hash is replaced, which runs this function again.
  // hasOwn: a hash such as #constructor must not resolve to an inherited Object property.
  const wanted = location.hash.slice(1);
  if (Object.hasOwn(aliases, wanted)) { location.replace(`#${aliases[wanted]}`); return; }
  const entry = pages.find(p => p.id === wanted) ?? pages[0];
  activeRoute = entry.id;

  // The board info feeds the brand block on every page, and is read on every route so a renamed router
  // shows its new hostname; failing to read it is not fatal (the last reply stays).
  try {
    const fresh = await ubus('system', 'board');
    if (current()) board = fresh;
  } catch (e) {
    if (current() && e instanceof AuthError) return expire();
  }
  if (!current()) return;

  const ui = ensureShell();
  ui.setBoard(board);
  ui.setUser();
  ui.markActive(entry.navId ?? entry.id);
  // A route without a menu link of its own (the Dynamic DNS tab) is in the group of the page that highlights it.
  const grp = groupName(pages, entry.navId ? pages.find(p => p.id === entry.navId) ?? entry : entry) ?? '';
  ui.pretitle.textContent = grp ? t(grp) : '';
  const pageTitle = t(entry.title ?? entry.label);
  ui.setPageTitle(pageTitle);
  ui.setRoute(entry.id, pageTitle);
  for (const slot of [ui.actions, ui.views, ui.summary, ui.results]) disposeWidgets(slot);
  ui.actions.replaceChildren();
  ui.views.replaceChildren();
  ui.setEditors([], { preserve: true });
  ui.pauseSlot.replaceChildren();
  ui.pauseSlot.hidden = true;
  ui.setRefreshing(false);
  ui.setRefreshInterval(null);
  ui.setUpdatedAt(0);
  ui.banner.replaceChildren();
  ui.pollError.replaceChildren();
  ui.summary.replaceChildren();
  ui.summary.hidden = true;
  ui.results.replaceChildren(...columns([h('div', { className: 'text-center text-secondary p-5' }, spinner('Loading page…'))]));
  const results = ui.results;

  let module;
  try {
    module = await entry.resolve();
  } catch (e) {
    if (!current()) return;
    results.replaceChildren(...columns([card(null, h('div', { className: 'card-body text-danger', role: 'alert' },
      t('Unable to load {page}. Check your connection, then retry or reload the browser.', { page: t(entry.label) }), ' ',
      button('Retry', null, route, 'btn-outline-secondary'),
      h('div', { className: 'small mt-1' }, e.message)))]));
    return;
  }
  if (!current()) return;
  entry.activate?.(module);
  running = runPage({ page: module.default, ui, current, savedScroll: scrollByRoute.get(entry.id) ?? 0, onLoaded: updateStatus, onExpired: expire });
  await running.start();
}

const notice = createSessionNotice({
  onExpired: () => expire(),
  onMaxAge: () => signOut(t('Session ended: it reached its maximum age.')),
});

// Stops polling, drops the stored session and returns to the login form with an explanation. Bumping routeNo makes every route and
// request still in flight give up instead of drawing over the sign-in screen.
function expire() {
  ++routeNo;
  stopPage();
  shell?.clearDrafts?.();
  disposeWidgets(shell?.root);
  clearSession();
  notice.hide();
  showLogin(route, t('Session expired'));
}

// Ends the session on the router, then shows the login form (with `message` when the sign-out was not the user's
// own choice or the router could not be told to end the session).
async function signOut(message) {
  const mine = ++routeNo;
  stopPage();
  shell?.clearDrafts?.();
  disposeWidgets(shell?.root);
  notice.hide();
  const { destroyed, idleLeftS } = await logout();
  if (mine !== routeNo) return;
  showLogin(route, typeof message === 'string' ? message : destroyed ? undefined
    : t('Signed out in this browser, but the router could not be reached to end the session. It ends by itself after about {minutes} minutes without activity.', { minutes: Math.max(1, Math.ceil(idleLeftS / 60)) }));
}

// Runs every few seconds: updates the stale-data cue, ends a session that reached its maximum age, otherwise shows or hides the notice.
function checkSession() {
  shell?.syncStale?.();
  notice.check();
}

// What the keyboard shortcuts act on (core/shortcuts.js).
const shortcuts = {
  refresh: () => running?.reload(),
  pauseButton: () => (shell?.pauseSlot?.hidden ? null : shell?.pauseSlot?.querySelector?.('.cmd-pause')),
};

// Entry point: loads the active locale catalog, picks the default page, routes on hash changes, refreshes the open page when the tab comes back to
// the foreground, warns before closing the tab with unsaved edits, and renders the current page.
export function start() {
  if (!location.hash) history.replaceState(history.state, '', `#${defaultPageId}`);
  addEventListener('hashchange', route);
  addEventListener('beforeunload', e => {
    if (shell?.hasUnsaved?.()) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { running?.visible(); checkSession(); } });
  document.addEventListener('keydown', e => { if (hasSession()) onShortcut(e, shortcuts); });
  document.addEventListener('flab:apply', e => shell?.onApply(e.detail));
  // The skip link moves the focus to the page content. Following its #content hash would be read as a route (and open Overview).
  document.querySelector?.('.skip-link')?.addEventListener('click', e => {
    e.preventDefault();
    const main = byId('content');
    if (!main) return;
    main.tabIndex = -1;
    main.focus();
  });
  // The installed languages are known only after sign-in: the stored choice is tried so that the sign-in screen is in that language too.
  try {
    const saved = globalThis.localStorage?.getItem('flab-lang');
    if (saved) setInstalledLocales([{ id: saved }]);
  } catch { /* no storage: English until sign-in */ }
  loadLocale().then(route);
}

// Starts the periodic session check (the notice and the maximum age). Separate from start(), which owns the refresh timer; it runs also on the
// sign-in screen, where checkSession() finds no session and does nothing. Every 5 s is often enough for a warning that comes 60 s ahead.
export function watchSession() {
  setInterval(checkSession, 5000);
}
