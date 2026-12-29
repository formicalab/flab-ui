// DOM building blocks shared by the pages that edit a config: the control for one field of a schema table, a legend,
// a note line and the review of the pending changes. Styles are in css/app.css.
// The values and rules are in core/fields.js; nothing here knows what is being edited.
import { h } from './dom.js';
import { icon } from './icons.js';
import { alert, button, closeButton, mono, muted } from './ui.js';
import { t, tn } from './i18n.js';
import { openDiff } from './diffview.js';

// The explanation at the top of a card: Tabler's secondary text under the header, divided from what follows (body size, matching docs/frontend.md).
export const legend = paragraphs => h('div', { className: 'card-body border-bottom text-secondary' }, paragraphs.map((p, i) => h('p', { className: i === paragraphs.length - 1 ? 'mb-0' : 'mb-2' }, typeof p === 'string' ? t(p) : p)));

// The icon of each note kind (the shared icon vocabulary of docs/frontend.md).
const NOTE_ICONS = { bad: 'x-circle', warn: 'exclamation-triangle', ok: 'check-circle', info: 'info-circle' };

// A note line as a Tabler alert: kind is bad | warn | ok | info. `set-note` and the kind stay as the browser tests' hooks.
export const note = (kind, text, ...extra) => {
  const variant = { bad: 'danger', warn: 'warning', ok: 'success', info: 'info' }[kind] ?? 'info';
  return alert(variant, NOTE_ICONS[kind] ?? 'info-circle', null, text, extra.filter(Boolean).length ? extra : null,
    { className: `mb-0 set-note ${kind}`, role: kind === 'bad' || kind === 'warn' ? 'alert' : 'status' });
};

// The notes for a list of warnings: one note, or ONE alert with a line per warning when there are several (a stack of wide alerts with gaps between them reads badly).
export const warningNotes = warnings => warnings.length > 1 ? [note('warn', h('div', { className: 'vstack gap-1' }, warnings.map(w => h('div', {}, t(w)))))] : warnings.map(w => note('warn', w));

// The id of the list input to focus after the next redraw (set when a row was just added).
let focusId = null;

// One row of a list field (a server, an interface): the text input and its remove button.
function listRow(f, io, list, index) {
  const input = h('input', { className: 'form-control form-control-sm', placeholder: f.placeholder ? t(f.placeholder) : '', value: list[index], disabled: io.disabled,
    spellcheck: false, autocomplete: 'off', oninput: e => { list[index] = e.target.value; io.touched(); } });
  io.register(input, index);
  const remove = button('', 'x-lg', () => { list.splice(index, 1); io.redraw(); }, 'btn-outline-secondary', { title: t('Remove'), ariaLabel: t('Remove'), disabled: io.disabled });
  return { input, node: h('div', { className: 'set-row input-group input-group-sm' }, input, remove) };
}

