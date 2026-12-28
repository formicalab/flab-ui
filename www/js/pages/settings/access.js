// Remote access & SSH hardening section of System settings:
// - Dropbear SSH configuration (PasswordAuth, RootPasswordAuth, Port, Interface) wired into the page's unified
//   pending-changes bell (core/editpage.js) with lockout protection
// - /etc/dropbear/authorized_keys management (add/remove public keys with strength badges and lockout warnings).
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { alert, badge, button, dismissAlert, linkButton, mono, muted, replyText } from '../../core/ui.js';
import { openDialog } from '../../core/modal.js';

// One OpenSSH public key line: a supported type, the base64 key and an optional comment.
const KEY_RE = /^(ssh-ed25519|sk-ssh-ed25519@openssh\.com|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ecdsa-sha2-nistp256@openssh\.com|ssh-rsa|ssh-mldsa44-ed25519)\s+[A-Za-z0-9+/=]{32,2048}(\s+\S.*)?$/;
const STRENGTH_KIND = { good: 'success', fair: 'warning', weak: 'danger' };

// Survives the redraw of every poll: a call in progress and the outcomes of the last key save and password change.
const keyState = { busy: false, msg: null, pwMsg: null };

// Whether such a call is running; the Settings page does not poll meanwhile.
export const accessBusy = () => keyState.busy;

// Asks for a new root password (typed twice) and sets it through flab.system.
function openPasswordDialog(rerender, reload) {
  const pw1 = h('input', { type: 'password', className: 'form-control form-control-sm', autocomplete: 'new-password', placeholder: t('At least 8 characters') });
  const pw2 = h('input', { type: 'password', className: 'form-control form-control-sm', autocomplete: 'new-password', placeholder: t('Repeat new password') });
  const showChk = h('input', {
    type: 'checkbox', className: 'form-check-input',
    onchange: () => { const tp = showChk.checked ? 'text' : 'password'; pw1.type = tp; pw2.type = tp; },
  });
  const errEl = h('div', { className: 'text-danger small', hidden: true });
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const save = button('Change password', 'key', async () => {
    if (pw1.value.length < 8 || pw1.value.length > 128) { errEl.textContent = t('Password must be between 8 and 128 characters.'); errEl.hidden = false; return; }
    if (pw1.value !== pw2.value) { errEl.textContent = t('Passwords do not match.'); errEl.hidden = false; return; }
    errEl.hidden = true;
    const password = pw1.value;
    dialog.close();
    keyState.busy = true;
    keyState.pwMsg = null;
    rerender();
    try {
      const r = await ubus('flab.system', 'password_set', { password });
      if (!r?.ok) throw new Error(replyText(r, t('Could not update the root password.')));
      keyState.pwMsg = { kind: 'success', text: t('Root password updated.') };
    } catch (e) {
      if (e instanceof AuthError) { reload?.(); return; }
      keyState.pwMsg = { kind: 'danger', text: e.message };
    } finally {
      keyState.busy = false;
      rerender();
    }
  }, 'btn-primary');
  const dialog = openDialog({
    title: t('Change root password'),
    body: h('div', { className: 'vstack gap-3' },
      h('p', { className: 'text-secondary small mb-0' }, t('Updates the router root password used for SSH and flab-ui sign-in.')),
      h('div', {}, h('label', { className: 'form-label' }, t('New password')), pw1),
      h('div', {}, h('label', { className: 'form-label' }, t('Confirm password')), pw2),
      h('label', { className: 'form-check mb-0' }, showChk, h('span', { className: 'form-check-label small' }, t('Show password'))),
      errEl),
    footer: [cancel, save],
    staticBackdrop: true,
  });
}

// Replaces /etc/dropbear/authorized_keys with `lines`.
async function saveKeys(lines, rerender, reload) {
  keyState.busy = true;
  keyState.msg = null;
  rerender();
  try {
    const r = await ubus('flab.system', 'ssh_keys_save', { keys: lines });
    if (!r?.ok) throw new Error(replyText(r, t('Could not save SSH keys.')));
    keyState.msg = { kind: 'success', text: tn('{n} SSH key saved to /etc/dropbear/authorized_keys.', '{n} SSH keys saved to /etc/dropbear/authorized_keys.', r.count) };
    await reload();
  } catch (e) {
    if (e instanceof AuthError) { reload?.(); return; }
    keyState.msg = { kind: 'danger', text: e.message };
  } finally {
    keyState.busy = false;
    rerender();
  }
}

