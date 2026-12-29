// Routing page (route #routing): the kernel's routing state and, when BIRD is installed, BGP.
//
// Routes follows how the kernel decides: ask where a packet goes, read the rules, then the tables they pick, then where
// the routes come from (interfaces and static routes), and every route in one list. BGP has its own optional tab.
//   Routes       the next-hop lookup and the traffic map, the policy rules, one section per routing table, the
//                interfaces, the static-route editor and the route list (flab.routing, see rpcd/ucode/flab.routing.uc;
//                the logical interface names come from `network.interface dump`)
//   BGP          the BIRD state (flab.bgp; the sections are in bgp/): sessions, learned and announced routes
// Table names, rule numbers, interfaces and routes are links between the sections, and Back returns to the previous one.
// Only the open tab is polled. The BGP tab is offered only when the router has birdc. A forwarded lookup answer offers
// Ping and Traceroute buttons that open the Toolbox page with the destination filled in.
//
// The view state lives here so it survives the redraw on every poll: the open tab, the filters and sorts of the
// tabs, the lookup form and the lookup that is currently shown (once a query is set, every poll repeats it).
import { h } from '../../core/dom.js';
import { AuthError, ubus, optional } from '../../core/ubus.js';
import { healthBanner, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { pushEntry } from '../../core/backnav.js';
import { searchControl, selectControl, pauseControl, toggleControl, tabsControl } from '../../core/controls.js';
import { loadBgp, peerOptions, bgpView } from './bgp/tab.js';
import { birdEditor } from './bgp/editor.js';
import { lookupCard } from './lookup.js';
import { mapCard } from './map.js';
import { rulesView } from './rules.js';
import { tableView, tableIcon } from './tableview.js';
import { interfacesView } from './interfaces.js';
import { allRoutesCard } from './routelist.js';
import { hooks as staticHooks, editStatic, loadStatic, staticDrawerOpen, staticEditor, staticCards, staticView } from './static.js';
import { routeInventory } from './static-model.js';
import { defaultRoutes, exitGroups, findings, interfaceNames, interfaceRows, isNoise, routeKey, tableLabel, tablesOf } from './model.js';
import { t, tn } from '../../core/i18n.js';

const state = {
  tab: 'routes', paused: false,
  // BGP tab: routes filter text, selected peer, best paths only, routes table sort, whether every row is drawn.
  q: '', peer: 'all', best: false, sort: { key: 'prefix', dir: 1 }, bgpAll: false,
  // Learned routes by prefix or every path, the prefixes opened, the sessions switched off in the what-if, and whether
  // the protocols' explanation is open.
  routeView: 'prefix', openPrefixes: new Set(), down: new Set(), protoHelp: false,
  // BGP configuration card: the line (or 'block') to scroll the file to, and the block highlighted.
  cfgJump: null, cfgBlock: null,
  // BIRD protocols card: which protocols have their own routes shown or hidden (protocol name -> open); absent = the default.
  protoOpen: new Map(),
  // The groups of BGP sessions that the protocols diagram shows one by one (a set of group keys); absent = one lane for the group.
  flowOpen: new Set(),
  // Routes tab: route filter text, address family ('all', '4', '6'), table ('all' or a name), route list sort,
  // whether the whole list is drawn, the tables whose link-local entries are unfolded, the lookup form, the active
  // lookup query, the form's error and whether the answer should be scrolled into view.
  rq: '', family: 'all', table: 'all', rsort: { key: 'prefix', dir: 1 }, all: false, unfold: new Set(),
  form: { dst: '', src: '', iif: '' }, query: null, formError: null, reveal: false, rawOpen: false,
  // The section on show of each tab (the lists on the left, kept across the redraws of the poll).
  rsec: 'lookup', bsec: 'overview',
  // Set by the command-bar controls: redraw from the cached data, poll again (used by the lookup form), switch tab, and
  // show a prefix of the main table from the BGP tab.
  rerender: () => {}, reload: () => {}, goTab: () => {}, openKernel: () => {},
};

// Whether BIRD is installed, from the last Routes poll (it decides whether the BGP tab is offered).
let hasBird = false;

// The sections and data of the Routes view drawn last, which the links between sections act on.
const current = { sections: null, routes: [], tables: new Set() };

// Deep-link target called by pages/index.js when navigating directly to a BGP peer from another page (such as IPsec).
export function openBgpPeer(name) {
  if (!name) return;
  hasBird = true;
  state.tab = 'bgp';
  state.bsec = `peer-${name}`;
}

//#region Links between the sections

// Scrolls to the element `find` returns, once it is drawn, and flashes it.
function reveal(find) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = find();
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('rt-flash');
    setTimeout(() => el.classList.remove('rt-flash'), 2000);
  }));
}