// The labelled control of field `f` (see core/fields.js) with its hint. `io` connects it to the draft: { id, get, set, disabled, touched,
// redraw, register(element, index?) } — register() reports the input(s) so that errors can be marked on them.
export function fieldRow(f, io) {
  // Stores an edited value in the draft and reports the edit.
  const change = value => { io.set(value); io.touched(); };
  const hint = f.hint ? h('div', { className: 'text-secondary mt-1 set-hint' }, t(f.hint)) : null;
  const placeholder = f.default != null ? t('default: {val}', { val: f.default }) : f.placeholder ? t(f.placeholder) : '';

  if (f.type === 'bool') {
    const input = h('input', { className: 'form-check-input', type: 'checkbox', checked: io.get(), disabled: io.disabled, onchange: e => change(e.target.checked) });
    io.register(input);
    return h('label', { className: 'form-check set-check' }, input, h('span', {}, t(f.label), hint));
  }

  let input;
  if (f.type === 'list') {
    const list = io.get();
    const rows = list.map((_, i) => listRow(f, io, list, i));
    const add = button(f.addLabel ?? 'Add', 'plus-lg', () => { list.push(''); focusId = io.id; io.redraw(); }, 'btn-outline-secondary', { disabled: io.disabled });
    input = h('div', {}, h('div', { className: 'set-list vstack gap-2 mb-2' }, rows.length ? rows.map(r => r.node) : muted('None.')), add);
    if (focusId === io.id) {
      focusId = null;
      requestAnimationFrame(() => rows.at(-1)?.input.focus());
    }
  } else if (f.type === 'enum') {
    // A value the router has that the documentation does not list is kept selectable, so it is not silently replaced.
    // `f.labels` ({ value: words }) gives a value a description; without it the value itself is shown.
    const current = io.get();
    // `numbered` shows the value before its words ("1: Block private addresses"), for levels that are numbers in the file.
    const labelOf = v => {
      const words = f.labels?.[v] ? t(f.labels[v]) : t(v);
      return f.numbered && words !== v ? `${v}: ${words}` : words;
    };
    const options = [['', f.blank ? t(f.blank) : (f.default != null ? t('Default ({val})', { val: labelOf(f.default) }) : t('Default'))], ...f.options.map(o => [o, labelOf(o)])];
    if (current && !f.options.includes(current)) options.push([current, current]);
    input = h('select', { className: 'form-select form-select-sm', disabled: io.disabled, onchange: e => change(e.target.value) }, options.map(([v, label]) => h('option', { value: v }, label)));
    input.value = current;
    io.register(input);
  } else if (f.type === 'text') {
    input = h('textarea', { className: 'form-control form-control-sm', rows: 3, value: io.get(), disabled: io.disabled, spellcheck: false, oninput: e => change(e.target.value) });
    io.register(input);
  } else if (f.secret) {
    // A write-only secret: masked, never filled in from the router (it is not sent to the browser), with a button that shows
    // what was typed. The placeholder says whether a value is stored (`f.placeholder`, set by the page).
    const secretInput = h('input', { className: 'form-control form-control-sm', type: 'password', placeholder: f.placeholder ? t(f.placeholder) : '', value: io.get(), disabled: io.disabled,
      spellcheck: false, autocomplete: 'new-password', oninput: e => change(e.target.value) });
    io.register(secretInput);
    const reveal = button('', 'eye', () => { const show = secretInput.type === 'password'; secretInput.type = show ? 'text' : 'password'; reveal.replaceChildren(icon(show ? 'eye-slash' : 'eye')); },
      'btn-outline-secondary', { title: t('Show or hide what you typed'), ariaLabel: t('Show or hide what you typed') });
    input = h('div', { className: 'set-row input-group input-group-sm' }, secretInput, reveal);
  } else {
    // An `int` field with `number: true` is a number input (spin buttons, the range from min and max); without it the
    // field is a text box that the model validates.
    const numeric = f.type === 'int' && f.number ? { type: 'number', step: 1, ...(f.min != null ? { min: f.min } : {}), ...(f.max != null ? { max: f.max } : {}) } : {};
    input = h('input', { className: 'form-control form-control-sm', placeholder, value: io.get(), disabled: io.disabled, spellcheck: false, autocomplete: 'off',
      ...(f.type === 'int' ? { inputMode: 'numeric' } : {}), ...numeric, oninput: e => change(e.target.value) });
    io.register(input);
  }
  return h('div', { className: `set-field${f.type === 'text' ? ' wide' : ''}` }, h('label', { className: 'form-label' }, t(f.label)), input, hint);
}

