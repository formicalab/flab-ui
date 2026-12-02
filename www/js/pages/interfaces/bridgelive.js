// The live information of a bridge for its panel: where it sits in the spanning tree (the root bridge, the root port and its path cost, with
// the mesh peers on the way), its settings (bridge ID, priority, timers, MAC aging, VLAN filtering, IGMP snooping, VLAN devices, MAC and MTU,
// live throughput) and its member ports (Ethernet ports, Wi-Fi interfaces and mesh interfaces) with link, STP state and role, port cost, learned
// MAC addresses, live rate and link flaps. Everything comes from the flab.network status (`net`) and, for the mesh peers, the optional
// flab.mesh status (`mesh`), so a bridge the configuration does not know is shown too. Tabler only: small cards for the tree, a datagrid for the
// settings and a flush list group for the members (the `bl-` classes stay as hooks).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, muted, mono } from '../../core/ui.js';
import { fmtLine, fmtNum, fmtSpan } from '../../core/format.js';
import { fmtSpeed, traffic, newFlaps, STP_ROLE, stpKind } from '../network/util.js';
import { infoList } from './panelparts.js';

// A switch with the given labels, used for settings the bridge has on or off.
export const onOff = (on, yes = 'on', no = 'off') => badge(on ? yes : no, on ? 'success' : '');

// A mesh interface's peers by interface name, from a flab.mesh status reply: { ifname: { id, peers: [{ mac, plink, signal }] } }.
// Empty without the plugin or without a mesh.
export function meshByIface(mesh) {
  return new Map((mesh?.nodes ?? []).filter(n => n.ifname).map(n => [n.ifname, { id: n.mesh_id, peers: n.peers ?? [] }]));
}

// A node of the spanning-tree picture: a small card with an icon, a title and what it is; `me` marks this bridge.
const treeNode = (iconName, title, line, me = false, extra = null) => h('div', { className: `bl-node${me ? ' me border-primary' : ''} card card-sm` },
  h('div', { className: 'card-body p-2 text-center' }, icon(iconName, 22, me ? 'text-primary' : 'text-secondary'), h('div', { className: 'fw-bold' }, title), line, extra));

// One mesh peer as a small box: its MAC, the port it is reached through, link state and signal.
function peerNode(p) {
  return h('div', { className: 'bl-peer card card-sm' }, h('div', { className: 'card-body p-2 d-flex align-items-center gap-2' }, icon('router', 18, 'text-primary flex-shrink-0'),
    h('div', {}, h('div', { className: 'font-monospace small' }, p.mac),
      h('div', { className: 'text-secondary small' }, `via ${p.port} · `, badge(p.plink ?? 'unknown', p.plink === 'ESTAB' ? 'success' : 'warning'), p.signal != null ? ` ${p.signal} dBm` : ''))));
}

// The link between two nodes of the picture: a line, what it runs over and, under it, the mesh peers on the way.
const treeLink = (text, peers) => h('div', { className: 'vstack gap-2 text-center' }, h('div', { className: 'line border-top border-2 border-primary opacity-75 mx-auto w-50' }),
  h('div', { className: 'text-secondary small' }, text), peers?.length ? h('div', { className: 'd-flex flex-wrap justify-content-center gap-2' }, peers.map(peerNode)) : null);

// Where this bridge sits in the spanning tree: the root bridge, the port leading to it and its cost. The mesh peers behind its mesh ports are
// bridges (or clients) reached over the air: the root lists the ones that reach the network through it, and another bridge names the peer on
// the way to the root.
export function stpDiagram(b, mesh) {
  if (!b.stp) return h('div', { className: 'bl-stp off text-secondary' }, 'Spanning tree is disabled: the bridge forwards on every linked port and cannot detect loops.');
  const me = treeNode('diagram-2', b.name, h('div', { className: 'font-monospace small text-break' }, b.bridge_id), true);
  if (b.is_root) {
    const peers = b.members.flatMap(m => (mesh.get(m.name)?.peers ?? []).map(p => ({ ...p, port: m.name })));
    const note = h('div', { className: 'text-secondary' }, 'This bridge is the spanning-tree root: all other bridges reach the network through it.');
    if (!peers.length) return h('div', { className: 'bl-stp root vstack gap-2' }, me, note);
    // The same shape as a bridge that is not the root, mirrored: this bridge, the link over the mesh with the peer on it, and what is behind
    // it. The root cannot see the ID of the bridge behind a peer (only that bridge knows it), so that node says what it is without one.
    const ports = [...new Set(peers.map(p => p.port))];
    const cost = ports.map(n => b.members.find(m => m.name === n)?.brport?.path_cost).find(c => c != null);
    return h('div', { className: 'bl-stp root vstack gap-2' }, me,
      treeLink(`via ${ports.join(', ')}${cost != null ? ` · path cost ${cost}` : ''}`, peers),
      treeNode('router', peers.length === 1 ? 'Downstream bridge' : `${peers.length} downstream peers`, h('div', { className: 'text-secondary small' }, 'reached over the mesh')),
      note);
  }
  const viaPeers = (mesh.get(b.root_port_name)?.peers ?? []).map(p => ({ ...p, port: b.root_port_name }));
  return h('div', { className: 'bl-stp vstack gap-2' },
    treeNode('router', 'Root bridge', h('div', { className: 'font-monospace small text-break' }, b.root_id)),
    treeLink(`via ${b.root_port_name ?? `port ${b.root_port}`} · path cost ${b.root_path_cost}`, viaPeers),
    me);
}

