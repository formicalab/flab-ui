// The panels of the Dynamic DNS page: one per service (what it is doing, the actions, the log, and a button that opens every option of the service in a
// side panel) and one for the global settings, whose few options are in the panel itself. The controls come from the option tables in schema.js through
// core/forms.js (fields.js); the values, the rules and the status verdicts are in model.js.
import { h, sleep } from '../../core/dom.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { alert, badge, button, cardHead, datagrid, extraOptions, mono, muted, rollbackBadge, spinner } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { GLOBAL_FIELDS, SERVICE_FIELDS } from './schema.js';
import { ago, currentIp, effective, isNoteworthy, parseLog, removeService, restoreService, spanWords, timing, verdictOf } from './model.js';
import { controlFor } from './fields.js';
import { openTool, toolboxAvailable } from '../index.js';
import { appLocale } from '../../core/format.js';

//#region State that survives a redraw

// A message of a flab.ddns reply in words: `key` and `vars` when the sentence holds values, else the fixed `error`.
const replyError = reply => (reply?.key ? t(reply.key, reply.vars) : reply?.error ? t(reply.error) : null);

// The log panels: service name to { open, all, loading, exists, text, error }. An open panel is read again on every poll.
const logs = new Map();
// The call that is running ({ section, action }) and the outcome of the last one per service ({ kind, text }).
let busy = null;
const outcomes = new Map();

// The sections whose log panel is open, for the page to read their logs along with the status.
export const openLogs = () => [...logs].filter(([, s]) => s.open).map(([name]) => name);

// Reads the log of one service into its panel's state. An expired session is raised as AuthError (the page's load handles it).
export async function fetchLog(section) {
  const state = logs.get(section) ?? {};
  logs.set(section, state);
  try {
    const r = await ubus('flab.ddns', 'log', { section });
    Object.assign(state, r?.ok ? { exists: r.exists, text: r.text, error: null } : { error: replyError(r) ?? t('The log could not be read.') });
  } catch (e) {
    if (e instanceof AuthError) throw e;
    state.error = e.message;
  }
  state.loading = false;
}

// Reads a log for a click handler: an expired session sends the user back to the sign-in screen (through a reload) instead of
// leaving a rejected promise behind.
async function readLog(ctx, section) {
  try { await fetchLog(section); } catch { await ctx.reload(); }
}

//#endregion

//#region Helpers

// What the badge and the icon of a verdict look like, and the colour of its alert.
const VERDICT = {
  ok: ['success', 'check-circle'], pending: ['warning', 'hourglass-split'], error: ['danger', 'x-circle'],
  stopped: ['danger', 'exclamation-triangle'], disabled: ['', 'toggle-off'], unknown: ['info', 'hourglass-split'],
};
const VERDICT_ALERT = { ok: 'success', pending: 'warning', stopped: 'warning', error: 'danger', disabled: 'secondary', unknown: 'info' };

//#endregion

//#region Status and actions

// Runs a control action on one service and reads the status again after the updater has had a moment to start.
async function perform(ctx, section, action) {
  busy = { section, action };
  outcomes.delete(section);
  ctx.rerender();
  let reply = null, error = null;
  try {
    reply = await ubus('flab.ddns', 'control', { section, action });
  } catch (e) {
    if (e instanceof AuthError) { busy = null; return ctx.reload(); }
    error = e.message;
  }
  outcomes.set(section, reply?.ok
    ? { kind: 'ok', text: action === 'force' ? t('The updater was restarted and is sending the address now.') : t('The updater was restarted and is checking the address now.') }
    : { kind: 'bad', text: `${error ?? replyError(reply) ?? t('It failed.')}${reply?.output ? ` ${reply.output}` : ''}` });
  await sleep(2500);
  busy = null;
  await ctx.reload();
}

