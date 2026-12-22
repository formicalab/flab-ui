// Dialplan tab, Routing map view: endpoints on the left enter contexts in the middle, which dial endpoints on the right. Drawn as one SVG
// with fixed geometry (no measuring), so it scales with the page. A click on a context highlights its wiring. The SVG takes its colors from Tabler:
// `currentColor` with the text-* classes for lines and dots, --tblr-* variables for the fills and strokes of the boxes.
import { h } from '../../core/dom.js';
import { badge, button, healthBanner, mono } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { openEndpointDrawer } from './pjsip.js';
import { endpointKind } from './pjsipmodel.js';
import { acard, dot, facts } from './parts.js';
import { go, rerender, state, visit } from './state.js';

const NS = 'http://www.w3.org/2000/svg';
// An SVG element with attributes and children (strings become text nodes).
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids.flat(Infinity).filter(k => k != null && k !== false));
  return n;
};
// Cuts a label that would not fit its box.
const clip = (text, n) => text.length > n ? `${text.slice(0, n - 1)}…` : text;

// The text color of a dot for a badge kind (see endpointKind).
const DOT_CLASS = { success: 'text-success', warning: 'text-warning', danger: 'text-danger', info: 'text-azure' };

// Geometry: three columns of nodes of fixed width and height, a gap between rows.
const W = 980, COL = { entry: [0, 250], ctx: [365, 250], target: [730, 250] }, H = { entry: 46, ctx: 66, target: 46 }, GAP = 16;

// Places the nodes of one column from the top, then centers the column against the tallest one.
function layout(nodes, kind) {
  let y = 0;
  const placed = nodes.map(n => { const p = { ...n, x: COL[kind][0], w: COL[kind][1], y, h: H[kind] }; y += H[kind] + GAP; return p; });
  return { placed, height: Math.max(0, y - GAP) };
}

// The fill and stroke of a node's box: contexts are tinted, an unused one is dashed, the selected one has a heavy outline and a node whose endpoint does not exist is red.
function boxStyle(kind, { unused, sel, bad }) {
  const fill = kind === 'ctx' && !unused ? 'var(--tblr-info-lt)' : 'var(--tblr-bg-surface-secondary)';
  const stroke = sel ? 'var(--tblr-primary)' : bad ? 'var(--tblr-danger)' : 'var(--tblr-border-color)';
  return `fill: ${fill}; stroke: ${stroke}; stroke-width: ${sel ? 2.5 : 1}${unused || bad ? '; stroke-dasharray: 5 4' : ''}`;
}