// Asks for a public key, checks its form and appends it to the `existing` ones.
function openAddKeyDialog(existing, rerender, reload) {
  const input = h('textarea', {
    className: 'form-control font-monospace small',
    rows: 4,
    placeholder: 'ssh-ed25519 AAAA... user@host',
    spellcheck: false,
  });
  const errEl = h('div', { className: 'text-danger small mt-2', hidden: true });
  const validate = () => {
    const val = input.value.trim();
    if (!val) { errEl.hidden = true; return null; }
    if (val.includes('\n') || val.includes('\r')) { errEl.textContent = t('Paste one single-line OpenSSH public key.'); errEl.hidden = false; return null; }
    if (!KEY_RE.test(val)) { errEl.textContent = t('Unsupported or malformed OpenSSH public key.'); errEl.hidden = false; return null; }
    errEl.hidden = true;
    return val;
  };
  input.oninput = validate;
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const add = button('Add key', 'plus-lg', () => {
    const valid = validate();
    if (!valid) { errEl.hidden = false; if (!errEl.textContent) errEl.textContent = t('Enter an OpenSSH public key.'); return; }
    dialog.close();
    saveKeys([...existing.map(k => k.raw), valid], rerender, reload);
  }, 'btn-primary');
  const dialog = openDialog({
    title: t('Add SSH authorized key'),
    body: h('div', {},
      h('p', { className: 'text-secondary small' }, t('Paste an OpenSSH public key line (for example ecdsa-sha2-nistp384, sk-ssh-ed25519@openssh.com, or ssh-ed25519).')),
      input,
      errEl),
    footer: [cancel, add],
    staticBackdrop: true,
  });
}

// Confirms removing a key, warning when that leaves no way to sign in by SSH.
function confirmRemoveKey(keys, idx, passwordAuthOn, rerender, reload) {
  const target = keys[idx];
  const lastKeyLockout = keys.length === 1 && !passwordAuthOn;
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const del = button('Remove key', 'trash', () => {
    dialog.close();
    saveKeys(keys.filter((_, i) => i !== idx).map(k => k.raw), rerender, reload);
  }, 'btn-danger');
  const dialog = openDialog({
    title: t('Remove SSH key?'),
    body: h('div', { className: 'vstack gap-2' },
      h('p', { className: 'mb-0' }, t('Remove {type} ({comment}) from /etc/dropbear/authorized_keys?', { type: target.type, comment: target.comment || t('no comment') })),
      lastKeyLockout ? alert('danger', 'shield-exclamation', t('Lockout risk'), t('Password authentication is disabled and this is the last authorized SSH key. Removing it will lock you out of SSH.')) : null),
    footer: [cancel, del],
    staticBackdrop: true,
  });
}

// The Dropbear controls, queued in the page's draft; warns before password sign-in is off without any key.
function dropbearCard(ctx, keys) {
  const dv = ctx.draft.dropbear;
  if (!dv) return h('div', { className: 'text-secondary' }, t('No Dropbear SSH configuration found.'));
  const dis = !ctx.canEdit;
  const portInput = h('input', {
    type: 'number', min: 1, max: 65535, className: 'form-control form-control-sm', value: String(dv.port ?? '22'), disabled: dis,
    oninput: e => { dv.port = e.target.value; ctx.touched(); },
  });
  ctx.inputs['dropbear.port'] = portInput;
  const ifaceSelect = h('select', {
    className: 'form-select form-select-sm', disabled: dis,
    onchange: e => { dv.interface = e.target.value; ctx.touched(); },
  },
  h('option', { value: '' }, t('Every interface')),
  ...(ctx.data.interfaces ?? []).map(n => h('option', { value: n, selected: n === dv.interface }, n)));
  ctx.inputs['dropbear.interface'] = ifaceSelect;
  const pwCheck = h('input', {
    type: 'checkbox', className: 'form-check-input', checked: Boolean(dv.password_auth), disabled: dis,
    onchange: e => { dv.password_auth = e.target.checked; syncWarn(); ctx.touched(); },
  });
  ctx.inputs['dropbear.password_auth'] = pwCheck;
  const rootPwCheck = h('input', {
    type: 'checkbox', className: 'form-check-input', checked: Boolean(dv.root_password_auth), disabled: dis,
    onchange: e => { dv.root_password_auth = e.target.checked; syncWarn(); ctx.touched(); },
  });
  ctx.inputs['dropbear.root_password_auth'] = rootPwCheck;
  const warnBox = h('div', {});

  const syncWarn = () => {
    const noPw = !pwCheck.checked || !rootPwCheck.checked;
    warnBox.replaceChildren(...(noPw && keys.length === 0
      ? [alert('danger', 'shield-exclamation', t('Add an SSH key first'), t('Disabling password authentication with zero authorized keys will lock out SSH access.'))]
      : []));
  };
  syncWarn();

  return h('div', { className: 'vstack gap-3' },
    h('div', { className: 'subheader mb-0' }, t('Dropbear SSH server')),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('SSH port')), portInput),
      h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Listen interface')), ifaceSelect)),
    h('div', { className: 'vstack gap-2' },
      h('label', { className: 'form-check form-switch mb-0' }, pwCheck, h('span', { className: 'form-check-label' }, t('Allow password authentication'))),
      h('label', { className: 'form-check form-switch mb-0' }, rootPwCheck, h('span', { className: 'form-check-label' }, t('Allow root password authentication')))),
    warnBox);
}

