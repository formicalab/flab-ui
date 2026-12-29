// The rule tables: the traffic rules and the port forwards, each with the live hit counters nftables keeps
// for it. With editing on, a row has an enable switch, buttons to move it up or down (the order is the order the firewall evaluates), a cogwheel that
// opens its side panel (so does a click on the row) and Remove (Undo after a removal), a button adds an item, and every row says in plain words what it does.
// Tabler's card table, badges, status and form switch.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { searchControl } from '../../core/controls.js';
import { badge, button, cardHead, iconButton, muted, rollbackBadge, settingsButton } from '../../core/ui.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { describeMatch, packetsPerSec, fmtPps, ruleKey } from './util.js';
import { addButton, clickableRow, enableSwitch, pendingBadge, rowClass, VERDICT_BADGE } from './parts.js';

// Rule target as a colored uppercase badge (fw4 verdicts are never translated).
const actionBadge = target => badge(String(target).toUpperCase(), VERDICT_BADGE[target] ?? 'info');

// Persistent filter for the Traffic rules table (survives 10 s polls).
const ruleFilter = { zone: '', q: '' };
// Empties the filter so a rule jumped to from elsewhere is in the table; true when there was something to clear.
export function clearRuleFilter() {
  const had = Boolean(ruleFilter.zone || ruleFilter.q);
  ruleFilter.zone = '';
  ruleFilter.q = '';
  return had;
}

// Zone name as a badge: "*" reads "any", and a missing side is the router itself (or `fallback`), drawn as an outline.
const zoneChip = (z, fallback) => z
  ? h('span', { className: 'badge bg-secondary-lt text-body' }, z === '*' ? t('any') : z)
  : h('span', { className: 'badge badge-outline text-secondary' }, t(fallback));
// "src › dest" flow of a rule; the fallbacks label a missing zone on either side.
const fromTo = (a, b, fromFallback = 'router', toFallback = 'router') => h('div', { className: 'd-flex align-items-center gap-1 text-secondary' }, zoneChip(a, fromFallback), icon('chevron-right', 16), zoneChip(b, toFallback));

// Packets and bytes seen, and a live rate while something is flowing (a pulsing status dot colored by rule verdict).
const HIT_DOT = { ACCEPT: 'green', REJECT: 'red', DROP: 'secondary' };
// A rule without counters (unsaved, removed, disabled or not loaded) shows a note or a dash instead.
function hitsCell(r) {
  if (r.pending || r.removed) return muted(r.removed ? '–' : t('not saved yet'));
  if (!r.hits) return muted(r.enabled ? t('not loaded') : '–');
  const pps = fmtPps(packetsPerSec(ruleKey(r)));
  if (!r.hits.packets) return muted(t('no hits'));
  const dotColor = HIT_DOT[String(r.target).toUpperCase()] ?? 'blue';
  return h('div', { className: 'text-nowrap num' }, h('div', {}, pps ? h('span', { className: `status status-${dotColor} me-1`, title: t('Active traffic ({pps})', { pps }) }, h('span', { className: 'status-dot status-dot-animated' })) : null, h('b', {}, fmtNum(r.hits.packets)), ' ', tn('packet', 'packets', r.hits.packets)),
    h('div', { className: 'text-secondary small' }, fmtBytes(r.hits.bytes), pps ? ` · ${pps}` : ''));
}

// Rule name (or its key when unnamed) with "unnamed" and "time-restricted" notes, what it does in words, and whether it is unsaved.
const nameCell = r => h('div', { style: 'min-width: 14rem' }, h('strong', {}, r.name ?? r.key), r.removed || r.pending ? [' ', pendingBadge(r)] : null,
  r.name ? null : h('div', { className: 'text-secondary small' }, t('unnamed')),
  r.scheduled ? h('div', { className: 'text-secondary small' }, t('time-restricted')) : null,
  r.words ? h('div', { className: 'text-secondary small', style: 'max-width: 34rem' }, r.words) : null);

