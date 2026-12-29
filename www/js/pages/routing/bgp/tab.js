// BGP tab of the Routing page: composition of the BGP sections.
//
// Data comes from one ubus call, flab.bgp status (see rpcd/ucode/flab.bgp.uc), and everything shown is
// derived from it on every poll, so peers, routes and announcements that come and go are reflected on the
// next refresh without any page-side configuration. The BIRD configuration file comes from flab.bgp config and can be
// edited and applied (editor.js). Each section is a card builder in a sibling module:
//   story.js        "How routes flow": both directions, from the neighbors to the kernel and back
//   failover.js     which peer carries each prefix, the what-if (simulate.js) and what each failure would do
//   sessions.js     the topology (topology.js) and the sessions side by side
//   system.js       health findings, protocol list, daemon and memory cards
//   peer.js         one card per peer (session drawn end to end, timers, capabilities, channels, its configuration, actions)
//   routes.js       learned routes by prefix or every path (filter, peer selector, best-only); a prefix opens routedetail.js
//   announced.js    announcement matrix and export-filter results; the small table of a protocol's own routes (direct, static)
//                   that system.js draws under the protocol's row
//   config.js       the configuration file card, highlighted (highlight.js), and the peer's section of it; configmodel.js
//                   reads and reviews the file
//   actions.js      restart, enable, disable and route refresh of one peer, each after a confirmation
//   routedetail.js  the drawer that explains BIRD's choice among the routes of a prefix; routemodel.js has the reasoning
// The page (../index.js) owns the view state this tab uses: the routes filter text (q), the selected peer
// ('all' or a protocol name), best-paths-only, the routes view (by prefix or every path) and its sort, the opened
// prefixes, whether every row is drawn (bgpAll), the sessions switched off in the what-if (down), what the
// configuration card remembers (the selected block and where to scroll), and the section on show
// (`bsec`). The tab is Tabler's settings layout (core/sections.js): the sections are listed on the left (how routes
// flow, who carries what, the sessions, the learned and announced routes, BIRD) and the one picked is on the right.

import { h } from '../../../core/dom.js';
import { optional, ubus } from '../../../core/ubus.js';
import { emptyState, healthBanner, statCard, statCards } from '../../../core/ui.js';
import { createSections } from '../../../core/sections.js';
import { fmtNum } from '../../../core/format.js';
import { isUp } from './util.js';
import { storyCard } from './story.js';
import { failoverView } from './failover.js';
import { sessionsView } from './sessions.js';
import { peerCard } from './peer.js';
import { routesCard } from './routes.js';
import { announcedCard } from './announced.js';
import { healthCard, healthFindings, protocolsCard, daemonCard, memoryCard } from './system.js';
import { configCard } from './config.js';
import { birdEditable, birdEditor, hooks as birdHooks } from './editor.js';
import { ipsecAvailable } from '../../index.js';
import { t, tn } from '../../../core/i18n.js';

// Reads the BIRD state (flab.bgp status), configuration file, and optional IPsec status (for tunnel cross-links).
export async function loadBgp() {
  const [status, config, ipsec] = await Promise.all([
    ubus('flab.bgp', 'status'),
    optional(ubus('flab.bgp', 'config')),
    ipsecAvailable() ? optional(ubus('flab.ipsec', 'status')) : null,
  ]);
  return { ...status, config, ipsec };
}

// The options of the peer selector for the peers in `data`.
export const peerOptions = data => [['all', t('All peers')], ...data.peers.map(p => [p.name, p.name])];

/**
 * Builds the row of summary cards at the top of the tab.
 *
 * Counts are taken from the status data: `paths` holds every BGP path, `kernel_paths` is the number of
 * equal-cost next hops installed in the kernel for the path's prefix, and `in_kernel` tells whether the
 * path's own next hop is installed. "Kernel sync" is only healthy when every best path is installed.
 *
 * @param {object} data Result of flab.bgp status.
 * @returns {HTMLElement} The card row.
 */
function summary(data) {
  const up = data.peers.filter(isUp).length;
  const prefixes = new Set(data.paths.map(p => p.prefix));
  const best = data.paths.filter(p => p.best);
  const multipath = best.filter(p => p.kernel_paths > 1).length;
  const missing = best.filter(p => !p.in_kernel).length;
  const announced = new Set(data.peers.flatMap(p => p.exported.map(e => e.prefix))).size;

  return statCards(
    statCard(t('BGP sessions'), `${up} / ${data.peers.length}`, up === data.peers.length ? t('all established') : t('{n} not established', { n: data.peers.length - up }), { iconName: 'arrow-left-right', tone: up === data.peers.length ? 'success' : 'danger', valueClass: up === data.peers.length ? 'text-success' : 'text-danger' }),
    statCard(t('Prefixes learned'), fmtNum(prefixes.size), t('{paths} from {peers}', { paths: tn('{n} path', '{n} paths', data.paths.length, { n: fmtNum(data.paths.length) }), peers: tn('{n} peer', '{n} peers', data.peers.length) }), { iconName: 'download' }),
    statCard(t('Prefixes announced'), fmtNum(announced), tn('to {n} established peer', 'to {n} established peers', up), { iconName: 'upload' }),
    statCard(t('Kernel sync'), missing ? t('{n} missing', { n: missing }) : t('In sync'), t('{multipath} of {best} best routes load-shared', { multipath, best: best.length }), { iconName: 'check-circle', tone: missing ? 'danger' : 'success', valueClass: missing ? 'text-danger' : 'text-success' }));
}

