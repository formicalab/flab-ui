// The live part of an 802.11s mesh point on the Wi-Fi radios page: where the mesh port sits in the bridge's spanning tree, the peers with their link
// quality (live traffic is derived from successive byte counters), the mesh paths and the mesh parameters in force. What is configured (Mesh ID,
// encryption, password, networks) is in the settings of the interface, not repeated here. Also exports the findings (what looks wrong) and the rate recorder.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { alert, badge, datagrid, muted, mono } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { createTracker, latest } from '../../core/rates.js';
import { fmtBytes, fmtLine, fmtNum, fmtSpan } from '../../core/format.js';
import { bar } from './parts.js';
import { STP_ROLE } from '../network/util.js';

// Module-level so the rate history survives the redraw on every poll; a peer series is keyed by the
// interface and the peer's MAC.
const tracker = createTracker();
// Tracker key of one peer of a mesh interface.
const peerKey = (n, p) => `${n.ifname}/${p.mac}`;

// Feeds one poll into the tracker and drops peers that disappeared.
export function recordMesh(mesh) {
  const seen = new Set();
  for (const n of mesh.nodes) {
    for (const p of n.peers ?? []) {
      seen.add(peerKey(n, p));
      tracker.record(peerKey(n, p), { rx: p.rx_bytes, tx: p.tx_bytes, retries: p.tx_retries, packets: p.tx_packets });
    }
  }
  tracker.keep(seen);
}

// Bar colour for a peer's signal in dBm: >= -60 good, >= -72 fair, below that weak.
const signalKind = s => (s >= -60 ? 'success' : s >= -72 ? 'warning' : 'danger');
// Percentage of a peer's transmitted packets that failed; null below 100 packets (too few to be meaningful).
const failRatio = p => p.tx_packets > 100 ? (p.tx_failed ?? 0) / p.tx_packets * 100 : null;

// The first five octets identify the same physical device (its interfaces use consecutive addresses), which
// is how a mesh peer is recognized as the bridge's root bridge. The comparison drops separators and case
// and looks at the first 10 hex digits.
const sameDevice = (a, b) => a && b && a.replace(/[^0-9a-f]/gi, '').slice(0, 10).toLowerCase() === b.replace(/[^0-9a-f]/gi, '').slice(0, 10).toLowerCase();
// MAC part of an STP bridge ID ("8000.aabbccddeeff" -> "aabbccddeeff"); empty when absent.
const bridgeMac = id => (id ?? '').split('.')[1] ?? '';

// The bridge this mesh interface is a port of, with its STP view.
function bridgeOf(n, net) {
  for (const b of net?.bridges ?? []) {
    const m = b.members.find(x => x.name === n.ifname);
    if (m) return { bridge: b, member: m };
  }
  return null;
}

// What looks wrong on one mesh interface, as { level, text }: disabled or down (returned alone), no peers,
// peers not in ESTAB, signal <= -75 dBm, more than 10 % failed transmissions, forwarding off and
// unresolved mesh paths.
export function findings(n) {
  const out = [];
  const name = n.mesh_id ?? n.ifname ?? n.section;
  if (!n.enabled) return [{ level: 'info', text: t('Mesh interface {name} is disabled in the configuration.', { name }) }];
  if (!n.up) return [{ level: 'bad', text: t('Mesh interface {name} is enabled but not running.', { name }) }];
  const peers = n.peers ?? [];
  if (!peers.length) out.push({ level: 'warn', text: t('{name}: no mesh peer is connected.', { name }) });
  for (const p of peers) {
    if (p.plink !== 'ESTAB') out.push({ level: 'warn', text: t('{name}: peer {mac} is in link state {state} (not established).', { name, mac: p.mac, state: p.plink }) });
    const s = p.signal_avg ?? p.signal;
    if (p.plink === 'ESTAB' && s != null && s <= -75) out.push({ level: 'warn', text: t('{name}: weak link to {mac}, {signal} dBm.', { name, mac: p.mac, signal: s }) });
    const fail = failRatio(p);
    if (fail != null && fail > 10) out.push({ level: 'warn', text: t('{name}: {pct} % of the transmissions to {mac} failed.', { name, pct: fail.toFixed(0), mac: p.mac }) });
  }
  if (n.params?.mesh_fwding === '0') out.push({ level: 'info', text: t('{name}: forwarding is off, so this node does not relay frames for other mesh nodes.', { name }) });
  const unresolved = (n.paths ?? []).filter(p => !p.flags.includes('resolved')).length;
  if (unresolved) out.push({ level: 'info', text: tn('{name}: {n} mesh path not resolved yet (destinations being discovered).', '{name}: {n} mesh paths not resolved yet (destinations being discovered).', unresolved, { name }) });
  return out;
}

// The number of peers with an established link, and the weakest signal among them (dBm; null when none reports one).
export function establishedPeers(peers) {
  const estab = peers.filter(p => p.plink === 'ESTAB');
  const signals = estab.map(p => p.signal_avg ?? p.signal).filter(s => s != null);
  return { established: estab.length, weakest: signals.length ? Math.min(...signals) : null };
}

