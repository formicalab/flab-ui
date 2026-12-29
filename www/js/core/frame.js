// The frame around every page, built the way Tabler documents a horizontal layout (https://docs.tabler.io/ui/layout/page-layouts, navbars,
// page-headers), and drawn once: a route only fills its slots (core/app.js).
//   #app > .page > .fl-pin       everything above the cards, pinned as one block on a roomy screen (css/app.css)
//          > header.navbar       the top row: router identity, uptime and load, the time of the last refresh, Pause and Refresh (core/refreshbar.js),
//                                the theme switch, the bell with the pending configuration changes (core/bell.js), and the user menu
//          > header.fl-menu      the menu row: the pages grouped in drop-downs (core pages/index.js buildMenu), kept on one line by nav-overflow
//          > .page-header        the page title (with its group above it), the view selector beside it and the page's other controls at the right
//          > .pinned             the review banner (.fl-banner) of an editing page, then the stat cards of the page (.fl-summary)
//        > .page-wrapper > main#content > .page-body > #page-content   the page's cards, one full-width column each
// Why .fl-pin: on a tall screen (md and up, at least 900px high) the whole block sticks, so the title, the controls and the errors of a form stay in
// sight. On a smaller screen it would cover too much of the page: .fl-pin then dissolves, only the top row sticks (data-bs-navbar="sticky" on <html>)
// and the review banner sticks by itself right under it. A pinned part with nothing visible in it takes no room (css/app.css).
import { h, byId, withAttrs } from './dom.js';
import { icon } from './icons.js';
import { can, sessionUser } from './ubus.js';
import { createBell } from './bell.js';
import { createRefreshBar } from './refreshbar.js';
import { fmtDur, fmtLoad } from './format.js';
import { getLocale, getLocales, t } from './i18n.js';
import { setTheme } from './theme.js';

// A menu bar link's content: the icon and the title.
const navContent = (iconName, label) => [
  h('span', { className: 'nav-link-icon' }, icon(iconName, 20)),
  h('span', { className: 'nav-link-title' }, label)];

const setCurrent = (link, on) => { if (on) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); };

