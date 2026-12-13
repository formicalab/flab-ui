// Squid HTTP proxy page (route #squid, optional module flab-ui-mod-squid):
// live service status, active client connections, parsed ACL / http_access posture, rollback-protected
// /etc/config/squid editing, and syntax-validated (`squid -k parse`) /etc/squid/squid.conf editing.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { badge, button, cardHead, closeButton, datagrid, emptyState, mono, muted, rollbackBadge, spinner, statCard, statCards } from '../../core/ui.js';
import { pauseControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { createEditor } from '../../core/editpage.js';
import { CONFIG, changesOf, checkApplied, draftFrom, isDirty, plan, problems } from './model.js';

const live = { paused: false, section: 'overview', confDraft: null, confBusy: false, confMsg: null };
let shown = null;
let reloadPage = null;

const editor = createEditor({
  config: CONFIG,
  readAfter: () => ubus('flab.squid', 'status'),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(base, after, draft),
  jump: key => {
    shown?.layout.jump('uci');
    const el = shown?.inputs[key];
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
});

function fmtRss(kb) {
  if (kb == null) return '–';
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MiB` : `${kb} KiB`;
}

async function saveSquidConf(content, rerender) {
  live.confBusy = true;
  live.confMsg = null;
  rerender();
  try {
    const r = await ubus('flab.squid', 'config_save', { content });
    if (!r?.ok) throw new Error(r?.error || t('Could not save squid.conf.'));
    live.confDraft = null;
    live.confMsg = { kind: r.warning ? 'warning' : 'success', text: r.warning || t('squid.conf validated (squid -k parse), saved, and reloaded.') };
    await reloadPage?.();
  } catch (e) {
    if (e instanceof AuthError) { reloadPage?.(); return; }
    live.confMsg = { kind: 'danger', text: e.message };
  } finally {
    live.confBusy = false;
    rerender();
  }
}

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
          h('tbody', {}, clients.map(c => h('tr', {}, h('td', {}, mono(c.ip)), h('td', { className: 'text-end' }, mono(String(c.connections))))))))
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

function uciPanel(ctx) {
  const dv = ctx.draft;
  if (!dv) return h('div', { className: 'text-secondary' }, t('No /etc/config/squid section found.'));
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
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('HTTP port options')), txt('http_port_options', 'intercept (optional)')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Visible hostname')), txt('visible_hostname', 'OpenWrt')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Config file')), txt('config_file', '/etc/squid/squid.conf')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Coredump directory')), txt('coredump_dir', '/tmp/squid')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('MIME table')), txt('mime_table', '/etc/squid/mime.conf')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('SSL DB path')), txt('ssldb', '/tmp/squid/ssldb')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('SSL DB options')), txt('ssldb_options', '-M 4MB'))));
}

function confPanel(data, rerender) {
  const canSave = can('flab.squid', 'config_save');
  const ta = h('textarea', {
    className: 'form-control font-monospace small',
    rows: 18,
    value: live.confDraft ?? data.squid_conf ?? '',
    disabled: !canSave || live.confBusy,
    spellcheck: false,
    oninput: e => { live.confDraft = e.target.value; },
  });
  return h('div', { className: 'vstack gap-3' },
    h('div', { className: 'text-secondary small' }, t('Saved changes are syntax-checked with squid -k parse before replacing {path} and reloading Squid.', { path: data.conf_path || '/etc/squid/squid.conf' })),
    ta,
    canSave ? h('div', { className: 'btn-list align-items-center' },
      button(live.confBusy ? t('Validating & saving…') : t('Validate & save squid.conf'), 'check2', () => saveSquidConf(ta.value, rerender), 'btn-primary btn-sm', { disabled: live.confBusy }),
      button('Reset', 'arrow-counterclockwise', () => { live.confDraft = null; rerender(); }, 'btn-outline-secondary btn-sm', { disabled: live.confBusy }),
      live.confBusy ? spinner(t('Validating squid.conf')) : null) : null,
    live.confMsg ? h('div', { className: `alert alert-${live.confMsg.kind} alert-dismissible mb-0`, role: 'status' },
      h('pre', { className: 'mb-0 small text-wrap' }, live.confMsg.text),
      closeButton(() => { live.confMsg = null; rerender(); }, 'Dismiss')) : null);
}

export default {
  interval: 10000,
  isPaused: () => live.paused || live.confBusy || live.confDraft !== null || editor.paused('.squid-form'),

  load: async () => editor.withStaged(await ubus('flab.squid', 'status')),

  controls({ reload }) {
    reloadPage = reload;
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
    layout.panel('conf', cardHead({ iconName: 'journal-text', title: 'squid.conf', subtitle: mono(data.conf_path || '/etc/squid/squid.conf') }), confPanel(data, rerender));

    ctx.sync();
    shown = ctx;
    return [cards, h('div', {}, layout.build())];
  },
};
