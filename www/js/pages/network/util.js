// Shared helpers of the wired-network pages (Ethernet ports, Devices and Interfaces, and the Traffic live view): rate
// tracking, formatting and the live "what changed" findings.
import { createTracker, latest } from '../../core/rates.js';
import { fmtLinkSpeed } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';

// One tracker for all pages, fed by record() on every poll.
const tracker = createTracker();

// What has been seen since the first poll of each device after the browser page loaded (not reset by visiting another route), so changes (link flaps, new errors) can be called out.
const baseline = new Map();

// Cumulative byte counters of a device, the input of the rate tracker.
const COUNTERS = d => ({ rx: d.stats?.rx_bytes, tx: d.stats?.tx_bytes });

// Cumulative error and drop totals from the kernel counters (receive + transmit). rx_errors includes the CRC errors, so
// they are not added again; a driver that counts them only as CRC errors is still covered.
export const errorsOf = d => Math.max(d.stats?.rx_errors ?? 0, d.stats?.rx_crc_errors ?? 0) + (d.stats?.tx_errors ?? 0);
// Cumulative dropped packets (receive + transmit) of a device.
export const dropsOf = d => (d.stats?.rx_dropped ?? 0) + (d.stats?.tx_dropped ?? 0);

// Every device whose counters are tracked: ports, bridges, bridge members and VLAN devices.
const devices = net => [...net.ports, ...net.bridges, ...net.bridges.flatMap(b => b.members), ...net.vlans];

// Feeds one poll into the tracker and drops series of devices that disappeared.
export function record(net) {
  const seen = new Set();
  for (const d of devices(net)) {
    seen.add(d.name);
    tracker.record(d.name, COUNTERS(d));
    if (!baseline.has(d.name)) baseline.set(d.name, { flaps: d.carrier_changes ?? 0, errors: errorsOf(d) });
  }
  tracker.keep(seen);
  for (const name of baseline.keys()) if (!seen.has(name)) baseline.delete(name);
}

// Current and historical rate of a device's traffic: { rx, tx } series (bytes/s, oldest first) and the
// latest value of each (rxNow, txNow; null until two samples exist).
export function traffic(name) {
  const rx = tracker.rates(name, 'rx'), tx = tracker.rates(name, 'tx');
  return { rx, tx, rxNow: latest(rx), txNow: latest(tx) };
}

// Link changes and new errors since the baseline was taken (the first poll of the device after the browser page loaded).
export const newFlaps = d => Math.max(0, (d.carrier_changes ?? 0) - (baseline.get(d.name)?.flaps ?? d.carrier_changes ?? 0));
// Errors accumulated since the baseline was taken.
export const newErrors = d => Math.max(0, errorsOf(d) - (baseline.get(d.name)?.errors ?? errorsOf(d)));
// Acknowledges a device's warnings: link changes and errors count again from now.
export const acknowledge = d => { baseline.set(d.name, { flaps: d.carrier_changes ?? 0, errors: errorsOf(d) }); };

// A link speed in Mbit/s as "100 Mbit/s" or "2.5 Gbit/s"; "–" when the link has none.
export const fmtSpeed = mbit => (mbit == null ? '–' : fmtLinkSpeed(mbit));

// An optical power level in dBm as "-4.8 dBm"; "–" when the module does not report one.
const fmtDbm = v => (v == null ? '–' : `${v.toFixed(1)} dBm`);

// The share of the CPU link (percent) above which the page calls it busy.
const CPU_LINK_BUSY = 90;

// The link between a switch and the SoC (its CPU port(s)): its capacity in Mbit/s (the CPU port's fixed speed, else what the
// conduit MAC negotiated), how much of it the busier direction uses right now (percent, null until the rates are known), and
// how many times the linked user ports could oversubscribe it (1 or less when the link can carry them all at line rate). Null when the
// capacity is unknown.
function cpuLink(net, sw) {
  const byName = new Map(net.ports.map(p => [p.name, p]));
  const conduits = (sw.cpu_ports ?? []).map(c => byName.get(c.conduit)).filter(Boolean);
  const capacity = (sw.cpu_ports ?? []).reduce((sum, c) => sum + (c.speed ?? byName.get(c.conduit)?.speed ?? 0), 0);
  if (!capacity) return null;
  let rx = null, tx = null;
  // The conduits' rates are bytes/s; the capacity is Mbit/s.
  for (const c of conduits) {
    const t = traffic(c.name);
    if (t.rxNow != null) rx = (rx ?? 0) + t.rxNow * 8 / 1e6;
    if (t.txNow != null) tx = (tx ?? 0) + t.txNow * 8 / 1e6;
  }
  const linked = sw.ports.map(n => byName.get(n)).filter(p => p?.carrier && p.speed);
  const potential = linked.reduce((sum, p) => sum + p.speed, 0);
  return {
    capacity,
    utilization: rx == null && tx == null ? null : Math.min(100, Math.max(rx ?? 0, tx ?? 0) / capacity * 100),
    oversubscription: potential / capacity,
    potential,
  };
}