// The menu: a group with one page is a link, a group with several is a drop-down. Returns the <ul>, and fills `links` with what shows
// each page as the open one.
function buildMenuBar(menu, links) {
  const items = menu.map(group => {
    if (group.items.length === 1 && !group.dropdown) {
      const [page] = group.items;
      const a = h('a', { className: 'nav-link', href: `#${page.id}` }, navContent(page.icon, t(page.label)));
      const li = h('li', { className: 'nav-item' }, a);
      links.push({ id: page.id, mark: on => { li.classList.toggle('active', on); setCurrent(a, on); } });
      return li;
    }
    const toggle = withAttrs(h('a', { className: 'nav-link dropdown-toggle', href: '#', role: 'button' }, navContent(group.icon, t(group.name))),
      { 'data-bs-toggle': 'dropdown', 'data-bs-auto-close': 'outside', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
    const li = h('li', { className: 'nav-item dropdown' }, toggle);
    const entries = group.items.map(page => {
      const a = h('a', { className: 'dropdown-item', href: `#${page.id}` }, icon(page.icon, 20, 'dropdown-item-icon'), t(page.label));
      links.push({ id: page.id, mark: on => { a.classList.toggle('active', on); setCurrent(a, on); li.classList.toggle('active', on); } });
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

// The user menu: the theme (on narrow screens), the refresh period (the same), the language, the shortcuts and sign-out.
function userMenu({ mobileHost, userName, userRole, onLocale, onShortcuts, onSignOut }) {
  const mobileThemeItem = (mode, label, iconName, hide) => h('button', {
    type: 'button', className: `dropdown-item d-md-none ${hide}`, onclick: () => setTheme(mode),
  }, icon(iconName, 20, 'dropdown-item-icon'), label);
  const locales = getLocales();
  return h('div', { className: 'nav-item dropdown' },
    withAttrs(h('a', { className: 'nav-link d-flex align-items-center lh-1 text-reset p-0', href: '#', title: t('Open user menu') },
      h('span', { className: 'avatar avatar-sm' }, icon('person', 20)),
      h('div', { className: 'd-none d-xl-block ps-2' }, userName, userRole),
      icon('chevron-down', 14, 'ms-1 text-secondary')),
      { 'data-bs-toggle': 'dropdown', 'aria-label': t('Open user menu') }),
    h('div', { className: 'dropdown-menu dropdown-menu-end dropdown-menu-arrow' },
      mobileThemeItem('dark', t('Enable dark mode'), 'moon', 'hide-theme-dark'),
      mobileThemeItem('light', t('Enable light mode'), 'sun', 'hide-theme-light'),
      h('div', { className: 'dropdown-divider d-md-none' }),
      mobileHost,
      locales.length > 1 ? [
        h('span', { className: 'dropdown-header' }, t('Language')),
        ...locales.map(loc => {
          const active = loc.id === getLocale();
          return h('button', {
            type: 'button',
            className: `dropdown-item d-flex align-items-center justify-content-between gap-3${active ? ' active' : ''}`,
            onclick: () => { if (!active) onLocale(loc.id); },
          }, loc.label, active ? icon('check2', 14, 'icon-inline') : null);
        }),
        h('div', { className: 'dropdown-divider' }),
      ] : null,
      h('button', { type: 'button', className: 'dropdown-item', onclick: onShortcuts }, icon('info-circle', 20, 'dropdown-item-icon'), t('Keyboard shortcuts')),
      h('button', { type: 'button', className: 'dropdown-item', onclick: onSignOut }, icon('box-arrow-right', 20, 'dropdown-item-icon'), t('Sign out'))));
}

// Builds the frame for `menu` into #app. `home` is the route of the brand link; onRefresh, onInterval, onLocale, onShortcuts and onSignOut are
// what its controls do.
export function buildFrame(menu, { home, onRefresh, onInterval, onLocale, onShortcuts, onSignOut }) {
  const links = [];
  const uptime = h('span', { className: 'num' }, '–');
  const load = h('span', { className: 'num' });
  const bell = createBell();
  const bar = createRefreshBar({ onRefresh, onInterval });
  // One readout of the top row: an icon and its value, all in the same size and color; the row spaces them apart.
  const readout = (iconName, value, title, cls = 'd-inline-flex') => h('span', { className: `${cls} align-items-center gap-2 text-nowrap`, title: t(title) }, icon(iconName, 16, 'icon-inline text-secondary'), value);
  const hostname = h('div', { className: 'fw-semibold' }, 'OpenWrt');
  const model = h('div', { className: 'text-secondary small' });
  const userName = h('div', {}, 'root');
  const userRole = h('div', { className: 'mt-1 small text-secondary' }, t('Administrator'));
  const user = userMenu({ mobileHost: bar.mobileHost, userName, userRole, onLocale, onShortcuts, onSignOut });

  const topRow = h('header', { className: 'navbar navbar-expand-md d-print-none' },
    h('div', { className: 'container-fluid' },
      withAttrs(h('button', { type: 'button', className: 'navbar-toggler' }, h('span', { className: 'navbar-toggler-icon' })),
        { 'data-bs-toggle': 'collapse', 'data-bs-target': '#navbar-menu', 'aria-controls': 'navbar-menu', 'aria-expanded': 'false', 'aria-label': t('Toggle primary navigation') }),
      h('div', { className: 'navbar-brand navbar-brand-autodark fs-4 pe-0 pe-md-3' },
        h('a', { href: `#${home}`, className: 'd-flex align-items-center gap-2', ariaLabel: t('Overview') },
          h('span', { className: 'avatar avatar-sm bg-primary text-white' }, icon('router', 20)),
          h('div', { className: 'lh-sm' }, hostname, model))),
      h('div', { className: 'navbar-nav flex-row order-md-last align-items-center' },
        h('div', { className: 'd-none d-md-flex align-items-center column-gap-4 me-4 text-nowrap' },
          readout('clock', uptime, 'How long the router has been running', 'd-none d-lg-inline-flex'),
          readout('activity', load, 'Load average over 1, 5 and 15 minutes, as uptime shows it', 'd-none d-lg-inline-flex'),
          h('span', { className: 'd-inline-flex align-items-center' },
            readout('clock-history', bar.stamp, 'When this page last read the router'),
            bar.cue)),
        h('div', { className: 'd-flex align-items-center gap-2 me-3' }, bar.refreshBtn, bar.pauseSlot, bar.intervalWrap),
        h('div', { className: 'd-none d-md-flex' },
          h('div', { className: 'nav-item' },
            themeLink('dark', t('Enable dark mode'), 'moon', 'hide-theme-dark'),
            themeLink('light', t('Enable light mode'), 'sun', 'hide-theme-light'))),
        // Always shown, also on a phone: it is where the unsaved edits are saved or discarded.
        h('div', { className: 'd-flex me-3' }, bell.node),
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
    root, pretitle, actions, views, banner, pollError, summary, results,
    pauseSlot: bar.pauseSlot, stamp: bar.stamp, syncStale: bar.syncStale, setUpdatedAt: bar.setUpdatedAt,
    setRefreshing: bar.setRefreshing, setRefreshInterval: bar.setRefreshInterval,
    hasUnsaved: bell.hasUnsaved, setRoute: bell.setRoute, onApply: bell.onApply, clearDrafts: bell.clearDrafts, setEditors: bell.setEditors,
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
    setUser: () => { userName.textContent = sessionUser() ?? 'root'; userRole.textContent = can('uci', 'set') ? t('Administrator') : t('Read-only'); },
    // Uptime and load, and the pending-changes bell.
    setStatus: ({ info, pending }) => {
      if (info && Number.isFinite(info.uptime)) {
        uptime.textContent = `${t('Up')} ${fmtDur(info.uptime)}`;
        load.textContent = info.load?.length ? `${t('Load')} ${fmtLoad(info.load)}` : '';
      }
      if (pending != null) bell.setStaged(pending);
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
