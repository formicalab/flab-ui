// Runs one page (the contract in pages/index.js) in the frame: puts its controls in their slots, loads it, redraws it and polls it until stop().
// The route that owns it passes current(), false once another navigation superseded it: nothing is drawn after that.
import { h, disposeWidgets } from './dom.js';
import { alert, button, card } from './ui.js';
import { AuthError } from './ubus.js';
import { effectiveInterval } from './prefs.js';
import { getLocale, t } from './i18n.js';

// What goes into the page body: each node of a page in a full-width column of the card row.
export const columns = nodes => nodes.map(node => h('div', { className: 'col-12' }, node));

// Where `el` sits under `root`, as child indexes (a redrawn page has its new node at the same place), and the node there.
function pathOf(root, el) {
  const path = [];
  for (; el && el !== root; el = el.parentElement) path.unshift([...el.parentElement.children].indexOf(el));
  return path;
}
const atPath = (root, path) => path.reduce((el, i) => el?.children[i], root);

// Replaces the content of `results` with what `draw()` returns, carrying over what the user was doing to the new nodes at the same place: the
// focused field (and the caret in it: a filter box keeps working while typing) and how far tables and lists were scrolled. All of it is noted
// before draw() runs, which may move a field the page keeps (and so take its focus away).
function redrawInPlace(results, draw) {
  const active = document.activeElement;
  const selection = active && typeof active.selectionStart === 'number'
    ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
    : null;
  const activePath = results.contains?.(active) ? pathOf(results, active) : null;
  const scrolled = [...(results.querySelectorAll?.('*') ?? [])].filter(el => el.scrollTop || el.scrollLeft)
    .map(el => ({ path: pathOf(results, el), top: el.scrollTop, left: el.scrollLeft }));
  const nodes = draw();
  disposeWidgets(results);
  results.replaceChildren(...columns(nodes));
  for (const { path, top, left } of scrolled) {
    const el = atPath(results, path);
    if (el) Object.assign(el, { scrollTop: top, scrollLeft: left });
  }
  const again = active?.isConnected ? active : activePath && atPath(results, activePath);
  if (again && again.tagName === active.tagName) {
    again.focus({ preventScroll: true });
    if (selection && typeof again.setSelectionRange === 'function')
      again.setSelectionRange(selection.start, selection.end, selection.direction);
  }
}

// Puts the page's controls in the frame's slots, sorted by their class. Pause belongs to the top row (the Refresh there is the shell's own,
// and a page's `onRefresh` hook runs with it). The review banner of an editing page (set-bar) is not a control: its errors and outcome go to
// their own sticky slot above the page, and its pending edits to the bell.
function placeControls(ui, nodes) {
  const isPause = node => node?.classList?.contains('cmd-pause');
  const isBanner = node => node?.classList?.contains('set-bar');
  const pauses = nodes.filter(isPause);
  ui.pauseSlot.replaceChildren(...pauses);
  ui.pauseSlot.hidden = !pauses.length;
  ui.banner.replaceChildren(...nodes.filter(isBanner));
  ui.setEditors(nodes.filter(isBanner));
  // The page's views (its first tabsControl) and a control that switches what the page shows (cmd-view) sit beside the title and stay there from tab to tab; the controls
  // that change with the tab (filters, selectors, a second choice of views) are at the right.
  const controls = nodes.filter(node => !isPause(node) && !isBanner(node));
  const firstView = controls.find(node => node?.classList?.contains('cmd-view'));
  // A control marked `cmd-left` (the Asterisk reload buttons) follows the view control beside the title.
  const isLeft = node => node === firstView || node?.classList?.contains('cmd-left');
  const firstViewNodes = firstView ? [firstView.viewTabs, firstView].filter(Boolean) : [];
  ui.views.replaceChildren(...firstViewNodes, ...controls.filter(node => node !== firstView && isLeft(node)));
  ui.actions.replaceChildren(...controls.filter(node => !isLeft(node)));
}

