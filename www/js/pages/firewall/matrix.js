// The zone matrix card: who may talk to whom by default (green), what only works through rules (amber) and what
// is closed. Rows are the source, columns the destination; the router itself is both a source and a destination.
// With editing on, a cell between two different zones is a switch for the forwarding from the row's zone to the column's (the zone's own side panel
// has the same switches, with the forwarding's other options left as they are). A Tabler bordered table whose cells are tinted with the
// light background colors, and a Tabler legend under the header.
import { h, onActivate } from '../../core/dom.js';
import { cardHead } from '../../core/ui.js';
import { buildMatrix, ROUTER } from './model.js';

// Label of a matrix end: the router pseudo-zone reads "Router itself".
const label = end => end === ROUTER ? 'Router itself' : end;

// Short wording per cell state; the cell uses the "partial" text as its sub-line.
const STATE_TEXT = { open: 'allowed', partial: 'only by rule', closed: 'blocked' };

// The Tabler classes that tint a cell by its state.
const STATE_CLASS = { open: 'bg-success-lt text-success-emphasis', partial: 'bg-warning-lt text-warning-emphasis', closed: 'bg-secondary-lt text-secondary' };

// What a click on a cell does, for its tooltip and for assistive technology.
const clickWords = c => `${c.policy === 'ACCEPT' ? 'Stop' : 'Allow'} forwarding from zone ${c.src} to zone ${c.dest}`;

// One matrix cell: the default policy (or the number of opening rules when only rules allow it), a note
// about rules that close part of an open path, and a tooltip listing the rules; null renders a dash. With `ctx`, a cell between two zones
// switches the forwarding, and says so when that was changed and not saved yet.
function cell(c, ctx, pending) {
  if (!c) return h('td', { className: 'text-center text-secondary' }, '–');
  const detail = [
    `${label(c.src)} › ${label(c.dest)}: policy ${c.policy}`,
    c.accepts.length ? `Allowed by: ${c.accepts.join(', ')}` : null,
    c.blocks.length ? `Blocked by: ${c.blocks.join(', ')}` : null,
  ].filter(Boolean);
  const text = c.state === 'open' ? c.policy.toLowerCase() : c.state === 'partial' ? `${c.accepts.length} rule${c.accepts.length === 1 ? '' : 's'}` : c.policy === 'BLOCKED' ? 'blocked' : c.policy.toLowerCase();
  const changed = pending[`${c.src}>${c.dest}`];
  const sub = changed ? { added: 'forwarding added, not saved', removed: 'forwarding removed, not saved', edited: 'forwarding changed, not saved' }[changed]
    : c.state === 'partial' ? STATE_TEXT.partial : c.state === 'open' && c.blocks.length ? `${c.blocks.length} rule${c.blocks.length === 1 ? '' : 's'} block part` : null;
  const switchable = ctx && c.src !== ROUTER && c.dest !== ROUTER && c.src !== c.dest;
  if (switchable) detail.push(`Click: ${clickWords(c).toLowerCase()}`);
  const td = h('td', { className: `fwm-cell fwm-${c.state} text-center ${STATE_CLASS[c.state]}${switchable ? ' fwm-click' : ''}${changed ? ' fwm-changed border border-2 border-warning' : ''}`, title: detail.join('\n') },
    h('div', { className: 'fw-bold' }, text),
    sub ? h('div', { className: 'small' }, sub) : null);
  if (switchable && ctx.canEdit) {
    td.setAttribute('role', 'button');
    td.tabIndex = 0;
    td.setAttribute('aria-label', clickWords(c));
    td.addEventListener('click', () => ctx.toggleForwarding(c.src, c.dest));
    td.addEventListener('keydown', onActivate(() => ctx.toggleForwarding(c.src, c.dest)));
  }
  return td;
}

// A legend entry of the colors above the matrix (Tabler's legend: a colored dot and the meaning).
const key = (color, text) => h('span', { className: `legend${color ? ` legend-${color}` : ''}` }, h('span', { className: 'legend-dot' }), text);

// The card: the matrix from buildMatrix (rows are sources, columns destinations) plus a color legend. `ctx` (null: read only) carries the
// edit actions.
export function matrixCard(fw, ctx = null) {
  const m = buildMatrix(fw);
  const pending = fw.forwardPending ?? {};
  const head = end => h('th', { className: `text-center${end === ROUTER ? ' fst-italic fw-normal text-secondary' : ''}` }, label(end));
  const table = h('table', { className: 'table table-bordered table-vcenter fwm mb-0' },
    h('thead', {}, h('tr', {}, h('th', {}, 'from ↓  to →'), m.ends.map(head))),
    h('tbody', {}, m.rows.map(r => h('tr', {}, h('th', { className: r.src === ROUTER ? 'fst-italic fw-normal text-secondary' : '' }, label(r.src)), r.cells.map(c => cell(c, ctx, pending))))));
  return h('div', { className: 'card' },
    cardHead({ iconName: 'shield-check', title: 'Who can reach whom', subtitle: ctx ? 'Default policy per zone pair. Click a cell between two zones to allow or stop the forwarding.' : 'Default policy per zone pair. Hover a cell for the rules.' }),
    h('div', { className: 'card-body border-bottom vstack gap-2' },
      h('div', { className: 'legend-list' },
        key('success', 'allowed by policy'), key('warning', 'blocked by policy, opened by specific rules'), key('', 'blocked')),
      h('div', { className: 'text-secondary small' }, 'A zone reaches another zone only through a forwarding, a rule or a port forward; the diagonal is traffic between interfaces of the same zone.')),
    h('div', { className: 'table-responsive' }, table));
}
