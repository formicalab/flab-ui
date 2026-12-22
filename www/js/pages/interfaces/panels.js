// The contents of the side panel (drawer) of the Devices and Interfaces page, and the "New network" wizard. The board (board.js) opens a
// panel for the item the user clicked and builds its contents here; every panel edits the one shared draft of editor.js through the editing
// context `ctx` (editor.js editContext): a control calls ctx.touched() after an edit and ctx.redraw() when the shape of the form changes.
//
// Contract (the board depends on exactly this):
//   interfacePanel(ctx, id)     the panel of the interface whose draft id is `id` (ifaceList(...).id): { title, subtitle, body, footer }
//   devicePanel(ctx, ref)       the panel of a device: `ref` is { id } for a section of the draft (deviceList(...).id) or { name } for a
//                               device that exists on the router without a section (a port, a bridge the config does not hold)
//   globalsPanel(ctx)           the panel of the network-wide settings (the `globals` section), same shape
//   openWizard(ctx, onDone, onOpen)   opens the "New network" drawer; `onDone({ iface, device })` gets the draft ids it added, `onOpen(ids)` is called by its Open button
//   portSettings(ctx, name)     the device settings form of the Ethernet port `name`, a node the Ethernet ports page shows in its side panel
// `title` and `subtitle` are strings, `body` is a node, `footer` is an array of nodes (or empty); portSettings returns only a node.
//
// The words follow the OpenWrt documentation (/docs/guide-user/network/network_configuration): a network DEVICE (a NIC or a switch port) or a
// bridge device carries frames; an INTERFACE (a "logical network") holds the IP configuration and sits on one device; a firewall zone groups
// interfaces. A `device` section is optional when the interface can sit on the port itself, so a port without one is normal.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, mono, muted } from '../../core/ui.js';
import { note } from '../../core/forms.js';
import { fmtDur } from '../../core/format.js';
import { fmtSpeed } from '../network/util.js';
import { DEVICE_FIELDS, DEVICE_TYPES, GLOBALS_FIELDS, GLOBALS_READONLY, IFACE_FIELDS, idOf } from './schema.js';
import { addDevice, deviceList, deviceValues, ifaceList, managementNote, protoLabel, removeDevice, removeInterface, restoreDevice, restoreInterface, setProto } from './model.js';
import { bridgeBody } from './bridgepanel.js';
import { controlFor, deviceField, extraOptions, interfaceField, nameControl, stateBadge } from './controls.js';
import {
  DEVICE_NAME_MAX, OWNER_PAGES, SETTINGS_LEAD, deviceItems, deviceSettings, droppedBy, effectiveDevice, interfaceNameMax, interfaceSettings, isSet, otherProtoText,
  usedByDevice, usedByInterface, vlanName, zoneText,
} from './panelmodel.js';
import { advancedSection, fieldRows, infoList, nowBox, optionList, pageLink, protoCards, section, topicFold, topicItem } from './panelparts.js';
import { t, tn } from '../../core/i18n.js';

export { openWizard } from './wizard.js';

//#region Shared parts

// The panel for an item that is gone (removed in the form, or no longer on the router).
const gone = (title, text) => ({ title, subtitle: '', body: h('div', { className: 'ne-form vstack gap-4' }, muted(text)), footer: [] });

// The body of a panel: the sections in a column that wraps. `ne-form` is what the page's polling looks for (a form is open).
const panelBody = (...sections) => h('div', { className: 'ne-form vstack gap-4' }, ...sections.filter(Boolean));

// The Advanced options block of a panel: a plain block under the essential options with the groups of `groups` ([{ group, fields }]) built by `controlOf(field)`
// and the count of options that hold a value in its heading. `values` are the draft values and `extra` an optional node (the options this page has no control for).
const advancedBlock = (groups, controlOf, values, extra, cols) => advancedSection({ groups, controlOf, isSetField: f => isSet(f, values[idOf(f)]), extra, cols });

// The "Used by" rows of a panel as a section, or a muted line when nothing uses the item.
const usedSection = (rows, empty) => section(null, t('Used by'), null, rows.filter(Boolean).length ? infoList(rows) : muted(empty));

// A footer button that removes (or discards) the item; `warn` is a sentence shown above it when other things depend on the item.
function removeFooter(ctx, label, tip, onRemove, warn) {
  const b = button(label, 'trash', onRemove, 'btn-outline-secondary np-remove', { disabled: !ctx.canEdit, title: tip });
  return [warn ? h('div', { className: 'np-foot-note text-warning small w-100' }, warn) : null, b].filter(Boolean);
}

