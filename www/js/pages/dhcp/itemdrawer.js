// The side panel (core/drawer.js, the drawer the other editing pages use) that adds or edits one item of the DHCP page: an interface pool, a static lease or a
// network boot entry. The form works on a copy and validates as the user types, with the same rules as the page (model.js problems, run on the
// draft as it would be with the form accepted); "Add to the changes" puts it into the draft, and the review in the bell saves everything at once.
//
//   openItemDrawer({ data, canEdit, title, subtitle, isNew, keyPrefix, trial, warnPrefix, blank, build, onSave, onClose })
//     trial()       the draft with the form applied, for problems()
//     keyPrefix     the start of the control names of this item in problems() (`pool:lan:`, `host:h3:`)
//     warnPrefix()  the start of the warnings that are about this item (they can change with the values)
//     blank()       true while the form is an empty new row, which problems() ignores: it cannot be accepted
//     build(ctx)    the nodes of the body; `ctx` is { data, canEdit, inputs, touched, redraw } and registers the controls under their problem names
//     onSave()      accepts the form (the caller has the values); onClose() runs when the drawer is gone
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { button } from '../../core/ui.js';
import { note, warningNotes } from '../../core/forms.js';
import { problems } from './model.js';
import { t } from '../../core/i18n.js';

// Opens the panel (see above) and returns the drawer's handle.
export function openItemDrawer({ data, canEdit, title, subtitle, isNew, keyPrefix, trial, warnPrefix, blank = () => false, build, onSave, onClose }) {
  const inputs = {};
  let touchedOnce = false;

  const errorsBox = h('div', { className: 'set-notes vstack gap-1' });
  const save = button(isNew ? t('Add to the changes') : t('Update the changes'), 'check2', () => { onSave(); shown.close(); }, 'btn-primary');
  const cancel = button(t('Cancel'), null, () => shown.close());

  // Checks the form: the errors block the button, and show with the marked inputs once the user has started typing; the warnings always show.
  function validate() {
    const found = problems(data, trial());
    // An error that names this item as the other party (`also`: two leases with one address) belongs to this form too.
    const errors = found.errors.filter(e => e.key.startsWith(keyPrefix) || e.also?.startsWith(keyPrefix));
    const prefix = warnPrefix();
    save.disabled = !canEdit || errors.length > 0 || blank();
    for (const el of Object.values(inputs).flat()) el?.classList.remove('is-invalid');
    errorsBox.replaceChildren(...(touchedOnce ? errors.map(e => note('bad', e.text)) : []), ...warningNotes(found.warnings.filter(w => w.startsWith(prefix))));
    if (touchedOnce) {
      for (const e of errors) {
        const el = inputs[e.key.startsWith(keyPrefix) ? e.key : e.also];
        (Array.isArray(el) ? el[e.index] : el)?.classList.add('is-invalid');
      }
    }
  }
  // Called after every edit: from then on the problems are shown, and the form is revalidated.
  const touched = () => { touchedOnce = true; validate(); };
  const ctx = { data, canEdit, inputs, touched, redraw: () => render() };

  // Draws the body again (a list changed its rows, a choice changed which options are shown), then checks it.
  function render() {
    for (const k of Object.keys(inputs)) delete inputs[k];
    shown.setBody(h('div', { className: 'vstack gap-4' }, ...build(ctx).flat(Infinity).filter(Boolean)));
    validate();
  }

  const shown = openDrawer({ title, subtitle, icon: icon('gear', 20), body: h('div', {}), footer: [errorsBox, cancel, save], guard: true, onClose });
  // The messages take a row of their own above the buttons.
  errorsBox.style.flex = '1 0 100%';
  render();
  return shown;
}