// The problems and warnings of the health card, as one line above the diagram; green when there are none.
function banner(data) {
  const urgent = healthFindings(data).filter(f => f.level === 'bad' || f.level === 'warn').map(f => ({ level: f.level, text: f.key ? t(f.key, f.vars) : t(f.text) }));
  const up = data.peers.filter(isUp).length;
  return healthBanner(urgent, t('BGP is healthy: {up} of {total} sessions established and every best route in the kernel.', { up, total: data.peers.length }));
}

// The nodes of the tab. `state` is the page's view state; `rerender` redraws from the cached data (used by the
// routes table for sorting). When BIRD is not running the backend returns daemon.running = false and only an
// explanatory message is shown, with the configuration file below it.
export function bgpView(data, state, rerender) {
  birdEditor.begin(data, rerender);
  if (!data.daemon.running) {
    // The file is shown when BIRD is down too: it is the first place to look for the reason.
    return [emptyState(data.daemon.error ? t('BIRD is not running or its control socket is unreachable: {error}', { error: data.daemon.error }) : t('BIRD is not running or its control socket is unreachable.')), configCard(data, state, rerender)].filter(Boolean);
  }
  const items = [
    { id: 'overview', title: t('How routes flow'), iconName: 'diagram-2', blurb: t('The diagram and the health'), group: 'Overview' },
    { id: 'failover', title: t('Who carries what'), iconName: 'shield-check', blurb: t('Backups, and what if a tunnel fails'), group: 'Failover' },
    { id: 'sessions', title: t('All sessions'), iconName: 'arrows-exchange', blurb: t('{up} of {total} up', { up: data.peers.filter(isUp).length, total: data.peers.length }), group: 'Sessions' },
    ...data.peers.map(p => ({ id: `peer-${p.name}`, title: p.name, raw: true, iconName: 'arrow-left-right', blurb: isUp(p) ? t('established') : (p.state ?? t('not established')), group: 'Sessions' })),
    { id: 'routes', title: t('Learned routes'), iconName: 'download', blurb: tn('{n} path', '{n} paths', data.paths.length, { n: fmtNum(data.paths.length) }), group: 'Routes' },
    { id: 'announced', title: t('Announced routes'), iconName: 'upload', blurb: t('What each peer is sent'), group: 'Routes' },
    { id: 'protocols', title: t('Protocols'), iconName: 'list-ul', blurb: data.protocols ? tn('{n} protocol', '{n} protocols', data.protocols.length) : '–', group: 'BIRD' },
    ...(data.config ? [{ id: 'config', title: t('Configuration'), iconName: 'journal-text', blurb: birdEditable(data) ? t('Edit the file') : t('The file, read only'), group: 'BIRD' }] : []),
    { id: 'daemon', title: t('Daemon'), iconName: 'cpu', blurb: `BIRD ${data.daemon.version ?? '?'}`, group: 'BIRD' },
  ];
  const layout = createSections({ prefix: 'bgp', label: t('BGP sections'), items, current: state.bsec, onPick: id => { state.bsec = id; } });
  // Links between the sections put one on show and record a Back step.
  state.showSection = id => layout.jump(id);
  state.showConfig = () => layout.jump('config');
  // The review's Show button, which may be used from the other tab.
  birdHooks.show = () => {
    state.bsec = 'config';
    if (state.tab === 'bgp') layout.jump('config');
    else state.goTab('bgp');
  };
  const config = configCard(data, state, rerender);
  const ctx = { state, rerender };
  layout.panelOf('overview', banner(data), storyCard(data, ctx), healthCard(data));
  layout.panelOf('failover', failoverView(data, ctx));
  layout.panelOf('sessions', sessionsView(data, name => layout.jump(`peer-${name}`)));
  for (const p of data.peers) layout.panelOf(`peer-${p.name}`, peerCard(p, data, ctx));
  layout.panelOf('routes', routesCard(data, state, rerender));
  layout.panelOf('announced', announcedCard(data));
  layout.panelOf('protocols', protocolsCard(data, state, rerender));
  if (config) layout.panelOf('config', config);
  layout.panelOf('daemon', daemonCard(data), memoryCard(data));
  return [summary(data), h('div', {}, layout.build())];
}