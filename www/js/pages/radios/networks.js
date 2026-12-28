// What a wireless network is doing now, for the Wi-Fi radios page: the summary badges (clients, a DFS state, the WPS countdown, a mesh point's peers) and the facts of the Status tab of
// its panel (interface, BSSID, traffic; the peers, paths and parameters of a mesh point). The WPS button itself is in the row of the table. Data comes from the flab.radio status
// (the interfaces of a radio) and the flab.mesh status (the mesh points).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, datagrid, mono } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { latest } from '../../core/rates.js';
import { fmtBytes, fmtLine, fmtNum } from '../../core/format.js';
import { stationBytes } from '../../core/stations.js';
import { tracker } from './parts.js';
import { meshBadges, meshLive } from './mesh.js';
import { wpsControls } from './wps.js';
import { clientsLink } from '../connected/index.js';

// What an access point or a client network (`i`, an interface of the radio's status) is doing now: its interface, BSSID, the traffic now and the totals. The rates come from the byte counters the page records on every poll.
// With `stations` (WED) the interface's own totals miss offloaded traffic, so the connected clients' are shown.
function networkLive(i) {
  const k = `if:${i.ifname}`;
  const rx = latest(tracker.rates(k, 'rx')), tx = latest(tracker.rates(k, 'tx'));
  const [rxTotal, txTotal] = i.stations ? stationBytes(i.stations) : [i.rx_bytes, i.tx_bytes];
  const facts = [
    i.ifname ? ['Interface', mono(i.ifname)] : null,
    i.bssid ? ['BSSID', mono(i.bssid)] : null,
    i.ifname ? ['Traffic now', h('span', {}, icon('arrow-down', 12), fmtLine(rx), ' ', icon('arrow-up', 12), fmtLine(tx))] : null,
    rxTotal != null ? [i.stations ? 'Total of connected clients' : 'Total', `↓ ${fmtBytes(rxTotal)} ↑ ${fmtBytes(txTotal)}`] : null,
  ].filter(Boolean);
  return facts.length ? datagrid(facts) : null;
}

// The summary badges of an access point or a client network: the clients connected, a BSS state other than enabled (a DFS availability check) and, for an
// access point whose WPS push button is open, the time left (wps.js).
function networkBadges(i, redraw, radio) {
  if (!i?.up) return [];
  const clients = tn('{n} client', '{n} clients', i.clients ?? 0, { n: fmtNum(i.clients ?? 0) });
  return [
    // The count is a link to the Connected devices view of Devices and Interfaces, filtered to this network.
    i.mode === 'ap' ? clientsLink(radio, i.ifname, clients, 'badge bg-secondary-lt text-decoration-none', t('Show the devices connected to this network in Devices and Interfaces')) : null,
    i.bss_status && i.bss_status !== 'ENABLED' ? badge(i.bss_status, 'warning', i.bss_status === 'DFS' ? 'Radar channel availability check: clients cannot connect yet' : '') : null,
    ...wpsControls(i, redraw).badges,
  ].filter(Boolean);
}

// The live part (summary badges and body) of the network `i` (an entry of ifaceList, or an interface of the status): the mesh node of its section for a
// mesh point, else its interface of the status. `ctx` is { mesh: Map(section -> flab.mesh node), net }; `redraw` repaints the page.
export function liveOf(i, ctx, redraw) {
  if (i.isNew) return null;
  if (i.mode === 'mesh') {
    const node = ctx.mesh.get(i.section);
    return { badges: meshBadges(node), body: meshLive(node, ctx.net) };
  }
  const status = i.live ?? i;
  return { badges: networkBadges(status, redraw, i.device), body: networkLive(status) };
}

