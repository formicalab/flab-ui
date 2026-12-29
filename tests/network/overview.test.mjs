import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { readOverviewNetwork } from '../../www/js/pages/overview/model.js';
import { mapNodes, mapRates } from '../../www/js/pages/overview/netmap-model.js';

const dump = {
  interface: [
    {
      interface: 'lan', up: true,
      'ipv6-prefix-assignment': [{ address: '2a01::', mask: 60 }],
    },
    {
      interface: 'wan', up: true, proto: 'pppoe', l3_device: 'pppoe-wan', uptime: 120,
      'ipv4-address': [{ address: '203.0.113.8', mask: 32 }],
      route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1', metric: 10 }],
      'dns-server': ['9.9.9.9'],
    },
    {
      interface: 'wan6', up: true, proto: 'dhcpv6', l3_device: 'pppoe-wan',
      'ipv6-address': [{ address: '2a01:100::1', mask: 64 }],
      route: [{ target: '::', mask: 0, nexthop: 'fe80::1', metric: 512 }],
      'ipv6-prefix': [{ address: '2a01:200::', mask: 56, preferred: 100, valid: 200,
        assigned: { lan: { address: '2a01:200::', mask: 60 } } }],
      'dns-server': ['2001:4860:4860::8888'],
    },
  ],
};

const result = readOverviewNetwork(dump);
assert.equal(result.online, true);
assert.equal(result.state, 'Online');
assert.equal(result.ipv4.name, 'wan');
assert.equal(result.ipv4.address, '203.0.113.8');
assert.equal(result.ipv4.uptime, 120);
assert.equal(result.ipv6.name, 'wan6');
assert.equal(result.ipv6.uptime, undefined);
assert.equal(result.prefix.mask, 56);
assert.equal(result.prefix.assigned[0].name, 'lan');
assert.deepEqual(result.sources, ['wan', 'wan6']);
assert.deepEqual(result.dns4, ['9.9.9.9']);
assert.deepEqual(result.dns6, ['2001:4860:4860::8888']);
assert.deepEqual(result.inactiveDns4, []);
assert.equal(readOverviewNetwork({ interface: [{ interface: 'wan', up: true, route: [] }] }).state, 'Offline');

// No connectivity at all: only a LAN, no default route anywhere.
const none = readOverviewNetwork({ interface: [{ interface: 'loopback', up: true }, { interface: 'lan', up: true }] });
assert.deepEqual([none.state, none.online, none.ipv4, none.ipv6, none.prefix, none.sources, none.unavailable], ['Offline', false, null, null, null, [], false]);
// A failed or refused dump is "unavailable", never "Offline".
for (const bad of [null, undefined, {}, { interface: 'x' }])
  assert.deepEqual([readOverviewNetwork(bad).state, readOverviewNetwork(bad).unavailable], ['Unavailable', true]);
// IPv4 only: IPv6 and the delegation are simply absent.
const v4only = readOverviewNetwork({ interface: [dump.interface[1]] });
assert.deepEqual([v4only.online, v4only.ipv6, v4only.prefix, v4only.dns6], [true, null, null, []]);
// IPv6 without a delegated prefix, and a prefix that is not handed to any LAN.
const v6 = dump.interface[2];
assert.equal(readOverviewNetwork({ interface: [{ ...v6, 'ipv6-prefix': [] }] }).prefix, null);
assert.deepEqual(readOverviewNetwork({ interface: [{ ...v6, 'ipv6-prefix': [{ address: '2a01:200::', mask: 56 }] }] }).prefix.assigned, []);
// A router behind a modem or CGNAT has a private WAN address and is still online.
const natted = readOverviewNetwork({ interface: [{ ...dump.interface[1], 'ipv4-address': [{ address: '192.168.100.2', mask: 24 }] }] });
assert.deepEqual([natted.online, natted.ipv4.address, natted.ipv4.private, natted.upstream], [true, '192.168.100.2', true, false]);
// A repeater: a static private address on lan with the main router as gateway. There is an upstream router, no provider.
const repeater = readOverviewNetwork({ interface: [{ interface: 'loopback', up: true }, { interface: 'lan', up: true, proto: 'static',
  'ipv4-address': [{ address: '192.168.1.127', mask: 24 }], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }],
  'dns-server': ['192.168.1.1'], 'ipv6-address': [], 'ipv6-prefix': [], 'ipv6-prefix-assignment': [] }] });
