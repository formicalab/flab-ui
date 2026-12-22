// The network boot panel of the DHCPv6 side of the DHCP page: one row per `boot6` section of /etc/config/dhcp. odhcpd gives a DHCPv6 client that asks for a
// boot file (IPv6 PXE) the address of one, by the client's architecture code. A row is edited in the side panel (drawers.js); editing happens in the draft
// (see model.js) and nothing is written until the review in the bell is saved. Tabler's card table.
import { h } from '../../core/dom.js';
import { badge, button, cardHead, mono, muted, rollbackBadge } from '../../core/ui.js';
import { rowAction, rowClass, settingsButton } from './rows.js';
import { t, tn } from '../../core/i18n.js';

// What the boot entries are for, said above the table and in the side panel of an entry.
export const BOOT_HELP = 'The boot file address odhcpd hands to DHCPv6 clients that ask for one (IPv6 PXE), for example tftp://[fd11::1]/pxe.efi. The architecture code is the one the client reports: 7 is EFI x64, 11 is EFI Arm 64. An entry without a code is used for every client that has no entry of its own.';

// The text of an architecture code.
const archWords = arch => {
  if (arch.trim() === '') return t('every client without an entry of its own');
  const text = t('architecture {arch}', { arch: +arch });
  return `${text}${+arch === 7 ? ' (EFI x64)' : +arch === 11 ? ' (EFI Arm 64)' : ''}`;
};

// One row of the table: the address and architecture, its state, the cogwheel for its options and Remove (or Undo for a row that is marked for removal).
function bootRow(ctx, row) {
  const state = row.removed ? badge(t('to be removed'), 'danger') : row.section == null ? badge(t('new'), 'info', 'not saved yet') : muted(t('saved'));
  return h('tr', { id: `dhcp-boot-${row.key}`, className: rowClass(row, ctx.active === `boot:${row.key}`) },
    h('td', { className: row.removed ? 'text-decoration-line-through' : '' }, row.values.url.trim() ? mono(row.values.url.trim()) : muted(t('no address yet'))),
    h('td', {}, archWords(row.values.arch)),
    h('td', {}, state),
    h('td', { className: 'text-end' }, h('span', { className: 'btn-list flex-nowrap justify-content-end' },
      row.removed ? null : settingsButton(() => ctx.openBoot(row.key), t('Boot entry settings'), { disabled: !ctx.canEdit }),
      rowAction(ctx, row, ctx.draft.boot6, t('Remove this entry')))));
}

// The whole panel: a card with the entries and the button that adds one.
export function bootCard(ctx) {
  const rows = ctx.draft.boot6.map(row => bootRow(ctx, row));
  const count = ctx.draft.boot6.filter(r => !r.removed).length;
  const add = button(t('Add entry'), 'plus-lg', () => ctx.openBoot(null), 'btn-outline-primary', { disabled: !ctx.canEdit });
  return h('div', { className: 'card' },
    cardHead({ iconName: 'hdd-network', title: t('Network boot (PXE)'), subtitle: tn('{n} boot file for DHCPv6 clients', '{n} boot files for DHCPv6 clients', count), end: [rollbackBadge(30), add] }),
    h('div', { className: 'card-body border-bottom text-secondary small' }, t(BOOT_HELP)),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
      h('thead', {}, h('tr', {}, [t('Boot file address'), t('For'), t('State'), ''].map(label => h('th', {}, label)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 4, className: 'text-secondary' }, t('No network boot entries.')))))));
}