// Spanning-tree port roles and their labels.
export const STP_ROLE = {
  root: 'Root port', designated: 'Designated', alternate: 'Alternate (blocked)', backup: 'Backup', disabled: 'Disabled',
};

// The ports as jacks: in the order the board lists them (usually the order on the case) with each switch's ports kept together,
// leaving out the SoC MACs that only feed a switch (its conduits). Ports without a board index sort after the indexed ones, in
// discovery order.
export function jackOrder(net) {
  const switches = net.switches ?? [];
  const fed = new Set(switches.flatMap(s => (s.cpu_ports ?? []).map(c => c.conduit).filter(Boolean)));
  const rank = new Map(net.ports.map((p, i) => [p.name, p.board?.index ?? 1000 + i]));
  const sorted = net.ports.filter(p => !fed.has(p.name)).sort((a, b) => rank.get(a.name) - rank.get(b.name));
  // The switch a port belongs to, matched by its switch node.
  const switchOf = p => switches.find(s => s.node === p.hardware?.switch_node);
  const ordered = [], done = new Set();
  for (const p of sorted) {
    const sw = switchOf(p);
    if (!sw) { ordered.push(p); continue; }
    if (done.has(sw.node)) continue;
    done.add(sw.node);
    ordered.push(...sorted.filter(q => switchOf(q) === sw));
  }
  return ordered;
}

// The line about a switch and its link to the SoC: the user ports (and the fastest speed any advertises, as the router reports it),
// its CPU ports, the link's capacity, how much of it is in use now, and, when the linked user ports could send more than it
// carries, how many times it is oversubscribed. Returns { busy, text }: `busy` is whether the link is used above CPU_LINK_BUSY.
export function switchLine(net, sw) {
  const link = cpuLink(net, sw);
  const fastest = Math.max(0, ...net.ports.filter(p => sw.ports.includes(p.name)).map(p => p.max_speed ?? 0));
  const cpu = (sw.cpu_ports ?? []).map(c => c.port).filter(p => p != null);
  const used = link?.utilization == null ? null : t('{percent}% used', { percent: link.utilization < 10 ? link.utilization.toFixed(1) : Math.round(link.utilization) });
  const over = link?.oversubscription > 1 ? t('linked ports can send up to {speed} ({ratio}× oversubscribed)', { speed: fmtSpeed(link.potential), ratio: link.oversubscription.toFixed(1) }) : null;
  const users = tn('{n} user port', '{n} user ports', sw.ports.length);
  return {
    busy: link?.utilization >= CPU_LINK_BUSY,
    text: [
      t('{name} switch', { name: sw.label ?? 'Switch' }),
      fastest ? t('{ports} (up to {speed})', { ports: users, speed: fmtSpeed(fastest) }) : users,
      cpu.length ? tn('CPU port {list}', 'CPU ports {list}', cpu.length, { list: cpu.join(', ') }) : null,
      link ? t('CPU link {speed}', { speed: fmtSpeed(link.capacity) }) : null,
      used, over,
    ].filter(Boolean).join(' · '),
  };
}

// Badge kind for a spanning-tree port state ('' for unknown or disabled).
export const stpKind = state => ({ forwarding: 'success', learning: 'info', listening: 'info', blocking: 'warning' })[state] ?? '';

// Everything known about a port's hardware as [label, value] pairs (empty when nothing is known).
export function hwLines(p) {
  const hw = p.hardware;
  if (!hw) return [];
  return [
    hw.phy ? ['PHY', hw.phy.id
      ? t('{name} (ID {id}) · address {address} on {bus}', { name: hw.phy.name ?? t('unknown PHY'), id: hw.phy.id, address: hw.phy.address, bus: hw.phy.bus })
      : t('{name} · address {address} on {bus}', { name: hw.phy.name ?? t('unknown PHY'), address: hw.phy.address, bus: hw.phy.bus })] : null,
    hw.switch ? ['Switch', `${hw.switch}${hw.switch_port != null ? ` · ${t('port {port}', { port: hw.switch_port })}` : ''}`] : null,
    hw.soc ? ['SoC MAC', `${hw.soc} Ethernet`] : null,
    hw.driver ? [t('Driver'), `${hw.driver}${hw.bus ? ` · ${hw.bus}` : ''}`] : null,
    hw.media ? [t('Medium'), hw.media === 'MII' ? t('MII (internal link)') : hw.media] : null,
    ...sfpLines(p.sfp),
  ].filter(Boolean);
}

// The hardware of a port for its card on the board, one short line each: the PHY, the switch (or the SoC MAC) with the port number, the optical module;
// empty when nothing is known.
export function hwSummary(p) {
  const hw = p.hardware;
  const module = p.sfp?.present ? [p.sfp.vendor, p.sfp.part].filter(Boolean).join(' ') || t('optical module') : null;
  if (!hw && !module) return [];
  const phy = hw?.phy?.name ?? null;
  const port = hw?.switch_port != null ? t('port {port}', { port: hw.switch_port }) : null;
  // A switch's own PHY is named after the switch ("MediaTek MT7531 PHY"): the line of the PHY then carries the port number and the switch has no line.
  const sameChip = Boolean(hw?.switch && phy?.includes(hw.switch));
  const sw = hw?.switch && !sameChip ? [hw.switch, port].filter(Boolean).join(' · ') : hw?.soc ? `${hw.soc} MAC` : null;
  return [sameChip && port ? `${phy} · ${port}` : phy, sw, module].filter(Boolean);
}

