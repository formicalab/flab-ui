// Page registry: which pages exist, the menu they are grouped into, and the deep links into other modules. Exports basePages, installedPages(),
// aliases, buildMenu(), groupName(), the *Available() checks and the open*() deep links; the shell (core/app.js) and pages use them. This module
// imports no page: a page's code is fetched only when its route is first opened (the entry's `resolve`).
//
// Where the pages come from: Overview and System settings are `basePages` below and always exist. Every other page belongs to an installable
// module, which describes its pages in www/modules/<module>.json; the shell reads the installed ones (flab.system modules) and installedPages()
// validates them. The order of the menu is the `order` of the entries, with the System settings link last; Overview, the first of `basePages`, is the
// page that opens when the URL has no route.
//
// To add a page:
//   1. Create js/pages/<name>/index.js that default-exports a page object (below).
//   2. Describe it in the entries of a www/modules/*.json manifest (below); its `module` must be "./<name>/index.js".
//   3. If it needs server-side data that rpcd's own objects (uci, system, service, ...) do not give, add
//      rpcd/ucode/flab.<name>.uc; the package installs every file in that folder automatically.
//   4. Put it in a group of `menuGroups` below, or it appears under "More".
//
// A page object (the default export of its module) holds only behavior; its navigation metadata is the registry
// entry below or in a module manifest, so the two can never disagree.
//
// Registry entry (basePages, or a manifest entry; id, label, icon and the module are required):
//   id        route name, used as the URL hash (#id)
//   label     navigation and command-bar text
//   title?    page title override
//   icon      icon name from core/icons.js
//   order     (manifest entries) position in the menu; a number
//   module    (manifest entries) "./<name>/index.js", the page module
//   group?    (manifest entries) the menu group the page sits under, instead of the one `menuGroups` gives it
//   nav       'bottom' places the link after the other pages (System settings); 'hidden' keeps a route without a link
//   navId?    the entry whose link is highlighted for a hidden route
//   tab?      (manifest entries) a tab of the page module to open: the module's openTab(tab) is called on activation
//   activation?  'toolbox': hands a pending openTool request to the page module on activation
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

// Whether links into optional modules can be offered.
export const toolboxAvailable = () => installedIds.has('toolbox');
export const dhcpAvailable = () => installedIds.has('dhcp');
export const interfacesAvailable = () => installedIds.has('interfaces');
export const ipsecAvailable = () => installedIds.has('ipsec');
export const routingAvailable = () => installedIds.has('routing');
export const metricsAvailable = () => installedIds.has('metrics');

// Lightweight deep-link bridges: importing these from another page must not fetch the target page's implementation. Each
// remembers the request, goes to the route and returns false when the module is not installed.
function deepLink(id, request) {
  if (!installedIds.has(id)) return false;
  pending.set(id, request);
  location.hash = `#${id}`;
  return true;
}

// Opens a Toolbox tool for `host`; `options` are passed to the Toolbox's openTool.
export const openTool = (tool, host, options) => deepLink('toolbox', { tool, host, options });
// Shows one IPsec connection.
export const openIpsec = connKey => deepLink('ipsec', connKey);
// Shows one BGP peer on the Routing page.
export const openBgpPeer = peerName => deepLink('routing', peerName);
// Shows one metrics section.
export const openMetric = sectionId => deepLink('metrics', sectionId);

// The activation of a deep-link target: hands the waiting request, once, to the page module. The shell calls it only after
// the page import completes and this navigation is still current.
const activator = (id, apply) => module => {
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  apply(module, request);
};

const activateToolbox = activator('toolbox', (module, { tool, host, options }) => {
  if (options !== undefined) module.openTool(tool, host, options);
  else module.openTool(tool, host);
});
const activateById = new Map([
  ['ipsec', activator('ipsec', (module, key) => module.openConnection?.(key))],
  ['routing', activator('routing', (module, peer) => module.openBgpPeer?.(peer))],
  ['metrics', activator('metrics', (module, id) => module.openMetric?.(id))],
]);

// Keep this module free of page imports, including Toolbox's openTool helper, so that pages can import it without pulling in the Toolbox.
// Native ES modules cache successful imports and preserve each page's state on return.
export const basePages = [
  { id: 'overview', label: 'Overview', icon: 'layout-dashboard', resolve: () => import('./overview/index.js') },
  { id: 'settings', label: 'System settings', icon: 'gear', nav: 'bottom', resolve: () => import('./settings/index.js') },
];