// The section's body: the SSH server, the authorized keys, the root password and a link to the web server section.
export function accessPanel(ctx) {
  const acc = ctx.data.access;
  if (!acc) return h('div', { className: 'text-secondary' }, t('Remote access configuration is not available on this router.'));
  const db = ctx.draft.dropbear ?? acc.dropbear?.[0] ?? null;
  const keys = acc.authorized_keys ?? [];
  const canEditKeys = can('flab.system', 'ssh_keys_save');

  const keysBlock = h('div', { className: 'vstack gap-2 pt-3 border-top' },
    h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
      h('div', {},
        h('div', { className: 'subheader mb-0' }, t('Authorized SSH keys')),
        h('div', { className: 'text-secondary small' }, mono('/etc/dropbear/authorized_keys'))),
      canEditKeys ? button('Add SSH key', 'plus-lg', () => openAddKeyDialog(keys, ctx.rerender, ctx.reload), 'btn-outline-primary', { disabled: keyState.busy }) : null),
    keyState.msg ? dismissAlert(keyState.msg.kind, keyState.msg.text, () => { keyState.msg = null; ctx.rerender(); }, 'status') : null,
    keys.length
      ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
        h('thead', {}, h('tr', {},
          h('th', {}, t('Type')),
          h('th', {}, t('Comment')),
          h('th', {}, t('Key')),
          canEditKeys ? h('th', { className: 'text-end' }, '') : null)),
        h('tbody', {}, keys.map((k, idx) => h('tr', {},
          h('td', {}, badge(k.type, STRENGTH_KIND[k.strength] ?? '')),
          h('td', { className: 'text-break' }, k.comment || muted(t('no comment'))),
          h('td', { className: 'font-monospace small text-secondary' }, k.key.length > 28 ? `${k.key.slice(0, 14)}…${k.key.slice(-10)}` : k.key),
          canEditKeys ? h('td', { className: 'text-end' }, button('', 'trash', () => confirmRemoveKey(keys, idx, db?.password_auth !== false, ctx.rerender, ctx.reload), 'btn-icon btn-ghost-danger', { title: t('Remove key'), ariaLabel: t('Remove key') })) : null)))))
      : h('div', { className: 'text-secondary small' }, t('No SSH public keys are installed in /etc/dropbear/authorized_keys.')));

  const canPassword = can('flab.system', 'password_set');
  const passwordBlock = canPassword ? h('div', { className: 'vstack gap-2 pt-3 border-top' },
    h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
      h('div', {},
        h('div', { className: 'subheader mb-0' }, t('Root password')),
        h('div', { className: 'text-secondary small' }, t('Change the system root password for web UI and SSH access.'))),
      button('Change root password', 'key', () => openPasswordDialog(ctx.rerender, ctx.reload), 'btn-outline-secondary', { disabled: keyState.busy })),
    keyState.pwMsg ? dismissAlert(keyState.pwMsg.kind, keyState.pwMsg.text, () => { keyState.pwMsg = null; ctx.rerender(); }, 'status') : null) : null;

  const webLink = ctx.data.uhttpd?.instances?.length ? h('div', { className: 'text-secondary small pt-3 border-top' },
    t('HTTP/HTTPS web server settings (uhttpd) are managed in the '),
    linkButton(t('Web server'), () => ctx.layout.jump('uhttpd'), {}, 'align-baseline'),
    t(' section.')) : null;

  return h('div', { className: 'vstack gap-3' },
    dropbearCard(ctx, keys),
    keysBlock,
    passwordBlock,
    webLink);
}
