// The controls of the network editor that the side panels and the wizard (panels.js, wizard.js) share: the control of one
// option of the schema tables, the name box of a section that is not saved yet, the ports picker of a bridge, the list of options the page has
// no control for and the state badge of an interface. They are built from an editing context (editor.js editContext) and read and write the
// draft; the values and rules are in model.js, the option tables in schema.js.
import { h, onEnter } from '../../core/dom.js';
import { badge, button, mono } from '../../core/ui.js';
import { fieldRow } from '../../core/forms.js';
import { idOf } from './schema.js';
import { aliasChoices, deviceChoices, portChoices, portOwners, setPort } from './model.js';
import { infoList } from './panelparts.js';
import { memberLine } from './bridgelive.js';
import { t } from '../../core/i18n.js';

// The option ids whose value changes which controls are shown or what they offer, so changing one redraws the form.
const REDRAWS = new Set(['proto', 'ip6assign']);

// The interface field `f` with its drop-down choices filled in from what the router reported and the texts that depend on the form's values.
export function interfaceField(ctx, s, f) {
  let g = f;
  if (f.dynamic === 'devices') {
    const choices = deviceChoices(ctx.base, ctx.draft);
    const aliases = aliasChoices(ctx.base, ctx.draft, s.id).map(n => `@${n}`);
    g = { ...f, options: [...choices.map(c => c.name), ...aliases],
      labels: { ...Object.fromEntries(choices.map(c => [c.name, `${c.name} · ${c.label}`])), ...Object.fromEntries(aliases.map(a => [a, t('{alias} · the device of the interface {name}', { alias: a, name: a.slice(1) })])) } };
  }
  if (f.secret) g = { ...g, placeholder: s.secrets?.[f.key] ? t('stored; leave empty to keep it') : t('not set') };
  return g;
}

// The device field `f` for a device entry, with the choices of a base device.
export function deviceField(ctx, d, f) {
  // A port whose driver has no EEE: the setting is shown but cannot be changed.
  if (f.key === 'eee' && ctx.live.net?.ports?.find(p => p.name === d.name.trim())?.eee === false)
    return { ...f, unsupported: true, hint: 'The driver of this port cannot change Energy-Efficient Ethernet.' };
  if (f.dynamic !== 'parents') return f;
  const choices = deviceChoices(ctx.base, ctx.draft).filter(c => c.name !== d.name.trim());
  return { ...f, options: choices.map(c => c.name), labels: Object.fromEntries(choices.map(c => [c.name, `${c.name} · ${c.label}`])) };
}

// Connects the control of one field to the draft values, under the control name `name` (also used to mark errors). `onSet` replaces the plain
// store of the value for a field whose change has side effects (the protocol of an interface).
export function controlFor(ctx, f, name, values, disabled, onSet) {
  return fieldRow(f, {
    id: name,
    get: () => values[idOf(f)],
    set: v => { onSet ? onSet(v) : (values[idOf(f)] = v); if (REDRAWS.has(idOf(f))) queueMicrotask(() => ctx.redraw()); },
    // A setting the driver does not support cannot be changed.
    disabled: !ctx.canEdit || disabled || Boolean(f.unsupported),
    touched: ctx.touched,
    redraw: ctx.redraw,
    register: (el, index) => { if (index == null) ctx.inputs[name] = el; else (ctx.inputs[name] ??= [])[index] = el; },
  });
}

// The "Section name" control of a section that is not saved yet: the name is typed once and cannot change afterwards. `suggestions` are offered
// as the names to pick from.
export function nameControl(ctx, entry, key, label, hint, placeholder, suggestions = []) {
  const listId = `ne-names-${key.replace(/\W/g, '-')}`;
  const input = h('input', { className: 'form-control form-control-sm', value: entry.name, placeholder, spellcheck: false, autocomplete: 'off', disabled: !ctx.canEdit,
    oninput: e => { entry.name = e.target.value; ctx.touched(); } });
  // `list` is a read-only property of the element, so it is set as an attribute.
  if (suggestions.length) input.setAttribute('list', listId);
  ctx.inputs[key] = input;
  return h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t(label)), input,
    suggestions.length ? h('datalist', { id: listId }, suggestions.map(s => h('option', { value: s }))) : null,
    h('div', { className: 'text-secondary small set-hint' }, hint));
}

// The options of a section that the option tables do not describe, read only. `secrets` are only reported as hidden.
export function extraOptions(raw, secrets, known, what) {
  const rows = [
    ...Object.entries(raw).filter(([k]) => !known.has(k)).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]),
    ...Object.keys(secrets ?? {}).filter(k => !known.has(k)).map(k => [k, t('hidden (a secret)')]),
  ];
  if (!rows.length) return null;
  const intro = {
    interface: t('Other options of this interface in /etc/config/network. This page has no control for them; they are kept as they are.'),
    'device section': t('Other options of this device section in /etc/config/network. This page has no control for them; they are kept as they are.'),
    'globals section': t('Other options of this globals section in /etc/config/network. This page has no control for them; they are kept as they are.'),
  }[what];
  return h('div', { className: 'ne-extra vstack gap-2 border-top pt-3' },
    h('p', { className: 'text-secondary small mb-0' }, intro),
    infoList(rows.map(([k, v]) => [mono(k), mono(v)])));
}

