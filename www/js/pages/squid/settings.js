// The Settings and Advanced sections of the Squid page: the few everyday settings (some written to /etc/config/squid,
// some to squid.conf), and behind Advanced the file itself, what Squid runs, the raw rules and the remaining UCI options.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { can, ubus } from '../../core/ubus.js';
import { badge, button, mono } from '../../core/ui.js';
import { parseConf, redirectSources, setAccessLog, setTransparent, transparentPort } from './rules.js';
import { cacheMem, setCacheMem } from './policy.js';
import { confStr } from './model.js';
import { codeEditor } from '../../core/codeeditor.js';
import { highlightSquid } from './highlight.js';
import { diagnostics } from './lint.js';
import { confOf, editConf, portOf, subsection, table } from './shared.js';

function textInput(ctx, key, placeholder = '', extra = {}) {
  const dv = ctx.draft;
  const el = h('input', {
    className: 'form-control form-control-sm font-monospace', value: dv[key] ?? '', disabled: !ctx.canEdit, placeholder, spellcheck: false, ...extra,
    oninput: e => { dv[key] = e.target.value; ctx.touched(); },
  });
  ctx.inputs[key] = el;
  return el;
}

const col = (cls, label, control, hint) => h('div', { className: cls }, h('label', { className: 'form-label' }, label), control,
  hint ? h('div', { className: 'form-hint' }, hint) : null);

export function settingsPanel(ctx, { halfSet }) {
  if (!ctx.draft?.section) return h('div', { className: 'text-secondary' }, t('No /etc/config/squid section found.'));
  const dis = !ctx.canEdit;
  const toggle = (key, label, checked, hint, change, extra = null) => {
    const input = h('input', { className: 'form-check-input', type: 'checkbox', checked, disabled: dis, onchange: e => change(e.target.checked) });
    ctx.inputs[key] = input;
    return h('div', { className: 'col-md-6' },
      h('label', { className: 'form-check form-switch mb-1' }, input, h('span', { className: 'form-check-label' }, label)),
      h('div', { className: 'form-hint' }, hint), extra);
  };

  const conf = confOf(ctx);
  const parsed = parseConf(conf);
  const transparent = transparentPort(conf);
  const sources = redirectSources(parsed);
  const host = textInput(ctx, 'visible_hostname', 'OpenWrt');
  host.setAttribute('list', 'squid-hostnames');
  const log = parsed.accessLog;
  const logged = Boolean(log && log !== 'none');
  const memory = h('input', {
    className: 'form-control form-control-sm font-monospace', type: 'number', min: 1, max: 4096, value: cacheMem(conf), placeholder: '256', disabled: dis,
    onchange: e => editConf(ctx, c => setCacheMem(c, /^[1-9]\d{0,3}$/.test(e.target.value.trim()) ? e.target.value.trim() : '')),
  });

  return h('div', { className: 'vstack gap-3 squid-form' },
    h('div', { className: 'row g-3' },
      col('col-md-4', t('HTTP port'), textInput(ctx, 'http_port', '3128', { type: 'number', min: 1, max: 65535 }), t('Devices set up by hand use this port.')),
      col('col-md-4', t('Visible hostname'), host, t('Shown on error pages.')),
      col('col-md-4', t('Cache memory (MB)'), memory, t('Memory for cached pages; empty is Squid’s default of 256 MB.')),
      h('datalist', { id: 'squid-hostnames' }, [...new Set([ctx.data.hostname, 'OpenWrt'])].filter(Boolean).map(v => h('option', { value: v })))),
    h('div', { className: 'pt-3 border-top' }, h('div', { className: 'row g-3' },
      toggle('transparent', t('Transparent HTTP'), transparent != null,
        transparent
          ? t('The firewall sends port 80 from {networks} to Squid port {port}. HTTPS is not affected.', { networks: sources.join(', ') || '–', port: transparent })
          : t('Sends port 80 of the allowed networks through Squid without setting up each device. HTTPS is not affected.'),
        on => editConf(ctx, c => setTransparent(c, on, portOf(ctx))),
        halfSet && ctx.canEdit ? h('div', { className: 'mt-2 d-flex align-items-center gap-2 flex-wrap' }, h('span', { className: 'text-warning small' }, t('The firewall redirect of port 80 does not match squid.conf.')),
          button('Repair', 'arrow-clockwise', () => { ctx.draft.repair = true; ctx.touched(); ctx.rerender(); })) : null),
      toggle('access_log', t('Access log'), logged,
        logged ? t('Each request is logged: {target}. The system log is shown on the Logs page.', { target: log }) : t('Log each request to the system log, which is kept in memory.'),
        on => editConf(ctx, c => setAccessLog(c, on))))));
}

