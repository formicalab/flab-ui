// Squid HTTP proxy page (route #squid, optional module flab-ui-mod-squid):
// live service status, active client connections, parsed ACL / http_access posture, rollback-protected
// /etc/config/squid editing, and syntax-validated (`squid -k parse`) /etc/squid/squid.conf editing.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { can, ubus } from '../../core/ubus.js';
import { badge, cardHead, datagrid, emptyState, mono, muted, rollbackBadge, statCard, statCards } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { pauseControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { createEditor } from '../../core/editpage.js';
import { fmtRss } from '../../core/format.js';
import { CONFIG, changesOf, checkApplied, confStr, draftFrom, isDirty, plan, problems } from './model.js';

const live = { paused: false, section: 'overview' };
let shown = null;

const editor = createEditor({
  config: CONFIG,
  readAfter: () => ubus('flab.squid', 'status'),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(base, after, draft),
  saveExtra: async (base, draft) => {
    const next = confStr(draft?.squid_conf);
    if (confStr(base?.squid_conf) === next) return;
    const r = await ubus('flab.squid', 'config_save', { content: next });
    if (!r?.ok) throw new Error(r?.error || t('Could not save squid.conf.'));
    // Saved, but squid did not take it on reload.
    return r.warning;
  },
  jump: key => {
    shown?.layout.jump(key === 'squid_conf' ? 'conf' : 'uci');
    const el = shown?.inputs[key];
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
});

// The read-only section: service facts, connected clients, and the access rules and ACLs parsed from squid.conf.
function overviewPanel(data) {
  const acls = data.parsed?.acls ?? [];
  const rules = data.parsed?.http_access ?? [];
  const clients = data.active?.clients ?? [];

  return h('div', { className: 'vstack gap-4' },
    datagrid([
      ['Service', badge(data.service.running ? t('Running') : t('Stopped'), data.service.running ? 'success' : 'danger')],
      ['Version', data.version ? mono(data.version) : muted('–')],
      ['Process ID', data.service.pid ? mono(String(data.service.pid)) : muted('–')],
      ['Memory (RSS)', fmtRss(data.service.rss_kb)],
      ['Access log', data.parsed?.access_log ? mono(data.parsed.access_log) : muted('–')],
      ['Cache log', data.parsed?.cache_log ? mono(data.parsed.cache_log) : muted('–')],
    ]),
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'subheader mb-0' }, t('Active proxy clients')),
      clients.length
        ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
          h('thead', {}, h('tr', {}, h('th', {}, t('Client IP')), h('th', { className: 'text-end' }, t('Established connections')))),
          h('tbody', {}, clients.map(c => h('tr', {}, h('td', {}, copyValue(c.ip)), h('td', { className: 'text-end num' }, String(c.connections)))))))
        : h('div', { className: 'text-secondary small' }, t('No active TCP connections to port {port}.', { port: data.config?.http_port ?? '3128' }))),
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'subheader mb-0' }, t('HTTP access rules (in evaluation order)')),
      rules.length
        ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, t('Action')), h('th', {}, t('Rule')))),
          h('tbody', {}, rules.map((r, i) => h('tr', {},
            h('td', { className: 'text-secondary small' }, String(i + 1)),
            h('td', {}, badge(r.action.toUpperCase(), r.action === 'allow' ? 'success' : 'danger')),
            h('td', { className: 'font-monospace small' }, r.rule))))))
        : h('div', { className: 'text-secondary small' }, t('No http_access rules parsed from squid.conf.'))),
    acls.length ? h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'subheader mb-0' }, t('Defined ACLs')),
      h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Name')), h('th', {}, t('Type')), h('th', {}, t('Value')))),
        h('tbody', {}, acls.map(a => h('tr', {},
          h('td', {}, mono(a.name)),
          h('td', {}, badge(a.type, 'info')),
          h('td', { className: 'font-monospace small text-break' }, a.value))))))) : null);
}

// The form of /etc/config/squid.
function uciPanel(ctx) {
  const dv = ctx.draft;
  if (!dv?.section) return h('div', { className: 'text-secondary' }, t('No /etc/config/squid section found.'));
  const dis = !ctx.canEdit;
  const txt = (k, placeholder = '', extra = {}) => {
    const el = h('input', {
      className: 'form-control form-control-sm font-monospace', value: dv[k] ?? '', disabled: dis, placeholder, spellcheck: false, ...extra,
      oninput: e => { dv[k] = e.target.value; ctx.touched(); },
    });
    ctx.inputs[k] = el;
    return el;
  };
  return h('div', { className: 'vstack gap-3 squid-form' },
    ...editor.notes(ctx.data),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('HTTP port')), txt('http_port', '3128', { type: 'number', min: 1, max: 65535 })),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('HTTP port options')), txt('http_port_options', t('intercept (optional)'))),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Visible hostname')), txt('visible_hostname', 'OpenWrt')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Config file')), txt('config_file', '/etc/squid/squid.conf')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Coredump directory')), txt('coredump_dir', '/tmp/squid')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('MIME table')), txt('mime_table', '/etc/squid/mime.conf')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('SSL DB path')), txt('ssldb', '/tmp/squid/ssldb')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('SSL DB options')), txt('ssldb_options', '-M 4MB'))));
}

