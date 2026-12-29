// Builds the fixture directories for the network-related scenarios (ports, bridges, Wi-Fi radios, mesh,
// WireGuard, firewall and logs) from the output captured on the router. Usage: node mkfx.mjs <work dir containing fx-real/>
// Writes <work>/<scenario>/ with one file per command, ubus call, UCI config and kernel file that
// flab.network, flab.radio, flab.mesh, flab.wireguard, flab.firewall and flab.logs read (see FLAB_FIXTURES in
// rpcd/lib/flab/util.uc), plus <work>/expect.json with the facts the assertions compare against. Every fact about the
// board (port and radio names, switches, conduits, PHYs) is read from the capture, so the scenarios run on any router.
// The flab.sensors scenarios are fake sysfs trees (<work>/s-*/thermal and hwmon), listed in <work>/sensors.json.
import fs from 'node:fs';
import path from 'node:path';

const work = process.argv[2];
const real = path.join(work, 'fx-real');
// The contents of captured file `f`, without carriage returns.
const text = f => fs.readFileSync(path.join(real, f), 'utf8').replace(/\r/g, '');
// A deep copy of `o`, so a scenario can change it without touching the shared fixture.
const clone = o => JSON.parse(JSON.stringify(o));

// Planted in every wifi-iface so the assertions can prove no secret is ever forwarded.
const CANARY = 'CANARYSECRET';

//#region Parse the capture
// The capture is what the plugins recorded themselves (FLAB_RECORD): <command>.txt, <object>_<method>.json,
// uci_<config>.json, files.json (path -> contents). Keys and passwords were blanked while recording.
const raw = {};
for (const f of fs.readdirSync(real)) if (!['files.json', 'uci_wireless.json'].includes(f) && !f.startsWith('brforward_')) raw[f] = text(f);

// Planted where the real router keeps WireGuard secrets, so the assertions prove they are never forwarded.
// The capture itself must already have them blanked by the recorder.
const uciNet = JSON.parse(raw['uci_network.json']);
for (const s of Object.values(uciNet.values)) {
  if (s.private_key !== undefined && s.private_key !== 'REDACTED') throw new Error('the capture contains a WireGuard private key: the recorder does not scrub it');
  if (s.preshared_key !== undefined && s.preshared_key !== 'REDACTED') throw new Error('the capture contains a WireGuard pre-shared key: the recorder does not scrub it');
  if (s['.type'] === 'interface' && s.proto === 'wireguard') s.private_key = CANARY;
  if (s['.type'].startsWith('wireguard_')) s.preshared_key = CANARY;
}
raw['uci_network.json'] = JSON.stringify(uciNet);

// WireGuard facts from the capture.
const wgIf = Object.values(uciNet.values).find(s => s['.type'] === 'interface' && s.proto === 'wireguard')?.['.name'];
if (!wgIf) throw new Error('the router has no WireGuard interface to test with');
const wgPeers = Object.values(uciNet.values).filter(s => s['.type'] === `wireguard_${wgIf}`);
if (wgPeers.length < 2) throw new Error('the router needs at least two WireGuard peers to test with');
const wgSite = wgPeers.find(p => p.route_allowed_ips === '1') ?? wgPeers[0];
// The name of the captured `wg show` output file for field `f` (e.g. latest_handshakes) of the WireGuard interface.
const wgFile = f => `wg_show_${wgIf}_${f}.txt`;
// Every replay uses this same instant, even when generating and running all scenarios takes several minutes.
const CLOCK = Math.floor(Date.now() / 1000);
const nowS = () => CLOCK;
const NEWKEY = `${'B'.repeat(43)}=`;

// Rewrites (or adds) the "key<TAB>value" line of a `wg show <if> <field>` capture.
function wgSet(fx, field, key, value) {
  const lines = (fx.raw[wgFile(field)] ?? '').split('\n').filter(l => l && !l.startsWith(`${key}\t`));
  fx.raw[wgFile(field)] = [...lines, `${key}\t${value}`].join('\n') + '\n';
}
// A capture's handshake times go stale while the test runs, so the connected peer is pinned to "30 s ago".
const wgNormalize = fx => wgSet(fx, 'latest_handshakes', wgSite.public_key, nowS() - 30);
// Applies `fn` to the values of the UCI dump `file` in fixture `fx`.
const editUci = (fx, file, fn) => { const o = JSON.parse(fx.raw[file]); fn(o.values); fx.raw[file] = JSON.stringify(o); };

// Firewall facts from the capture. `nft -j list ruleset` is saved as nft_j_list_ruleset.txt.
const nftFile = 'nft_j_list_ruleset.txt';
const uciFw = JSON.parse(raw['uci_firewall.json']).values;
const fwZones = Object.values(uciFw).filter(s => s['.type'] === 'zone');
const fwWan = fwZones.find(z => z.masq === '1')?.name;
if (!fwWan) throw new Error('the router has no masquerading (WAN) firewall zone to test with');
const fwRuleCount = Object.values(uciFw).filter(s => s['.type'] === 'rule').length;
// Logs: `logread -l 500` and `dmesg -r` are saved under these names (see FLAB_RECORD in rpcd/lib/flab/util.uc).
const sysLog = 'logread_l_500.txt';
const kernLog = 'dmesg_r.txt';

// The tail of a real log is whatever the router did last (a busy ssh session fills it with a single program), so
// the first captured system log lines are replaced by entries of several programs, one an error and one a warning,
// which keeps the filters testable whatever the router was doing. The number of lines stays the same.
{
  const lines = raw[sysLog].split('\n');
  const synthetic = [
    'Wed Nov 11 00:00:01 2026 daemon.info flab-test[1]: an entry from another program',
    'Wed Nov 11 00:00:02 2026 daemon.err flab-test[1]: an error from another program',
    'Wed Nov 11 00:00:03 2026 daemon.warn flab-test[2]: a warning from another program',
    'Wed Nov 11 00:00:04 2026 auth.info dropbear[3]: a login handled by dropbear',
  ];
  lines.splice(0, synthetic.length, ...synthetic);
  raw[sysLog] = lines.join('\n');
}

// Adds a counting rule with an fw4 comment to a chain of the captured ruleset.
function nftAdd(fx, chain, comment, packets, bytes) {
  const doc = JSON.parse(fx.raw[nftFile]);
  doc.nftables.push({ rule: { family: 'inet', table: 'fw4', chain, handle: 9000 + doc.nftables.length, comment, expr: [{ counter: { packets, bytes } }, { accept: null }] } });
  fx.raw[nftFile] = JSON.stringify(doc);
}

const files = JSON.parse(text('files.json'));
const uci = JSON.parse(text('uci_wireless.json')).values;
for (const s of Object.values(uci)) if (s['.type'] === 'wifi-iface') { s.key = CANARY; s.r0kh = [CANARY]; s.r1kh = [CANARY]; }
const devices = JSON.parse(raw['network_device_status.json']);
const bridgeNames = Object.keys(devices).filter(n => devices[n].devtype === 'bridge');
if (!bridgeNames.length) throw new Error('no bridge captured');
const ifaces = Object.keys(files).map(p => p.match(/^\/sys\/class\/net\/([^/]+)\/phy80211\/name$/)?.[1]).filter(Boolean).sort();
//#endregion

//#region Board facts
const bridge = bridgeNames[0];
// The path of sysfs file `f` of network device `dev`.
const sys = (dev, f) => `/sys/class/net/${dev}/${f}`;
// The file name of a recorded command or ubus call (see stem() of flab.exec).
const stem = s => s.replace(/[^A-Za-z0-9]+/g, '_');
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true });
// A device-tree property of the capture as bytes (hex in files.json), a 32-bit cell or a string.
const dtBytes = p => (files[`/proc/device-tree${p}`]?.startsWith('hex:') ? Buffer.from(files[`/proc/device-tree${p}`].slice(4), 'hex') : null);
const dtU32 = p => dtBytes(p)?.readUInt32BE(0) ?? null;
const dtText = p => dtBytes(p)?.toString('latin1').replace(/[^ -~]+/g, ' ').trim() ?? null;
// "mediatek,mt7988-switch" -> "MT7988".
const chipOf = node => dtText(`${node}/compatible`)?.split(' ')[0].split(',')[1].replace(/-(eth|switch|mac)$/, '').toUpperCase();
const ofNode = dev => (files[sys(dev, 'uevent')] ?? files[sys(dev, 'device/uevent')])?.match(/OF_FULLNAME=(\S+)/)?.[1];

