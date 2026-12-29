// Certificates & ACME section of System settings:
// - Discovered TLS certificates (uhttpd, ACME) with expiry badges and RSA-2048 -> ec384 recommendation hint
// - ACME global settings (account_email, debug) and cert profiles edited in a side drawer (core/drawer.js) and queued
//   into the page's unified pending-changes bell (core/editpage.js), keeping DNS API credentials write-only
// - Confirmed Renew now (/etc/init.d/acme renew) and Abort (/etc/init.d/acme abort) runtime actions.
import { h, onActivate } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { alert, badge, button, dismissAlert, mono, muted, replyText, spinner } from '../../core/ui.js';
import { openDialog } from '../../core/modal.js';
import { openDrawer } from '../../core/drawer.js';
import { profileState } from './extras-model.js';
import { appLocale } from '../../core/format.js';

const KEY_TYPES = [
  ['ec384', 'ECDSA P-384 (ec384 · recommended)'],
  ['ec256', 'ECDSA P-256 (ec256)'],
  ['rsa2048', 'RSA 2048-bit (rsa2048 · legacy)'],
  ['rsa3072', 'RSA 3072-bit (rsa3072)'],
  ['rsa4096', 'RSA 4096-bit (rsa4096)'],
];
const METHODS = [
  ['dns', 'DNS-01 (works behind firewalls & supports wildcards)'],
  ['webroot', 'Webroot (HTTP-01 via web server)'],
  ['standalone', 'Standalone (temporary HTTP listener)'],
  ['alpn', 'TLS-ALPN-01 (port 443)'],
];
const NAME_RE = /^[A-Za-z0-9_]{1,32}$/;
const DOMAIN_RE = /^(\*\.)?[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

// Survives the redraw of every poll: a running renew or abort and its outcome, and the open profile drawer.
const acmeState = { busy: false, result: null, drawer: null, active: null };
// An open profile drawer counts as busy, so that the page does not poll under it.
export const certsBusy = () => acmeState.busy || Boolean(acmeState.drawer?.isOpen());

// Days left until expiry, red when expired or within a week, amber within 30 days.
function expiryBadge(cert) {
  if (cert.expired) return badge(t('Expired'), 'danger');
  if (cert.days_left == null) return badge(t('Unknown'), '');
  const tone = cert.days_left <= 7 ? 'danger' : cert.days_left <= 30 ? 'warning' : 'success';
  return badge(tn('{n} day left', '{n} days left', cert.days_left), tone);
}

// A validity date in the browser's format.
function fmtDate(epoch) {
  if (!epoch) return '–';
  return new Date(epoch * 1000).toLocaleDateString(appLocale());
}

// Runs `renew` or `abort` of flab.certs and keeps its outcome under the ACME controls.
async function runAcmeCmd(method, label, rerender, reload) {
  acmeState.busy = true;
  acmeState.result = null;
  rerender();
  try {
    const r = await ubus('flab.certs', method, {});
    acmeState.result = {
      ok: Boolean(r?.ok),
      text: r?.output || (r?.ok ? t('{action}: done.', { action: label }) : replyText(r, t('{action} failed.', { action: label }))),
    };
    if (r?.ok) reload?.();
  } catch (e) {
    if (e instanceof AuthError) { reload?.(); return; }
    acmeState.result = { ok: false, text: e.message };
  } finally {
    acmeState.busy = false;
    rerender();
  }
}

// Confirms before starting a renewal.
function confirmRenew(rerender, reload) {
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const go = button('Renew now', 'arrow-clockwise', () => {
    dialog.close();
    runAcmeCmd('renew', t('ACME renewal'), rerender, reload);
  }, 'btn-primary');
  const dialog = openDialog({
    title: t('Renew ACME certificates?'),
    body: h('div', {},
      h('p', {}, t('Runs /etc/init.d/acme renew in the background to check and renew any certificates due for renewal.')),
      h('p', { className: 'text-secondary small mb-0' }, t('Progress and detailed results are written to the system log.'))),
    footer: [cancel, go],
    staticBackdrop: true,
  });
}

// The side editor of a certificate profile (`existing` null adds one); accepting puts it into the page's draft.
function openCertDrawer(ctx, existing, acme) {
  const isNew = !existing;
  const origKeyType = existing?.key_type ?? 'ec384';
  const nameIn = h('input', { className: 'form-control form-control-sm', value: existing?.name ?? '', disabled: !isNew, placeholder: 'my_router', spellcheck: false });
  const enCheck = h('input', { type: 'checkbox', className: 'form-check-input', checked: existing ? existing.enabled : true });
  const stagCheck = h('input', { type: 'checkbox', className: 'form-check-input', checked: existing ? existing.staging : false });
  const domainsIn = h('textarea', { className: 'form-control form-control-sm font-monospace', rows: 2, placeholder: 'router.example.com', value: (existing?.domains ?? []).join('\n'), spellcheck: false });
  const keySel = h('select', { className: 'form-select form-select-sm' },
    KEY_TYPES.map(([v, label]) => h('option', { value: v, selected: v === (existing?.key_type ?? 'ec384') }, t(label))));
  const keyWarn = h('div', {});
  const methodSel = h('select', { className: 'form-select form-select-sm' },
    METHODS.map(([v, label]) => h('option', { value: v, selected: v === (existing?.validation_method ?? 'dns') }, t(label))));
  const providers = (acme.dns_providers ?? []).map(p => (typeof p === 'string' ? { id: p, name: p, options: [] } : p));
  const provById = Object.fromEntries(providers.map(p => [p.id, p]));
  const initDns = existing?.dns ?? '';
  const initCustom = Boolean(initDns && !provById[initDns]);
  const dnsSel = h('select', { className: 'form-select form-select-sm' },
    h('option', { value: '' }, t('Select a DNS provider…')),
    ...providers.map(p => h('option', { value: p.id, selected: p.id === initDns }, p.name && p.name !== p.id ? `${p.name} (${p.id})` : p.id)),
    h('option', { value: '__custom__', selected: initCustom }, t('Other / custom provider…')));
  const dnsCustomIn = h('input', {
    className: 'form-control form-control-sm font-monospace mt-2',
    value: initCustom ? initDns : '',
    placeholder: 'dns_custom',
    hidden: !initCustom,
    spellcheck: false,
  });
  const credsHint = h('div', { className: 'text-secondary small mt-1' });
  const credsIn = h('textarea', {
    className: 'form-control form-control-sm font-monospace', rows: 2,
    placeholder: existing?.credential_names?.length ? t('Leave blank to keep existing ({names})', { names: existing.credential_names.join(', ') }) : 'CF_Token=...',
    value: (existing?.credentials ?? []).join('\n'),
    spellcheck: false,
  });
  const daysIn = h('input', { type: 'number', min: 1, max: 365, className: 'form-control form-control-sm', value: existing?.days ?? '', placeholder: '60' });
  const portIn = h('input', { type: 'number', min: 1, max: 65535, className: 'form-control form-control-sm', value: existing?.listen_port ?? '', placeholder: '80' });
  const caliasIn = h('input', { className: 'form-control form-control-sm font-monospace', value: existing?.calias ?? '', placeholder: 'challenge.example.com', spellcheck: false });
  const daliasIn = h('input', { className: 'form-control form-control-sm font-monospace', value: existing?.dalias ?? '', placeholder: 'alias.example.com', spellcheck: false });
  const dnsWaitIn = h('input', { type: 'number', min: 0, max: 600, className: 'form-control form-control-sm', value: existing?.dns_wait ?? '', placeholder: '120' });
  const serverIn = h('input', { className: 'form-control form-control-sm font-monospace', value: existing?.acme_server ?? '', placeholder: 'https://acme-v02.api.letsencrypt.org/directory', spellcheck: false });
  const errEl = h('div', { className: 'text-danger small', hidden: true });

  const dnsRow = h('div', { className: 'vstack gap-2' },
    h('div', {}, h('label', { className: 'form-label' }, t('DNS API provider')), dnsSel, dnsCustomIn),
    h('div', {}, h('label', { className: 'form-label' }, t('DNS API credentials (write-only)')), credsIn, credsHint,
      h('div', { className: 'text-secondary small mt-1' }, t('One KEY=VALUE entry per line. Stored values are never sent back to the browser; leave blank to keep existing credentials.'))));
  const portRow = h('div', {}, h('label', { className: 'form-label' }, t('Challenge listen port')), portIn);

  const currentDns = () => (dnsSel.value === '__custom__' ? dnsCustomIn.value.trim() : dnsSel.value);
  const syncDnsHint = () => {
    dnsCustomIn.hidden = dnsSel.value !== '__custom__';
    const meta = provById[dnsSel.value];
    if (meta?.options?.length) {
      credsHint.textContent = t('Expected variables for {name}: {vars}', { name: meta.name, vars: meta.options.join(', ') });
      credsHint.hidden = false;
      if (!existing?.credential_names?.length) credsIn.placeholder = `${meta.options[0]}=...`;
    } else {
      credsHint.textContent = '';
      credsHint.hidden = true;
    }
  };
  const syncVisibility = () => {
    const m = methodSel.value;
    dnsRow.hidden = m !== 'dns';
    portRow.hidden = m !== 'standalone' && m !== 'alpn';
    syncDnsHint();
    const switchedFamily = !isNew && ((origKeyType.startsWith('rsa') && keySel.value.startsWith('ec')) || (origKeyType.startsWith('ec') && keySel.value.startsWith('rsa')));
    keyWarn.replaceChildren(...(switchedFamily
      ? [alert('warning', 'exclamation-triangle', t('Key family change (RSA ⇄ ECDSA)'), t('acme.sh stores ECDSA certs under /etc/acme/<domain>_ecc separately from RSA. Remove old /etc/ssl/acme/<domain>.* symlinks before renewing so the new key type is linked.'))]
      : []));
  };
  methodSel.onchange = syncVisibility;
  keySel.onchange = syncVisibility;
  dnsSel.onchange = syncDnsHint;
  syncVisibility();

  const cancel = button('Cancel', 'x-lg', () => drawer.close(), 'btn-outline-secondary');
  const applyToDraft = button(isNew ? 'Add to the changes' : 'Update the changes', 'check2', () => {
    const name = nameIn.value.trim();
    if (!NAME_RE.test(name)) { errEl.textContent = t('Profile name must use letters, digits, and underscores (1–32 chars).'); errEl.hidden = false; return; }
    if (isNew && ctx.draft.acme.profiles[name]) { errEl.textContent = t('A profile with that name already exists.'); errEl.hidden = false; return; }
    const domains = domainsIn.value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    if (!domains.length || domains.some(d => !DOMAIN_RE.test(d))) { errEl.textContent = t('Enter one or more valid domain names (wildcards like *.example.com are allowed).'); errEl.hidden = false; return; }
    const method = methodSel.value;
    const dns = currentDns();
    if (method === 'dns' && !/^[A-Za-z0-9_-]+$/.test(dns)) { errEl.textContent = t('Choose a valid DNS API provider name (for example dns_cf).'); errEl.hidden = false; return; }
    const creds = credsIn.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (creds.some(l => !l.includes('='))) { errEl.textContent = t('Each credential line must be in KEY=VALUE format.'); errEl.hidden = false; return; }
    errEl.hidden = true;
    ctx.draft.acme.profiles[name] = {
      name,
      enabled: enCheck.checked,
      staging: stagCheck.checked,
      domains,
      key_type: keySel.value,
      validation_method: method,
      dns,
      days: daysIn.value.trim(),
      listen_port: portIn.value.trim(),
      calias: caliasIn.value.trim(),
      dalias: daliasIn.value.trim(),
      dns_wait: dnsWaitIn.value.trim(),
      acme_server: serverIn.value.trim(),
      credential_names: existing?.credential_names ?? [],
      credentials: creds,
      _new: isNew || Boolean(existing._new),
      _removed: false,
    };
    drawer.close();
    ctx.touched();
    ctx.rerender();
  }, 'btn-primary');

  acmeState.active = existing?.name ?? null;
  const drawer = openDrawer({
    guard: true,
    title: isNew ? t('Add ACME certificate profile') : t('Edit ACME profile {name}', { name: existing.name }),
    subtitle: t('Queued in pending changes until you click "Save and apply" in the top bar.'),
    icon: icon('shield-check', 20),
    body: h('div', { className: 'vstack gap-3' },
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-sm-6' }, h('label', { className: 'form-label' }, t('Profile name')), nameIn),
        h('div', { className: 'col-sm-6 d-flex flex-column justify-content-end gap-1' },
          h('label', { className: 'form-check form-switch mb-0' }, enCheck, h('span', { className: 'form-check-label' }, t('Enabled'))),
          h('label', { className: 'form-check form-switch mb-0' }, stagCheck, h('span', { className: 'form-check-label' }, t('Staging (test CA)'))))),
      h('div', {}, h('label', { className: 'form-label' }, t('Domains (one per line or space-separated)')), domainsIn),
      h('div', {}, h('label', { className: 'form-label' }, t('Key type')), keySel),
      keyWarn,
      h('div', {}, h('label', { className: 'form-label' }, t('Validation method')), methodSel),
      dnsRow,
      portRow,
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-sm-4' }, h('label', { className: 'form-label' }, t('Renew days')), daysIn),
        h('div', { className: 'col-sm-4' }, h('label', { className: 'form-label' }, t('DNS wait (s)')), dnsWaitIn),
        h('div', { className: 'col-sm-4' }, h('label', { className: 'form-label' }, t('Challenge alias')), caliasIn)),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-sm-6' }, h('label', { className: 'form-label' }, t('Domain alias')), daliasIn),
        h('div', { className: 'col-sm-6' }, h('label', { className: 'form-label' }, t('Custom ACME directory URL')), serverIn)),
      errEl),
    footer: [cancel, applyToDraft],
    onClose: () => {
      if (acmeState.drawer === drawer) {
        acmeState.drawer = null;
        acmeState.active = null;
        ctx.rerender();
      }
    },
  });
  acmeState.drawer = drawer;
  ctx.rerender();
}

