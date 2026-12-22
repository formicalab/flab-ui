// Web server (uhttpd) section of System settings: inspects and edits /etc/config/uhttpd (instances and self-signed
// fallback certificate defaults) through the page's unified pending-changes bell (core/editpage.js).
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { badge, datagrid, linkButton, mono, muted } from '../../core/ui.js';

// Records a control under its draft key, so that errors can be marked on it, and returns it.
function register(ctx, key, el) {
  ctx.inputs[key] = el;
  return el;
}

// The listeners, TLS, paths and limits of one uhttpd instance.
function instanceBlock(ctx, uh, inst, idx) {
  const dv = ctx.draft.uhttpd.instances[inst.name];
  const dis = !ctx.canEdit;

  const textArea = (opt, placeholder) => register(ctx, `uhttpd.${inst.name}.${opt}`, h('textarea', {
    className: 'form-control form-control-sm font-monospace', rows: 2, value: dv[opt] ?? '', disabled: dis, placeholder, spellcheck: false,
    oninput: e => { dv[opt] = e.target.value; ctx.touched(); },
  }));
  const textInput = (opt, placeholder, extra = {}) => register(ctx, `uhttpd.${inst.name}.${opt}`, h('input', {
    className: 'form-control form-control-sm font-monospace', value: dv[opt] ?? '', disabled: dis, placeholder, spellcheck: false, ...extra,
    oninput: e => { dv[opt] = e.target.value; ctx.touched(); },
  }));
  const numInput = (opt, min, max) => register(ctx, `uhttpd.${inst.name}.${opt}`, h('input', {
    type: 'number', min, max, className: 'form-control form-control-sm', value: dv[opt] ?? '', disabled: dis,
    oninput: e => { dv[opt] = e.target.value; ctx.touched(); },
  }));
  const switchRow = (opt, label) => h('label', { className: 'form-check form-switch mb-0' },
    register(ctx, `uhttpd.${inst.name}.${opt}`, h('input', {
      type: 'checkbox', className: 'form-check-input', checked: Boolean(dv[opt]), disabled: dis,
      onchange: e => { dv[opt] = e.target.checked; ctx.touched(); },
    })),
    h('span', { className: 'form-check-label' }, t(label)));

  const certIn = textInput('cert', '/etc/uhttpd.crt');
  const keyIn = textInput('key', '/etc/uhttpd.key');
  const certPairs = uh.certPairs ?? [];
  const pairSel = certPairs.length ? h('select', {
    className: 'form-select form-select-sm',
    disabled: dis,
    onchange: e => {
      const pair = certPairs[Number(e.target.value)];
      if (!pair) return;
      dv.cert = pair.cert;
      dv.key = pair.key;
      certIn.value = pair.cert;
      keyIn.value = pair.key;
      ctx.touched();
    },
  },
  h('option', { value: '' }, t('Pick a discovered certificate pair…')),
  ...certPairs.map((p, i) => h('option', { value: String(i), selected: p.cert === dv.cert && p.key === dv.key }, t(p.label)))) : null;

  return h('div', { className: idx > 0 ? 'vstack gap-3 pt-4 border-top' : 'vstack gap-3' },
    h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
      h('div', {},
        h('div', { className: 'subheader mb-0' }, t('uhttpd instance · {name}', { name: inst.name })),
        h('div', { className: 'text-secondary small' }, mono(`/etc/config/uhttpd → ${inst.name}`))),
      badge(inst.values.redirect_https ? t('HTTPS redirect') : t('Plain HTTP allowed'), inst.values.redirect_https ? 'success' : 'warning')),
    h('div', { className: 'vstack gap-2' },
      h('div', { className: 'text-secondary small fw-semibold text-uppercase' }, t('Listeners & TLS')),
      h('div', { className: 'row g-3' },
        h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('HTTP listeners')), textArea('listen_http', '0.0.0.0:80\n[::]:80')),
        h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('HTTPS listeners')), textArea('listen_https', '0.0.0.0:443\n[::]:443'))),
      h('div', { className: 'd-flex flex-wrap gap-4 pt-1' },
        switchRow('redirect_https', 'Redirect HTTP to HTTPS'),
        switchRow('rfc1918_filter', 'RFC1918 filter')),
      pairSel ? h('div', { className: 'row g-2 align-items-end pt-1' },
        h('div', { className: 'col-md-8' }, h('label', { className: 'form-label' }, t('Use discovered certificate')), pairSel),
        h('div', { className: 'col-md-4 small' }, linkButton(t('Manage certificates & ACME →'), () => ctx.layout.jump('certs')))) : null,
      h('div', { className: 'row g-3' },
        h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('TLS certificate path')), certIn),
        h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, t('TLS private key path')), keyIn))),
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'text-secondary small fw-semibold text-uppercase' }, t('Paths & handlers')),
      h('div', { className: 'row g-3' },
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Document root (home)')), textInput('home', '/www')),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('ubus prefix')), textInput('ubus_prefix', '/ubus')),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('CGI prefix')), textInput('cgi_prefix', '/cgi-bin'))),
      h('div', { className: 'd-flex flex-wrap gap-4 pt-1' },
        switchRow('no_symlinks', 'Disallow symlinks outside root'),
        switchRow('no_dirlists', 'Disable directory listings'))),
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'text-secondary small fw-semibold text-uppercase' }, t('Limits & timeouts')),
      h('div', { className: 'row g-3' },
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Max concurrent requests')), numInput('max_requests', 1, 1000)),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Max connections')), numInput('max_connections', 1, 10000)),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Script timeout (s)')), numInput('script_timeout', 1, 3600)),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Network timeout (s)')), numInput('network_timeout', 1, 3600)),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('HTTP keepalive (s)')), numInput('http_keepalive', 0, 3600)),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('TCP keepalive (s)')), numInput('tcp_keepalive', 0, 3600)))));
}

