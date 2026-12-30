// The nodes of the home network map and their cumulative byte counters, from netifd's `network.device status` and
// `network.interface dump`. `down` is traffic towards the devices (from the Internet into the router), `up` the other way.
//
// With hardware offload, VLAN, PPPoE and bridge counters miss forwarded traffic, so the Internet node counts
// the physical ports; with WED the Wi-Fi netdevs miss it too, so Wi-Fi counts the stations (flab.traffic) when given.

import { isTunnel, placementOf, protoDeviceOf, protoText } from '../../core/netifd.js';
import { UPSTREAM_PROTOS } from './model.js';

// Wireless netdevs: per radio (phy0.0-ap0, wlan0) and multi-link (ap-mld0, sta-mld0).
const WIFI = /^(phy\d|wlan|(ap|sta)-mld)/;

// An address with its prefix length, without link-local ones.
const addresses = list => (list ?? []).filter(a => !/^fe80:/i.test(a.address)).map(a => `${a.address}/${a.mask}`);

// The router's logical interfaces as Devices and Interfaces lists them, by name: protocol and state, what each sits on (and the device its protocol made), its
// addresses and its own address in each delegated prefix. `tunlinks` is flab.network's tunnel-to-interface map.
export function interfaceRows(ifs, tunlinks = {}) {
  return ifs.filter(i => i.interface !== 'loopback').map(i => {
    const place = placementOf(i.interface, i.device ?? '', ifs, tunlinks);
    const own = protoDeviceOf(i, i.proto, ifs);
    return {
      name: i.interface,
      proto: protoText(i.proto),
      up: Boolean(i.up),
      pending: Boolean(i.pending),
      tunnel: isTunnel(i),
      upstream: UPSTREAM_PROTOS.includes(i.proto),
      on: [place.text, own && !own.shared && own.name !== i.interface ? own.name : null].filter(Boolean).join(' · '),
      v4: addresses(i['ipv4-address']),
      v6: addresses(i['ipv6-address']),
      delegated: addresses((i['ipv6-prefix-assignment'] ?? []).map(p => p['local-address']).filter(Boolean)),
    };
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// The radio technologies of a cellular modem, as ModemManager or uqmi name them, by generation.
const GENERATION = { gsm: '2G', 'gsm-compact': '2G', gprs: '2G', edge: '2G', '1xrtt': '2G', umts: '3G', wcdma: '3G', hsdpa: '3G', hsupa: '3G', hspa: '3G', 'hspa-plus': '3G',
  evdo0: '3G', evdoa: '3G', evdob: '3G', lte: 'LTE', 'lte-cat-m': 'LTE-M', 'lte-nb-iot': 'NB-IoT', '5gnr': '5G', nr5g: '5G' };
const NEWEST = ['5G', 'LTE', 'LTE-M', 'NB-IoT', '3G', '2G'];

// "5G · LTE" (5G non-standalone) for ['lte', '5gnr']; unknown names are shown as given.
export const generations = technologies => [...new Set((technologies ?? []).map(x => GENERATION[x] ?? String(x).toUpperCase()))]
  .sort((a, b) => (NEWEST.indexOf(a) + 1 || 99) - (NEWEST.indexOf(b) + 1 || 99)).join(' · ');

// The netdev under a VLAN (or `name` itself).
function physical(name, devices) {
  for (let i = 0; i < 4 && devices[name]?.devtype === 'vlan' && devices[name].parent; i++) name = devices[name].parent;
  return name;
}

const sum = (names, devices, down, up) => names.reduce((t, n) => {
  const s = devices[n]?.statistics ?? {};
  return { down: t.down + (s[down] ?? 0), up: t.up + (s[up] ?? 0) };
}, { down: 0, up: 0 });

// { internet, wifi, tunnels: { interface: counters } }: `wanIfaces` are the interfaces that carry a default route, `stations` the
// running totals of core/stations.js ({ ifname: { rx, tx } }, or null without WED) and `clients` the stations connected. Only a tunnel's own netdev counts all its
// traffic, so the tunnels are the interfaces with a rate of their own.
export function mapNodes(devices, ifaces, wanIfaces, { stations = null, clients = null } = {}) {
  const wanPorts = [...new Set(ifaces.filter(i => wanIfaces.includes(i.interface) && !isTunnel(i))
    .map(i => physical(i.device ?? i.l3_device, devices)).filter(n => devices[n]))];
  const wifiDevs = Object.keys(devices).filter(n => !devices[n].devtype && WIFI.test(n) && devices[n].present !== false);
  const wifiCounters = stations
    ? Object.values(stations).reduce((t, s) => ({ down: t.down + s.tx, up: t.up + s.rx }), { down: 0, up: 0 })
    : sum(wifiDevs, devices, 'tx_bytes', 'rx_bytes');

  const tunnels = Object.fromEntries(ifaces.filter(isTunnel)
    .map(i => [i.interface, sum([i.l3_device ?? i.interface], devices, 'rx_bytes', 'tx_bytes')]));

  return {
    internet: { ports: wanPorts, ...sum(wanPorts, devices, 'rx_bytes', 'tx_bytes') },
    wifi: wifiDevs.length || stations ? { clients, ...wifiCounters } : null,
    tunnels,
  };
}

// Bytes per second per node between two samples `seconds` apart; a counter that went back (a reset) counts as idle.
export function mapRates(before, after, seconds) {
  const rate = (a, b) => (a && b && seconds > 0 ? { down: Math.max(0, b.down - a.down) / seconds, up: Math.max(0, b.up - a.up) / seconds } : null);
  return {
    internet: rate(before?.internet, after.internet),
    wifi: rate(before?.wifi, after.wifi),
    tunnels: Object.fromEntries(Object.entries(after.tunnels).map(([name, v]) => [name, rate(before?.tunnels?.[name], v)])),
  };
}