// The buttons of an editable row: the enable switch, up and down, Edit and Remove; or Undo for a removed row. `rows` are the rows of the
// table in order, to know where the row is.
function actionsCell(kind, r, rows, ctx) {
  if (r.readOnly) return h('td', { className: 'text-end' }, muted(t('edit in the file')));
  if (r.removed) return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, button('Undo', 'arrow-counterclockwise', () => ctx.restore(kind, r.id), 'btn-outline-secondary', { title: t('Keep this one (undo the removal)') })));
  const alive = rows.filter(x => !x.removed && !x.readOnly), at = alive.indexOf(r);
  const name = r.name ?? r.key;
  return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end align-items-center' },
    enableSwitch(r.enabled, r.enabled ? t('Enabled: click to disable') : t('Disabled: click to enable'), on => ctx.setEnabled(kind, r.id, on), !ctx.canEdit),
    iconButton('arrow-up', t('Move up (evaluated earlier)'), () => ctx.move(kind, r.id, -1), { disabled: at <= 0 || !ctx.canEdit }),
    iconButton('arrow-down', t('Move down (evaluated later)'), () => ctx.move(kind, r.id, 1), { disabled: at < 0 || at >= alive.length - 1 || !ctx.canEdit }),
    settingsButton(kind === 'rules' ? t('Settings of rule {name}', { name }) : t('Settings of port forward {name}', { name }), () => ctx.edit(kind, r.id), { disabled: !ctx.canEdit }),
    iconButton('x-lg', kind === 'rules' ? t('Remove rule {name}', { name }) : t('Remove port forward {name}', { name }), () => ctx.remove(kind, r.id), { disabled: !ctx.canEdit, variant: 'btn-ghost-danger' })));
}

// The row's `<tr>`: dimmed when disabled, struck through when it is to be removed, marked while its side panel is open; with editing on it opens that
// panel when it is clicked.
function itemRow(kind, r, ctx, cells) {
  const tr = h('tr', { id: `fw-${kind}-${r.id}`, className: rowClass(r, ctx?.active === `${kind}:${r.id}`) }, cells, ctx ? actionsCell(kind, r, ctx.rows, ctx) : null);
  return ctx && ctx.canEdit && !r.removed && !r.readOnly ? clickableRow(tr, () => ctx.edit(kind, r.id)) : tr;
}

// Row of the traffic-rules table: position, name, zones, protocol/port match, action and hits.
function ruleRow(r, rows, ctx) {
  return itemRow('rules', r, ctx && { ...ctx, rows },
    [h('td', { className: 'num text-secondary' }, r.removed ? '–' : rows.filter(x => !x.removed).indexOf(r) + 1),
      h('td', {}, nameCell(r)),
      h('td', {}, fromTo(r.src, r.dest)),
      h('td', {}, describeMatch(r)),
      h('td', {}, actionBadge(r.target), r.enabled ? null : [' ', badge(t('disabled'))]),
      h('td', {}, hitsCell(r))]);
}

// Row of the port-forward table: clear monospace flow chips ("TCP/UDP 8080 → 192.168.1.10:80"); `kind` 'nat' marks a NAT rule.
function redirectRow(r, rows, ctx) {
  const to = [].concat(r.dest_ip ?? []).join(', ');
  const ext = [r.src_dport.length ? `:${r.src_dport.join(', ')}` : '', r.src_dip.length ? ` ${t('on {addr}', { addr: r.src_dip.join(', ') })}` : ''].join('');
  const dst = to ? `${to}${r.dest_port.length ? `:${r.dest_port.join(', ')}` : ''}` : '';
  return itemRow('redirects', r, ctx && { ...ctx, rows },
    [h('td', { className: 'num text-secondary' }, r.removed ? '–' : rows.filter(x => !x.removed).indexOf(r) + 1),
      h('td', {}, nameCell(r), r.kind === 'nat' ? h('div', { className: 'text-secondary small' }, t('NAT rule')) : null),
      h('td', {}, fromTo(r.src, r.dest, 'any', 'router')),
      h('td', {}, h('div', { className: 'd-flex flex-wrap align-items-center gap-1' },
        r.proto.length ? h('span', { className: 'badge bg-secondary-lt text-body font-monospace' }, r.proto.map(p => p.toUpperCase()).join('/')) : null,
        ext ? h('span', { className: 'font-monospace' }, ext) : null,
        dst ? [icon('arrow-right', 14, 'text-secondary'), h('span', { className: 'font-monospace fw-medium' }, dst)] : null)),
      h('td', {}, actionBadge(r.target), r.enabled ? null : [' ', badge(t('disabled'))]),
      h('td', {}, hitsCell(r))]);
}

// Shared table markup: header row from `cols`, the rows (finished <tr> elements, unlike core table(), which builds the cells), or a
// single "empty" message row.
const table = (cols, rows, empty) => h('div', { className: 'table-responsive' }, h('table', { className: 'table card-table table-vcenter table-hover fw-table' },
  h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))),
  h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, empty)))));

