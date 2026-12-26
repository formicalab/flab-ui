// Cloudflare Tunnel page (route #cloudflared, optional module flab-ui-mod-cloudflared):
// live tunnel status, edge PoP connections & precheck health parsed from structured JSON logs,
// recent sanitized logs, and rollback-protected /etc/config/cloudflared editing with write-only token.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { ubus } from '../../core/ubus.js';
import { badge, cardHead, datagrid, emptyState, mono, muted, rollbackBadge, sortHead, statCard, statCards } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { pauseControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { createEditor } from '../../core/editpage.js';
import { appLocale, fmtRss } from '../../core/format.js';
import { CONFIG, changesOf, checkApplied, draftFrom, isDirty, plan, problems } from './model.js';
import { tunnelDiagram } from './diagram.js';

const live = { paused: false, section: 'status', logOrder: 'desc' };
let shown = null;

const editor = createEditor({
  config: CONFIG,
  readAfter: () => ubus('flab.cloudflared', 'status'),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(base, after, draft),
  jump: key => {
    shown?.layout.jump('config');
    const el = shown?.inputs[key];
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
});

// The read-only section: topology, service facts, ingress routes, edge connections and the connectivity precheck.
function statusPanel(data) {
  const conns = data.connections ?? [];
  const rules = data.ingress?.rules ?? [];
  const pre = data.precheck ?? {};
  const checks = pre.checks ?? [];

  return h('div', { className: 'vstack gap-4' },
    h('div', { className: 'pb-3 border-bottom' }, tunnelDiagram(data)),
    datagrid([
      ['Service', badge(data.service.running ? t('Running') : t('Stopped'), data.service.running ? 'success' : 'danger')],
      ['Version', data.version ? mono(data.version) : muted('–')],
      ['Process ID', data.service.pid ? mono(String(data.service.pid)) : muted('–')],
      ['Memory (RSS)', fmtRss(data.service.rss_kb)],
      ['Respawns', String(data.service.respawn_count ?? 0)],
      ['Tunnel token', badge(data.config?.token_set ? t('Configured (hidden)') : t('Not set'), data.config?.token_set ? 'success' : 'warning')],
    ]),
    rules.length ? h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
        h('div', { className: 'subheader mb-0' }, t('Published ingress routes')),
        data.ingress?.version != null ? h('span', { className: 'text-secondary small' }, t('Config v{n}', { n: data.ingress.version })) : null,
        data.ingress?.warp_routing ? h('span', { className: 'badge badge-outline' }, t('WARP routing')) : null),
      h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Public hostname')), h('th', {}, t('Local origin service')))),
        h('tbody', {}, rules.map(r => h('tr', {},
          h('td', { className: 'font-monospace small fw-medium' }, r.hostname, r.path || ''),
          h('td', { className: 'font-monospace small text-secondary' }, r.service))))))) : null,
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'subheader mb-0' }, t('Edge connections')),
      conns.length
        ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, t('Edge PoP')), h('th', {}, t('Protocol')), h('th', {}, t('Edge IP')), h('th', {}, t('Connected')))),
          h('tbody', {}, conns.map(c => h('tr', {},
            h('td', {}, mono(String(c.index))),
            h('td', {}, c.location ? mono(c.location) : muted('–')),
            h('td', {}, mono(c.protocol || '–')),
            h('td', {}, c.ip ? copyValue(c.ip) : muted('–')),
            h('td', { className: 'text-secondary small' }, c.time ? new Date(c.time).toLocaleString(appLocale()) : '–'))))))
        : h('div', { className: 'text-secondary small' }, t('No registered edge connection lines were found in the recent log tail.'))),
    checks.length ? h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
        h('div', { className: 'subheader mb-0' }, t('Connectivity precheck')),
        pre.suggested_protocol ? h('span', { className: 'text-secondary small' }, t('Suggested: {proto}', { proto: pre.suggested_protocol })) : null),
      h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Check')), h('th', {}, t('Target')), h('th', {}, t('Result')), h('th', {}, t('Details')))),
        h('tbody', {}, checks.map(c => h('tr', {},
          h('td', { className: 'fw-medium' }, c.component),
          h('td', {}, mono(c.target)),
          h('td', {}, badge(c.status, c.status === 'pass' ? 'success' : /^warn/i.test(c.status) ? 'warning' : 'danger')),
          h('td', { className: 'text-secondary small' }, c.details))))))) : null);
}

