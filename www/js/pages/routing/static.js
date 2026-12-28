// Static routes on the Routing page: the `route` and `route6` sections of /etc/config/network as two tables (IPv4 and IPv6), with what the kernel holds of each;
// a route's options are edited in a side panel (routedrawer.js), as the other editing pages do. What a route may hold, the validation, the review list, the UCI operations and the check
// after a save are in static-model.js; the draft, the review banner and saving are shared with the other editing pages
// (core/editpage.js).
//
// It reads the sections of the two types through `flab.network config` (core/netconfig.js): the network config also holds the keys and
// passwords of the interfaces, so the page's login may not `uci get` it, and the plugin leaves the secrets out. It writes through core/uci.js applyChange(): stage, apply with the rollback countdown, read
// the sections back, verify installation on running interfaces, confirm. This does not prove end-to-end connectivity. The page redraws on
// every poll, so polling is suspended while there is something to lose: unsaved edits, a focused control or a save in progress (the
// Routing page's isPaused asks `staticEditor.paused`). A change to a default route is confirmed first.
import { h, sleep } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError, optional, ubus } from '../../core/ubus.js';
import { badge, button, cardHead, mono, rollbackBadge, statCard } from '../../core/ui.js';
import { note } from '../../core/forms.js';
import { createEditor } from '../../core/editpage.js';
import { openDialog } from '../../core/modal.js';
import { APPLY_TIMEOUT_S } from '../../core/uci.js';
import { readNetworkConfig, sectionsOfType } from '../../core/netconfig.js';
import { openRouteDrawer } from './routedrawer.js';
import { badgeButton, linkTo, rich, tag } from './parts.js';
import { CONFIG, FAMILIES, ROUTE_TYPES, changesOf, checkApplied, checkInstalled, counts, draftFrom, interfaceChoices, isDirty, kernelState, newRow, plan, problems, reachedBy, readStatic, risksOf } from './static-model.js';
import { t, tn } from '../../core/i18n.js';

// The side panel that is open (the Routing page does not redraw under it), and what the Show button of the review needs: the section list of the page, and the
// state of the last view. `openTable` and `openRule` are the page's links to where a route is consulted.
const panel = { handle: null, key: null };
export const hooks = { show: () => {}, openTable: null, openRule: null };
let shown = null;
// The Routing page pauses its polling while this is true.
export const staticDrawerOpen = () => Boolean(panel.handle?.isOpen());

// Asks before a change to a default route: lists what it does to the router's way out and resolves to whether the admin wants to go on.
// A change that touches no default route is saved without a question.
function confirmSave(base, draft) {
  const risks = risksOf(base, draft);
  if (!risks.length) return Promise.resolve(true);
  return new Promise(resolve => {
    let go = false;
    const apply = button(t('Apply the change'), 'check2', () => { go = true; dialog.close(); }, 'btn-primary');
    const cancel = button(t('Cancel'), 'x-lg', () => dialog.close());
    const dialog = openDialog({
      title: t('This change affects the default route'),
      subtitle: tn('{n} change', '{n} changes', risks.length),
      staticBackdrop: true,
      body: h('div', {},
        h('ul', {}, risks.map(r => h('li', {}, r))),
        h('p', { className: 'text-secondary small' }, t('This page checks the saved configuration and installation of changed, enabled routes on running interfaces, not that the gateway or internet works. Unless the page confirms the apply, rpcd is set to restore the previous configuration after {seconds} seconds. A default-route change can also interrupt a routed management connection. Keep a second way to reach the router.', { seconds: APPLY_TIMEOUT_S }))),
      footer: [cancel, apply],
      onClose: () => resolve(go),
    });
  });
}