// Where the service reads the address from, in words: after the address when `read`, else why there is none.
function sourceWords(v, read) {
  const s = v.ip_source || 'network';
  if (s === 'network') {
    const vars = { name: v.ip_network || (v.use_ipv6 === '1' ? 'wan6' : 'wan') };
    return read ? t('from network {name}', vars) : t('not read from network {name}', vars);
  }
  if (s === 'interface') {
    const vars = { name: v.ip_interface || 'eth1' };
    return read ? t('from device {name}', vars) : t('not read from device {name}', vars);
  }
  if (s === 'web') {
    const vars = { url: v.ip_url || 'checkip.dyndns.com' };
    return read ? t('from web page {url}', vars) : t('not read from web page {url}', vars);
  }
  return read ? t('from a script') : t('not read from a script');
}

// The status part of a service card: the verdict in words, the addresses and times, and the buttons that act on the updater.
function statusBlock(ctx, svc) {
  const rt = svc.runtime ?? {};
  const verdict = verdictOf(svc);
  const [, verdictIcon] = VERDICT[verdict.kind];
  const times = timing(svc.values);
  const enabled = verdict.kind !== 'disabled';
  const allowed = can('flab.ddns', 'control');
  const mine = busy?.section === svc.section;
  const out = outcomes.get(svc.section);
  const log = logs.get(svc.section);
  const asked = times.requested !== times.check ? ` ${t('({span} was asked for; see Intervals)', { span: spanWords(times.requested) })}` : '';
  // A control button: disabled for a login that may not run actions, a disabled service or a call in progress.
  const act = (label, iconName, action, title) => button(label, iconName, () => perform(ctx, svc.section, action), 'btn-outline-secondary', {
    disabled: !allowed || !enabled || Boolean(busy),
    title: !allowed ? 'This login is not allowed to run actions on the updater.' : !enabled ? 'The service is disabled.' : title,
  });
  const toggleLog = button(log?.open ? 'Hide log' : 'Log', 'journal-text', async () => {
    const s = logs.get(svc.section) ?? {};
    logs.set(svc.section, s);
    s.open = !s.open;
    if (s.open) { s.loading = true; ctx.rerender(); await readLog(ctx, svc.section); }
    ctx.rerender();
  }, 'btn-outline-secondary', { title: 'The updater\'s own log for this service' });
  return h('div', { className: 'ddns-status vstack gap-3' },
    alert(VERDICT_ALERT[verdict.kind], verdictIcon, verdict.text, verdict.detail, null, { className: `mb-0 ddns-verdict ${verdict.kind}` }),
    datagrid([
      ['Router address', rt.local_ip || rt.detected_ip ? h('span', {}, mono(currentIp(rt)), h('span', { className: 'text-secondary small' }, ` ${sourceWords(svc.values, true)}`)) : muted(sourceWords(svc.values, false))],
      ['At the provider', rt.registered_ip ? mono(rt.registered_ip) : muted('not looked up yet')],
      ['Last update sent', rt.last_update ? h('span', {}, ago(rt.last_update, ctx.now), h('span', { className: 'text-secondary small' }, ` · ${new Date(rt.last_update * 1000).toLocaleString(appLocale())}`)) : muted('not since the updater started')],
      ['Next check', enabled && rt.running ? ago(rt.next_check, ctx.now) : muted('–')],
      ['Checks every', `${spanWords(times.check)}${asked}`],
      ['Forced update every', times.force ? spanWords(times.force) : t('never (the updater stops after the first update)')],
      ['Updater', rt.running ? t('running, process {pid}', { pid: rt.pid }) : muted('not running')],
    ]),
    h('div', { className: 'ddns-actions btn-list align-items-center' },
      act('Check now', 'arrow-clockwise', 'check', 'Restart the updater: it reads the address and updates the provider if it differs from the registered one.'),
      act('Force update', 'upload', 'force', 'Restart the updater and send the address to the provider even if it has not changed.'),
      toggleLog,
      toolboxAvailable() && (svc.values?.lookup_host || svc.values?.domain) ? button('Lookup', 'globe2', () => {
        const host = svc.values.lookup_host || svc.values.domain;
        openTool('dns', host, { type: svc.values.use_ipv6 === '1' ? 'AAAA' : 'A', servers: ['router', '1.1.1.1'] });
      }, 'btn-outline-secondary', { title: 'Compare the router\'s DNS answer for this hostname against 1.1.1.1 in the Toolbox' }) : null,
      mine ? h('span', { className: 'ddns-busy d-inline-flex align-items-center gap-2 text-secondary' }, spinner('Updating Dynamic DNS'), busy.action === 'force' ? t('Sending the update…') : t('Restarting the updater…')) : null),
    out ? outcomeAlert(out.kind, out.text) : null,
    log?.open ? logPanel(ctx, svc.section, log) : null);
}