// Builds the registry from validated installed-module manifests. A module controls its own feature directories and
// backend ACL/plugin, while the base package always keeps Overview and System settings available.
export function installedPages(manifests = []) {
  const ids = new Set(basePages.map(p => p.id));
  const installed = [];
  for (const manifest of manifests) {
    if (!manifest || !Array.isArray(manifest.entries)) continue;
    for (const entry of manifest.entries) {
      if (!entry || typeof entry.id !== 'string' || !/^[a-z0-9-]+$/.test(entry.id)
        || typeof entry.label !== 'string' || typeof entry.icon !== 'string'
        || typeof entry.module !== 'string' || !/^\.\/[a-z0-9-]+\/index\.js$/.test(entry.module)
        || ids.has(entry.id) || !Number.isFinite(entry.order)) continue;
      ids.add(entry.id);
      installed.push({
        ...entry,
        resolve: () => import(entry.module),
        activate: entry.activation === 'toolbox' ? activateToolbox
          : activateById.get(entry.id) ?? (entry.tab ? module => module.openTab?.(entry.tab) : undefined),
      });
    }
  }
  installedIds = new Set(installed.map(p => p.id));
  return [
    ...basePages.filter(p => p.nav !== 'bottom'),
    ...installed.sort((a, b) => a.order - b.order),
    ...basePages.filter(p => p.nav === 'bottom'),
  ];
}

// Routes that were pages once and now open another page: #bridges is part of the Devices and Interfaces board, #wifi and #mesh are part of the Wi-Fi radios page, #uhttpd is a section of System settings.
export const aliases = { bridges: 'interfaces', wifi: 'radios', mesh: 'radios', uhttpd: 'settings' };

// The horizontal menu: the group each page sits under, in menu order. A group with one installed page is a plain link, a group with
// several is a drop-down (`dropdown: true` makes it one whatever the count, for a group that is a home for more to come, like Apps), and a
// page that no group lists (a new module) goes under 'More' until it is added here. A manifest entry may name its own group with `group`,
// which wins over this table.
const menuGroups = [
  { name: 'Network', icon: 'network', pages: ['network', 'radios', 'interfaces', 'dhcp', 'dns', 'routing', 'traffic'] },
  { name: 'Security', icon: 'shield-lock', pages: ['firewall', 'ipsec', 'wireguard'] },
  { name: 'Apps', icon: 'grid-3x3-gap', dropdown: true, pages: ['asterisk', 'ups', 'cloudflared', 'squid'] },
  { name: 'System', icon: 'gear', pages: ['settings', 'services', 'metrics', 'toolbox', 'logs'] },
];

// The menu for the registered pages: [{ name, icon, items: [page] }], Overview first as a group of its own. `hidden` routes have no entry.
export function buildMenu(pages) {
  const visible = pages.filter(p => p.nav !== 'hidden');
  // The first page is left out of the groups below: it is a group of its own.
  const groupOf = p => p.group ?? menuGroups.find(g => g.pages.includes(p.id))?.name ?? 'More';
  const order = [...new Set([...menuGroups.map(g => g.name), ...visible.filter(p => p !== visible[0]).map(groupOf), 'More'])]
    .sort((a, b) => (a === 'More') - (b === 'More'));
  const menu = [];
  const first = visible[0];
  if (first) menu.push({ name: first.label, icon: first.icon, items: [first] });
  for (const name of order) {
    const grp = menuGroups.find(g => g.name === name);
    const items = visible.filter(p => p !== first && groupOf(p) === name);
    if (grp && items.length > 1) {
      const rank = id => { const i = grp.pages.indexOf(id); return i < 0 ? grp.pages.length : i; };
      items.sort((a, b) => rank(a.id) - rank(b.id));
    }
    if (items.length) menu.push({ name, icon: grp?.icon ?? 'list-ul', dropdown: Boolean(grp?.dropdown), items });
  }
  return menu;
}

// The group name a page sits under (shown above the page title), or null for the first page.
export function groupName(pages, page) {
  const entry = buildMenu(pages).find(g => g.items.includes(page));
  return entry && entry.items[0] !== pages[0] ? entry.name : null;
}