// The section's body: the certificates found on the router, then the ACME account settings and certificate profiles.
export function certsPanel(ctx) {
  const info = ctx.data.certs;
  if (!info) return h('div', { className: 'text-secondary' }, t('Certificate information is not available on this router.'));

  const certs = info.certs ?? [];
  const acme = info.acme ?? { installed: false, configs: [] };
  const draft = ctx.draft.acme;
  const canRenew = acme.installed && can('flab.certs', 'renew');
  const canEditAcme = acme.installed && ctx.canEdit && Boolean(draft);

  const rows = certs.map(c => h('tr', {},
    h('td', {},
      h('div', { className: 'fw-semibold text-break' }, c.cn || c.path),
      c.sans?.length ? h('div', { className: 'text-secondary small text-break' }, c.sans.join(', ')) : null,
      h('div', { className: 'text-secondary small font-monospace text-break' }, c.path)),
    h('td', {},
      h('div', {}, c.issuer || muted('–')),
      c.self_signed ? badge(t('Self-signed'), 'warning') : null),
    h('td', {},
      c.key_info ? mono(c.key_info) : muted('–'),
      /^RSA 2048/i.test(c.key_info ?? '') ? h('div', { className: 'text-secondary small' }, t('ECDSA P-384 (ec384) recommended')) : null),
    h('td', {},
      expiryBadge(c),
      h('div', { className: 'text-secondary small mt-1' }, `${fmtDate(c.not_before)} → ${fmtDate(c.not_after)}`)),
    h('td', {}, h('div', { className: 'badge-list' }, (c.used_by ?? []).map(u => badge(u, 'info'))))));

  let acmeBlock = null;
  if (acme.installed && draft) {
    const emailIn = h('input', {
      type: 'email', className: 'form-control form-control-sm', value: draft.account_email ?? '',
      disabled: !canEditAcme || acmeState.busy, placeholder: 'admin@example.com',
      oninput: e => { draft.account_email = e.target.value; ctx.touched(); },
    });
    ctx.inputs['acme.account_email'] = emailIn;
    const dbgCheck = h('input', {
      type: 'checkbox', className: 'form-check-input', checked: Boolean(draft.debug),
      disabled: !canEditAcme || acmeState.busy,
      onchange: e => { draft.debug = e.target.checked; ctx.touched(); },
    });
    ctx.inputs['acme.debug'] = dbgCheck;

    const profiles = Object.values(draft.profiles ?? {}).sort((a, b) => a.name.localeCompare(b.name));
    acmeBlock = h('div', { className: 'vstack gap-3 pt-3 border-top' },
      h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
        h('div', { className: 'subheader mb-0' }, t('ACME automation')),
        h('div', { className: 'btn-list align-items-center' },
          canEditAcme ? button('Add certificate', 'plus-lg', () => openCertDrawer(ctx, null, acme), 'btn-outline-primary', { disabled: acmeState.busy }) : null,
          canRenew ? button(acmeState.busy ? t('Renewing…') : t('Renew now'), 'arrow-clockwise', () => confirmRenew(ctx.rerender, ctx.reload), 'btn-outline-secondary', { disabled: acmeState.busy }) : null,
          can('flab.certs', 'abort') ? button('Abort', 'power', () => runAcmeCmd('abort', t('ACME abort'), ctx.rerender, ctx.reload), 'btn-outline-danger', { disabled: acmeState.busy, title: t('Abort any running ACME certificate renewal') }) : null,
          acmeState.busy ? spinner(t('Running ACME operation')) : null)),
      h('div', { className: 'row g-2 align-items-end' },
        h('div', { className: 'col-md-5' }, h('label', { className: 'form-label' }, t('ACME account email')), emailIn),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-check form-switch mb-1' }, dbgCheck, h('span', { className: 'form-check-label' }, t('Debug logging'))))),
      acmeState.result ? dismissAlert(acmeState.result.ok ? 'success' : 'danger', h('div', { className: 'text-break' }, acmeState.result.text),
        () => { acmeState.result = null; ctx.rerender(); }, 'status') : null,
      profiles.length ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter table-hover mb-0' },
        h('thead', {}, h('tr', {},
          h('th', {}, t('Profile')),
          h('th', {}, t('Domains')),
          h('th', {}, t('Key type')),
          h('th', {}, t('Validation')),
          h('th', {}, t('State')),
          canEditAcme ? h('th', { className: 'text-end' }, '') : null)),
        h('tbody', {}, profiles.map(cfg => {
          const pState = profileState(ctx.data, ctx.draft, cfg.name);
          const openEdit = () => { if (!cfg._removed) openCertDrawer(ctx, cfg, acme); };
          const removeOrUndo = e => {
            e.stopPropagation();
            if (cfg._removed) { cfg._removed = false; }
            else if (cfg._new) { delete draft.profiles[cfg.name]; }
            else { cfg._removed = true; }
            ctx.touched();
            ctx.rerender();
          };
          const rowCls = [
            (!cfg.enabled || cfg._removed) ? 'opacity-50' : '',
            cfg._removed ? 'text-decoration-line-through' : '',
            acmeState.active === cfg.name ? 'table-active' : '',
            canEditAcme && !cfg._removed ? 'cursor-pointer' : '',
          ].filter(Boolean).join(' ');
          return h('tr', {
            className: rowCls,
            ...(canEditAcme && !cfg._removed ? { tabIndex: 0, onclick: openEdit, onkeydown: onActivate(openEdit) } : {}),
          },
          h('td', {}, mono(cfg.name),
            pState === 'new' ? [' ', badge(t('new'), 'info')] : null,
            pState === 'modified' ? [' ', badge(t('edited'), 'warning')] : null,
            pState === 'removed' ? [' ', badge(t('to be removed'), 'danger')] : null),
          h('td', { className: 'text-break small' }, cfg.domains?.join(', ') || muted('–')),
          h('td', {}, mono(cfg.key_type || 'ec256')),
          h('td', {}, mono(cfg.validation_method), cfg.dns ? [' · ', mono(cfg.dns)] : null,
            cfg.credential_names?.length ? h('div', { className: 'text-secondary small' }, t('Creds: {names}', { names: cfg.credential_names.join(', ') })) : null),
          h('td', {}, badge(cfg.enabled ? t('Enabled') : t('Disabled'), cfg.enabled ? 'success' : ''),
            cfg.staging ? [' ', badge(t('Staging'), 'warning')] : null),
          canEditAcme ? h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' },
            !cfg._removed ? button('', 'gear', e => { e.stopPropagation(); openEdit(); }, 'btn-icon btn-ghost-secondary', { title: t('Edit profile'), ariaLabel: t('Edit profile') }) : null,
            cfg._removed
              ? button(t('Undo'), 'arrow-counterclockwise', removeOrUndo)
              : button('', 'trash', removeOrUndo, 'btn-icon btn-ghost-danger', { title: t('Remove profile'), ariaLabel: t('Remove profile') }))) : null);
        })))) : null);
  }

  return h('div', { className: 'vstack gap-3' },
    !info.openssl ? alert('warning', 'exclamation-triangle', t('openssl is not installed'), t('Install openssl-util to inspect certificate details and expiry dates.')) : null,
    certs.length
      ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
        h('thead', {}, h('tr', {},
          h('th', {}, t('Certificate')),
          h('th', {}, t('Issuer')),
          h('th', {}, t('Key')),
          h('th', {}, t('Validity')),
          h('th', {}, t('Used by')))),
        h('tbody', {}, rows)))
      : h('div', { className: 'text-secondary' }, t('No TLS certificates were discovered.')),
    acmeBlock);
}
