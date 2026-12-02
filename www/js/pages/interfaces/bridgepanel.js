// The body of a bridge's panel: what the bridge is doing and the options that configure it, together, one topic at a time. A topic (ports, spanning tree,
// VLANs and MAC table, multicast, addressing) is a section under a heading of its own, with a badge or two that say how it is now; inside are a plain-words
// line, the facts the router reports ("Running now") and, when the bridge has a section in the configuration, its options (the few that matter, then
// the "Advanced options" block). The live facts come from the flab.network status (`ctx.live.net`) and the optional flab.mesh status; the options from the draft.
// Tabler only: cards, badges and a description list (the `bl` and `np-*` classes that the tests select stay as hooks). No folds.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, muted, mono } from '../../core/ui.js';
import { fmtLine, fmtNum, fmtSpan } from '../../core/format.js';
import { traffic } from '../network/util.js';
import { idOf } from './schema.js';
import { bridgeTopics, isSet } from './panelmodel.js';
import { memberRow, meshByIface, onOff, stpDiagram } from './bridgelive.js';
import { advancedSection, fieldRows, nowBox, pageLink, topicFold, topicItem } from './panelparts.js';
import { portsPicker } from './controls.js';

// The row of badges under the panel header: whether the bridge is up, its spanning-tree role and what else sets it apart.
function statusStrip(b) {
  if (!b) return h('div', { className: 'bl-head text-secondary' }, 'The router does not run this bridge at the moment.');
  const t = traffic(b.name);
  return h('div', { className: 'bl-head vstack gap-1' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
      h('span', { className: `status-dot ${b.up && b.carrier ? 'status-green' : 'status-red'}` }), badge(b.up ? 'up' : 'down', b.up ? 'success' : 'danger'),
      b.stp ? badge(b.is_root ? 'STP root' : 'STP: not root', b.is_root ? 'success' : 'info') : badge('STP off', 'warning'),
      b.vlan_filtering ? badge('VLAN filtering', 'info') : null,
      b.topology_change ? badge('topology change', 'warning') : null),
    h('div', { className: 'text-secondary small' }, icon('arrow-down', 12), fmtLine(t.rxNow), '  ', icon('arrow-up', 12), fmtLine(t.txNow), `  ·  ${fmtNum(b.macs)} learned MACs`));
}

// The live facts of each topic, from the status of the bridge `b`.
function facts(b, id) {
  if (id === 'stp') {
    if (!b.stp) return [];
    return [
      ['Bridge ID', mono(b.bridge_id ?? '–')],
      ['Role', b.is_root ? 'This bridge is the root' : `Not the root: root port ${b.root_port_name ?? b.root_port}, path cost ${b.root_path_cost}`],
      ['Priority', `${b.priority} (lower wins)`],
      ['Timers', `hello ${fmtSpan(b.hello_time)} · forward delay ${fmtSpan(b.forward_delay)} · max age ${fmtSpan(b.max_age)}`],
    ];
  }
  if (id === 'vlan') {
    return [
      ['VLAN filtering', b.vlan_filtering ? h('span', {}, onOff(true), ` default PVID ${b.default_pvid ?? '–'}`) : onOff(false)],
      ['VLAN devices', b.vlans?.length ? h('span', { className: 'badge-list' }, b.vlans.map(v => badge(`${v.name} (${v.vid})`, v.up ? 'success' : 'danger'))) : muted('none')],
      ['MAC table', `${fmtNum(b.macs)} learned · aging ${fmtSpan(b.ageing_time)}`],
    ];
  }
  if (id === 'multicast') return [['IGMP snooping', onOff(b.igmp_snooping)], ['Querier', onOff(b.multicast_querier)]];
  if (id === 'packet') return [['MAC address', mono(b.mac ?? '–')], ['MTU', String(b.mtu ?? '–')]];
  return [];
}