// The state of an interface on the router now, from netifd's dump: a badge.
export function stateBadge(live) {
  if (!live) return badge(t('not running'), '', 'netifd has no running interface of this name');
  return live.up ? badge(t('up'), 'success') : badge(live.pending ? t('pending') : t('down'), live.pending ? 'warning' : 'danger');
}

// One row of a port picker (a Tabler select group item): the checkbox, a dot for the link, the name and label, then `extra` nodes.
export function portRow({ name, label, up, checked, disabled, onchange }, ...extra) {
  const box = h('input', { className: 'form-selectgroup-input', type: 'checkbox', checked, disabled, onchange });
  return h('label', { className: `form-selectgroup-item flex-shrink-0 ne-port${checked ? ' on' : ''}` }, box,
    h('span', { className: 'form-selectgroup-label d-flex flex-wrap align-items-center gap-2 p-2' }, h('span', { className: 'form-selectgroup-check flex-shrink-0' }),
      h('span', { className: `status-dot flex-shrink-0 ${up ? 'status-green' : 'status-secondary'}` }), h('strong', {}, name), h('span', { className: 'text-secondary small' }, label), ...extra));
}

// The list a port picker's rows go in.
export const portList = rows => h('div', { className: 'form-selectgroup form-selectgroup-boxes d-flex flex-column flex-nowrap' }, rows);

// The ports picker of a bridge: a checkbox for every port the router has (and every device the bridge lists that it does not), what bridge a port
// is in now, a box to add a device by name, and a note about the Wi-Fi networks that join the bridge through the wireless config instead.
export function portsPicker(ctx, d, { onWifi = true } = {}) {
  const v = ctx.draft.devices[d.id];
  const choices = portChoices(ctx.base, ctx.draft, d.name.trim());
  const known = new Set(choices.map(c => c.name));
  const owners = portOwners(ctx.base, ctx.draft);
  const members = new Map(((ctx.live.net?.bridges ?? []).find(b => b.name === d.name)?.members ?? []).map(m => [m.name, m]));
  const wifi = [...members.values()].filter(m => m.kind === 'wifi');
  // The row of one port, with where it is now and, for a member of the running bridge, its live line.
  const row = (name, label, up, unknown) => {
    const live = members.get(name);
    const others = (owners.get(name) ?? []).filter(b => b.id !== d.id).map(b => b.name.trim() || t('another bridge'));
    return portRow({ name, label, up, checked: v.ports.some(p => p.trim() === name), disabled: !ctx.canEdit || d.removed,
      onchange: e => { setPort(ctx.base, ctx.draft, d.id, name, e.target.checked); ctx.touched(); ctx.redraw(); } },
    unknown ? badge(t('not found'), 'warning', 'The router has no device of this name at the moment') : null,
    others.length ? badge(t('in {bridges}: ticking moves it', { bridges: others.join(', ') }), 'warning', 'A port is in one bridge only: ticking it here takes it out of that bridge, and the review lists both bridges') : null,
    live ? h('div', { className: 'w-100 ps-4' }, memberLine(live)) : null);
  };
  const extra = v.ports.map(p => p.trim()).filter(p => p && !known.has(p));
  const typed = h('input', { className: 'form-control form-control-sm', placeholder: t('another device, e.g. eth0.5'), spellcheck: false, autocomplete: 'off', disabled: !ctx.canEdit,
    onkeydown: onEnter(() => addTyped()) });
  // Adds the typed device name as a port.
  const addTyped = () => {
    const name = typed.value.trim();
    if (!name) return;
    setPort(ctx.base, ctx.draft, d.id, name, true);
    ctx.touched();
    ctx.redraw();
  };
  const box = h('div', { className: 'vstack gap-3' },
    portList([...choices.map(c => row(c.name, c.label, c.up, false)), ...extra.map(n => row(n, t('device'), false, true))]),
    h('div', { className: 'set-row input-group input-group-sm' }, typed, button(t('Add'), 'plus-lg', addTyped)),
    onWifi && wifi.length ? h('div', { className: 'text-secondary small' }, t('Wi-Fi interfaces on this bridge ({names}) join through the "network" option of their Wi-Fi network (Wi-Fi radios page), not through this list.', { names: wifi.map(m => m.name).join(', ') })) : null);
  ctx.inputs[`dev:${d.id}:ports`] = box;
  // The section above the picker is titled "Ports", so the label is only there for a screen reader. A list with an error gets the message that Tabler shows
  // for a control marked `is-invalid` (the review banner has the details).
  return h('div', { className: 'set-field wide' }, h('label', { className: 'form-label visually-hidden' }, t('Ports')),
    box, h('div', { className: 'invalid-feedback' }, t('Check the ports of this bridge.')),
    h('div', { className: 'text-secondary small set-hint' }, t('The devices the bridge joins. A port can be in one bridge only: ticking a port that is in another bridge moves it. Ethernet ports of the router are listed; a VLAN device can be a port too.')));
}
