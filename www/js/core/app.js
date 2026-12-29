// Application shell: the frame around every page, hash routing, the refresh loop and the session handling. Built the way Tabler documents a
// horizontal layout (https://docs.tabler.io/ui/layout/page-layouts, navbars, page-headers). Exports start() and watchSession(), called by main.js.
//   #app > .page > .fl-pin       everything above the cards, pinned as one block on a roomy screen (css/app.css)
//          > header.navbar       the top row: router identity, uptime and load, the time of the last refresh, Pause and Refresh, the theme switch,
//                                the bell with the pending configuration changes, and the user menu
//          > header.fl-menu      the menu row: the pages grouped in drop-downs (core pages/index.js buildMenu), kept on one line by nav-overflow
//          > .page-header        the page title (with its group above it), the view selector beside it and the page's other controls at the right
//          > .pinned             the review banner (.fl-banner) of an editing page, then the stat cards of the page (.fl-summary)
//        > .page-wrapper > main#content > .page-body > #page-content   the page's cards, one full-width column each
// Why .fl-pin: on a tall screen (md and up, at least 900px high) the whole block sticks, so the title, the controls and the errors of a form stay in
// sight. On a smaller screen it would cover too much of the page: .fl-pin then dissolves, only the top row sticks (data-bs-navbar="sticky" on <html>)
// and the review banner sticks by itself right under it. A pinned part with nothing visible in it takes no room (css/app.css).
// Pages are plain modules registered in js/pages/index.js, which documents the page contract (interval, load, view, controls, isPaused, onRefresh).
// The shell owns the controls that every page has, and sorts a page's controls into slots by their class: `cmd-pause` goes to the top row, `set-bar`
// (the review banner of core/forms.js) to the banner slot and, with its pending edits, to the bell, `cmd-view` and `cmd-left` beside the title, and the
// rest to the right of it. The Refresh button is the shell's own (a page's `onRefresh` runs with it).

import { h, byId, disposeWidgets } from './dom.js';
import { icon } from './icons.js';
import { ubus, can, hasSession, sessionUser, logout, clearSession, sessionStatus, sessionNotice, AuthError } from './ubus.js';
import { showLogin } from './login.js';
import { ensureCurrent } from './freshness.js';
import { alert, button, card, spinner } from './ui.js';
import { openDialog } from './modal.js';
import { fmtDur, fmtInterval, fmtLoad } from './format.js';
import { REFRESH_CHOICES, effectiveInterval, getRefreshOverride, setRefreshOverride } from './prefs.js';
import { getLocale, getLocales, loadLocale, setInstalledLocales, setLocale, t, tn } from './i18n.js';
import { uci } from './uci.js';
import { setTheme } from './theme.js';
import { basePages, installedPages, aliases, buildMenu, groupName } from '../pages/index.js';

// Module-level state: the timer that polls the open page; `refresh`, which polls it when the tab becomes visible again (a poll, so it respects
// Pause); `reloadNow`, the shell's Refresh button (always applied); `leavePage`, which tears down page-owned timers when leaving a route;
// the number of the current route (a route that was superseded while it awaited the router must not install itself); the last `system board` reply;
// whether the cache check ran; the registered pages (the base ones until the installed modules are known) and whether they were read.
let timer = null;
let refresh = null;
let reloadNow = null;
let reschedule = null;
let leavePage = null;
let routeNo = 0;
let board = null;
let freshnessChecked = false;
let pages = basePages;
let modulesLoaded = false;
// The shell (see buildShell); null until the first page is shown, and replaced after a sign-in screen took the mount point.
let shell = null;

// The first registered page opens when the URL has no hash.
const defaultPageId = basePages[0].id;

// The skip link is written in index.html, so it is translated here.
const translateSkipLink = () => {
  const link = document.querySelector?.('.skip-link');
  if (link) link.textContent = t('Skip to main content');
};

// h() sets properties, which most data-* and aria-* attributes do not have: set those as attributes.
const withAttrs = (node, attrs) => {
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
};

//#region shell
// A menu bar link's content: the icon and the title.
const navContent = (iconName, label) => [
  h('span', { className: 'nav-link-icon' }, icon(iconName, 20)),
  h('span', { className: 'nav-link-title' }, label)];
// The menu: a group with one page is a link, a group with several is a drop-down. Returns the <ul>, and fills `links` with what shows
// each page as the open one.
function buildMenuBar(menu, links) {
  const items = menu.map(group => {
    if (group.items.length === 1 && !group.dropdown) {
      const [page] = group.items;
      const a = h('a', { className: 'nav-link', href: `#${page.id}` }, navContent(page.icon, t(page.label)));
      const li = h('li', { className: 'nav-item' }, a);
      links.push({ id: page.id, mark: on => { li.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); } });
      return li;
    }
    const toggle = withAttrs(h('a', { className: 'nav-link dropdown-toggle', href: '#', role: 'button' }, navContent(group.icon, t(group.name))),
      { 'data-bs-toggle': 'dropdown', 'data-bs-auto-close': 'outside', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
    const li = h('li', { className: 'nav-item dropdown' }, toggle);
    const entries = group.items.map(page => {
      const a = h('a', { className: 'dropdown-item', href: `#${page.id}` }, icon(page.icon, 20, 'dropdown-item-icon'), t(page.label));
      links.push({ id: page.id, mark: on => { a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); li.classList.toggle('active', on); } });
      return a;
    });
    li.append(h('div', { className: 'dropdown-menu' }, entries));
    // A drop-down group is lit while one of its pages is open: cleared here, set again by the page's own mark().
    links.push({ id: null, mark: () => li.classList.remove('active') });
    return li;
  });
  return h('ul', { className: 'navbar-nav' }, items);
}

