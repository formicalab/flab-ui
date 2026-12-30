// Checks the backend JSON produced for each scenario of the network-related plugins (flab.network, flab.radio,
// flab.mesh, flab.wireguard, flab.firewall, flab.logs), grouped by plugin, and that no secret is forwarded.
// Usage: node assert.mjs <dir with <scenario>.<plugin>.json files and expect.json>
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
// One plugin's output for a scenario, and the facts expect.json holds about the captured router.
const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
// The flab.network output of scenario `n`.
const net = n => read(`${n}.flab.network.json`);
// The flab.radio output of scenario `n`.
const rad = n => read(`${n}.flab.radio.json`);
// The flab.mesh output of scenario `n`.
const mesh = n => read(`${n}.flab.mesh.json`);
// The flab.wireguard output of scenario `n`.
const wg = n => read(`${n}.flab.wireguard.json`);
// The flab.firewall output of scenario `n`.
const fwr = n => read(`${n}.flab.firewall.json`);
// The flab.logs output of scenario `n`.
const lgs = n => read(`${n}.flab.logs.json`);
const expect = read('expect.json');
const { board, use } = expect;
let failed = 0;
// Prints PASS/FAIL for one condition (with detail on failure) and counts failures for the exit code.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };
// Lookups into a plugin's output: a port, a bridge (default: the captured one), one of its members, a radio.
const port = (d, n) => d.ports.find(p => p.name === n);
// Bridge `n` (default: the captured one) in network output `d`.
const bridgeOf = (d, n = expect.bridge) => d.bridges.find(b => b.name === n);
// Member port `n` of bridge `b` (default: the captured one).
const memberOf = (d, n, b = expect.bridge) => bridgeOf(d, b).members.find(m => m.name === n);
// Radio `n` in radio output `d`.
const radio = (d, n) => d.radios.find(r => r.name === n);
// Sum of an object's values; whether two lists hold the same items in any order.
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
// Whether lists `a` and `b` hold the same items in any order.
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