// Reads the route and route6 sections by type. Used for the check after a save, so a failed read is an error, not a missing config.
async function readSections() {
  for (let attempt = 0; ; attempt++) {
    try {
      const [reply, status, dump] = await Promise.all([
        readNetworkConfig(), ubus('flab.routing', 'status'), ubus('network.interface', 'dump'),
      ]);
      const data = readStatic(sectionsOfType(reply, 'route'), sectionsOfType(reply, 'route6'), { status, dump });
      checkApplied(data, staticEditor.state.draft);
      checkInstalled(staticEditor.state.base, staticEditor.state.draft, data);
      return data;
    } catch (e) {
      if (e instanceof AuthError || attempt === 5) throw e;
      await sleep(750);
    }
  }
}

// The editor: the draft, the review banner, saving and discarding (core/editpage.js).
export const staticEditor = createEditor({
  config: CONFIG,
  readAfter: readSections,
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => { checkApplied(after, draft); checkInstalled(base, draft, after); },
  confirmSave,
  // The Show button of an error or a change in the review: puts the Static routes section on show and opens the route in the side panel.
  jump: key => {
    const m = /^route:([^:]+):/.exec(key);
    hooks.show();
    if (m && shown) openRoute(shown.ctx, shown.choices, null, m[1]);
  },
});
const editor = staticEditor;

//#region Loading

// Reads what the tab shows: the two kinds of route section (null where the login may not read them), the kernel's routes and the
// interface list (both optional: without them the page still edits, but cannot say what is installed or check a gateway), and how
// many changes are already staged in this session.
export async function loadStatic(live) {
  const [reply, status, dump] = await Promise.all([
    optional(readNetworkConfig()),
    live ? live.status : optional(ubus('flab.routing', 'status')),
    live ? live.dump : optional(ubus('network.interface', 'dump')),
  ]);
  const data = readStatic(reply && sectionsOfType(reply, 'route'), reply && sectionsOfType(reply, 'route6'), { status, dump });
  // The interface sections, for the Interfaces view (the default-route switch, metric and tables).
  data.netifs = Object.fromEntries((reply?.interfaces ?? []).map(s => [s.section, s.values ?? {}]));
  return editor.withStaged(data);
}

//#endregion

//#region The tables

// What the state column says about a route: what the page knows of it, in one badge.
function stateBadge(ctx, row) {
  if (row.removed) return badge(t('to be removed'), 'danger');
  if (row.section == null) return badge(t('new'), 'info', 'not saved yet');
  if (changesOf(ctx.base, { rows: [row], next: 0 }).length > 0) return badge(t('edited'), 'info', 'not saved yet');
  const k = kernelState(row, ctx.data);
  if (k === 'active') return badge(t('installed'), 'success', 'the kernel holds this route');
  if (k === 'missing') return badge(t('not installed'), 'warning', 'the kernel does not hold this route: its interface may be down or its gateway unreachable');
  if (k === 'disabled') return badge(t('disabled'), '', 'switched off in the config');
  return null;
}

// What the "Consulted by" column says about a route: the table it lands in and the policy rules that send lookups there. A table no
// rule consults is never used, which is called out because it is the usual reason for a route that is installed but does nothing.
function reachCell(ctx, row) {
  if (row.removed) return [];
  const { table, rules } = reachedBy(row, ctx.data);
  const name = hooks.openTable ? linkTo(mono(table), 'Show this table', () => hooks.openTable(table)) : mono(table);
  if (!rules) return [name];
  if (!rules.length) return [name, ' ', badge(t('no rule'), 'warning', 'No policy rule looks up this table, so the route is never used')];
  return [name, ' ', ...rules.map(p => (hooks.openRule
    ? badgeButton(t('rule {priority}', { priority: p }), 'Show this rule', () => hooks.openRule(row.family, p), '')
    : tag(t('rule {priority}', { priority: p }), t('A policy rule that consults this table'))))];
}

// Opens the side panel for the configured route of section `section`, from another view of the page.
export function editStatic(section) {
  const row = staticEditor.state.draft?.rows.find(r => r.section === section);
  if (row && shown) openRoute(shown.ctx, shown.choices, null, row.key);
}

