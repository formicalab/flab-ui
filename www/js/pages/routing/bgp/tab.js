// BGP tab of the Routing page: composition of the BGP sections.
//
// Data comes from one ubus call, flab.bgp status (see rpcd/ucode/flab.bgp.uc), and everything shown is
// derived from it on every poll, so peers, routes and announcements that come and go are reflected on the
// next refresh without any page-side configuration. The BIRD configuration file comes from flab.bgp config and is
// read only. Each section is a card builder in a sibling module:
//   topology.js     router -> peers -> remote AS diagram
//   system.js       health findings, protocol list, daemon and memory cards (the daemon cards and the protocol list come first)
//   peer.js         one card per peer (session, capabilities, channels, its part of the configuration, actions)
//   routes.js       learned routes table (filter, peer selector, best-only, sort); a prefix opens routedetail.js
//   announced.js    announcement matrix and export-filter results; the small table of a protocol's own routes (direct, static)
//                   that system.js draws under the protocol's row
//   config.js       the configuration file card and the peer's section of it; configmodel.js reads and reviews the file
//   actions.js      restart, enable, disable and route refresh of one peer, each after a confirmation
//   routedetail.js  the drawer that explains BIRD's choice among the routes of a prefix; routemodel.js has the reasoning
// The page (../index.js) owns the view state this tab uses: the routes filter text (q), the selected peer
// ('all' or a protocol name), best-paths-only, the routes table sort, whether every path is drawn (bgpAll), and what the
// configuration card remembers (scroll, selected block, the last check), and the section on show (`bsec`). The tab is Tabler's settings layout (core/sections.js):
// the sections are listed on the left (the overview, the protocols, one per peer, the learned and announced routes, the configuration) and the one picked is on the right.

import { h } from '../../../core/dom.js';
import { optional, ubus } from '../../../core/ubus.js';
import { emptyState, statCard, statCards } from '../../../core/ui.js';
import { createSections } from '../../../core/sections.js';
import { fmtNum, fmtSpan } from '../../../core/format.js';
import { isUp } from './util.js';
import { topologyCard } from './topology.js';
import { peerCard } from './peer.js';
import { routesCard } from './routes.js';
import { announcedCard } from './announced.js';
import { healthCard, protocolsCard, daemonCard, memoryCard } from './system.js';
import { configCard } from './config.js';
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
  const d = data.daemon;

  return statCards(
    statCard(t('BGP sessions'), `${up} / ${data.peers.length}`, up === data.peers.length ? t('all established') : t('{n} not established', { n: data.peers.length - up }), { iconName: 'arrow-left-right', tone: up === data.peers.length ? 'success' : 'danger', valueClass: up === data.peers.length ? 'text-success' : 'text-danger' }),
    statCard(t('Prefixes learned'), fmtNum(prefixes.size), t('{paths} from {peers}', { paths: tn('{n} path', '{n} paths', data.paths.length, { n: fmtNum(data.paths.length) }), peers: tn('{n} peer', '{n} peers', data.peers.length) }), { iconName: 'download' }),
    statCard(t('Prefixes announced'), fmtNum(announced), tn('to {n} established peer', 'to {n} established peers', up), { iconName: 'upload' }),
    statCard('Multipath (ECMP)', `${multipath} / ${best.length}`, t('best routes load-shared'), { iconName: 'activity', tone: multipath === best.length && best.length ? 'success' : 'primary', valueClass: multipath === best.length && best.length ? 'text-success' : '' }),
    statCard(t('Kernel sync'), missing ? t('{n} missing', { n: missing }) : t('In sync'), t('{n} routes in BIRD', { n: fmtNum(d.routes) }), { iconName: 'check-circle', tone: missing ? 'danger' : 'success', valueClass: missing ? 'text-danger' : 'text-success' }),
    statCard('BIRD', d.version ?? '?', t('up {time}', { time: d.uptime ? fmtSpan(d.uptime) : '–' }), { iconName: 'router' }));
}

// The nodes of the tab. `state` is the page's view state; `rerender` redraws from the cached data (used by the
// routes table for sorting). When BIRD is not running the backend returns daemon.running = false and only an
// explanatory message is shown, with the configuration file below it.
export function bgpView(data, state, rerender) {
  if (!data.daemon.running) {
    // The file is shown when BIRD is down too: it is the first place to look for the reason.
    return [emptyState(data.daemon.error ? t('BIRD is not running or its control socket is unreachable: {error}', { error: data.daemon.error }) : t('BIRD is not running or its control socket is unreachable.')), configCard(data, state, rerender)].filter(Boolean);
  }
  const config = configCard(data, state, rerender);
  const items = [
    { id: 'overview', title: t('Overview'), iconName: 'speedometer2', blurb: t('The daemon, the diagram and the findings'), group: 'BIRD' },
    { id: 'protocols', title: t('Protocols'), iconName: 'list-ul', blurb: data.protocols ? tn('{n} protocol', '{n} protocols', data.protocols.length) : '–', group: 'BIRD' },
    ...(config ? [{ id: 'config', title: t('Configuration'), iconName: 'journal-text', blurb: t('The file, read only'), group: 'BIRD' }] : []),
    ...data.peers.map(p => ({ id: `peer-${p.name}`, title: p.name, iconName: 'arrow-left-right', blurb: isUp(p) ? t('established') : (p.state ?? t('not established')), group: 'Peers' })),
    { id: 'routes', title: t('Learned routes'), iconName: 'download', blurb: tn('{n} path', '{n} paths', data.paths.length, { n: fmtNum(data.paths.length) }), group: 'Routes' },
    { id: 'announced', title: t('Announced routes'), iconName: 'upload', blurb: t('What each peer is sent'), group: 'Routes' },
  ];
  const layout = createSections({ prefix: 'bgp', label: t('BGP sections'), items, current: state.bsec, onPick: id => { state.bsec = id; } });
  // The configuration card's links (a filter's source) put its section on show and record a Back step.
  state.showConfig = () => layout.jump('config');
  layout.panelOf('overview',
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-12 col-xl-5' }, daemonCard(data)),
      h('div', { className: 'col-12 col-xl-7' }, memoryCard(data))),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-12 col-xxl-8' }, topologyCard(data)),
      h('div', { className: 'col-12 col-xxl-4' }, healthCard(data))));
  layout.panelOf('protocols', protocolsCard(data, state, rerender));
  if (config) layout.panelOf('config', config);
  for (const p of data.peers) layout.panelOf(`peer-${p.name}`, peerCard(p, data, { state, rerender }));
  layout.panelOf('routes', routesCard(data, state, rerender));
  layout.panelOf('announced', announcedCard(data));
  return [summary(data), h('div', {}, layout.build())];
}