// The facts of the bridge's configuration and live traffic; the STP rows only appear when STP is on.
function settings(b) {
  const t = traffic(b.name);
  return infoList([
    ['Bridge ID', mono(b.bridge_id ?? '–')],
    b.stp ? ['Priority', `${b.priority} (lower wins)`] : null,
    b.stp ? ['Timers', `hello ${fmtSpan(b.hello_time)} · forward delay ${fmtSpan(b.forward_delay)} · max age ${fmtSpan(b.max_age)}`] : null,
    ['MAC aging', fmtSpan(b.ageing_time)],
    ['Learned MACs', fmtNum(b.macs)],
    ['VLAN filtering', b.vlan_filtering ? h('span', {}, onOff(true), ` default PVID ${b.default_pvid ?? '–'}`) : onOff(false)],
    ['IGMP snooping', h('span', {}, onOff(b.igmp_snooping), b.igmp_snooping ? h('span', {}, ' querier ', onOff(b.multicast_querier)) : null)],
    ['VLAN devices', b.vlans?.length ? h('span', { className: 'badge-list' }, b.vlans.map(v => badge(`${v.name} (${v.vid})`, v.up ? 'success' : 'danger'))) : muted('none')],
    ['MAC · MTU', `${b.mac ?? '–'} · ${b.mtu ?? '–'}`],
    ['Throughput', h('span', {}, icon('arrow-down', 12), fmtLine(t.rxNow), '  ', icon('arrow-up', 12), fmtLine(t.txNow))],
  ]);
}

// Type badge of a member: Wi-Fi members also show their SSID (or radio) and radio, and a mesh interface its peers.
function kindLabel(m, mesh) {
  const link = mesh.get(m.name);
  if (link) return h('span', {}, badge('Mesh', 'info'), ` ${link.id ?? ''} `, muted(`· ${m.phy ?? ''} · ${link.peers.length} peer${link.peers.length === 1 ? '' : 's'}`));
  if (m.kind === 'wifi') return h('span', {}, badge('Wi-Fi'), ' ', m.ssid ?? m.phy ?? '', m.ssid ? muted(` · ${m.phy}`) : null);
  if (m.kind === 'ethernet') return badge('Ethernet');
  return badge(m.kind);
}

// The line under a member port: STP state, role and cost (brport), learned MACs, live rate and link flaps since open.
export function memberLine(m) {
  const t = traffic(m.name);
  const bp = m.brport;
  return h('div', { className: 'bl-member-line d-flex flex-wrap align-items-center gap-1 column-gap-2 text-secondary small' },
    bp ? badge(bp.state_name, stpKind(bp.state_name)) : null, bp?.role ? h('span', {}, STP_ROLE[bp.role]) : null, bp ? h('span', {}, `cost ${bp.path_cost}`) : null,
    h('span', {}, `${fmtNum(m.macs)} MACs`),
    m.carrier ? h('span', {}, icon('arrow-down', 12), fmtLine(t.rxNow), ' ', icon('arrow-up', 12), fmtLine(t.txNow)) : null);
}

// One member port: link, then its line.
export function memberRow(m, mesh) {
  return h('div', { className: 'bl-member list-group-item px-0' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-1 column-gap-2' }, h('span', { className: `status-dot flex-shrink-0 ${m.carrier ? 'status-green' : 'status-secondary'}` }), h('strong', {}, m.name), kindLabel(m, mesh),
      m.carrier ? badge(m.speed ? fmtSpeed(m.speed) : 'link up', 'success') : badge('no link', ''), newFlaps(m) ? badge(`+${newFlaps(m)} flaps`, 'warning') : null),
    h('div', { className: 'mt-1' }, memberLine(m)));
}

// A titled block of the panel.
const block = (title, ...body) => h('div', { className: 'vstack gap-2' }, h('h4', { className: 'mb-0' }, title), ...body);

// The live information of the bridge called `name`, or null when the router has no such bridge (a bridge that is configured but not running).
// `net` is the flab.network status; `mesh` the flab.mesh status or null.
export function bridgeLive(net, mesh, name) {
  const b = (net?.bridges ?? []).find(x => x.name === name);
  if (!b) return null;
  const peers = meshByIface(mesh);
  return h('div', { className: 'bl vstack gap-3' },
    h('div', { className: 'bl-head d-flex flex-wrap align-items-center gap-2' },
      h('span', { className: `status-dot ${b.up && b.carrier ? 'status-green' : 'status-red'}` }), badge(b.up ? 'up' : 'down', b.up ? 'success' : 'danger'),
      b.stp ? badge(b.is_root ? 'STP root' : 'STP: not root', b.is_root ? 'success' : 'info') : badge('STP off', 'warning'),
      b.vlan_filtering ? badge('VLAN filtering', 'info') : null,
      b.topology_change ? badge('topology change', 'warning') : null),
    stpDiagram(b, peers),
    block('Settings now', settings(b)),
    block(`Member ports (${b.members.length})`, b.members.length ? h('div', { className: 'list-group list-group-flush' }, b.members.map(m => memberRow(m, peers))) : muted('No member ports')));
}
