// The VLANs view of Devices and Interfaces, in Tabler's settings layout: the bridges that filter VLANs or have a VLAN table, and the switches driven through
// swconfig (their VLAN groups), are listed at the left, one section each, and the one picked shows its table at the right. A table is a matrix with one row per
// VLAN and one column per port, so it reads at a glance which ports carry which VLAN, tagged or untagged, and which VLAN a port puts untagged frames into (its
// PVID). A login that may change the network config gets an "Edit VLANs" button on each card (and "Set up VLAN filtering" on a bridge that has no table yet),
// which opens the editable card of vlanedit.js in its place, in the same section.
import { h } from '../../core/dom.js';
import { createSections } from '../../core/sections.js';
import { badge, button, emptyState, muted, statCard, statCards } from '../../core/ui.js';
import { editCard, editNotes, vlanCard } from './vlanedit.js';
import { t, tn } from '../../core/i18n.js';

// The section on show, kept across the redraws of the poll and the switch between reading and editing.
let current = null;

// The cell of one port in one VLAN: tagged or untagged, plus a PVID mark; empty when the port is not in the VLAN.
function cell(entry) {
  if (!entry) return h('td', { className: 'text-center text-secondary' }, '–');
  return h('td', { className: 'text-center' }, h('div', { className: 'badge-list justify-content-center' },
    badge(entry.tagged ? t('tagged') : t('untagged'), entry.tagged ? 'info' : ''), entry.pvid ? badge('PVID', 'success', 'Untagged frames that arrive on this port join this VLAN') : null));
}

// The matrix of `vlans` ([{ vid, ports: [{ name, tagged, pvid }] }]) over the columns `names`.
function matrix(vlans, names) {
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table vlan-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'VLAN'), names.map(n => h('th', { className: 'text-center' }, n)))),
    h('tbody', {}, vlans.map(v => h('tr', {}, h('td', {}, h('strong', {}, v.vid)), names.map(n => cell(v.ports.find(p => p.name === n))))))));
}

// The port names that appear in `vlans`, members of the bridge first in their order, the rest after.
function columns(vlans, order) {
  const seen = new Set(vlans.flatMap(v => v.ports.map(p => p.name)));
  return [...order.filter(n => seen.has(n)), ...[...seen].filter(n => !order.includes(n)).sort()];
}

// The button in the actions of a card header that opens the VLAN editor (the cogwheel); nothing for a login that may not change the config.
const editButton = (ctx, label = t('Edit VLANs')) => (ctx ? button(label, 'gear', ctx.open, 'btn-outline-secondary', { title: t('Edit the VLAN table') }) : null);

// The line under a card's title, in a body that has no table.
const bodyNote = text => h('div', { className: 'card-body' }, muted(text));

// The card of a bridge's VLAN table. `table.source` says whether it is the live kernel table or what the network config asks for.
function bridgeCard(b, ctx) {
  const table = b.vlan_table;
  const where = table.source === 'kernel' ? t('read from the kernel (bridge vlan show)') : table.source === 'config' ? t('from the network config (bridge-vlan sections); the live table needs the bridge tool (iproute2 bridge)') : '';
  return vlanCard({ title: t('Bridge {name} · VLANs', { name: b.name }), state: badge(b.vlan_filtering ? t('VLAN filtering on') : t('VLAN filtering off'), b.vlan_filtering ? 'success' : ''), note: where, end: [editButton(ctx)],
    body: table.vlans.length ? matrix(table.vlans, columns(table.vlans, [...b.members.map(m => m.name), b.name])) : bodyNote(t('VLAN filtering is on but no VLAN is configured on this bridge.')) });
}

// The card of a swconfig switch's VLAN groups; the PVID of each port comes from the port's own attribute.
function switchCard(sw, net, ctx) {
  const pvid = new Map(net.ports.map(p => [p.name, p.pvid]));
  const vlans = sw.vlans.map(v => ({ vid: v.vid, ports: v.ports.map(p => ({ ...p, pvid: pvid.get(p.name) === v.vid })) }));
  return vlanCard({ title: t('Switch {name} · VLAN groups', { name: sw.label ?? '' }), state: badge(sw.vlan_enabled ? t('VLANs on') : t('VLANs off'), sw.vlan_enabled ? 'success' : 'warning'), note: t('read with swconfig; the CPU port is not listed'),
    end: [editButton(ctx)], body: matrix(vlans, columns(vlans, sw.ports)) });
}

// The card of a bridge that has Ethernet ports but no VLAN table and does not filter: the way into the editor for setting one up.
// Its header avoids the words "VLANs" and "VLAN groups", which name the cards of the tables that exist.
function setupCard(b, ctx) {
  return vlanCard({ title: t('Bridge {name} · VLAN filtering', { name: b.name }), state: badge(t('VLAN filtering off'), ''), note: t('no bridge-vlan section in the network config'), end: [editButton(ctx, t('Set up VLAN filtering'))],
    body: bodyNote(t('This bridge does not filter VLANs: all its ports forward between each other. Set up VLAN filtering to give its ports different VLANs.')) });
}

