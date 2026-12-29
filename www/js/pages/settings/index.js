// System settings page (route #settings, at the bottom of the navigation next to Sign out): shows and edits
// /etc/config/system, the `system` section and the `timeserver` (NTP) section. What can be edited is the table in
// schema.js, taken from the OpenWrt wiki; validation, the change list and the UCI operations are in model.js; the
// controls and the review banner are shared with the other editing pages (core/forms.js).
//
// It reads through rpcd's own `uci` object and writes through core/uci.js applyChange():
// stage, apply with the rollback countdown, read the settings back, confirm. The page redraws on every poll, so
// polling is suspended while there is something to lose: unsaved edits, a focused control, a save, a backup transfer, or Pause.
import { h } from '../../core/dom.js';
import { createSections } from '../../core/sections.js';
import { can, optional, ubus } from '../../core/ubus.js';
import { badge, button, cardHead, datagrid, dismissAlert, mono, muted, replyText, rollbackBadge, spinner, statCard, statCards } from '../../core/ui.js';
import { pauseControl } from '../../core/controls.js';
import { fieldRow } from '../../core/forms.js';
import { createEditor } from '../../core/editpage.js';
import { t } from '../../core/i18n.js';
import { uci } from '../../core/uci.js';
import { FIELDS, GROUPS } from './schema.js';
import { backupPanel, busy as backupBusy } from './backup.js';
import { certsPanel, certsBusy } from './certs.js';
import { uhttpdPanel } from './uhttpd.js';
import { accessPanel, accessBusy } from './access.js';
import { tasksPanel, tasksBusy } from './tasks.js';
import { readUhttpd } from './uhttpd-model.js';
import { extraChangesOf, extraCheckApplied, extraDraftFrom, extraPlan, extraProblems } from './extras-model.js';
import { normLf } from '../../core/filedraft.js';
import { CONFIG, changesOf, checkApplied, currentValue, draftFrom, fmtDate, fmtOffset, fmtTime, isDirty, plan, problems, readSettings, ruleOf, zoneGroups } from './model.js';

// The page's form covers both models: the system settings of model.js and the other sections of extras-model.js.
const fullDraftFrom = data => ({ ...draftFrom(data), ...extraDraftFrom(data) });
const fullChangesOf = (base, draft) => [...changesOf(base, draft), ...extraChangesOf(base, draft)];
const fullIsDirty = (base, draft) => isDirty(base, draft) || extraChangesOf(base, draft).length > 0;
// The errors and warnings of both models.
const fullProblems = (base, draft) => {
  const a = problems(base, draft);
  const b = extraProblems(base, draft);
  return { errors: [...a.errors, ...b.errors], warnings: [...a.warnings, ...b.warnings] };
};
// The operations of both models, in that order.
const fullPlan = (base, draft) => [...plan(base, draft), ...extraPlan(base, draft)];

// The configs a save touches (to discard or revert the right ones); every editable one while nothing changed.
function activeConfigs() {
  const { base, draft } = editor.state;
  if (base && draft) {
    const touched = [...new Set(fullPlan(base, draft).map(o => o.config))];
    if (touched.length) return touched;
  }
  return [CONFIG, 'uhttpd', 'dropbear', 'acme'];
}

// Seconds of the rollback countdown: longer when the web server that serves this page restarts.
const rollbackSeconds = () => (activeConfigs().includes('uhttpd') ? 45 : 30);
// The NTP client switch, which the summary and the NTP status read.
const NTP_ENABLED = FIELDS.find(f => f.key === 'enabled');