// The routing map of `map` (dialplanmodel.buildMap) with the live endpoint data `endpoints` (Map name -> endpoint) for the side panel.
export function mapView(map, endpoints) {
  if (!map.contexts.length) return acard('signpost-split', 'Routing map', h('div', { className: 'card-body text-secondary' }, t('The dialplan has no context to draw.')));
  // Order: contexts that endpoints enter first, then the ones only reached from other contexts, then the unused ones.
  const rank = c => c.entries.length ? 0 : c.reached ? 1 : 2;
  const contexts = [...map.contexts].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const order = new Map(contexts.map((c, i) => [`ctx:${c.name}`, i]));
  const entries = [...map.entries].sort((a, b) => (order.get(`ctx:${a.context}`) ?? 99) - (order.get(`ctx:${b.context}`) ?? 99) || a.name.localeCompare(b.name));
  const firstUse = tg => Math.min(99, ...map.edges.filter(e => e.to === tg.id).map(e => order.get(e.from) ?? 99));
  const targets = [...map.targets].sort((a, b) => firstUse(a) - firstUse(b) || a.name.localeCompare(b.name));

  const L = { entry: layout(entries.map(e => ({ ...e, id: `ep:${e.name}` })), 'entry'), ctx: layout(contexts.map(c => ({ ...c, id: `ctx:${c.name}` })), 'ctx'), target: layout(targets, 'target') };
  const total = Math.max(L.entry.height, L.ctx.height, L.target.height);
  for (const col of Object.values(L)) { const off = (total - col.height) / 2; for (const n of col.placed) n.y += off; }
  const at = new Map([...L.entry.placed, ...L.ctx.placed, ...L.target.placed].map(n => [n.id, n]));
  // The endpoints sit level with the contexts they connect to (the mean of their heights), kept apart by GAP, so the map has no empty corners.
  for (const col of [L.entry, L.target]) {
    const want = n => { const ys = map.edges.filter(e => e.from === n.id || e.to === n.id).map(e => at.get(e.from === n.id ? e.to : e.from)).filter(Boolean).map(o => o.y + o.h / 2); return ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length : n.y + n.h / 2; };
    const rows = col.placed.map(n => ({ n, y: want(n) })).sort((x, y) => x.y - y.y);
    let top = 0;
    for (const { n, y } of rows) { n.y = Math.max(top, y - n.h / 2); top = n.y + n.h + GAP; }
    const over = top - GAP - total;
    if (over > 0) for (const n of col.placed) n.y -= over;
  }

  const sel = state.mapSel && at.has(`ctx:${state.mapSel}`) ? `ctx:${state.mapSel}` : null;
  const touches = id => !sel || id === sel || map.edges.some(e => (e.from === sel && e.to === id) || (e.to === sel && e.from === id));

  const svg = el('svg', { viewBox: `0 0 ${W} ${total + 8}`, class: 'ast-svg d-block w-100', style: 'min-width: 640px; height: auto', role: 'img', 'aria-label': t('Routing map: endpoints, contexts and the endpoints they dial'), 'font-size': 13 });
  // Column titles are HTML above the SVG; edges go first so nodes sit on top.
  for (const e of map.edges) {
    const a = at.get(e.from), b = at.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mx = (x1 + x2) / 2;
    const unknown = e.kind === 'dial' && b.known === false;
    const dim = sel && e.from !== sel && e.to !== sel;
    const color = unknown ? 'text-danger' : e.kind === 'enter' ? 'text-secondary' : 'text-primary';
    const path = el('path', {
      d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, class: `ast-edge ${e.kind} ${unknown ? 'bad' : ''} ${dim ? 'dim opacity-25' : 'opacity-75'} ${color}`,
      fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-width': e.kind === 'dial' ? 1.5 + Math.min(e.count, 6) * 0.4 : 1.5, ...(unknown ? { 'stroke-dasharray': '6 5' } : {}),
    });
    path.append(el('title', {}, e.kind === 'dial' ? t('{ctx} dials {target} from: {patterns}', { ctx: e.from.slice(4), target: b.name, patterns: e.patterns.join(', ') }) : t('{ep} enters {ctx}', { ep: a.name, ctx: e.to.slice(4) })));
    svg.append(path);
  }
  // One node's group: the box, its texts and, for an endpoint, the dot of its state; clicks highlight a context or open an endpoint.
  const node = (n, kind) => {
    const dim = !touches(n.id);
    const unused = kind === 'ctx' && !n.reached && map.entries.length > 0, bad = n.known === false;
    const clickable = kind === 'ctx' || endpoints.has(n.name);
    const g = el('g', { class: `ast-n ${kind} ${n.id === sel ? 'sel' : ''} ${dim ? 'dim opacity-25' : ''} ${unused ? 'unused' : ''} ${bad ? 'bad' : ''}`, transform: `translate(${n.x},${n.y})`, tabindex: 0, style: clickable ? 'cursor: pointer' : '' });
    g.append(el('rect', { width: n.w, height: n.h, rx: 10, style: boxStyle(kind, { unused, sel: n.id === sel, bad }) }));
    const text = (x, y, cls, content, weight) => el('text', { x, y, class: cls, fill: 'currentColor', ...(weight ? { 'font-weight': weight } : {}), ...(cls.includes('sub') ? { 'font-size': 11 } : {}), 'pointer-events': 'none' }, content);
    if (kind === 'ctx') {
      g.append(text(14, 24, 'nm text-body', clip(n.name, 30), 600), text(14, 42, 'sub text-secondary', `${tn('{n} extension', '{n} extensions', n.extensions)}${n.includes.length ? ` · ${t('includes {list}', { list: clip(n.includes.join(', '), 22) })}` : ''}`),
        text(14, 58, 'sub text-secondary', n.jumps.length ? t('jumps to {list}', { list: clip(n.jumps.join(', '), 28) }) : (n.dials ? tn('{n} dial step', '{n} dial steps', n.dials) : '')));
      g.addEventListener('click', () => { state.mapSel = state.mapSel === n.name ? null : n.name; rerender(); });
    } else {
      const ep = endpoints.get(n.name);
      const dotKind = ep ? endpointKind(ep) : (n.state ? endpointKind({ state: n.state, role: n.role }) : '');
      g.append(el('circle', { cx: 16, cy: n.h / 2, r: 5, class: DOT_CLASS[dotKind] ?? 'text-secondary', fill: 'currentColor' }),
        text(30, 20, 'nm text-body', clip(n.name, 28), 600),
        text(30, 36, 'sub text-secondary', kind === 'entry' ? (n.context ? t('{role} · context {ctx}', { role: t(n.role), ctx: clip(n.context, 16) }) : t('context unknown')) : (n.known === false ? t('no such endpoint') : (n.state ? t(n.state) : (n.kind === 'dynamic' ? t('resolved when the call is placed') : ' ')))));
      if (ep) g.addEventListener('click', () => openEndpointDrawer(ep));
    }
    g.append(el('title', {}, kind === 'ctx' ? t('Context {name}', { name: n.name }) : n.name));
    return g;
  };
  for (const n of L.entry.placed) svg.append(node(n, 'entry'));
  for (const n of L.ctx.placed) svg.append(node(n, 'ctx'));
  for (const n of L.target.placed) svg.append(node(n, 'target'));

  const selected = sel ? map.contexts.find(c => `ctx:${c.name}` === sel) : null;
  const detail = selected ? h('div', { className: 'card-body border-top' },
    facts([
      ['Context', mono(selected.name)],
      ['Entered by', selected.entries.length ? selected.entries.map(n => mono(n)).flatMap((n, i) => i ? [', ', n] : [n]) : t('no endpoint')],
      ['Calls', map.edges.filter(e => e.from === sel && e.kind === 'dial').map(e => `${at.get(e.to)?.name} (${e.patterns.slice(0, 4).join(', ')}${e.patterns.length > 4 ? ', …' : ''})`).join(' · ') || t('nothing')],
      ['Includes / jumps to', [...selected.includes, ...selected.jumps].join(', ') || t('nothing')],
    ], '16rem'),
    button('Open this context', 'diagram-3', () => visit(() => { state.ctx = selected.name; state.ext = null; state.hl = null; go('dialplan'); }), 'btn-outline-primary mt-3')) : null;

  const legend = h('div', { className: 'card-body border-top text-secondary' }, t('Click a context to highlight its wiring.'), ' ',
    dot('success'), ' ', t('available'), ' ', dot('warning'), ' ', t('phone offline'), ' ', dot('danger'), ' ', t('trunk down'), ' ',
    badge('dashed red', 'danger'), ' ', t('dials an endpoint that does not exist. Line width grows with the number of dial steps.'));
  const titles = h('div', { className: 'row g-0 subheader mb-2' }, h('span', { className: 'col-4' }, t('Endpoints (where calls enter)')), h('span', { className: 'col-4 text-center' }, t('Contexts')), h('span', { className: 'col-4 text-end' }, t('Dialed endpoints')));
  return [
    healthBanner(map.findings, 'The dialplan and the endpoints fit together.'),
    acard('signpost-split', 'Routing map', [h('div', { className: 'card-body overflow-auto' }, h('div', { className: 'mx-auto', style: 'min-width: 640px; max-width: 980px' }, titles, svg)), legend, detail]),
  ];
}