// The notice and Undo button of an item the form removes.
const removedBody = (what, undo) => panelBody(note('warn', t('{item} is removed when you save.', { item: what })), h('div', {}, button(t('Undo'), 'arrow-counterclockwise', undo)));

// The options of a section as read-only rows for infoList().
const rawRows = raw => Object.entries(raw).map(([k, v]) => [mono(k), mono(Array.isArray(v) ? v.join(', ') : String(v))]);

// A list of values, one per line, that wraps.
const lines = list => h('span', { className: 'd-block text-break' }, list.map(v => h('div', {}, mono(v))));

//#endregion

//#region Interface panel

// The addresses netifd reports for an interface, as "address/prefix".
const liveAddresses = live => [...(live?.['ipv4-address'] ?? []), ...(live?.['ipv6-address'] ?? [])].map(a => `${a.address}/${a.mask}`);

// The live facts of an interface as rows: its state, the device it runs on now (and the one its protocol creates), addresses, gateway and DNS.
function liveRows(s, v, live) {
  if (!live) return [[t('State'), muted(t('netifd has no running interface of this name.'))]];
  const addrs = liveAddresses(live);
  const prefixes = (live['ipv6-prefix-assignment'] ?? []).map(p => `${p.address}/${p.mask}`);
  const gateway = (live.route ?? []).find(r => r.mask === 0 && String(r.target).includes('.'))?.nexthop;
  const created = live.l3_device && live.l3_device !== live.device ? live.l3_device : v.proto === 'pppoe' ? effectiveDevice('pppoe', s.name) : null;
  return [
    [t('State'), h('span', {}, stateBadge(live), live.up && live.uptime != null ? muted(` ${t('up {time}', { time: fmtDur(live.uptime) })}`) : null)],
    live.device || created ? [t('Device now'), h('span', {}, mono(live.device ?? '–'), created ? h('span', {}, ` → ${t('creates')} `, mono(created)) : null)] : null,
    addrs.length ? [t('Addresses'), lines(addrs)] : null,
    prefixes.length ? [t('Prefixes'), lines(prefixes)] : null,
    gateway ? [t('Gateway'), mono(gateway)] : null,
    (live['dns-server'] ?? []).length ? ['DNS', lines(live['dns-server'])] : null,
  ];
}

// The "Used by" section of an interface: its firewall zone, the services run on it, the interfaces that ride on it, with links to the pages that edit them.
function interfaceUses(data, draft, s) {
  const u = usedByInterface(data, draft, s.id);
  const rows = [
    [t('Firewall zone'), u.zone ? h('span', {}, badge(u.zone.name, u.zone.input === 'ACCEPT' ? 'success' : 'info'), ' ', h('span', { className: 'text-secondary small' }, zoneText(u.zone)), ' ', pageLink('#firewall', t('Firewall page')))
      : h('span', {}, badge(t('no zone'), '', 'Not in any firewall zone'), ' ', pageLink('#firewall', t('Firewall page')))],
    [t('Services'), u.services.length ? h('span', {}, u.services.map(line => h('div', {}, line)), pageLink('#dhcp', t('DHCP page'))) : h('span', {}, muted(`${t('none')} `), pageLink('#dhcp', t('DHCP page')))],
    [t('Routes'), h('span', {}, muted(t('Static routes that name this interface are on the ')), pageLink('#routing', t('Routing page')))],
    u.riders.length ? [t('Others on it'), h('span', {}, u.riders.map(r => h('div', {}, mono(r.name), muted(` ${r.how}`))))] : null,
  ];
  return { rows, zone: u.zone, services: u.services, riders: u.riders };
}

