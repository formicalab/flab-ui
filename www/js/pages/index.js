// Page registry: which pages exist, the menu they are grouped into, and the deep links into other modules. Exports basePages, installedPages(),
// aliases, buildMenu(), groupName(), installed() and openPage()/openTool(); the shell (core/app.js) and pages use them. This module
// imports no page: a page's code is fetched only when its route is first opened (the entry's `resolve`).
//
// Where the pages come from: Overview and System settings are `basePages` below and always exist. Every other page belongs to an installable
// module, which describes its pages in www/modules/<module>.json; the shell reads the installed ones (flab.system modules) and installedPages()
// validates them. The menu is ordered by group (`menuGroups`), then by each entry's `order`; Overview, the first of `basePages`, is the
// page that opens when the URL has no route.
//
// To add a module:
//   1. Create js/pages/<name>/index.js that default-exports a page object (below).
//   2. Describe it in www/modules/<name>.json: its `entries` (below) and its `package` (tools/feed-makefile.mjs).
//   3. If it needs server-side data that rpcd's own objects (uci, system, service, ...) do not give, add
//      rpcd/ucode/flab.<name>.uc with rpcd/acl.d/flab-<name>.json and name it in the manifest's `package.plugins`.
//
// A page object (the default export of its module) holds only behavior; its navigation metadata is the registry
// entry below or in a module manifest, so the two can never disagree.
//
// Registry entry (basePages, or a manifest entry; id, label, icon and the module are required):
//   id        route name, used as the URL hash (#id)
//   label     navigation and command-bar text
//   title?    page title override
//   icon      icon name from core/icons.js
//   module    (manifest entries) "./<name>/index.js", the page module
//   group     the menu group: Network, Security, Apps, System (or another, placed after them); without one, More
//   order     position in the group; a number, unique within the group
//   nav       'hidden' keeps a route without a link
//   navId?    the entry whose link is highlighted for a hidden route
//   tab?      (manifest entries) a tab of the page module to open: the module's openTab(tab) is called on activation
// A page module that accepts deep links exports receive(request) (openPage(id, request)).
//
// Page object (interval, load and view are required; the rest is optional). The shell calls them in this order for a route: controls(), then
// load() and view(), then load() again every `interval`:
//   interval  auto-refresh period in ms, or a function that returns it (read again before each poll, for a page whose views poll at different rates)
//   load()    async; returns the page data (usually one ubus call)
//   view(data, rerender)  returns an array of nodes, one card (or section layout) each; stat cards (statCards() of core/ui.js) in it are moved to the
//             pinned block above the cards; rerender() redraws from cached data
//   controls({ rerender, reload })  returns { nodes, update?(data) } for persistent command-bar controls; update(data) runs after each load. The shell
//             sorts the nodes by class (see core/app.js): `cmd-pause` (pauseControl) to the top row, `set-bar` (the review banner of an editing page)
//             to the banner slot and the bell, `cmd-view` (tabsControl) and `cmd-left` beside the title, the others to the right of it
//   isPaused()  return true to suspend auto-refresh (also while a redraw would rebuild a form or a panel the user is working in)
//   onRefresh()  called when the user presses the shell's Refresh button, before the page is loaded again (a page that reuses an answer for a while drops it here)
//   teardown()  called when the user leaves the route or signs out, so page-owned timers stop at once
// Deep-link requests waiting for their target page, by route id, and the ids of the installed module pages.
const pending = new Map();
let installedIds = new Set();

// Whether a module page is installed, to offer links into it.
export const installed = id => installedIds.has(id);

// Goes to a module page and hands it `request` once it is shown (the page module's receive(request)); false when the module
// is not installed. Importing this from another page does not fetch the target page's code.
export function openPage(id, request) {
  if (!installedIds.has(id)) return false;
  pending.set(id, request);
  location.hash = `#${id}`;
  return true;
}

// Opens a Toolbox tool for `host`; `options` are passed to the Toolbox's openTool.
export const openTool = (tool, host, options) => openPage('toolbox', { tool, host, options });

