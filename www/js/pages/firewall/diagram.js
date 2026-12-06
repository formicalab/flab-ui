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
import { buildMatrix, ROUTER } from './model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

// Converts any CSS color (rgb/rgba/color-mix/oklab/etc.) into SVG 1.1-safe `{ hex, alpha }` using a 1x1 canvas,
// so PowerPoint, Office, Inkscape, and browsers all render it identically without CSS Color 4 or `currentColor`.
let colorProbeCtx = null;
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
    if (c.getAttribute('stroke') === 'transparent' || c.classList?.contains('fw-packet-dot') || o.tagName.toLowerCase() === 'filter') { toRemove.push(c); continue; }
    c.removeAttribute('filter');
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

function layoutNodes(zones, cx, cy, rx, ry, cellOf) {
  const ordered = optimizeZoneOrder(zones, cellOf);
  const n = ordered.length;
  return ordered.map((z, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, n);
    const saved = draggedPos.get(z.name);
    return { zone: z, x: saved?.x ?? (cx + rx * Math.cos(angle)), y: saved?.y ?? (cy + ry * Math.sin(angle)) };
  });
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

// Picks a quadratic control point (qx, qy) so a curved inter-zone arrow avoids every obstacle box (including Router).
// `preferSign` (+1 or -1) separates opposing bidirectional pairs (A -> B vs B -> A) onto distinct arcs.
function pickCurve(x1, y1, x2, y2, obstacles, preferSign = 1) {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  // Prefer the requested side first so opposing arrows between two zones bow cleanly apart.
  const s = preferSign >= 0 ? 1 : -1;
  const candidates = [34 * s, 72 * s, 128 * s, 175 * s, -34 * s, -72 * s, -128 * s, -175 * s];
  let best = { qx: mx + nx * 34 * s, qy: my + ny * 34 * s, lx: mx + nx * 17 * s, ly: my + ny * 17 * s, score: -1 };
  for (const bend of candidates) {
    const qx = mx + nx * bend, qy = my + ny * bend;
    const lx = (x1 + 2 * qx + x2) / 4, ly = (y1 + 2 * qy + y2) / 4;
    const c25 = minClearance(0.5625 * x1 + 0.375 * qx + 0.0625 * x2, 0.5625 * y1 + 0.375 * qy + 0.0625 * y2, obstacles);
    const c50 = minClearance(lx, ly, obstacles);
    const c75 = minClearance(0.0625 * x1 + 0.375 * qx + 0.5625 * x2, 0.0625 * y1 + 0.375 * qy + 0.5625 * y2, obstacles);
    const clear = Math.min(c25, c50, c75);
    const sideBonus = Math.sign(bend) === s ? 18 : 0;
    const score = (clear >= 24 ? 1000 - Math.abs(bend) : clear) + sideBonus;
    if (score > best.score) best = { qx, qy, lx, ly, score };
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
  // True when a path's base verdict comes from global `defaults.*` rather than an explicit zone policy or forwarding.
  const isFromDefault = (src, dest, c) => {
    if (!c) return false;
    if (src === ROUTER) return !(zoneByName.get(dest)?.values?.output ?? '').trim();
    if (dest === ROUTER) return !(zoneByName.get(src)?.values?.input ?? '').trim();
    if (src === dest) return !(zoneByName.get(src)?.values?.forward ?? '').trim();
    return !(zoneByName.get(src)?.forwards ?? []).includes(dest);
  };

  const W = 860, H = zones.length > 4 ? 480 : 440;
  const defaultCx = W / 2, defaultCy = H / 2;
  const rx = 265, ry = zones.length > 4 ? 148 : 132;
  const routerBox = { hw: 58, hh: 30 };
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
  const syncResetBtn = () => { resetBtn.disabled = draggedPos.size === 0 && draggedCurves.size === 0 && zoomLevel === 1; };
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

  const animate = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  let edgeSeq = 0;
  // Appends a smooth GPU-composited packet dot traveling along `pathId` for open (ACCEPT) paths.
  const packetDot = (pathId, dur = 2.6) => {
    const delay = -((edgeSeq % 6) * 0.45);
    const motion = svgEl('animateMotion', { dur: `${dur}s`, begin: `${delay.toFixed(2)}s`, repeatCount: 'indefinite' },
      svgEl('mpath', { href: `#${pathId}` }));
    return svgEl('circle', { class: 'fw-packet-dot', r: 2.3, fill: 'currentColor', opacity: 0.9 }, motion);
  };

  const edgesLayer = svgEl('g', {});
  const nodesLayer = svgEl('g', {});
  svg.append(defs, edgesLayer, nodesLayer);
  // Tracks rapid double-click on a bent arrow line (PointerEvent.detail is 0 in Chromium).
  let pendingEdgeClick = null;

  const markerFor = cls => `url(#fw-arr-${cls.replace('text-', '')})`;

  // Rebuilds edges & nodes inside `svg` from current positions (called initially and live while dragging a box).
  function paint() {
    const rSaved = draggedPos.get(ROUTER);
    const cx = rSaved?.x ?? defaultCx, cy = rSaved?.y ?? defaultCy;
    const placed = layoutNodes(zones, defaultCx, defaultCy, rx, ry, cellOf);
    const posByName = new Map(placed.map(p => [p.zone.name, p]));

    const allObstacles = [
      { id: ROUTER, x: cx, y: cy, hw: routerBox.hw + 8, hh: routerBox.hh + 8 },
      ...placed.map(p => ({ id: p.zone.name, x: p.x, y: p.y, hw: zoneBox.hw + 8, hh: zoneBox.hh + 8 })),
    ];

    edgesLayer.replaceChildren();
    nodesLayer.replaceChildren();

    const drawArrow = ({ src, dest, x1, y1, b1, x2, y2, b2, offset = 0, labelT = 0.5, preferSign = 1, c, showLabel = false, curved = false }) => {
      if (!c) return;
      const cls = strokeClass(c);
      const fromDef = isFromDefault(src, dest, c);
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * offset, ny = (dx / len) * offset;
      const p1 = clipToBox(x1 + nx, y1 + ny, x2 + nx, y2 + ny, b1.hw, b1.hh);
      const p2 = clipToBox(x2 + nx, y2 + ny, x1 + nx, y1 + ny, b2.hw, b2.hh);
      // Line pattern: dashed for rule-overridden (partial), dotted for global defaults fallback (sparser when closed), solid for explicit zone/forwarding.
      const closed = c.state === 'closed';
      const dash = c.state === 'partial' ? '6 4' : fromDef ? (closed ? '1.5 5' : '2 4') : null;
      const strokeW = closed ? 1.0 : (showLabel ? 1.5 : 1.3);
      const strokeOp = closed ? 0.5 : (showLabel ? 0.95 : 0.78);
      const pathKey = `${src}>${dest}`;
      const g = svgEl('g', {
        class: `${cls}${onInspect ? ' cursor-pointer' : ''}`,
        'data-fw-path': pathKey,
        ...(onInspect ? { role: 'button', tabindex: 0 } : {}),
      });
      if (onHover) {
        g.addEventListener('mouseenter', () => onHover(pathKey));
        g.addEventListener('mouseleave', () => onHover(null));
      }
      const origin = fromDef ? t('global default') : t('zone / forwarding');
      const custom = draggedCurves.get(pathKey);
      const resetHint = custom ? ` · ${t('double-click line to reset')}` : '';
      g.append(svgEl('title', {}, `${src === ROUTER ? t('Router') : src} → ${dest === ROUTER ? t('Router') : dest}: ${c.policy} (${origin})${resetHint}`));

      const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
      let pathD, lx = p1.x + (p2.x - p1.x) * labelT, ly = p1.y + (p2.y - p1.y) * labelT;
      if (custom || curved) {
        let qx, qy;
        if (custom) {
          qx = midX + custom.dx;
          qy = midY + custom.dy;
        } else {
          const obs = allObstacles.filter(o => o.id !== src && o.id !== dest);
          const curve = pickCurve(p1.x, p1.y, p2.x, p2.y, obs, preferSign);
          qx = curve.qx;
          qy = curve.qy;
        }
        pathD = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
        const u = 1 - labelT;
        lx = u * u * p1.x + 2 * u * labelT * qx + labelT * labelT * p2.x;
        ly = u * u * p1.y + 2 * u * labelT * qy + labelT * labelT * p2.y;
      } else {
        pathD = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      }

      const edgeId = animate && c.state === 'open' ? `fw-edge-${++edgeSeq}` : null;
      g.append(svgEl('path', { d: pathD, fill: 'none', stroke: 'transparent', 'stroke-width': 14, style: 'cursor: grab' }));
      g.append(svgEl('path', {
        id: edgeId, d: pathD, fill: 'none', stroke: 'currentColor', 'stroke-width': strokeW,
        'stroke-dasharray': dash, 'stroke-linecap': fromDef && c.state !== 'partial' ? 'round' : null,
        'marker-end': markerFor(cls), opacity: strokeOp, style: 'cursor: grab',
      }));
      if (edgeId) g.append(packetDot(edgeId, custom || curved ? 3.0 : 2.4));

      if (showLabel) {
        const txt = c.policy + (c.state === 'partial' ? '*' : '') + (fromDef ? ' (def)' : '');
        const w = txt.length * 6.2 + 12;
        const lblG = svgEl('g', { class: `fw-edge-label${onInspect ? ' cursor-pointer' : ''}` },
          svgEl('rect', { x: lx - w / 2, y: ly - 9, width: w, height: 18, rx: 4, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1, 'stroke-dasharray': fromDef ? '2 2' : null }),
          svgEl('text', { x: lx, y: ly + 3.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: 'currentColor' }, txt));
        if (onInspect) lblG.addEventListener('click', e => { e.stopPropagation(); onInspect(src, dest); });
        g.append(lblG);
      }

      // Dragging the spline bends it live through the cursor; double-clicking a bent line resets just this curve.
      g.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest?.('.fw-edge-label')) return;
        e.stopPropagation();
        const now = Date.now();
        if (pendingEdgeClick?.key === pathKey && now - pendingEdgeClick.time < 380 && draggedCurves.has(pathKey)) {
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
        const scaleX = W / rect.width, scaleY = H / rect.height;
        const startX = e.clientX, startY = e.clientY;
        let moved = false;
        const onMove = ev => {
          if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
          moved = true;
          const curX = Math.max(12, Math.min(W - 12, (ev.clientX - rect.left) * scaleX));
          const curY = Math.max(12, Math.min(H - 12, (ev.clientY - rect.top) * scaleY));
          draggedCurves.set(pathKey, { dx: 2 * (curX - midX), dy: 2 * (curY - midY) });
          syncResetBtn();
          paint();
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved) saveLayout();
          else if (onInspect) {
            if (draggedCurves.has(pathKey)) {
              if (pendingEdgeClick) clearTimeout(pendingEdgeClick.timer);
              const timer = setTimeout(() => { pendingEdgeClick = null; onInspect(src, dest); }, 320);
              pendingEdgeClick = { key: pathKey, time: Date.now(), timer };
            } else {
              onInspect(src, dest);
            }
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      if (onInspect) g.addEventListener('keydown', onActivate(e => { e.stopPropagation(); onInspect(src, dest); }));
      edgesLayer.append(g);
    };

    // Draws a self-loop arrow exiting and re-entering the outer edge of a zone box (pointing away from the Router, or user-dragged angle).
    const drawSelfLoop = (p, c, showLabel) => {
      if (!c) return;
      const cls = strokeClass(c);
      const fromDef = isFromDefault(p.zone.name, p.zone.name, c);
      const pathKey = `${p.zone.name}>${p.zone.name}`;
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
      const closed = c.state === 'closed';
      const dash = c.state === 'partial' ? '6 4' : fromDef ? (closed ? '1.5 5' : '2 4') : null;
      const strokeW = closed ? 1.0 : (showLabel ? 1.5 : 1.3);
      const strokeOp = closed ? 0.5 : (showLabel ? 0.95 : 0.78);
      const g = svgEl('g', {
        class: `${cls}${onInspect ? ' cursor-pointer' : ''}`,
        'data-fw-path': pathKey,
        ...(onInspect ? { role: 'button', tabindex: 0 } : {}),
      });
      if (onHover) {
        g.addEventListener('mouseenter', () => onHover(pathKey));
        g.addEventListener('mouseleave', () => onHover(null));
      }
      const edgeId = animate && c.state === 'open' ? `fw-edge-${++edgeSeq}` : null;
      const origin = fromDef ? t('global default') : t('zone / forwarding');
      const resetHint = custom ? ` · ${t('double-click line to reset')}` : '';
      g.append(
        svgEl('title', {}, `${t('Intra-zone forward ({zone} → {zone}): {policy}', { zone: p.zone.name, policy: c.policy })} (${origin})${resetHint}`),
        svgEl('path', { d: pathD, fill: 'none', stroke: 'transparent', 'stroke-width': 16, style: 'cursor: grab' }),
        svgEl('path', {
          id: edgeId, d: pathD, fill: 'none', stroke: 'currentColor', 'stroke-width': strokeW,
          'stroke-dasharray': dash, 'stroke-linecap': fromDef && c.state !== 'partial' ? 'round' : null,
          'marker-end': markerFor(cls), opacity: strokeOp, style: 'cursor: grab',
        }));
      if (edgeId) g.append(packetDot(edgeId, 2.8));
      if (showLabel) {
        const txt = c.policy + (c.state === 'partial' ? '*' : '') + (fromDef ? ' (def)' : '');
        const w = txt.length * 6.2 + 12;
        const lblG = svgEl('g', { class: `fw-edge-label${onInspect ? ' cursor-pointer' : ''}` },
          svgEl('rect', { x: lx - w / 2, y: ly - 9, width: w, height: 18, rx: 4, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1, 'stroke-dasharray': fromDef ? '2 2' : null }),
          svgEl('text', { x: lx, y: ly + 3.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: 'currentColor' }, txt));
        if (onInspect) lblG.addEventListener('click', e => { e.stopPropagation(); onInspect(p.zone.name, p.zone.name); });
        g.append(lblG);
      }
      // Dragging the self-loop ring orbits it around the zone box; double-clicking resets it to the outer default side.
      g.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest?.('.fw-edge-label')) return;
        e.stopPropagation();
        const now = Date.now();
        if (pendingEdgeClick?.key === pathKey && now - pendingEdgeClick.time < 380 && draggedCurves.has(pathKey)) {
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
        const scaleX = W / rect.width, scaleY = H / rect.height;
        const startX = e.clientX, startY = e.clientY;
        let moved = false;
        const onMove = ev => {
          if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
          moved = true;
          const curX = (ev.clientX - rect.left) * scaleX;
          const curY = (ev.clientY - rect.top) * scaleY;
          draggedCurves.set(pathKey, { dx: curX - p.x, dy: curY - p.y });
          syncResetBtn();
          paint();
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved) saveLayout();
          else if (onInspect) {
            if (draggedCurves.has(pathKey)) {
              if (pendingEdgeClick) clearTimeout(pendingEdgeClick.timer);
              const timer = setTimeout(() => { pendingEdgeClick = null; onInspect(p.zone.name, p.zone.name); }, 320);
              pendingEdgeClick = { key: pathKey, time: Date.now(), timer };
            } else {
              onInspect(p.zone.name, p.zone.name);
            }
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      if (onInspect) g.addEventListener('keydown', onActivate(e => { e.stopPropagation(); onInspect(p.zone.name, p.zone.name); }));
      edgesLayer.append(g);
    };

    if (focused) {
      const p = posByName.get(focused);
      drawSelfLoop(p, cellOf(focused, focused), true);
      // Stagger Input/Output label positions (0.32 vs 0.68) so opposite pills between Router and zone never overlap.
      drawArrow({ src: focused, dest: ROUTER, x1: p.x, y1: p.y, b1: zoneBox, x2: cx, y2: cy, b2: routerBox, offset: 14, labelT: 0.32, c: cellOf(focused, ROUTER), showLabel: true });
      drawArrow({ src: ROUTER, dest: focused, x1: cx, y1: cy, b1: routerBox, x2: p.x, y2: p.y, b2: zoneBox, offset: 14, labelT: 0.32, c: cellOf(ROUTER, focused), showLabel: true });
      for (const other of placed) {
        if (other.zone.name === focused) continue;
        // Draw BOTH outgoing (focused -> other) and incoming (other -> focused) on opposing curved arcs.
        drawArrow({
          src: focused, dest: other.zone.name,
          x1: p.x, y1: p.y, b1: zoneBox, x2: other.x, y2: other.y, b2: zoneBox,
          preferSign: 1, labelT: 0.45, c: cellOf(focused, other.zone.name), showLabel: true, curved: true,
        });
        drawArrow({
          src: other.zone.name, dest: focused,
          x1: other.x, y1: other.y, b1: zoneBox, x2: p.x, y2: p.y, b2: zoneBox,
          preferSign: 1, labelT: 0.45, c: cellOf(other.zone.name, focused), showLabel: true, curved: true,
        });
      }
    } else {
      for (const p of placed) {
        drawSelfLoop(p, cellOf(p.zone.name, p.zone.name), true);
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

    // Enables dragging any node box cleanly inside the SVG viewBox; short clicks (< 5px) still run `onClick`.
    const makeDraggable = (node, id, curX, curY, box, onClick) => {
      node.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest?.('.fw-zone-badge')) return;
        const rect = svg.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const scaleX = W / rect.width, scaleY = H / rect.height;
        const startX = e.clientX, startY = e.clientY;
        let moved = false;
        const onMove = ev => {
          const dx = (ev.clientX - startX) * scaleX, dy = (ev.clientY - startY) * scaleY;
          if (!moved && Math.hypot(dx, dy) < 5) return;
          moved = true;
          const nx = Math.max(box.hw + 8, Math.min(W - box.hw - 8, curX + dx));
          const ny = Math.max(box.hh + 8, Math.min(H - box.hh - 8, curY + dy));
          draggedPos.set(id, { x: nx, y: ny });
          syncResetBtn();
          paint();
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved) saveLayout();
          else onClick?.();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    };

    // Center Router node (draggable) with the router icon.
    const routerIcon = svgEl('svg', {
      x: cx - 34, y: cy - 16, width: 16, height: 16, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      style: 'color: var(--tblr-primary)',
    }, svgEl('use', { href: 'vendor/tabler-icons.svg#router' }));
    const routerGroup = svgEl('g', { style: 'cursor: grab' });
    routerGroup.append(
      svgEl('title', {}, t('Drag to move')),
      svgEl('rect', {
        x: cx - routerBox.hw, y: cy - routerBox.hh, width: routerBox.hw * 2, height: routerBox.hh * 2, rx: 12,
        style: 'fill: var(--tblr-primary-lt); stroke: var(--tblr-primary); filter: drop-shadow(0 0 10px var(--tblr-primary))', 'stroke-width': 2,
      }),
      routerIcon,
      svgEl('text', { x: cx - 12, y: cy - 3, 'text-anchor': 'start', 'font-size': 13, 'font-weight': 700, style: 'fill: var(--tblr-primary)' }, t('Router')),
      svgEl('text', { x: cx, y: cy + 15, 'text-anchor': 'middle', 'font-size': 10, class: 'text-secondary', fill: 'currentColor' }, 'Input ⇄ Output'));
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
        const nx = p.x + zoneBox.hw - 34, ny = p.y - zoneBox.hh - 8;
        const canOpenNat = Boolean(onEditZone && z.id != null);
        const natPill = svgEl('g', {
          class: `fw-zone-badge${canOpenNat ? ' cursor-pointer' : ''}`,
          ...(canOpenNat ? { role: 'button', tabindex: 0 } : {}),
        },
        svgEl('title', {}, canOpenNat
          ? t('NAT (masquerading) enabled on zone "{zone}" — click to edit zone settings', { zone: z.name })
          : t('NAT (masquerading) enabled on zone "{zone}"', { zone: z.name })),
        svgEl('rect', { x: nx, y: ny, width: 32, height: 16, rx: 8, style: 'fill: var(--tblr-bg-surface)' }),
        svgEl('rect', { x: nx, y: ny, width: 32, height: 16, rx: 8, style: 'fill: var(--tblr-info-lt); stroke: var(--tblr-info)', 'stroke-width': 1 }),
        svgEl('text', { x: nx + 16, y: ny + 11, 'text-anchor': 'middle', 'font-size': 8.5, 'font-weight': 700, class: 'text-info', fill: 'currentColor' }, 'NAT'));
        if (canOpenNat) {
          const openNat = e => { e.stopPropagation(); onEditZone(z.id); };
          natPill.addEventListener('click', openNat);
          natPill.addEventListener('keydown', onActivate(openNat));
        }
        g.append(natPill);
      }
      // Subtle blocked-packets counter badge — clickable to inspect `zone -> Router` in the Path Inspector.
      if (z.blocked_from?.packets > 0) {
        const bTxt = `${fmtNum(z.blocked_from.packets)} ✕`;
        const bw = Math.max(36, bTxt.length * 5.6 + 14);
        const bx = p.x + zoneBox.hw - bw + 2, by = p.y + zoneBox.hh - 8;
        const canInspect = Boolean(onInspect);
        const blkPill = svgEl('g', {
          class: `fw-zone-badge${canInspect ? ' cursor-pointer' : ''}`,
          ...(canInspect ? { role: 'button', tabindex: 0 } : {}),
        },
        svgEl('title', {}, canInspect
          ? t('{n} packets refused from zone "{zone}" to Router — click to inspect {zone} → Router', { n: fmtNum(z.blocked_from.packets), zone: z.name })
          : t('{n} packets refused from zone "{zone}" to Router', { n: fmtNum(z.blocked_from.packets), zone: z.name })),
        svgEl('rect', { x: bx, y: by, width: bw, height: 16, rx: 8, style: 'fill: var(--tblr-bg-surface)' }),
        svgEl('rect', { x: bx, y: by, width: bw, height: 16, rx: 8, style: 'fill: var(--tblr-danger-lt); stroke: var(--tblr-danger)', 'stroke-width': 1 }),
        svgEl('text', { x: bx + bw / 2, y: by + 11, 'text-anchor': 'middle', 'font-size': 8.5, 'font-weight': 700, class: 'text-danger', fill: 'currentColor' }, bTxt));
        if (canInspect) {
          const openBlk = e => { e.stopPropagation(); onInspect(z.name, ROUTER); };
          blkPill.addEventListener('click', openBlk);
          blkPill.addEventListener('keydown', onActivate(openBlk));
        }
        g.append(blkPill);
      }
      const pick = () => onFocus(isSel ? null : z.name);
      makeDraggable(g, z.name, p.x, p.y, zoneBox, pick);
      g.addEventListener('keydown', onActivate(pick));
      nodesLayer.append(g);
    }
  }

  const zoomLabel = h('span', { className: 'px-2 small text-secondary' }, '100%');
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

  // Highlights the SVG arrow(s) matching `pathKey` ("src>dest") when hovering a matrix cell, dimming others slightly.
  const highlight = pathKey => {
    for (const g of edgesLayer.querySelectorAll('[data-fw-path]')) {
      const match = pathKey && g.getAttribute('data-fw-path') === pathKey;
      g.style.opacity = !pathKey ? '' : match ? '1' : '0.22';
      const line = g.querySelectorAll('path')[1];
      if (line) line.setAttribute('stroke-width', match ? '3.2' : (focused ? '2.2' : '1.7'));
    }
  };

  return { svg, pills, highlight };
}
