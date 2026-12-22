// The Zones card: the blocks that decide where the resolver sends the queries it cannot answer itself, as UCI
// keeps them, listed in the order of the configuration (see forwarderItems in zones.js). For Unbound a zone is a `config zone`
// section of /etc/config/unbound (forward, stub or authoritative): one set of
// servers and settings for a list of domains, so a router with ninety Azure domains has one zone, not ninety. For dnsmasq a zone
// is one entry of the `server` list. The panel shows the WAN resolvers and whether they are
// used, and one table of the zones, each with a Settings (cogwheel) and a Remove button; both open the zone in the side panel, as the other editing pages do (see zoneform.js). Changes go into
// the draft of the page and are saved with the review banner (see edit.js and zones.js).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { searchControl } from '../../core/controls.js';
import { badge, button, muted } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtNum } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { clearTextHint, defaultForwarders, engineName, FLAG_HINTS, flagWords, isPublicIp, serverAddress, subject, wanNote, wanResolvers } from './model.js';
import { canEditForwarders, forwarderCounts, forwarderItems, matchItem, removeForwarder, restoreForwarder, saveForwarder, typeLabel } from './zones.js';
import { ZONE_TYPES } from './schema.js';
import { openZoneDrawer } from './zoneform.js';

// The domains drawn in a row before "+N more".
const DOMAIN_LIMIT = 6;

// A server address in mono type, with a TLS or clear-text badge when that is known.
function serverChip(addr, tls, engine) {
  const clear = isPublicIp(serverAddress(addr)) && (engine === 'dnsmasq' || tls === false);
  return h('span', { className: 'dns-server d-inline-flex align-items-center gap-2' }, copyValue(addr),
    tls === true ? badge('TLS', 'success', 'Queries to this server are encrypted (DNS over TLS).') : null,
    clear ? badge('clear text', 'warning', clearTextHint(engine)) : null);
}

// The flags of one row as badges (the tooltip says what the flag means).
const flagBadges = flags => h('div', { className: 'badge-list' }, flags.map(f => badge(flagWords([f])[0], 'info', FLAG_HINTS[f] ?? '')));

// What the badges of the table mean, one line each, for the engine in use: always visible, in the header of the card, so it can be
// read without hovering.
function labelsLegend(engine) {
  // One legend entry: a term (the badge) and its explanation.
  const row = (badgeNode, text) => [h('dt', { className: 'col-sm-4 col-xl-2' }, badgeNode), h('dd', { className: 'col-sm-8 col-xl-10' }, t(text))];
  const unbound = engine === 'unbound';
  return h('div', { className: 'dns-labels mt-3' },
    h('div', { className: 'subheader dns-labels-title mb-2' }, t('What the labels mean')),
    h('dl', { className: 'row g-2 mb-0' },
      row(badge('clear text', 'warning'), clearTextHint(engine)),
      row(badge('TLS', 'success'), unbound ? 'The zone sends its queries to the server over DNS over TLS, so nobody on the path can read them (option tls_upstream).' : 'Queries to this server are encrypted (DNS over TLS).'),
      ...(unbound ? row(badge(flagWords(['i'])[0], 'info'), FLAG_HINTS.i) : [...row(badge(flagWords(['local-only'])[0], 'info'), FLAG_HINTS['local-only']), ...row(badge(flagWords(['default-servers'])[0], 'info'), FLAG_HINTS['default-servers'])]),
      row(badge('disabled', ''), 'Switched off: the zone stays in the configuration but is not used.'),
      row(h('span', { className: 'badge-list' }, badge('new', 'info'), badge('edited', 'warning'), badge('removed', 'danger')), 'Pending edits in this page, not saved yet (applied through the pending-changes bell).')));
}

// What happens to a query when no default forwarder is set; null when the root zone has servers.
function noDefaultNote(data, engine) {
  if (defaultForwarders(data).length) return null;
  return engine === 'unbound'
    ? t('No default forwarders: Unbound resolves names itself, starting from the root servers.')
    : t('No default forwarders: dnsmasq asks the resolvers learned from the WAN (see Resolvers from the WAN).');
}