// Shows a section (Back returns to the previous one) and, with `find`, the element in it.
function goTo(id, find = null) {
  current.sections?.jump(id);
  if (find) reveal(find);
}

const nav = {
  openRule: (family, priority) => goTo('rules', () => document.getElementById(`rt-rule-${family}-${priority}`)),
  openInterface: name => goTo('interfaces', () => document.getElementById(`rt-if-${name}`)),
  openStatic: () => goTo('static'),
  editStatic,
  // A table's section, with the route `key` highlighted (unfolding the entries it may be among).
  openTable(name, key = null) {
    if (!current.tables.has(name)) return nav.openAll({ table: name });
    if (key) {
      const route = current.routes.find(r => !r.configState && routeKey(r) === key);
      if (route && isNoise(route)) state.unfold.add(name);
      state.rq = '';
      state.family = 'all';
      state.rerender();
    }
    goTo(`tbl-${name}`, key ? () => [...document.querySelectorAll(`#rt-panel-tbl-${name} tr[data-rt-key]`)].find(tr => tr.dataset.rtKey === key) : null);
  },
  // "All routes" filtered; Back restores the filters and the section the user came from.
  openAll({ q = '', table = 'all' } = {}) {
    const from = { rq: state.rq, table: state.table, family: state.family, rsec: state.rsec, y: window.scrollY };
    Object.assign(state, { rq: q, table, family: 'all' });
    state.rerender();
    if (from.rsec === 'routes') return;
    pushEntry(() => {
      Object.assign(state, { rq: from.rq, table: from.table, family: from.family });
      state.rsec = from.rsec;
      state.rerender();
      requestAnimationFrame(() => window.scrollTo({ top: from.y, behavior: 'instant' }));
    });
    current.sections?.show('routes');
    reveal(() => document.getElementById('rt-panel-routes'));
  },
  // Asks the kernel about a query, from a destination on the map or an example.
  lookup(query) {
    Object.assign(state, { form: { ...query }, query: { ...query }, formError: null, reveal: true });
    goTo('lookup');
    state.reload();
  },
  // The BGP view: the learned routes filtered to the route, or the protocols for one without a next hop.
  openBgp(route) {
    const learned = route?.nexthops.some(n => n.via);
    state.bsec = learned ? 'routes' : route ? 'protocols' : 'overview';
    state.q = learned ? route.prefix : '';
    if (learned) state.openPrefixes.add(route.prefix);
    state.goTab('bgp');
  },
};

//#endregion

// Asks the kernel about a query. A failure (an ACL that was not granted, an old plugin) becomes an answer the
// card shows instead of failing the whole page; an expired session is still raised.
const ask = query => ubus('flab.routing', 'lookup', query).catch(e => {
  if (e instanceof AuthError) throw e;
  return { ok: false, error: e.message, dst: query.dst };
});

// Reads what the open tab shows: the routing state, the interface dump (for logical names) and the lookup on the
// Routes tab, the BIRD state on the BGP tab.
async function load() {
  if (state.tab === 'bgp') return { tab: 'bgp', bgp: await loadBgp() };
  const [status, dump, lookup] = await Promise.all([
    ubus('flab.routing', 'status'),
    optional(ubus('network.interface', 'dump')),
    state.query ? ask(state.query) : null,
  ]);
  hasBird = Boolean(status.bird);
  const configured = await loadStatic({ status, dump });
  return { tab: 'routes', status, dump, lookup, configured, inventory: routeInventory(status, configured) };
}

//#region The Routes tab

// A stat card for the default route of one family: its interface (or device) as the value, the next hop underneath.
function defaultCard(s, family, names) {
  const routes = defaultRoutes(s, family);
  const label = t('IPv{family} default route', { family });
  const icon = { iconName: 'signpost-split' };
  if (!routes.length) return statCard(label, t('none'), family === 4 ? t('nothing leads to unknown addresses') : t('no IPv6 connectivity beyond the LAN'), { ...icon, tone: family === 4 ? 'danger' : 'secondary', valueClass: family === 4 ? 'text-danger' : '' });
  const r = routes[0];
  const hop = r.nexthops[0];
  const dev = hop?.dev ?? null;
  const more = routes.length > 1 ? ` · ${t('{n} more', { n: routes.length - 1 })}` : '';
  if (!hop) return statCard(label, r.type, `${t('matches everything')}${more}`, { ...icon, tone: 'danger', valueClass: 'text-danger' });
  return statCard(label, names.get(dev) ?? dev ?? '–', `${hop.via ? t('via {gateway}', { gateway: hop.via }) : t('directly')}${dev && names.get(dev) && names.get(dev) !== dev ? ` · ${dev}` : ''}${more}`, icon);
}