// The badges of a mesh point in the summary of its network: the peers with an established link out of those heard, and the weakest link.
export function meshBadges(n) {
  if (!n?.up) return [];
  const peers = n.peers ?? [];
  const { established, weakest } = establishedPeers(peers);
  return [
    badge(t('{established} / {total} peers', { established, total: peers.length }), established ? 'success' : peers.length ? 'warning' : '', 'Peer links in state ESTAB out of the peers heard'),
    weakest != null ? badge(t('weakest {n} dBm', { n: weakest }), weakest <= -75 ? 'warning' : '', 'Average signal of the weakest established peer') : null,
  ].filter(Boolean);
}

// Puts nodes in the {placeholders} of a translated sentence.
const fill = (text, nodes) => text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? nodes[part] : part));

// How the mesh port relates to the bridge's spanning tree: a root port means the root bridge is reached through the mesh.
function bridgeNote(n, link) {
  if (!link) return null;
  const { bridge: b, member: m } = link;
  const root = m.brport?.role === 'root';
  const rootMac = bridgeMac(b.root_id);
  const via = root ? (n.peers ?? []).find(p => sameDevice(p.mac, rootMac)) : null;
  const bridge = h('b', {}, b.name);
  if (b.stp_userspace) return alert('info', 'info-circle', null, fill(t('This mesh port is a member of {bridge}.'), { bridge }), null, { className: 'mb-0' });
  return alert('info', 'info-circle', null,
    root
      ? fill(t('This mesh port is the root port of {bridge}: the spanning-tree root bridge {root} is reached through the mesh{via}, path cost {cost}.'),
        { bridge, root: mono(b.root_id), via: via ? fill(t(' (peer {mac} is that device)'), { mac: mono(via.mac) }) : '', cost: String(b.root_path_cost) })
      : fill(t('This mesh port is a member of {bridge} ({role}).'), { bridge, role: t(STP_ROLE[m.brport?.role] ?? 'no STP role') }),
    null, { className: 'mb-0' });
}

// Table of the interface's peers with link state, signal, rates, airtime metric, failures and live traffic.
function peersTable(n) {
  const peers = n.peers ?? [];
  const cols = ['Peer', 'Link', 'Signal', 'Bit rate', 'Expected', 'Airtime metric', 'Tx retries / failed', 'Traffic now', 'Idle', 'Connected'];
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter table-sm mesh-table' },
    h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, t(c))))),
    h('tbody', {}, peers.length ? peers.map(p => peerRow(n, p)) : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, t('No peers heard on this interface.'))))));
}

// One peer row. Live traffic comes from the rate tracker; idle time is shown in ms below one second.
function peerRow(n, p) {
  const k = peerKey(n, p);
  const rx = latest(tracker.rates(k, 'rx')), tx = latest(tracker.rates(k, 'tx'));
  const sig = p.signal_avg ?? p.signal;
  const fail = failRatio(p);
  return h('tr', {},
    h('td', {}, mono(p.mac), p.gate ? h('div', {}, badge('gate', 'info', 'Connected to a mesh gate')) : null, p.mfp ? h('div', { className: 'text-secondary small' }, t('protected management frames')) : null),
    h('td', {}, badge(p.plink ?? '?', p.plink === 'ESTAB' ? 'success' : 'warning', p.plink === 'ESTAB' ? 'Peer link established' : 'Peer link is not established')),
    // The bar maps -90..-30 dBm onto 0..60.
    h('td', { className: 'num text-nowrap' }, sig != null ? h('div', { className: 'vstack gap-1' }, `${sig} dBm`, bar(Math.max(0, Math.min(60, sig + 90)), 60, signalKind(sig), 'Signal')) : '–'),
    h('td', { className: 'num text-nowrap' }, p.tx_rate ? h('div', {}, h('div', {}, icon('arrow-up', 12), `${p.tx_rate.mbit} Mbit/s`), h('div', { className: 'text-secondary small' }, p.tx_rate.detail)) : '–',
      p.rx_rate ? h('div', {}, h('div', {}, icon('arrow-down', 12), `${p.rx_rate.mbit} Mbit/s`), h('div', { className: 'text-secondary small' }, p.rx_rate.detail)) : null),
    h('td', { className: 'num text-nowrap' }, p.expected_mbit != null ? `${Math.round(p.expected_mbit)} Mbit/s` : '–'),
    h('td', { className: 'num', title: t('Lower is better; derived from the link rate and error rate') }, p.airtime_metric ?? '–'),
    h('td', { className: 'num text-nowrap' }, `${fmtNum(p.tx_retries ?? 0)} / ${fmtNum(p.tx_failed ?? 0)}`, fail != null ? h('div', { className: `small ${fail > 10 ? 'text-danger' : 'text-secondary'}` }, t('{pct} % failed', { pct: fail.toFixed(1) })) : null),
    h('td', { className: 'num text-nowrap' }, h('div', {}, icon('arrow-down', 12), fmtLine(rx)), h('div', {}, icon('arrow-up', 12), fmtLine(tx)), h('div', { className: 'text-secondary small' }, t('total ↓ {rx} ↑ {tx}', { rx: fmtBytes(p.rx_bytes ?? 0), tx: fmtBytes(p.tx_bytes ?? 0) }))),
    h('td', { className: 'num text-nowrap' }, p.inactive_ms != null ? (p.inactive_ms < 1000 ? `${p.inactive_ms} ms` : fmtSpan(Math.round(p.inactive_ms / 1000))) : '–'),
    h('td', { className: 'num text-nowrap' }, p.connected_s != null ? fmtSpan(p.connected_s) : '–'));
}

