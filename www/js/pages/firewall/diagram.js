// Interactive Router-in-the-Middle visual diagram for the Firewall page.
// Places the Router in the center and each enabled zone around it with its member interfaces. Clicking a zone
// focuses its flows (Input into Router, Output out of Router, Intra-zone self-loop, and Inter-zone links to other
// zones); dragging any box lets the user adjust positions manually; clicking any arrow or intra-zone pill opens
// the Path Inspector drawer for that exact src -> dest path.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { saveFile } from '../../core/download.js';
import { fmtNum } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { packets } from '../../core/packets.js';
import { buildMatrix, isFromDefault, ROUTER } from './model.js';
import { endLabel } from './parts.js';
import { testPacket } from './probe.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// An SVG element with attributes (null ones are left out) and children (strings become text nodes).
const svgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

// The 1x1 canvas context toSvgColor() reads colours back from, created on first use.
let colorProbeCtx = null;
// Converts any CSS color (rgb/rgba/color-mix/oklab/etc.) into SVG 1.1-safe `{ hex, alpha }` using a 1x1 canvas,
// so PowerPoint, Office, Inkscape, and browsers all render it identically without CSS Color 4 or `currentColor`.
function toSvgColor(cssColor) {
  if (!cssColor || cssColor === 'none' || cssColor === 'transparent') return null;
  if (!colorProbeCtx) {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    colorProbeCtx = c.getContext('2d', { willReadFrequently: true });
  }
  colorProbeCtx.clearRect(0, 0, 1, 1);
  colorProbeCtx.fillStyle = '#000000';
  colorProbeCtx.fillStyle = cssColor;
  colorProbeCtx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = colorProbeCtx.getImageData(0, 0, 1, 1).data;
  if (a === 0) return null;
  const hex = `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
  return { hex, alpha: a < 255 ? +(a / 255).toFixed(3) : 1 };
}

// Serializes the live SVG into a self-contained SVG 1.1 string (plain hex fill/stroke attributes, no CSS vars,
// no `currentColor`, inlined router icon) so it opens cleanly in PowerPoint, Illustrator, Inkscape, and browsers.
function standaloneSvg(svg, W, H) {
  const rootStyle = getComputedStyle(document.documentElement);
  const bgProbe = toSvgColor(getComputedStyle(svg.closest('.card') ?? document.body).backgroundColor) ?? { hex: '#ffffff', alpha: 1 };
  const font = (rootStyle.getPropertyValue('--tblr-font-sans-serif').trim() || 'Arial, sans-serif').replace(/"/g, "'");

  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('width', String(W));
  clone.setAttribute('height', String(H));
  clone.removeAttribute('class');
  clone.removeAttribute('style');
  clone.setAttribute('font-family', font);

  // Copy browser-resolved fill/stroke as plain SVG 1.1 hex attributes and strip invisible hit-target paths.
  const origNodes = [svg, ...svg.querySelectorAll('*')];
  const cloneNodes = [clone, ...clone.querySelectorAll('*')];
  const toRemove = [];
  for (let i = 1; i < origNodes.length; i++) {
    const o = origNodes[i], c = cloneNodes[i];
    if (c.getAttribute('stroke') === 'transparent' || c.classList?.contains('fl-packets')) { toRemove.push(c); continue; }
    const tag = o.tagName.toLowerCase();
    const cs = getComputedStyle(o);
    if (['path', 'rect', 'circle', 'polygon', 'line', 'text'].includes(tag)) {
      const fillAttr = o.getAttribute('fill');
      const fill = fillAttr === 'none' ? null : toSvgColor(cs.fill);
      if (fill) {
        c.setAttribute('fill', fill.hex);
        if (fill.alpha < 1) c.setAttribute('fill-opacity', String(fill.alpha));
      } else {
        c.setAttribute('fill', 'none');
      }
      const strokeAttr = o.getAttribute('stroke');
      const stroke = strokeAttr === 'none' ? null : toSvgColor(cs.stroke);
      if (stroke) {
        c.setAttribute('stroke', stroke.hex);
        if (stroke.alpha < 1) c.setAttribute('stroke-opacity', String(stroke.alpha));
      } else if (strokeAttr) {
        c.setAttribute('stroke', 'none');
      }
      if (tag === 'text') c.setAttribute('font-family', font);
    }
    c.removeAttribute('class');
    c.removeAttribute('style');
  }
  for (const el of toRemove) el.remove();

  // Inline the Tabler `router` icon paths with resolved primary stroke color.
  const primaryCol = toSvgColor(getComputedStyle(svg.querySelector('use')?.parentNode ?? svg).color)?.hex ?? '#066fd1';
  for (const use of clone.querySelectorAll('use')) {
    const parent = use.parentNode;
    use.remove();
    parent.setAttribute('stroke', primaryCol);
    parent.setAttribute('fill', 'none');
    for (const d of [
      'M3 13m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z',
      'M17 17l0 .01', 'M13 17l0 .01', 'M15 13l0 -2',
      'M11.75 8.75a4 4 0 0 1 6.5 0', 'M8.5 6.5a8 8 0 0 1 13 0',
    ]) parent.append(svgEl('path', { d, fill: 'none', stroke: primaryCol }));
  }

  clone.insertBefore(svgEl('rect', { x: 0, y: 0, width: W, height: H, fill: bgProbe.hex }), clone.firstChild);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

// Exports the diagram as a 2x retina PNG via an offscreen canvas (uses a data: URI to comply with CSP img-src 'self' data:).
function exportPng(svg, W, H, filename) {
  const xml = standaloneSvg(svg, W, H);
  const img = new Image();
  img.onload = () => {
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx2d = canvas.getContext('2d');
    ctx2d.scale(scale, scale);
    ctx2d.drawImage(img, 0, 0, W, H);
    canvas.toBlob(async blob => {
      if (!blob) return;
      saveFile(filename, [new Uint8Array(await blob.arrayBuffer())], 'image/png');
    }, 'image/png');
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
}

// User-dragged box positions, custom spline bends (`src>dest -> { dx, dy }`), and zoom level persisted in localStorage.
const LAYOUT_KEY = 'flab-fw-diagram';
const draggedPos = new Map();
const draggedCurves = new Map();
let zoomLevel = 1;

// Reads the user's saved box positions, bends and zoom (ignored when corrupt).
function loadLayout() {
  try {
    const raw = globalThis.localStorage?.getItem?.(LAYOUT_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.pos && typeof saved.pos === 'object') {
      for (const [k, v] of Object.entries(saved.pos))
        if (Number.isFinite(v?.x) && Number.isFinite(v?.y)) draggedPos.set(k, { x: v.x, y: v.y });
    }
    if (saved?.curves && typeof saved.curves === 'object') {
      for (const [k, v] of Object.entries(saved.curves))
        if (Number.isFinite(v?.dx) && Number.isFinite(v?.dy)) draggedCurves.set(k, { dx: v.dx, dy: v.dy });
    }
    if (Number.isFinite(saved?.zoom) && saved.zoom >= 0.75 && saved.zoom <= 1.75) zoomLevel = saved.zoom;
  } catch { /* ignore corrupt or unavailable storage */ }
}
// Saves the layout, or forgets the entry when everything is at its default.
function saveLayout() {
  try {
    if (!draggedPos.size && !draggedCurves.size && zoomLevel === 1) {
      globalThis.localStorage?.removeItem?.(LAYOUT_KEY);
    } else {
      globalThis.localStorage?.setItem?.(LAYOUT_KEY, JSON.stringify({
        pos: Object.fromEntries(draggedPos),
        curves: Object.fromEntries(draggedCurves),
        zoom: zoomLevel,
      }));
    }
  } catch { /* storage unavailable */ }
}
loadLayout();

// Color classes for each cell state/verdict, matching the matrix (all theme-aware via Tabler CSS variables).
const strokeClass = c => {
  if (c.state === 'open') return 'text-success';
  if (c.state === 'partial') return 'text-warning';
  return c.policy === 'DROP' ? 'text-body' : 'text-danger';
};

// Computes radial coordinates for N zones placed evenly around the center Router (cx, cy),
// ordered to minimize inter-zone edge crossings and keep communicating zones adjacent.
function optimizeZoneOrder(zones, cellOf) {
  const n = zones.length;
  if (n <= 3) return zones;
  // Pair weight: active/partial flows weigh heavily so communicating zones sit adjacent on the perimeter.
  const weight = (a, b) => {
    let w = 0;
    for (const [s, d] of [[a, b], [b, a]]) {
      const c = cellOf(s.name, d.name);
      if (!c) continue;
      w += c.state === 'open' ? 3 : c.state === 'partial' ? 2 : 0.25;
    }
    return w;
  };
  const W = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : weight(zones[i], zones[j]))));
  // Cost of a circular ordering `ord` (array of zone indices): weighted chord crossings + non-adjacent chord length.
  const cost = ord => {
    let score = 0;
    const edges = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const w = W[ord[i]][ord[j]];
        if (!w) continue;
        const dist = Math.min(j - i, n - (j - i));
        score += w * (dist - 1) * 1.5;
        edges.push([i, j, w]);
      }
    }
    for (let a = 0; a < edges.length; a++) {
      const [i1, j1, w1] = edges[a];
      for (let b = a + 1; b < edges.length; b++) {
        const [i2, j2, w2] = edges[b];
        if ((i1 < i2 && i2 < j1 && j1 < j2) || (i2 < i1 && i1 < j2 && j2 < j1)) score += w1 * w2 * 4;
      }
    }
    return score;
  };

  let best = zones.map((_, i) => i);
  let bestCost = cost(best);
  if (n <= 7) {
    // Exact search fixing index 0 at the top: (n - 1)! permutations (<= 720 for n = 7, < 1 ms).
    const rest = best.slice(1);
    const permute = k => {
      if (k === rest.length) {
        const cand = [0, ...rest];
        const c = cost(cand);
        if (c < bestCost) { bestCost = c; best = cand; }
        return;
      }
      for (let i = k; i < rest.length; i++) {
        [rest[k], rest[i]] = [rest[i], rest[k]];
        permute(k + 1);
        [rest[k], rest[i]] = [rest[i], rest[k]];
      }
    };
    permute(0);
  } else {
    // Fast 2-opt hill climb for 8+ zones.
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 1; i < n - 1; i++) {
        for (let j = i + 1; j < n; j++) {
          const cand = [...best];
          [cand[i], cand[j]] = [cand[j], cand[i]];
          const c = cost(cand);
          if (c < bestCost) { bestCost = c; best = cand; improved = true; }
        }
      }
    }
  }
  return best.map(i => zones[i]);
}

// Places the zones (already in their ring order) evenly on an ellipse around the center, or where the user dragged them.
function layoutNodes(ordered, cx, cy, rx, ry) {
  const n = ordered.length;
  return ordered.map((z, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, n);
    const saved = draggedPos.get(z.name);
    return { zone: z, x: saved?.x ?? (cx + rx * Math.cos(angle)), y: saved?.y ?? (cy + ry * Math.sin(angle)) };
  });
}

// Follows the pointer from the pointerdown `e` until it is released: `move(ev)` runs once it has gone 5 px or more, and on release
// `end(moved)` says whether it was a drag or a click. A cancelled pointer (a system gesture) just stops the drag.
function trackDrag(e, move, end) {
  const startX = e.clientX, startY = e.clientY;
  let moved = false;
  const onMove = ev => {
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
    moved = true;
    move(ev);
  };
  const stop = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', stop);
  };
  const onUp = () => { stop(); end(moved); };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', stop);
}

// Clips a segment from box center (x, y) toward (tx, ty) to stop at the outer edge of the box (half-widths hw, hh).
function clipToBox(x, y, tx, ty, hw, hh) {
  const dx = tx - x, dy = ty - y;
  if (!dx && !dy) return { x, y };
  const s = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return { x: x + dx * s, y: y + dy * s };
}

// Minimum clearance from point (px, py) to any obstacle rectangle `{ x, y, hw, hh }`.
function minClearance(px, py, obstacles) {
  let best = Infinity;
  for (const o of obstacles) {
    const dx = Math.max(0, Math.abs(px - o.x) - o.hw);
    const dy = Math.max(0, Math.abs(py - o.y) - o.hh);
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

// Picks a quadratic control point (qx, qy) so a curved inter-zone arrow avoids every obstacle box (including Router). It prefers bowing
// to the side of the arrow's left normal, so that A -> B and B -> A take distinct arcs; `taken` is the control point of the opposite
// arrow, which this one keeps away from when the boxes push both to the same side.
function pickCurve(x1, y1, x2, y2, obstacles, taken = null) {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const candidates = [34, 72, 128, 175, -34, -72, -128, -175];
  let best = { qx: mx + nx * 34, qy: my + ny * 34, bend: 34, score: -1 };
  for (const bend of candidates) {
    const qx = mx + nx * bend, qy = my + ny * bend;
    const lx = (x1 + 2 * qx + x2) / 4, ly = (y1 + 2 * qy + y2) / 4;
    const c25 = minClearance(0.5625 * x1 + 0.375 * qx + 0.0625 * x2, 0.5625 * y1 + 0.375 * qy + 0.0625 * y2, obstacles);
    const c50 = minClearance(lx, ly, obstacles);
    const c75 = minClearance(0.0625 * x1 + 0.375 * qx + 0.5625 * x2, 0.0625 * y1 + 0.375 * qy + 0.5625 * y2, obstacles);
    const clear = Math.min(c25, c50, c75);
    const sideBonus = bend > 0 ? 18 : 0;
    const score = (clear >= 24 ? 1000 - Math.abs(bend) : clear) + sideBonus;
    if (score > best.score) best = { qx, qy, bend, score };
  }
  // Both pushed to the same side: this one bows further out, or it would hide the other.
  if (taken && Math.hypot(best.qx - taken.qx, best.qy - taken.qy) < 30) {
    const out = 56 * Math.sign(best.bend);
    return { qx: best.qx + nx * out, qy: best.qy + ny * out };
  }
  return best;
}

// Builds the interactive Router-in-the-Middle SVG diagram and its zone-focus pills (`{ svg, pills }`) so the
// unified "Who can reach whom" card in matrix.js shares one header and legend with the matrix table.
export function trafficMap(fw, { focus = null, onFocus = () => {}, onInspect = null, onEditZone = null, onHover = null } = {}) {
  const m = buildMatrix(fw);
  const zones = fw.zones.filter(z => z.enabled);
  if (!zones.length) return null;
  const focused = zones.some(z => z.name === focus) ? focus : null;

  const cellOf = (src, dest) => m.rows.find(r => r.src === src)?.cells[m.ends.indexOf(dest)] ?? null;
  const zoneByName = new Map(zones.map(z => [z.name, z]));
  // Computed once: paint() runs on every pointer move of a drag and the search is factorial in the number of zones.
  const ordered = optimizeZoneOrder(zones, cellOf);

  const W = 860, H = zones.length > 4 ? 480 : 440;
  const defaultCx = W / 2, defaultCy = H / 2;
  const rx = 265, ry = zones.length > 4 ? 148 : 132;
  const routerBox = { hw: 68, hh: 30 };
  const zoneBox = { hw: 64, hh: 28 };

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'd-block mx-auto',
    style: 'color: var(--tblr-body-color); touch-action: none; user-select: none',
    role: 'img',
    'aria-label': t('Firewall traffic map'),
  });
  // Clicking empty background space clears any zone focus back to "All zones".
  svg.addEventListener('click', e => { if (e.target === svg && focused) onFocus(null); });
  // Enables the reset button only when something was moved or zoomed.
  const syncResetBtn = () => { resetBtn.disabled = draggedPos.size === 0 && draggedCurves.size === 0 && zoomLevel === 1; };
  // Scales the SVG to the zoom level and updates the zoom buttons.
  const applyZoom = () => {
    const pct = Math.round(zoomLevel * 100);
    svg.style.width = `${pct}%`;
    svg.style.maxWidth = `${Math.round(W * 1.35 * zoomLevel)}px`;
    svg.style.maxHeight = `${(36 * zoomLevel).toFixed(1)}rem`;
    zoomLabel.textContent = `${pct}%`;
    zoomOutBtn.disabled = zoomLevel <= 0.75;
    zoomInBtn.disabled = zoomLevel >= 1.75;
    syncResetBtn();
  };

  const defs = svgEl('defs', {},
    ['success', 'warning', 'danger', 'body'].map(tone =>
      svgEl('marker', {
        id: `fw-arr-${tone}`, viewBox: '0 0 10 10', refX: 8, refY: 5,
        markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse', class: `text-${tone}`,
      }, svgEl('path', { d: 'M0 1 L9 5 L0 9 z', fill: 'currentColor' }))));

  // The outline of the router and its firewall, behind everything; clicks pass through it to the background.
  const frameLayer = svgEl('g', { style: 'pointer-events: none' });
  const edgesLayer = svgEl('g', {});
  const nodesLayer = svgEl('g', {});
  // The packet of "Test a packet", above everything.
  const probeLayer = svgEl('g', { 'aria-hidden': 'true', style: 'pointer-events: none' });
  svg.append(defs, frameLayer, edgesLayer, nodesLayer, probeLayer);
  // The control points of the curved arrows drawn so far, by path key.
  const curves = new Map();
  // Tracks rapid double-click on a bent arrow line (PointerEvent.detail is 0 in Chromium).
  let pendingEdgeClick = null;

  const markerFor = cls => `url(#fw-arr-${cls.replace('text-', '')})`;

  // The group of one path: colored by its state, keyed "src>dest" for highlighting, hover linked to the matrix and focusable when it can be inspected.
  const edgeGroup = (pathKey, cls) => {
    const g = svgEl('g', {
      class: `${cls}${onInspect ? ' cursor-pointer' : ''}`,
      'data-fw-path': pathKey,
      ...(onInspect ? { role: 'button', tabindex: 0 } : {}),
    });
    if (onHover) {
      g.addEventListener('mouseenter', () => onHover(pathKey));
      g.addEventListener('mouseleave', () => onHover(null));
    }
    return g;
  };

  // The tooltip of a path: what it is, where its verdict comes from and, when it was bent, how to straighten it.
  const pathTitle = (text, fromDef, custom) =>
    svgEl('title', {}, `${text} (${fromDef ? t('global default') : t('zone / forwarding')})${custom ? ` · ${t('double-click line to reset')}` : ''}`);

  // Appends the line of a path to `g`: a wide invisible hit target, the visible stroke and, for an open path, the moving packet dots.
  // The stroke is dashed when rules override it (partial), dotted when the global defaults decide it (sparser when closed), solid for an
  // explicit policy or forwarding; `strong` draws the labeled paths a little heavier.
  const edgeLine = (g, d, c, fromDef, cls, { strong, hitWidth }) => {
    const closed = c.state === 'closed';
    g.append(
      svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': hitWidth, style: 'cursor: grab' }),
      svgEl('path', {
        d, fill: 'none', stroke: 'currentColor', 'stroke-width': closed ? 1.0 : (strong ? 1.5 : 1.3),
        'stroke-dasharray': c.state === 'partial' ? '6 4' : fromDef ? (closed ? '1.5 5' : '2 4') : null,
        'stroke-linecap': fromDef && c.state !== 'partial' ? 'round' : null,
        'marker-end': markerFor(cls), opacity: closed ? 0.5 : (strong ? 0.6 : 0.5), style: 'cursor: grab',
      }));
    if (c.state === 'open') g.append(...packets(d));
  };

  // The verdict pill on a path ("DROP*" when rules override it, "(def)" for a global default); a click opens the Path Inspector.
  const edgeLabel = (lx, ly, c, fromDef, src, dest) => {
    const txt = c.policy + (c.state === 'partial' ? '*' : '') + (fromDef ? ' (def)' : '');
    const w = txt.length * 6.2 + 12;
    const label = svgEl('g', { class: `fw-edge-label${onInspect ? ' cursor-pointer' : ''}` },
      svgEl('rect', { x: lx - w / 2, y: ly - 9, width: w, height: 18, rx: 4, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1, 'stroke-dasharray': fromDef ? '2 2' : null }),
      svgEl('text', { x: lx, y: ly + 3.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: 'currentColor' }, txt));
    if (onInspect) label.addEventListener('click', e => { e.stopPropagation(); onInspect(src, dest); });
    return label;
  };

  // Lets the path `g` be bent by dragging (`bend(x, y)` turns the pointer's viewBox position into the stored curve), straightened by a
  // double click, and opened in the Path Inspector by a click or Enter.
  const bendable = (g, pathKey, src, dest, bend) => {
    g.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest?.('.fw-edge-label')) return;
      e.stopPropagation();
      if (pendingEdgeClick?.key === pathKey && Date.now() - pendingEdgeClick.time < 380 && draggedCurves.has(pathKey)) {
        clearTimeout(pendingEdgeClick.timer);
        pendingEdgeClick = null;
        draggedCurves.delete(pathKey);
        saveLayout();
        syncResetBtn();
        paint();
        return;
      }
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      trackDrag(e, ev => {
        draggedCurves.set(pathKey, bend((ev.clientX - rect.left) * W / rect.width, (ev.clientY - rect.top) * H / rect.height));
        syncResetBtn();
        paint();
      }, moved => {
        if (moved) saveLayout();
        else if (onInspect) {
          if (!draggedCurves.has(pathKey)) return onInspect(src, dest);
          // A bent line waits to see whether a second click (straighten) follows before it opens the inspector.
          if (pendingEdgeClick) clearTimeout(pendingEdgeClick.timer);
          const timer = setTimeout(() => { pendingEdgeClick = null; onInspect(src, dest); }, 320);
          pendingEdgeClick = { key: pathKey, time: Date.now(), timer };
        }
      });
    });
    if (onInspect) g.addEventListener('keydown', onActivate(e => { e.stopPropagation(); onInspect(src, dest); }));
  };

  // Lets a node box be dragged within the viewBox; a press that does not move runs `onClick` instead.
  const makeDraggable = (node, id, curX, curY, box, onClick) => {
    node.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest?.('.fw-zone-badge')) return;
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const startX = e.clientX, startY = e.clientY;
      trackDrag(e, ev => {
        const nx = Math.max(box.hw + 8, Math.min(W - box.hw - 8, curX + (ev.clientX - startX) * W / rect.width));
        const ny = Math.max(box.hh + 8, Math.min(H - box.hh - 8, curY + (ev.clientY - startY) * H / rect.height));
        draggedPos.set(id, { x: nx, y: ny });
        syncResetBtn();
        paint();
      }, moved => {
        if (moved) saveLayout();
        else onClick?.();
      });
    });
  };

  // A small pill hanging off a zone box (NAT, packets turned away) in color `tone`; `onOpen` makes it a button.
  const zonePill = (x, y, width, tone, text, title, onOpen) => {
    const pill = svgEl('g', { class: `fw-zone-badge${onOpen ? ' cursor-pointer' : ''}`, ...(onOpen ? { role: 'button', tabindex: 0 } : {}) },
      svgEl('title', {}, title),
      svgEl('rect', { x, y, width, height: 16, rx: 8, style: 'fill: var(--tblr-bg-surface)' }),
      svgEl('rect', { x, y, width, height: 16, rx: 8, style: `fill: var(--tblr-${tone}-lt); stroke: var(--tblr-${tone})`, 'stroke-width': 1 }),
      svgEl('text', { x: x + width / 2, y: y + 11.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, class: `text-${tone}`, fill: 'currentColor' }, text));
    if (onOpen) {
      const open = e => { e.stopPropagation(); onOpen(); };
      pill.addEventListener('click', open);
      pill.addEventListener('keydown', onActivate(open));
    }
    return pill;
  };

  // Rebuilds edges & nodes inside `svg` from current positions (called initially and live while dragging a box).
  function paint() {
    const rSaved = draggedPos.get(ROUTER);
    const cx = rSaved?.x ?? defaultCx, cy = rSaved?.y ?? defaultCy;
    const placed = layoutNodes(ordered, defaultCx, defaultCy, rx, ry);
    const posByName = new Map(placed.map(p => [p.zone.name, p]));

    const allObstacles = [
      { id: ROUTER, x: cx, y: cy, hw: routerBox.hw + 8, hh: routerBox.hh + 8 },
      ...placed.map(p => ({ id: p.zone.name, x: p.x, y: p.y, hw: zoneBox.hw + 8, hh: zoneBox.hh + 8 })),
    ];

    edgesLayer.replaceChildren();
    nodesLayer.replaceChildren();
    probeLayer.replaceChildren();
    curves.clear();

    // One arrow from `src` to `dest` between two boxes: straight (shifted by `offset` so the two directions do not overlap), curved around
    // the other boxes, or bent the way the user dragged it; `showLabel` adds the verdict pill at `labelT` along it.
    const drawArrow = ({ src, dest, x1, y1, b1, x2, y2, b2, offset = 0, labelT = 0.5, c, showLabel = false, curved = false }) => {
      if (!c) return;
      const cls = strokeClass(c);
      const fromDef = isFromDefault(src, dest, zoneByName);
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * offset, ny = (dx / len) * offset;
      const p1 = clipToBox(x1 + nx, y1 + ny, x2 + nx, y2 + ny, b1.hw, b1.hh);
      const p2 = clipToBox(x2 + nx, y2 + ny, x1 + nx, y1 + ny, b2.hw, b2.hh);
      const pathKey = `${src}>${dest}`;
      const g = edgeGroup(pathKey, cls);
      const custom = draggedCurves.get(pathKey);
      g.append(pathTitle(`${endLabel(src)} → ${endLabel(dest)}: ${c.policy}`, fromDef, custom));

      const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
      let pathD, lx = p1.x + (p2.x - p1.x) * labelT, ly = p1.y + (p2.y - p1.y) * labelT;
      if (custom || curved) {
        let qx, qy;
        if (custom) {
          qx = midX + custom.dx;
          qy = midY + custom.dy;
        } else {
          ({ qx, qy } = pickCurve(p1.x, p1.y, p2.x, p2.y, allObstacles.filter(o => o.id !== src && o.id !== dest), curves.get(`${dest}>${src}`)));
        }
        curves.set(pathKey, { qx, qy });
        pathD = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
        const u = 1 - labelT;
        lx = u * u * p1.x + 2 * u * labelT * qx + labelT * labelT * p2.x;
        ly = u * u * p1.y + 2 * u * labelT * qy + labelT * labelT * p2.y;
      } else {
        pathD = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      }

      edgeLine(g, pathD, c, fromDef, cls, { strong: showLabel, hitWidth: 14 });
      if (showLabel) g.append(edgeLabel(lx, ly, c, fromDef, src, dest));
      // Dragging the line bends it through the cursor.
      bendable(g, pathKey, src, dest, (x, y) => ({
        dx: 2 * (Math.max(12, Math.min(W - 12, x)) - midX),
        dy: 2 * (Math.max(12, Math.min(H - 12, y)) - midY),
      }));
      edgesLayer.append(g);
    };

    // Draws a self-loop arrow exiting and re-entering the outer edge of a zone box (pointing away from the Router, or user-dragged angle).
    const drawSelfLoop = (p, c) => {
      if (!c) return;
      const zone = p.zone.name;
      const cls = strokeClass(c);
      const fromDef = isFromDefault(zone, zone, zoneByName);
      const pathKey = `${zone}>${zone}`;
      const custom = draggedCurves.get(pathKey);
      const vx = custom ? custom.dx : p.x - cx, vy = custom ? custom.dy : p.y - cy;
      const len = Math.hypot(vx, vy) || 1;
      const ux = vx / len, uy = vy / len;
      const tx = -uy, ty = ux;
      const anchor = clipToBox(p.x, p.y, p.x + ux * 200, p.y + uy * 200, zoneBox.hw, zoneBox.hh);
      // Scale reach & flare from the dragged distance beyond the box border so dragging stretches as well as rotates the ring.
      const edgeDist = Math.hypot(anchor.x - p.x, anchor.y - p.y);
      const reach = custom ? Math.max(28, Math.min(130, (len - edgeDist) / 0.75)) : 42;
      const spread = 13, flare = reach * 0.62;
      // Clip both endpoints onto the box border so the ring stays cleanly attached at any angle (including corners).
      const e1 = clipToBox(p.x, p.y, anchor.x - tx * spread + ux * 40, anchor.y - ty * spread + uy * 40, zoneBox.hw, zoneBox.hh);
      const e2 = clipToBox(p.x, p.y, anchor.x + tx * spread + ux * 40, anchor.y + ty * spread + uy * 40, zoneBox.hw, zoneBox.hh);
      const x1 = e1.x, y1 = e1.y, x2 = e2.x, y2 = e2.y;
      const c1x = x1 + ux * reach - tx * flare, c1y = y1 + uy * reach - ty * flare;
      const c2x = x2 + ux * reach + tx * flare, c2y = y2 + uy * reach + ty * flare;
      const pathD = `M${x1.toFixed(1)} ${y1.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      // Apex of the cubic Bezier at t = 0.5 for the verdict pill.
      const lx = 0.125 * (x1 + x2) + 0.375 * (c1x + c2x);
      const ly = 0.125 * (y1 + y2) + 0.375 * (c1y + c2y);
      const g = edgeGroup(pathKey, cls);
      g.append(pathTitle(t('Intra-zone forward ({zone} → {zone}): {policy}', { zone, policy: c.policy }), fromDef, custom));
      edgeLine(g, pathD, c, fromDef, cls, { strong: true, hitWidth: 16 });
      g.append(edgeLabel(lx, ly, c, fromDef, zone, zone));
      // Dragging the ring orbits it around the zone box; straightening puts it back on the outer side.
      bendable(g, pathKey, zone, zone, (x, y) => ({ dx: x - p.x, dy: y - p.y }));
      edgesLayer.append(g);
    };

    if (focused) {
      const p = posByName.get(focused);
      drawSelfLoop(p, cellOf(focused, focused));
      // Stagger Input/Output label positions (0.32 vs 0.68) so opposite pills between Router and zone never overlap.
      drawArrow({ src: focused, dest: ROUTER, x1: p.x, y1: p.y, b1: zoneBox, x2: cx, y2: cy, b2: routerBox, offset: 14, labelT: 0.32, c: cellOf(focused, ROUTER), showLabel: true });
      drawArrow({ src: ROUTER, dest: focused, x1: cx, y1: cy, b1: routerBox, x2: p.x, y2: p.y, b2: zoneBox, offset: 14, labelT: 0.32, c: cellOf(ROUTER, focused), showLabel: true });
      for (const other of placed) {
        if (other.zone.name === focused) continue;
        // Draw BOTH outgoing (focused -> other) and incoming (other -> focused) on opposing curved arcs.
        drawArrow({
          src: focused, dest: other.zone.name,
          x1: p.x, y1: p.y, b1: zoneBox, x2: other.x, y2: other.y, b2: zoneBox,
          labelT: 0.45, c: cellOf(focused, other.zone.name), showLabel: true, curved: true,
        });
        drawArrow({
          src: other.zone.name, dest: focused,
          x1: other.x, y1: other.y, b1: zoneBox, x2: p.x, y2: p.y, b2: zoneBox,
          labelT: 0.45, c: cellOf(other.zone.name, focused), showLabel: true, curved: true,
        });
      }
    } else {
      for (const p of placed) {
        drawSelfLoop(p, cellOf(p.zone.name, p.zone.name));
        drawArrow({ src: p.zone.name, dest: ROUTER, x1: p.x, y1: p.y, b1: zoneBox, x2: cx, y2: cy, b2: routerBox, offset: 9, c: cellOf(p.zone.name, ROUTER) });
        drawArrow({ src: ROUTER, dest: p.zone.name, x1: cx, y1: cy, b1: routerBox, x2: p.x, y2: p.y, b2: zoneBox, offset: 9, c: cellOf(ROUTER, p.zone.name) });
      }
      for (const a of placed) {
        for (const b of placed) {
          if (a === b) continue;
          const c = cellOf(a.zone.name, b.zone.name);
          if (c) drawArrow({ src: a.zone.name, dest: b.zone.name, x1: a.x, y1: a.y, b1: zoneBox, x2: b.x, y2: b.y, b2: zoneBox, c, curved: true });
        }
      }
    }

    // The router's firewall holds every zone and path: traffic between zones is forwarded by the router and checked
    // there, not passed from interface to interface around it. The margin covers the loops of the zones.
    const around = [{ x: cx, y: cy }, ...placed];
    const margin = { x: zoneBox.hw + 66, y: zoneBox.hh + 50 };
    const left = Math.max(4, Math.min(...around.map(p => p.x - margin.x))), top = Math.max(4, Math.min(...around.map(p => p.y - margin.y)));
    const right = Math.min(W - 4, Math.max(...around.map(p => p.x + margin.x))), bottom = Math.min(H - 4, Math.max(...around.map(p => p.y + margin.y)));
    // A small router icon in the primary color.
    const icn = (x, y) => svgEl('svg', {
      x, y, width: 16, height: 16, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      style: 'color: var(--tblr-primary)',
    }, svgEl('use', { href: 'vendor/tabler-icons.svg#router' }));
    frameLayer.replaceChildren(
      svgEl('rect', { class: 'fw-frame', x: left, y: top, width: right - left, height: bottom - top, rx: 36, style: 'fill: var(--tblr-primary); fill-opacity: 0.035; stroke: var(--tblr-primary); stroke-opacity: 0.45', 'stroke-width': 1.5 }),
      icn(left + 20, top + 14),
      svgEl('text', { x: left + 42, y: top + 27, 'font-size': 13, 'font-weight': 700, style: 'fill: var(--tblr-primary)' }, t('Router · firewall')),
      svgEl('text', { x: left + 20, y: top + 45, 'font-size': 10.5, style: 'fill: var(--tblr-secondary-color)' }, t('every path is checked here')));

    // Center node (draggable): the router itself, as the source or destination of traffic.
    const itself = t('Router itself');
    const textWidth = itself.length * 7.2;
    const routerGroup = svgEl('g', { style: 'cursor: grab' });
    routerGroup.append(
      svgEl('title', {}, t('Drag to move')),
      svgEl('rect', {
        x: cx - routerBox.hw, y: cy - routerBox.hh, width: routerBox.hw * 2, height: routerBox.hh * 2, rx: 12,
        style: 'fill: var(--tblr-primary-lt); stroke: var(--tblr-primary); filter: drop-shadow(0 0 10px var(--tblr-primary))', 'stroke-width': 2,
      }),
      icn(cx - textWidth / 2 - 10, cy - 16),
      svgEl('text', { x: cx + 10, y: cy - 3, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, style: 'fill: var(--tblr-primary)' }, itself),
      svgEl('text', { x: cx, y: cy + 15, 'text-anchor': 'middle', 'font-size': 10, class: 'text-secondary', fill: 'currentColor' }, `${t('Input')} ⇄ ${t('Output')}`));
    makeDraggable(routerGroup, ROUTER, cx, cy, routerBox, null);
    nodesLayer.append(routerGroup);

    // Zone nodes around the Router (clickable to focus, draggable to reposition).
    for (const p of placed) {
      const z = p.zone;
      const isSel = focused === z.name;
      const nets = (z.networks ?? []).slice(0, 3).join(', ') || '–';
      const g = svgEl('g', { style: 'cursor: grab', role: 'button', tabindex: 0 });
      g.append(
        svgEl('title', {}, t('Click to focus traffic for zone "{zone}" (drag to move)', { zone: z.name })),
        svgEl('rect', {
          x: p.x - zoneBox.hw, y: p.y - zoneBox.hh, width: zoneBox.hw * 2, height: zoneBox.hh * 2, rx: 10,
          style: isSel
            ? 'fill: var(--tblr-primary-lt); stroke: var(--tblr-primary)'
            : 'fill: var(--tblr-bg-surface-secondary); stroke: var(--tblr-secondary)',
          'stroke-width': isSel ? 2.2 : 1.5,
        }),
        svgEl('text', { x: p.x, y: p.y - 3, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: 'currentColor' }, z.name),
        svgEl('text', { x: p.x, y: p.y + 13, 'text-anchor': 'middle', 'font-size': 10, class: 'text-secondary', fill: 'currentColor' }, nets.length > 18 ? `${nets.slice(0, 17)}…` : nets));
      // Subtle NAT pill on masqueraded (Internet-facing) zones — clickable to open zone settings (NAT / masquerading).
      if (z.masq) {
        const canOpenNat = Boolean(onEditZone && z.id != null);
        g.append(zonePill(p.x + zoneBox.hw - 34, p.y - zoneBox.hh - 8, 32, 'info', 'NAT',
          canOpenNat ? t('NAT (masquerading) enabled on zone "{zone}" — click to edit zone settings', { zone: z.name }) : t('NAT (masquerading) enabled on zone "{zone}"', { zone: z.name }),
          canOpenNat ? () => onEditZone(z.id) : null));
      }
      // Subtle blocked-packets counter badge — clickable to inspect `zone -> Router` in the Path Inspector.
      if (z.blocked_from?.packets > 0) {
        const bTxt = `${fmtNum(z.blocked_from.packets)} ✕`;
        const bw = Math.max(36, bTxt.length * 6.4 + 12);
        const n = fmtNum(z.blocked_from.packets);
        g.append(zonePill(p.x + zoneBox.hw - bw + 2, p.y + zoneBox.hh - 8, bw, 'danger', bTxt,
          onInspect ? t('{n} packets refused from zone "{zone}" to Router — click to inspect {zone} → Router', { n, zone: z.name }) : t('{n} packets refused from zone "{zone}" to Router', { n, zone: z.name }),
          onInspect ? () => onInspect(z.name, ROUTER) : null));
      }
      const pick = () => onFocus(isSel ? null : z.name);
      makeDraggable(g, z.name, p.x, p.y, zoneBox, pick);
      g.addEventListener('keydown', onActivate(pick));
      nodesLayer.append(g);
    }
  }

  const zoomLabel = h('span', { className: 'px-2 small text-secondary' }, '100%');
  // Sets the zoom within its limits and remembers it.
  const setZoom = next => {
    zoomLevel = Math.round(Math.max(0.75, Math.min(1.75, next)) * 100) / 100;
    saveLayout();
    applyZoom();
  };
  const zoomOutBtn = h('button', { type: 'button', className: 'btn btn-sm btn-outline-secondary px-2', title: t('Zoom out'), ariaLabel: t('Zoom out'), onclick: () => setZoom(zoomLevel - 0.25) }, '−');
  const zoomInBtn = h('button', { type: 'button', className: 'btn btn-sm btn-outline-secondary px-2', title: t('Zoom in'), ariaLabel: t('Zoom in'), onclick: () => setZoom(zoomLevel + 0.25) }, '+');
  const zoomResetBtn = h('button', { type: 'button', className: 'btn btn-sm btn-outline-secondary px-1', title: t('Reset zoom'), onclick: () => setZoom(1) }, zoomLabel);
  const zoomGroup = h('div', { className: 'btn-group', role: 'group', ariaLabel: t('Diagram zoom') }, zoomOutBtn, zoomResetBtn, zoomInBtn);

  const resetBtn = h('button', {
    type: 'button',
    className: 'btn btn-sm btn-outline-secondary',
    title: t('Reset box positions and zoom'),
    onclick: () => { draggedPos.clear(); draggedCurves.clear(); zoomLevel = 1; saveLayout(); applyZoom(); paint(); },
  }, icon('arrow-counterclockwise', 14), t('Reset layout'));

  paint();
  applyZoom();

  const zoneSelect = h('select', {
    className: 'form-select form-select-sm w-auto',
    ariaLabel: t('Focus zone'),
    title: t('Focus zone'),
    onchange: e => onFocus(e.target.value || null),
  },
  h('option', { value: '' }, t('All zones')),
  ...zones.map(z => h('option', { value: z.name }, z.name)));
  zoneSelect.value = focused ?? '';

  const baseName = focused ? `firewall-map-${focused}` : 'firewall-map';
  const exportBtn = h('button', {
    type: 'button',
    className: 'btn btn-sm btn-outline-secondary dropdown-toggle',
    title: t('Export diagram'),
  }, icon('download', 14), t('Export'));
  exportBtn.setAttribute('data-bs-toggle', 'dropdown');
  exportBtn.setAttribute('aria-expanded', 'false');
  const exportDrop = h('div', { className: 'dropdown' },
    exportBtn,
    h('div', { className: 'dropdown-menu dropdown-menu-end' },
      h('button', { type: 'button', className: 'dropdown-item', onclick: () => exportPng(svg, W, H, `${baseName}.png`) }, t('Download PNG')),
      h('button', { type: 'button', className: 'dropdown-item', onclick: () => saveFile(`${baseName}.svg`, standaloneSvg(svg, W, H), 'image/svg+xml;charset=utf-8') }, t('Download SVG'))));

  const pills = h('div', { className: 'd-flex align-items-center gap-2 flex-nowrap' },
    zoneSelect,
    zoomGroup,
    resetBtn,
    exportDrop);

  // Highlights the SVG arrow(s) matching `pathKey` ("src>dest") when hovering a matrix cell or the packet test, dimming
  // others slightly. With a `verdict` a packet is sent along the arrow in place of its usual dots, labeled `label`.
  const highlight = (pathKey, verdict = null, label = verdict) => {
    probeLayer.replaceChildren();
    for (const g of edgesLayer.querySelectorAll('[data-fw-path]')) {
      const match = pathKey && g.getAttribute('data-fw-path') === pathKey;
      g.style.opacity = !pathKey ? '' : match ? '1' : '0.22';
      for (const p of g.querySelectorAll('.fl-packets')) p.style.display = match && verdict ? 'none' : '';
      const line = g.querySelectorAll('path')[1];
      if (!line) continue;
      line.dataset.width ??= line.getAttribute('stroke-width');
      line.setAttribute('stroke-width', match ? '3.2' : line.dataset.width);
      if (match && verdict && svg.isConnected) probeLayer.append(...testPacket(line, verdict, `${svg.getCurrentTime()}s`, label));
    }
  };

  // Draws the map `height` px high (keeping its proportions) instead of at the chosen zoom; null goes back to the zoom.
  // Boxes dragged to the edge may draw past the frame of the drawing, which then must not be cut off.
  const fit = height => {
    svg.style.overflow = height == null ? '' : 'visible';
    if (height == null) return applyZoom();
    svg.style.width = `${Math.round(height * W / H)}px`;
    svg.style.maxHeight = `${Math.round(height)}px`;
  };

  return { svg, pills, highlight, fit };
}