// The read-only panel of an interface whose protocol this page does not edit: the options as they are in the file and the page that owns it.
function readOnlyInterface(ctx, s) {
  const proto = s.raw.proto ?? '';
  const owner = OWNER_PAGES[proto];
  const rows = [...rawRows(s.raw), ...Object.keys(s.secrets ?? {}).map(k => [mono(k), muted(t('hidden (a secret)'))])];
  const live = ctx.live.ifs.find(i => i.interface === s.name);
  // Only sections of the file are read only, so there is always something to list under "Used by".
  const uses = interfaceUses(ctx.base, ctx.draft, s);
  return {
    title: s.name, subtitle: t('Interface · {proto}', { proto: protoLabel(proto) }),
    body: panelBody(
      section(null, protoLabel(proto), t('{description}. This page does not edit this protocol: its options are shown as they are in the file, and it cannot be removed here.', { description: otherProtoText(proto) }),
        owner ? h('div', {}, h('a', { href: owner.href, className: 'btn btn-sm btn-outline-secondary' }, icon('arrow-right'), t(owner.label))) : null),
      section(null, t('State'), null, infoList(liveRows(s, { proto }, live))),
      section(null, t('Options in the file'), null, rows.length ? infoList(rows) : muted(t('No options.'))),
      usedSection(uses.rows, '')),
    footer: [],
  };
}

// The panel of an interface: where it connects, the protocol, its settings, and what uses it.
export function interfacePanel(ctx, id) {
  const s = ifaceList(ctx.base, ctx.draft).find(x => x.id === id);
  if (!s) return gone(t('Interface'), t('This interface is gone.'));
  if (s.removed) return { title: s.name, subtitle: t('Interface · to be removed'), body: removedBody(t('The interface {name}', { name: s.name }), () => { restoreInterface(ctx.draft, id); ctx.touched(); ctx.redraw(); }), footer: [] };
  if (!s.editable) return readOnlyInterface(ctx, s);

  const v = ctx.draft.ifaces[id];
  const live = ctx.live.ifs.find(i => i.interface === s.name);
  const entry = ctx.draft.ifaceAdded.find(a => a.id === id);
  const known = new Set(IFACE_FIELDS.map(f => f.key));
  const stored = [...Object.keys(s.raw), ...Object.keys(s.secrets ?? {})];
  const nameMax = interfaceNameMax(v.proto);

  // The control of one option of this interface.
  const control = f => controlFor(ctx, interfaceField(ctx, s, f), `if:${id}:${idOf(f)}`, v, false);
  const settings = interfaceSettings(v.proto, v);

  // The device the interface sits on, as a list with what each device is and what already uses it.
  const items = deviceItems(ctx.base, ctx.draft, id);
  const current = v.device.trim();
  if (current && !items.some(i => i.value === current)) items.push({ value: current, title: current, kind: 'unknown', what: t('The router has no device of this name at the moment.'), usedBy: [] });
  const connects = optionList({ name: `np-dev-${id}`, items, value: current, disabled: !ctx.canEdit,
    none: { value: '', title: t('No device'), what: t('The protocol creates its own device, or only Wi-Fi networks use this interface.') },
    onPick: value => { v.device = value; ctx.touched(); ctx.redraw(); } });

  // The protocol cards; what a switch drops is announced before the click and stays visible after it.
  const was = s.isNew ? null : s.raw.proto ?? '';
  const switched = was !== null && was !== v.proto ? droppedBy(v, was, v.proto, stored) : [];
  const protocol = [
    protoCards({ current: v.proto, disabled: !ctx.canEdit, cols: 'col-12', onPick: proto => { setProto(ctx.base, ctx.draft, id, proto); ctx.touched(); ctx.redraw(); },
      dropped: proto => droppedBy(v, v.proto, proto, stored) }),
    v.proto === '' ? note('warn', t('This interface has no protocol, so netifd ignores it and its device stays down, even with a cable plugged in. Pick one.')) : null,
    v.proto === 'none' ? muted(t('Protocol "none" brings the device up without any IP configuration.')) : null,
    switched.length ? note('info', t('Changed from {proto}: saving removes {list} from the file (the review lists it).', { proto: protoLabel(was), list: switched.join(', ') })) : null,
    v.proto === 'pppoe' ? muted(t('The PPP session is a device of its own called {device}; another interface can ride on it with @{name}.', { device: effectiveDevice('pppoe', s.name.trim() || '<name>'), name: s.name.trim() || '<name>' })) : null,
  ];

  // The essential options, then the Advanced options block.
  const extra = extraOptions(s.raw, s.secrets, known, 'interface');
  const settingsBody = [
    settings.essential.length ? fieldRows(settings.essential.map(control)) : null,
    advancedBlock(settings.groups, control, v, extra),
  ];

  const nameBox = s.isNew ? nameControl(ctx, entry, `if:${id}:name`, t('Interface name'),
    t('How the interface is called in /etc/config/network, by the firewall and the DHCP server: letters, digits and underscores, at most {max} characters for this protocol (the kernel limits a device name to {limit} characters including prefixes such as pppoe-). It cannot be changed once saved.', { max: nameMax, limit: DEVICE_NAME_MAX }), 'guest') : null;

  const uses = interfaceUses(ctx.base, ctx.draft, s);
  const rows = s.isNew ? [] : liveRows(s, v, live);
  const addrs = liveAddresses(live);
  const mgmtNote = managementNote(ctx.base, 'interface', s.name);
  const deviceWhat = items.find(i => i.value === current)?.what ?? '';
  const dependants = uses.riders.filter(r => r.how === t('borrows its device')).map(r => r.name);
  const removable = s.name !== 'loopback';
  return {
    title: s.name.trim() || t('New interface'),
    subtitle: s.isNew ? t('Interface · {proto} · not saved yet', { proto: protoLabel(v.proto) }) : t('Interface · {proto}', { proto: protoLabel(v.proto) }),
    body: panelBody(mgmtNote ? note('warn', mgmtNote) : null, rows.length ? nowBox(rows) : null, nameBox ? fieldRows([nameBox]) : null, topicFold([
      topicItem({ iconName: 'ethernet', title: t('Connects through'),
        badges: [current ? badge(current, '', deviceWhat) : badge(t('no device'), '')],
        lead: t('An interface holds the IP configuration of one network (a "logical network") and sits on one device: a network device (a port or NIC), a bridge device that groups ports, or a VLAN device that carries one tag. It can also borrow the device of another interface (@name). A device section is optional: an interface can sit on a port directly.'),
        body: connects }),
      topicItem({ iconName: 'diagram-3', title: t('Protocol'),
        badges: [v.proto === '' ? badge(t('none set'), 'warning') : badge(protoLabel(v.proto), 'info')], lead: t('The protocol is what the interface speaks on its device. It decides which settings apply.'), body: protocol }),
      topicItem({ iconName: 'gear', title: t('Settings'),
        badges: addrs.slice(0, 2).map(a => badge(a, '', 'Address now')), lead: SETTINGS_LEAD[v.proto] ?? t('This interface has no protocol yet.'), body: settingsBody }),
      s.isNew ? null : topicItem({ iconName: 'shield-check', title: t('Used by'),
        badges: [uses.zone ? badge(uses.zone.name, uses.zone.input === 'ACCEPT' ? 'success' : 'info') : badge(t('no zone')), uses.services.length ? badge(tn('{n} service', '{n} services', uses.services.length)) : null],
        body: infoList(uses.rows) }),
    ].filter(Boolean))),
    footer: removable ? removeFooter(ctx, s.isNew ? t('Discard interface') : t('Remove interface'), t('Delete the interface {name}', { name: s.name || '' }),
      () => { removeInterface(ctx.draft, id); ctx.touched(); ctx.redraw(); },
      dependants.length ? tn('{list} depends on this interface: removing it is refused until it is rebound or removed.', '{list} depend on this interface: removing it is refused until they are rebound or removed.', dependants.length, { list: dependants.join(', ') }) : null)
      : [muted(t('The loopback interface cannot be removed here.'))],
  };
}