// Opens the side panel for a route of the draft (key null: a new route of `family`). Accepting it changes the draft; the row being edited is marked.
function openRoute(ctx, choices, family, key) {
  const mark = on => document.getElementById(`rt-static-${panel.key}`)?.classList.toggle('table-active', on);
  panel.handle = openRouteDrawer({
    data: ctx.data, getDraft: () => editor.state.draft, family, key, canEdit: ctx.canEdit, choices,
    onSave: values => {
      if (key == null) newRow(editor.state.draft, family, values);
      else editor.state.draft.rows.find(r => r.key === key).values = values;
      ctx.touched();
      ctx.redraw();
    },
    onClose: () => { mark(false); panel.handle = null; panel.key = null; },
  });
  panel.key = key;
  mark(true);
}

// The target of a route and what narrows it: a source, an MTU, on-link.
function targetCell(row) {
  const v = row.values;
  const extra = [v.source ? tag(t('from {source}', { source: v.source }), t('Only for packets from this source')) : null, v.mtu ? tag(`MTU ${v.mtu}`, t('Limits the size of packets')) : null, v.onlink ? tag(t('on-link'), t('The gateway is treated as directly reachable')) : null].filter(Boolean);
  return h('td', {}, mono(v.target || t('(no target yet)')), extra.length ? h('div', { className: 'badge-list mt-1' }, extra) : null);
}

// One row of a table: the route as it is, its state, and the buttons for its options and for removing it (or Undo for a row that is marked for removal).
function routeRow(ctx, row, choices) {
  const v = row.values;
  const type = ROUTE_TYPES.find(([kind]) => kind === v.type)?.[1];
  const cells = [
    targetCell(row),
    h('td', {}, v.gateway ? mono(v.gateway) : h('span', { className: 'text-secondary' }, t('direct'))),
    h('td', {}, v.interface || h('span', { className: 'text-secondary' }, '–')),
    h('td', {}, v.metric || h('span', { className: 'text-secondary' }, t('inherit'))),
    h('td', {}, v.table || h('span', { className: 'text-secondary' }, t('inherit'))),
    h('td', {}, type ? t(type).replace(/ \(.*/, '') : v.type),
  ];
  const settings = h('button', {
    type: 'button', className: 'btn btn-icon btn-sm btn-ghost-secondary', title: t('Route settings'), ariaLabel: t('Route settings'), disabled: row.removed,
    onclick: () => openRoute(ctx, choices, row.family, row.key),
  }, icon('gear', 20));
  const action = row.removed
    ? button(t('Undo'), 'arrow-counterclockwise', () => { row.removed = false; ctx.touched(); ctx.redraw(); })
    : h('button', {
      type: 'button', className: 'btn btn-icon btn-sm btn-ghost-danger', title: t('Remove this route'), ariaLabel: t('Remove this route'), disabled: !ctx.canEdit,
      onclick: () => {
        if (row.section == null) ctx.draft.rows.splice(ctx.draft.rows.indexOf(row), 1);
        else row.removed = true;
        ctx.touched();
        ctx.redraw();
      },
    }, icon('x-lg', 20));
  const tint = row.removed ? 'rt-s-removed table-danger' : row.section == null ? 'rt-s-new table-info' : '';
  const dim = row.removed ? ' opacity-50' : '';
  return h('tr', { id: `rt-static-${row.key}`, className: `${tint}${panel.key === row.key ? ' table-active' : ''}`.trim() },
    ...cells.map(c => { if (row.removed) c.className = `${c.className ?? ''}${dim}`.trim(); return c; }),
    h('td', { className: `rt-s-reach text-wrap${dim}` }, ...reachCell(ctx, row)), h('td', {}, stateBadge(ctx, row)),
    h('td', {}, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, settings, action)));
}