// The form of /etc/config/cloudflared; the token box is write-only.
function configPanel(ctx) {
  const dv = ctx.draft;
  if (!dv) return h('div', { className: 'text-secondary' }, t('No /etc/config/cloudflared section found.'));
  const dis = !ctx.canEdit;
  const reg = (k, el) => { ctx.inputs[k] = el; return el; };
  const txt = (k, placeholder = '', extra = {}) => reg(k, h('input', {
    className: 'form-control form-control-sm font-monospace', value: dv[k] ?? '', disabled: dis, placeholder, spellcheck: false, ...extra,
    oninput: e => { dv[k] = e.target.value; ctx.touched(); },
  }));
  const sel = (k, opts) => reg(k, h('select', {
    className: 'form-select form-select-sm', disabled: dis,
    onchange: e => { dv[k] = e.target.value; ctx.touched(); },
  }, opts.map(([v, l]) => h('option', { value: v, selected: v === (dv[k] ?? '') }, l))));

  const enChk = reg('enabled', h('input', {
    type: 'checkbox', className: 'form-check-input', checked: Boolean(dv.enabled), disabled: dis,
    onchange: e => { dv.enabled = e.target.checked; ctx.touched(); },
  }));

  return h('div', { className: 'vstack gap-3 cf-form' },
    ...editor.notes(ctx.data),
    h('label', { className: 'form-check form-switch mb-0' }, enChk, h('span', { className: 'form-check-label' }, t('Enable Cloudflare Tunnel'))),
    h('div', {},
      h('label', { className: 'form-label' }, t('Tunnel token (write-only)')),
      reg('token', h('input', {
        type: 'password', className: 'form-control form-control-sm font-monospace', autocomplete: 'new-password',
        value: dv.token ?? '', disabled: dis,
        placeholder: ctx.data.config?.token_set ? t('Leave blank to keep existing tunnel token') : 'eyJhIjoi...',
        oninput: e => { dv.token = e.target.value; ctx.touched(); },
      })),
      h('div', { className: 'text-secondary small mt-1' }, t('Stored tokens are never sent back to the browser.'))),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Protocol')), sel('protocol', [['auto', 'auto'], ['quic', 'quic'], ['http2', 'http2']])),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Log level')), sel('loglevel', [['info', 'info'], ['warn', 'warn'], ['error', 'error'], ['debug', 'debug'], ['fatal', 'fatal']])),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Edge IP version')), sel('edge_ip_version', [['', 'auto'], ['4', t('IPv4 only (4)')], ['6', t('IPv6 only (6)')]])),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Log file')), txt('logfile', '/var/log/cloudflared.log')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Metrics listen address')), txt('metrics', '127.0.0.1:2000')),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Region')), txt('region', t('us (optional)'))),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Retries')), txt('retries', '5', { type: 'number', min: 0, max: 100 })),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Grace period')), txt('grace_period', '30s')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Config YAML path')), txt('config', '/etc/cloudflared/config.yml')),
      h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('Origin certificate path')), txt('origincert', '/etc/cloudflared/cert.pem'))));
}

// The recent log entries, newest first unless the Time heading was clicked.
function logsPanel(data, rerender) {
  const logs = data.logs ?? [];
  if (!logs.length) return h('div', { className: 'text-secondary small' }, t('No recent structured log entries found.'));
  const desc = live.logOrder === 'desc';
  const ordered = desc ? [...logs].reverse() : logs;
  const timeHead = sortHead('Time', desc ? 'desc' : 'asc', () => { live.logOrder = desc ? 'asc' : 'desc'; rerender(); }, {
    title: desc ? 'Newest first — click for oldest first' : 'Oldest first — click for newest first',
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter table-hover mb-0' },
    h('thead', {}, h('tr', {}, timeHead, h('th', {}, t('Level')), h('th', {}, t('Message')))),
    h('tbody', {}, ordered.map(l => h('tr', {},
      h('td', { className: 'text-secondary small text-nowrap num' }, l.time ? new Date(l.time).toLocaleTimeString(appLocale()) : '–'),
      h('td', {}, badge(l.level, l.level === 'error' || l.level === 'fatal' ? 'danger' : l.level === 'warn' ? 'warning' : 'info')),
      h('td', { className: 'font-monospace small text-break' }, l.message))))));
}