// The summary cards of the Routes tab: the two default routes and the static routes (`extra`, from static.js).
function routeCards(s, names, extra) {
  return statCards(defaultCard(s, 4, names), defaultCard(s, 6, names), ...extra);
}

// The nodes of the Routes tab: the summary cards and the findings, then the sections (core/sections.js) in the order the
// kernel works: ask, rules, tables, where routes come from, all routes. `state.rerender` redraws from the cached data.
function routesView(data) {
  const rerender = state.rerender;
  const s = data.status;
  const names = interfaceNames(data.dump);
  const inventory = data.inventory;
  const tables = tablesOf(inventory);
  current.routes = inventory.routes;
  current.tables = new Set(s.available ? tables.map(tb => tb.name) : []);
  const banner = healthBanner(findings(s), t('The routing tables are healthy.'));
  const staticTop = staticCards(data.configured);
  const layout = (items, build) => {
    const sections = createSections({ prefix: 'rt', label: t('Routing sections'), items, current: state.rsec, onPick: id => { state.rsec = id; } });
    current.sections = sections;
    build(sections);
    return h('div', { className: 'rt-sections' }, sections.build());
  };
  Object.assign(staticHooks, { show: nav.openStatic, openTable: s.available ? nav.openTable : null, openRule: s.available ? nav.openRule : null });
  const staticNodes = staticView(data.configured, rerender);
  const counts = data.configured.available ? tn('{n} configured route', '{n} configured routes', data.configured.routes.length) : t('cannot be read');
  const routesBlurb = tn('{n} route', '{n} routes', inventory.routes.length);
  const cellCtx = { data: inventory, names, nav: { ...nav, openBgp: hasBird ? nav.openBgp : null } };
  const staticItem = { id: 'static', title: t('Static routes'), iconName: 'signpost-split', blurb: counts, group: 'Sources' };
  const allItem = { id: 'routes', title: t('All routes'), iconName: 'list-ul', blurb: routesBlurb, group: 'Everything' };
  if (!s.available) {
    return [...(staticTop.length ? [statCards(...staticTop)] : []), banner, layout([staticItem, allItem],
      l => { l.panelOf('static', staticNodes); l.panelOf('routes', allRoutesCard(inventory, state, rerender, cellCtx, null)); })];
  }
  const devices = [...new Set([...names.keys(), ...s.routes.flatMap(r => r.nexthops.map(n => n.dev))].filter(Boolean))].sort();
  const hit = state.query && data.lookup?.match ? routeKey(data.lookup.match) : null;
  const groups = exitGroups(inventory.routes, data.dump);
  const interfaces = interfaceRows(data.dump, data.configured.netifs, inventory.routes);
  const statics = data.configured.available ? data.configured.routes : [];
  const items = [
    { id: 'lookup', title: t('Where does a packet go?'), iconName: 'search', blurb: t('The map, and ask the kernel'), group: 'Ask' },
    { id: 'rules', title: t('Rules'), iconName: 'signpost-split', blurb: tn('{n} rule, checked in order', '{n} rules, checked in order', s.rules.length), group: 'Decide' },
    ...tables.map(tb => ({ id: `tbl-${tb.name}`, title: tb.name, raw: true, iconName: tableIcon(tb.name), blurb: tb.v4 + tb.v6 ? `${tb.v4} IPv4 · ${tb.v6} IPv6` : t('empty'), group: 'Tables' })),
    { id: 'interfaces', title: t('Interfaces'), iconName: 'ethernet', blurb: tn('{n} interface', '{n} interfaces', interfaces.length), group: 'Sources' },
    staticItem,
    allItem,
  ];
  return [
    routeCards(s, names, staticTop),
    banner,
    layout(items, l => {
      l.panelOf('lookup', lookupCard(data, state, { names, nav, inventory: inventory.routes, groups, devices }), mapCard(groups, nav));
      l.panelOf('rules', rulesView({ ...s, routes: inventory.routes }, nav));
      for (const tb of tables) l.panelOf(`tbl-${tb.name}`, tableView(tb, { ...inventory, rules: s.rules }, state, rerender, cellCtx, hit));
      l.panelOf('interfaces', interfacesView(interfaces, { ...s, routes: inventory.routes }, statics, cellCtx.nav));
      l.panelOf('static', staticNodes);
      l.panelOf('routes', allRoutesCard(inventory, state, rerender, cellCtx, hit));
    }),
  ];
}
//#endregion

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  // Polling stops while the lookup form is being typed in, because the redraw would take the focus away, and while the
  // Static-route editor holds unsaved edits, a focused control or a save in progress.
  isPaused: () => state.paused || Boolean(document.activeElement?.matches?.('.rt-lookup input, .rt-lookup select'))
    || (state.tab === 'routes' && (staticDrawerOpen() || staticEditor.paused('.rt-static')))
    || (state.tab === 'bgp' && birdEditor.paused('.bgp-config')),

  load,

  // Command-bar controls are created once per visit; `update` runs after every load so the tab strip, the table
  // selector and the peer selector follow what the router has. Each tab shows its own filters.
  controls({ rerender, reload }) {
    const routesNodes = [], bgpNodes = [];
    // Shows the controls of the active tab and hides those of the other.
    const show = () => { routesNodes.forEach(n => { n.hidden = state.tab !== 'routes'; }); bgpNodes.forEach(n => { n.hidden = state.tab !== 'bgp'; }); };
    const tabs = tabsControl(state, 'tab', () => { state.all = false; state.bgpAll = false; show(); reload(); });
    // The route filters apply to the route lists, so a change made elsewhere shows "All routes".
    const redrawList = () => {
      if (state.rsec !== 'routes' && !state.rsec.startsWith('tbl-')) current.sections?.show('routes');
      rerender();
    };
    const family = selectControl(state, 'family', redrawList, t('Address family'));
    family.setOptions([['all', t('IPv4 and IPv6')], ['4', t('IPv4 only')], ['6', t('IPv6 only')]]);
    const table = selectControl(state, 'table', () => { if (state.rsec !== `tbl-${state.table}`) current.sections?.show('routes'); rerender(); }, t('Routing table'));
    table.setOptions([['all', t('All tables')], ['main', t('main table')]]);
    state.reload = reload;
    const peer = selectControl(state, 'peer', rerender, t('Peer'));
    const rsearch = searchControl(state, 'rq', redrawList, t('Filter routes…'));
    const bsearch = searchControl(state, 'q', rerender, t('Filter paths…'));
    // Writes a filter the page set itself back into its search box.
    const sync = (box, value) => { box.querySelector('input').value = value; box.classList.toggle('has-value', Boolean(value)); };
    // Links also change the filters and the tab; the controls follow.
    state.rerender = () => { table.node.value = state.table; family.node.value = state.family; sync(rsearch, state.rq); rerender(); };
    state.goTab = value => { sync(bsearch, state.q); tabs.go(value); };
    state.openKernel = (prefix = '') => {
      Object.assign(state, { rsec: 'tbl-main', rq: prefix, family: 'all' });
      sync(rsearch, prefix);
      family.node.value = 'all';
      tabs.go('routes');
    };
    const best = toggleControl(state, 'best', [t('Best paths only'), t('All paths')], rerender);
    routesNodes.push(rsearch, family.node, table.node);
    bgpNodes.push(bsearch, peer.node, best);
    show();
    // The tabs offered: BGP only on a router with BIRD.
    const tabOptions = () => [['routes', t('Routes')], ...(hasBird ? [['bgp', 'BGP']] : [])];
    // The review banner for static-route edits, and the one for the BIRD configuration.
    const banner = staticEditor.attach(reload);
    const birdBanner = birdEditor.attach(reload);
    return {
      nodes: [tabs.node, rsearch, family.node, table.node, bsearch, peer.node, best, pauseControl(state), banner, birdBanner],
      update(data) {
        tabs.setOptions(tabOptions());
        if (data.tab === 'routes') {
          table.setOptions([['all', t('All tables')], ...tablesOf(data.inventory).map(tb => [tb.name, tableLabel(tb.name, data.status.table_ids)])]);
        } else if (data.tab === 'bgp') {
          peer.setOptions(peerOptions(data.bgp));
        }
        // A draft of bird.conf stays in the bell while the other tab is on show.
        if (birdEditor.state.draft) birdEditor.renderBar(true);
        show();
      },
    };
  },

  view(data, rerender) {
    if (data.tab === 'bgp') return bgpView(data.bgp, state, rerender);
    return routesView(data);
  },
};