// One of the two links of the theme switch (Tabler's markup: the one for the mode not in use is shown, .hide-theme-dark and
// .hide-theme-light do the hiding). The href is Tabler's own ?theme= link, which works without this script.
const themeLink = (mode, title, iconName, hide) => {
  const a = h('a', { href: `?theme=${mode}`, className: `nav-link px-0 ${hide}`, title }, icon(iconName, 24));
  a.setAttribute('aria-label', title);
  a.onclick = event => { event.preventDefault(); setTheme(mode); };
  return a;
};

// Builds the frame once: the top row, the menu row, the page header and the page body. A route only fills the slots in it.
function buildShell(menu) {
  const links = [];
  const uptime = h('span', { className: 'num' }, '–');
  const load = h('span', { className: 'num' });
  const stamp = h('span', { className: 'num' });
  const stampCue = h('span', { className: 'badge bg-secondary-lt ms-1', hidden: true });
  let lastUpdatedAt = 0;
  let lastEffMs = null;
  let lastPaused = false;
  // The cue beside the last-read time: "Paused", or "Stale" once a poll is overdue by 2.5 periods (at least 30 s).
  const syncStale = () => {
    if (lastPaused && lastEffMs) {
      stamp.classList.remove('text-warning');
      stampCue.className = 'badge bg-secondary-lt ms-1';
      stampCue.textContent = t('Paused');
      stampCue.hidden = false;
      return;
    }
    const stale = Boolean(lastUpdatedAt && lastEffMs && lastEffMs > 0 && (Date.now() - lastUpdatedAt) > Math.max(lastEffMs * 2.5, 30_000));
    stamp.classList.toggle('text-warning', stale);
    stampCue.className = 'badge bg-warning-lt ms-1';
    stampCue.textContent = t('Stale');
    stampCue.hidden = !stale;
  };
  // One readout of the top row: an icon and its value, all in the same size and color; the row spaces them apart.
  const readout = (iconName, value, title, cls = 'd-inline-flex') => h('span', { className: `${cls} align-items-center gap-2 text-nowrap`, title: t(title) }, icon(iconName, 16, 'icon-inline text-secondary'), value);
  const pauseSlot = h('div', { hidden: true });
  // The class is the hook the browser tests use for the refresh button; the shell owns the one button for every page.
  const refreshIcon = icon('arrow-clockwise', 16);
  const refreshBtn = h('button', { type: 'button', className: 'btn btn-primary btn-sm cmd-refresh', title: t('Refresh now (r)'), onclick: () => reloadNow?.() },
    refreshIcon, h('span', { className: 'd-none d-lg-inline ms-1' }, t('Refresh')));
  refreshBtn.setAttribute('aria-label', t('Refresh'));
  // Separate dropdown for the active page's auto-refresh period, kept beside Pause so users can inspect or override it.
  const intervalLabel = h('span', {});
  const intervalBtn = withAttrs(
    h('button', { type: 'button', className: 'btn btn-sm btn-ghost-secondary dropdown-toggle px-2' }, intervalLabel),
    { 'data-bs-toggle': 'dropdown', 'aria-expanded': 'false', 'aria-label': t('Auto-refresh interval') });
  const intervalMenu = h('div', { className: 'dropdown-menu dropdown-menu-end' });
  const mobileIntervalHost = h('div', { className: 'd-md-none', hidden: true });
  const intervalWrap = h('div', { className: 'dropdown d-none d-md-inline-flex align-items-center cmd-interval', hidden: true }, intervalBtn, intervalMenu);
  const pickInterval = value => {
    setRefreshOverride(value);
    reschedule?.();
  };
  // What the interval menu was last built from.
  let menuKey = null;
  // Fills the interval drop-down (and its copy in the user menu on narrow screens) with the choices, marking the one in use. Rebuilt only when the
  // period or the override changed, so a poll or a focus change does not replace the items of an open menu.
  const renderIntervalMenu = (pageMs, override) => {
    const key = `${pageMs}|${override}`;
    if (key === menuKey) return;
    menuKey = key;
    const item = (label, value, active) => h('button', {
      type: 'button',
      className: `dropdown-item d-flex align-items-center justify-content-between gap-3${active ? ' active' : ''}`,
      onclick: () => pickInterval(value),
    }, label, active ? icon('check2', 14, 'icon-inline') : null);
    const defLabel = pageMs ? t('Default ({interval})', { interval: fmtInterval(pageMs) }) : t('Default');
    const buildItems = () => [
      item(defLabel, null, override === null),
      h('div', { className: 'dropdown-divider' }),
      ...REFRESH_CHOICES.map(ms => item(t('Every {interval}', { interval: fmtInterval(ms) }), ms, override === ms)),
      h('div', { className: 'dropdown-divider' }),
      item(t('Manual only (off)'), 0, override === 0),
    ];
    intervalMenu.replaceChildren(...buildItems());
    mobileIntervalHost.replaceChildren(
      h('span', { className: 'dropdown-header' }, t('Auto-refresh')),
      ...buildItems(),
      h('div', { className: 'dropdown-divider' }));
  };
  const hostname = h('div', { className: 'fw-semibold' }, 'OpenWrt');
  const model = h('div', { className: 'text-secondary small' });

  // The bell: the configuration changes that are waiting. Its badge counts the unsaved edits of the page (primary when valid,
  // blinking red when one has an error), and the menu holds them with the buttons to discard or save them (the editors' review,
  // core/forms.js reviewBanner); an amber dot alone says changes are staged in the session but not applied.
  const dot = h('span', { className: 'badge bg-primary text-primary-fg position-absolute', hidden: true });
  const pendingText = h('div', { className: 'text-secondary' }, t('Nothing is pending.'));
  const draftHost = h('div', { className: 'vstack gap-3' });
  const otherDraftsHost = h('div', { className: 'vstack gap-2', hidden: true });
  // A save in progress, and its outcome when it ended while another page was open.
  const applyHost = h('div', { hidden: true });
  const bellLink = withAttrs(h('a', { className: 'nav-link px-0 position-relative', href: '#', role: 'button' }, icon('bell', 24), dot),
    { 'data-bs-toggle': 'dropdown', 'data-bs-auto-close': 'outside', 'aria-label': t('Show pending changes'), 'aria-expanded': 'false' });
  const bellMenu = h('div', { className: 'dropdown-menu dropdown-menu-arrow dropdown-menu-end dropdown-menu-card', style: 'width: min(28rem, calc(100vw - 1.5rem))' },
    h('div', { className: 'card' },
      h('div', { className: 'card-header' }, h('h2', { className: 'card-title' }, t('Configuration changes'))),
      h('div', { className: 'card-body vstack gap-3', style: 'max-height: 70vh; overflow-y: auto' }, applyHost, draftHost, otherDraftsHost, pendingText)));
  // Closes the bell's drop-down (after Save, Discard, a Show or Open button), also when Tabler's script made no instance for it.
  const closeBell = () => {
    const inst = globalThis.tabler?.Dropdown?.getInstance?.(bellLink);
    if (inst) { inst.hide(); return; }
    bellLink.classList.remove('show');
    bellLink.setAttribute('aria-expanded', 'false');
    bellMenu.classList.remove('show');
  };
  draftHost.addEventListener?.('flab:bell-close', closeBell);
  const bell = h('div', { className: 'nav-item dropdown' }, bellLink, bellMenu);
  // The unsaved edits of the open page, unsaved drafts remembered from other visited pages (one per editor, which pages
  // may share), changes staged in the session, and a save in progress or the outcome of one that ended while another page was
  // open ({ id, routeId, label, until, result }).
  const bellState = { staged: 0, editors: [], routeId: null, routeLabel: '', drafts: new Map(), apply: null };
  let applyTimer = null;
  const applySeconds = () => Math.max(0, Math.ceil((bellState.apply.until - Date.now()) / 1000));
  const APPLY_TONES = { ok: ['success', 'check-circle'], warn: ['warning', 'exclamation-triangle'], bad: ['danger', 'x-circle'] };
  const paintApply = () => {
    const a = bellState.apply;
    applyHost.hidden = !a;
    if (!a) return applyHost.replaceChildren();
    if (!a.result) {
      return applyHost.replaceChildren(h('div', { className: 'd-flex align-items-start gap-2' }, spinner(), h('div', {},
        h('div', { className: 'fw-semibold' }, t('Applying the changes of {page}…', { page: a.label })),
        a.until ? h('div', { className: 'text-secondary small' }, t('Unless confirmed, the router puts the previous settings back in about {seconds} s.', { seconds: applySeconds() })) : null)));
    }
    const [kind, iconName] = APPLY_TONES[a.result.kind] ?? APPLY_TONES.bad;
    applyHost.replaceChildren(alert(kind, iconName, a.label, a.result.text, [
      button('Open', 'arrow-right', () => { closeBell(); location.hash = `#${a.routeId}`; }, 'btn-outline-secondary btn-sm'),
      button('Dismiss', 'x-lg', () => { bellState.apply = null; paintBell(); }, 'btn-ghost-secondary btn-sm')]));
  };
  // Redraws the bell's badge and its list of drafts from bellState.
  const paintBell = () => {
    const curCount = bellState.editors.reduce((n, e) => n + e.pendingState.count, 0);
    const curInvalid = bellState.editors.some(e => e.pendingState.invalid);
    const current = new Set(bellState.editors.map(e => e.editorKey));
    for (const e of bellState.editors) {
      const { count, invalid } = e.pendingState;
      if (count > 0) bellState.drafts.set(e.editorKey, { id: bellState.routeId, label: bellState.routeLabel, count, invalid });
      else bellState.drafts.delete(e.editorKey);
    }
    const byPage = new Map();
    for (const [key, d] of bellState.drafts) {
      // A save in progress is not an unsaved draft.
      if (current.has(key) || (bellState.apply && !bellState.apply.result && key === bellState.apply.id)) continue;
      const seen = byPage.get(d.id);
      byPage.set(d.id, seen ? { ...d, count: seen.count + d.count, invalid: seen.invalid || d.invalid } : d);
    }
    const others = [...byPage.values()];
    const count = curCount + others.reduce((n, d) => n + d.count, 0);
    const invalid = curInvalid || others.some(d => d.invalid);
    dot.hidden = !count && !bellState.staged;
    dot.textContent = count ? String(count) : '';
    const tone = invalid ? 'bg-red text-red-fg badge-blink' : count ? 'bg-primary text-primary-fg' : 'bg-warning text-warning-fg';
    dot.className = `badge ${tone} position-absolute`;
    // Staged changes alone are a dot, unsaved edits a number.
    dot.setAttribute('style', `top: .1rem; right: -.35rem; font-size: .65rem; ${count ? 'min-width: 1.1rem; padding: .1rem .3rem' : 'min-width: .55rem; height: .55rem; padding: 0'}`);
    bellLink.setAttribute('aria-label', count
      ? (invalid ? t('Show pending changes: {n} unsaved, with errors', { n: count }) : t('Show pending changes: {n} unsaved', { n: count }))
      : t('Show pending changes'));
    otherDraftsHost.hidden = !others.length;
    otherDraftsHost.replaceChildren(...(others.length ? [
      curCount ? h('hr', { className: 'my-1' }) : null,
      h('div', { className: 'subheader mb-0' }, t('Unsaved drafts on other pages')),
      ...others.map(d => h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        h('div', { className: 'small' }, h('strong', {}, d.label), ' · ', tn('{n} unsaved change', '{n} unsaved changes', d.count),
          d.invalid ? h('span', { className: 'text-danger ms-1' }, t('(with errors)')) : null),
        button('Open', 'arrow-right', () => { closeBell(); location.hash = `#${d.id}`; }, 'btn-outline-secondary btn-sm'))),
    ].filter(Boolean) : []));
    pendingText.hidden = (Boolean(count) || Boolean(bellState.apply)) && !bellState.staged;
    pendingText.textContent = bellState.staged
      ? tn('{n} staged change in this session, not applied yet.', '{n} staged changes in this session, not applied yet.', bellState.staged)
      : t('Nothing is pending.');
    // A save shows on the badge too: the seconds left while it runs, then whether it worked.
    paintApply();
    const a = bellState.apply;
    if (!a) return;
    dot.hidden = false;
    const failed = a.result && a.result.kind !== 'ok';
    dot.textContent = !a.result ? (a.until ? String(applySeconds()) : '…') : failed ? '!' : '✓';
    dot.className = `badge ${!a.result ? 'bg-azure text-azure-fg' : failed ? 'bg-red text-red-fg' : 'bg-success text-success-fg'} position-absolute`;
    dot.setAttribute('style', 'top: .1rem; right: -.35rem; font-size: .65rem; min-width: 1.1rem; padding: .1rem .3rem');
  };

  const userName = h('div', {}, 'root');
  const userRole = h('div', { className: 'mt-1 small text-secondary' }, t('Administrator'));
  // Another language rebuilds the whole shell and the page, since both translate while building.
  const switchLocale = async id => {
    if (id === getLocale()) return;
    await setLocale(id);
    shell = null;
    route();
  };
  const installedLocales = getLocales();
  const mobileThemeItem = (mode, label, iconName, hide) => h('button', {
    type: 'button', className: `dropdown-item d-md-none ${hide}`, onclick: () => setTheme(mode),
  }, icon(iconName, 20, 'dropdown-item-icon'), label);
  const user = h('div', { className: 'nav-item dropdown' },
    withAttrs(h('a', { className: 'nav-link d-flex align-items-center lh-1 text-reset p-0', href: '#', title: t('Open user menu') },
      h('span', { className: 'avatar avatar-sm' }, icon('person', 20)),
      h('div', { className: 'd-none d-xl-block ps-2' }, userName, userRole),
      icon('chevron-down', 14, 'ms-1 text-secondary')),
      { 'data-bs-toggle': 'dropdown', 'aria-label': t('Open user menu') }),
    h('div', { className: 'dropdown-menu dropdown-menu-end dropdown-menu-arrow' },
      mobileThemeItem('dark', t('Enable dark mode'), 'moon', 'hide-theme-dark'),
      mobileThemeItem('light', t('Enable light mode'), 'sun', 'hide-theme-light'),
      h('div', { className: 'dropdown-divider d-md-none' }),
      mobileIntervalHost,
      installedLocales.length > 1 ? [
        h('span', { className: 'dropdown-header' }, t('Language')),
        ...installedLocales.map(loc => {
          const active = loc.id === getLocale();
          return h('button', {
            type: 'button',
            className: `dropdown-item d-flex align-items-center justify-content-between gap-3${active ? ' active' : ''}`,
            onclick: () => switchLocale(loc.id),
          }, loc.label, active ? icon('check2', 14, 'icon-inline') : null);
        }),
        h('div', { className: 'dropdown-divider' }),
      ] : null,
      h('button', { type: 'button', className: 'dropdown-item', onclick: openShortcutsDialog }, icon('info-circle', 20, 'dropdown-item-icon'), t('Keyboard shortcuts')),
      h('button', { type: 'button', className: 'dropdown-item', onclick: signOut }, icon('box-arrow-right', 20, 'dropdown-item-icon'), t('Sign out'))));

  const topRow = h('header', { className: 'navbar navbar-expand-md d-print-none' },
    h('div', { className: 'container-fluid' },
      withAttrs(h('button', { type: 'button', className: 'navbar-toggler' }, h('span', { className: 'navbar-toggler-icon' })),
        { 'data-bs-toggle': 'collapse', 'data-bs-target': '#navbar-menu', 'aria-controls': 'navbar-menu', 'aria-expanded': 'false', 'aria-label': t('Toggle primary navigation') }),
      h('div', { className: 'navbar-brand navbar-brand-autodark fs-4 pe-0 pe-md-3' },
        h('a', { href: `#${defaultPageId}`, className: 'd-flex align-items-center gap-2', ariaLabel: t('Overview') },
          h('span', { className: 'avatar avatar-sm bg-primary text-white' }, icon('router', 20)),
          h('div', { className: 'lh-sm' }, hostname, model))),
      h('div', { className: 'navbar-nav flex-row order-md-last align-items-center' },
        h('div', { className: 'd-none d-md-flex align-items-center column-gap-4 me-4 text-nowrap' },
          readout('clock', uptime, 'How long the router has been running', 'd-none d-lg-inline-flex'),
          readout('activity', load, 'Load average over 1, 5 and 15 minutes, as uptime shows it', 'd-none d-lg-inline-flex'),
          h('span', { className: 'd-inline-flex align-items-center' },
            readout('clock-history', stamp, 'When this page last read the router'),
            stampCue)),
        h('div', { className: 'd-flex align-items-center gap-2 me-3' }, refreshBtn, pauseSlot, intervalWrap),
        h('div', { className: 'd-none d-md-flex' },
          h('div', { className: 'nav-item' },
            themeLink('dark', t('Enable dark mode'), 'moon', 'hide-theme-dark'),
            themeLink('light', t('Enable light mode'), 'sun', 'hide-theme-light'))),
        // Always shown, also on a phone: it is where the unsaved edits are saved or discarded.
        h('div', { className: 'd-flex me-3' }, bell),
        user)));

  const menuNav = withAttrs(h('nav', {}, buildMenuBar(menu, links)), { 'aria-label': t('Primary'), 'data-bs-toggle': 'nav-overflow' });
  menuNav.className = 'nav-overflow';
  const menuRow = h('header', { className: 'fl-menu navbar-expand-md d-print-none' },
    h('div', { className: 'collapse navbar-collapse', id: 'navbar-menu' },
      h('div', { className: 'navbar' }, h('div', { className: 'container-fluid' }, menuNav))));

  const pretitle = h('div', { className: 'page-pretitle' });
  const title = h('h2', { className: 'page-title' });
  const actions = h('div', { className: 'btn-list' });
  // Beside the title: the tab strip of the page (and a control that switches the view), which stay where they are from tab to tab.
  // On a phone the controls beside the tabs wrap onto their own line.
  const views = h('div', { className: 'btn-list flex-sm-nowrap align-items-center' });
  // Navigation, page header and active review/error banners stay pinned on tall screens; stat cards (.fl-summary) sit above
  // the page's cards inside main#content so they scroll naturally and leave more vertical room for tables and diagrams.
  const banner = h('div', { className: 'fl-banner pb-2' });
  const pollError = h('div', { className: 'pb-2' });
  const summary = h('div', { className: 'container-fluid pt-1 pb-2' });
  const results = h('div', { id: 'page-content', className: 'row row-cards' });

  const root = h('div', { className: 'page' },
    h('div', { className: 'fl-pin' },
      topRow, menuRow,
      h('div', { className: 'page-header d-print-none pt-3 pb-3' }, h('div', { className: 'container-fluid' },
        h('div', { className: 'row g-2 align-items-center' },
          h('div', { className: 'col-auto' }, pretitle, title),
          h('div', { className: 'col-auto d-print-none ms-md-4' }, views),
          h('div', { className: 'col-auto ms-auto d-print-none' }, actions)))),
      h('div', { className: 'container-fluid pinned' }, pollError, banner)),
    h('div', { className: 'page-wrapper' },
      h('main', { id: 'content', className: 'd-flex flex-column flex-fill' },
        summary,
        h('div', { className: 'page-body' }, h('div', { className: 'container-fluid' }, results)))));
  byId('app').replaceChildren(root);

  // The menu is built after the page loaded, so Tabler's own start-up has not seen it: the overflow handling is started here.
  const overflow = globalThis.tabler?.NavOverflow?.getOrCreateInstance(menuNav);

  return {
    root, pauseSlot, pretitle, actions, views, banner, pollError, summary, results, stamp,
    // When the page was last read, for the stale cue.
    setUpdatedAt: ts => { lastUpdatedAt = ts; syncStale(); },
    syncStale,
    // Spins the Refresh icon and prevents double-clicks while a manual reload is in flight.
    setRefreshing: busy => {
      refreshBtn.disabled = Boolean(busy);
      refreshIcon?.classList?.toggle('icon-rotate', Boolean(busy));
    },
    // The active page's auto-refresh period, shown beside Pause (disables Pause when Off; dims the label only when paused).
    setRefreshInterval: (pageMs, paused = false) => {
      const override = getRefreshOverride();
      const eff = effectiveInterval(pageMs, override);
      lastEffMs = eff;
      lastPaused = Boolean(paused);
      const pauseBtn = pauseSlot.querySelector?.('.cmd-pause');
      if (eff == null) {
        intervalWrap.hidden = true;
        mobileIntervalHost.hidden = true;
        if (pauseBtn) pauseBtn.disabled = false;
        syncStale();
        return;
      }
      intervalWrap.hidden = false;
      mobileIntervalHost.hidden = false;
      const off = eff === 0;
      if (pauseBtn) pauseBtn.disabled = off;
      const label = off ? t('Off') : fmtInterval(eff);
      intervalLabel.textContent = label;
      intervalLabel.classList.toggle('opacity-50', Boolean(paused) && !off);
      intervalLabel.classList.toggle('text-decoration-line-through', Boolean(paused) && !off);
      intervalBtn.classList.toggle('text-primary', override !== null && !off);
      intervalBtn.title = off
        ? t('Auto-refresh off (page default: {interval})', { interval: fmtInterval(pageMs) })
        : paused
          ? t('Auto-refresh paused (normally every {interval})', { interval: label })
          : override !== null
            ? t('Auto-refresh override: every {interval} (page default: {def})', { interval: label, def: fmtInterval(pageMs) })
            : t('Auto-refresh interval for this page: every {interval}', { interval: label });
      renderIntervalMenu(pageMs, override);
      syncStale();
    },
    // Router identity in the brand block, and the signed-in account in the user menu.
    setBoard: b => {
      hostname.textContent = b?.hostname ?? 'OpenWrt';
      model.textContent = b?.model ?? '';
      if (typeof document !== 'undefined') document.title = title.textContent ? `${title.textContent} · ${hostname.textContent}` : hostname.textContent;
    },
    // The title of the page, in the header and in the browser tab.
    setPageTitle: label => {
      title.textContent = label;
      if (typeof document !== 'undefined') document.title = label ? `${label} · ${hostname.textContent}` : hostname.textContent;
    },
    // Unsaved edits on any visited page, for the warning before the tab is closed.
    hasUnsaved: () => bellState.editors.some(e => e.pendingState.count > 0) || bellState.drafts.size > 0,
    // The route the bell attributes the page's drafts to.
    setRoute: (id, label) => {
      bellState.routeId = id;
      bellState.routeLabel = label;
      // The page shows its own outcome.
      if (bellState.apply?.result && bellState.apply.routeId === id) bellState.apply = null;
    },
    // A save started (`until`: when the router would revert it, or null) or ended (`result`), from core/editpage.js.
    onApply: ({ id, until, result, done }) => {
      if (!done) {
        bellState.apply = { id, routeId: bellState.routeId, label: bellState.routeLabel, until, result: null };
        clearInterval(applyTimer);
        applyTimer = setInterval(paintBell, 1000);
      } else {
        if (bellState.apply?.id !== id) return;
        clearInterval(applyTimer);
        // Saved: the draft kept from that page is gone.
        if (result?.kind === 'ok') bellState.drafts.delete(id);
        bellState.apply = result && bellState.apply.routeId !== bellState.routeId ? { ...bellState.apply, result } : null;
      }
      paintBell();
    },
    // Forgets the drafts and saves remembered from other pages (on sign-out and session expiry).
    clearDrafts: () => { clearInterval(applyTimer); bellState.drafts.clear(); bellState.apply = null; },
    setUser: () => { userName.textContent = sessionUser() ?? 'root'; userRole.textContent = can('uci', 'set') ? t('Administrator') : t('Read-only'); },
    // Uptime and load, and the pending-changes bell.
    setStatus: ({ info, pending }) => {
      if (info && Number.isFinite(info.uptime)) {
        uptime.textContent = `${t('Up')} ${fmtDur(info.uptime)}`;
        load.textContent = info.load?.length ? `${t('Load')} ${fmtLoad(info.load)}` : '';
      }
      if (pending != null) { bellState.staged = pending; paintBell(); }
    },
    // The editors of the open page (their review banners): their pending edits go into the bell, and the bell follows them.
    setEditors: (nodes, { preserve = false } = {}) => {
      for (const e of bellState.editors) e.removeEventListener('flab:pending', paintBell);
      bellState.editors = nodes;
      for (const e of nodes) e.addEventListener('flab:pending', paintBell);
      draftHost.replaceChildren(...nodes.map(e => e.pendingBox));
      if (!preserve) paintBell();
    },
    // Marks the open page in the menu and closes the menu that a narrow screen opened.
    markActive: id => {
      for (const l of links) l.mark(false);
      for (const l of links) if (l.id === id) l.mark(true);
      menuRow.firstElementChild.classList.remove('show');
      overflow?.update?.();
    },
  };
}