// The resolvers the WAN connection handed to the router, each marked as in use or not, and a sentence that says whether the
// resolver really asks them.
function wanBlock(data) {
  const w = wanResolvers(data);
  const chips = w.servers.map(s => h('span', { className: 'dns-server d-inline-flex align-items-center gap-2' }, copyValue(s.addr),
    s.used ? badge('in use', 'success', 'The resolver asks this server.') : badge('not used', '', 'The resolver does not ask this server.')));
  return h('div', { className: 'vstack gap-2' },
    h('div', { className: 'subheader' }, t('Resolvers from the WAN')),
    h('p', { className: 'text-secondary mb-0 dns-area-legend' }, wanNote(data)),
    chips.length ? h('div', { className: 'dns-servers d-flex flex-wrap column-gap-3 row-gap-1' }, chips) : null);
}

// The words for the header: whether the WAN resolvers are really asked.
const wanWords = { used: 'WAN resolvers in use', partly: 'some WAN resolvers in use', unused: 'WAN resolvers not used' };

// What a zone is and how many there are, then what the labels of the table mean.
function editBar(data, engine, edit) {
  const { forwarders, domains, file } = forwarderCounts(data, edit.getDraft());
  const counts = { zones: fmtNum(forwarders), count: fmtNum(domains) };
  let text = engine === 'dnsmasq'
    ? tn('Each entry of the server list of dnsmasq in /etc/config/dhcp is a zone: {zones} here, for {count} domain. They are listed in the order of the list; the entry with the longest matching domain answers a query. Edit, remove or add one; the review bar at the top saves the changes.',
      'Each entry of the server list of dnsmasq in /etc/config/dhcp is a zone: {zones} here, for {count} domains. They are listed in the order of the list; the entry with the longest matching domain answers a query. Edit, remove or add one; the review bar at the top saves the changes.', domains, counts)
    : tn('A zone is a block of /etc/config/unbound with the servers and settings for a list of domains: {zones} here, for {count} domain. They are listed in the order of the configuration; the zone with the longest matching domain answers a query, whatever its position. Edit, remove or add one; the review bar at the top saves the changes.',
      'A zone is a block of /etc/config/unbound with the servers and settings for a list of domains: {zones} here, for {count} domains. They are listed in the order of the configuration; the zone with the longest matching domain answers a query, whatever its position. Edit, remove or add one; the review bar at the top saves the changes.', domains, counts);
  if (engine !== 'dnsmasq' && file) text += ` ${t('{n} more only exist in /etc/unbound/unbound_ext.conf, which is read last, and stay read only here.', { n: fmtNum(file) })}`;
  return h('div', { className: 'text-secondary dns-fwd-bar' }, h('p', { className: 'mb-0' }, text), labelsLegend(engine));
}

// A small icon-only button for one row action (Tabler's `btn-icon`), named by its tooltip and accessible label.
const iconButton = (name, label, onclick, disabled, variant = 'btn-ghost-secondary') =>
  h('button', { type: 'button', className: `btn btn-icon btn-sm ${variant}`, title: label, ariaLabel: label, disabled, onclick }, icon(name, 20));

// The buttons and badges of the "Defined in" cell of one row.
function sourceNodes(item, engine, edit, act) {
  if (item.kind === 'file') {
    return [h('span', { className: 'd-inline-flex align-items-center gap-1 text-secondary small', title: t('Defined in /etc/unbound/unbound_ext.conf. This page cannot change it: edit that file.') }, icon('lock'), 'unbound_ext.conf')];
  }
  const where = engine === 'dnsmasq' ? t('A server entry of the dnsmasq section in /etc/config/dhcp.') : t('The zone section {name} of /etc/config/unbound.', { name: item.name });
  const can = edit.canEdit && canEditForwarders(edit.getBase());
  if (item.pending === 'removed') return [badge('UCI', 'info', where), iconButton('arrow-counterclockwise', t('Keep this zone (undo the removal)'), () => act.restore(item.key), !can)];
  const why = item.locked ? ` ${t('This zone cannot be changed here: its lists are too long to read completely, or its type is unknown.')}` : '';
  return [badge('UCI', 'info', where + why), iconButton('gear', t('Zone settings'), () => act.edit(item.key), !can || item.locked), iconButton('x-lg', t('Remove'), () => act.remove(item.key), !can || item.locked, 'btn-ghost-danger')];
}

