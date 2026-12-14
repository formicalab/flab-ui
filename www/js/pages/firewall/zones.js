// The zones table: for every firewall zone its interfaces (configured, and the kernel devices the loaded rules really match), the three default
// policies, NAT, where it may forward to, and the traffic its reject/drop chains have turned away (with a live rate). With editing on, a row opens the zone's
// side panel (a click on the row or its cogwheel), has a remove (or Undo) button, a button adds a zone, and a row shows when it was changed and not saved yet.
// Tabler's card table, badges and button list.
import { h } from '../../core/dom.js';
import { badge, button, cardHead, muted, rollbackBadge } from '../../core/ui.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { packetsPerSec, fmtPps } from './util.js';
import { addButton, clickableRow, iconButton, pendingBadge, rowClass, settingsButton } from './parts.js';

// A zone's policy as a badge: explicit zone policies match the matrix colors (ACCEPT green, REJECT red, DROP dark);
// when unset at zone level, shows "Default (VERDICT)" so it is clear global defaults govern it.
function policyBadge(z, field, title = '') {
  const verdict = String(z[field] ?? 'DROP').toUpperCase();
  const explicit = z.values ? Boolean((z.values[field] ?? '').trim()) : true;
  if (!explicit) {
    const color = verdict === 'ACCEPT' ? 'text-success' : verdict === 'REJECT' ? 'text-danger' : 'text-body';
    return h('span', {
      className: `badge badge-outline ${color}`,
      title: `${t(title)} · ${t('Inherits global default ({verdict})', { verdict })}`,
    }, t('Default ({val})', { val: verdict }));
  }
  const kind = verdict === 'ACCEPT' ? 'success' : verdict === 'REJECT' ? 'danger' : '';
  return badge(verdict, kind, title);
}

// Plain selectable identifier label for an interface, kernel device, or zone (avoids badge soup on already-dense zone rows).
const chip = (text, isMono = false) => h('span', { className: isMono ? 'font-monospace' : '' }, text);
const itemList = (items, isMono = false) => h('div', { className: 'd-flex flex-wrap column-gap-2 row-gap-1' },
  items.map((item, i) => h('span', { className: 'text-nowrap' }, chip(item, typeof isMono === 'function' ? isMono(item) : isMono), i < items.length - 1 ? h('span', { className: 'text-secondary' }, ',') : null)));

// One line counting what the zone's reject/drop chains turned away in a direction ('from' the zone to the
// router, or 'to' the zone), with the byte total and a live packet rate; null when nft has no such counter.
function blockedLine(z, dir) {
  const b = dir === 'from' ? z.blocked_from : z.blocked_to;
  if (!b) return null;
  const pps = fmtPps(packetsPerSec(`zone/${z.name}/${dir}`));
  const phrase = b.action === 'drop'
    ? (dir === 'from' ? t('dropped from the zone to the router') : t('dropped on the way to the zone'))
    : (dir === 'from' ? t('rejected from the zone to the router') : t('rejected on the way to the zone'));
  return h('div', { className: 'small' }, h('b', {}, fmtNum(b.packets)), ` ${phrase}`,
    h('span', { className: 'text-secondary' }, ` · ${fmtBytes(b.bytes)}`), pps ? h('span', { className: 'ms-2 text-success' }, pps) : null);
}

// The cogwheel and Remove (or Undo) buttons of a zone row.
function actionsCell(z, ctx) {
  const buttons = z.removed
    ? [button('Undo', 'arrow-counterclockwise', () => ctx.restore('zones', z.id), 'btn-outline-secondary', { title: t('Keep this zone (undo the removal)') })]
    : [settingsButton(t('Settings of zone {zone}', { zone: z.name }), () => ctx.edit('zones', z.id), !ctx.canEdit), iconButton('x-lg', t('Remove zone {zone}', { zone: z.name }), () => ctx.remove('zones', z.id), !ctx.canEdit, 'btn-ghost-danger')];
  return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, buttons));
}