// The shell, built the first time, again when the sign-in screen has replaced it, and again when the installed modules turned out to be
// other than the ones its menu was built from (module discovery failed on the first route and worked on a later one).
function ensureShell() {
  if (!shell || !shell.root.isConnected || shell.builtFor !== pages) shell = { ...buildShell(buildMenu(pages)), builtFor: pages };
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

// What goes into the page body: each node of a page in a full-width column of the card row.
const columns = nodes => nodes.map(node => h('div', { className: 'col-12' }, node));

// Where `el` sits under `root`, as child indexes (a redrawn page has its new node at the same place), and the node there.
function pathOf(root, el) {
  const path = [];
  for (; el && el !== root; el = el.parentElement) path.unshift([...el.parentElement.children].indexOf(el));
  return path;
}
const atPath = (root, path) => path.reduce((el, i) => el?.children[i], root);
//#endregion

// Per-route scroll positions so returning to a page via browser Back restores where the user was.
const scrollByRoute = new Map();
let activeRoute = null;

// Stops the open page: its poll timer and its page-owned timers, and forgets its refresh hooks.
function stopPage() {
  clearInterval(timer);
  leavePage?.();
  leavePage = null;
  refresh = null;
  reloadNow = null;
  reschedule = null;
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
  let restoredScroll = false;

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
  disposeWidgets(ui.actions);
  disposeWidgets(ui.views);
  disposeWidgets(ui.summary);
  disposeWidgets(ui.results);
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
  const page = module.default;
  // The period of the page in ms (a page may compute it), or null when it does not refresh by itself.
  const pageInterval = () => {
    const ms = typeof page.interval === 'function' ? page.interval() : page.interval;
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  };
  const syncIntervalBadge = () => ui.setRefreshInterval(pageInterval(), Boolean(page.isPaused?.()));
  let data = null;

  const ctl = page.controls ? page.controls({ rerender, reload: () => load() }) : { nodes: [] };
  syncIntervalBadge();
  // Reflect manual Pause clicks and form-focus pauses immediately on the interval badge.
  ui.pauseSlot.addEventListener?.('flab:pause', syncIntervalBadge);
  results.addEventListener?.('focusin', syncIntervalBadge);
  results.addEventListener?.('focusout', syncIntervalBadge);
  leavePage = () => {
    ui.pauseSlot.removeEventListener?.('flab:pause', syncIntervalBadge);
    results.removeEventListener?.('focusin', syncIntervalBadge);
    results.removeEventListener?.('focusout', syncIntervalBadge);
    ui.setRefreshing(false);
    page.teardown?.();
  };
  // Pause belongs to the top row (the Refresh there is the shell's own, and a page's `onRefresh` hook runs with it). The review
  // banner of an editing page (set-bar) is not a control: its errors and outcome go to their own sticky slot above the page, and its pending edits to the bell.
  const isPause = node => node?.classList?.contains('cmd-pause');
  const isBanner = node => node?.classList?.contains('set-bar');
  const pauses = ctl.nodes.filter(isPause);
  ui.pauseSlot.replaceChildren(...pauses);
  ui.pauseSlot.hidden = !pauses.length;
  syncIntervalBadge();
  ui.banner.replaceChildren(...ctl.nodes.filter(isBanner));
  ui.setEditors(ctl.nodes.filter(isBanner));
  // The page's views (its first tabsControl) and a control that switches what the page shows (cmd-view) sit beside the title and stay there from tab to tab; the controls
  // that change with the tab (filters, selectors, a second choice of views) are at the right.
  const controls = ctl.nodes.filter(node => !isPause(node) && !isBanner(node));
  const firstView = controls.find(node => node?.classList?.contains('cmd-view'));
  // A control marked `cmd-left` (the Asterisk reload buttons) follows the view control beside the title.
  const isLeft = node => node === firstView || node?.classList?.contains('cmd-left');
  const firstViewNodes = firstView ? [firstView.viewTabs, firstView].filter(Boolean) : [];
  ui.views.replaceChildren(...firstViewNodes, ...controls.filter(node => node !== firstView && isLeft(node)));
  ui.actions.replaceChildren(...controls.filter(node => !isLeft(node)));
  // The stat cards (statCards() of core/ui.js, marked fl-summary) a page returns from view() are placed above the page's cards.
  const drawSummaries = (summaries = []) => { disposeWidgets(ui.summary); ui.summary.replaceChildren(...summaries); ui.summary.hidden = !summaries.length; };
  let started = false;
  let scheduledMs = null;
  // Starts or updates the polling timer to match the page's effective interval (page default or browser override).
  const schedule = () => {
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
  reschedule = schedule;
  // Redraws the page from the last data without polling; controls call it so filter changes apply instantly.
  function rerender() {
    if (!current() || !data) return;
    schedule();
    // The redraw replaces every node, so what the user was doing is carried over to the new nodes at the same place: the focused
    // field (and the caret in it: a filter box keeps working while typing) and how far tables and lists were scrolled.
    const active = document.activeElement;
    const selection = active && typeof active.selectionStart === 'number'
      ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
      : null;
    const activePath = results.contains?.(active) ? pathOf(results, active) : null;
    const scrolled = [...(results.querySelectorAll?.('*') ?? [])].filter(el => el.scrollTop || el.scrollLeft)
      .map(el => ({ path: pathOf(results, el), top: el.scrollTop, left: el.scrollLeft }));
    const nodes = [page.view(data, rerender)].flat(Infinity).filter(Boolean);
    const summaries = nodes.filter(node => node?.classList?.contains('fl-summary'));
    drawSummaries(summaries);
    disposeWidgets(results);
    results.replaceChildren(...columns(nodes.filter(node => !node?.classList?.contains('fl-summary'))));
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
    if (!restoredScroll) {
      restoredScroll = true;
      if (typeof window !== 'undefined' && typeof requestAnimationFrame === 'function') {
        const savedY = scrollByRoute.get(entry.id) ?? 0;
        requestAnimationFrame(() => window.scrollTo({ top: savedY, behavior: 'instant' }));
      }
    }
  }

  // Polls the page once and redraws it. A failed poll shows the error in place of the content; an expired session
  // returns to the login form. Only the newest request counts: an older reply that arrives late (a slow router, an
  // explicit refresh during a poll) is dropped, as is any reply for a page that was left meanwhile. A reply to a
  // timer poll is also dropped when the page became paused while it was on its way (the user clicked into a form,
  // started an edit or pressed Pause): redrawing then would rebuild the form under the user and take the focus away.
  // The next poll after the page is unpaused refreshes it; an explicit reload (a save, Refresh) is always applied.
  let requests = 0;
  // Whether a request is running; a poll is not started on top of one.
  let loading = false;
  // One poll cycle: fetches the page data and redraws, unless a newer request or a navigation superseded it.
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
      updateStatus();
    } catch (e) {
      if (!current() || n !== requests) return;
      if (e instanceof AuthError) return expire();
      if (polled && page.isPaused?.()) return;
      // On a transient refresh failure when we already have rendered data, preserve the last-good page and show a retry banner.
      if (data != null) {
        ui.pollError.replaceChildren(alert('warning', 'exclamation-triangle', null,
          t('Could not refresh data; showing the last reading. {msg}', { msg: e.message }),
          button('Retry', 'arrow-clockwise', () => reloadNow?.(), 'btn-warning')));
        return;
      }
      drawSummaries();
      disposeWidgets(results);
      results.replaceChildren(...columns([card(null, h('div', { className: 'card-body text-danger d-flex flex-wrap align-items-center justify-content-between gap-2', role: 'alert' },
        h('span', {}, e.message), button('Retry', 'arrow-clockwise', () => reloadNow?.(), 'btn-outline-secondary')))]));
    } finally {
      if (n === requests) {
        loading = false;
        if (!polled) ui.setRefreshing(false);
      }
    }
  }
  reloadNow = () => { page.onRefresh?.(); return load(); };

  await load();
  if (!current()) return;
  // Pages may suspend polling (Pause button) without stopping the timer. A poll is also skipped while the previous
  // one is still running and while the tab is in the background; the tab refreshes as soon as it is shown again.
  const due = () => !loading && !document.hidden && !page.isPaused?.();
  started = true;
  schedule();
  // The tab came back to the foreground (see start()): poll at once rather than wait for the next tick, unless auto-refresh is off, a poll is running or the page is paused.
  refresh = () => { if (effectiveInterval(pageInterval()) && !loading && !page.isPaused?.()) load(true); };
}