// The result of a control action or a failed log read: a small alert, green when `kind` is 'ok', red otherwise.
const outcomeAlert = (kind, text) => alert(kind === 'ok' ? 'success' : 'danger', kind === 'ok' ? 'check-circle' : 'x-circle', null, text, null,
  { className: `mb-0 py-2 ddns-outcome ${kind}`, role: 'status' });

// The log panel of a service: the lines that matter (warnings, errors, notes and information other than the routine check
// line) with their times, or every line. The box starts scrolled to the newest line, at the bottom.
function logPanel(ctx, section, log) {
  const lines = parseLog(log.text);
  const important = lines.filter(isNoteworthy);
  const shown = log.all ? lines : important;
  // Reads the log again and redraws the panel.
  const reload = async () => { log.loading = true; ctx.rerender(); await readLog(ctx, section); ctx.rerender(); };
  // The colour of a line by its level: errors red, warnings amber, the updater's own debug lines dimmed.
  const levelClass = level => ({ error: 'bg-danger-lt', warn: 'bg-warning-lt', note: '', info: '' }[level] ?? 'text-secondary');
  const box = h('div', { className: 'ddns-logbox overflow-auto font-monospace small py-2', style: 'max-height: 22rem', tabindex: 0 },
    shown.map(l => h('div', { className: `ddns-logline ${l.level} d-flex gap-3 px-3 ${levelClass(l.level)}`.trim() },
      h('span', { className: 'flex-shrink-0 opacity-75' }, l.time), h('span', { className: 'text-break' }, l.text))));
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  const inBody = node => h('div', { className: 'card-body' }, node);
  const body = log.loading && !log.text ? inBody(muted('Reading the log…'))
    : log.error ? inBody(outcomeAlert('bad', log.error))
      : !log.exists ? inBody(muted('There is no log file. It is written when "Keep a log file" is on and the updater has run.'))
        : !shown.length ? inBody(muted('Nothing noteworthy in the log. Show every line to see the updater\'s steps.'))
          : box;
  const all = h('input', { className: 'form-check-input m-0', type: 'checkbox', checked: Boolean(log.all), onchange: e => { log.all = e.target.checked; ctx.rerender(); } });
  return h('div', { className: 'ddns-log card' },
    h('div', { className: 'ddns-log-head card-header flex-wrap gap-2' },
      h('h3', { className: 'card-title' }, t('Log of {name}', { name: section })),
      h('div', { className: 'card-actions d-flex align-items-center gap-3' },
        h('label', { className: 'ddns-log-all form-check d-flex align-items-center gap-2 mb-0 ps-0' }, all, h('span', {}, t('Show every line ({n})', { n: lines.length }))),
        button('Refresh', 'arrow-clockwise', reload))),
    body);
}

//#endregion

//#region The service panels

// The one-line description of a service in its header: provider, name and address family.
function describe(ctx, svc) {
  const v = effective(ctx.draft.services[svc.id]);
  return [v.service_name || t('custom provider'), v.lookup_host || v.domain, v.use_ipv6 ? 'IPv6' : 'IPv4'].filter(Boolean).join(' · ');
}

// The options of a section that the option tables do not describe, read only. A secret among them is hidden.
function serviceExtras(svc) {
  const known = new Set(SERVICE_FIELDS.map(f => f.key));
  return extraOptions([
    ...Object.entries(svc.values).filter(([k]) => !known.has(k)).map(([k, v]) => [k, String(v)]),
    ...Object.keys(svc.secrets ?? {}).filter(k => !known.has(k)).map(k => [k, t('hidden (a secret)')]),
  ], '/etc/config/ddns', 'ddns-extra');
}