const board = JSON.parse(files['/etc/board.json']);
// LAN/WAN role and position of each netdev, as /etc/board.json lists them.
const roles = {};
let boardIndex = 0;
for (const [net, conf] of Object.entries(board.network)) {
  for (const dev of conf.ports ?? (conf.device ? [conf.device] : [])) roles[dev] ??= { role: net, index: boardIndex++ };
}
const ethNames = Object.keys(devices).filter(n => ['dsa', 'ethernet'].includes(devices[n].devtype)).sort(natural);
const dsaNames = ethNames.filter(n => devices[n].devtype === 'dsa');
if (!dsaNames.length) throw new Error('the router has no DSA switch to test with');
const conduits = [...new Set(dsaNames.map(n => devices[n].conduit))].sort(natural);
// Whether the port is wired to an optical cage.
const isCage = n => dtBytes(`${ofNode(n)}/sfp`) != null;
const lanPorts = board.network.lan.ports ?? [board.network.lan.device];
const copper = lanPorts.filter(n => devices[n]?.devtype === 'dsa' && !isCage(n));
if (copper.length < 5) throw new Error('the router needs five twisted-pair LAN switch ports to test with');
const wanDev = board.network.wan.device;
// The ports the scenarios change: A (a linked one if there is one), B, four more for the cable test and E, moved around.
const A = copper.find(n => devices[n].carrier) ?? copper[0];
const B = copper.find(n => n !== A);
const cablePorts = [A, B, ...copper.filter(n => n !== A && n !== B)].slice(0, 5);
const [, , C, D] = cablePorts;
const E = copper.filter(n => n !== A && n !== B).at(-1);
const statsSum = s => (s.rx_errors ?? 0) + (s.tx_errors ?? 0) + (s.rx_crc_errors ?? 0) + (s.rx_dropped ?? 0) + (s.tx_dropped ?? 0);
const cleanPort = dsaNames.find(n => n !== B && !statsSum(devices[n].statistics ?? {}));
if (!cleanPort) throw new Error('the router needs a switch port without errors or drops');
const sfpModule = dsaNames.find(isCage) ?? wanDev;

const switchNodeOf = n => ofNode(n).replace(/\/ports\/[^/]+$/, '');
const switches = [...new Set(dsaNames.map(switchNodeOf))].map(node => ({
  node, chip: chipOf(node),
  ports: dsaNames.filter(n => switchNodeOf(n) === node),
  cpu: Object.keys(files).map(p => p.startsWith(`/proc/device-tree${node}/ports/`) && p.match(/\/port@(\d+)\/ethernet$/)).filter(Boolean)
    .map(m => {
      const at = `${node}/ports/port@${m[1]}`;
      return { port: +m[1], mode: dtText(`${at}/phy-mode`), speed: dtU32(`${at}/fixed-link/speed`), conduit: conduits.find(c => dtU32(`${ofNode(c)}/phandle`) === dtU32(`${at}/ethernet`)) ?? conduits[0] };
    }).sort((a, b) => a.port - b.port),
}));

// The PHY devices of the MDIO buses with their device-tree phandle and driver.
const mdio = Object.keys(files).map(p => p.match(/^\/sys\/class\/mdio_bus\/([^/]+)\/([^/]+)\/uevent$/)).filter(Boolean).map(m => {
  const of = files[m[0]].match(/OF_FULLNAME=(\S+)/)?.[1];
  const driver = raw[`readlink_sys_class_mdio_bus_${stem(m[1])}_${stem(m[2])}_driver.txt`]?.trim().split('/').pop();
  return { bus: m[1], address: parseInt(m[2].slice(-2), 16), phandle: of ? dtU32(`${of}/phandle`) : null, name: driver };
});
// What the hardware description of each switch port says about its PHY: none for a cage, the one its phy-handle names,
// else the switch's own at the port's PHY address.
const phyFacts = Object.fromEntries(dsaNames.map(n => {
  const handle = dtU32(`${ofNode(n)}/phy-handle`);
  if (isCage(n)) return [n, null];
  if (handle != null) {
    const p = mdio.find(x => x.phandle === handle);
    if (!p) throw new Error(`no MDIO device for the phy-handle of ${n}`);
    return [n, { name: p.name, bus: p.bus, address: p.address }];
  }
  return [n, { chip: chipOf(switchNodeOf(n)), address: +raw[`ethtool_${n}.txt`].match(/PHYAD: (\d+)/)[1] }];
}));

// The ports as jacks: in board order with the ports of each switch together, without the conduits.
const byBoard = ethNames.filter(n => !conduits.includes(n)).sort((a, b) => (roles[a]?.index ?? 1000) - (roles[b]?.index ?? 1000) || natural(a, b));
const jacks = [];
for (const n of byBoard) {
  if (jacks.includes(n)) continue;
  jacks.push(...(devices[n].devtype === 'dsa' ? byBoard.filter(q => devices[q].devtype === 'dsa' && switchNodeOf(q) === switchNodeOf(n)) : [n]));
}

const wifiDevice = band => Object.values(uci).find(s => s['.type'] === 'wifi-device' && s.band === band)?.['.name'];
const radio2g = wifiDevice('2g'), radio5g = wifiDevice('5g');
if (!radio2g || !radio5g) throw new Error('the router needs a 2.4 GHz and a 5 GHz radio');
const wifiStatus = JSON.parse(raw['network_wireless_status.json']);
const apOf = r => wifiStatus[r].interfaces.find(i => uci[i.section]?.mode === 'ap')?.ifname;
const ap2g = apOf(radio2g), ap5g = apOf(radio5g);
const meshSection = Object.values(uci).find(s => s['.type'] === 'wifi-iface' && s.mode === 'mesh')?.['.name'];
if (!meshSection) throw new Error('the router has no 802.11s mesh interface to test with');
const meshIf = wifiStatus[uci[meshSection].device].interfaces.find(i => i.section === meshSection)?.ifname;
const phyOf = ifname => files[sys(ifname, 'phy80211/name')].trim();
// The channel a 2.4 GHz scenario moves to.
const channel2g = +raw[`iw_dev_${stem(ap2g)}_info.txt`].match(/channel (\d+)/)[1];
const newChannel = channel2g === 11 ? 1 : 11;

const members = devices[bridge]['bridge-members'];
for (const n of [A, B, ap2g, meshIf, ap5g]) if (!members.includes(n)) throw new Error(`${n} is not a member of ${bridge}`);
//#endregion

//#region Synthetic bridge forwarding table
// The kernel table is binary, so it is generated: 16 bytes per entry (MAC, port, is_local, aging, port high byte).
const LEARNED = { [A]: 3, [B]: 1, [ap2g]: 11, [meshIf]: 1, [ap5g]: 5 };
const LOCAL = 2;