export default {
  interval: 10000,
  isPaused: () => live.paused || editor.paused('.cf-form'),

  load: async () => editor.withStaged(await ubus('flab.cloudflared', 'status')),

  controls({ reload }) {
    return { nodes: [pauseControl(live), editor.attach(reload)] };
  },

  view(data, rerender) {
    if (!data.installed) return [emptyState(t('cloudflared is not installed on this router.'))];
    const canEdit = editor.begin(data, rerender);
    const conns = data.connections ?? [];
    const pops = [...new Set(conns.map(c => c.location).filter(Boolean))];
    const proto = data.precheck?.suggested_protocol || data.config?.protocol || 'auto';

    const cards = statCards(
      statCard('Cloudflare Tunnel', data.service.running ? t('Running') : t('Stopped'),
        data.version ? `v${data.version} · ${fmtRss(data.service.rss_kb)}` : fmtRss(data.service.rss_kb),
        { iconName: 'brand-cloudflare', tone: data.service.running ? 'success' : 'danger', valueClass: data.service.running ? 'text-success' : 'text-danger' }),
      statCard('Protocol', proto.toUpperCase(), t('Configured: {proto}', { proto: data.config?.protocol || 'auto' }), { iconName: 'activity', tone: 'info' }),
      statCard('Edge connections', conns.length ? String(conns.length) : t('Active'),
        pops.length ? pops.join(', ') : (data.precheck?.hard_fail === false ? t('Precheck passed') : t('See logs')),
        { iconName: 'globe2', tone: data.service.running ? 'success' : 'secondary' }),
      statCard('Token', data.config?.token_set ? t('Configured') : t('Missing'),
        data.config?.enabled ? t('Enabled at boot') : t('Disabled'),
        { iconName: 'key', tone: data.config?.token_set ? 'success' : 'warning' }));

    const items = [
      { id: 'status', title: 'Status & edge', iconName: 'brand-cloudflare', blurb: data.service.running ? t('Running') : t('Stopped') },
      { id: 'config', title: 'Configuration', iconName: 'gear', blurb: '/etc/config/cloudflared' },
      { id: 'logs', title: 'Recent logs', iconName: 'journal-text', blurb: tn('{n} entry', '{n} entries', (data.logs ?? []).length) },
    ];
    const layout = createSections({ prefix: 'cf', label: 'Cloudflare Tunnel sections', items, current: live.section, onPick: id => { live.section = id; } });
    const ctx = { data, get draft() { return editor.state.draft; }, canEdit, inputs: {}, sync: () => {}, touched: () => {}, rerender, layout };
    ctx.touched = editor.touched(ctx);
    ctx.sync = () => { editor.markErrors(ctx.inputs, canEdit); layout.markErrors(); };

    layout.panel('status', cardHead({ iconName: 'brand-cloudflare', title: 'Tunnel status & edge connectivity', subtitle: data.config?.logfile || '/var/log/cloudflared.log' }), statusPanel(data));
    layout.panel('config', cardHead({ iconName: 'gear', title: 'Cloudflare Tunnel configuration', subtitle: mono('/etc/config/cloudflared'), end: rollbackBadge(30) }), configPanel(ctx));
    layout.panel('logs', cardHead({ iconName: 'journal-text', title: 'Recent tunnel logs', subtitle: `${t('Sanitized structured log entries')} · ${live.logOrder === 'desc' ? t('newest first') : t('oldest first')}` }), logsPanel(data, rerender));

    ctx.sync();
    shown = ctx;
    return [cards, h('div', {}, layout.build())];
  },
};
