// Traffic of Wi-Fi interfaces from their stations' byte counters ({ mac: [rx, tx] }, from hostapd). With WED the Wi-Fi
// netdevs miss offloaded traffic; the stations' counters include it.

// Adds what every station moved since the previous poll to a running total per interface, so that it can be tracked
// like a device counter. `acc` is a Map kept between polls, `stations` is { ifname: { mac: [rx, tx] } }. A station that
// is new, or whose counters went back (it reconnected), adds nothing this poll. Returns { ifname: { rx, tx } }.
export function stationTotals(acc, stations) {
  for (const name of acc.keys()) if (!Object.hasOwn(stations, name)) acc.delete(name);
  return Object.fromEntries(Object.entries(stations).map(([name, list]) => {
    const e = acc.get(name) ?? { rx: 0, tx: 0, last: {} };
    for (const [mac, [rx, tx]] of Object.entries(list)) {
      const [prx, ptx] = e.last[mac] ?? [];
      if (rx >= prx && tx >= ptx) {
        e.rx += rx - prx;
        e.tx += tx - ptx;
      }
    }
    e.last = list;
    acc.set(name, e);
    return [name, { rx: e.rx, tx: e.tx }];
  }));
}

// [rx, tx] bytes of the connected stations together (each counted since it associated).
export const stationBytes = list => Object.values(list).reduce(([rx, tx], s) => [rx + s[0], tx + s[1]], [0, 0]);