//#endregion

//#region Device panel

// The "Used by" section of a device and how many interfaces and VLAN devices depend on it. A port's live bridge and VLAN devices are already in its details, so only what the details do not show is listed (one not saved yet).
function deviceUses(ctx, name, kind) {
  const u = usedByDevice(ctx.base, ctx.draft, name);
  const port = kind === 'port' ? (ctx.live.net?.ports ?? []).find(p => p.name === name) : null;
  const vlans = port ? u.vlans.filter(v => !(port.vlans ?? []).some(x => x.name === v)) : u.vlans;
  const rows = [
    u.interfaces.length ? [t('Interfaces'), lines(u.interfaces)] : null,
    vlans.length ? [t('VLAN devices'), lines(vlans)] : null,
    u.bridge && !(port && port.bridge === u.bridge) ? [t('Port of'), mono(u.bridge)] : null,
    u.wifi.length ? [t('Wi-Fi interfaces'), h('span', {}, u.wifi.map(n => h('div', {}, mono(n))), pageLink('#radios', t('Wi-Fi radios page')))] : null,
  ];
  const shownAbove = port && (port.bridge || (port.vlans ?? []).length);
  return { node: usedSection(rows, kind === 'port' ? (shownAbove ? t('No interface runs on this port itself.') : t('No interface, VLAN device or bridge uses this port.')) : t('Nothing uses this device yet.')), names: [...u.interfaces, ...u.vlans] };
}

