// The side panel (core/drawer.js, the drawer the other editing pages use) that adds a service or edits the options of one: every option of the
// service in the groups of SERVICE_GROUPS, with the explanation of each group. The form works on a copy and validates as the user types, with the
// same rules as the page (model.js problems, for this service); "Add to the changes" puts it into the draft, and the review in the bell saves
// everything at once.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { button } from '../../core/ui.js';
import { note, warningNotes } from '../../core/forms.js';
import { t } from '../../core/i18n.js';
import { SERVICE_FIELDS, SERVICE_GROUPS } from './schema.js';
import { isShown, newServiceValues, nextId, problems, serviceList, suggestName } from './model.js';
import { controlFor } from './fields.js';

// Opens the panel for the service `id` of the draft (null: a new service). `data` is what the router reports, `getDraft()` the draft as it
// is when the panel needs it (the other services decide which names are free), `onSave({ name, values })` receives the form when the user
// accepts it, and `onClose()` runs when the panel is gone (it closes with its button, Escape, a route change or another drawer).
export function openServiceDrawer({ data, getDraft, id, canEdit, onSave, onClose }) {
  const isNew = id == null;
  const first = getDraft();
  // The id the service has in the draft; a service that does not exist yet is checked under the id it will get.
  const key = isNew ? nextId(first) : id;
  const svc = isNew ? { secrets: {}, values: {}, runtime: null, isNew: true } : serviceList(data, first).find(s => s.id === id);
  // A service that is not saved yet can still be renamed.
  const nameEditable = isNew || svc.isNew;
  const form = { name: isNew ? suggestName(data, first) : svc.name, values: structuredClone(isNew ? newServiceValues(data) : first.services[id]) };
  const inputs = {};
  let touchedOnce = false;

  const errorsBox = h('div', { className: 'set-notes vstack gap-1' });
  const save = button(isNew ? 'Add to the changes' : 'Update the changes', 'check2', () => { onSave({ name: form.name.trim(), values: form.values }); shown.close(); }, 'btn-primary');
  const cancel = button('Cancel', null, () => shown.close());

  // The draft as it would be with this form accepted, for the rules of the page to check.
  const trial = () => {
    const d = getDraft();
    const added = isNew ? [...d.added, { id: key, name: form.name }] : d.added.map(a => (a.id === id ? { ...a, name: form.name } : a));
    return { ...d, added, services: { ...d.services, [key]: form.values } };
  };

  // Checks the form: the errors block the button, and show with the marked inputs once the user has started typing; the warnings always show.
  function validate() {
    const found = problems(data, trial());
    const errors = found.errors.filter(e => e.key.startsWith(`svc:${key}:`));
    const prefix = `${form.name.trim() || t('New service')}: `;
    save.disabled = !canEdit || errors.length > 0;
    for (const el of Object.values(inputs).flat()) el?.classList.remove('is-invalid');
    errorsBox.replaceChildren(...(touchedOnce ? errors.map(e => note('bad', e.text)) : []), ...warningNotes(found.warnings.filter(w => w.startsWith(prefix))));
    if (touchedOnce) {
      for (const e of errors) {
        const el = inputs[e.key];
        (Array.isArray(el) ? el[e.index] : el)?.classList.add('is-invalid');
      }
    }
  }
  // Called after every edit: from then on the problems are shown, and the form is revalidated.
  const touched = () => { touchedOnce = true; validate(); };
  const ctx = { data, canEdit, inputs, touched, redraw: () => render() };

  // The name of a service that is not saved yet.
  function nameField() {
    const input = h('input', { className: 'form-control form-control-sm font-monospace', value: form.name, placeholder: 'myddns', spellcheck: false, autocomplete: 'off', disabled: !canEdit,
      oninput: e => { form.name = e.target.value; touched(); } });
    inputs[`svc:${key}:name`] = input;
    return h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t('Section name')), input,
      h('div', { className: 'text-secondary small mt-1' }, t('How this service is called in /etc/config/ddns, and the name of its log. Letters, digits and underscores; it cannot be changed once saved.')));
  }

  // The body for the current form: the name of a new service, then the groups of options that are shown for the values chosen so far.
  function bodyNodes() {
    for (const k of Object.keys(inputs)) delete inputs[k];
    return [
      nameEditable ? nameField() : null,
      ...SERVICE_GROUPS.map(g => {
        const fields = SERVICE_FIELDS.filter(f => f.group === g.id && isShown(f, form.values));
        if (!fields.length) return null;
        return h('section', { className: 'vstack gap-3' },
          h('div', {}, h('div', { className: 'subheader' }, t(g.title)), h('p', { className: 'text-secondary small mb-0 mt-1' }, t(g.legend))),
          ...fields.map(f => controlFor(ctx, f, `svc:${key}:${f.key}`, form.values, svc)));
      }),
    ];
  }

  // Draws the body again (a choice changed which options are shown), then checks it.
  function render() {
    shown.setBody(h('div', { className: 'vstack gap-4' }, ...bodyNodes().filter(Boolean)));
    validate();
  }

  const shown = openDrawer({
    title: isNew ? t('Add a service') : t('Settings of {name}', { name: svc.name }),
    subtitle: 'Dynamic DNS',
    icon: icon('gear', 20),
    body: h('div', {}),
    footer: [errorsBox, cancel, save],
    guard: true,
    onClose,
  });
  // The messages take a row of their own above the buttons.
  errorsBox.style.flex = '1 0 100%';
  render();
  return shown;
}