// The [req] defaults uhttpd uses to generate its self-signed certificate.
function defaultsBlock(ctx) {
  const dv = ctx.draft.uhttpd.defaults;
  const dis = !ctx.canEdit;

  const sel = (opt, options) => register(ctx, `uhttpd.defaults.${opt}`, h('select', {
    className: 'form-select form-select-sm', disabled: dis,
    onchange: e => { dv[opt] = e.target.value; ctx.touched(); },
  }, options.map(([v, l]) => h('option', { value: v, selected: v === String(dv[opt] ?? '') }, t(l)))));

  const txt = (opt, extra = {}) => register(ctx, `uhttpd.defaults.${opt}`, h('input', {
    className: 'form-control form-control-sm', value: dv[opt] ?? '', disabled: dis, ...extra,
    oninput: e => { dv[opt] = e.target.value; ctx.touched(); },
  }));

  return h('div', { className: 'vstack gap-3 pt-4 border-top' },
    h('div', {},
      h('div', { className: 'subheader mb-0' }, t('Self-signed certificate defaults')),
      h('div', { className: 'text-secondary small' }, mono('/etc/config/uhttpd → defaults'))),
    h('p', { className: 'text-secondary small mb-0' }, t('Parameters used when uhttpd generates a self-signed fallback certificate (only used if the configured cert/key files are missing).')),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('Key type')), sel('key_type', [['ec', 'ECDSA (ec)'], ['rsa', 'RSA (rsa)']]) ),
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('EC curve')), sel('ec_curve', [['P-384', 'P-384 (recommended)'], ['P-256', 'P-256']]) ),
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('RSA bits')), sel('bits', [['2048', '2048-bit'], ['3072', '3072-bit'], ['4096', '4096-bit']]) ),
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('Validity (days)')), txt('days', { type: 'number', min: 1, max: 3650 })),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Common Name')), txt('commonname')),
      h('div', { className: 'col-md-2' }, h('label', { className: 'form-label' }, t('Country')), txt('country', { maxLength: 2 })),
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('State')), txt('state')),
      h('div', { className: 'col-md-3' }, h('label', { className: 'form-label' }, t('Location')), txt('location'))));
}

// The section's body: the summary of the main instance, each instance, then the certificate defaults; null without uhttpd.
export function uhttpdPanel(ctx) {
  const uh = ctx.data.uhttpd;
  if (!uh?.instances?.length || !ctx.draft.uhttpd) return null;
  const main = uh.instances[0].values;

  return h('div', { className: 'vstack gap-4' },
    datagrid([
      ['uhttpd service', [badge(uh.running ? t('Running') : t('Stopped'), uh.running ? 'success' : 'danger'), ' · ', tn('{n} instance configured', '{n} instances configured', uh.instances.length)]],
      ['HTTPS listeners', main.listen_https.length ? mono(main.listen_https.join(', ')) : muted(t('None'))],
      ['HTTP listeners', main.listen_http.length ? mono(main.listen_http.join(', ')) : muted(t('HTTP disabled'))],
      ['TLS certificate', main.cert ? mono(main.cert) : muted(t('no certificate configured'))],
    ]),
    ...uh.instances.map((inst, i) => instanceBlock(ctx, uh, inst, i)),
    uh.defaults ? defaultsBlock(ctx) : null);
}