// The panel of a device section: a bridge, a VLAN device, or the settings of an existing port. A device of another type is shown read only.
function sectionPanel(ctx, d) {
  const v = ctx.draft.devices[d.id];
  const type = DEVICE_TYPES.find(x => x.id === d.type);
  const live = d.type === 'bridge' ? (ctx.live.net?.bridges ?? []).find(b => b.name === d.name) : (ctx.live.net?.vlans ?? []).find(x => x.name === d.name);
  const port = d.type === 'plain' ? (ctx.live.net?.ports ?? []).find(p => p.name === d.name) : null;
  const state = d.isNew ? t('not saved yet') : d.type === 'plain' ? (port ? (port.carrier ? t('link up') : t('no link')) : t('not present')) : live ? (live.up ? t('up') : t('down')) : t('not present');
  const subtitle = `${d.type === 'bridge' ? t('Bridge device') : d.type === 'plain' ? t('Network device settings') : t('VLAN device')} · ${state}`;
  if (d.removed) return { title: d.name, subtitle, body: removedBody(t('The device section for {name}', { name: d.name }), () => { restoreDevice(ctx.draft, d.id); ctx.touched(); ctx.redraw(); }), footer: [] };
  if (!d.editable) {
    return { title: d.name, subtitle: t('Device · {type}', { type: d.type }), footer: [],
      body: panelBody(section(null, t('A {type} device', { type: d.type }), t('This page does not edit this type of device: its options are shown as they are in the file.'),
        infoList(rawRows(d.raw)))) };
  }
  const known = new Set([...DEVICE_FIELDS.map(f => f.key), 'name', 'type', 'ports']);
  const entry = ctx.draft.devAdded.find(a => a.id === d.id);
  const settings = deviceSettings(d.type);
  const vlan = d.type === '8021q' || d.type === '8021ad';
  const tagIds = ['ifname', 'vid'];

  // A VLAN device's name follows its base device and ID while the user has not typed another one (a name the model made up counts as not typed).
  const onVlanSet = f => value => {
    const before = vlanName(v.ifname, v.vid);
    v[idOf(f)] = value;
    if (d.isNew && entry && (!entry.name || entry.name === before || /^vlan\d*$/.test(entry.name))) entry.name = vlanName(v.ifname, v.vid) || entry.name;
    const box = ctx.inputs[`dev:${d.id}:name`];
    if (box && entry) box.value = entry.name;
  };
  // The control of one option of this device.
  const control = f => controlFor(ctx, deviceField(ctx, d, f), `dev:${d.id}:${idOf(f)}`, v, false, vlan && tagIds.includes(idOf(f)) ? onVlanSet(f) : undefined);
  const hints = {
    bridge: [t('The name of the bridge device, usually br-<something>. At most {max} characters; it cannot be changed once saved.', { max: DEVICE_NAME_MAX }), 'br-guest'],
    plain: [t('The name of the port or device the settings are for (for example lan1 or eth1). It cannot be changed once saved.'), 'lan1'],
  };
  const [hint, placeholder] = hints[d.type] ?? [t('The name of the VLAN device, usually base.id (eth1.200). At most {max} characters; it cannot be changed once saved.', { max: DEVICE_NAME_MAX }), 'eth1.200'];
  const nameBox = d.isNew ? nameControl(ctx, entry, `dev:${d.id}:name`, t('Device name'), hint, placeholder, d.type === 'plain' ? (ctx.base.net?.ports ?? []).map(p => p.name) : []) : null;

  // A new VLAN device can still be 802.1Q or 802.1ad; an existing section's type is not rewritten by a save.
  const typeBox = vlan ? h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t('VLAN type')),
    d.isNew ? h('select', { className: 'form-select form-select-sm', disabled: !ctx.canEdit, onchange: e => { entry.type = e.target.value; ctx.touched(); ctx.redraw(); } },
      ['8021q', '8021ad'].map(kind => h('option', { value: kind, selected: kind === d.type }, t(DEVICE_TYPES.find(x => x.id === kind).label)))) : h('div', {}, badge(t(type.label), 'info')),
    h('div', { className: 'text-secondary small set-hint' }, t(type.hint))) : null;

  const main = vlan
    ? [section(1, t('VLAN tag'), t('A VLAN device carries only the frames of one VLAN tag of its base device (a port or a bridge), as a device of its own. An interface can then sit on it.'),
      fieldRows([typeBox, ...tagIds.map(id => control(settings.essential.find(f => idOf(f) === id)))]))]
    : [];
  const rest = vlan ? settings.essential.filter(f => !tagIds.includes(idOf(f))) : settings.essential;
  const groups = settings.groups.map(g => ({ group: g.group, fields: g.fields.filter(f => !vlan || !tagIds.includes(idOf(f))) })).filter(g => g.fields.length);
  const settingsSection = () => section(2, t('Settings'), d.type === 'plain' ? t('Settings here change how the network device itself behaves. The device section is optional: without one the port works with its defaults.') : null,
    rest.length ? fieldRows(rest.map(control)) : null,
    advancedBlock(groups, control, v, extraOptions(d.raw, d.secrets, known, 'device section')));
  const uses = deviceUses(ctx, d.name.trim(), d.type === 'plain' ? 'port' : d.type);
  // A bridge's options and live facts are together in its topics (bridgepanel.js); the other devices have their settings section.
  const body = d.type === 'bridge'
    ? [bridgeBody(ctx, { name: d.name.trim(), d, control, values: v, extra: extraOptions(d.raw, d.secrets, known, 'device section') })]
    : [...main, settingsSection()];
  const mgmtNote = d.type === 'bridge' ? managementNote(ctx.base, 'bridge', d.name.trim()) : null;
  return {
    title: d.name.trim() || t('New device'), subtitle,
    body: panelBody(mgmtNote ? note('warn', mgmtNote) : null, nameBox ? fieldRows([nameBox]) : null, ...body, uses.node),
    footer: removeFooter(ctx, d.isNew ? t('Discard device') : d.type === 'plain' ? t('Remove the settings') : d.type === 'bridge' ? t('Remove bridge') : t('Remove VLAN device'),
      t('Delete the device section {name}', { name: d.name || '' }), () => { removeDevice(ctx.draft, d.id); ctx.touched(); ctx.redraw(); },
      uses.names.length ? tn('{list} runs on this device: removing it is refused until it is rebound or removed.', '{list} run on this device: removing it is refused until they are rebound or removed.', uses.names.length, { list: uses.names.join(', ') }) : null),
  };
}