// Whether a bridge without a VLAN table could get one: it has an Ethernet port.
const canFilter = b => b.members.some(m => m.kind === 'ethernet');

// The id of the section of a swconfig switch, as vlanmodel.js names its table.
const switchId = sw => `switch:${String(sw.node).replace(/^swconfig:/, '')}`;

// The sections of the view: [{ id, group, title, iconName, blurb, card }]. Reading: the bridges with a VLAN table, the bridges that could get one (only for a login that
// may edit) and the swconfig switches. Editing (`ctx.edit`): one editable card for each table of the editor.
function sectionsOf(net, ctx) {
  if (ctx?.edit) {
    return ctx.data.vlan.tables.map(table => ({
      id: table.key, group: table.kind === 'bridge' ? 'Bridges' : 'Switches', title: table.kind === 'bridge' ? table.name : table.label.replace(/^Switch /, ''), iconName: 'diagram-2',
      blurb: table.kind === 'bridge' ? tn('{n} VLAN · editing', '{n} VLANs · editing', table.rows.length) : tn('{n} group · editing', '{n} groups · editing', table.rows.length), card: editCard(ctx, table),
    }));
  }
  return [
    ...net.bridges.filter(b => b.vlan_table).map(b => ({ id: `bridge:${b.name}`, group: 'Bridges', title: b.name, iconName: 'diagram-2',
      blurb: b.vlan_filtering ? tn('{n} VLAN · filtering on', '{n} VLANs · filtering on', b.vlan_table.vlans.length) : tn('{n} VLAN · filtering off', '{n} VLANs · filtering off', b.vlan_table.vlans.length), card: bridgeCard(b, ctx) })),
    ...(ctx ? net.bridges.filter(b => !b.vlan_table && canFilter(b)).map(b => ({ id: `bridge:${b.name}`, group: 'Bridges', title: b.name, iconName: 'diagram-2', blurb: t('no VLAN table yet'), card: setupCard(b, ctx) })) : []),
    ...(net.switches ?? []).filter(sw => sw.kind === 'swconfig' && sw.vlans?.length).map(sw => ({ id: switchId(sw), group: 'Switches', title: sw.label ?? String(sw.node), iconName: 'diagram-2',
      blurb: sw.vlan_enabled ? tn('{n} VLAN group · VLANs on', '{n} VLAN groups · VLANs on', sw.vlans.length) : tn('{n} VLAN group · VLANs off', '{n} VLAN groups · VLANs off', sw.vlans.length), card: switchCard(sw, net, ctx) })),
  ];
}

// The stat cards of the view: how many bridges filter, how many VLANs the tables hold, how many VLAN devices the router runs.
function stats(net) {
  const bridges = net.bridges ?? [];
  const filtering = bridges.filter(b => b.vlan_filtering).length;
  const tables = bridges.filter(b => b.vlan_table).reduce((n, b) => n + b.vlan_table.vlans.length, 0) + (net.switches ?? []).filter(s => s.kind === 'swconfig').reduce((n, s) => n + (s.vlans?.length ?? 0), 0);
  const devices = net.vlans ?? [];
  return statCards(
    statCard(t('Bridges filtering VLANs'), `${filtering} / ${bridges.length}`, filtering ? t('the table is in force') : t('no bridge filters yet'), { iconName: 'diagram-2', tone: filtering ? 'success' : 'secondary' }),
    statCard(t('VLANs in the tables'), tables, t('bridge-vlan entries and switch groups'), { iconName: 'grid-3x3-gap', tone: 'azure' }),
    statCard(t('VLAN devices'), devices.length, devices.map(v => v.name).join(', ') || t('none'), { iconName: 'ethernet', tone: 'purple' }));
}

// The view: the stat cards, a line saying what the tables are, the notes of the editor and the sections. `net` is the flab.network status, `ctx` the editor's context
// (vlanpage.js; null for a login that may not change the config).
export function vlanView(net, ctx) {
  const items = sectionsOf(net, ctx);
  const caption = h('div', { className: 'text-secondary' }, t('The VLANs of the bridges and the hardware switches: one row per VLAN, one column per port. The ports themselves are on the Ethernet ports page.'));
  const notes = ctx?.edit ? editNotes(ctx) : [];
  if (!items.length) return [stats(net), caption, ...notes, ...(ctx?.edit ? [] : [emptyState(t('No bridge or switch of this router has a VLAN table.'))])];
  const layout = createSections({ prefix: 'vl', label: t('VLAN tables'), current, onPick: id => { current = id; },
    items: items.map(({ card, ...item }) => item) });
  for (const item of items) layout.panelOf(item.id, item.card);
  const page = [stats(net), caption, ...notes, layout.build()];
  if (ctx?.edit) {
    // Marks the controls that hold an error and refreshes the review banner, then the sections that hold one.
    ctx.sync();
    layout.markErrors();
  }
  return page;
}