// The first column: the name of the block (Unbound) or the text of the entry (dnsmasq), what kind of zone it is, and its state.
function nameCell(item, engine) {
  const states = [
    !item.enabled && item.kind === 'uci' ? badge('disabled', '', 'Switched off: Unbound does not use it.') : null,
    item.pending === 'new' ? badge('new', 'info', 'Not saved yet.') : null,
    item.pending === 'edited' ? badge('edited', 'warning', 'Changed, not saved yet.') : null,
    item.pending === 'removed' ? badge('removed', 'danger', 'Will be deleted when the changes are saved.') : null,
  ];
  const kind = engine === 'unbound' && item.kind === 'uci' ? badge(typeLabel(item.type), '', ZONE_TYPES[item.type]?.words ?? 'A zone type this page does not know.') : null;
  const badges = [kind, ...states].filter(Boolean);
  return h('td', {}, h('div', { className: `dns-zone-name font-monospace text-break${item.pending === 'removed' ? ' text-decoration-line-through' : ''}` }, item.name),
    badges.length ? h('div', { className: 'badge-list mt-1' }, badges) : null);
}

// The domains of a block: the first few, then a button for the rest; "." says what it stands for.
function domainsCell(item, state, draw) {
  const open = state.expanded.has(item.key);
  const shown = open ? item.zones : item.zones.slice(0, DOMAIN_LIMIT);
  // One domain as a chip.
  const chip = z => h('span', { className: 'dns-domain font-monospace' }, z === '.' ? [z, ' ', h('span', { className: 'text-secondary' }, t('(every other name)'))] : z);
  const more = item.zones.length > DOMAIN_LIMIT
    ? button(open ? t('Show fewer') : t('{n} more', { n: fmtNum(item.zones.length - DOMAIN_LIMIT) }), open ? 'chevron-up' : 'chevron-down',
      () => { if (open) state.expanded.delete(item.key); else state.expanded.add(item.key); draw(); }, 'btn-outline-secondary text-nowrap dns-toggle', { ariaExpanded: String(open) })
    : null;
  return h('td', {}, h('div', { className: `dns-domains d-flex flex-wrap align-items-center column-gap-3 row-gap-1${item.pending === 'removed' ? ' text-decoration-line-through' : ''}` }, shown.map(chip), more),
    item.zones.length > 1 ? h('div', { className: 'text-secondary small mt-1' }, t('{n} domains', { n: fmtNum(item.zones.length) })) : null);
}

// The table body for the current filter.
function zoneRows(items, state, engine, edit, act, draw, clearFilter) {
  const filtered = items.filter(i => matchItem(i, state.fq));
  if (!filtered.length) {
    return h('div', { className: 'text-secondary d-flex flex-wrap align-items-center gap-2' },
      state.fq ? t('No zone matches the filter.') : t('No zones.'),
      state.fq && clearFilter ? button('Clear filters', 'x-lg', clearFilter) : null);
  }
  const body = filtered.map(item => {
    const cells = [
      h('td', { className: 'dns-order text-secondary text-end', title: item.kind === 'file' ? t('unbound_ext.conf is read after every block of /etc/config/unbound') : t('Position in the configuration, the order the clauses are written') }, String(item.order)),
      nameCell(item, engine), domainsCell(item, state, draw),
      h('td', {}, h('div', { className: 'dns-servers d-flex flex-wrap column-gap-3 row-gap-1' }, item.servers.map(s => serverChip(s, item.tls, engine))), item.url ? h('div', { className: 'text-secondary small font-monospace' }, item.url) : null),
      h('td', {}, flagBadges(item.flags)),
    ];
    // A removed zone is dimmed, except the cell with the button that keeps it.
    if (item.pending === 'removed') cells.forEach(td => td.classList.add('opacity-50'));
    return h('tr', { id: `dns-zone-${item.key}`, className: state.editing === item.key ? 'table-active' : '' }, ...cells, h('td', { className: 'text-nowrap' }, h('div', { className: 'btn-list flex-nowrap align-items-center' }, sourceNodes(item, engine, edit, act))));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-hover dns-table' },
    h('thead', {}, h('tr', {}, h('th', { className: 'text-end', title: t('The order of the configuration. Which zone answers a query does not depend on it: the zone with the longest matching domain wins.') }, '#'), h('th', {}, engine === 'dnsmasq' ? t('Server entry') : t('Zone')), h('th', {}, t('Domains')), h('th', {}, t('Servers')), h('th', {}, t('Flags')), h('th', {}, t('Defined in')))),
    h('tbody', {}, body)));
}