// The panel of a device that exists on the router but has no device section: its live facts, and the means to give it settings of its own.
function livePanel(ctx, name) {
  const net = ctx.live.net;
  const bridge = (net?.bridges ?? []).find(b => b.name === name);
  const vlan = (net?.vlans ?? []).find(v => v.name === name);
  const port = (net?.ports ?? []).find(p => p.name === name);
  const kind = bridge ? t('Bridge device') : vlan ? t('VLAN device') : t('Network device');
  const rows = bridge ? [[t('State'), badge(bridge.up ? t('up') : t('down'), bridge.up ? 'success' : 'danger')], [t('Members'), lines(bridge.members.map(m => m.name))]]
    : vlan ? [[t('State'), badge(vlan.up ? t('up') : t('down'), vlan.up ? 'success' : 'danger')], [t('Tag'), t('VLAN {vid} on {parent}', { vid: vlan.vid, parent: vlan.parent })]]
      : port ? [[t('State'), port.carrier ? badge(port.speed ? t('up, {speed}', { speed: fmtSpeed(port.speed) }) : t('up'), 'success') : badge(t('no link'))]] : [];
  const uses = deviceUses(ctx, name, 'device');
  const add = button(t('Add settings for this device'), 'plus-lg', () => {
    const id = addDevice(ctx.base, ctx.draft, 'plain');
    ctx.draft.devAdded.find(a => a.id === id).name = name;
    ctx.touched();
    ctx.redraw();
  }, 'btn-outline-secondary', { disabled: !ctx.canEdit });
  if (bridge) {
    const mgmtNote = managementNote(ctx.base, 'bridge', name);
    return {
      title: name, subtitle: kind,
      body: panelBody(
        mgmtNote ? note('warn', mgmtNote) : null,
        section(null, t('Settings'), t('The router runs this bridge, but the configuration has no device section for it, which is normal: it works with its defaults, and an interface can sit on it directly. Add a section to give it settings of its own.'), h('div', {}, add)),
        bridgeBody(ctx, { name, d: null, control: null, values: null, extra: null }),
        uses.node),
      footer: [],
    };
  }
  const about = bridge ? t('A bridge device the router reports. It has no device section in the configuration, which is normal: it works with its defaults, and an interface can sit on it directly.')
    : vlan ? t('A VLAN device the router reports. It has no device section in the configuration, which is normal: it works with its defaults, and an interface can sit on it directly.')
      : t('A network device the router reports. It has no device section in the configuration, which is normal: it works with its defaults, and an interface can sit on it directly.');
  return {
    title: name, subtitle: kind,
    body: panelBody(
      section(null, t('Now'), about, infoList(rows)),
      section(null, t('Settings'), t('Give the device settings of its own (MTU, MAC address, link speed, flow control) by adding a device section for it.'), h('div', {}, add)),
      uses.node),
    footer: [],
  };
}

