// Small pieces the Routing page's cards share, in Tabler's components: the subtitle of a card header, the outline badge that tags a value,
// the narrow label/value list, the sortable column heading and the footer that offers the rest of a long list.
import { h } from '../../core/dom.js';
import { button } from '../../core/ui.js';
import { t } from '../../core/i18n.js';

const tr = v => (typeof v === 'string' ? t(v) : v);

// The grey line after a card's title (counts, what the card shows); hidden on a narrow screen, where the header has no room for it.
export const subtitle = text => h('span', { className: 'card-subtitle mb-0 ms-2 d-none d-lg-inline' }, tr(text));

// A small outline badge for a value that is a detail of its row (a rule, a flag, a community). `kind` adds a text color (text-danger).
export const tag = (text, title = '', kind = '') => h('span', { className: `badge badge-outline user-select-text ${kind}`.trim(), title: title ? t(title) : '' }, tr(text));

// A badge that is a button (a filter that jumps to its source, a block of the configuration file to jump to): Tabler's soft badge in the
// color of `kind` (success, warning, danger, info; '' is neutral).
export const badgeButton = (text, title, onclick, kind = 'info') =>
  h('button', { type: 'button', className: `badge bg-${kind || 'secondary'}-lt border-0 cursor-pointer`, title: title ? t(title) : '', onclick }, tr(text));

// A narrow two-column label/value list: the label at the left, the value at the right; for the columns of a
// peer card, where a datagrid would stack every fact. `rows` are [label, node | text] (null rows are skipped).
export const facts = rows => h('dl', { className: 'row g-2 mb-0' }, rows.filter(Boolean).flatMap(([label, value]) =>
  [h('dt', { className: 'col-5 col-sm-4 col-xl-5 fw-normal text-secondary' }, tr(label)), h('dd', { className: 'col-7 col-sm-8 col-xl-7 mb-0 text-break' }, value)]));

// A titled block of a card body (a column of a peer card): the small heading in capitals (Tabler's `subheader`), then the content.
export const block = (title, ...body) => h('div', { className: 'vstack gap-2' }, h('div', { className: 'subheader' }, tr(title)), ...body);

// A thin bar of `value` out of `max` (Tabler's progress); `tone` is the color (success, warning, danger). Both numbers are clamped so a
// malformed one never reaches the style as text.
export const bar = (value, max, tone = 'success', label = 'Share') => {
  const pct = Math.min(100, Math.max(0, Number(value) / (Number(max) || 1) * 100)) || 0;
  return h('div', { className: 'progress progress-sm', role: 'progressbar', ariaLabel: tr(label), ariaValueMin: '0', ariaValueMax: '100', ariaValueNow: String(Math.round(pct)) },
    h('div', { className: `progress-bar bg-${tone}`, style: `width:${pct}%` }));
};

// A column heading that sorts the table when clicked; the active column shows an arrow for its direction. `sort` is { key, dir }.
export const sortHead = (label, key, sort, onSort) => {
  const active = sort.key === key;
  return h('th', { className: 'cursor-pointer user-select-none', title: t('Sort'), onclick: () => onSort({ key, dir: active ? -sort.dir : 1 }) },
    tr(label), active ? (sort.dir > 0 ? ' ▲' : ' ▼') : '');
};

// The card footer under a list that was cut short: how much is shown and a button that draws the rest.
export const moreFooter = (text, label, onclick) => h('div', { className: 'rt-more card-footer d-flex align-items-center gap-3' },
  h('span', { className: 'text-secondary' }, tr(text)), button(label, null, onclick));