// The card of one address family: its routes, and a button that adds one.
function familyCard(ctx, fam, choices) {
  const rows = ctx.draft.rows.filter(r => r.family === fam.family);
  const add = button(t('Add {family} route', { family: fam.label }), 'plus-lg', () => openRoute(ctx, choices, fam.family, null), 'btn-outline-primary', { disabled: !ctx.canEdit });
  const count = rows.filter(r => !r.removed).length;
  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('{family} static routes', { family: fam.label }), subtitle: tn('{n} route', '{n} routes', count), end: [rollbackBadge(30), add] }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter card-table text-nowrap rt-static-table' },
      h('thead', {}, h('tr', {}, ...[t('Target'), t('Gateway'), t('Interface'), t('Metric'), t('Table'), t('Type')].map(c => h('th', {}, c)), h('th', { title: t('The table the route lands in, and the policy rules that look it up') }, t('Consulted by')), h('th', {}, t('State')), h('th', {}))),
      h('tbody', {}, rows.length ? rows.map(r => routeRow(ctx, r, choices)) : h('tr', {}, h('td', { colSpan: 9, className: 'text-secondary' }, t('No {family} static routes.', { family: fam.label })))))));
}
//#endregion

// The summary card: how many routes are configured, and in its sub line how many of them the kernel holds, does not hold or
// has switched off. It joins the other cards at the top of the Routes view; nothing is returned when the config cannot be read
// (the editor shows a message instead). An array is returned so the caller can spread it among the other cards.
export function staticCards(data) {
  if (!data.available) return [];
  const c = counts(draftFrom(data), data);
  const sub = data.kernel
    ? t('{active} installed · {missing} not installed · {disabled} disabled', { active: c.active, missing: c.missing, disabled: c.disabled })
    : t('kernel state not available · {disabled} disabled', { disabled: c.disabled });
  return [statCard(t('Static routes'), String(c.total), sub, { iconName: 'signpost-split', tone: c.missing ? 'warning' : 'primary', valueClass: c.missing ? 'text-warning' : '' })];
}

// The nodes of the static routes for one poll. `data` is what loadStatic returned.
export function staticView(data, rerender) {
  if (!data.available) {
    return [note('bad', t('The routes in /etc/config/network cannot be read: this login may not read the network configuration, or the router did not answer.'))];
  }
  const canEdit = editor.begin(data, rerender);
  const ctx = { data, base: editor.state.base, draft: editor.state.draft, canEdit, inputs: {}, sync: () => {}, touched: () => {}, redraw: () => editor.redraw() };
  ctx.touched = editor.touched(ctx);
  // Called after every edit: marks the controls that hold an error and refreshes the banner (the form itself is not redrawn, so the
  // focus stays where it is).
  ctx.sync = () => editor.markErrors(ctx.inputs, canEdit);
  const choices = interfaceChoices(ctx.base, ctx.draft);
  // The wrapper is what the page's isPaused looks in for a focused control.
  const form = h('div', { className: 'rt-static vstack gap-3' },
    h('div', { className: 'card card-body rt-static-how' },
      h('p', { className: 'mb-2' }, h('strong', {}, t('Where static routes fit.')), ' ',
        rich(t('Static routes are not a stage before or after the rules: each is an entry in one table, shown in the Consulted by column with the rules that look that table up. Its table is the Table option or, when blank, its interface\'s table: {main} unless the interface sets {ip4table} or {ip6table}. Rule 32766 consults {main} after every lower-numbered rule, so a lower-numbered rule that matches and whose table has a matching route wins over all static routes in {main}, even more specific ones, and a table no rule consults is never used. Once applied, netifd installs enabled routes while their interface is up; they compete with the other routes of the same table by longest prefix, then metric (give a backup route a higher metric). Disabled or not-installed entries are labeled and carry no traffic.'), { main: mono('main'), ip4table: mono('ip4table'), ip6table: mono('ip6table') })),
      h('p', { className: 'text-secondary small mb-0' }, t('A target without a prefix length is one host. Leave the gateway empty for a network that is directly connected to the interface. "From" limits the route to packets from one source.'))),
    ...FAMILIES.map(fam => familyCard(ctx, fam, choices)));
  ctx.sync();
  shown = { ctx, choices };
  return [h('section', { className: 'rt-static-section vstack gap-3' }, ...editor.notes(data).filter(Boolean), form)];
}
