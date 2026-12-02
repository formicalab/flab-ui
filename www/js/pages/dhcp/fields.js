// The controls of the DHCP page's options: the option tables of schema.js drawn with the shared controls of core/forms.js, for the daemon in its
// panel and for a pool, a static lease or a boot entry in its side panel (itemdrawer.js).
import { fieldRow } from '../../core/forms.js';

// Connects the control of one field to `values` (the draft's, or the copy a form works on), under the control name `id` (also used to mark
// errors). `ctx` is { canEdit, inputs, touched, redraw }: the page's, or the side panel's own.
export function controlFor(ctx, f, id, values) {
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

// Puts the fields in columns of a row: one field per column, a wide one (a text area) across the row.
export const inColumns = fields => {
  for (const f of fields) f.classList.add(...(f.classList.contains('wide') ? ['col-12'] : ['col-md-6', 'col-xl-4']));
  return fields;
};
