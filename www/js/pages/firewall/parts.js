// Small pieces the Firewall page shares: the verdict colors and the ACCEPT / REJECT / DROP selector, the name of a matrix end, the icon buttons of a
// table row, the clickable row, the badge that says an item has unsaved changes, the enable switch and the heading of a group of fields. Tabler's
// components only: buttons, badges, the form switch and the subheader.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { ROUTER } from './model.js';

// The verdicts a policy can take, in the order they are offered.
const VERDICTS = ['ACCEPT', 'REJECT', 'DROP'];
// Button variant of each verdict in a selector, matching the matrix: green ACCEPT, red REJECT, dark DROP.
const VERDICT_BTN = { ACCEPT: 'btn-success', REJECT: 'btn-danger', DROP: 'btn-dark' };
// Badge kind of each verdict or rule target (other targets such as SNAT or MARK are 'info').
export const VERDICT_BADGE = { ACCEPT: 'success', REJECT: 'danger', DROP: '', DNAT: 'info' };

// Name of a matrix end: the router pseudo-zone reads "Router", a zone by its name.
export const endLabel = end => (end === ROUTER ? t('Router') : end);

// A segmented ACCEPT / REJECT / DROP selector (verdicts are never translated) for a policy whose chosen verdict is `value`. With `defaultTitle`
// there is also a "Default" button for '' (inherit the global default) with that tooltip; `titles` are tooltips of the verdict buttons.
// `onPick(verdict)` runs when a button other than the chosen one is clicked.
export function verdictPicker({ label, value, defaultTitle = null, titles = {}, disabled = false, onPick }) {
  // One button of the group: highlighted and pressed when it is the chosen one.
  const choice = (val, text, variant, title) => {
    const on = value === val;
    const btn = h('button', { type: 'button', className: `btn btn-sm ${on ? variant : 'btn-outline-secondary'}${val || on ? ' fw-bold' : ''}`, title, disabled, onclick: () => { if (!on) onPick(val); } }, text);
    btn.setAttribute('aria-pressed', String(on));
    return btn;
  };
  return h('div', { className: 'btn-group w-100', role: 'group', ariaLabel: label },
    defaultTitle != null ? choice('', t('Default'), 'btn-secondary', defaultTitle) : null,
    VERDICTS.map(v => choice(v, v, VERDICT_BTN[v], titles[v] ?? '')));
}

// A small icon-only button (Tabler's `btn-icon`) with its name as the tooltip and accessible label.
export const iconButton = (name, label, onclick, disabled = false, variant = 'btn-ghost-secondary') => {
  const lbl = t(label);
  return h('button', { type: 'button', className: `btn btn-icon btn-sm ${variant}`, title: lbl, ariaLabel: lbl, disabled, onclick }, icon(name, 20));
};

// The cogwheel of a row: it opens the side panel with every option of the item.
export const settingsButton = (label, onclick, disabled = false) => iconButton('gear', label, onclick, disabled);

// A group of fields (a part of the global settings, a part of a side panel) under its own heading: a subheader, the legend, then the fields. With
// `columns` the fields are laid out in a row of columns (the wide settings panel); otherwise one under the other (the narrow side panel).
export function fieldSection({ title, legend }, fields, { columns = false } = {}) {
  if (columns) for (const f of fields) f.classList.add(...(f.classList.contains('wide') || f.classList.contains('full') ? ['col-12'] : ['col-md-6', 'col-xl-4']));
  return h('section', { className: 'vstack gap-3' },
    h('div', {}, h('div', { className: 'subheader' }, t(title)), legend ? h('p', { className: 'text-secondary small mb-0 mt-1' }, t(legend)) : null),
    columns ? h('div', { className: 'row g-3' }, fields) : fields);
}

// The class of a row's <tr> in a table of items: dimmed when disabled, struck through when it is to be removed, marked while its side panel is open.
export const rowClass = (item, active) => [item.enabled ? '' : 'opacity-50', item.removed ? 'opacity-50 text-decoration-line-through table-danger' : item.pending === 'new' ? 'table-info' : '', active ? 'table-active' : ''].filter(Boolean).join(' ');

// Makes a table row open the item's side panel when it is clicked (a click on a button, a switch or a link inside it does what that control does) or
// when Enter is pressed on it.
export function clickableRow(tr, open) {
  tr.classList.add('cursor-pointer');
  tr.tabIndex = 0;
  tr.addEventListener('click', e => { if (!e.target.closest('button, a, input, label, select')) open(); });
  tr.addEventListener('keydown', onActivate(open));
  return tr;
}

// The button that adds an item to a list, for the actions of a card's header; disabled for a login that may not write.
export const addButton = (label, onclick, canEdit) => button(label, 'plus-lg', onclick, 'btn-outline-primary', { disabled: !canEdit });

// The badge of an item that was changed in the form and not saved yet ('new', 'edited' or 'removed'); nothing for an item as the router has it.
export function pendingBadge(item) {
  if (item.removed) return badge(t('removed'), 'danger', t('Will be deleted when the changes are saved.'));
  if (item.pending === 'new') return badge(t('new'), 'info', t('Not saved yet.'));
  if (item.pending === 'edited') return badge(t('edited'), 'warning', t('Changed, not saved yet.'));
  return null;
}

// The on/off switch of an item (Tabler's form switch): `onchange(checked)` runs when it is clicked.
export const enableSwitch = (checked, label, onchange, disabled) => {
  const lbl = t(label);
  return h('label', { className: 'form-check form-switch m-0 d-inline-flex align-middle', title: lbl },
    h('input', { className: 'form-check-input', type: 'checkbox', role: 'switch', checked, disabled, ariaLabel: lbl, onchange: e => onchange(e.target.checked) }));
};
