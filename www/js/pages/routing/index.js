// Routing page (route #routing): the kernel's routing state and, when BIRD is installed, BGP.
//
// Routes combines live routing and static-route editing; BGP has its own optional tab.
//   Routes       the next-hop lookup, the policy rules and routing tables, and the route list (flab.routing, see
//                rpcd/ucode/flab.routing.uc; the logical interface names come from `network.interface dump`)
//   BGP          the BIRD state (flab.bgp; the sections are in bgp/): sessions, learned and announced routes
// Only the open tab is polled. The BGP tab is offered only when the router has birdc. A forwarded lookup answer offers
// Ping and Traceroute buttons that open the Toolbox page with the destination filled in.
//
// The view state lives here so it survives the redraw on every poll: the open tab, the filters and sorts of the
// tabs, the lookup form and the lookup that is currently shown (once a query is set, every poll repeats it).
import { h } from '../../core/dom.js';
import { AuthError, ubus, optional } from '../../core/ubus.js';
import { healthBanner, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { searchControl, selectControl, pauseControl, toggleControl, tabsControl } from '../../core/controls.js';
import { loadBgp, peerOptions, bgpView } from './bgp/tab.js';
import { lookupCard } from './lookup.js';
import { hooks as staticHooks, loadStatic, staticDrawerOpen, staticEditor, staticCards, staticView } from './static.js';
import { routeInventory } from './static-model.js';
import { routesCard, rulesCard, tablesCard, howCard } from './tables.js';
import { defaultRoutes, findings, interfaceNames, isKernelRule, routeKey, tableLabel, tablesOf } from './model.js';
import { t, tn } from '../../core/i18n.js';

const state = {
  tab: 'routes', paused: false,
  // BGP tab: routes filter text, selected peer, best paths only, routes table sort, whether every path is drawn.
  q: '', peer: 'all', best: false, sort: { key: 'prefix', dir: 1 }, bgpAll: false,
  // BGP configuration card: scroll position of the file box, the block to jump to and the one highlighted, the last
  cfgScroll: 0, cfgJump: null, cfgBlock: null, cfgCheck: null,
  // BIRD protocols card: which protocols have their own routes shown or hidden (protocol name -> open); absent = the default.
  protoOpen: new Map(),
  // The groups of BGP sessions that the protocols diagram shows one by one (a set of group keys); absent = one lane for the group.
  flowOpen: new Set(),
  // Routes tab: route filter text, address family ('all', '4', '6'), table ('all' or a name), route list sort,
  // whether the whole list is drawn, the lookup form, the active lookup query and the form's error.
  rq: '', family: 'all', table: 'all', rsort: { key: 'prefix', dir: 1 }, all: false,
  form: { dst: '', src: '', iif: '' }, query: null, formError: null,
  // The section on show of each tab (the lists on the left, kept across the redraws of the poll).
  rsec: 'lookup', bsec: 'overview',
  // Set by the command-bar controls: redraw from the cached data, poll again (used by the lookup form).
  rerender: () => {}, reload: () => {},
};

// Whether BIRD is installed, from the last Routes poll (it decides whether the BGP tab is offered).
let hasBird = false;

// Deep-link target called by pages/index.js when navigating directly to a BGP peer from another page (such as IPsec).
export function openBgpPeer(name) {
  if (!name) return;
  hasBird = true;
  state.tab = 'bgp';
  state.bsec = `peer-${name}`;
}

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

// The summary cards of the Routes tab: the kernel's, then the static routes' (`extra`, from static.js).
function routeCards(s, names, extra) {
  const main = s.routes.filter(r => r.table === 'main');
  const tables = tablesOf(s);
  const multipath = main.filter(r => r.nexthops.length > 1).length;
  const custom = s.rules.filter(r => !isKernelRule(r)).length;
  return statCards(
    defaultCard(s, 4, names),
    defaultCard(s, 6, names),
    statCard(t('Routes in the main table'), String(main.length), `${main.filter(r => r.family === 4).length} IPv4 · ${main.filter(r => r.family === 6).length} IPv6`, { iconName: 'list-ul' }),
    statCard(t('Routing tables'), String(tables.length), tables.map(table => table.name).join(', '), { iconName: 'diagram-3' }),
    statCard(t('Policy rules'), String(s.rules.length), custom ? t('{n} added beyond the kernel\'s own', { n: custom }) : t('only the kernel\'s own'), { iconName: 'arrow-left-right' }),
    statCard(t('Multipath routes'), String(multipath), t('load-shared over several next hops'), { iconName: 'activity' }),
    ...extra);
}

// The nodes of the Routes tab: the summary cards and the findings, then the sections (core/sections.js): the lookup, the policy rules and tables, the static routes
// and the route list. `rerender` redraws from the cached data and also syncs the command-bar selectors with the state the cards change.
function routesView(data) {
  const rerender = state.rerender;
  const s = data.status;
  const names = interfaceNames(data.dump);
  const banner = healthBanner(findings(s), t('The routing tables are healthy.'));
  const staticTop = staticCards(data.configured);
  const layout = (items, build) => {
    const sections = createSections({ prefix: 'rt', label: t('Routing sections'), items, current: state.rsec, onPick: id => { state.rsec = id; } });
    staticHooks.show = () => sections.jump('static');
    build(sections);
    return h('div', { className: 'rt-sections' }, sections.build());
  };
  const staticNodes = staticView(data.configured, rerender);
  const counts = data.configured.available ? tn('{n} configured route', '{n} configured routes', data.configured.routes.length) : t('cannot be read');
  const routesBlurb = tn('{n} route', '{n} routes', data.inventory.routes.length);
  if (!s.available) {
    return [...(staticTop.length ? [statCards(...staticTop)] : []), banner, layout([
      { id: 'static', title: t('Static routes'), iconName: 'signpost-split', blurb: counts, group: 'Configuration' },
      { id: 'routes', title: t('Routes'), iconName: 'arrow-left-right', blurb: routesBlurb, group: 'Routes' },
    ], l => { l.panelOf('static', staticNodes); l.panelOf('routes', routesCard(data.inventory, state, rerender, names, null)); })];
  }
  const devices = [...new Set([...names.keys(), ...s.routes.flatMap(r => r.nexthops.map(n => n.dev))].filter(Boolean))].sort();
  const hit = state.query && data.lookup?.match ? routeKey(data.lookup.match) : null;
  // A click on a table in the tables overview shows its routes: the list is the next section.
  const pickTable = () => { state.rsec = 'routes'; rerender(); };
  const items = [
    { id: 'lookup', title: t('Next-hop lookup'), iconName: 'search', blurb: t('Where a packet would go'), group: 'Lookup' },
    { id: 'rules', title: t('Policy rules'), iconName: 'list-ul', blurb: tn('{n} rule', '{n} rules', s.rules.length), group: 'Rules and tables' },
    { id: 'tables', title: t('Routing tables'), iconName: 'diagram-3', blurb: tn('{n} table', '{n} tables', tablesOf(data.inventory).length), group: 'Rules and tables' },
    { id: 'static', title: t('Static routes'), iconName: 'signpost-split', blurb: counts, group: 'Configuration' },
    { id: 'routes', title: t('Routes'), iconName: 'arrow-left-right', blurb: routesBlurb, group: 'Routes' },
  ];
  return [
    routeCards(s, names, staticTop),
    banner,
    layout(items, l => {
      l.panelOf('lookup', lookupCard(data, state, devices, names), howCard());
      l.panelOf('rules', rulesCard(s));
      l.panelOf('tables', tablesCard(data.inventory, state, pickTable));
      l.panelOf('static', staticNodes);
      l.panelOf('routes', routesCard(data.inventory, state, rerender, names, hit));
    }),
  ];
}
//#endregion

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  // Polling stops while the lookup form is being typed in, because the redraw would take the focus away, and while the
  // Static-route editor holds unsaved edits, a focused control or a save in progress.
  isPaused: () => state.paused || Boolean(document.activeElement?.closest?.('.rt-lookup')) || (state.tab === 'routes' && (staticDrawerOpen() || staticEditor.paused('.rt-static'))),

  load,

  // Command-bar controls are created once per visit; `update` runs after every load so the tab strip, the table
  // selector and the peer selector follow what the router has. Each tab shows its own filters.
  controls({ rerender, reload }) {
    const routesNodes = [], bgpNodes = [];
    // Shows the controls of the active tab and hides those of the other.
    const show = () => { routesNodes.forEach(n => { n.hidden = state.tab !== 'routes'; }); bgpNodes.forEach(n => { n.hidden = state.tab !== 'bgp'; }); };
    const tabs = tabsControl(state, 'tab', () => { state.all = false; state.bgpAll = false; show(); reload(); });
    const family = selectControl(state, 'family', rerender, t('Address family'));
    family.setOptions([['all', t('IPv4 and IPv6')], ['4', t('IPv4 only')], ['6', t('IPv6 only')]]);
    const table = selectControl(state, 'table', rerender, t('Routing table'));
    table.setOptions([['all', t('All tables')], ['main', t('main table')]]);
    // The cards also change the table (a click on one of the tables, "Show this table"); the selector follows.
    state.rerender = () => { table.node.value = state.table; family.node.value = state.family; rerender(); };
    state.reload = reload;
    const peer = selectControl(state, 'peer', rerender, t('Peer'));
    const rsearch = searchControl(state, 'rq', rerender, t('Filter routes…'));
    const bsearch = searchControl(state, 'q', rerender, t('Filter paths…'));
    const best = toggleControl(state, 'best', [t('Best paths only'), t('All paths')], rerender);
    routesNodes.push(rsearch, family.node, table.node);
    bgpNodes.push(bsearch, peer.node, best);
    show();
    // The tabs offered: BGP only on a router with BIRD.
    const tabOptions = () => [['routes', t('Routes')], ...(hasBird ? [['bgp', 'BGP']] : [])];
    // The review banner for static-route edits.
    const banner = staticEditor.attach(reload);
    return {
      nodes: [tabs.node, rsearch, family.node, table.node, bsearch, peer.node, best, pauseControl(state), banner],
      update(data) {
        tabs.setOptions(tabOptions());
        if (data.tab === 'routes') {
          table.setOptions([['all', t('All tables')], ...tablesOf(data.inventory).map(tb => [tb.name, tableLabel(tb.name, data.status.table_ids)])]);
        } else if (data.tab === 'bgp') {
          peer.setOptions(peerOptions(data.bgp));
        }
        show();
      },
    };
  },

  view(data, rerender) {
    if (data.tab === 'bgp') return bgpView(data.bgp, state, rerender);
    return routesView(data);
  },
};