console.log('== network: base (real captured state) ==');
const base = net('base');
const bridge = bridgeOf(base);
check(same(base.ports.map(p => p.name), expect.ports), 'every Ethernet device is a port', base.ports.map(p => p.name).join());
check(/^(switch,)+(nic,)*conduit(,conduit)*$/.test(base.ports.map(p => p.role).join()) && same(base.ports.filter(p => p.role === 'switch').map(p => p.name), board.dsa) && same(base.ports.filter(p => p.role === 'conduit').map(p => p.name), board.conduits), 'switch ports first, then the adapters, then the CPU links', base.ports.map(p => `${p.name}:${p.role}`).join());
check(base.ports.filter(p => p.role === 'switch').map(p => p.name).join() === [...base.ports.filter(p => p.role === 'switch').map(p => p.name)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(), 'switch ports in natural order (lan2 before lan10)');
check(base.ports.every(p => typeof p.carrier === 'boolean' && p.stats && typeof p.stats.rx_bytes === 'number'), 'every port has link state and counters');
check(base.ports.every(p => !p.downshifted), 'no link is downshifted');
check(base.bridges.length === 1 && bridge && same(bridge.members.map(m => m.name), expect.members), 'one bridge with the configured members', JSON.stringify(bridge?.members.map(m => m.name)));
check(bridge.members.every(m => m.kind === (/^(phy|ap-mld)/.test(m.name) ? 'wifi' : 'ethernet')), 'members classified as Ethernet or Wi-Fi');
check(bridge.members.filter(m => m.kind === 'wifi').every(m => /^phy\d+$/.test(m.phy)), 'Wi-Fi members know their phy');
check(bridge.members.every(m => m.macs === (expect.learned[m.name] ?? 0) && m.local_macs === 2), 'learned and local MACs per member parsed from the forwarding table', JSON.stringify(bridge.members.map(m => [m.name, m.macs, m.local_macs])));
check(bridge.macs === sum(expect.learned), 'bridge total of learned MACs', String(bridge.macs));
check(bridge.stp === ['1', '2'].includes(expect.stpState) && bridge.stp_userspace === (expect.stpState === '2') && bridge.bridge_id && (bridge.stp_userspace ? bridge.root_id === null && bridge.is_root === null : typeof bridge.root_id === 'string'), 'STP data as the router runs it (kernel or user space)', JSON.stringify([bridge.stp, bridge.stp_userspace, bridge.root_id, bridge.is_root]));
check(JSON.stringify([bridge.ageing_time, bridge.forward_delay, bridge.hello_time, bridge.max_age]) === JSON.stringify(expect.timers), 'STP timers converted from kernel ticks to seconds', JSON.stringify([bridge.ageing_time, bridge.forward_delay, bridge.hello_time, bridge.max_age]));
check(base.vlans.length >= 1 && base.vlans.every(v => v.parent && v.vid), 'VLAN devices listed with parent and VID');
check(base.ports.filter(p => p.vlans.length).every(p => p.vlans.every(v => v.parent === p.name)) && bridge.vlans.every(v => v.parent === bridge.name), 'VLAN devices attached to their parent');
check(bridge.members.some(m => m.kind === 'wifi' && m.ssid), 'Wi-Fi members show their SSID from hostapd');
check(Array.isArray(base.zones) && base.zones.every(z => z.name && Array.isArray(z.networks) && Array.isArray(z.forwards) && ['input', 'output', 'forward'].every(k => /^(ACCEPT|REJECT|DROP)$/.test(z[k]))), 'firewall zones with their networks, policies and allowed forwardings', JSON.stringify(base.zones));
check(base.zones.some(z => z.networks.includes('lan') && z.input === 'ACCEPT') && base.zones.some(z => z.masq === true && z.networks.includes('wan')), 'the LAN zone accepts input, the WAN zone does NAT');
check(base.dhcp && Object.values(base.dhcp).length >= 1 && Object.values(base.dhcp).every(d => typeof d.v4 === 'string' && typeof d.v6 === 'string' && typeof d.ra === 'string'), 'DHCP and router-advertisement service per interface', JSON.stringify(base.dhcp));
check(base.dhcp.lan?.v4 === 'server' && base.dhcp.lan.start > 0 && base.dhcp.lan.limit > 0, 'DHCPv4 pool of the LAN interface');
check(!JSON.stringify(base).includes(expect.canary), 'no secret in the network output');

console.log('== network: hardware of the ports ==');
check(base.ports.every(p => p.hardware?.driver), 'every port reports its driver', JSON.stringify(base.ports.map(p => p.hardware?.driver)));
const conduitPorts = base.ports.filter(p => p.role === 'conduit');
check(board.dsa.every(n => (port(base, n).hardware.switch ?? '').includes(board.switches.find(s => s.ports.includes(n)).chip)), 'switch ports name their switch chip from the device tree', JSON.stringify(base.ports.filter(p => p.role === 'switch').map(p => p.hardware.switch)));
// Whether the reported PHY of port `n` is the one expected (see expect.board.phy).
const phyOk = n => {
  const want = board.phy[n], got = port(base, n).hardware.phy;
  if (!want) return got === undefined;
  return got != null && got.address === want.address && (want.name ? got.name === want.name && got.bus === want.bus : got.name.includes(want.chip));
};
check(board.dsa.every(phyOk), 'PHYs matched by phy-handle, else the switch\'s own at the port\'s address; an optical cage gets none', JSON.stringify(board.dsa.filter(n => !phyOk(n)).map(n => [n, board.phy[n], port(base, n).hardware.phy])));
check(base.ports.filter(p => p.role !== 'switch' && p.hardware.phy).every(p => p.hardware.phy.name), 'adapters with an attached PHY name it');
check(conduitPorts.every(p => !p.hardware.phy && (p.hardware.soc ?? '').includes(board.soc)), 'the CPU links have no PHY and name the SoC MAC (they must not borrow a switch PHY with the same address)', JSON.stringify(conduitPorts.map(p => p.hardware)));

console.log('== network: wiring (topology data) ==');
check(base.switches.length === board.switches.length && board.switches.every(s => { const got = base.switches.find(x => x.node === s.node); return got && got.label.includes(s.chip) && same(got.ports, s.ports); }), 'one switch per switch chip with its DSA ports', JSON.stringify(base.switches));
check(board.switches.every(s => JSON.stringify(base.switches.find(x => x.node === s.node).cpu_ports.map(c => [c.port, c.conduit, c.speed, c.mode])) === JSON.stringify(s.cpu.map(c => [c.port, c.conduit, c.speed, c.mode]))), 'CPU ports, their conduits, mode and speed from the device tree', JSON.stringify(base.switches.map(s => s.cpu_ports)));
check(board.dsa.every(n => port(base, n).hardware.switch_port === board.switchPort[n]), 'switch port numbers (reg) per user port', JSON.stringify(base.ports.map(p => [p.name, p.hardware.switch_port])));
check(base.ports.every(p => JSON.stringify(p.board ?? null) === JSON.stringify(board.roles[p.name] ?? null)), 'LAN/WAN role and order from /etc/board.json', JSON.stringify(base.ports.map(p => [p.name, p.board])));
check(base.model && typeof base.model === 'string', 'board model name', String(base.model));
check(typeof base.tunlinks === 'object' && Object.values(base.tunlinks).every(v => typeof v === 'string') && Object.keys(base.tunlinks).every(k => /^xfrm\d+$|^[a-z]/.test(k)), 'tunnel underlays (tunlink) from UCI, interface names only', JSON.stringify(base.tunlinks));

console.log('== network: PHY matching ==');
const phys = net('n-phyhandle');
const synth = port(phys, use.A).hardware.phy;
check(synth?.name === use.synth.name && synth.bus === use.synth.bus && synth.address === use.synth.address, 'a PHY named by phy-handle wins over the port\'s PHY address, and an MDIO bus with a colon in its name is listed', JSON.stringify(synth));
check(port(phys, use.B).hardware.sfp_dt === true && port(phys, use.B).hardware.phy === undefined && port(phys, use.C).hardware.phy?.name === use.synth.name, 'an SFP cage gets no PHY guessed from its address (a plain port at the same address does)', JSON.stringify([port(phys, use.B).hardware, port(phys, use.C).hardware.phy]));

console.log('== network: a different router ==');
const other = net('n-board');
const four = board.copper.slice(0, 4);
check(other.model === 'Other Router' && same(other.switches.flatMap(s => s.ports), four), 'model and port count follow the board', JSON.stringify([other.model, other.switches.map(s => s.ports)]));
check([...four].reverse().every((n, i) => port(other, n).board.index === i) && port(other, board.wan).board.index === 4, 'jack order follows the board file', JSON.stringify(other.ports.map(p => [p.name, p.board?.index])));

console.log('== network: a router without ethtool (small repeater) ==');
const bare = net('n-noethtool');
check(bare.ports.every(p => p.role === 'switch' || p.role === 'nic' || p.role === 'conduit') && bare.ports.filter(p => p.role === 'switch').every(p => p.hardware?.driver === 'test-switch' && p.hardware.switch === port(base, p.name).hardware.switch), 'the driver comes from the device link and the switches are still found', JSON.stringify(bare.ports.map(p => [p.name, p.role, p.hardware?.driver])));
const bareConduit = port(bare, board.conduits[0]);
check(bareConduit.hardware?.driver === 'test-mac' && bareConduit.hardware.of_node === port(base, board.conduits[0]).hardware.of_node, 'the SoC MAC finds its device-tree node through its parent device', JSON.stringify(bareConduit.hardware));
check(bare.switches.length === base.switches.length && bare.switches.every(s => JSON.stringify(s.cpu_ports.map(c => c.conduit)) === JSON.stringify(base.switches.find(x => x.node === s.node).cpu_ports.map(c => c.conduit))), 'each switch still reaches its conduit', JSON.stringify(bare.switches));

console.log('== network: a router without a switch ==');
const nodsa = net('n-nodsa');
check(nodsa.switches.length === 0 && same(nodsa.ports.map(p => p.name), expect.ports.filter(n => !board.dsa.includes(n))) && nodsa.ports.every(p => p.role === 'nic'), 'plain MACs, no switch', JSON.stringify([nodsa.switches, nodsa.ports.map(p => [p.name, p.role])]));
const withProblems = base.ports.filter(p => (p.stats.rx_errors + p.stats.tx_errors + p.stats.rx_crc_errors + p.stats.rx_dropped + p.stats.tx_dropped) > 0);
check(withProblems.length >= 1 && withProblems.every(p => p.diagnostics && Object.keys(p.diagnostics.counters).length), 'ports with errors or drops carry a breakdown of non-zero counters', withProblems.map(p => p.name).join());
check(base.ports.filter(p => !withProblems.includes(p)).every(p => p.diagnostics === undefined), 'clean ports carry none (no needless work)');
check(withProblems.every(p => !('rx_bytes' in p.diagnostics.counters) && !('tx_packets' in p.diagnostics.counters)), 'traffic totals are not mistaken for errors');
check(base.ports.every(p => p.stats && Object.keys(p.stats).length > 11), 'all kernel counters are passed through', String(Object.keys(base.ports[0].stats).length));

console.log('== network: kernel spanning tree with a root elsewhere ==');
const kbridge = bridgeOf(net('n-kstp'));
check(kbridge.stp === true && kbridge.stp_userspace === false && kbridge.bridge_id && kbridge.root_id && kbridge.root_id !== kbridge.bridge_id, 'STP data present', JSON.stringify([kbridge.stp, kbridge.root_id]));
const rootMember = kbridge.members.find(m => m.brport?.port_no === kbridge.root_port);
check(kbridge.is_root === false && rootMember?.name === use.A && kbridge.root_port_name === use.A && rootMember.brport.role === 'root', 'root port found by port number', `${kbridge.root_port_name} / ${rootMember?.name}`);
check(kbridge.members.filter(m => m !== rootMember).every(m => ['designated', 'disabled'].includes(m.brport.role)), 'other members are designated or disabled', JSON.stringify(kbridge.members.map(m => m.brport.role)));

console.log('== network: spanning tree in user space ==');
const ubridge = bridgeOf(net('n-ustp'));
check(ubridge.stp === true && ubridge.stp_userspace === true && ubridge.root_id === null && ubridge.is_root === null && ubridge.root_port === null && ubridge.root_path_cost === null && ubridge.root_port_name === null, 'stp_state 2 is STP run in user space: no root is claimed from the kernel fields', JSON.stringify([ubridge.stp, ubridge.stp_userspace, ubridge.root_id, ubridge.is_root, ubridge.root_port_name]));
check(ubridge.members.every(m => m.brport.role === (m.brport.state === 0 ? 'disabled' : null)) && ubridge.members.some(m => m.name === use.E && m.brport.role === 'disabled'), 'no port roles are inferred, apart from a disabled port', JSON.stringify(ubridge.members.map(m => [m.name, m.brport.role])));

console.log('== network: link down ==');
const down = net('n-linkdown');
check(port(down, use.A).carrier === false && port(down, use.A).speed === null && port(down, use.A).duplex === null, 'port reports no link, no speed');
check(port(down, use.A).brport.state_name === 'disabled' && port(down, use.A).brport.role === 'disabled', 'STP state follows the link');
check(down.ports.length === base.ports.length && port(down, use.B).carrier === true, 'other ports unchanged');

console.log('== network: downshifted link ==');
const slow = net('n-downshift');
check(port(slow, use.B).downshifted === true && port(slow, use.B).speed === 100, 'a 100 Mbit/s link on a gigabit-capable pair is flagged', JSON.stringify([port(slow, use.B).speed, port(slow, use.B).downshifted]));
check(!port(slow, use.A).downshifted, 'healthy links are not flagged');

console.log('== network: this bridge is the STP root ==');
const root = net('n-root');
check(bridgeOf(root).is_root === true && bridgeOf(root).root_port_name == null, 'root bridge, no root port');
check(bridgeOf(root).members.every(m => m.brport.role !== 'root'), 'no member is a root port');

console.log('== network: blocked port and topology change ==');
const blocked = net('n-blocked');
check(memberOf(blocked, use.ap5g).brport.state_name === 'blocking' && memberOf(blocked, use.ap5g).brport.role === 'alternate', 'blocked port is an alternate port');
check(bridgeOf(blocked).topology_change === true, 'topology change flag');

console.log('== network: STP off ==');
const nostp = net('n-nostp');
check(bridgeOf(nostp).stp === false && bridgeOf(nostp).members.every(m => m.brport.role === undefined), 'no STP roles are invented when STP is off');

console.log('== network: VLAN filtering ==');
check(bridgeOf(net('n-vlanfilter')).vlan_filtering === true && bridgeOf(net('n-vlanfilter')).default_pvid === 1, 'VLAN filtering and default PVID');

console.log('== network: a second bridge appears ==');
const two = net('n-newbridge');
check(two.bridges.length === 2 && two.bridges.some(b => b.name === 'br-guest'), 'new bridge discovered');
check(bridgeOf(two, 'br-guest').members.map(m => m.name).join() === use.E && !bridgeOf(two).members.some(m => m.name === use.E), 'a port moved to the new bridge');
check(port(two, use.E).bridge === 'br-guest', 'the port reports its new bridge');
check(bridgeOf(two, 'br-guest').is_root === true, 'new bridge computed from its own data');

console.log('== network: bridge port number above 255 ==');
const high = net('n-highport');
check(memberOf(high, use.E).macs === 4 && memberOf(high, use.B).macs === expect.learned[use.B], 'high byte of the port number is honored', JSON.stringify([memberOf(high, use.E).macs, memberOf(high, use.B).macs]));

console.log('== network: a MAC in two VLANs ==');
const dup = bridgeOf(net('n-dupmac'));
check(dup.members.every(m => m.local_macs === expect.local && m.macs === (expect.learned[m.name] ?? 0) + (m.name === use.B ? 1 : 0)) && dup.macs === sum(expect.learned) + 1, 'each port and MAC counts once, a MAC seen on two ports once on each', JSON.stringify([dup.macs, dup.members.map(m => [m.name, m.macs, m.local_macs])]));

console.log('== network: netifd reports nothing ==');
const none = net('n-nodevices');
check(none.ports.length === 0 && none.bridges.length === 0 && none.vlans.length === 0, 'empty lists, no crash');

console.log('== network: a port starts logging errors ==');
const err = port(net('n-errors'), use.B);
check(err.diagnostics?.counters.rx_crc_errors === 5 && err.diagnostics.counters.rx_errors === 5, 'kernel counters', JSON.stringify(err.diagnostics));
check(err.diagnostics.driver.rx_crc_errors === 5 && !('rx_pp_alloc_slow' in err.diagnostics.driver) && !('tx_packets' in err.diagnostics.driver), 'driver counters: error-like ones only', JSON.stringify(err.diagnostics.driver));
check(err.diagnostics.log.length === 2 && /Link is Down/.test(err.diagnostics.log[0]), 'recent log lines about the port', JSON.stringify(err.diagnostics.log));
check(port(net('n-errors'), use.cleanPort).diagnostics === undefined, 'other ports unaffected');

console.log('== network: EEE, optical modules, cable test state (captured router) ==');
check(base.ports.every(p => p.eee === null || p.eee === false || (typeof p.eee.enabled === 'boolean' && typeof p.eee.active === 'boolean')), 'the EEE state is a pair of booleans, false when the driver has none or unknown', JSON.stringify(base.ports.map(p => [p.name, p.eee])));
check(base.ports.filter(p => !p.carrier).every(p => !p.eee?.active), 'a port without link never has EEE active');
const forced = port(net('n-forced'), use.B);
check(forced.eee === false && JSON.stringify(forced.flow) === '["rx","tx"]', 'a driver without EEE is reported as such, and forced pause frames are listed', JSON.stringify([forced.eee, forced.flow]));
check(base.ports.every(p => p.cable_test === null) && base.ports.every(p => p.sfp === null || typeof p.sfp.present === 'boolean'), 'nothing is known about cable tests until one has been tried, and a module is only reported for optical cages');
check(base.ports.every(p => p.type !== 'swconfig') && base.switches.every(s => s.kind !== 'swconfig'), 'a DSA router has no swconfig switch (the swconfig command found nothing)');

console.log('== network: optical modules ==');
const sfp = net('n-sfp');
const mod = port(sfp, use.sfpModule).sfp;
check(mod.present && mod.vendor === 'FS' && mod.part === 'SFP-GE-LX' && mod.revision === 'A' && mod.serial === 'G2010001234' && mod.date === '200101' && mod.identifier === 'SFP' && mod.connector === 'LC' && mod.type === 'Ethernet: 1000BASE-LX' && mod.wavelength_nm === 1310, 'the module is identified (vendor, part, serial, type, connector, wavelength); a repeated key keeps its first value', JSON.stringify(mod));
check(mod.diagnostics === true && mod.tx_power_dbm === -3.01 && mod.rx_power_dbm === -30 && mod.temperature_c === 41.5 && mod.voltage_v === 3.2958 && mod.tx_bias_ma === 18.502, 'the optical diagnostics are numbers');
check(JSON.stringify(mod.alarms) === '["Laser rx power low"]' && JSON.stringify(mod.warnings) === '["Laser rx power low"]', 'flags that read On are listed without the word alarm or warning; Off ones are not', JSON.stringify([mod.alarms, mod.warnings]));
check(JSON.stringify(port(sfp, use.C).sfp) === '{"present":false}', 'an empty cage is reported as no module');
const dac = port(sfp, use.D).sfp;
check(dac.present && dac.vendor === 'DAC-Maker' && dac.connector === 'Copper pigtail' && dac.diagnostics === false && dac.tx_power_dbm === null && dac.temperature_c === null, 'a direct-attach cable has no diagnostics, and what it lacks is null');
check(sfp.ports.filter(p => ![use.sfpModule, use.C, use.D, ...board.cages].includes(p.name)).every(p => p.sfp === null), 'ports that are not optical cages are never asked for a module');

console.log('== network: VLAN tables ==');
const vtab = bridgeOf(net('n-vlantable')).vlan_table;
// VLAN `v` of the kernel table.
const vlan = v => vtab.vlans.find(x => x.vid === v);
check(vtab.source === 'kernel' && vtab.vlans.map(v => v.vid).join() === '1,20,30', 'the kernel table (bridge vlan show) lists each VLAN once, with continuation lines', JSON.stringify(vtab));
check(vlan(1).ports.map(p => `${p.name}${p.pvid ? ':pvid' : ''}${p.tagged ? ':t' : ':u'}`).join() === `${use.A}:pvid:u,${use.B}:pvid:u,${expect.bridge}:pvid:u`, 'untagged and PVID flags of VLAN 1, the bridge itself included, a port that is not a member (eth9) left out', JSON.stringify(vlan(1).ports));
check(JSON.stringify(vlan(20).ports.map(p => [p.name, p.tagged])) === JSON.stringify([[use.A, true], [use.B, false]]) && JSON.stringify(vlan(30).ports.map(p => [p.name, p.tagged])) === JSON.stringify([[use.E, true]]), 'a port without the Untagged flag is tagged in that VLAN');
const vconf = bridgeOf(net('n-vlanconfig')).vlan_table;
check(vconf.source === 'config' && vconf.vlans.map(v => v.vid).join() === '10,20', 'without the bridge tool the table comes from the bridge-vlan sections, and another bridge\'s sections are ignored', JSON.stringify(vconf));
check(JSON.stringify(vconf.vlans[0].ports.map(p => `${p.name}:${p.tagged ? 't' : 'u'}${p.pvid ? '*' : ''}`)) === JSON.stringify([`${use.A}:t`, `${use.B}:u*`, `${use.C}:u`]), 'flags of a bridge-vlan port: t tagged, u untagged, * PVID', JSON.stringify(vconf.vlans[0].ports));
check(JSON.stringify(bridgeOf(net('n-vlanfilter')).vlan_table) === '{"source":null,"vlans":[]}', 'VLAN filtering without any VLAN is an empty table, not a missing one');

console.log('== network: a switch driven through swconfig ==');
const swc = net('n-swconfig');
const sw0 = swc.switches[0];
const cpuDev = board.conduits[0];
check(swc.switches.length === 1 && sw0.kind === 'swconfig' && sw0.label === 'AR8327' && sw0.node === 'swconfig:switch0' && sw0.vlan_enabled === true, 'the swconfig switch is found (no DSA switch remains), named after its driver', JSON.stringify(swc.switches.map(s => [s.node, s.label])));
check(sw0.ports.join() === 'port1,port2,port3,port4,port5' && sw0.cpu_ports.length === 1 && sw0.cpu_ports[0].port === 0 && sw0.cpu_ports[0].conduit === cpuDev, 'its user ports are the switch ports except the CPU port, whose netdev is the conduit', JSON.stringify([sw0.ports, sw0.cpu_ports]));
check(port(swc, cpuDev).role === 'conduit' && swc.ports.filter(p => p.type === 'swconfig').length === 5 && swc.ports.filter(p => p.role === 'switch').length === 5, 'the CPU netdev is a conduit, not a jack, and each user port is a switch port');
const [p1, p2, p3] = ['port1', 'port2', 'port3'].map(n => port(swc, n));
check(p1.carrier && p1.speed === 1000 && p1.duplex === 'full' && p2.carrier && p2.speed === 100 && p2.duplex === 'half' && !p3.carrier && p3.speed === null && p3.duplex === null, 'link, speed and duplex come from the link attribute', JSON.stringify([p1, p2, p3].map(p => [p.carrier, p.speed, p.duplex])));
check(p1.board.role === 'wan' && p2.board.role === 'lan' && p1.pvid === 2 && p2.pvid === 1, 'roles come from board.json and the PVID from the port');
check(p2.vlans.map(v => v.name).join() === `${cpuDev}.1` && p2.bridge === expect.bridge && p1.vlans.map(v => v.name).join() === `${cpuDev}.2` && !p1.bridge, 'a port takes its bridge and VLAN devices from the VLAN devices that carry its VLAN groups');
check(JSON.stringify(sw0.vlans) === '[{"vid":1,"ports":[{"name":"port2","tagged":false},{"name":"port3","tagged":false},{"name":"port4","tagged":false},{"name":"port5","tagged":false}]},{"vid":2,"ports":[{"name":"port1","tagged":false}]}]', 'VLAN groups list the user ports (the CPU port is left out)', JSON.stringify(sw0.vlans));
check(swc.ports.filter(p => p.type === 'swconfig').every(p => p.stats && Object.keys(p.stats).length === 0 && p.hardware.driver === 'swconfig' && p.hardware.switch_node === 'swconfig:switch0'), 'swconfig ports have no counters and say which switch they belong to');

console.log('== network: cable test (fixtures: no command runs) ==');
const cab = read('cable.json');
// The pairs of a cable-test result as "A:OK,B:OK,...".
const pairsOf = r => r.pairs?.map(p => `${p.pair}:${p.code}`).join();
const [c1, c2, c3, c4, c5] = use.cable.map(p => cab[p]);
check(c1.ok && c1.supported === true && pairsOf(c1) === 'A:OK,B:OK,C:OK,D:OK', 'an intact cable reads OK on all four pairs', JSON.stringify(c1));
check(c2.ok && pairsOf(c2) === 'A:OK,B:OK,C:Open Circuit,D:Open Circuit', 'open pairs are reported');
check(c3.ok && pairsOf(c3) === 'A:OK,B:Short within Pair,C:OK,D:OK' && c3.pairs[1].length_m === 12.5 && c3.pairs[0].length_m === null, 'a fault is reported with its distance', JSON.stringify(c3));
check(!c4.ok && c4.supported === false && /does not support cable testing/.test(c4.error) && !c4.pairs && cab.again.supported === false && cab.again.error === c4.error, 'a PHY that cannot test says so, and is remembered');
check(!c5.ok && c5.supported === null && /did not complete: something odd happened/.test(c5.error), 'output that is not a result is an error that quotes it');
const refused = [['conduit', /internal link/, board.conduits[0]], ['bridge', /not a physical/, expect.bridge], ['unknown', /not a physical/, 'nosuch'], ['injection', /not valid/, null], ['newline', /not valid/, null], ['number', /not valid/, null], ['none', /not valid/, null]];
check(refused.every(([id, re, name]) => cab[id].ok === false && re.test(cab[id].error) && cab[id].port === name && !cab[id].pairs), 'the SoC link, a bridge, an unknown name, a name with shell characters or a line break and missing or wrongly typed arguments are refused before any command (each has a fixture that would read intact), and an invalid name is not echoed', JSON.stringify(refused.map(([id]) => cab[id])));
check(cab.restart.ok && cab.restart.port === use.cable[0] && !cab['restart-conduit'].ok && /internal link/.test(cab['restart-conduit'].error), 'a port is restarted and the SoC link is not', JSON.stringify([cab.restart, cab['restart-conduit']]));

console.log('== radio: base (real captured state) ==');
const rb = rad('base');
check(same(rb.radios.map(r => r.name), expect.radios), 'every configured radio listed', rb.radios.map(r => r.name).join());
check(rb.regdomain?.country && rb.regdomain.dfs, 'regulatory domain parsed', JSON.stringify(rb.regdomain));
check(rb.radios.every(r => /^phy\d+$/.test(r.phy) && r.up === true && r.enabled === true), 'each radio mapped to its phy and running');
check(rb.radios.every(r => r.live?.channel > 0 && r.live.freq > 0 && r.live.width > 0 && r.live.txpower > 0), 'live channel, frequency, width and tx power');
check(rb.radios.every(r => r.survey?.freq === r.live.freq && r.survey.active > 0 && typeof r.survey.noise === 'number'), 'airtime survey of the channel in use', JSON.stringify(rb.radios.map(r => r.survey)));
check(rb.radios.every(r => r.antennas?.tx > 0 && r.standards.length && r.channels.length), 'antennas, standards and allowed channels');
check(rb.radios.every(r => r.channels.some(c => c.freq === r.live.freq)), 'the running channel is in the allowed list');
check(rb.radios.some(r => r.channels.some(c => c.dfs)) && rb.radios.some(r => r.channels.some(c => c.disabled)), 'DFS and disabled channels flagged');
check(rb.radios.every(r => /MediaTek/.test(r.hardware?.hardware ?? '') && !/0x[0-9a-f]{4}|\[/i.test(r.hardware.hardware)), 'chip name from iwinfo, without its PCI ids', JSON.stringify(rb.radios.map(r => r.hardware?.hardware)));
// The band a frequency (MHz) belongs to.
const bandOf = f => (f < 2500 ? '2g' : f < 5925 ? '5g' : f <= 7125 ? '6g' : '60g');
check(rb.radios.every(r => r.channels.every(c => bandOf(c.freq) === r.band) && bandOf(r.survey.freq) === r.band), 'each radio lists only its own band\'s channels, also on a phy with several radios', JSON.stringify(rb.radios.map(r => [r.band, r.channels.map(c => c.freq)])));
check(rb.radios.every(r => r.interfaces.length >= 1 && r.interfaces.every(i => i.up && i.ifname && i.bssid)), 'interfaces up with BSSID');
check(rb.radios.flatMap(r => r.interfaces).filter(i => i.mode === 'ap').every(i => i.bss_status === 'ENABLED' && typeof i.clients === 'number'), 'AP interfaces: BSS status and client count');
check(rb.radios.flatMap(r => r.interfaces).some(i => i.mode === 'mesh' && i.ssid), 'mesh interface listed with its mesh id');
check(rb.radios.flatMap(r => r.interfaces).every(i => typeof i.rx_bytes === 'number' && typeof i.tx_bytes === 'number'), 'interface counters');
check(rb.radios.flatMap(r => r.interfaces).filter(i => i.mode === 'ap').every(i => i.security && i.features), 'security label and feature flags');
const filtered = rb.radios.flatMap(r => r.interfaces).find(i => i.macfilter);
check(!expect.maclist.length || (filtered && filtered.macfilter.entries === expect.maclist.length && !('maclist' in filtered)), 'MAC filter: only the number of entries', JSON.stringify(filtered?.macfilter));

console.log('== radio: secrets ==');
const radioScenarios = ['base', 'r-down', 'r-dfs', 'r-channel', 'r-disabled', 'r-newssid', 'r-pci', 'r-multiradio'];
for (const n of radioScenarios) {
  const text = JSON.stringify(rad(n));
  check(!text.includes(expect.canary) && !/"(key|sae_password|r0kh|r1kh|maclist)"/.test(text) && !expect.maclist.some(m => text.includes(m)), `${n}: no key, FT key material or MAC list in the output`);
}

console.log('== radio: a radio is down ==');
const rdown = rad('r-down');
const r1 = radio(rdown, use.radio5g);
const others = rdown.radios.filter(r => r.name !== use.radio5g);
check(r1.up === false && r1.interfaces.length === radio(rb, use.radio5g).interfaces.length && r1.interfaces.every(i => i.up === false && !i.ifname), 'radio and its SSID are reported down');
check(r1.phy === expect.radioPhy[use.radio5g] && r1.channels.length > 0 && r1.channels.every(c => bandOf(c.freq) === '5g') && r1.live === undefined, 'phy found from the device path; capabilities listed, no live data', JSON.stringify([r1.phy, r1.channels.length]));
check(others.every(r => r.up === true && r.live.channel > 0), 'the other radios are unaffected');

console.log('== radio: DFS availability check ==');
check(radio(rad('r-dfs'), use.radio5g).interfaces[0].bss_status === 'DFS', 'BSS status DFS surfaced');

console.log('== radio: channel change ==');
const ch = radio(rad('r-channel'), use.radio2g);
const want = expect.channel;
check(ch.live.channel === want.live && ch.live.freq === want.freq && ch.live.width === 20 && ch.survey.freq === want.freq, 'live channel follows the driver while the configuration still says the old one', JSON.stringify([ch.live, ch.survey?.freq]));
check(ch.config.channel === want.config, 'configured channel is reported separately');

console.log('== radio: radio disabled in the configuration ==');
const dis = radio(rad('r-disabled'), use.radio5g);
check(dis.enabled === false && dis.up === false, 'disabled radio reported as such');

console.log('== radio: a new SSID appears in the configuration ==');
const ns = radio(rad('r-newssid'), use.radio2g);
const guest = ns.interfaces.find(i => i.ssid === 'guest');
check(ns.interfaces.length === radio(rb, use.radio2g).interfaces.length + 1 && guest && guest.up === false && guest.security === 'Open/None' && guest.networks.join() === 'guest', 'new SSID listed as not running, open, on its network', JSON.stringify(guest));

console.log('== radio: a PCIe radio whose UCI path has no platform/ prefix ==');
const pci = radio(rad('r-pci'), use.radio5g);
check(pci.phy === expect.radioPhy[use.radio5g] && pci.channels.length > 0 && pci.antennas && pci.live === undefined, 'the phy is found although the UCI path lacks the platform/ prefix of the sysfs path', JSON.stringify([pci.phy, pci.channels?.length]));
check(radio(rad('r-pci'), use.radio2g).phy === expect.radioPhy[use.radio2g], 'the other radio is unaffected');

console.log('== radio: one phy with three radios ==');
const multiRadio = rad('r-multiradio');
const own = [['radio0', [2412, 2437], ['802.11n', '802.11ax', '802.11be'], 2, 2437], ['radio1', [5180, 5500], ['802.11n', '802.11ac', '802.11ax', '802.11be'], 3, 5180], ['radio2', [5955, 6135], ['802.11ax', '802.11be'], 4, 6135]];
for (const [name, freqs, standards, streams, inUse] of own) {
  const r = radio(multiRadio, name);
  check(r.channels.map(c => c.freq).join() === freqs.join() && r.standards.join() === standards.join() && r.antennas?.tx === streams && r.antennas.rx === streams && r.caps.streams === streams,
    `${name}: only its own channels, standards and antennas`, JSON.stringify([r.channels.map(c => c.freq), r.standards, r.antennas]));
  check(r.survey?.freq === inUse && r.survey.active === inUse && r.hardware.hardware === 'MediaTek MT7996E', `${name}: the survey of its own channel and the chip name without ids`, JSON.stringify([r.survey, r.hardware.hardware]));
}
const scans = read('scan.json');
check(own.every(([name], i) => scans[name].ok && scans[name].neighbors.map(n => n.freq).join() === String([2412, 5500, 5955][i])), 'a scan lists only the neighbors of the radio\'s own band', JSON.stringify(Object.values(scans).map(s => s.neighbors?.map(n => n.freq) ?? s.error)));

console.log('== mesh: base (real captured state) ==');
const mb = mesh('base');
const mn = mb.nodes[0];
check(mb.nodes.length === 1 && mn.mesh_id === expect.mesh.id && mn.ifname === expect.mesh.ifname && mn.up === true && mn.enabled === true, 'the configured mesh interface, with its mesh id and interface name', JSON.stringify([mn.mesh_id, mn.ifname]));
check(/WPA3/.test(mn.security) && mn.encryption === 'sae', 'security label from the encryption setting', JSON.stringify([mn.security, mn.encryption]));
check(mn.live?.channel > 0 && mn.live.freq > 0 && mn.live.width > 0, 'channel and width of the mesh interface', JSON.stringify(mn.live));
check(mn.peers.length >= 1 && mn.peers.every(p => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(p.mac) && typeof p.plink === 'string'), 'peers parsed with MAC and link state', JSON.stringify(mn.peers.map(p => [p.mac, p.plink])));
const p0 = mn.peers[0];
// The kernel reports no receive rate for a peer that has sent no data, such as an idle or weak mesh link.
check(p0.plink === 'ESTAB' && typeof p0.signal === 'number' && p0.tx_rate?.mbit > 0 && (p0.rx_rate == null || p0.rx_rate.mbit > 0) && typeof p0.airtime_metric === 'number' && typeof p0.connected_s === 'number', 'peer link quality: signal, bit rates, airtime metric, connected time', JSON.stringify(p0));
check(typeof p0.rx_bytes === 'number' && typeof p0.tx_retries === 'number' && typeof p0.tx_failed === 'number', 'peer counters');
check(Array.isArray(mn.paths) && mn.paths.every(p => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(p.dest) && Array.isArray(p.flags)), 'mesh paths parsed');
check(mn.params.mesh_fwding === '1' && mn.params.mesh_ttl && mn.params.mesh_hwmp_rootmode != null, 'mesh parameters read', JSON.stringify(mn.params));
check(Array.isArray(mn.proxied) && typeof mn.rx_bytes === 'number', 'proxied destinations list and interface counters');

console.log('== mesh: other states ==');
const m2 = mesh('m-twopeers').nodes[0];
const second = m2.peers.find(p => p.mac === 'aa:bb:cc:dd:ee:01');
check(m2.peers.length === mn.peers.length + 1 && second?.plink === 'LISTEN' && second.gate === true, 'a second peer in LISTEN state that is a mesh gate', JSON.stringify(second));
const multi = m2.paths.find(p => p.dest === 'aa:bb:cc:dd:ee:01');
check(multi && multi.hop_count === 2 && multi.metric === 222 && multi.next_hop === p0.mac && multi.flags.includes('resolved') && multi.flags.includes('sn_valid') && !multi.flags.includes('fixed'), 'a two-hop path through the first peer, flags decoded', JSON.stringify(multi));
const open = m2.paths.find(p => p.dest === '5a:00:00:00:00:01');
check(open && open.next_hop === null && open.flags.length === 0, 'an unresolved path has no next hop and no flags', JSON.stringify(open));
const mw = mesh('m-weak').nodes[0].peers[0];
check(mw.signal === -82 && mw.signal_avg === -82 && mw.tx_failed === 600 && mw.tx_packets === 1000, 'weak signal and failed transmissions parsed', JSON.stringify(mw));
check(mesh('m-fwdoff').nodes[0].params.mesh_fwding === '0', 'forwarding off from the parameters');
check(mesh('m-nopeer').nodes[0].peers.length === 0 && mesh('m-nopeer').nodes[0].up === true, 'no peers, interface still up');
const md = mesh('m-down').nodes[0];
check(md.up === false && md.ifname == null && md.peers === undefined && md.mesh_id === expect.mesh.id, 'a mesh section without a running interface has no live data', JSON.stringify(md));
check(mesh('m-nomesh').nodes.length === 0, 'no mesh configured: empty list');
for (const n of ['base', 'm-twopeers', 'm-weak', 'm-fwdoff', 'm-nopeer', 'm-down']) {
  const text = JSON.stringify(mesh(n));
  check(!text.includes(expect.canary) && !/"(key|sae_password|r0kh|r1kh)"/.test(text), `${n}: no key in the mesh output`);
}

console.log('== wireguard ==');
const wb = wg('base');
const wi = wb.interfaces[0];
// The peer with public key `key` (default: the site-to-site peer) on the first WireGuard interface.
const wpeer = (d, key = expect.wg.site) => d.interfaces[0].peers.find(p => p.public_key === key);
check(wb.interfaces.length === 1 && wi.name === expect.wg.name && wi.up === true && wi.enabled === true && wi.configured === true, 'the WireGuard interface found from the configuration');
check(/^[A-Za-z0-9+/]{43}=$/.test(wi.public_key) && wi.listen_port > 0 && wi.mtu > 0 && wi.addresses.length >= 1 && typeof wi.rx_bytes === 'number', 'public key, listen port, MTU, addresses and counters', JSON.stringify([wi.public_key, wi.listen_port, wi.mtu, wi.addresses]));
check(typeof wi.zone === 'string' && wi.zone.length > 0, 'firewall zone of the interface', String(wi.zone));
check(same(wi.peers.map(p => p.public_key), expect.wg.peers.map(p => p.key)) && wi.peers.map(p => p.name).join() === expect.wg.peers.map(p => p.name).join(), 'peers in configuration order with their descriptions', JSON.stringify(wi.peers.map(p => p.name)));
const site = wpeer(wb);
check(site.state === 'connected' && site.handshake_age >= 0 && site.handshake_age < 180 && site.endpoint && site.allowed_ips.length >= 1 && site.route_allowed_ips === true && site.keepalive > 0 && site.configured === true && typeof site.rx_bytes === 'number' && typeof site.tx_bytes === 'number', 'a connected peer: recent handshake, endpoint, allowed IPs, routes, keepalive, traffic', JSON.stringify(site));
check(wi.peers.filter(p => p !== site).every(p => ['never', 'connected', 'stale'].includes(p.state) && (p.state !== 'never' || (p.handshake_age === null && p.endpoint === null))), 'the other peers are connected, stale or never connected without an endpoint');
for (const n of ['base', 'w-stale', 'w-down', 'w-newpeer', 'w-noroutes', 'w-nozone']) {
  const text = JSON.stringify(wg(n));
  check(!text.includes(expect.canary) && !/"(private_key|preshared_key|key)":(?!true)/.test(text), `${n}: no private or pre-shared key in the WireGuard output (only the flag that one is set)`);
}
const stale = wpeer(wg('w-stale'));
check(stale.state === 'stale' && stale.handshake_age > 900 && stale.handshake_age < 1200, 'a handshake older than 3 minutes is stale', JSON.stringify(stale));
const wdown = wg('w-down').interfaces[0];
check(wdown.up === false && wdown.public_key === undefined && wdown.peers.length === expect.wg.peers.length && wdown.peers.every(p => p.state === 'down' && p.configured), 'a configured interface that is not running lists its peers as not loaded', JSON.stringify(wdown));
const added = wpeer(wg('w-newpeer'), expect.wg.newKey);
check(added && added.configured === false && added.name == null && added.endpoint === '203.0.113.7:51820' && added.allowed_ips.join() === '10.99.0.2/32' && added.state === 'connected' && added.tx_bytes === 2000 && added.keepalive === null, 'a peer the kernel has but the configuration does not is still listed', JSON.stringify(added));
check(wg('w-newpeer').interfaces[0].peers.at(-1).public_key === expect.wg.newKey, 'run-time peers come after the configured ones');
check(wpeer(wg('w-noroutes')).route_allowed_ips === false, 'route_allowed_ips off is reported');
check(wg('w-nozone').interfaces[0].zone === null, 'an interface in no firewall zone has zone null');
check(wg('w-nowg').interfaces.length === 0, 'no WireGuard configured or running: empty list');

console.log('== firewall ==');
const fb = fwr('base');
// Firewall zone `n` in firewall output `d`.
const zone = (d, n) => d.zones.find(z => z.name === n);
// Traffic rule `n`, matched by name or by key.
const frule = (d, n) => d.rules.find(r => r.name === n || r.key === n);
check(fb.engine === 'nftables' && fb.running === true && fb.hooks.input === 'drop' && fb.hooks.forward === 'drop' && fb.hooks.output === 'accept', 'nftables loaded, with its base chain policies', JSON.stringify(fb.hooks));
check(same(fb.zones.map(z => z.name), expect.fw.zones) && fb.zones.every(z => z.enabled && ['input', 'output', 'forward'].every(k => /^(ACCEPT|REJECT|DROP)$/.test(z[k])) && Array.isArray(z.networks) && Array.isArray(z.forwards)), 'every configured zone with its policies', JSON.stringify(fb.zones.map(z => z.name)));
check(fb.zones.filter(z => z.networks.length).every(z => z.devices.length > 0), 'the kernel devices behind each zone are read from the loaded rules', JSON.stringify(fb.zones.map(z => [z.name, z.devices])));
check(zone(fb, expect.fw.wan).masq === true && zone(fb, expect.fw.wan).blocked_from?.packets > 0 && /^(reject|drop)$/.test(zone(fb, expect.fw.wan).blocked_from.action), 'the NAT zone counts the packets it turned away', JSON.stringify(zone(fb, expect.fw.wan).blocked_from));
check(fb.zones.filter(z => z.input === 'ACCEPT').every(z => z.blocked_from === null), 'a zone that accepts input has no reject counter');
check(fb.rules.length === expect.fw.rules && same(fb.rules.map(r => r.name), expect.fw.ruleNames), 'every traffic rule, in configuration order', JSON.stringify(fb.rules.map(r => r.name)));
check(fb.rules.every(r => r.enabled && r.hits && r.hits.packets >= 0 && r.hits.bytes >= 0), 'live hit counters matched to every rule by its nft comment');
check(frule(fb, 'Allow-WireGuard').dest_port.join() === '51820' && frule(fb, 'Allow-WireGuard').proto.join() === 'udp' && frule(fb, 'Allow-WireGuard').target === 'ACCEPT' && frule(fb, 'Allow-WireGuard').dest == null, 'a rule keeps its match fields; no destination means the router itself', JSON.stringify(frule(fb, 'Allow-WireGuard')));
check(frule(fb, 'Allow-ICMPv6-Forward').dest === '*' && frule(fb, 'Allow-IPSec-IKE-UDP-500-4500').dest_port.join() === '500,4500', 'dest "*" and multi-value options');
check(fb.defaults.input && typeof fb.defaults.synflood_protect === 'boolean' && typeof fb.defaults.flow_offloading === 'boolean', 'firewall defaults');
check((!fb.defaults.flow_offloading) || (Array.isArray(fb.flowtable?.devices) && fb.flowtable.devices.length > 0), 'the flow-offload devices are read from the loaded flowtable', JSON.stringify(fb.flowtable));
check(fb.conntrack.count > 0 && fb.conntrack.max >= fb.conntrack.count, 'connection tracking usage', JSON.stringify(fb.conntrack));
check(Array.isArray(fb.unzoned) && fb.unzoned.length === 0 && fb.redirects.length === 0 && fb.nft.rules > 10 && fb.nft.chains > 10, 'no unzoned interface, no port forwards, ruleset size', JSON.stringify([fb.unzoned, fb.redirects.length, fb.nft]));

const fstop = fwr('f-stopped');
check(fstop.running === false && fstop.engine === 'none' && fstop.hooks === null && fstop.rules.length === fb.rules.length && fstop.rules.every(r => r.hits === null) && fstop.zones.every(z => z.devices.length === 0 && z.blocked_from === null), 'with no nftables the configuration is still reported, without live data');
const fred = fwr('f-redirect');
const web = fred.redirects.find(r => r.name === 'Web');
check(fred.redirects.length === 1 && web.kind === 'redirect' && web.target === 'DNAT' && web.src === 'wan' && web.dest === 'lan' && web.proto.join() === 'tcp' && web.src_dport.join() === '8080' && web.dest_ip === '192.168.1.10' && web.dest_port.join() === '80' && web.enabled === true, 'a port forward with its match fields', JSON.stringify(web));
check(web.hits.packets === 7 && web.hits.bytes === 700, 'its hit counter is read from the nat chain', JSON.stringify(web.hits));
const fexp = fwr('f-exposed');
check(zone(fexp, expect.fw.wan).input === 'ACCEPT' && frule(fexp, 'Open-All').src === expect.fw.wan && frule(fexp, 'Open-All').proto.length === 0 && frule(fexp, 'Open-All').hits === null, 'zone input and a rule with no restrictions are reported as configured (the rule is not in the loaded ruleset)', JSON.stringify(frule(fexp, 'Open-All')));
const fdis = fwr('f-disabled');
check(frule(fdis, 'Allow-Ping').enabled === false && frule(fdis, 'Allow-Ping').hits === null && frule(fdis, 'Allow-WireGuard').hits !== null, 'a disabled rule has no counters, the others keep theirs');
const fanon = fwr('f-anonymous');
const anon = fanon.rules.at(-1);
check(anon.name === null && anon.key === `@rule[${expect.fw.rules}]` && anon.hits?.packets === 3 && anon.hits.bytes === 300, 'an unnamed rule is matched through the @rule[N] comment', JSON.stringify(anon));
check(same(fwr('f-unzoned').unzoned, ['lan100']), 'an interface in no zone is listed', JSON.stringify(fwr('f-unzoned').unzoned));
check(fwr('f-conntrack').conntrack.count === 60000, 'connection tracking follows the kernel counter');

console.log('== logs ==');
const lb = lgs('base');
const SEV = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
check(lb.limit === 500 && Array.isArray(lb.system) && Array.isArray(lb.kernel) && lb.system.length > 0 && lb.system.length <= 500 && lb.kernel.length > 0 && lb.kernel.length <= 500, 'both logs, at most the default number of lines', JSON.stringify([lb.limit, lb.system.length, lb.kernel.length]));
const parsed = lb.system.filter(e => e.t != null);
check(parsed.length > lb.system.length * 0.9 && parsed.every(e => Number.isInteger(e.t) && SEV.includes(e.severity) && e.level === SEV.indexOf(e.severity) && e.facility && e.program && typeof e.message === 'string'), 'system log lines parsed into time, facility, severity, program and message', JSON.stringify(parsed[0]));
check(parsed.some(e => e.pid > 0) && parsed.every((e, i) => i === 0 || e.t >= parsed[i - 1].t - 1), 'process ids are read and entries stay in time order');
const warnEntry = lb.system.find(e => e.program === 'flab-test' && /^a warning/.test(e.message));
check(warnEntry?.severity === 'warning' && warnEntry.level === 4, 'logd\'s short name "warn" is reported as the warning severity', JSON.stringify(warnEntry));
check(lb.kernel.every(e => SEV.includes(e.severity) && e.level >= 0 && e.level <= 7 && typeof e.facility === 'string' && e.program === 'kernel' && typeof e.uptime === 'number'), 'kernel lines parsed from the raw priority and uptime', JSON.stringify(lb.kernel.find(e => !(SEV.includes(e.severity) && typeof e.facility === 'string' && typeof e.uptime === 'number'))));
check(lb.kernel.every(e => Math.abs((e.t - e.uptime) - (lb.kernel[0].t - lb.kernel[0].uptime)) < 2), 'kernel wall-clock times share one boot time');
check(lb.kernel.every((e, i) => i === 0 || e.uptime >= lb.kernel[i - 1].uptime), 'kernel entries are in boot order');
check(!JSON.stringify(lb).includes(expect.canary), 'no canary in the log output');

const lo = lgs('l-odd');
const sysOdd = lo.system.at(-3), sysRaw = lo.system.at(-2), sysBogus = lo.system.at(-1);
check(!JSON.stringify(lo).includes(expect.canary) && /password=<redacted>/.test(sysOdd.message) && /driver key: <redacted>/.test(lo.kernel.at(-3).message), 'secret-looking values are redacted in both logs', `${sysOdd.message} | ${lo.kernel.at(-3).message}`);
check(sysOdd.severity === 'err' && sysOdd.program === 'pppd' && sysOdd.pid === 99 && /auth failed/.test(sysOdd.message) && /user=x/.test(sysOdd.message), 'the rest of a redacted line survives', JSON.stringify(sysOdd));
check(sysRaw.t === null && sysRaw.program === null && sysRaw.severity === null && /kept whole/.test(sysRaw.message), 'a line without a syslog header is kept whole, with no time or origin', JSON.stringify(sysRaw));
check(sysBogus.severity === null && sysBogus.level === null && sysBogus.program === 'odd' && sysBogus.facility === 'daemon', 'an unknown severity name leaves severity empty', JSON.stringify(sysBogus));
const kd = lo.kernel.at(-2), kraw = lo.kernel.at(-1);
check(kd.facility === 'daemon' && kd.severity === 'info' && kd.level === 6, 'a kernel line of another facility: <30> is daemon.info', JSON.stringify(kd));
check(kraw.t === null && kraw.severity === null && /without a prefix/.test(kraw.message), 'a kernel line with no <N> prefix is kept whole', JSON.stringify(kraw));
check(lo.kernel.at(-3).level === 3 && lo.kernel.at(-3).severity === 'err', 'kernel priority <3> is err');
const le = lgs('l-empty');
check(le.system.length === 0 && le.kernel.length === 0, 'empty logs give empty lists');
const big = lgs('l-big'), fewer = Math.max(1, Math.floor((lb.system.length - 1) * 0.6));
check(big.limit === fewer && big.system.length === fewer && big.system.at(-1).message === lb.system.at(-1).message, 'a system log over the output cap is asked for again with fewer lines, newest kept, and the limit says how many', JSON.stringify([big.limit, big.system.length, fewer]));
check(big.kernel.length === lb.kernel.length, 'a kernel log over the output cap is read again through tail', JSON.stringify([big.kernel.length, lb.kernel.length]));

console.log('== sensors: fans and throttling (fake sysfs trees) ==');
const sens = n => read(`${n}.flab.sensors.json`);
const sf = sens('s-fan'), st = sens('s-throttle');
check(sf.sensors.map(s => s.name).join() === 'cpu-thermal,mt7996_phy0.0' && sf.sensors[1].throttling === false, 'the thermal zone is reported once (not also its hwmon twin) and a radio with throttle state 0 does not throttle', JSON.stringify(sf.sensors));
check(JSON.stringify(sf.fans.map(f => [f.name, f.rpm, f.pwm])) === '[["pwmfan",2400,150]]', 'a fan with its tachometer and PWM drive', JSON.stringify(sf.fans));
check(sf.cooling.map(c => `${c.type}:${c.fan}:${c.cur}/${c.max}`).join() === 'pwm-fan:true:2/3,mt7996_phy0.0:false:0/99', 'cooling devices say which is a fan', JSON.stringify(sf.cooling));
check(st.sensors.find(s => s.name === 'mt7996_phy0.1')?.throttling === true, 'a non-zero throttle state is throttling', JSON.stringify(st.sensors));
check(JSON.stringify(st.fans.map(f => [f.name, f.rpm, f.pwm])) === '[["case-fan",null,80],["tach",900,null]]', 'a fan without a tachometer and one without a PWM control', JSON.stringify(st.fans));

if (failed) { console.log(`\n${failed} check(s) FAILED`); process.exit(1); }
console.log('\nall Network / Wi-Fi radio backend checks passed');