// Returns { start(), reload(), reschedule(), visible(), stop() }. `savedScroll` is restored on the first draw, `onLoaded` runs after each
// successful load and `onExpired` when the session is gone.
export function runPage({ page, ui, current, savedScroll, onLoaded, onExpired }) {
  const results = ui.results;
  let data = null;
  let ctl = { nodes: [] };
  let timer = null;
  let started = false;
  let scheduledMs = null;
  let restoredScroll = false;
  let requests = 0;
  // Whether a request is running; a poll is not started on top of one.
  let loading = false;

  // The period of the page in ms (a page may compute it), or null when it does not refresh by itself.
  const pageInterval = () => {
    const ms = typeof page.interval === 'function' ? page.interval() : page.interval;
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  };
  const syncIntervalBadge = () => ui.setRefreshInterval(pageInterval(), Boolean(page.isPaused?.()));
  // Pages may suspend polling (Pause button) without stopping the timer. A poll is also skipped while the previous one is still running and
  // while the tab is in the background; the tab refreshes as soon as it is shown again.
  const due = () => !loading && !document.hidden && !page.isPaused?.();

  // Starts or updates the polling timer to match the page's effective interval (page default or browser override).
  const reschedule = () => {
    const baseMs = pageInterval();
    const eff = effectiveInterval(baseMs);
    ui.setRefreshInterval(baseMs, Boolean(page.isPaused?.()));
    if (!started || eff === scheduledMs) return;
    clearInterval(timer);
    scheduledMs = eff;
    if (!eff) return;
    if (typeof page.interval === 'function') {
      const next = () => {
        const curBase = pageInterval();
        const curEff = effectiveInterval(curBase);
        ui.setRefreshInterval(curBase, Boolean(page.isPaused?.()));
        scheduledMs = curEff;
        if (curEff) timer = setTimeout(() => { if (due()) load(true); next(); }, curEff);
      };
      timer = setTimeout(() => { if (due()) load(true); next(); }, eff);
    } else {
      timer = setInterval(() => { if (due()) load(true); }, eff);
    }
  };

  // The stat cards (statCards() of core/ui.js, marked fl-summary) a page returns from view() are placed above the page's cards.
  const drawSummaries = (summaries = []) => { disposeWidgets(ui.summary); ui.summary.replaceChildren(...summaries); ui.summary.hidden = !summaries.length; };

  // Redraws the page from the last data without polling; controls call it so filter changes apply instantly.
  function rerender() {
    if (!current() || !data) return;
    reschedule();
    redrawInPlace(results, () => {
      const nodes = [page.view(data, rerender)].flat(Infinity).filter(Boolean);
      const isSummary = node => node?.classList?.contains('fl-summary');
      drawSummaries(nodes.filter(isSummary));
      return nodes.filter(node => !isSummary(node));
    });
    if (!restoredScroll) {
      restoredScroll = true;
      if (typeof window !== 'undefined' && typeof requestAnimationFrame === 'function')
        requestAnimationFrame(() => window.scrollTo({ top: savedScroll, behavior: 'instant' }));
    }
  }

  // Polls the page once and redraws it. A failed poll shows the error in place of the content; an expired session
  // returns to the login form. Only the newest request counts: an older reply that arrives late (a slow router, an
  // explicit refresh during a poll) is dropped, as is any reply for a page that was left meanwhile. A reply to a
  // timer poll is also dropped when the page became paused while it was on its way (the user clicked into a form,
  // started an edit or pressed Pause): redrawing then would rebuild the form under the user and take the focus away.
  // The next poll after the page is unpaused refreshes it; an explicit reload (a save, Refresh) is always applied.
  async function load(polled = false) {
    if (!current()) return;
    const n = ++requests;
    loading = true;
    if (!polled) ui.setRefreshing(true);
    try {
      const fresh = await page.load();
      if (!current() || n !== requests) return;
      if (polled && (page.isPaused?.() || results.querySelector?.('.dropdown-menu.show'))) return;
      data = fresh;
      ui.pollError.replaceChildren();
      ctl.update?.(data);
      rerender();
      ui.stamp.textContent = `${t('Updated')} ${new Date().toLocaleTimeString(getLocale())}`;
      ui.setUpdatedAt(Date.now());
      onLoaded();
    } catch (e) {
      if (!current() || n !== requests) return;
      if (e instanceof AuthError) return onExpired();
      if (polled && page.isPaused?.()) return;
      const retry = () => { page.onRefresh?.(); return load(); };
      // On a transient refresh failure when we already have rendered data, preserve the last-good page and show a retry banner.
      if (data != null) {
        ui.pollError.replaceChildren(alert('warning', 'exclamation-triangle', null,
          t('Could not refresh data; showing the last reading. {msg}', { msg: e.message }),
          button('Retry', 'arrow-clockwise', retry, 'btn-warning')));
        return;
      }
      drawSummaries();
      disposeWidgets(results);
      results.replaceChildren(...columns([card(null, h('div', { className: 'card-body text-danger d-flex flex-wrap align-items-center justify-content-between gap-2', role: 'alert' },
        h('span', {}, e.message), button('Retry', 'arrow-clockwise', retry, 'btn-outline-secondary')))]));
    } finally {
      if (n === requests) {
        loading = false;
        if (!polled) ui.setRefreshing(false);
      }
    }
  }

  return {
    async start() {
      ctl = page.controls ? page.controls({ rerender, reload: () => load() }) : ctl;
      // Reflect manual Pause clicks and form-focus pauses immediately on the interval badge.
      ui.pauseSlot.addEventListener?.('flab:pause', syncIntervalBadge);
      results.addEventListener?.('focusin', syncIntervalBadge);
      results.addEventListener?.('focusout', syncIntervalBadge);
      placeControls(ui, ctl.nodes);
      syncIntervalBadge();
      await load();
      if (!current()) return;
      started = true;
      reschedule();
    },
    // The Refresh button.
    reload: () => { page.onRefresh?.(); return load(); },
    reschedule,
    // The tab came back to the foreground: poll at once rather than wait for the next tick, unless auto-refresh is off, a poll is running or the page is paused.
    visible: () => { if (started && effectiveInterval(pageInterval()) && !loading && !page.isPaused?.()) load(true); },
    stop() {
      clearInterval(timer);
      ui.pauseSlot.removeEventListener?.('flab:pause', syncIntervalBadge);
      results.removeEventListener?.('focusin', syncIntervalBadge);
      results.removeEventListener?.('focusout', syncIntervalBadge);
      ui.setRefreshing(false);
      page.teardown?.();
    },
  };
}