// The draft, the review banner, saving and discarding, shared with the other editing pages (core/editpage.js).
// `afterSave`: a new hostname is shown in the navigation header, which the shell only reads when it routes.
const editor = createEditor({
  config: activeConfigs,
  timeoutS: rollbackSeconds,
  // The Show button of an error or a change in the review: puts the section that holds the control on show and moves the focus there.
  jump: key => {
    const el = [shown?.inputs[key]].flat()[0];
    const id = el?.closest('.set-panel')?.id.replace('set-panel-', '')
      ?? (key.startsWith('acme.') ? 'certs' : key.startsWith('uhttpd.') ? 'uhttpd' : key.startsWith('dropbear.') ? 'access' : key.startsWith('tasks.') || key === 'cronloglevel' ? 'tasks' : null);
    if (id) shown.layout.jump(id);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
  readAfter: async () => {
    const cfgs = activeConfigs();
    const [sysCfg, uhttpdCfg, certs, access] = await Promise.all([
      cfgs.includes(CONFIG) ? uci.get(CONFIG) : null,
      cfgs.includes('uhttpd') ? uci.get('uhttpd') : null,
      cfgs.includes('acme') ? optional(ubus('flab.certs', 'status')) : null,
      cfgs.includes('dropbear') ? optional(ubus('flab.system', 'access_config')) : null,
    ]);
    const out = sysCfg ? readSettings(sysCfg) : {};
    if (uhttpdCfg) out.uhttpd = readUhttpd(uhttpdCfg);
    if (certs) out.certs = certs;
    if (access) out.access = access;
    return out;
  },
  model: { draftFrom: fullDraftFrom, changesOf: fullChangesOf, isDirty: fullIsDirty, problems: fullProblems, plan: fullPlan },
  verify: (base, draft, after) => {
    if (plan(base, draft).length) checkApplied(base, after, draft);
    extraCheckApplied(base, after, draft);
  },
  // crontab and rc.local are files, not UCI: they are saved after the change above was confirmed. The router refuses a file
  // that changed since it was read.
  saveExtra: async (base, draft) => {
    if (!base?.tasks || !draft?.tasks) return;
    if (normLf(base.tasks.crontab) !== normLf(draft.tasks.crontab)) {
      const r = await ubus('flab.system', 'cron_save', { content: draft.tasks.crontab, base: base.tasks.crontab });
      if (!r?.ok) throw new Error(replyText(r, t('Could not save crontab.')));
      // Saved: a retry after a later failure starts from this text.
      base.tasks.crontab = draft.tasks.crontab;
    }
    if (normLf(base.tasks.rc_local) !== normLf(draft.tasks.rc_local)) {
      const r = await ubus('flab.system', 'startup_save', { content: draft.tasks.rc_local, base: base.tasks.rc_local });
      if (!r?.ok) throw new Error(replyText(r, t('Could not save /etc/rc.local.')));
    }
  },
  afterSave: (base, draft) => {
    if (!changesOf(base, draft).some(c => c.key === 'hostname')) return false;
    dispatchEvent(new Event('hashchange'));
    return true;
  },
});
const { state } = editor;
// The section on show (a group id, or 'certs' / 'uhttpd' / 'access' / 'backup'); the page redraws on every poll and keeps it.
let section = 'general';
// The page on screen (its controls and tabs), for the review's Show buttons.
let shown = null;
// What each section is, under its name in the list on the left.
const BLURB = {
  general: 'Hostname, description, console',
  time: 'Time zone and NTP servers',
  log: 'Log size and remote syslog',
  kernel: 'Kernel log and ZRAM',
  certs: 'TLS certificates and ACME automation',
  uhttpd: 'uhttpd HTTP/HTTPS listeners and TLS',
  access: 'Dropbear SSH server, keys and root password',
  tasks: 'Cron jobs, cron log level and /etc/rc.local',
  backup: 'Download, restore or reboot the router',
};
// The Pause button's flag (the editor's state is separate).
const live = { paused: false };
const ntpAction = { busy: false, message: null };
let reloadPage = () => {};

// Reads the config, the clock and the NTP client state, plus how many changes are already staged in this
// session (applying would commit those too, so the page warns about them).
async function load() {
  const [cfg, info, svc, dump, certs, access, tasks, uhttpdCfg, uhttpdSvc] = await Promise.all([
    uci.get(CONFIG),
    ubus('system', 'info'),
    optional(ubus('service', 'list', { name: 'sysntpd' })),
    optional(ubus('network.interface', 'dump')),
    optional(ubus('flab.certs', 'status')),
    optional(ubus('flab.system', 'access_config')),
    optional(ubus('flab.system', 'tasks')),
    optional(uci.get('uhttpd')),
    optional(ubus('service', 'list', { name: 'uhttpd' })),
  ]);
  const data = readSettings(cfg, info, svc);
  data.certs = certs;
  data.access = access;
  data.tasks = tasks;
  const uh = uhttpdCfg ? readUhttpd(uhttpdCfg, uhttpdSvc, certs) : null;
  data.uhttpd = uh?.instances?.length ? uh : null;
  data.interfaces = (dump?.interface ?? [])
    .map(i => i.interface)
    .filter(name => typeof name === 'string' && name)
    .filter((name, index, names) => names.indexOf(name) === index)
    .sort((a, b) => a.localeCompare(b));
  return editor.withStaged(data);
}

//#region Pieces of the page

// The four summary cards: the router's name, its clock, its time zone and the NTP client.
function summary(data) {
  const { clock, ntpd } = data;
  const v = data.system.values;
  const ntpOn = currentValue(NTP_ENABLED, data);
  return statCards(
    statCard('Hostname', v.hostname || 'OpenWrt', v.description || t('no description'), { iconName: 'router' }),
    statCard('Router time', clock ? fmtTime(clock.localtime) : '–', clock ? `${fmtDate(clock.localtime)} · ${fmtOffset(clock.offset)}` : t('the router did not report its clock'), { iconName: 'clock' }),
    statCard('Time zone', v.zonename || t('Custom rule'), v.timezone || t('no rule set'), { iconName: 'globe2' }),
    statCard('NTP client', !ntpOn ? t('Off') : ntpd ? (ntpd.running ? t('Running') : t('Not running')) : t('Unknown'), ntpd?.servers.length ? ntpd.servers.join(', ') : t('no server in use'),
      { iconName: 'activity', tone: !ntpOn ? 'secondary' : ntpd?.running ? 'success' : 'warning' }));
}

// The control for one schema field, connected to the draft.
function control(ctx, f) {
  const values = state.draft.values;
  const dynamic = f.key === 'interface'
    ? {
      ...f,
      type: 'enum',
      options: ctx.data.interfaces,
      blank: 'Every interface',
    }
    : f;
  return fieldRow(dynamic, {
    id: f.key,
    get: () => values[f.key],
    set: v => { values[f.key] = v; },
    disabled: !ctx.canEdit,
    touched: ctx.touched,
    redraw: () => editor.redraw(),
    register: (el, index) => { if (index == null) ctx.inputs[f.key] = el; else (ctx.inputs[f.key] ??= [])[index] = el; },
  });
}

// The time zone control: a drop-down of every IANA zone plus "Custom rule", with the rule input shown for the latter.
function zoneRows(ctx) {
  const zone = state.draft.zone;
  const select = h('select', { className: 'form-select form-select-sm', disabled: !ctx.canEdit, title: t('Time zone'),
    onchange: e => { zone.name = e.target.value; ruleRow.hidden = Boolean(zone.name); ctx.touched(); } });
  select.append(h('option', { value: '' }, t('Custom POSIX rule…')));
  for (const [region, names] of zoneGroups()) select.append(h('optgroup', { label: region }, names.map(n => h('option', { value: n }, n))));
  select.value = zone.name;

  const rule = h('input', { className: 'form-control form-control-sm', placeholder: t('e.g. CET-1CEST,M3.5.0,M10.5.0/3'), value: zone.rule, disabled: !ctx.canEdit, spellcheck: false,
    oninput: e => { zone.rule = e.target.value; ctx.touched(); } });
  ctx.inputs.zone = rule;
  const ruleRow = h('div', { className: 'set-field', hidden: Boolean(zone.name) },
    h('label', { className: 'form-label' }, t('POSIX rule')), rule,
    h('div', { className: 'text-secondary small mt-1' }, t('Standard name and offset, then optionally the daylight-saving name and when it starts and ends. The offset is hours west of UTC: CET-1 is one hour east.')));

  ctx.ruleAfter = mono('');
  return [
    h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t('Zone')), select), ruleRow,
    datagrid([
      ['On the router now', mono(ctx.data.system.values.zonename || t('no zone name'))],
      ['Rule in effect', mono(ctx.data.system.values.timezone || t('none'))],
      ['Rule after saving', ctx.ruleAfter],
    ]),
  ];
}