// Stops polling, drops the stored session and returns to the login form with an explanation. Bumping routeNo makes every route and
// request still in flight give up instead of drawing over the sign-in screen.
function expire() {
  ++routeNo;
  stopPage();
  shell?.clearDrafts?.();
  disposeWidgets(shell?.root);
  clearSession();
  hideNotice();
  showLogin(route, t('Session expired'));
}

// Ends the session on the router, then shows the login form (with `message` when the sign-out was not the user's
// own choice or the router could not be told to end the session).
async function signOut(message) {
  const mine = ++routeNo;
  stopPage();
  shell?.clearDrafts?.();
  disposeWidgets(shell?.root);
  hideNotice();
  const { destroyed, idleLeftS } = await logout();
  if (mine !== routeNo) return;
  showLogin(route, typeof message === 'string' ? message : destroyed ? undefined
    : t('Signed out in this browser, but the router could not be reached to end the session. It ends by itself after about {minutes} minutes without activity.', { minutes: Math.max(1, Math.ceil(idleLeftS / 60)) }));
}

// The session notice: a fixed bar outside the page (so a redraw of the page does not touch it). A session that is only
// close to its idle limit offers "Stay signed in", which makes a cheap call; one that nears its maximum age cannot
// be extended, so the user is told to finish.
let notice = null;
// Removes the session notice, if shown.
function hideNotice() { notice?.remove(); notice = null; }
// Shows the notice for `info` (from sessionNotice), or updates the text of the one already up.
function showNotice(info) {
  const text = info.kind === 'age'
    ? t('This session reaches its maximum age in {seconds} s. Finish your work; you will have to sign in again.', { seconds: info.seconds })
    : t('You will be signed out in {seconds} s because of inactivity.', { seconds: info.seconds });
  if (!notice) {
    notice = h('div', { className: 'alert alert-warning position-fixed bottom-0 start-50 translate-middle-x z-3 mb-3 d-flex align-items-center gap-3 session-notice', style: 'max-width: calc(100vw - 2rem)', role: 'alert' });
    document.body.append(notice);
  }
  notice.replaceChildren(h('span', {}, text), info.kind === 'idle' ? button('Stay signed in', null, stayAlive, 'btn-warning') : null);
}