// What a service is in words, for the list on the left: its verdict, or that it is new or to be removed.
export function stateWords(svc) {
  if (svc.isNew) return t('new, not saved yet');
  if (svc.removed) return t('removed when saved');
  return verdictOf(svc).text;
}

// The header of a service's panel: its name and what it updates, its state, and the buttons for its options and for removing it (or taking the removal back).
export function serviceHead(ctx, svc) {
  const off = svc.removed;
  const verdict = svc.isNew || off ? null : verdictOf(svc);
  const state = svc.isNew ? badge('new', 'info', 'not saved yet') : off ? badge('to be removed', 'danger') : badge(verdict.text, VERDICT[verdict.kind][0], verdict.detail);
  const settings = button('Settings', 'gear', () => ctx.openSettings(svc.id), 'btn-outline-secondary', { disabled: off, title: svc.name ? t('Every option of {name}', { name: svc.name }) : t('Every option of this service') });
  const remove = off
    ? button('Undo', 'arrow-counterclockwise', () => { restoreService(ctx.draft, svc.id); ctx.touched(); ctx.redraw(); })
    : button(svc.isNew ? 'Discard' : 'Remove', 'trash', () => { removeService(ctx.draft, svc.id); ctx.touched(); ctx.redraw(); }, 'btn-outline-secondary',
      { disabled: !ctx.canEdit, title: svc.isNew ? t('Throw this service away') : t('Stop updating {name} and delete this service', { name: svc.name }) });
  return cardHead({ iconName: off ? 'trash' : 'world-upload', tone: off ? 'danger' : 'primary', title: svc.name || t('New service'), subtitle: describe(ctx, svc), end: [state, settings, remove] });
}

// The body of a service's panel: its status and actions (the options are in the side panel). A service that is not saved yet, or is to be removed,
// has no status to show.
export function serviceBody(ctx, svc) {
  if (svc.removed) return muted(t('Service {name} is removed when you save.', { name: svc.name }));
  if (svc.isNew) return h('div', { className: 'vstack gap-3' }, alert('info', 'info-circle', null, t('This service is not saved yet. Review it in the bell at the top and save, and the updater starts with it; its status shows here once it exists. Settings changes it before that.')), serviceExtras(svc));
  return h('div', { className: 'vstack gap-3' }, statusBlock(ctx, svc), h('div', { className: 'text-secondary small' }, t('The ddns section "{section}" of /etc/config/ddns.', { section: svc.section })), serviceExtras(svc));
}

//#endregion

//#region The global settings

// The header of the global settings' panel: whether the updater runs and starts at boot, and where it keeps its run files.
export function globalHead(ctx) {
  const d = ctx.data;
  return cardHead({
    iconName: 'gear', title: 'Global settings',
    subtitle: `ddns-scripts ${d.version ?? ''} · ${d.atBoot ? t('starts at boot') : t('does not start at boot')} · ${t('run files in {dir}', { dir: d.rundir })}`,
    end: [rollbackBadge(30), badge(d.running ? t('updater running') : t('updater not running'), d.running ? 'success' : 'warning')],
  });
}

// The global settings (the `ddns` section named global): the documentation advises casual users not to change them.
export function globalBody(ctx) {
  const fields = GLOBAL_FIELDS.map(f => controlFor(ctx, f, `global:${f.key}`, ctx.draft.global));
  for (const f of fields) f.classList.add(...(f.classList.contains('wide') ? ['col-12'] : ['col-md-6', 'col-xl-4']));
  return h('div', { className: 'vstack gap-3' },
    h('p', { className: 'text-secondary small mb-0' }, t('These apply to every service. The documentation advises casual users to leave them as they are. The updater itself is started and stopped on the Services page (the "ddns" service).')),
    h('div', { className: 'row g-3' }, fields));
}

//#endregion