// Asks the router to restart sysntpd, which starts a new synchronization attempt.
async function syncNtp(ctx) {
  ntpAction.busy = true;
  ntpAction.message = null;
  ctx.rerender();
  try {
    const reply = await ubus('flab.system', 'ntp_sync', {});
    if (!reply?.ok) throw new Error(replyText(reply, t('The NTP sync could not be requested.')));
    ntpAction.message = { kind: 'success', text: t('NTP sync requested. sysntpd was restarted with the configured sources.') };
    await ctx.reload();
  } catch (err) {
    ntpAction.message = { kind: 'danger', text: err.message };
  } finally {
    ntpAction.busy = false;
    ctx.rerender();
  }
}

// What the NTP client is doing right now, plus a one-click new synchronization attempt.
function ntpStatus(ctx) {
  const { data } = ctx;
  const { ntpd } = data;
  const enabled = currentValue(NTP_ENABLED, data);
  const allowed = can('flab.system', 'ntp_sync');
  return h('div', { className: 'vstack gap-3' },
    datagrid([
      ['NTP client', ntpd ? badge(ntpd.running ? t('running') : t('not running'), ntpd.running ? 'success' : 'warning') : muted(t('not available'))],
      ['Servers ntpd uses', ntpd?.servers.length ? mono(ntpd.servers.join(', ')) : muted(t('none'))],
    ]),
    h('div', { className: 'btn-list align-items-center' },
      button(ntpAction.busy ? t('Syncing…') : t('Sync now'), 'arrow-clockwise',
        () => syncNtp(ctx), 'btn-outline-secondary', { disabled: ntpAction.busy || !enabled || !allowed,
          title: !enabled ? t('Enable the NTP client first.') : !allowed ? t('This login cannot control the NTP service.') : t('Restart sysntpd to start a new synchronization attempt.') }),
      ntpAction.busy ? spinner(t('Synchronizing the router clock')) : null),
    ntpAction.message ? dismissAlert(ntpAction.message.kind, ntpAction.message.text, () => { ntpAction.message = null; ctx.rerender(); }) : null);
}