// The review of an editor's changes, in two parts. The pending edits (what changes from what to what, with Discard edits and Save and apply) are in `pending`, which
// the shell puts in the bell of its top row; the bell shows how many there are. What has to stay beside the form is in `node` (the sticky `set-bar` slot of the page
// header): the errors and warnings of the form and the outcome of the last save, hidden while there is nothing to report.
// Returns { node, render(view) }: put `node` among the page's command-bar controls and call render() after every edit, without redrawing the form (which
// would lose the focus). `node.pendingBox` holds the pending edits, and `node.pendingState` is { count, invalid } after each render, which `node` announces with a
// `flab:pending` event. `view` is
//   { changes: [{ key, label, from, to }], errors: [{ key, text }], warnings: [text], message: { kind, text } | null,
//     busy, canEdit, dirty, dismiss(), jump(key) (optional: a change or an error with a key then has a button that takes the user to what it is about) }
// `seconds` is the length of the rollback countdown the review text promises (default 30, core/uci.js APPLY_TIMEOUT_S).
export function reviewBanner({ onSave, onDiscard, seconds = 30 }) {
  const resolveSeconds = override => {
    const raw = override ?? (typeof seconds === 'function' ? seconds() : seconds);
    return Number.isFinite(raw) ? raw : 30;
  };
  const summaryNode = h('div', { className: 'set-bar-summary fw-semibold' });
  const detailsNode = h('p', { className: 'set-bar-details text-secondary small my-2' });
  const closeBell = node => node?.dispatchEvent?.(new CustomEvent('flab:bell-close', { bubbles: true }));
  const discard = button('Discard edits', 'arrow-counterclockwise', () => { closeBell(pending); return onDiscard(); }, 'btn-outline-secondary');
  const saveButton = button('Save and apply', 'check2', () => { closeBell(pending); return onSave(); }, 'btn-primary');
  const dismiss = closeButton(() => last.dismiss(), 'Dismiss');
  const outcome = h('div', {});
  const notes = h('div', { className: 'vstack gap-2' });
  const list = h('ul', { className: 'set-changes small mb-0 ps-3' });
  const blocked = h('div', { className: 'text-danger small mt-2' }, t('Fix the errors in the form first: Save is off until they are gone.'));
  // Built once, so its buttons keep their identity across renders; render() only fills it.
  const pending = h('div', { className: 'set-pending', hidden: true },
    summaryNode, detailsNode, list, blocked,
    h('div', { className: 'btn-list mt-3' }, discard, saveButton));
  // Tabler alerts in a stack; the page header puts the stack in a sticky slot, so errors and the outcome stay in sight however far the page is scrolled.
  const root = h('div', { className: 'set-bar vstack gap-2', hidden: true }, outcome, notes);
  root.pendingBox = pending;
  root.pendingState = { count: 0, invalid: false };

  // The last rendered view, for the dismiss button.
  let last = null;
  return {
    node: root,
    render(view) {
      last = view;
      const { changes, errors, warnings, message } = view;
      root.hidden = !(message || errors.length || warnings.length);
      root.classList.toggle('pending', changes.length > 0);
      root.classList.toggle('invalid', errors.length > 0);

      summaryNode.replaceChildren(changes.length ? h('b', {}, tn('{n} unsaved change', '{n} unsaved changes', changes.length)) : muted('No unsaved changes'));
      detailsNode.textContent = t('Save applies the change and checks that the router kept it. If the check fails, or the page is closed before it finishes, the router puts the previous settings back by itself within {seconds} seconds.', { seconds: resolveSeconds(view.seconds) });
      const jump = (key, text, fromBell = false) => (view.jump && key ? button(text, 'arrow-right', () => { if (fromBell) closeBell(pending); view.jump(key); }, 'btn-ghost-secondary btn-sm', { title: t('Show where this is') }) : null);
      // A change is "from → to"; an edited file instead says how much changed and offers to show it.
      list.replaceChildren(...changes.map(c => h('li', {}, h('b', {}, c.label), ': ', ...(c.summary ? [c.summary] : [mono(c.from), ' → ', mono(c.to)]), ' ',
        c.diff ? button('View changes', 'journal-text', () => { closeBell(pending); openDiff(c.diff); }, 'btn-ghost-secondary btn-sm') : null,
        jump(c.key, 'Show', true))));
      notes.replaceChildren(...errors.map(e => note('bad', e.text, jump(e.key, 'Show'))), ...warningNotes(warnings));
      pending.hidden = !changes.length;
      blocked.hidden = !errors.length;

      const outcomeNote = message ? note(message.kind, message.text) : null;
      if (outcomeNote) {
        outcomeNote.classList.add('set-outcome', 'alert-dismissible');
        if (!view.busy) outcomeNote.append(dismiss);
      }
      outcome.replaceChildren(...(outcomeNote ? [outcomeNote] : []));
      saveButton.disabled = !view.canEdit || !changes.length || errors.length > 0;
      discard.disabled = view.busy || !view.dirty;
      const state = { count: changes.length, invalid: errors.length > 0 };
      if (state.count !== root.pendingState.count || state.invalid !== root.pendingState.invalid) {
        root.pendingState = state;
        root.dispatchEvent(new CustomEvent('flab:pending'));
      }
    },
  };
}