// One table row per zone: interfaces, kernel devices, the three default policies, forwarding targets and
// the traffic turned away. Disabled zones are dimmed.
function zoneRow(z, ctx) {
  const members = [...z.networks, ...(z.values ? [...z.values.device, ...z.values.subnet] : [])];
  const tr = h('tr', { id: `fw-zones-${z.id}`, className: rowClass(z, ctx?.active === `zones:${z.id}`) },
    h('td', {}, h('strong', {}, z.name), z.masq ? [' ', badge('NAT', 'info', t('Outgoing traffic is masqueraded: this zone faces the Internet'))] : null,
      z.removed || z.pending ? [' ', pendingBadge(z)] : null, z.enabled ? null : [' ', badge(t('disabled'))],
      z.mtu_fix ? h('div', { className: 'text-secondary small' }, t('MSS clamping')) : null),
    h('td', {}, members.length ? itemList(members, n => !z.networks.includes(n)) : muted(t('none'))),
    h('td', {}, z.devices.length ? itemList(z.devices, true) : muted(z.pending ? t('not loaded yet') : t('none loaded'))),
    h('td', {}, policyBadge(z, 'input', 'Traffic from this zone to the router itself')),
    h('td', {}, policyBadge(z, 'output', 'Traffic from the router itself into this zone')),
    h('td', {}, policyBadge(z, 'forward', 'Traffic between interfaces of this zone')),
    h('td', {}, z.forwards.length ? itemList(z.forwards) : muted(t('no other zone'))),
    h('td', {}, blockedLine(z, 'from'), blockedLine(z, 'to'),
      !z.blocked_from && !z.blocked_to ? muted(t('nothing counted')) : null),
    ctx ? actionsCell(z, ctx) : null);
  return ctx && ctx.canEdit && !z.removed ? clickableRow(tr, () => ctx.edit('zones', z.id)) : tr;
}

// The zones card: a concise verdict note, then the zones table with inline direction sublabels under the policy columns.
export function zonesCard(fw, ctx = null) {
  // [label, sublabel, tooltip]
  const cols = [
    ['Zone'], ['Interfaces'], ['Kernel devices'],
    ['Input policy', 'zone to the router', 'Default for traffic from this zone to the router itself.'],
    ['Output policy', 'router to the zone', 'Default for traffic from the router itself into this zone.'],
    ['Forward policy', 'within the same zone', 'Default for traffic between interfaces of this same zone.'],
    ['May forward to', 'other zones', 'Other zones this zone may send traffic to (forwarding sections).'],
    ['Turned away'],
    ...(ctx ? [['']] : []),
  ];
  const rows = fw.rows?.zones ?? fw.zones;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'shield-check', title: 'Zones', subtitle: tn('{n} zone · policies are defaults, specific rules are exceptions', '{n} zones · policies are defaults, specific rules are exceptions', fw.zones.length), end: ctx ? [rollbackBadge(30), addButton(t('Add zone'), () => ctx.edit('zones', null), ctx.canEdit)] : null }),
    h('div', { className: 'card-body border-bottom text-secondary small' },
      h('p', { className: 'mb-0' }, h('strong', { className: 'text-body' }, 'ACCEPT'), ' ', t('allows packets by default.'), ' ', h('strong', { className: 'text-body' }, 'REJECT'), ' ', t('refuses with a reply (TCP RST / ICMP unreachable).'), ' ', h('strong', { className: 'text-body' }, 'DROP'), ' ', t('silently discards with no reply. Replies to allowed connections are always permitted.'))),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table card-table table-vcenter table-hover fw-table' },
      h('thead', {}, h('tr', {}, cols.map(([label, sub, title]) => h('th', { title: title ? t(title) : '' },
        label ? t(label) : '',
        sub ? h('div', { className: 'fw-normal text-secondary', style: 'text-transform: none; font-size: .7rem; letter-spacing: 0' }, t(sub)) : null)))),
      h('tbody', {}, rows.length ? rows.map(z => zoneRow(z, ctx)) : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, t('No zones are configured. Add a zone to group interfaces under one set of policies.')))))),
    ctx ? h('div', { className: 'card-footer text-secondary small' }, t('Click a zone, or its cogwheel, for every option: policies, interfaces, masquerading and the zones it may forward to.')) : null);
}