// Any call restarts rpcd's idle countdown.
async function stayAlive() {
  try {
    await ubus('system', 'board');
  } catch (e) {
    if (e instanceof AuthError) return expire();
  }
  checkSession();
}

// Runs every few seconds: ends a session that reached its maximum age, otherwise shows or hides the notice and updates stale-data cue.
function checkSession() {
  shell?.syncStale?.();
  const status = sessionStatus();
  if (status?.ageLeftS === 0) { hideNotice(); signOut(t('Session ended: it reached its maximum age.')); return; }
  const info = sessionNotice(status);
  if (info) showNotice(info); else hideNotice();
}

// Compact cheat sheet of shell keyboard shortcuts, opened by `?` or from the user menu.
function openShortcutsDialog() {
  if (document.querySelector?.('dialog[open]')) return;
  const rows = [
    ['r', t('Refresh the current page immediately')],
    ['p', t('Pause or resume auto-refresh')],
    ['/', t('Focus the filter box on the page')],
    ['Esc', t('Close the open side panel or dialog')],
    ['?', t('Show this keyboard shortcuts list')],
  ];
  const dialog = openDialog({
    title: t('Keyboard shortcuts'),
    body: h('dl', { className: 'row g-2 mb-0' }, rows.flatMap(([key, desc]) => [
      h('dt', { className: 'col-3' }, h('kbd', {}, key)),
      h('dd', { className: 'col-9 mb-0 text-secondary' }, desc),
    ])),
    footer: button('Close', null, () => dialog.close(), 'btn-primary'),
  });
}

