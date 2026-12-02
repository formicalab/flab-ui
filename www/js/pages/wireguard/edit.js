// The controls that edit the WireGuard configuration, used by the side panels of drawers.js: the settings of an interface (with its write-only
// private key and the key generator), the settings of a peer (with its write-only pre-shared key), and the confirmation asked before a change that
// may cut the administrator's own tunnel. The option tables are in schema.js and the rules in model.js; the controls themselves come from
// core/forms.js, so they look and behave like the other editing pages.
import { h } from '../../core/dom.js';
import { copyButton } from '../../core/clipboard.js';
import { openDialog } from '../../core/modal.js';
import { button, datagrid, mono } from '../../core/ui.js';
import { fieldRow } from '../../core/forms.js';
import { generateKeyPair, generatePresharedKey, isKey, keySupport, publicKeyOf } from './keys.js';
import { IFACE_FIELDS, PEER_FIELDS } from './schema.js';

//#region Controls

// Connects the control of one field to the form `values`, under the control name `id` (also used to mark errors). `ctx` is the side panel's
// { canEdit, inputs, touched, redraw }.
function control(ctx, f, id, values) {
  return fieldRow(f, {
    id,
    get: () => values[f.key],
    set: v => { values[f.key] = v; },
    disabled: !ctx.canEdit,
    touched: ctx.touched,
    redraw: ctx.redraw,
    register: (el, index) => { if (index == null) ctx.inputs[id] = el; else (ctx.inputs[id] ??= [])[index] = el; },
  });
}

// The line under a key box that shows the public key of the private key typed or generated (it is worked out in the browser and
// never leaves it). Empty when the text is not a key.
function derivedKey(values) {
  const out = h('div', { className: 'wg-derived d-flex align-items-center flex-wrap gap-2 mt-2' });
  const text = values.private_key.trim();
  if (isKey(text)) {
    publicKeyOf(text).then(pub => out.replaceChildren(
      h('span', { className: 'text-secondary' }, 'The public key that goes with this private key: '), h('span', { className: 'font-monospace text-break wg-key' }, pub), copyButton(pub)))
      .catch(() => {});
  }
  return out;
}

// The key box with its "generate" button. `make()` returns the new value (async); `label` is the button text. The browser's ability to
// make keys is checked when the control is drawn: without it the button is disabled and the page says to paste a key.
function keyControl(ctx, f, id, values, stored, label, make) {
  const field = { ...f, placeholder: stored ? 'stored; leave empty to keep it' : 'not set' };
  const message = h('div', { className: 'text-secondary' });
  const generate = button(label, 'key', async () => {
    try {
      values[f.key] = await make();
      ctx.touched();
      ctx.redraw();
    } catch (e) {
      message.textContent = e.message;
    }
  }, 'btn-outline-secondary', { disabled: !ctx.canEdit });
  keySupport().then(support => {
    if (support) return;
    generate.disabled = true;
    message.textContent = 'This browser cannot make keys (it needs a secure connection and a secure random number generator), so paste a key made with wg genkey.';
  });
  return h('div', { className: 'set-field wg-keyfield' }, control(ctx, field, id, values),
    h('div', { className: 'd-flex align-items-center flex-wrap gap-2 mt-2' }, generate, message),
    f.key === 'private_key' ? derivedKey(values) : null);
}

// The options of a section that the option tables do not describe, read only: any option the page has no control for (ip6prefix, tunlink,
// metric...). A key is not among them; the plugin leaves it out.
function otherOptions(values, fields, skip = []) {
  const known = new Set([...fields.map(f => f.key), ...skip]);
  const rows = Object.entries(values).filter(([k]) => !known.has(k)).map(([k, v]) => [k, [].concat(v).join(' ')]);
  if (!rows.length) return null;
  return h('div', { className: 'wg-extra border-top pt-3' },
    h('p', { className: 'text-secondary mb-2' }, 'Other options of this section in /etc/config/network. This page has no control for them; change them in the file or on the Devices and Interfaces page.'),
    datagrid(rows.map(([k, v]) => [mono(k), mono(v)])));
}

//#endregion

//#region Interface settings

// The name control of an interface that is not saved yet. `form` is { name }.
function nameControl(ctx, id, form) {
  const input = h('input', { className: 'form-control form-control-sm', value: form.name, placeholder: 'wg0', spellcheck: false, autocomplete: 'off', disabled: !ctx.canEdit,
    oninput: e => { form.name = e.target.value; ctx.touched(); } });
  ctx.inputs[`${id}:name`] = input;
  return h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, 'Interface name'), input,
    h('div', { className: 'text-secondary set-hint' }, 'The name of the interface in /etc/config/network and of the network device. Letters, digits and underscores, at most 15; it cannot be changed once saved.'));
}

// The controls of an interface's settings, one under the other. `form` is { name?, values } (the copy the panel edits), `key` the control name of the
// interface (`if:<id>`), `item` its entry of ifaceList().
export function interfaceControls(ctx, item, form, key) {
  const stored = Boolean(item.data?.secrets.private_key);
  const privateKey = IFACE_FIELDS.find(f => f.secret);
  return [
    item.isNew ? nameControl(ctx, key, form) : null,
    keyControl(ctx, privateKey, `${key}:private_key`, form.values, stored, stored ? 'Replace with a new key' : 'Generate a key', async () => (await generateKeyPair()).privateKey),
    ...IFACE_FIELDS.filter(f => !f.secret).map(f => control(ctx, f, `${key}:${f.key}`, form.values)),
    item.data ? otherOptions(item.data.values, IFACE_FIELDS, ['proto']) : null,
  ];
}

//#endregion

//#region Peer settings

// The controls of a peer's settings, one under the other. `values` is the copy the panel edits, `id` the control name of the peer
// (`peer:<interface id>:<peer id>`), `pe` its entry of peerList() (null for a new one).
export function peerControls(ctx, pe, values, id) {
  const psk = PEER_FIELDS.find(f => f.secret);
  const stored = Boolean(pe?.p?.secrets.preshared_key);
  return [
    ...PEER_FIELDS.filter(f => !f.secret).map(f => control(ctx, f, `${id}:${f.key}`, values)),
    keyControl(ctx, psk, `${id}:preshared_key`, values, stored, stored ? 'Replace with a new key' : 'Generate a key', async () => generatePresharedKey()),
    pe?.p ? otherOptions(pe.p.values, PEER_FIELDS) : null,
  ];
}

//#endregion

//#region Confirmation

// Asks before a change that is likely to cut the administrator's own connection. `paragraphs` are the texts, `confirmLabel` the
// button that goes ahead; resolves to whether the user went ahead. Nothing is saved either way: this only decides whether the edit
// enters the form.
export function confirmDanger({ title, paragraphs, confirmLabel }) {
  return new Promise(resolve => {
    let answer = false;
    const dialog = openDialog({
      title,
      body: h('div', {}, paragraphs.map(p => h('p', {}, p))),
      footer: [
        button('Cancel', 'x-lg', () => dialog.close()),
        button(confirmLabel, 'trash', () => { answer = true; dialog.close(); }, 'btn-danger'),
      ],
      onClose: () => resolve(answer),
    });
  });
}

//#endregion
