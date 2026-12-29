// The nodes of the home network map and their cumulative byte counters, from netifd's `network.device status` and
// `network.interface dump`. `down` is traffic towards the devices (from the Internet into the router), `up` the other way.
//
// With hardware offload, VLAN, PPPoE and bridge counters miss forwarded traffic, so the Internet and Ethernet nodes count
// the physical ports; with WED the Wi-Fi netdevs miss it too, so Wi-Fi counts the stations (flab.traffic) when given.

const WIFI = /^(phy\d|wlan)/;

// The netdev under a VLAN (or `name` itself).
function physical(name, devices) {
  for (let i = 0; i < 4 && devices[name]?.devtype === 'vlan' && devices[name].parent; i++) name = devices[name].parent;
  return name;
}

const sum = (names, devices, down, up) => names.reduce((t, n) => {
  const s = devices[n]?.statistics ?? {};
  return { down: t.down + (s[down] ?? 0), up: t.up + (s[up] ?? 0) };
}, { down: 0, up: 0 });

// { internet, ethernet, wifi, vpns: [...] }: `wanIfaces` are the interfaces that carry a default route, `stations` the
// running totals of core/stations.js ({ ifname: { rx, tx } }, or null without WED) and `clients` the stations connected.
export function mapNodes(devices, ifaces, wanIfaces, { stations = null, clients = null } = {}) {
  const wanPorts = [...new Set(ifaces.filter(i => wanIfaces.includes(i.interface) && !['wireguard', 'xfrm'].includes(i.proto))
    .map(i => physical(i.device ?? i.l3_device, devices)).filter(n => devices[n]))];
  const conduits = new Set(Object.values(devices).map(d => d.conduit).filter(Boolean));
  const lanPorts = Object.keys(devices).filter(n => ['dsa', 'ethernet'].includes(devices[n].devtype) && devices[n].present !== false
    && !conduits.has(n) && !wanPorts.includes(n));
  const wifiDevs = Object.keys(devices).filter(n => !devices[n].devtype && WIFI.test(n) && devices[n].present !== false);
  const wifiCounters = stations
    ? Object.values(stations).reduce((t, s) => ({ down: t.down + s.tx, up: t.up + s.rx }), { down: 0, up: 0 })
    : sum(wifiDevs, devices, 'tx_bytes', 'rx_bytes');

  const vpns = [['wireguard', 'WireGuard'], ['xfrm', 'IPsec']].map(([proto, label]) => {
    const list = ifaces.filter(i => i.proto === proto);
    return list.length ? {
      key: proto, label, online: list.filter(i => i.up).length, total: list.length,
      ...sum(list.map(i => i.l3_device ?? i.interface), devices, 'rx_bytes', 'tx_bytes'),
    } : null;
  }).filter(Boolean);

  return {
    internet: { ports: wanPorts, ...sum(wanPorts, devices, 'rx_bytes', 'tx_bytes') },
    ethernet: lanPorts.length ? { linked: lanPorts.filter(n => devices[n].carrier).length, total: lanPorts.length, ...sum(lanPorts, devices, 'tx_bytes', 'rx_bytes') } : null,
    wifi: wifiDevs.length || stations ? { clients, ...wifiCounters } : null,
    vpns,
  };
}

// Bytes per second per node between two samples `seconds` apart; a counter that went back (a reset) counts as idle.
export function mapRates(before, after, seconds) {
  const rate = (a, b) => (a && b && seconds > 0 ? { down: Math.max(0, b.down - a.down) / seconds, up: Math.max(0, b.up - a.up) / seconds } : null);
  return {
    internet: rate(before?.internet, after.internet),
    ethernet: rate(before?.ethernet, after.ethernet),
    wifi: rate(before?.wifi, after.wifi),
    ...Object.fromEntries(after.vpns.map(v => [v.key, rate(before?.vpns.find(x => x.key === v.key), v)])),
  };
}
