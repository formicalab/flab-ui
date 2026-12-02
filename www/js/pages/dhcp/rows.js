// Pieces shared by the rows of the DHCP page that stand for a section of the config (static leases and network boot entries): rows of the draft that
// have a state, a cogwheel that opens the side panel and a remove or undo button. A row has `section` null until it is saved and `removed` once it is marked
// for removal (a saved row is deleted on Save, an unsaved one is simply dropped).
import { button } from '../../core/ui.js';

// The class of a row's <tr>: tinted when it is new or going to be removed, and marked while its side panel is open (`dhcp-new`, `dhcp-removed` are hooks for the tests).
export const rowClass = (row, active = false) => [row.removed ? 'dhcp-removed table-danger' : row.section == null ? 'dhcp-new table-info' : '', active ? 'table-active' : ''].filter(Boolean).join(' ');

// The cogwheel of a row: it opens the side panel of the row's options.
export const settingsButton = (onclick, label, props = {}) => button('', 'gear', onclick, 'btn-icon btn-ghost-secondary', { title: label, ariaLabel: label, ...props });

// The button of a row: Undo for a row marked for removal, otherwise a remove button (`title` says what it removes). `list` is the
// draft's array that holds the row.
export function rowAction(ctx, row, list, title) {
  if (row.removed) return button('Undo', 'arrow-counterclockwise', () => { row.removed = false; ctx.touched(); ctx.redraw(); });
  return button('', 'x-lg', () => {
    if (row.section == null) list.splice(list.indexOf(row), 1);
    else row.removed = true;
    ctx.touched();
    ctx.redraw();
  }, 'btn-icon btn-ghost-secondary', { title, ariaLabel: title, disabled: !ctx.canEdit });
}