// The words for the kernel's mesh path flags.
const PATH_FLAG = { active: 'active', resolving: 'resolving', sn_valid: 'sn valid', fixed: 'fixed', resolved: 'resolved' };

// HWMP mesh path table: destination, next hop (unresolved paths have none yet), hops, metric, expiry and
// flags; destinations that are direct peers are tagged.
function pathsTable(n) {
  const peers = new Set((n.peers ?? []).map(p => p.mac));
  const paths = n.paths ?? [];
  const cols = ['Destination', 'Next hop', 'Hops', 'Metric', 'Expires', 'State'];
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter table-sm mesh-table' },
    h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, t(c))))),
    h('tbody', {}, paths.length ? paths.map(p => h('tr', {},
      h('td', {}, mono(p.dest), peers.has(p.dest) ? badge('peer', 'info') : null),
      h('td', {}, p.next_hop ? mono(p.next_hop) : muted('not resolved')),
      h('td', { className: 'num' }, p.hop_count || '–'),
      h('td', { className: 'num' }, p.metric || '–'),
      h('td', { className: 'num' }, p.exptime_ms ? fmtSpan(Math.round(p.exptime_ms / 1000)) : '–'),
      h('td', {}, p.flags.length ? p.flags.map(f => badge(PATH_FLAG[f] ?? f, f === 'resolved' || f === 'active' ? 'success' : '')) : badge('discovering', 'warning')))) : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, t('No mesh paths.'))))));
}

// Mesh parameter (mac80211 mesh config name) -> [label, value formatter] for the configuration block;
// parameters the interface does not report are skipped.
const PARAM_LABELS = {
  mesh_fwding: ['Forwarding', v => (v === '1' ? t('on: relays frames for other nodes') : t('off'))],
  mesh_ttl: ['Time to live', v => t('{n} hops', { n: v })],
  mesh_max_peer_links: ['Max peer links', v => v],
  mesh_auto_open_plinks: ['Auto-open peer links', v => (v === '1' ? t('yes') : t('no'))],
  mesh_rssi_threshold: ['RSSI threshold', v => v],
  mesh_hwmp_rootmode: ['HWMP root mode', v => t(({ 0: 'not a root', 1: 'proactive PREQ, no PREP', 2: 'proactive PREQ with PREP', 3: 'proactive RANN', 4: 'proactive RANN' })[v] ?? v)],
  mesh_hwmp_rann_interval: ['RANN interval', v => v],
  mesh_gate_announcements: ['Gate announcements', v => (v === '1' ? t('on') : t('off'))],
  mesh_nolearn: ['No address learning', v => (v === '1' ? t('yes') : t('no'))],
  mesh_plink_timeout: ['Peer link timeout', v => (parseInt(v, 10) === 0 ? t('never') : v)],
  mesh_power_mode: ['Power mode', v => v],
};

// The mesh parameters in force as a Tabler datagrid, with where they can be set: the wireless configuration cannot hold them, because the interface
// must be up before the kernel accepts them (the OpenWrt 802.11s page).
function paramsBlock(n) {
  const rows = Object.entries(PARAM_LABELS).filter(([k]) => n.params?.[k] != null).map(([k, [label, fmt]]) => [label, fmt(n.params[k])]);
  return h('div', { className: 'vstack gap-3' },
    h('p', { className: 'text-secondary mb-0' }, t('The values the interface runs with now (iw get mesh_param). /etc/config/wireless cannot hold them, because they can only be set once the interface is up: set them with iw from a hotplug script, or with the mesh11sd package.')),
    rows.length
      ? datagrid(rows)
      : muted('The interface reports no mesh parameters.'));
}

// The live part of the mesh point `n` of the flab.mesh status (null when the router reports none for this interface), for the panel of its network. `net`
// is the optional flab.network status (null when unavailable); a down interface shows only an explanation. The peers, the paths and the parameters follow one another.
export function meshLive(n, net) {
  if (!n) return null;
  if (!n.up) return h('p', { className: 'text-secondary mb-0' }, n.enabled ? t('The interface is not running, so there are no peers or paths to show.') : t('The interface is disabled in the configuration.'));
  const block = (title, body) => h('div', { className: 'vstack gap-2' }, h('div', { className: 'subheader' }, title), body);
  return h('div', { className: 'mesh-live vstack gap-4' },
    bridgeNote(n, bridgeOf(n, net)),
    block(t('Peers ({n})', { n: (n.peers ?? []).length }), peersTable(n)),
    block(t('Mesh paths ({n})', { n: (n.paths ?? []).length }), pathsTable(n)),
    block(t('Mesh parameters in force'), paramsBlock(n)));
}