// The binary `brforward` file of one bridge: for each member port, LEARNED[port] remote entries plus LOCAL
// local ones (the bridge's own addresses), as the kernel would list them. With fx.duplicateMacs every entry is listed
// twice (a MAC learned in two VLANs) and one learned MAC of another port is also learned on port fx.duplicateMacs.
function brforward(fx, bridge) {
  const entries = [];
  const portNo = m => parseInt(fx.files[sys(m, 'brport/port_no')] ?? '0', 16);
  // Appends n entries on `port`; `local` marks the bridge's own MAC addresses.
  const add = (port, local, n) => {
    for (let k = 0; k < n; k++) {
      const e = Buffer.alloc(16);
      e[0] = 0x02; e[5] = entries.length + 1;
      e[6] = port & 0xff; e[7] = local ? 1 : 0; e[12] = port >> 8;
      entries.push(e);
    }
  };
  for (const m of fx.devices[bridge]?.['bridge-members'] ?? []) {
    add(portNo(m), false, fx.learned[m] ?? 0);
    add(portNo(m), true, LOCAL);
  }
  if (fx.duplicateMacs) {
    const to = portNo(fx.duplicateMacs);
    const moved = Buffer.from(entries.find(e => !e[7] && e[6] !== (to & 0xff)));
    moved[6] = to & 0xff; moved[12] = to >> 8;
    entries.push(...entries.map(e => Buffer.from(e)), moved);
  }
  return Buffer.concat(entries);
}
//#endregion

//#region Scenarios
// The mesh scenarios edit a captured peer. When the router's mesh has none (the other node is off), a synthetic one stands in.
const DUMP = `iw_dev_${stem(meshIf)}_station_dump.txt`, MPATH = `iw_dev_${stem(meshIf)}_mpath_dump.txt`;
if (raw[DUMP] != null && !/^Station /m.test(raw[DUMP])) {
  const mac = '02:00:5e:00:53:01';
  raw[DUMP] = [`Station ${mac} (on ${meshIf})`, '\tinactive time:\t20 ms', '\trx bytes:\t184467', '\trx packets:\t1520', '\ttx bytes:\t221003',
    '\ttx packets:\t2411', '\ttx retries:\t12', '\ttx failed:\t0', '\tsignal:  \t-52 [-55, -58, -60, -59] dBm', '\tsignal avg:\t-52 [-55, -58, -60, -59] dBm',
    '\ttx bitrate:\t286.7 MBit/s HE-MCS 11 40MHz HE-NSS 2 HE-GI 0 HE-DCM 0', '\trx bitrate:\t300.0 MBit/s MCS 15 40MHz short GI',
    '\texpected throughput:\t150.0Mbps', '\tmesh plink:\tESTAB', '\tmesh airtime link metric: 52', '\tmesh connected to gate:\tno', '\tconnected time:\t3600 seconds', ''].join('\n');
  raw[MPATH] = `${(raw[MPATH] ?? '').trimEnd()}\n${mac} ${mac} ${meshIf}\t10\t52\t0\t850\t100\t0\t0x5\t1\t1\n`;
}
// A fresh copy of the captured state that a scenario edits: command output (raw), kernel files, netifd devices,
// the wireless UCI and the learned-MAC counts. The connected WireGuard peer's handshake is pinned to "now".
const baseFx = () => {
  const fx = { raw: clone(raw), files: clone(files), devices: clone(devices), uci: clone(uci), learned: clone(LEARNED) };
  wgNormalize(fx);
  return fx;
};
// Gives port `n` a link, keeping the captured speed unless one is given.
function linkUp(fx, n, speed) {
  const d = fx.devices[n];
  d.speed = speed ?? (d.carrier ? d.speed : '1000F');
  d.carrier = true;
  fx.files[sys(n, 'carrier')] = '1'; fx.files[sys(n, 'operstate')] = 'up';
  if (fx.files[sys(n, 'brport/state')] != null) fx.files[sys(n, 'brport/state')] = '3';
}
const ROOT_ID = '1000.020000000001';
// Kernel spanning tree with the root bridge behind port A, whatever runs on the captured router (a board may run STP in
// user space, where the kernel knows no root).
function kernelStp(fx) {
  linkUp(fx, A);
  fx.files[sys(bridge, 'bridge/stp_state')] = '1';
  fx.files[sys(bridge, 'bridge/root_id')] = ROOT_ID;
  fx.files[sys(bridge, 'bridge/root_port')] = String(parseInt(fx.files[sys(A, 'brport/port_no')], 16));
  fx.files[sys(bridge, 'bridge/root_path_cost')] = fx.files[sys(A, 'brport/path_cost')];
  for (const m of fx.devices[bridge]['bridge-members']) fx.files[sys(m, 'brport/designated_bridge')] = m === A ? ROOT_ID : fx.files[sys(bridge, 'bridge/bridge_id')];
  return fx;
}
// Sets the device-tree property `p` of fixture `fx` to the 32-bit cell `v`, or removes it.
const dtSet = (fx, p, v) => { if (v == null) delete fx.files[`/proc/device-tree${p}`]; else fx.files[`/proc/device-tree${p}`] = `hex:${v.toString(16).padStart(8, '0')}`; };
// The wifi-iface section of `radio` in fixture `fx`.
const radioIf = (fx, radio) => Object.values(fx.uci).find(s => s['.type'] === 'wifi-iface' && s.device === radio);
// The parsed wireless status of fixture `fx`.
const wireless = fx => JSON.parse(fx.raw['network_wireless_status.json']);
// Stores `w` as the wireless status of fixture `fx`.
const setWireless = (fx, w) => { fx.raw['network_wireless_status.json'] = JSON.stringify(w); };

// The calls the cable-test harness makes against the n-cable scenario ({ id, args }); assert.mjs checks the result of each by its id
// (the port name for the five tested ports).
const CABLE_CASES = [
  ...cablePorts.map(p => ({ id: p, args: { port: p } })), { id: 'again', args: { port: cablePorts[3] } },
  { id: 'conduit', args: { port: conduits[0] } }, { id: 'bridge', args: { port: bridge } }, { id: 'unknown', args: { port: 'nosuch' } },
  { id: 'injection', args: { port: `${A}; reboot` } }, { id: 'newline', args: { port: `${A}\nid` } }, { id: 'number', args: { port: 5 } }, { id: 'none', args: {} },
  { id: 'restart', method: 'port_restart', args: { port: cablePorts[0] } }, { id: 'restart-conduit', method: 'port_restart', args: { port: conduits[0] } },
];

// The MDIO PHY the n-phyhandle scenario adds, on a bus with a colon in its name, at an address no board PHY has.
const SYNTH = { bus: 'synth-bus:1e', address: 0x1e, name: 'Synthetic PHY', phandle: 0x7ffffff0 };

// A phy with three radios (2.4, 5 and 6 GHz) like Wi-Fi 7 chips, whatever the router has: the `iw phy info` dump.
function multiRadioDump() {
  const freqs = list => list.map(([f, ch]) => `\t\t\t* ${f}.0 MHz [${ch}] (20.0 dBm)`);
  const streams = (tabs, n) => Array.from({ length: 4 }, (_, i) => `${tabs}${i + 1} streams: ${i < n ? 'MCS 0-11' : 'not supported'}`);
  const band = (n, list, { ht = true, vht = 0, he }) => [
    `\tBand ${n}:`,
    ...(ht ? ['\t\tCapabilities: 0x9ff', '\t\t\tHT20/HT40'] : []),
    ...(vht ? ['\t\tVHT Capabilities (0x339a79b2):', '\t\t\tSupported Channel Width: 160 MHz', '\t\tVHT RX MCS set:', ...streams('\t\t\t', vht)] : []),
    '\t\tHE Iftypes: AP', '\t\t\tHE RX MCS and NSS set <= 80 MHz', ...streams('\t\t\t\t', he), '\t\tEHT Iftypes: AP',
    '\t\tFrequencies:', ...freqs(list),
  ];
  return [
    'Wiphy phy0', '\tSupported interface modes:', '\t\t * managed', '\t\t * AP', '\t\t * mesh point',
    '\tvalid interface combinations:', '\t\t * #{ AP, mesh point } <= 16, #{ managed } <= 19,', '\t\t   total <= 19, #channels <= 1',
    '\tAvailable Antennas: TX 0xff RX 0xff',
    ...band(1, [[2412, 1], [2437, 6]], { he: 2 }),
    ...band(2, [[5180, 36], [5500, 100]], { vht: 3, he: 3 }),
    ...band(4, [[5955, 1], [6135, 37]], { ht: false, he: 4 }),
    '\tSupported wiphy radios:',
    ...[[2400, 2500], [5000, 5900], [5900, 7200]].flatMap(([lo, hi], i) => [`\t\t* Idx ${i}:`, `\t\t\tFrequency Range: ${lo} MHz - ${hi} MHz`]),
    '\tGlobally valid interface combinations:', '\t\t * #{ AP, mesh point } <= 57, total <= 57, #channels <= 3', '',
  ].join('\n');
}