// All traffic rules in configuration order (nftables evaluates them in this order); a rule with no
// destination is about the router itself. Includes a quick zone filter + search bar.
export function rulesCard(fw, ctx = null) {
  const cols = ['#', t('Name'), t('From › to'), t('Match'), t('Action'), t('Hits'), ...(ctx ? [''] : [])];
  const allRows = fw.rows?.rules ?? fw.rules;
  const zoneNames = (fw.zones ?? []).filter(z => z.enabled).map(z => z.name);
  if (ruleFilter.zone && ruleFilter.zone !== '__router__' && !zoneNames.includes(ruleFilter.zone)) ruleFilter.zone = '';

  let searchInput = null;
  // Empties the zone and search filters and their controls.
  const clearFilters = () => {
    ruleFilter.q = '';
    ruleFilter.zone = '';
    zoneSel.value = '';
    const box = searchInput?.querySelector('input');
    if (box) { box.value = ''; searchInput.classList.remove('has-value'); }
    renderTable();
  };
  const tbodyHost = h('div', {});
  // Draws the table of the rules that pass the filters (only the table, so the search box keeps the focus).
  const renderTable = () => {
    const q = ruleFilter.q.trim().toLowerCase();
    const z = ruleFilter.zone;
    const shown = allRows.filter(r => {
      if (z === '__router__' && r.src && r.dest) return false;
      if (z && z !== '__router__' && r.src !== z && r.dest !== z && r.src !== '*' && r.dest !== '*') return false;
      if (q) {
        const hay = [r.name, r.key, r.src, r.dest, r.target, r.words, ...(r.proto ?? []), ...(r.dest_port ?? []), ...(r.src_port ?? [])].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const empty = allRows.length
      ? h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('No traffic rule matches the current filter.'), button('Clear filters', 'x-lg', clearFilters))
      : t('No traffic rules are configured. Add a rule to allow or refuse traffic that a zone policy does not decide.');
    tbodyHost.replaceChildren(table(cols, shown.map(r => ruleRow(r, allRows, ctx)), empty));
  };

  const zoneSel = h('select', {
    className: 'form-select form-select-sm w-auto',
    ariaLabel: t('Filter by zone'),
    title: t('Filter by zone'),
    onchange: e => { ruleFilter.zone = e.target.value; renderTable(); },
  },
  h('option', { value: '' }, t('All zones')),
  h('option', { value: '__router__' }, t('Router')),
  ...zoneNames.map(name => h('option', { value: name }, name)));
  zoneSel.value = ruleFilter.zone;

  searchInput = searchControl(ruleFilter, 'q', renderTable, 'Filter rules…', { small: true, style: 'width: 14rem' });
  renderTable();

  return h('div', { className: 'card' },
    cardHead({
      iconName: 'list-ul',
      title: 'Traffic rules',
      subtitle: tn('{n} rule in the order the firewall evaluates them · a rule with no destination is about the router itself', '{n} rules in the order the firewall evaluates them · a rule with no destination is about the router itself', fw.rules.length),
      end: [
        ctx ? rollbackBadge(30) : null,
        allRows.length ? zoneSel : null,
        allRows.length ? searchInput : null,
        ctx ? addButton(t('Add rule'), () => ctx.edit('rules', null), ctx.canEdit) : null,
      ],
    }),
    tbodyHost,
    ctx ? h('div', { className: 'card-footer text-secondary small' }, t('Click a rule, or its cogwheel, for every option. The arrows move it: rules are evaluated from the top.')) : null);
}

// Port forwards (DNAT) and other NAT rules (firewall `redirect` sections) with their hit counters.
export function redirectsCard(fw, ctx = null) {
  const cols = ['#', t('Name'), t('From › to'), t('Forwards'), t('Action'), t('Hits'), ...(ctx ? [''] : [])];
  const rows = fw.rows?.redirects ?? fw.redirects;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'arrow-left-right', title: 'Port forwards and NAT', subtitle: t('{n} configured · a port forward (DNAT) sends traffic that arrives at the router to a host inside', { n: fw.redirects.length }),
      end: ctx ? [rollbackBadge(30), addButton(t('Add port forward'), () => ctx.edit('redirects', null), ctx.canEdit)] : null }),
    table(cols, rows.map(r => redirectRow(r, rows, ctx)), t('No port forwards or NAT rules are configured. Add a port forward to make a service inside reachable from outside.')),
    ctx ? h('div', { className: 'card-footer text-secondary small' }, t('Click a port forward, or its cogwheel, for every option. A NAT section of the file is listed here and edited in the file.')) : null);
}
