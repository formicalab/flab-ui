// The body of a bridge's panel: what the bridge is doing and the options that configure it, together, one topic at a time. A topic (ports, spanning tree,
// VLANs and MAC table, multicast, addressing) is a section under a heading of its own, with a badge or two that say how it is now; inside are a plain-words
// line, the facts the router reports ("Running now") and, when the bridge has a section in the configuration, its options (the few that matter, then
// the "Advanced options" block). The live facts come from the flab.network status (`ctx.live.net`) and the optional flab.mesh status; the options from the draft.
// Tabler only: cards, badges and a description list (the `bl` and `np-*` classes that the tests select stay as hooks). No folds.
import { h } from '../../core/dom.js';
import { badge, button, muted, mono } from '../../core/ui.js';
import { fmtNum, fmtSpan } from '../../core/format.js';
import { idOf } from './schema.js';
import { bridgeTopics, isSet } from './panelmodel.js';
import { bridgeBadges, bridgeRates, filteringValue, memberRow, meshByIface, onOff, stpDiagram, timersText, vlanDevicesValue } from './bridgelive.js';
import { advancedSection, fieldRows, nowBox, pageLink, topicFold, topicItem } from './panelparts.js';
import { portsPicker } from './controls.js';
import { t, tn } from '../../core/i18n.js';

// The row of badges under the panel header: whether the bridge is up, its spanning-tree role and what else sets it apart.
function statusStrip(b) {
  if (!b) return h('div', { className: 'bl-head text-secondary' }, t('The router does not run this bridge at the moment.'));
  return h('div', { className: 'bl-head vstack gap-1' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, bridgeBadges(b)),
    h('div', { className: 'text-secondary small' }, bridgeRates(b), `  ·  ${t('{n} learned MACs', { n: fmtNum(b.macs) })}`));
}

// The live facts of each topic, from the status of the bridge `b`.
function facts(b, id) {
  if (id === 'stp') {
    if (!b.stp) return [];
    return [
      [t('Bridge ID'), mono(b.bridge_id ?? '–')],
      [t('Role'), b.stp_userspace ? t('Not reported: spanning tree runs in user space') : b.is_root ? t('This bridge is the root') : t('Not the root: root port {port}, path cost {cost}', { port: b.root_port_name ?? b.root_port, cost: b.root_path_cost })],
      [t('Priority'), t('{priority} (lower wins)', { priority: b.priority })],
      [t('Timers'), timersText(b)],
    ];
  }
  if (id === 'vlan') {
    return [
      [t('VLAN filtering'), filteringValue(b)],
      [t('VLAN devices'), vlanDevicesValue(b)],
      [t('MAC table'), t('{n} learned · aging {time}', { n: fmtNum(b.macs), time: fmtSpan(b.ageing_time) })],
    ];
  }
  if (id === 'multicast') return [[t('IGMP snooping'), onOff(b.igmp_snooping)], [t('Querier'), onOff(b.multicast_querier)]];
  if (id === 'packet') return [[t('MAC address'), mono(b.mac ?? '–')], ['MTU', String(b.mtu ?? '–')]];
  return [];
}

// What the title of a topic says about the bridge now: the badges next to its name.
function summary(b, id, ports, wireless) {
  if (id === 'ports') return [badge(tn('{n} port', '{n} ports', ports)), wireless ? badge(t('{n} wireless', { n: wireless })) : null, b ? badge(t('{n} of {total} linked', { n: b.members.filter(m => m.carrier).length, total: b.members.length }), 'success') : null];
  if (!b) return [];
  if (id === 'stp') return [!b.stp ? badge(t('off'), 'warning') : b.stp_userspace ? badge(t('on'), 'success') : badge(b.is_root ? t('root') : t('not root'), b.is_root ? 'success' : 'info')];
  if (id === 'vlan') return [b.vlan_filtering ? badge(t('VLAN filtering on'), 'info') : badge(t('no VLAN filtering')), badge(t('{n} MACs', { n: fmtNum(b.macs) }))];
  if (id === 'multicast') return [onOff(b.igmp_snooping, t('IGMP snooping on'), t('IGMP snooping off'))];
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
    h('h4', { className: 'mb-0' }, t('Wireless members ({n})', { n: list.length })),
    h('p', { className: 'text-secondary small mb-0' }, t('These join through the "network" option of their Wi-Fi network, not through this list; they are configured on the'), ' ', pageLink('#radios', t('Wi-Fi radios page')), '.'),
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

  const items = topics.map(topic => {
    let body;
    if (topic.id === 'ports') {
      body = [
        d ? fieldRows([portsPicker(ctx, d, { onWifi: false })]) : (b?.members.length ? h('div', { className: 'list-group list-group-flush' }, b.members.filter(m => !isWireless(m, mesh)).map(m => memberRow(m, mesh))) : muted(t('No member ports'))),
        wirelessMembers(b, mesh),
        control && topic.essential.length ? fieldRows(topic.essential.map(control)) : null,
      ];
    } else {
      body = [
        topic.id === 'stp' && b ? stpDiagram(b, mesh) : null,
        b ? nowBox(facts(b, topic.id)) : null,
        control && topic.essential.length ? h('div', { className: 'subheader mb-n2' }, t('Configuration')) : null,
        control && topic.essential.length ? fieldRows(topic.essential.map(control)) : null,
        more(topic.more),
        topic.id === 'vlan' ? h('div', {}, button(t('Edit the VLAN table'), 'grid-3x3-gap', () => ctx.goView?.('vlans'), 'btn-outline-secondary btn-sm', { disabled: !ctx.goView, title: t('Opens the VLANs view: one row per VLAN, one column per port') })) : null,
        topic.id === 'packet' ? extra : null,
      ];
    }
    return topicItem({ iconName: topic.icon, title: topic.title, badges: summary(b, topic.id, ports, wireless), lead: topic.lead, body });
  });
  const column = topicFold(items);
  return h('div', { className: 'bl vstack gap-3' }, statusStrip(b), column);
}