// The panel of a device: `ref` is { id } for a section of the draft or { name } for a device by name (a section of that name is used when there is one).
export function devicePanel(ctx, ref) {
  const all = deviceList(ctx.base, ctx.draft);
  const d = ref.id ? all.find(x => x.id === ref.id) : all.find(x => x.name === ref.name);
  if (d) return sectionPanel(ctx, d);
  if (ref.id) return gone(t('Device'), t('This device is gone.'));
  return livePanel(ctx, ref.name ?? '');
}

//#endregion

//#region Port settings

// The values of the form of a port that has no device section yet: the defaults, until the first change. That change adds the section to the draft
// (named after the port), moves the inputs already on the page to the names of the new section and from then on writes to it, so the form needs no
// separate step to start. onAdd(id) is called then, to show what only a section has (the reset button).
function pendingValues(ctx, name, onAdd) {
  const defaults = deviceValues({}, 'plain');
  let real = null;
  return new Proxy(defaults, {
    get: (t, k) => (real ?? t)[k],
    set: (t, k, v) => {
      if (!real) {
        const id = addDevice(ctx.base, ctx.draft, 'plain');
        ctx.draft.devAdded.find(a => a.id === id).name = name;
        real = ctx.draft.devices[id];
        onAdd(id);
        const from = `dev:${name}:`;
        for (const key of Object.keys(ctx.inputs).filter(k2 => k2.startsWith(from))) { ctx.inputs[`dev:${id}:${key.slice(from.length)}`] = ctx.inputs[key]; delete ctx.inputs[key]; }
      }
      real[k] = v;
      return true;
    },
  });
}

