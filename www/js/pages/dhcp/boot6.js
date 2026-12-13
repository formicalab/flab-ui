// The network boot panel of the DHCPv6 side of the DHCP page: one row per `boot6` section of /etc/config/dhcp. odhcpd gives a DHCPv6 client that asks for a
// boot file (IPv6 PXE) the address of one, by the client's architecture code. A row is edited in the side panel (drawers.js); editing happens in the draft
// (see model.js) and nothing is written until the review in the bell is saved. Tabler's card table.
import { h } from '../../core/dom.js';
import { badge, button, cardHead, mono, muted, rollbackBadge } from '../../core/ui.js';
import { rowAction, rowClass, settingsButton } from './rows.js';

// The text of an architecture code.
const archWords = arch => (arch.trim() === '' ? 'every client without an entry of its own' : `architecture ${+arch}${+arch === 7 ? ' (EFI x64)' : +arch === 11 ? ' (EFI Arm 64)' : ''}`);

// One row of the table: the address and architecture, its state, the cogwheel for its options and Remove (or Undo for a row that is marked for removal).
function bootRow(ctx, row) {
  const state = row.removed ? badge('to be removed', 'danger') : row.section == null ? badge('new', 'info', 'not saved yet') : muted('saved');
  return h('tr', { id: `dhcp-boot-${row.key}`, className: rowClass(row, ctx.active === `boot:${row.key}`) },
    h('td', { className: row.removed ? 'text-decoration-line-through' : '' }, row.values.url.trim() ? mono(row.values.url.trim()) : muted('no address yet')),
    h('td', {}, archWords(row.values.arch)),
    h('td', {}, state),
    h('td', { className: 'text-end' }, h('span', { className: 'btn-list flex-nowrap justify-content-end' },
      row.removed ? null : settingsButton(() => ctx.openBoot(row.key), 'Boot entry settings', { disabled: !ctx.canEdit }),
      rowAction(ctx, row, ctx.draft.boot6, 'Remove this entry'))));
}

// The whole panel: a card with the entries and the button that adds one.
export function bootCard(ctx) {
  const rows = ctx.draft.boot6.map(row => bootRow(ctx, row));
  const count = ctx.draft.boot6.filter(r => !r.removed).length;
  const add = button('Add entry', 'plus-lg', () => ctx.openBoot(null), 'btn-outline-primary', { disabled: !ctx.canEdit });
  return h('div', { className: 'card' },
    cardHead({ iconName: 'hdd-network', title: 'Network boot (PXE)', subtitle: `${count} boot file${count === 1 ? '' : 's'} for DHCPv6 clients`, end: [rollbackBadge(30), add] }),
    h('div', { className: 'card-body border-bottom text-secondary small' }, 'The boot file address odhcpd hands to DHCPv6 clients that ask for one (IPv6 PXE), for example tftp://[fd11::1]/pxe.efi. The architecture code is the one the client reports: 7 is EFI x64, 11 is EFI Arm 64. An entry without a code is used for every client that has no entry of its own.'),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
      h('thead', {}, h('tr', {}, ['Boot file address', 'For', 'State', ''].map(t => h('th', {}, t)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 4, className: 'text-secondary' }, 'No network boot entries.'))))));
}
