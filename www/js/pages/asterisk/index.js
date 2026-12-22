// Asterisk page (route #asterisk): the PBX of the router, read only apart from Reload. Data comes from the flab.asterisk plugin (rpcd/ucode/flab.asterisk.uc).
//   Overview       is the daemon up, key counts, what needs attention, the daemon card, the transports, the registrations, the signalling, the endpoints, the AORs, the contacts, the calls in progress and the recent calls from the cdr_csv file, recent warnings and errors   (flab.asterisk status, pjsip, active, calls)
//   Dialplan       the loaded dialplan, as one entry of the menu, with the routing map, all the extensions, the contexts, the global variables and the number tester as its sections                                        (flab.asterisk dialplan, resolve)
//   Configuration  the configuration files, secrets hidden                                                          (flab.asterisk config)
// The only change the page makes to the PBX is the Reload buttons in the page header (flab.asterisk reload).
// Only the open tab is polled: Calls in progress every 3 s, the rest of Overview and Dialplan every 10 s, Configuration not at all (Refresh reads it again).
// The view state lives in state.js so it survives the redraw on every poll.
import { ubus, optional } from '../../core/ubus.js';
import { emptyState } from '../../core/ui.js';
import { pauseControl, searchControl, selectControl, tabsControl } from '../../core/controls.js';
import { buildMap } from './dialplanmodel.js';
import { recordRtt } from './pjsipmodel.js';
import { CALL_SECTIONS, LOG_SECTIONS, SIP_SECTIONS, overviewView, summaryTiles } from './overview.js';
import { browseView, dialplanStats } from './dialplan.js';
import { mapView } from './map.js';
import { sources, testerView } from './tester.js';
import { configView, loadConfig } from './config.js';
import { reloadControl } from './actions.js';
import { recordActive } from './callsmodel.js';
import { bind, historyEntries, historyExpanded, qos, rtt, state } from './state.js';

// The live view first, then what the PBX is made of.
const TABS = [['overview', 'Overview'], null, ['dialplan', 'Dialplan'], null, ['config', 'Configuration files']];

// Reads what the open tab shows.
async function load() {
  const status = ubus('flab.asterisk', 'status');
  switch (state.tab) {
    case 'dialplan': {
      const [dp, pjsip, s] = await Promise.all([ubus('flab.asterisk', 'dialplan'), optional(ubus('flab.asterisk', 'pjsip')), status]);
      return { tab: state.tab, dp, pjsip, s };
    }
    case 'config': {
      const [cfg, s] = await Promise.all([loadConfig(), status]);
      return { tab: 'config', cfg, s };
    }
    default: {
      // The registrations, the endpoints and the calls are sections of the Overview; their data is read only while one of them is on show.
      const section = state.sec.overview;
      if (SIP_SECTIONS.includes(section)) {
        const [pjsip, s] = await Promise.all([ubus('flab.asterisk', 'pjsip'), status]);
        recordRtt(rtt, pjsip.available ? pjsip : null);
        return { tab: 'overview', s, extra: { section, pjsip } };
      }
      if (LOG_SECTIONS.includes(section)) {
        const since = historyEntries.size ? Math.max(...historyEntries.keys()) : -1;
        const [hist, s] = await Promise.all([ubus('flab.asterisk', 'pjsip_history', { since }), status]);
        state.historyOn = Boolean(hist?.enabled);
        if (hist?.available) {
          const active = new Set(hist.nums ?? []);
          for (const k of historyEntries.keys()) if (!active.has(k)) { historyEntries.delete(k); historyExpanded.delete(k); }
          for (const e of hist.entries ?? []) historyEntries.set(e.num, e);
          // If history was cleared and restarted at a lower number while we had a higher `since`, re-fetch from -1.
          if (hist.nums?.length && !historyEntries.size) {
            const full = await ubus('flab.asterisk', 'pjsip_history', { since: -1 });
            for (const e of full.entries ?? []) historyEntries.set(e.num, e);
          }
        } else {
          historyEntries.clear();
        }
        return { tab: 'overview', s, extra: { section, hist } };
      }
      if (!CALL_SECTIONS.includes(section)) return { tab: 'overview', s: await status };
      const [c, pjsip, active, s] = await Promise.all([ubus('flab.asterisk', 'calls'), optional(ubus('flab.asterisk', 'pjsip')), optional(ubus('flab.asterisk', 'active')), status]);
      recordActive(qos, active);
      return { tab: 'overview', s, extra: { section, c, pjsip, active } };
    }
  }
}

