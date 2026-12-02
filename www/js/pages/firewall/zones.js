// The zones table: for every firewall zone its interfaces (configured, and the kernel devices the loaded rules really match), the three default
// policies, NAT, where it may forward to, and the traffic its reject/drop chains have turned away (with a live rate). With editing on, a row opens the zone's
// side panel (a click on the row or its cogwheel), has a remove (or Undo) button, a button adds a zone, and a row shows when it was changed and not saved yet.
// Tabler's card table, badges and button list.
import { h } from '../../core/dom.js';
import { badge, button, cardHead, muted } from '../../core/ui.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { packetsPerSec, fmtPps } from './util.js';
import { addButton, clickableRow, iconButton, pendingBadge, rowClass, settingsButton } from './parts.js';

// A zone's policy as a badge: accept is green, reject/drop are neutral (refusing by default is normal).
const policyBadge = (p, title = '') => badge(String(p).toLowerCase(), p === 'ACCEPT' ? 'success' : 'info', title);

// A small outline badge naming an interface, a device or a zone; `mono` for kernel device names.
const chip = (text, mono = false) => h('span', { className: `badge badge-outline text-body${mono ? ' font-monospace' : ''}` }, text);

// One line counting what the zone's reject/drop chains turned away in a direction ('from' the zone to the
// router, or 'to' the zone), with the byte total and a live packet rate; null when nft has no such counter.
function blockedLine(z, dir, text) {
  const b = dir === 'from' ? z.blocked_from : z.blocked_to;
  if (!b) return null;
  const pps = fmtPps(packetsPerSec(`zone/${z.name}/${dir}`));
  return h('div', { className: 'small' }, h('b', {}, fmtNum(b.packets)), ` ${b.action === 'drop' ? 'dropped' : 'rejected'} ${text}`,
    h('span', { className: 'text-secondary' }, ` · ${fmtBytes(b.bytes)}`), pps ? h('span', { className: 'ms-2 text-success' }, pps) : null);
}

// The cogwheel and Remove (or Undo) buttons of a zone row.
function actionsCell(z, ctx) {
  const buttons = z.removed
    ? [button('Undo', 'arrow-counterclockwise', () => ctx.restore('zones', z.id), 'btn-outline-secondary', { title: 'Keep this zone (undo the removal)' })]
    : [settingsButton(`Settings of zone ${z.name}`, () => ctx.edit('zones', z.id), !ctx.canEdit), iconButton('x-lg', `Remove zone ${z.name}`, () => ctx.remove('zones', z.id), !ctx.canEdit)];
  return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, buttons));
}

// One table row per zone: interfaces, kernel devices, the three default policies, forwarding targets and
// the traffic turned away. Disabled zones are dimmed.
function zoneRow(z, ctx) {
  const members = [...z.networks, ...(z.values ? [...z.values.device, ...z.values.subnet] : [])];
  const tr = h('tr', { id: `fw-zones-${z.id}`, className: rowClass(z, ctx?.active === `zones:${z.id}`) },
    h('td', {}, h('strong', {}, z.name), z.masq ? [' ', badge('NAT', 'info', 'Outgoing traffic is masqueraded: this zone faces the Internet')] : null,
      z.removed || z.pending ? [' ', pendingBadge(z)] : null, z.enabled ? null : [' ', badge('disabled')],
      z.mtu_fix ? h('div', { className: 'text-secondary small' }, 'MSS clamping') : null),
    h('td', {}, members.length ? h('div', { className: 'badge-list' }, members.map(n => chip(n, !z.networks.includes(n)))) : muted('none')),
    h('td', {}, z.devices.length ? h('div', { className: 'badge-list' }, z.devices.map(d => chip(d, true))) : muted(z.pending ? 'not loaded yet' : 'none loaded')),
    h('td', {}, policyBadge(z.input, 'Traffic from this zone to the router itself')),
    h('td', {}, policyBadge(z.output, 'Traffic from the router itself into this zone')),
    h('td', {}, policyBadge(z.forward, 'Traffic between interfaces of this zone')),
    h('td', {}, z.forwards.length ? h('div', { className: 'badge-list' }, z.forwards.map(f => chip(f))) : muted('no other zone')),
    h('td', {}, blockedLine(z, 'from', 'from the zone to the router'), blockedLine(z, 'to', 'on the way to the zone'),
      !z.blocked_from && !z.blocked_to ? muted('nothing counted') : null),
    ctx ? actionsCell(z, ctx) : null);
  return ctx && ctx.canEdit && !z.removed ? clickableRow(tr, () => ctx.edit('zones', z.id)) : tr;
}

// The zones card: a legend explaining the policy semantics, then the zones table. `ctx` (null: read only) carries the edit actions.
export function zonesCard(fw, ctx = null) {
  // [label, tooltip]: the three policy columns are defaults, which the tooltips and the legend spell out.
  const cols = [
    ['Zone'], ['Interfaces'], ['Kernel devices'],
    ['Input policy', 'Default for traffic from this zone to the router itself. reject/drop: refused unless a rule below allows it.'],
    ['Output policy', 'Default for traffic from the router itself into this zone.'],
    ['Forward policy (inside zone)', 'Default for traffic between two interfaces of this same zone. Traffic to other zones is governed by "May forward to".'],
    ['May forward to', 'Other zones this zone may send traffic to (forwarding sections). Anything else is blocked unless a rule or port forward allows it.'],
    ['Turned away'],
    ...(ctx ? [['']] : []),
  ];
  const rows = fw.rows?.zones ?? fw.zones;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'shield-check', title: 'Zones', subtitle: `${fw.zones.length} zone${fw.zones.length === 1 ? '' : 's'} · policies are defaults, specific rules are exceptions`, end: ctx ? addButton('Add zone', () => ctx.edit('zones', null), ctx.canEdit) : null }),
    h('div', { className: 'card-body border-bottom text-secondary small' },
      h('p', { className: 'mb-2' }, h('b', {}, 'accept'), ' lets everything through by default. ', h('b', {}, 'reject'), ' and ', h('b', {}, 'drop'), ' refuse everything by default except what a specific rule or forwarding allows (reject answers the sender with an error, drop silently discards); replies to connections that were allowed are always let back in.'),
      h('p', { className: 'mb-0' }, h('b', {}, 'Input'), ' = zone to the router itself · ', h('b', {}, 'Output'), ' = router to the zone · ', h('b', {}, 'Forward'), ' = between interfaces of the same zone only; reaching other zones is the "May forward to" column. So a wan input of reject means: nothing from the Internet reaches the router except what the traffic rules and port forwards allow.')),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table card-table table-vcenter fw-table' },
      h('thead', {}, h('tr', {}, cols.map(([label, title]) => h('th', { title: title ?? '' }, label)))),
      h('tbody', {}, rows.length ? rows.map(z => zoneRow(z, ctx)) : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, 'No zones are configured. Add a zone to group interfaces under one set of policies.'))))),
    ctx ? h('div', { className: 'card-footer text-secondary small' }, 'Click a zone, or its cogwheel, for every option: policies, interfaces, masquerading and the zones it may forward to.') : null);
}