// What squid runs: squid.conf followed by the lines the init script adds from the UCI settings.
function effectiveView(data) {
  if (!data.effective) return null;
  const current = data.effective.startsWith(data.squid_conf);
  const own = current ? data.squid_conf.split('\n').length - 1 : 0;
  const value = data.effective;
  const count = value.replace(/\n$/, '').split('\n').length;
  const marks = new Map(current ? Array.from({ length: count - own }, (_, i) => [own + i + 1, 'uci']) : []);
  return h('details', {},
    h('summary', { className: 'subheader' }, t('Configuration Squid runs')),
    h('div', { className: 'form-hint my-2' }, current ? t('The marked lines come from the UCI settings.') : t('Squid is running an older squid.conf than the file on the router.')),
    codeEditor({
      id: 'squid-effective', label: t('Configuration Squid runs'), value, highlight: highlightSquid, marks,
      reason: t('Built from squid.conf and the UCI settings when Squid starts.'),
    }).node);
}

export function advancedPanel(ctx) {
  const conf = confOf(ctx);
  const parsed = parseConf(conf);
  const acls = [...parsed.acls];
  const editable = can('flab.squid', 'config_save') && ctx.canEdit;
  const editorView = codeEditor({
    id: 'squid-conf', label: 'squid.conf', value: conf, saved: confStr(ctx.data.squid_conf), highlight: highlightSquid,
    check: async content => {
      const reply = await ubus('flab.squid', 'config_check', { content });
      if (reply?.error) throw new Error(reply.error);
      return diagnostics(reply);
    },
    onInput: editable && ctx.draft ? value => { ctx.draft.squid_conf = value; ctx.touched(); } : undefined,
    reason: editable ? null : t('This login may not change it.'),
    onChecked: () => ctx.sync(),
  });
  if (editorView.input) ctx.inputs.squid_conf = editorView.input;

  return h('div', { className: 'vstack gap-3 squid-form' },
    h('div', { className: 'vstack gap-2' },
      h('div', { className: 'text-secondary' }, t('Edits are queued in the pending-changes bell. When saved, {path} is syntax-checked with squid -k parse before replacing the file and reloading Squid.', { path: ctx.data.conf_path || '/etc/squid/squid.conf' })),
      editorView.node),
    effectiveView(ctx.data),
    parsed.rules.length ? h('details', {}, h('summary', { className: 'subheader' }, t('All access rules and ACLs')),
      h('div', { className: 'vstack gap-3 mt-2' },
        table([['#'], [t('Action')], [t('Rule')]], parsed.rules.map((r, i) => h('tr', {}, h('td', { className: 'text-secondary small' }, String(i + 1)),
          h('td', {}, badge(r.action.toUpperCase(), r.action === 'allow' ? 'success' : 'danger')), h('td', { className: 'font-monospace small' }, r.text)))),
        acls.length ? table([[t('Name')], [t('Type')], [t('Value')]], acls.map(([name, a]) => h('tr', {},
          // ACL types are squid.conf keywords, so they are not translated.
          h('td', {}, mono(name)), h('td', {}, h('span', { className: 'badge bg-blue-lt' }, a.type)), h('td', { className: 'font-monospace small text-break' }, a.values.join(', '))))) : null)) : null,
    ctx.draft?.section ? subsection(t('Other UCI options'), h('div', { className: 'row g-3' },
      col('col-md-6', t('HTTP port options'), textInput(ctx, 'http_port_options'), t('Added to the UCI http_port line, for example for tproxy or ssl-bump.')),
      col('col-md-6', t('Config file'), textInput(ctx, 'config_file', '/etc/squid/squid.conf')),
      col('col-md-6', t('Coredump directory'), textInput(ctx, 'coredump_dir', '/tmp/squid')),
      col('col-md-6', t('MIME table'), textInput(ctx, 'mime_table', '/etc/squid/mime.conf')),
      col('col-md-6', t('SSL DB path'), textInput(ctx, 'ssldb', '/tmp/squid/ssldb')),
      col('col-md-6', t('SSL DB options'), textInput(ctx, 'ssldb_options', '-M 4MB')))) : null);
}
