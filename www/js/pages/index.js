// Page registry: which pages exist, the menu they are grouped into, and the deep link into the Toolbox. Exports basePages, installedPages(),
// aliases, buildMenu(), groupName(), toolboxAvailable() and openTool(); the shell (core/app.js) uses them. This module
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
let pendingTool = null;
let pendingIpsec = null;
let pendingBgpPeer = null;
let pendingMetric = null;
// Whether optional modules are installed; set when the installed modules are read.
let toolboxInstalled = false;
let dhcpInstalled = false;
let ipsecInstalled = false;
let routingInstalled = false;
let metricsInstalled = false;

// Whether links into optional modules can be offered.
export const toolboxAvailable = () => toolboxInstalled;
export const dhcpAvailable = () => dhcpInstalled;
export const ipsecAvailable = () => ipsecInstalled;
export const routingAvailable = () => routingInstalled;
export const metricsAvailable = () => metricsInstalled;

// Lightweight deep-link bridges: importing these from another page must not fetch the target page's implementation.
export function openTool(tool, host, options) {
  if (!toolboxInstalled) return false;
  pendingTool = { tool, host, options };
  location.hash = '#toolbox';
  return true;
}

export function openIpsec(connKey) {
  if (!ipsecInstalled) return false;
  pendingIpsec = connKey;
  location.hash = '#ipsec';
  return true;
}

export function openBgpPeer(peerName) {
  if (!routingInstalled) return false;
  pendingBgpPeer = peerName;
  location.hash = '#routing';
  return true;
}

export function openMetric(sectionId) {
  if (!metricsInstalled) return false;
  pendingMetric = sectionId;
  location.hash = '#metrics';
  return true;
}

// Called by the shell only after the target page import completes and this navigation is still current.
function activateToolbox(module) {
  if (!pendingTool) return;
  const { tool, host, options } = pendingTool;
  pendingTool = null;
  if (options !== undefined) module.openTool(tool, host, options);
  else module.openTool(tool, host);
}

function activateIpsec(module) {
  if (!pendingIpsec) return;
  const key = pendingIpsec;
  pendingIpsec = null;
  module.openConnection?.(key);
}

function activateRouting(module) {
  if (!pendingBgpPeer) return;
  const peer = pendingBgpPeer;
  pendingBgpPeer = null;
  module.openBgpPeer?.(peer);
}

function activateMetrics(module) {
  if (!pendingMetric) return;
  const id = pendingMetric;
  pendingMetric = null;
  module.openMetric?.(id);
}

// Keep this module free of page imports, including Toolbox's openTool helper, so that pages can import it without pulling in the Toolbox.
// Native ES modules cache successful imports and preserve each page's state on return.
export const basePages = [
  { id: 'overview', label: 'Overview', icon: 'speedometer2', resolve: () => import('./overview/index.js') },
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
          : entry.id === 'ipsec' ? activateIpsec
          : entry.id === 'routing' ? activateRouting
          : entry.id === 'metrics' ? activateMetrics
          : entry.tab ? module => module.openTab?.(entry.tab)
          : undefined,
      });
    }
  }
  toolboxInstalled = installed.some(p => p.id === 'toolbox');
  dhcpInstalled = installed.some(p => p.id === 'dhcp');
  ipsecInstalled = installed.some(p => p.id === 'ipsec');
  routingInstalled = installed.some(p => p.id === 'routing');
  metricsInstalled = installed.some(p => p.id === 'metrics');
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
  { name: 'Network', icon: 'diagram-3', pages: ['network', 'radios', 'interfaces', 'dhcp', 'dns', 'routing', 'traffic'] },
  { name: 'Security', icon: 'shield-lock', pages: ['firewall', 'ipsec', 'wireguard'] },
  { name: 'Apps', icon: 'grid-3x3-gap', dropdown: true, pages: ['asterisk', 'ups', 'cloudflared', 'squid'] },
  { name: 'System', icon: 'gear', pages: ['settings', 'services', 'metrics', 'toolbox', 'logs'] },
];

// The menu for the registered pages: [{ name, icon, items: [page] }], Overview first as a group of its own. `hidden` routes have no entry.
export function buildMenu(pages) {
  const visible = pages.filter(p => p.nav !== 'hidden');
  const groupOf = p => p.group ?? menuGroups.find(g => g.pages.includes(p.id))?.name ?? (p.id === visible[0]?.id ? p.label : 'More');
  const order = [...menuGroups.map(g => g.name), 'More'];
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
  return entry && entry.items.length > 0 && entry.items[0] !== pages[0] ? entry.name : null;
}
