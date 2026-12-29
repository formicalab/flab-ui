// The side panel (core/drawer.js, the drawer the other editing pages use) that adds a static route or edits one: every option of a `route` or
// `route6` section. The form works on a copy and validates as the user types, with the same rules as the page (static-model.js problems, for this
// route); "Add to the changes" puts it into the draft, and the review in the bell saves everything at once.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { button } from '../../core/ui.js';
import { fieldRow, note, warningNotes } from '../../core/forms.js';
import { FIELDS, ROUTE_TYPES, blankValues, familyLabel, nextKey, problems, title } from './static-model.js';
import { t } from '../../core/i18n.js';

// The options in the order the form shows them: the route itself, where it goes, how it competes, and the switches.
const ORDER = ['enabled', 'target', 'interface', 'gateway', 'type', 'metric', 'table', 'source', 'mtu', 'onlink'];

// The field of the option `key` for the shared controls: the interface and the type are drop-downs.
function fieldOf(f, choices) {
  if (f.key === 'interface') return { ...f, type: 'enum', options: choices, blank: 'choose…' };
  if (f.key === 'type') return { ...f, type: 'enum', options: ROUTE_TYPES.map(([v]) => v).filter(Boolean), labels: Object.fromEntries(ROUTE_TYPES), blank: ROUTE_TYPES[0][1] };
  return { ...f, type: f.bool ? 'bool' : 'string' };
}

// Opens the panel for the route `key` of the draft (null: a new route of `family`). `data` is what the router reports, `getDraft()` the draft as it is when
// the panel needs it (the other routes decide which are duplicates), `choices` the interfaces to choose from, `onSave(values)` receives the form when the user
// accepts it, and `onClose()` runs when the panel is gone (it closes with its button, Escape, a route change or another drawer).
export function openRouteDrawer({ data, getDraft, family, key, canEdit, choices, onSave, onClose }) {
  const isNew = key == null;
  const first = getDraft();
  const row = isNew ? null : first.rows.find(r => r.key === key);
  // The key the route has in the draft; a route that does not exist yet is checked under the key it will get.
  const id = isNew ? nextKey(first) : key;
  const fam = isNew ? family : row.family;
  const form = structuredClone(isNew ? blankValues() : row.values);
  const inputs = {};
  let touchedOnce = false;

  const errorsBox = h('div', { className: 'set-notes vstack gap-1' });
  const save = button(isNew ? t('Add to the changes') : t('Update the changes'), 'check2', () => { onSave(form); shown.close(); }, 'btn-primary');
  const cancel = button(t('Cancel'), null, () => shown.close());

  // The draft as it would be with this form accepted, for the rules of the page to check.
  const trial = () => {
    const d = getDraft();
    const rows = isNew ? [...d.rows, { key: id, section: null, family: fam, removed: false, values: form }] : d.rows.map(r => (r.key === id ? { ...r, values: form } : r));
    return { ...d, rows };
  };

  // Checks the form: the errors block the button, and show with the marked inputs once the user has started typing; the warnings always show.
  function validate() {
    const found = problems(data, trial());
    const errors = found.errors.filter(e => e.key.startsWith(`route:${id}:`));
    // A new route with no target is ignored by the page's rules as an empty row, but it cannot be added.
    if (isNew && !form.target.trim()) errors.push({ key: `route:${id}:target`, text: t('{family} route: the target is required.', { family: familyLabel(fam) }) });
    const prefix = title({ family: fam, values: form });
    save.disabled = !canEdit || errors.length > 0;
    for (const el of Object.values(inputs).flat()) el?.classList.remove('is-invalid');
    errorsBox.replaceChildren(...(touchedOnce ? errors.map(e => note('bad', e.text)) : []), ...warningNotes(found.warnings.filter(w => w.startsWith(prefix))));
    if (touchedOnce) for (const e of errors) inputs[e.key]?.classList.add('is-invalid');
  }
  // Called after every edit: from then on the problems are shown, and the form is revalidated.
  const touched = () => { touchedOnce = true; validate(); };

  // The connection of one option to the form.
  const control = f => fieldRow(fieldOf(f, choices), {
    id: `route-${f.key}`, get: () => form[f.key], set: v => { form[f.key] = v; }, disabled: !canEdit, touched, redraw: () => render(),
    register: el => { inputs[`route:${id}:${f.key}`] = el; },
  });

  // Draws the body again, then checks the form.
  function render() {
    for (const k of Object.keys(inputs)) delete inputs[k];
    shown.setBody(h('div', { className: 'vstack gap-3' },
      h('p', { className: 'text-secondary small mb-0' }, t('A target without a prefix length is one host. Leave the gateway empty for a network that is directly connected to the interface. "From" limits the route to packets from one source.')),
      ...ORDER.map(k => control(FIELDS.find(f => f.key === k)))));
    validate();
  }

  const shown = openDrawer({
    title: isNew ? t('Add an {family} route', { family: familyLabel(fam) }) : title({ family: fam, values: row.values }),
    subtitle: t('Static route'),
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