assert.deepEqual([repeater.upstream, repeater.online, repeater.ipv4.static, repeater.ipv4.gateway, repeater.ipv6, repeater.prefix],
  [true, true, true, '192.168.1.1', null, null]);
// A static address with a public IP (an ISP-assigned one) is a real WAN, not an upstream router.
assert.equal(readOverviewNetwork({ interface: [{ ...dump.interface[1], proto: 'static' }] }).upstream, false);
// A default route without any address yet is not online.
const bare = readOverviewNetwork({ interface: [{ ...dump.interface[1], 'ipv4-address': [] }] });
assert.deepEqual([bare.online, bare.state, bare.ipv4.address, bare.sources], [false, 'WAN up', null, ['wan']]);

const overviewDir = new URL('../../www/js/pages/overview/', import.meta.url);
for (const name of await readdir(overviewDir)) {
  if (!name.endsWith('.js')) continue;
  const source = await readFile(new URL(name, overviewDir), 'utf8');
  const imports = [...source.matchAll(/from ['"]([^'"]+)['"]/g)].map(match => match[1]);
  assert.ok(imports.every(path => path.startsWith('../../core/') || path.startsWith('./')),
    `${name} imports only base-package core helpers or other Overview files`);
}

const baseAcl = JSON.parse(await readFile(new URL('../../rpcd/acl.d/flab-base.json', import.meta.url), 'utf8'));
assert.ok(baseAcl.flab.read.ubus['network.interface'].includes('dump'),
  'base ACL grants the WAN data used by Overview');
assert.ok(baseAcl.flab.read.ubus['network.device'].includes('status'),
  'base ACL grants the device counters of the home network map');
assert.ok(baseAcl.flab.read.ubus.system.includes('board') && baseAcl.flab.read.ubus.system.includes('info'),
  'base ACL grants the system data used by Overview');
assert.ok(baseAcl.flab.read.ubus['flab.system'].includes('storage'),
  'base ACL grants the storage data used by Overview');
// The home network map: physical ports for the Internet and Ethernet, stations for Wi-Fi under WED, tunnels per kind.
const stats = (rx, tx, more = {}) => ({ statistics: { rx_bytes: rx, tx_bytes: tx }, present: true, ...more });
const devices = {
  wan: stats(1000, 200, { devtype: 'ethernet', carrier: true }), 'wan.1036': stats(1, 1, { devtype: 'vlan', parent: 'wan' }),
  eth1: stats(9e9, 9e9, { devtype: 'ethernet' }), lan2: stats(30, 400, { devtype: 'dsa', conduit: 'eth1', carrier: true }),
  lan3: stats(0, 0, { devtype: 'dsa', conduit: 'eth1', carrier: false }), 'br-lan': stats(5, 5, { devtype: 'bridge' }),
  'phy0.0-ap0': stats(7, 8), 'pppoe-wan': stats(2, 2), xfrm0: stats(50, 60), wg0: stats(1, 2),
};
const ifaces = [{ interface: 'wan', up: true, proto: 'pppoe', device: 'wan.1036', l3_device: 'pppoe-wan' },
  { interface: 'xfrm0', up: true, proto: 'xfrm', l3_device: 'xfrm0' }, { interface: 'wg0', up: false, proto: 'wireguard', l3_device: 'wg0' }];
const map = mapNodes(devices, ifaces, ['wan'], { stations: { 'phy0.0-ap0': { rx: 3, tx: 70 } }, clients: 2 });
assert.deepEqual(map.internet, { ports: ['wan'], down: 1000, up: 200 });
assert.deepEqual(map.ethernet, { linked: 1, total: 2, down: 400, up: 30 });
assert.deepEqual(map.wifi, { clients: 2, down: 70, up: 3 });
assert.deepEqual(map.vpns.map(v => [v.key, v.online, v.total, v.down, v.up]), [['wireguard', 0, 1, 1, 2], ['xfrm', 1, 1, 50, 60]]);
assert.deepEqual(mapNodes(devices, ifaces, ['wan']).wifi, { clients: null, down: 8, up: 7 }, 'without WED the Wi-Fi netdevs are counted');
const later = mapNodes({ ...devices, wan: stats(3000, 100, { devtype: 'ethernet' }) }, ifaces, ['wan']);
assert.deepEqual(mapRates(mapNodes(devices, ifaces, ['wan']), later, 2).internet, { down: 1000, up: 0 }, 'a counter that went back counts as idle');
assert.equal(mapRates(null, later, 0).internet, null);
console.log('PASS overview network model');