const scenarios = {
  base: fx => fx,
  // ── Network ──
  // Kernel spanning tree with a root elsewhere, and the same bridge run by a user-space daemon (ustpd, stp_state 2), where the
  // kernel shows the bridge as its own root.
  'n-kstp': kernelStp,
  'n-ustp': fx => {
    fx.files[sys(bridge, 'bridge/stp_state')] = '2';
    fx.files[sys(bridge, 'bridge/root_id')] = fx.files[sys(bridge, 'bridge/bridge_id')];
    fx.files[sys(bridge, 'bridge/root_port')] = '0';
    fx.files[sys(E, 'brport/state')] = '0';
    return fx;
  },
  'n-linkdown': fx => {
    kernelStp(fx);
    linkUp(fx, B);
    fx.devices[A].carrier = false; delete fx.devices[A].speed;
    fx.devices[A]['link-partner-advertising'] = [];
    fx.files[sys(A, 'carrier')] = '0'; fx.files[sys(A, 'operstate')] = 'down';
    fx.files[sys(A, 'brport/state')] = '0';
    return fx;
  },
  'n-downshift': fx => {
    linkUp(fx, B, '100F');
    for (const k of ['link-supported', 'link-partner-advertising']) fx.devices[B][k] = [...new Set([...(fx.devices[B][k] ?? []), '100baseT-F', '1000baseT-F'])];
    return fx;
  },
  'n-root': fx => {
    kernelStp(fx);
    fx.files[sys(bridge, 'bridge/root_id')] = fx.files[sys(bridge, 'bridge/bridge_id')];
    fx.files[sys(bridge, 'bridge/root_port')] = '0';
    for (const m of fx.devices[bridge]['bridge-members']) fx.files[sys(m, 'brport/designated_bridge')] = fx.files[sys(bridge, 'bridge/bridge_id')];
    return fx;
  },
  'n-blocked': fx => {
    kernelStp(fx);
    fx.files[sys(ap5g, 'brport/state')] = '4';
    fx.files[sys(bridge, 'bridge/topology_change')] = '1';
    return fx;
  },
  'n-nostp': fx => { kernelStp(fx); fx.files[sys(bridge, 'bridge/stp_state')] = '0'; return fx; },
  'n-vlanfilter': fx => { fx.files[sys(bridge, 'bridge/vlan_filtering')] = '1'; fx.files[sys(bridge, 'bridge/default_pvid')] = '1'; return fx; },
  // Port E moves into a second bridge, which must be discovered without any hard-coded name.
  'n-newbridge': fx => {
    kernelStp(fx);
    const second = 'br-guest';
    fx.devices[second] = clone(fx.devices[bridge]);
    fx.devices[second]['bridge-members'] = [E];
    fx.devices[bridge]['bridge-members'] = fx.devices[bridge]['bridge-members'].filter(m => m !== E);
    for (const [p, v] of Object.entries(fx.files)) if (p.startsWith(sys(bridge, 'bridge/'))) fx.files[p.replace(`/${bridge}/`, `/${second}/`)] = v;
    fx.files[sys(second, 'bridge/bridge_id')] = '7000.9483c4a215c9';
    fx.files[sys(second, 'bridge/root_id')] = '7000.9483c4a215c9';
    fx.files[sys(second, 'bridge/root_port')] = '0';
    return fx;
  },
  // A port number above 255 exercises the high byte of the forwarding-table entry.
  'n-highport': fx => { fx.files[sys(E, 'brport/port_no')] = '0x102'; fx.learned[E] = 4; return fx; },
  // The forwarding table lists a MAC once per VLAN; it counts once per port.
  'n-dupmac': fx => { fx.duplicateMacs = B; return fx; },
  // PHYs matched by the port's phy-handle (A: a synthetic PHY on a bus with a colon, whatever its PHY address says); an SFP
  // cage (B) gets no PHY guessed from its address, while the same address on a plain port without phy-handle (C) does match.
  'n-phyhandle': fx => {
    const dir = `/sys/class/mdio_bus/${SYNTH.bus}/${SYNTH.bus}:1e`;
    fx.raw['ls_sys_class_mdio_bus.txt'] = `${(fx.raw['ls_sys_class_mdio_bus.txt'] ?? '').trimEnd()}\n${SYNTH.bus}\n`;
    fx.raw[`ls_sys_class_mdio_bus_${stem(SYNTH.bus)}.txt`] = `${SYNTH.bus}:1e\n`;
    fx.raw[`readlink_sys_class_mdio_bus_${stem(SYNTH.bus)}_${stem(`${SYNTH.bus}:1e`)}_driver.txt`] = `../../../bus/mdio_bus/drivers/${SYNTH.name}\n`;
    fx.files[`${dir}/phy_id`] = '0x001cc849\n';
    fx.files[`${dir}/uevent`] = 'OF_NAME=ethernet-phy\nOF_FULLNAME=/soc/synth-phy@1e\n';
    dtSet(fx, '/soc/synth-phy@1e/phandle', SYNTH.phandle);
    dtSet(fx, `${ofNode(A)}/phy-handle`, SYNTH.phandle);
    for (const p of [B, C]) {
      dtSet(fx, `${ofNode(p)}/phy-handle`, null);
      fx.raw[`ethtool_${p}.txt`] = `${fx.raw[`ethtool_${p}.txt`].replace(/\n\s*PHYAD: \d+/, '')}\tPHYAD: ${SYNTH.address}\n`;
    }
    dtSet(fx, `${ofNode(B)}/sfp`, 1);
    return fx;
  },
  'n-nodevices': fx => { fx.devices = {}; return fx; },
  // A different router: the first four LAN ports in reverse board order, another model name.
  'n-board': fx => {
    const four = copper.slice(0, 4);
    const removed = dsaNames.filter(n => !four.includes(n));
    const unused = conduits.filter(c => !four.some(n => fx.devices[n].conduit === c));
    for (const n of [...removed, ...unused]) delete fx.devices[n];
    fx.devices[bridge]['bridge-members'] = fx.devices[bridge]['bridge-members'].filter(m => !removed.includes(m));
    fx.files['/etc/board.json'] = JSON.stringify({ model: { id: 'other,router', name: 'Other Router' }, network: { lan: { ports: [...four].reverse(), protocol: 'static' }, wan: { device: wanDev, protocol: 'dhcp' } } });
    return fx;
  },
  // A router without a DSA switch: only the SoC MACs remain.
  'n-nodsa': fx => {
    for (const n of dsaNames) delete fx.devices[n];
    fx.devices[bridge]['bridge-members'] = fx.devices[bridge]['bridge-members'].filter(m => !dsaNames.includes(m));
    return fx;
  },
  // A small router like the AVM FRITZ!Repeater 3000: no ethtool installed, so the driver comes from the device's
  // driver link, and the SoC MAC (a switch's CPU conduit) has no device-tree node on its netdev, only on its parent.
  'n-noethtool': fx => {
    for (const k of Object.keys(fx.raw)) if (k.startsWith('ethtool_') && !k.startsWith('ethtool_S_')) delete fx.raw[k];
    for (const n of ethNames) fx.raw[`readlink_sys_class_net_${stem(n)}_device_driver.txt`] = `../../../bus/platform/drivers/test-${fx.devices[n].devtype === 'dsa' ? 'switch' : 'mac'}\n`;
    const uevent = sys(conduits[0], 'uevent');
    const node = fx.files[uevent]?.match(/OF_FULLNAME=[^\n]+/)?.[0];
    if (!node) throw new Error(`${conduits[0]} has no device-tree node in the capture`);
    fx.files[uevent] = fx.files[uevent].replace(/OF_FULLNAME=[^\n]+\n?/, '');
    fx.files[sys(conduits[0], 'device/uevent')] = `${node}\n`;
    return fx;
  },
  // Port B starts logging CRC errors: kernel counter, driver counter and two log lines.
  'n-errors': fx => {
    fx.devices[B].statistics.rx_crc_errors = 5; fx.devices[B].statistics.rx_errors = 5;
    fx.raw[`ethtool_S_${B}.txt`] = 'NIC statistics:\n     tx_packets: 100\n     rx_crc_errors: 5\n     rx_pp_alloc_slow: 9\n';
    fx.raw['logread_l_1000.txt'] = `Wed Nov 11 09:00:01 2026 kern.info kernel: [1] mtk_soc_eth: ${B}: Link is Down\nWed Nov 11 09:00:05 2026 kern.info kernel: [2] mtk_soc_eth: ${B}: Link is Up - 1Gbps/Full\n`;
    return fx;
  },

  // Port B has no EEE and pause frames forced on (no pause negotiation).
  'n-forced': fx => {
    fx.devices[B].up = true;
    fx.devices[B]['flow-control'] = { autoneg: false, supported: ['pause'], selected: ['rx', 'tx'] };
    fx.raw[`ethtool_show_eee_${stem(B)}.txt`] = 'netlink error: Not supported\n';
    return fx;
  },

  // The board's optical cage (else the WAN port, turned into one) holds a module that reports alarms, port C is an empty
  // cage and port D holds a direct-attach cable (no diagnostics).
  'n-sfp': fx => {
    // Makes the captured `ethtool <port>` output say the port is of type `type` (the value of "Supported ports" and "Port").
    const asCage = (port, type, media) => {
      const k = `ethtool_${port}.txt`;
      fx.raw[k] = fx.raw[k].replace(/Supported ports: \[[^\]]*\]/, `Supported ports: [ ${type} ]`).replace(/Port: .*/, `Port: ${media}`);
    };
    if (fx.devices[sfpModule].devtype === 'dsa') linkUp(fx, sfpModule);
    asCage(sfpModule, 'FIBRE', 'FIBRE'); asCage(C, 'FIBRE', 'FIBRE'); asCage(D, 'FIBRE', 'Direct Attach');
    fx.raw[`ethtool_m_${sfpModule}.txt`] = [
      '\tIdentifier                                : 0x03 (SFP)',
      '\tExtended identifier                       : 0x04 (GBIC/SFP defined by 2-wire interface ID)',
      '\tConnector                                 : 0x07 (LC)',
      '\tTransceiver type                          : Ethernet: 1000BASE-LX',
      '\tTransceiver type                          : FC: intermediate distance (I)',
      '\tLaser wavelength                          : 1310nm',
      '\tVendor name                               : FS',
      '\tVendor PN                                 : SFP-GE-LX',
      '\tVendor rev                                : A',
      '\tVendor SN                                 : G2010001234',
      '\tDate code                                 : 200101',
      '\tOptical diagnostics support               : Yes',
      '\tLaser bias current                        : 18.502 mA',
      '\tLaser output power                        : 0.5000 mW / -3.01 dBm',
      '\tReceiver signal average optical power     : 0.0010 mW / -30.00 dBm',
      '\tModule temperature                        : 41.50 degrees C / 106.70 degrees F',
      '\tModule voltage                            : 3.2958 V',
      '\tAlarm/warning flags implemented           : Yes',
      '\tLaser bias current high alarm             : Off',
      '\tLaser rx power low alarm                  : On',
      '\tLaser rx power low warning                : On',
      '\tModule temperature high warning           : Off',
      '',
    ].join('\n');
    fx.raw[`ethtool_m_${D}.txt`] = [
      '\tIdentifier                                : 0x03 (SFP)',
      '\tConnector                                 : 0x21 (Copper pigtail)',
      '\tVendor name                               : DAC-Maker',
      '\tVendor PN                                 : DAC-10G-1M',
      '\tOptical diagnostics support               : No',
      '',
    ].join('\n');
    return fx;
  },
  // The kernel's VLAN table of the bridge (`bridge vlan show`): port A carries VLAN 20 tagged, B has VLAN 1 as PVID and 20 untagged.
  'n-vlantable': fx => {
    fx.files[sys(bridge, 'bridge/vlan_filtering')] = '1';
    fx.raw['bridge_vlan_show.txt'] = [
      'port              vlan-id',
      `${A}              1 PVID Egress Untagged`,
      '                  20',
      `${B}              1 PVID Egress Untagged`,
      '                  20 Egress Untagged',
      `${E}              30`,
      'eth9              1 PVID Egress Untagged',
      `${bridge}            1 PVID Egress Untagged`,
      '',
    ].join('\n');
    return fx;
  },
  // No `bridge` tool: the table comes from the bridge-vlan sections of the network config.
  'n-vlanconfig': fx => {
    fx.files[sys(bridge, 'bridge/vlan_filtering')] = '1';
    editUci(fx, 'uci_network.json', v => {
      v.bv10 = { '.type': 'bridge-vlan', '.name': 'bv10', '.anonymous': true, device: bridge, vlan: '10', ports: [`${A}:t`, `${B}:u*`, `${C}:u`] };
      v.bv20 = { '.type': 'bridge-vlan', '.name': 'bv20', '.anonymous': true, device: bridge, vlan: '20', ports: [`${A}:t`] };
      v.bvother = { '.type': 'bridge-vlan', '.name': 'bvother', '.anonymous': true, device: 'br-other', vlan: '99', ports: [`${D}:u`] };
    });
    return fx;
  },
  // An older board: the switch ports are not network devices but are driven through swconfig. A conduit is the CPU port's netdev
  // and carries VLAN devices <conduit>.1 (LAN, bridged) and <conduit>.2 (WAN).
  'n-swconfig': fx => {
    const cpu = conduits[0];
    for (const n of dsaNames) delete fx.devices[n];
    // A VLAN device on the CPU netdev with VLAN id `vid`, a member of the bridge when `bridged`.
    const vlanDev = (vid, bridged) => ({ devtype: 'vlan', parent: cpu, vid, present: true, up: true, carrier: true, macaddr: '94:83:c4:a2:15:c4', statistics: { rx_bytes: 100, tx_bytes: 100 }, ...(bridged ? { bridge: bridge } : {}) });
    fx.devices[`${cpu}.1`] = vlanDev(1, true);
    fx.devices[`${cpu}.2`] = vlanDev(2, false);
    fx.devices[bridge]['bridge-members'] = [`${cpu}.1`];
    fx.files['/etc/board.json'] = JSON.stringify({
      model: { id: 'old,router', name: 'Old Router' },
      network: { lan: { device: 'br-lan', protocol: 'static' }, wan: { device: `${cpu}.2`, protocol: 'dhcp' } },
      switch: { switch0: { enable: true, reset: true, ports: [
        { num: 0, device: cpu, need_tag: false, want_untag: false },
        { num: 1, role: 'wan', index: 0 }, { num: 2, role: 'lan', index: 0 }, { num: 3, role: 'lan', index: 1 }, { num: 4, role: 'lan', index: 2 }, { num: 5, role: 'lan', index: 3 },
      ], roles: [{ role: 'lan', ports: '2 3 4 5', device: `${cpu}.1` }, { role: 'wan', ports: '1', device: `${cpu}.2` }] } },
    });
    fx.raw['swconfig_list.txt'] = 'Found: switch0 - ag71xx-mdio.1\n';
    fx.raw['swconfig_dev_switch0_help.txt'] = 'switch0: ar8327(ag71xx-mdio.1), ports: 6 (cpu @ 0), vlans: 128\n     --switch\n     Attribute 1 (int): enable_vlan (Enable VLAN mode)\n';
    fx.raw['swconfig_dev_switch0_show.txt'] = [
      'Global attributes:', '\tenable_vlan: 1', '\tarl_aging: 1',
      'Port 0:', '\tpvid: 1', '\tlink: port:0 link:up speed:1000baseT full-duplex txflow rxflow',
      'Port 1:', '\tpvid: 2', '\tlink: port:1 link:up speed:1000baseT full-duplex',
      'Port 2:', '\tpvid: 1', '\tlink: port:2 link:up speed:100baseT half-duplex',
      'Port 3:', '\tpvid: 1', '\tlink: port:3 link:down',
      'Port 4:', '\tpvid: 1', '\tlink: port:4 link:down',
      'Port 5:', '\tpvid: 1', '\tlink: port:5 link:down',
      'VLAN 1:', '\tvlan: 1', '\tvid: 1', '\tports: 0t 2 3 4 5',
      'VLAN 2:', '\tvlan: 2', '\tvid: 2', '\tports: 0t 1',
      '',
    ].join('\n');
    return fx;
  },
  // The commands of the cable-test calls (run by cable-harness.uc, see CABLE_CASES): of the five tested ports the first is intact,
  // the second has pairs C and D open, the third a short 12.5 m away, the fourth a PHY that cannot test and the fifth output that is
  // not a result. The ports that must be refused have an intact result as well, so a refused call that ran anyway shows up as ok.
  'n-cable': fx => {
    // The fixture file of the cable-test command of port `p`.
    const file = p => `timeout_30_ethtool_cable_test_${stem(p)}_2_1.txt`;
    // The output of a finished cable test of port `p` with the given result lines.
    const done = (p, lines) => `Cable test started for device ${p}.\nCable test completed for device ${p}.\n${lines.join('\n')}\n`;
    // The output for a port whose four pairs are intact.
    const intact = p => done(p, ['A', 'B', 'C', 'D'].map(x => `Pair ${x} code OK`));
    const [p1, p2, p3, p4, p5] = cablePorts;
    fx.raw[file(p1)] = intact(p1);
    fx.raw[file(p2)] = done(p2, ['Pair A code OK', 'Pair B code OK', 'Pair C code Open Circuit', 'Pair D code Open Circuit']);
    fx.raw[file(p3)] = done(p3, ['Pair A code OK', 'Pair B code Short within Pair', 'Pair B, fault length: 12.50m', 'Pair C code OK', 'Pair D code OK']);
    fx.raw[file(p4)] = 'netlink error: PHY driver does not support cable testing\nnetlink error: Not supported\n';
    fx.raw[file(p5)] = 'something odd happened\n';
    for (const p of [conduits[0], bridge, 'nosuch']) fx.raw[file(p)] = intact(p);
    // The restart of the first port; the CPU link has one too, so a refused restart that ran anyway would show up as ok.
    fx.devices[p1].up = true;
    for (const p of [p1, conduits[0]]) fx.raw[`ip_link_set_dev_${stem(p)}_down_sleep_3_ip_link_set_dev_${stem(p)}_up_.txt`] = '\n';
    fx.raw['cable-cases.json'] = JSON.stringify(CABLE_CASES);
    return fx;
  },

  // ── Wi-Fi radios ──
  'r-down': fx => {
    const w = wireless(fx);
    w[radio5g] = { up: false, pending: false, retry_setup_failed: false, disabled: false, autostart: true, interfaces: [] };
    setWireless(fx, w);
    return fx;
  },
  'r-dfs': fx => { const k = `hostapd_${stem(ap5g)}_get_status.json`; fx.raw[k] = JSON.stringify({ ...JSON.parse(fx.raw[k]), status: 'DFS' }); return fx; },
  'r-channel': fx => {
    const freq = 2407 + 5 * newChannel;
    fx.uci[radio2g].channel = String(channel2g);
    const info = `iw_dev_${stem(ap2g)}_info.txt`, survey = `iw_dev_${stem(ap2g)}_survey_dump.txt`;
    fx.raw[info] = fx.raw[info].replace(/channel \d+ \(\d+ MHz\), width: \d+ MHz(, center1: \d+ MHz)?/, `channel ${newChannel} (${freq} MHz), width: 20 MHz`);
    fx.raw[survey] = fx.raw[survey].replace(new RegExp(`(frequency:\\s+${2407 + 5 * channel2g} MHz) \\[in use\\]`), '$1')
      .replace(new RegExp(`(frequency:\\s+${freq} MHz)`), '$1 [in use]');
    return fx;
  },
  'r-disabled': fx => {
    fx.uci[radio5g].disabled = '1';
    const w = wireless(fx);
    w[radio5g] = { up: false, pending: false, retry_setup_failed: false, disabled: true, autostart: true, interfaces: [] };
    setWireless(fx, w);
    return fx;
  },
  'r-newssid': fx => {
    fx.uci.guest_2g = { '.type': 'wifi-iface', '.name': 'guest_2g', '.index': 99, device: radio2g, mode: 'ap', ssid: 'guest', network: 'guest', encryption: 'none', key: CANARY };
    return fx;
  },
  // A radio on a PCIe card, whose UCI path has no `platform/` prefix while the phy's device path in sysfs does
  // (like the AVM FRITZ!Repeater 3000): the radio is down, so the phy can only be found from the path.
  'r-pci': fx => {
    const phy = phyOf(ap5g), at = 'soc/40000000.pcie/pci0000:00/0000:00:00.0/0000:01:00.0';
    const link = Object.keys(fx.raw).find(k => /sys_class_ieee80211.*readlink.*\.txt$/.test(k));
    if (!link) throw new Error('no readlink fixture for ieee80211');
    fx.raw[link] = fx.raw[link].replace(new RegExp(`^${phy}\\t.*$`, 'm'), `${phy}\t/sys/devices/platform/${at}`);
    // Every radio of that phy (a chip with several radios has one) moves to the card.
    const w = wireless(fx);
    for (const [name, r] of Object.entries(w)) if (r.interfaces.some(i => i.ifname && phyOf(i.ifname) === phy)) fx.uci[name].path = at;
    w[radio5g] = { up: false, pending: false, retry_setup_failed: false, disabled: false, autostart: true, interfaces: [] };
    setWireless(fx, w);
    return fx;
  },
  // One phy with three radios in place of the router's: the 2.4 GHz radio is named by its `radio` option, the 5 GHz one
  // is found by its band, and the 6 GHz one is named. Survey and scan answers hold all three bands.
  'r-multiradio': fx => {
    const bands = [['radio0', '2g', '0', 2437], ['radio1', '5g', null, 5180], ['radio2', '6g', '2', 6135]];
    const survey = ['Survey data from ap', ...[2412, 2437, 5180, 5500, 5955, 6135].flatMap(f => {
      const used = bands.find(b => b[3] === f);
      return ['Survey data from ap', `\tfrequency:\t\t\t${f} MHz${used ? ' [in use]' : ''}`, ...(used ? ['\tnoise:\t\t\t\t-90 dBm', `\tchannel active time:\t\t${f} ms`, '\tchannel busy time:\t\t100 ms'] : [])];
    }), ''].join('\n');
    const scan = [[2412, '01'], [5500, '02'], [5955, '03']].map(([f, id]) => [`BSS aa:bb:cc:00:00:${id}(on ap)`, `\tfreq: ${f}`, '\tsignal: -50.00 dBm', `\tSSID: net-${f}`].join('\n')).join('\n') + '\n';
    const uci = {}, status = {};
    bands.forEach(([name, band, radio, freq], i) => {
      const ifname = `phy0.${i}-ap0`, section = `ap_${band}`, s = stem(ifname);
      uci[name] = { '.type': 'wifi-device', '.name': name, '.index': i, band, channel: 'auto', htmode: 'EHT40', path: 'soc/11300000.pcie', ...(radio != null ? { radio } : {}) };
      uci[section] = { '.type': 'wifi-iface', '.name': section, '.index': 10 + i, device: name, mode: 'ap', ssid: 'multi', network: 'lan', encryption: 'sae', key: CANARY };
      status[name] = { up: true, pending: false, disabled: false, interfaces: [{ section, ifname }] };
      fx.files[sys(ifname, 'phy80211/name')] = 'phy0\n';
      fx.raw[`iw_dev_${s}_info.txt`] = `Interface ${ifname}\n\tchannel 1 (${freq} MHz), width: 20 MHz\n\ttxpower 20.00 dBm\n`;
      fx.raw[`iw_dev_${s}_survey_dump.txt`] = survey;
      fx.raw[`iwinfo_${s}_info.txt`] = `${ifname} ESSID: "multi"\n         Type: nl80211  HW Mode(s): 802.11be\n         Hardware: 0x14c3:0x7990 0x14c3:0x6639 [MediaTek MT7996E]\n`;
      fx.raw[`iw_dev_${s}_scan_ap_force.txt`] = scan;
    });
    fx.uci = uci;
    fx.raw['iw_phy_phy0_info.txt'] = multiRadioDump();
    setWireless(fx, status);
    fx.raw['scan-cases.json'] = JSON.stringify(bands.map(([name]) => ({ id: name, method: 'scan', args: { radio: name } })));
    return fx;
  },

  // ── Mesh ──
  // A second peer whose link is only LISTEN and which is a gate, a path through the first peer, and an unresolved path.
  'm-twopeers': fx => {
    const dump = fx.raw[DUMP];
    const peer = dump.match(/^Station ([0-9a-f:]{17})/m)?.[1];
    if (!peer) throw new Error('no mesh peer captured');
    const second = dump.slice(dump.indexOf('Station '))
      .replace(/^Station [0-9a-f:]{17}/, 'Station aa:bb:cc:dd:ee:01')
      .replace(/(mesh plink:\s+)\S+/, '$1LISTEN').replace(/(mesh connected to gate:\s+)no/, '$1yes');
    fx.raw[DUMP] = dump.trimEnd() + '\n' + second.trimEnd() + '\n';
    fx.raw[MPATH] = fx.raw[MPATH].trimEnd()
      + `\naa:bb:cc:dd:ee:01 ${peer} ${meshIf}\t0\t222\t0\t1500\t0\t0\t0x15\t2\t1`
      + `\n5a:00:00:00:00:01 00:00:00:00:00:00 ${meshIf}\t0\t0\t0\t0\t1600\t4\t0x0\t0\t0\n`;
    return fx;
  },
  'm-weak': fx => {
    fx.raw[DUMP] = fx.raw[DUMP]
      .replace(/(signal:\s+)-\d+/, '$1-82').replace(/(signal avg:\s+)-\d+/, '$1-82')
      .replace(/(tx failed:\s+)\d+/, '$1600').replace(/(tx packets:\s+)\d+/, '$11000');
    return fx;
  },
  'm-fwdoff': fx => {
    const k = Object.keys(fx.raw).find(n => n.includes('get_mesh_param') && n.endsWith('.txt'));
    if (!k) throw new Error('no mesh_param fixture');
    fx.raw[k] = fx.raw[k].replace(/^mesh_fwding=.*$/m, 'mesh_fwding=0');
    return fx;
  },
  'm-nopeer': fx => { fx.raw[DUMP] = ''; return fx; },
  'm-down': fx => {
    const w = wireless(fx);
    for (const r of Object.values(w)) r.interfaces = r.interfaces.filter(i => i.section !== meshSection);
    setWireless(fx, w);
    return fx;
  },
  'm-nomesh': fx => { delete fx.uci[meshSection]; return fx; },

  // ── WireGuard ──
  // The connected peer has not shaken hands for a long time; a roaming peer connects now.
  'w-stale': fx => {
    wgSet(fx, 'latest_handshakes', wgSite.public_key, nowS() - 1000);
    return fx;
  },
  'w-down': fx => { fx.raw['wg_show_interfaces.txt'] = '\n'; return fx; },
  // A peer the kernel has but the configuration does not (added with `wg set`).
  'w-newpeer': fx => {
    fx.raw[wgFile('peers')] = `${fx.raw[wgFile('peers')].trimEnd()}\n${NEWKEY}\n`;
    wgSet(fx, 'endpoints', NEWKEY, '203.0.113.7:51820');
    wgSet(fx, 'allowed_ips', NEWKEY, '10.99.0.2/32');
    wgSet(fx, 'latest_handshakes', NEWKEY, nowS() - 5);
    wgSet(fx, 'transfer', NEWKEY, '1000\t2000');
    wgSet(fx, 'persistent_keepalive', NEWKEY, 'off');
    return fx;
  },
  'w-noroutes': fx => { editUci(fx, 'uci_network.json', v => { for (const s of Object.values(v)) if (s.public_key === wgSite.public_key) s.route_allowed_ips = '0'; }); return fx; },
  'w-nozone': fx => {
    editUci(fx, 'uci_firewall.json', v => { for (const s of Object.values(v)) if (s['.type'] === 'zone') s.network = [].concat(s.network ?? []).filter(n => n !== wgIf); });
    return fx;
  },
  'w-nowg': fx => {
    editUci(fx, 'uci_network.json', v => { for (const [k, s] of Object.entries(v)) if (k === wgIf || s['.type'] === `wireguard_${wgIf}`) delete v[k]; });
    fx.raw['wg_show_interfaces.txt'] = '\n';
    return fx;
  },

  // ── Firewall ──
  'f-stopped': fx => { fx.raw[nftFile] = ''; return fx; },
  // A port forward from the Internet: the UCI section plus the nft rule firewall4 would have loaded for it.
  'f-redirect': fx => {
    editUci(fx, 'uci_firewall.json', v => { v.cfgweb = { '.type': 'redirect', '.name': 'cfgweb', '.anonymous': true, '.index': 99, name: 'Web', src: 'wan', dest: 'lan', proto: ['tcp'], src_dport: '8080', dest_ip: '192.168.1.10', dest_port: '80', target: 'DNAT' }; });
    nftAdd(fx, 'dstnat', '!fw4: Web', 7, 700);
    return fx;
  },
  // The Internet-facing zone accepts everything to the router, and a rule opens all TCP/UDP ports from it.
  'f-exposed': fx => {
    editUci(fx, 'uci_firewall.json', v => {
      for (const s of Object.values(v)) if (s['.type'] === 'zone' && s.name === fwWan) s.input = 'ACCEPT';
      v.cfgall = { '.type': 'rule', '.name': 'cfgall', '.anonymous': true, '.index': 98, name: 'Open-All', src: fwWan, target: 'ACCEPT' };
    });
    return fx;
  },
  'f-disabled': fx => { editUci(fx, 'uci_firewall.json', v => { for (const s of Object.values(v)) if (s.name === 'Allow-Ping') s.enabled = '0'; }); return fx; },
  // An unnamed rule is commented `@rule[N]` by firewall4, N counting rule sections in configuration order.
  'f-anonymous': fx => {
    editUci(fx, 'uci_firewall.json', v => { v.cfganon = { '.type': 'rule', '.name': 'cfganon', '.anonymous': true, '.index': 97, src: fwWan, proto: ['tcp'], dest_port: '2222', target: 'ACCEPT' }; });
    nftAdd(fx, `input_${fwWan}`, `!fw4: @rule[${fwRuleCount}]`, 3, 300);
    return fx;
  },
  'f-unzoned': fx => {
    editUci(fx, 'uci_firewall.json', v => { for (const s of Object.values(v)) if (s['.type'] === 'zone' && s.name === 'lan') s.network = [].concat(s.network).filter(n => n !== 'lan100'); });
    return fx;
  },
  'f-conntrack': fx => { fx.files['/proc/sys/net/netfilter/nf_conntrack_count'] = '60000\n'; return fx; },

  // ── Logs ──
  // A secret in a daemon line and in a kernel line, an unparsable line, an unknown severity, a kernel line of
  // another facility and one without a priority prefix.
  'l-odd': fx => {
    fx.raw[sysLog] += `Wed Nov 11 12:00:00 2026 daemon.err pppd[99]: auth failed password=${CANARY} user=x\n`
      + 'this line has no syslog header and is kept whole\n'
      + 'Wed Nov 11 12:00:01 2026 daemon.bogus odd[1]: unknown severity\n';
    fx.raw[kernLog] += `<3>[ 9999999.000000] driver key: ${CANARY}\n<30>[ 9999999.500000] daemon-ish kernel line\nraw line without a prefix\n`;
    return fx;
  },
  'l-empty': fx => { fx.raw[sysLog] = ''; fx.raw[kernLog] = ''; return fx; },
  // The system log of 500 lines is longer than the output cap of one command: the plugin asks again for 60% of the complete lines
  // that fit and reports that number as the limit. The kernel log is cut too and is read again through `tail`.
  'l-big': fx => {
    const lines = fx.raw[sysLog].split('\n').filter(Boolean);
    const fewer = Math.max(1, Math.floor((lines.length - 1) * 0.6));
    fx.raw['logread_l_500.result.json'] = JSON.stringify({ code: 0, truncated: true });
    fx.raw[`logread_l_${fewer}.txt`] = lines.slice(-fewer).join('\n') + '\n';
    fx.raw['dmesg_r.result.json'] = JSON.stringify({ code: 0, truncated: true });
    fx.raw['dmesg_r_2_dev_null_tail_n_500.txt'] = fx.raw[kernLog].split('\n').filter(Boolean).slice(-500).join('\n') + '\n';
    return fx;
  },
};
//#endregion