// Shell keyboard shortcuts when not typing in an input or inside an open dialog: `r` refreshes, `p` toggles Pause, `/` focuses the page filter, `?` opens shortcuts.
function onShortcut(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || !hasSession()) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
  if (document.querySelector?.('dialog[open]')) return;
  if (e.key === 'r') {
    e.preventDefault();
    reloadNow?.();
  } else if (e.key === 'p') {
    const btn = shell?.pauseSlot?.querySelector?.('.cmd-pause');
    if (btn && !btn.disabled && !shell.pauseSlot.hidden) { e.preventDefault(); btn.click(); }
  } else if (e.key === '/') {
    const input = [...(document.querySelectorAll?.('input[type="search"]') ?? [])]
      .find(el => !el.disabled && !el.hidden && el.offsetParent !== null);
    if (input) { e.preventDefault(); input.focus(); input.select?.(); }
  } else if (e.key === '?') {
    e.preventDefault();
    openShortcutsDialog();
  }
}

// Entry point: loads the active locale catalog, picks the default page, routes on hash changes, refreshes the open page when the tab comes back to
// the foreground, warns before closing the tab with unsaved edits, and renders the current page.
export function start() {
  if (!location.hash) history.replaceState(history.state, '', `#${defaultPageId}`);
  addEventListener('hashchange', route);
  addEventListener('beforeunload', e => {
    if (shell?.hasUnsaved?.()) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh?.(); checkSession(); } });
  document.addEventListener('keydown', onShortcut);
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