// One section's panel, from its schema group: a card with its legend on top, then either side-by-side columns (the time section:
// the zone, the NTP client, the NTP server) or its fields in a row of columns. Every panel is in the page so that its controls can be checked and marked;
// the ones that are not on show are hidden.
function groupPanel(ctx, g) {
  // Controls of this group's fields, restricted to one column when `col` is given.
  // cronloglevel moves to the Scheduled tasks (cron) panel whenever that panel is present.
  const fieldsOf = col => FIELDS.filter(f => f.group === g.id && (col == null || f.col === col) && !(f.key === 'cronloglevel' && ctx.data.tasks)).map(f => control(ctx, f));
  const body = g.columns
    ? h('div', { className: 'row g-4' }, g.columns.map(c => h('section', { className: 'col-md-6 col-xxl-4 vstack gap-3 align-self-start' },
      h('h3', { className: 'subheader mb-0' }, t(c.title)),
      ...(c.id === 'zone' ? zoneRows(ctx) : fieldsOf(c.id)),
      c.id === 'client' ? ntpStatus(ctx) : null)))
    : h('div', { className: 'row g-3' }, fieldsOf().map(node => h('div', { className: node.classList.contains('wide') ? 'col-12' : 'col-md-6 col-xl-4' }, node)));
  return ctx.layout.panel(g.id, cardHead({ iconName: g.icon, title: g.title, subtitle: BLURB[g.id], end: rollbackBadge(rollbackSeconds) }),
    h('div', { className: 'vstack gap-3' },
      h('div', { className: 'text-secondary' }, g.legend.map((p, i) => h('p', { className: i === g.legend.length - 1 ? 'mb-0' : 'mb-2' }, t(p)))),
      body));
}

