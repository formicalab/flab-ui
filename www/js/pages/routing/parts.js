// Small pieces the Routing page's cards share, in Tabler's components: the outline badge that tags a value, the badge that is a button,
// the narrow label/value list, the titled block, the progress bar, the sortable column heading and the footer that offers the rest of a long list.
import { h } from '../../core/dom.js';
import { button, sortHead as uiSortHead } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { ORIGINS } from './model.js';

const tr = v => (typeof v === 'string' ? t(v) : v);

// A translated sentence with nodes in place of its {name} placeholders. A name used twice gets a copy of its node, since a
// node can only be in one place.
export const rich = (text, parts) => {
  const used = new Set();
  return text.split(/\{(\w+)\}/).map((part, i) => {
    if (!(i % 2)) return part;
    const node = parts[part];
    if (node == null) return `{${part}}`;
    if (used.has(part)) return node.cloneNode?.(true) ?? node;
    used.add(part);
    return node;
  });
};

// A small outline badge for a value that is a detail of its row (a rule, a flag, a community). `kind` adds a text color (text-danger).
export const tag = (text, title = '', kind = '') => h('span', { className: `badge badge-outline user-select-text ${kind}`.trim(), title: title ? t(title) : '' }, tr(text));

// A badge that is a button (a filter that jumps to its source, a block of the configuration file to jump to): Tabler's soft badge in the
// color of `kind` (success, warning, danger, info; '' is neutral).
export const badgeButton = (text, title, onclick, kind = 'info') =>
  h('button', { type: 'button', className: `badge bg-${kind || 'secondary'}-lt border-0 cursor-pointer`, title: title ? t(title) : '', onclick }, tr(text));

// An in-page link: a button drawn as text that takes the user somewhere else on the page (a table, a rule, a route).
export const linkTo = (content, title, onclick, cls = '') =>
  h('button', { type: 'button', className: `btn btn-link p-0 border-0 align-baseline fw-normal text-start rt-link ${cls}`.trim(), title: title ? t(title) : '', onclick }, content);

// The badge that says where a route comes from, in the origin's color; a link when `onclick` is given.
export function originBadge(key, onclick = null, title = '') {
  const o = ORIGINS[key];
  const cls = `badge bg-${o.color}-lt${onclick ? ' border-0 cursor-pointer' : ''}`;
  return h(onclick ? 'button' : 'span', { ...(onclick ? { type: 'button', onclick } : {}), className: cls, title: title || t(o.hint) }, t(o.label));
}

// Where a set of routes comes from, as a thin stacked bar with a legend (Tabler's separated progress); `mix` is originMix().
export function originBar(mix) {
  const total = mix.reduce((n, [, count]) => n + count, 0) || 1;
  return h('div', { className: 'vstack gap-2 rt-mix' },
    h('div', { className: 'progress progress-separated' }, mix.map(([key, count]) => h('div', {
      className: `progress-bar bg-${ORIGINS[key].color}`, style: `width:${(count / total * 100).toFixed(2)}%`, title: `${t(ORIGINS[key].label)}: ${count}`,
    }))),
    h('div', { className: 'd-flex flex-wrap column-gap-3 row-gap-1 small' }, mix.map(([key, count]) => h('span', { className: 'd-inline-flex align-items-center gap-1', title: t(ORIGINS[key].hint) },
      h('span', { className: `legend bg-${ORIGINS[key].color}` }), t(ORIGINS[key].label), h('span', { className: 'text-secondary' }, String(count))))));
}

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

// A column heading that sorts the table when clicked (Tabler's `.table-sort`: double chevron when unsorted, single chevron when active). `sort` is { key, dir }.
export const sortHead = (label, key, sort, onSort) => {
  const active = sort.key === key;
  return uiSortHead(label, active ? sort.dir : 0, () => onSort({ key, dir: active ? -sort.dir : 1 }));
};

// The card footer under a list that was cut short: how much is shown and a button that draws the rest.
export const moreFooter = (text, label, onclick) => h('div', { className: 'rt-more card-footer d-flex align-items-center gap-3' },
  h('span', { className: 'text-secondary' }, tr(text)), button(label, null, onclick));