// What the shell calls once a page is imported and still the current one: opens the entry's tab and hands over a waiting request.
const activation = entry => module => {
  if (entry.tab) module.openTab?.(entry.tab);
  if (!pending.has(entry.id)) return;
  const request = pending.get(entry.id);
  pending.delete(entry.id);
  module.receive?.(request);
};

// Keep this module free of page imports, so that pages can import it without pulling in other pages. Native ES modules cache
// successful imports and preserve each page's state on return.
export const basePages = [
  { id: 'overview', label: 'Overview', icon: 'layout-dashboard', resolve: () => import('./overview/index.js') },
  { id: 'settings', label: 'System settings', icon: 'gear', group: 'System', order: 10, resolve: () => import('./settings/index.js') },
];

// The menu groups, in menu order; which group a page is in and where in it, the page says itself (`group`, `order`). A group
// with one installed page is a plain link, a group with several is a drop-down (`dropdown: true` makes it one whatever the
// count, for a group that is a home for more to come, like Apps).
const menuGroups = [
  { name: 'Network', icon: 'network' },
  { name: 'Security', icon: 'shield-lock' },
  { name: 'Apps', icon: 'grid-3x3-gap', dropdown: true },
  { name: 'System', icon: 'gear' },
];

// The place of a group in the menu: the table's groups, then other groups a manifest names, then More.
function groupRank(name) {
  const i = menuGroups.findIndex(g => g.name === name);
  return i >= 0 ? i : name === 'More' ? menuGroups.length + 1 : menuGroups.length;
}
const groupOf = page => page.group ?? 'More';

// Builds the registry from the validated installed-module manifests, in menu order, Overview first. A module controls its own
// feature directories and backend ACL/plugin, while the base package always keeps Overview and System settings available.
export function installedPages(manifests = []) {
  const [overview, ...base] = basePages;
  const ids = new Set(basePages.map(p => p.id));
  const modules = [];
  for (const manifest of manifests) {
    if (!manifest || !Array.isArray(manifest.entries)) continue;
    for (const entry of manifest.entries) {
      if (!entry || typeof entry.id !== 'string' || !/^[a-z0-9-]+$/.test(entry.id)
        || typeof entry.label !== 'string' || typeof entry.icon !== 'string'
        || typeof entry.module !== 'string' || !/^\.\/[a-z0-9-]+\/index\.js$/.test(entry.module)
        || (entry.group != null && typeof entry.group !== 'string')
        || ids.has(entry.id) || !Number.isFinite(entry.order)) continue;
      ids.add(entry.id);
      modules.push({ ...entry, resolve: () => import(entry.module), activate: activation(entry) });
    }
  }
  installedIds = new Set(modules.map(p => p.id));
  return [overview, ...[...base, ...modules].sort((a, b) => groupRank(groupOf(a)) - groupRank(groupOf(b)) || a.order - b.order)];
}

// Routes that were pages once and now open another page: #bridges is part of the Devices and Interfaces board, #wifi and #mesh are part of the Wi-Fi radios page, #uhttpd is a section of System settings.
export const aliases = { bridges: 'interfaces', wifi: 'radios', mesh: 'radios', uhttpd: 'settings' };

// The menu for the registered pages (in the order installedPages gives them): [{ name, icon, dropdown?, items: [page] }],
// Overview first as a group of its own. `hidden` routes have no entry.
export function buildMenu(pages) {
  const [first, ...rest] = pages.filter(p => p.nav !== 'hidden');
  if (!first) return [];
  const groups = new Map();
  for (const page of rest) {
    const name = groupOf(page);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(page);
  }
  return [{ name: first.label, icon: first.icon, items: [first] },
    ...[...groups].map(([name, items]) => {
      const group = menuGroups.find(g => g.name === name);
      return { name, icon: group?.icon ?? 'list-ul', dropdown: Boolean(group?.dropdown), items };
    })];
}

// The group name a page sits under (shown above the page title), or null for the first page.
export function groupName(pages, page) {
  const entry = buildMenu(pages).find(g => g.items.includes(page));
  return entry && entry.items[0] !== pages[0] ? entry.name : null;
}