//#endregion

export default {
  interval: 30000,
  isPaused: () => live.paused || backupBusy() || accessBusy() || certsBusy() || tasksBusy() || editor.paused('.settings-form'),

  load,

  controls({ reload }) {
    reloadPage = reload;
    return { nodes: [pauseControl(live), editor.attach(reload)] };
  },

  view(data, rerender) {
    const canEdit = editor.begin(data, rerender);
    const items = [
      ...GROUPS.map(g => ({ id: g.id, title: g.title, iconName: g.icon, blurb: BLURB[g.id] })),
      ...(data.certs ? [{ id: 'certs', title: 'Certificates', iconName: 'shield-check', blurb: BLURB.certs }] : []),
      ...(data.uhttpd ? [{ id: 'uhttpd', title: 'Web server', iconName: 'globe2', blurb: BLURB.uhttpd }] : []),
      ...(data.access ? [{ id: 'access', title: 'Remote access', iconName: 'key', blurb: BLURB.access }] : []),
      ...(data.tasks ? [{ id: 'tasks', title: 'Scheduled tasks (cron)', iconName: 'calendar-time', blurb: BLURB.tasks }] : []),
      { id: 'backup', title: 'Backup & restore', iconName: 'archive', blurb: BLURB.backup },
    ];
    const layout = createSections({ prefix: 'set', label: 'Settings sections', items, current: section, onPick: id => { section = id; } });
    const ctx = { data, get draft() { return state.draft; }, canEdit, inputs: {}, ruleAfter: null, sync: () => {}, touched: () => {}, rerender, reload: reloadPage, layout };
    ctx.touched = editor.touched(ctx);
    for (const g of GROUPS) groupPanel(ctx, g);
    if (data.certs) layout.panel('certs', cardHead({ iconName: 'shield-check', title: 'TLS certificates & ACME', subtitle: BLURB.certs, end: rollbackBadge(rollbackSeconds) }), certsPanel(ctx));
    if (data.uhttpd) layout.panel('uhttpd', cardHead({ iconName: 'globe2', title: 'Web server', subtitle: BLURB.uhttpd, end: rollbackBadge(45) }), uhttpdPanel(ctx));
    if (data.access) layout.panel('access', cardHead({ iconName: 'key', title: 'Remote access & SSH', subtitle: BLURB.access, end: rollbackBadge(rollbackSeconds) }), accessPanel(ctx));
    if (data.tasks) {
      const cronLog = control(ctx, FIELDS.find(f => f.key === 'cronloglevel'));
      layout.panel('tasks', cardHead({ iconName: 'calendar-time', title: 'Scheduled tasks (cron)', subtitle: BLURB.tasks }), tasksPanel(ctx, cronLog));
    }
    layout.panel('backup', cardHead({ iconName: 'archive', title: 'Configuration backup & restore', subtitle: BLURB.backup }), backupPanel(rerender));
    const form = h('div', { className: 'settings-form' }, layout.build());

    // Called after every edit: marks the controls that hold an error (and the sections that hold one), shows the zone rule that will be written,
    // and refreshes the banner.
    ctx.sync = () => {
      if (!state.draft) return;
      if (ctx.ruleAfter) ctx.ruleAfter.textContent = (state.draft.zone.name ? ruleOf(state.draft.zone.name) : state.draft.zone.rule.trim()) || data.system.values.timezone || '';
      editor.markErrors(ctx.inputs, canEdit);
      layout.markErrors();
    };
    ctx.sync();
    shown = ctx;
    return [summary(data), ...editor.notes(data), form].filter(Boolean);
  },
};