// The squid.conf text editor.
function confPanel(ctx) {
  const canSave = can('flab.squid', 'config_save') && ctx.canEdit;
  const ta = h('textarea', {
    className: 'form-control font-monospace small',
    rows: 18,
    value: ctx.draft?.squid_conf ?? ctx.data.squid_conf ?? '',
    disabled: !canSave,
    spellcheck: false,
    oninput: e => { if (ctx.draft) { ctx.draft.squid_conf = e.target.value; ctx.touched(); } },
  });
  ctx.inputs.squid_conf = ta;
  return h('div', { className: 'vstack gap-3 squid-form' },
    ...editor.notes(ctx.data),
    h('div', { className: 'text-secondary' }, t('Edits are queued in the pending-changes bell. When saved, {path} is syntax-checked with squid -k parse before replacing the file and reloading Squid.', { path: ctx.data.conf_path || '/etc/squid/squid.conf' })),
    ta);
}

export default {
  interval: 10000,
  isPaused: () => live.paused || editor.paused('.squid-form'),

  load: async () => editor.withStaged(await ubus('flab.squid', 'status')),

  controls({ reload }) {
    return { nodes: [pauseControl(live), editor.attach(reload)] };
  },

  view(data, rerender) {
    if (!data.installed) return [emptyState(t('Squid is not installed on this router.'))];
    const canEdit = editor.begin(data, rerender);
    const rules = data.parsed?.http_access ?? [];
    const acls = data.parsed?.acls ?? [];

    const cards = statCards(
      statCard('Squid proxy', data.service.running ? t('Running') : t('Stopped'),
        data.version ? `v${data.version} · ${fmtRss(data.service.rss_kb)}` : fmtRss(data.service.rss_kb),
        { iconName: 'globe2', tone: data.service.running ? 'success' : 'danger', valueClass: data.service.running ? 'text-success' : 'text-danger' }),
      statCard('HTTP port', data.config?.http_port || '3128', data.config?.visible_hostname || 'OpenWrt', { iconName: 'broadcast', tone: 'info' }),
      statCard('Active connections', String(data.active?.total ?? 0),
        tn('{n} client', '{n} clients', (data.active?.clients ?? []).length),
        { iconName: 'people', tone: (data.active?.total ?? 0) > 0 ? 'success' : 'secondary' }),
      statCard('Access policy', tn('{n} rule', '{n} rules', rules.length),
        tn('{n} ACL defined', '{n} ACLs defined', acls.length),
        { iconName: 'shield-check' }));

    const items = [
      { id: 'overview', title: 'Overview & rules', iconName: 'shield-check', blurb: tn('{n} rule', '{n} rules', rules.length) },
      { id: 'uci', title: 'UCI settings', iconName: 'gear', blurb: '/etc/config/squid' },
      { id: 'conf', title: 'squid.conf', iconName: 'journal-text', blurb: data.conf_path || '/etc/squid/squid.conf' },
    ];
    const layout = createSections({ prefix: 'squid', label: 'Squid sections', items, current: live.section, onPick: id => { live.section = id; } });
    const ctx = { data, get draft() { return editor.state.draft; }, canEdit, inputs: {}, sync: () => {}, touched: () => {}, rerender, layout };
    ctx.touched = editor.touched(ctx);
    ctx.sync = () => { editor.markErrors(ctx.inputs, canEdit); layout.markErrors(); };

    layout.panel('overview', cardHead({ iconName: 'globe2', title: 'Squid proxy overview', subtitle: t('Live process, active clients and parsed access rules') }), overviewPanel(data));
    layout.panel('uci', cardHead({ iconName: 'gear', title: 'Squid UCI settings', subtitle: mono('/etc/config/squid'), end: rollbackBadge(30) }), uciPanel(ctx));
    layout.panel('conf', cardHead({ iconName: 'journal-text', title: 'squid.conf', subtitle: mono(data.conf_path || '/etc/squid/squid.conf') }), confPanel(ctx));

    ctx.sync();
    shown = ctx;
    return [cards, h('div', {}, layout.build())];
  },
};