// The settings of the port `name` for the Ethernet ports page, shown in the side panel the Ethernet ports table opens from a port's Settings button: the device settings of the port (MTU,
// MAC address, link speed, flow control and the rest). A port without a device section shows the same form with the defaults, and the first
// change gives it a section (it is optional: without one the port works with its defaults); a section can be reset to the defaults with the button below.
// It edits the one shared draft of editor.js through `ctx`.
export function portSettings(ctx, name) {
  const d = deviceList(ctx.base, ctx.draft).find(x => x.type === 'plain' && x.name.trim() === name);
  if (d?.removed) return removedBody(t('The device section for {name}', { name }), () => { restoreDevice(ctx.draft, d.id); ctx.touched(); ctx.redraw(); });
  if (d && !d.editable) return panelBody(section(null, t('Settings'), t('This page does not edit this device section: its options are shown as they are in the file.'), infoList(rawRows(d.raw))));
  const foot = h('div', { className: 'd-flex flex-wrap align-items-center gap-2' });
  // The reset button of the section `id`, with a note on what it does and on what still runs on the device.
  const fill = (id, isNew) => {
    const uses = deviceUses(ctx, name, 'port');
    const what = isNew ? t('This section is not saved yet: dropping it keeps the port as it is now, with its defaults.') : t('Resets the port to its defaults: the device section is deleted from the configuration when you save.');
    foot.replaceChildren(...removeFooter(ctx, isNew ? t('Drop the new settings') : t('Reset to defaults'), t('Delete the device section {name}', { name }),
      () => { removeDevice(ctx.draft, id); ctx.touched(); ctx.redraw(); },
      uses.names.length ? `${what} ${tn('{list} runs on this device: this is refused until it is rebound or removed.', '{list} run on this device: this is refused until they are rebound or removed.', uses.names.length, { list: uses.names.join(', ') })}` : what));
  };
  if (d) fill(d.id, d.isNew);
  const v = d ? ctx.draft.devices[d.id] : pendingValues(ctx, name, id => fill(id, true));
  const settings = deviceSettings('plain');
  const known = new Set([...DEVICE_FIELDS.map(f => f.key), 'name', 'type', 'ports']);
  const control = f => controlFor(ctx, deviceField(ctx, { name }, f), `dev:${d ? d.id : name}:${idOf(f)}`, v, false);
  const text = d ? t('These change how the network device itself behaves. The device section is optional: without one the port works with its defaults.')
    : t('The port works with its defaults, which is normal. Change a value to give it settings of its own (MTU, MAC address, link speed, flow control): the first change adds a device section for it.');
  // The form is in a side panel at most 34 rem wide: its text and number fields take two columns once the screen is wider than a phone; the check boxes are a row
  // of their own, one per line.
  const cols = 'col-12 col-sm-6';
  const isCheck = node => node.classList.contains('set-check');
  // Text and number fields in columns, then the check boxes, one per line; each check box sits in a column of its own: a check box that is itself the column would size to its text.
  const fieldsOf = controls => [
    controls.some(n => !isCheck(n)) ? fieldRows(controls.filter(n => !isCheck(n)), cols) : null,
    controls.some(isCheck) ? h('div', { className: 'row g-3' }, controls.filter(isCheck).map(n => h('div', { className: 'col-12' }, n))) : null,
  ];
  // Every option is in the form: the common ones first, then the rest in their groups (packet handling, ...).
  const sec = section(null, d ? (d.isNew ? t('Device section (not saved yet)') : t('Device section')) : t('Defaults'), text, ...fieldsOf(settings.essential.map(control)));
  const more = settings.groups.map(({ group, fields }) => section(null, group.title, group.legend, ...fieldsOf(fields.map(control))));
  const extra = d ? extraOptions(d.raw, d.secrets, known, 'device section') : null;
  return panelBody(sec, ...more, extra, foot);
}
//#endregion

//#region Network-wide settings

// The panel of the network-wide settings (the `globals` section of /etc/config/network): the ULA prefix, packet steering, the netifd log level and the VRF
// socket options are editable; the default DHCP DUID and any other option of the section are shown read only. A router whose plugin does not report the
// section gets the same options as a description, so the panel never pretends to know the values.
export function globalsPanel(ctx) {
  const g = ctx.base.cfg?.globals;
  const lead = t('The globals section of /etc/config/network holds options that belong to no interface and affect the whole network stack.');
  if (g === undefined || !ctx.draft?.globals) {
    return {
      title: t('Network-wide settings'), subtitle: t('The globals section'), footer: [],
      body: panelBody(
        section(null, t('What it is'), lead, note('info', t('This router does not report the globals section to this page (the flab.network plugin is out of date), so its values are not shown and it is not edited here.'))),
        section(null, t('Options'), null, infoList([...GLOBALS_FIELDS, ...GLOBALS_READONLY].map(f => [mono(f.key), t(f.hint)])))),
    };
  }
  const values = ctx.draft.globals;
  const control = f => controlFor(ctx, f, `gl:${idOf(f)}`, values, false);
  const known = new Set([...GLOBALS_FIELDS, ...GLOBALS_READONLY].map(f => f.key));
  const extra = extraOptions(g?.values ?? {}, g?.secrets, known, 'globals section');
  const readOnly = GLOBALS_READONLY.map(f => [t(f.label), g?.values[f.key] != null ? mono(String(g.values[f.key])) : muted(t('not set')), t(f.hint)]);
  return {
    title: t('Network-wide settings'), subtitle: g ? t('The globals section') : t('The globals section · not in the file yet'),
    body: panelBody(
      section(null, t('What it is'), lead, g ? null : note('info', t('The router has no globals section yet; saving a change creates it.'))),
      section(1, t('Settings'), t('Nothing is written until you press "Save and apply".'), fieldRows(GLOBALS_FIELDS.map(control))),
      section(2, t('Read only'), t('Options of the section this page shows but does not edit.'), infoList(readOnly.map(([label, value, hint]) => [label, h('span', {}, value, h('div', { className: 'text-secondary small' }, hint))])), extra)),
    footer: [],
  };
}

//#endregion