// The lines about an optical module: what it is, then what its diagnostics read (only the values it reports).
function sfpLines(sfp) {
  if (!sfp) return [];
  if (!sfp.present) return [[t('Module'), t('none inserted')]];
  const what = [[sfp.vendor, sfp.part].filter(Boolean).join(' '), sfp.type, sfp.connector, sfp.wavelength_nm ? `${sfp.wavelength_nm} nm` : null].filter(Boolean).join(' · ');
  const optics = [
    sfp.tx_power_dbm != null ? `Tx ${fmtDbm(sfp.tx_power_dbm)}` : null,
    sfp.rx_power_dbm != null ? `Rx ${fmtDbm(sfp.rx_power_dbm)}` : null,
    sfp.temperature_c != null ? `${sfp.temperature_c.toFixed(1)} °C` : null,
    sfp.voltage_v != null ? `${sfp.voltage_v.toFixed(2)} V` : null,
    sfp.tx_bias_ma != null ? `${sfp.tx_bias_ma.toFixed(1)} mA` : null,
  ].filter(Boolean).join(' · ');
  return [[t('Module'), what || t('inserted')], optics ? [t('Optics'), optics] : null];
}

// What changed on port `p` since the baseline (the browser page load or the last Acknowledge), as findings.
export function changeFindings(p) {
  const out = [];
  if (newFlaps(p)) out.push({ level: 'warn', text: tn('{port} changed link state {n} time since this page was opened.', '{port} changed link state {n} times since this page was opened.', newFlaps(p), { port: p.name }) });
  if (newErrors(p)) out.push({ level: 'bad', text: tn('{port} logged {n} new error since this page was opened.', '{port} logged {n} new errors since this page was opened.', newErrors(p), { port: p.name }) });
  return out;
}

// Problems worth surfacing immediately, computed from the current poll plus what changed since opening: a downshifted link,
// link flaps and new errors, optical module alarms, and a busy link between a switch and the SoC.
export function portFindings(net) {
  const out = [];
  for (const p of net.ports) {
    if (p.downshifted) {
      const vars = { port: p.name, speed: fmtSpeed(p.speed), both: fmtSpeed(Math.min(p.max_speed, p.partner_max)) };
      out.push({ level: 'warn', text: p.cable_test === false
        ? t('{port} runs at {speed} although both ends support {both}: check the cable.', vars)
        : t('{port} runs at {speed} although both ends support {both}: check the cable. A cable test in the port\'s panel shows which pair is at fault.', vars) });
    }
    out.push(...changeFindings(p));
    if (p.sfp?.alarms?.length) out.push({ level: 'bad', text: t('The optical module in {port} reports: {list}.', { port: p.name, list: p.sfp.alarms.join(', ') }) });
    else if (p.sfp?.warnings?.length) out.push({ level: 'warn', text: t('The optical module in {port} warns about: {list}.', { port: p.name, list: p.sfp.warnings.join(', ') }) });
  }
  for (const sw of net.switches ?? []) {
    const link = cpuLink(net, sw);
    if (link?.utilization >= CPU_LINK_BUSY) out.push({ level: 'warn', text: t('The link between {name} and the SoC is {percent}% used: traffic between the switch ports and the router itself shares it.', { name: sw.label ?? t('the switch'), percent: Math.round(link.utilization) }) });
  }
  return out;
}

// Bridge problems: a bridge that is down, a topology change in progress, ports blocked or not yet forwarding
// despite having link, and STP disabled while more than one member has link (a loop would go unnoticed).
export function bridgeFindings(net) {
  const out = [];
  for (const b of net.bridges) {
    if (!b.up) out.push({ level: 'bad', text: t('Bridge {name} is down.', { name: b.name }) });
    if (b.topology_change) out.push({ level: 'warn', text: t('Spanning tree topology change in progress on {name}.', { name: b.name }) });
    for (const m of b.members) {
      if (m.brport?.role === 'alternate') out.push({ level: 'warn', text: t('{port} is blocked by spanning tree on {bridge} (a loop would otherwise form).', { port: m.name, bridge: b.name }) });
      else if (m.kind === 'ethernet' && m.carrier && m.brport && m.brport.state_name !== 'forwarding') out.push({ level: 'warn', text: t('{port} has link but is {state} on {bridge}.', { port: m.name, state: t(m.brport.state_name), bridge: b.name }) });
    }
    if (!b.stp && b.members.filter(m => m.carrier).length > 1) out.push({ level: 'info', text: t('Spanning tree is off on {name}; a cabling loop would not be detected.', { name: b.name }) });
  }
  return out;
}