// The filter box and the table. The filter redraws only the table, so the text box keeps its focus while typing. The Add zone
// button is on the toolbar, at the end of the line of the filter box. `items` are the rows (forwarderItems of the draft).
function zoneList(data, state, engine, items, edit, act, add) {
  const note = noDefaultNote(data, engine);
  const holder = h('div', {});
  let searchWrap = null;
  // Empties the filter box and redraws.
  const clearFilter = () => {
    state.fq = '';
    const box = searchWrap?.querySelector('input');
    if (box) { box.value = ''; searchWrap.classList.remove('has-value'); }
    draw();
  };
  // Redraws the table rows for the current filter.
  const draw = () => holder.replaceChildren(zoneRows(items, state, engine, edit, act, draw, clearFilter));
  searchWrap = searchControl(state, 'fq', draw, 'Filter zones, domains or servers…', { small: true, ariaLabel: 'Filter zones' });
  draw();
  const can = edit.canEdit && canEditForwarders(edit.getBase());
  const addButton = button('Add zone', 'plus-lg', add, 'btn-outline-primary', { disabled: !can, title: can ? 'Add a zone' : 'Zones cannot be changed with this login' });
  return h('div', { className: 'vstack gap-3' },
    h('div', { className: 'dns-toolbar dns-field row g-2 align-items-center' },
      items.length ? h('div', { className: 'col-12 col-sm-8 col-md-6 col-xl-4' }, searchWrap) : null,
      h('div', { className: 'col-auto' }, addButton)),
    note ? h('p', { className: 'text-secondary small mb-0' }, note) : null, items.length ? holder : muted('No zones.'));
}

// The Zones panel: { sub, body }, the line under its title and its content. `edit` is { canEdit, getBase(), getDraft(), changed() } from the
// page: the data the draft was made from, the draft, and a call that refreshes the review banner and redraws after a change.
export function zonesBody(data, state, edit) {
  const engine = subject(data);
  const draft = edit.getDraft();
  const items = forwarderItems(data, draft);
  const domains = items.reduce((n, i) => n + i.zones.length, 0);
  const wan = wanWords[wanResolvers(data).verdict];
  // Opens the side panel for a zone (key null: a new one); it works on a copy and hands the form back when accepted. Another zone replaces the
  // panel that is open. The row being edited is marked, as on the other editing pages.
  const drawerFor = key => {
    const mark = on => document.getElementById(`dns-zone-${state.editing}`)?.classList.toggle('table-active', on);
    state.drawer = openZoneDrawer({
      data: edit.getBase(), getDraft: edit.getDraft, key,
      onSave: form => { saveForwarder(edit.getBase(), edit.getDraft(), key, form); edit.changed(); },
      onClose: () => { mark(false); state.editing = null; state.drawer = null; },
    });
    state.editing = key;
    mark(true);
  };
  const act = {
    edit: drawerFor,
    remove: key => { removeForwarder(edit.getDraft(), key); edit.changed(); },
    restore: key => { restoreForwarder(edit.getDraft(), key); edit.changed(); },
  };
  const body = h('div', { className: 'vstack gap-4' },
    editBar(data, engine, edit),
    data.engine === 'unbound' && data.engines?.unbound?.control === false
      ? h('p', { className: 'text-secondary small mb-0' }, t('unbound-control is not available, so the running forwarders come from Unbound\'s generated configuration and may not be what the running process uses.')) : null,
    wanBlock(data),
    zoneList(data, state, engine, items, edit, act, () => drawerFor(null)));
  const cut = data.truncated?.forwards ? ` ${t('(cut)')}` : '';
  const sub = `${engineName(engine)} · ${tn('{n} zone', '{n} zones', items.length, { n: fmtNum(items.length) })} · ${tn('{n} domain', '{n} domains', domains, { n: fmtNum(domains) })}${cut}${wan ? ` · ${t(wan)}` : ''}`;
  return { sub, body };
}