//#region Sensors
// Fake /sys/class/thermal and /sys/class/hwmon trees for flab.sensors, which reads sysfs directly (run.ps1 points it at
// them). Both have the SoC zone and its hwmon twin; `s-fan` has one fan, running, and no throttling, `s-throttle` a fan
// without a tachometer, one without a PWM control and a throttling radio.
const zone = {
  'thermal/thermal_zone0/type': 'cpu-thermal', 'thermal/thermal_zone0/temp': 58000, 'thermal/thermal_zone0/policy': 'step_wise',
  'thermal/thermal_zone0/trip_point_0_type': 'active', 'thermal/thermal_zone0/trip_point_0_temp': 60000,
  'thermal/thermal_zone0/trip_point_1_type': 'critical', 'thermal/thermal_zone0/trip_point_1_temp': 115000,
  'hwmon/hwmon0/name': 'cpu_thermal', 'hwmon/hwmon0/temp1_input': 58000,
};
const cooler = (n, type, cur, max) => ({ [`thermal/cooling_device${n}/type`]: type, [`thermal/cooling_device${n}/cur_state`]: cur, [`thermal/cooling_device${n}/max_state`]: max });
const radioSensor = (n, name, temp, throttle) => ({ [`hwmon/hwmon${n}/name`]: name, [`hwmon/hwmon${n}/temp1_input`]: temp, [`hwmon/hwmon${n}/throttle1`]: throttle, [`hwmon/hwmon${n}/device/uevent`]: 'DRIVER=mt7996e' });
const SENSORS = {
  's-fan': {
    ...zone, ...cooler(0, 'pwm-fan', 2, 3), ...cooler(1, 'mt7996_phy0.0', 0, 99),
    'hwmon/hwmon1/name': 'pwmfan', 'hwmon/hwmon1/fan1_input': 2400, 'hwmon/hwmon1/pwm1': 150,
    ...radioSensor(2, 'mt7996_phy0.0', 61000, 0),
  },
  's-throttle': {
    ...zone, ...cooler(0, 'pwm-fan', 3, 3), ...cooler(1, 'mt7996_phy0.1', 5, 99),
    'hwmon/hwmon1/name': 'case-fan', 'hwmon/hwmon1/pwm2': 80, 'hwmon/hwmon2/name': 'tach', 'hwmon/hwmon2/fan1_input': 900,
    ...radioSensor(3, 'mt7996_phy0.1', 70000, 1),
  },
};
for (const [name, tree] of Object.entries(SENSORS)) {
  for (const [file, value] of Object.entries(tree)) {
    fs.mkdirSync(path.join(work, name, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(work, name, file), `${value}\n`);
  }
}
fs.writeFileSync(path.join(work, 'sensors.json'), JSON.stringify(Object.keys(SENSORS)));
//#endregion

//#region Write
function writeScenario(name, build) {
  const fx = build(baseFx());
  const dir = path.join(work, name);
  fs.mkdirSync(dir, { recursive: true });
  // Writes `data` to `file` in this scenario's directory.
  const put = (file, data) => fs.writeFileSync(path.join(dir, file), data);
  for (const [file, data] of Object.entries(fx.raw)) put(file, data);
  put('clock.txt', `${CLOCK}\n`);
  put('files.json', JSON.stringify(fx.files));
  put('network_device_status.json', JSON.stringify(fx.devices));
  put('uci_wireless.json', JSON.stringify({ values: fx.uci }));
  for (const b of Object.keys(fx.devices).filter(n => fx.devices[n].devtype === 'bridge')) put(`brforward_${b}`, brforward(fx, b));
}

for (const [name, build] of Object.entries(scenarios)) writeScenario(name, build);
fs.writeFileSync(path.join(work, 'scenarios.json'), JSON.stringify(Object.keys(scenarios)));

const wl = wireless(baseFx());
const meshSec = uci[meshSection];
const base = baseFx();
// The wired uplink when the wan interface runs on a VLAN device ("eth1.1036").
const wanVlan = Object.values(uciNet.values).find(s => s['.name'] === 'wan')?.device?.match(/^(.+)\.(\d+)$/);
const phyOfRadio = r => { const i = wl[r].interfaces.find(x => x.ifname); return i ? phyOf(i.ifname) : null; };
fs.writeFileSync(path.join(work, 'expect.json'), JSON.stringify({
  bridge,
  members: base.devices[bridge]['bridge-members'],
  learned: LEARNED, local: LOCAL,
  ports: ethNames,
  stpState: files[sys(bridge, 'bridge/stp_state')]?.trim(),
  timers: ['ageing_time', 'forward_delay', 'hello_time', 'max_age'].map(f => +files[sys(bridge, `bridge/${f}`)] / 100),
  board: {
    roles, dsa: dsaNames, conduits, jacks, wan: wanDev, copper, cages: dsaNames.filter(isCage),
    soc: chipOf(ofNode(conduits[0]).replace(/\/[^/]+$/, '')),
    switches: switches.map(s => ({ node: s.node, chip: s.chip, ports: s.ports, cpu: s.cpu })),
    switchPort: Object.fromEntries(dsaNames.map(n => [n, +ofNode(n).match(/port@(\d+)$/)[1]])),
    phy: phyFacts,
  },
  use: { A, B, C, D, E, cable: cablePorts, cleanPort, sfpModule, ap2g, ap5g, radio2g, radio5g, synth: SYNTH },
  wanVlan: wanVlan ? { device: wanVlan[0], parent: wanVlan[1], vid: wanVlan[2] } : null,
  radios: Object.keys(wl),
  radioPhy: Object.fromEntries(Object.keys(wl).map(r => [r, phyOfRadio(r)])),
  channel: { config: String(channel2g), live: newChannel, freq: 2407 + 5 * newChannel },
  maclist: Object.values(uci).flatMap(s => s.maclist ?? []),
  canary: CANARY,
  mesh: { section: meshSection, id: meshSec.mesh_id, ifname: meshIf },
  wg: { name: wgIf, peers: wgPeers.map(p => ({ name: p.description, key: p.public_key })), site: wgSite.public_key, siteName: wgSite.description, newKey: NEWKEY },
  fw: { zones: fwZones.map(z => z.name), wan: fwWan, rules: fwRuleCount, ruleNames: Object.values(uciFw).filter(s => s['.type'] === 'rule').map(s => s.name) },
}));
console.log(`built ${Object.keys(scenarios).join(', ')}, ${Object.keys(SENSORS).join(', ')}`);
//#endregion