// What the title of a topic says about the bridge now: the badges next to its name.
function summary(b, id, ports, wireless) {
  if (id === 'ports') return [badge(`${ports} port${ports === 1 ? '' : 's'}`), wireless ? badge(`${wireless} wireless`) : null, b ? badge(`${b.members.filter(m => m.carrier).length} of ${b.members.length} linked`, 'success') : null];
  if (!b) return [];
  if (id === 'stp') return [b.stp ? badge(b.is_root ? 'root' : 'not root', b.is_root ? 'success' : 'info') : badge('off', 'warning')];
  if (id === 'vlan') return [b.vlan_filtering ? badge('VLAN filtering on', 'info') : badge('no VLAN filtering'), badge(`${fmtNum(b.macs)} MACs`)];
  if (id === 'multicast') return [onOff(b.igmp_snooping, 'IGMP snooping on', 'IGMP snooping off')];
  if (id === 'packet') return [badge(`MTU ${b.mtu ?? '–'}`)];
  return [];
}

// Whether a member joins through a Wi-Fi network (a Wi-Fi interface or a mesh point) and not through the ports list.
const isWireless = (m, mesh) => m.kind === 'wifi' || mesh.has(m.name);

// The members that join through a Wi-Fi network instead of the ports list: Wi-Fi interfaces and mesh points, read only.
function wirelessMembers(b, mesh) {
  const list = (b?.members ?? []).filter(m => isWireless(m, mesh));
  if (!list.length) return null;
  return h('div', { className: 'vstack gap-1' },
    h('h4', { className: 'mb-0' }, `Wireless members (${list.length})`),
    h('p', { className: 'text-secondary small mb-0' }, 'These join through the "network" option of their Wi-Fi network, not through this list; they are configured on the ', pageLink('#radios', 'Wi-Fi radios page'), '.'),
    h('div', { className: 'list-group list-group-flush' }, list.map(m => memberRow(m, mesh))));
}

// The body of a bridge's panel. `name` is the bridge's name; `d` its device section in the draft, or null when the configuration has none; `control(field)` builds the
// control of one option (null when there is no section to edit); `values` are the draft values; `extra` the node of the options this page has no control for.
export function bridgeBody(ctx, { name, d, control, values, extra }) {
  const b = (ctx.live.net?.bridges ?? []).find(x => x.name === name) ?? null;
  const mesh = meshByIface(ctx.live.mesh);
  const topics = bridgeTopics();
  const wireless = (b?.members ?? []).filter(m => isWireless(m, mesh)).length;
  const ports = d ? values.ports.filter(p => p.trim()).length : (b?.members.length ?? 0) - wireless;

  // The options the topic has beyond the few that matter, as a plain block under them.
  const more = fields => {
    if (!control || !fields.length) return null;
    return advancedSection({ groups: [{ group: null, fields }], controlOf: control, isSetField: f => isSet(f, values[idOf(f)]) });
  };

  const items = topics.map(t => {
    let body;
    if (t.id === 'ports') {
      body = [
        d ? fieldRows([portsPicker(ctx, d, { onWifi: false })]) : (b?.members.length ? h('div', { className: 'list-group list-group-flush' }, b.members.filter(m => !isWireless(m, mesh)).map(m => memberRow(m, mesh))) : muted('No member ports')),
        wirelessMembers(b, mesh),
        control && t.essential.length ? fieldRows(t.essential.map(control)) : null,
      ];
    } else {
      body = [
        t.id === 'stp' && b ? stpDiagram(b, mesh) : null,
        b ? nowBox(facts(b, t.id)) : null,
        control && t.essential.length ? h('div', { className: 'subheader mb-n2' }, 'Configuration') : null,
        control && t.essential.length ? fieldRows(t.essential.map(control)) : null,
        more(t.more),
        t.id === 'vlan' ? h('div', {}, button('Edit the VLAN table', 'grid-3x3-gap', () => ctx.goView?.('vlans'), 'btn-outline-secondary btn-sm', { disabled: !ctx.goView, title: 'Opens the VLANs view: one row per VLAN, one column per port' })) : null,
        t.id === 'packet' ? extra : null,
      ];
    }
    return topicItem({ iconName: t.icon, title: t.title, badges: summary(b, t.id, ports, wireless), lead: t.lead, body });
  });
  const column = topicFold(items);
  return h('div', { className: 'bl vstack gap-3' }, statusStrip(b), column);
}