// The Dialplan tab: the routing map, all the extensions, the contexts, the global variables and the number tester, as sections.
function dialplanTab(data) {
  const { dp, pjsip } = data;
  if (!dp.available) return [emptyState('Asterisk is not running or does not answer, so the dialplan cannot be read.')];
  const endpoints = new Map((pjsip?.available ? pjsip.endpoints : []).map(e => [e.name, e]));
  const map = buildMap(dp, pjsip);
  map.endpointByName = endpoints;
  return [dialplanStats(dp), browseView(dp, map, { map: mapView(map, endpoints), tester: testerView(dp, map, sources(dp, endpoints)) })];
}

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: () => {
    if (state.tab === 'config') return null;
    if (state.tab === 'overview' && state.sec.overview === 'pjsip-logger' && state.historyOn) return 2000;
    if (state.tab === 'overview' && state.sec.overview === 'live') return 3000;
    return 10000;
  },
  // The Configuration files tab is not polled; the number tester must not lose what is being typed.
  isPaused: () => state.paused || state.tab === 'config' || Boolean(document.activeElement?.closest?.('.ast-tester, .ast-filter, .ast-pjsip-filter')),

  load,

  // Command-bar controls, created once per visit: the tab strip, then the controls of each tab (shown only on that tab).
  controls({ rerender, reload }) {
    const tabs = tabsControl(state, 'tab', () => { show(); reload(); });
    const search = searchControl(state, 'q', rerender, 'Filter endpoints…');
    const role = selectControl(state, 'role', rerender, 'Kind of endpoint');
    role.setOptions([['all', 'All endpoints'], ['trunk', 'Trunks'], ['phone', 'Phones']]);
    const csearch = searchControl(state, 'cq', rerender, 'Filter calls…', { cls: 'ast-calls-search' });
    const ckind = selectControl(state, 'ckind', rerender, 'Kind of call');
    ckind.node.classList.add('ast-calls-kind');
    ckind.setOptions([['all', 'All calls'], ['in', 'Incoming'], ['out', 'Outgoing'], ['internal', 'Internal'], ['missed', 'Missed']]);
    const endpointNodes = [search, role.node];
    const callsNodes = [csearch, ckind.node];
    // Shows the controls of the open section only: the endpoint filter on Endpoints, the call filter on Recent calls.
    function show() {
      endpointNodes.forEach(n => { n.hidden = !(state.tab === 'overview' && state.sec.overview === 'endpoints'); });
      callsNodes.forEach(n => { n.hidden = !(state.tab === 'overview' && state.sec.overview === 'history'); });
    }
    tabs.setOptions(TABS);
    show();
    // Opens a tab from another one (a context chip, a source line) with some state set.
    bind({
      rerender, reload,
      // Back in the browser returned to an earlier view: its state is set, the tab's data is read again.
      restore() { tabs.setOptions(TABS); show(); reload(); },
      go(tab, patch) {
        Object.assign(state, patch, { tab });
        if (tab === 'config') state.lineScrolled = false;
        tabs.setOptions(TABS);
        show();
        reload();
      },
    });
    const reloads = reloadControl(reload);
    return {
      nodes: [tabs.node, search, role.node, csearch, ckind.node, reloads?.node, pauseControl(state)].filter(Boolean),
      update(data) {
        tabs.setOptions(TABS);
        show();
        reloads?.update(data);
      },
    };
  },

  // Every tab starts with the daemon's stat cards.
  view(data) {
    switch (data.tab) {
      case 'dialplan': return [summaryTiles(data.s), dialplanTab(data)];
      case 'config': return [summaryTiles(data.s), configView(data.cfg)];
      default: return overviewView(data.s, data.extra);
    }
  },
};
