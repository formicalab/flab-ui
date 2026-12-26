// Small presentational pieces shared by the views of the Asterisk page, all made of Tabler components: status dots, chips (badges), the fact list
// (datagrid), titled blocks, tables, cards, the sections layout, the direction of a call and the "wire" between two nodes of a diagram (with
// moving packet dots while media flows).
import { h, svgEl } from '../../core/dom.js';
import { packets } from '../../core/packets.js';
import { icon } from '../../core/icons.js';
import { badge, cardHead, datagrid } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { t } from '../../core/i18n.js';
import { DIRECTION_TEXT } from './callsmodel.js';
import { state } from './state.js';

// The status-dot color of each badge kind.
const DOT = { success: 'status-green', warning: 'status-yellow', danger: 'status-red', info: 'status-azure' };

// A colored dot for a badge kind (success | warning | danger | info, anything else is grey), with the text as its tooltip.
export const dot = (kind, title = '') => h('span', { className: `status-dot ${DOT[kind] ?? 'status-secondary'} me-1`, title: title ? t(title) : '' });

// A chip: a tinted badge for a kind, an outline badge for a plain value.
export const chip = (text, kind = '', title = '') => kind ? badge(text, kind, title) : h('span', { className: 'badge badge-outline', title: title ? t(title) : '' }, typeof text === 'string' ? t(text) : text);

// A wrapping row of chips.
export const chips = (nodes, cls = '') => h('div', { className: `badge-list ${cls}`.trim() }, nodes);

// Label/value pairs as Tabler's datagrid; `width` is the least width of a column. Null rows are skipped.
export const facts = (rows, width = '12rem') => datagrid(rows, { width, padding: '1rem' });

// A titled block of a side panel.
export const block = (title, ...body) => h('div', { className: 'mb-4' }, h('div', { className: 'subheader mb-2' }, t(title)), ...body);

// A table that scrolls sideways inside its card. `heads` are labels or [label, tooltip]; `body` is the tbody (or several), `cls` adds table classes.
export const dataTable = (heads, body, cls = '') => h('div', { className: 'table-responsive' }, h('table', { className: `table table-vcenter card-table ast-table ${cls}`.trim() },
  h('thead', {}, h('tr', {}, heads.map(c => [c].flat()).map(([text, tip]) => h('th', { title: tip ? t(tip) : '' }, typeof text === 'string' ? t(text) : text)))), body));

// A card the way Tabler's cards do it: a header (an icon, the title, a line under it, buttons at the right), then the body nodes.
export const acard = (iconName, title, body, { subtitle = null, end = null, cls = '' } = {}) => h('div', { className: `card ${cls}`.trim() },
  cardHead({ iconName, title, subtitle, end }), ...[body].flat(Infinity).filter(Boolean));

// The parts of a tab as Tabler's settings layout (core/sections.js): they are listed at the left and the one picked is on show. `key` names the tab in
// `state.sec`, which keeps the choice across the redraw of every poll; `items` are { id, title, iconName, blurb, group }; `build(layout)` fills the panels
// (layout.panelOf(id, ...nodes)). `footer` is a node under the list.
export function sectioned(key, label, items, build, { current = state.sec[key], footer = null, onPick = null } = {}) {
  const layout = createSections({ prefix: `ast-${key}`, label, items, current, onPick: id => { state.sec[key] = id; onPick?.(id); }, footer });
  build(layout);
  return h('div', { className: `ast-${key}-sections` }, layout.build());
}

// Arrow and color of each call direction.
const DIRECTION_ICON = { in: 'arrow-down', out: 'arrow-up', internal: 'arrow-left-right' };
const DIRECTION_CLASS = { in: 'text-success', out: 'text-azure', internal: 'text-secondary' };

// The direction of a call: an arrow and the word, colored.
export const directionTag = dir => h('span', { className: `ast-dir ${dir} ${DIRECTION_CLASS[dir]} text-nowrap` }, icon(DIRECTION_ICON[dir]), ' ', t(DIRECTION_TEXT[dir]));

// A line between two nodes of a diagram. `live` carries packet dots both ways (media or signalling flows), `held` is a dashed amber line
// (on hold, nothing moves), else it is a plain grey one.
export const wire = (kind = '') => {
  const d = 'M0 4H100';
  const tone = kind === 'live' ? 'text-primary' : kind === 'held' ? 'text-warning' : 'text-secondary';
  return svgEl('svg', { class: `ast-wire d-block w-100 ${tone} ${kind}`.trim(), height: 8, viewBox: '0 0 100 8', preserveAspectRatio: 'none', overflow: 'visible', 'aria-hidden': 'true' },
    svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-dasharray': kind === 'held' ? '6 4' : null, 'vector-effect': 'non-scaling-stroke', opacity: kind ? 0.6 : 0.4 }),
    kind === 'live' ? packets(d, { both: true }) : null);
};
