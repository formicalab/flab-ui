// Pure SVG tunnel topology diagram for Cloudflare Tunnel (#cloudflared):
// 3-tier layout (Local origin services <-> This router / cloudflared <-> Cloudflare Edge PoPs) when ingress rules
// are known, or 2-tier (This router <-> Cloudflare Edge PoPs) otherwise, with bidirectional arrows & animated dots.
import { t, tn } from '../../core/i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

const prefersReducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

function packetDot(pathId, dur = 2.6, delay = 0, reverse = false) {
  const attrs = { dur: `${dur}s`, begin: `${delay.toFixed(2)}s`, repeatCount: 'indefinite' };
  if (reverse) { attrs.keyPoints = '1;0'; attrs.keyTimes = '0;1'; attrs.calcMode = 'linear'; }
  const motion = svgEl('animateMotion', attrs, svgEl('mpath', { href: `#${pathId}` }));
  return svgEl('circle', { r: 2.5, fill: 'currentColor', opacity: 0.9 }, motion);
}

const trunc = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ''));

export function tunnelDiagram(data) {
  const running = Boolean(data.service?.running);
  const conns = data.connections ?? [];
  const rules = data.ingress?.rules ?? [];
  const hasIngress = rules.length > 0;
  const edgeNodes = conns.length ? conns : [{ index: 0, location: running ? 'Cloudflare Edge' : t('Disconnected'), protocol: data.config?.protocol || 'auto', ip: '' }];

  const W = hasIngress ? 900 : 720;
  const rowH = 62;
  const maxRows = Math.max(edgeNodes.length, hasIngress ? rules.length : 1, 2);
  const H = Math.max(176, maxRows * rowH + 40);
  const hubY = H / 2;
  const hubW = 166, hubH = 68;
  const hubX = hasIngress ? W / 2 : 132;
  const edgeW = 208, edgeH = 46;
  const edgeX = W - edgeW / 2 - 18;
  const origW = 224, origH = 46;
  const origX = origW / 2 + 18;
  const animate = running && !prefersReducedMotion();

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    style: 'width: 100%; max-width: 60rem; height: auto; display: block; margin: 0 auto',
    role: 'img',
    'aria-label': t('Cloudflare Tunnel topology diagram'),
  });

  svg.append(svgEl('defs', {},
    ['success', 'info', 'danger'].map(tone =>
      svgEl('marker', {
        id: `cf-topo-${tone}`, viewBox: '0 0 10 10', refX: 8, refY: 5,
        markerWidth: 5.5, markerHeight: 5.5, orient: 'auto-start-reverse', class: `text-${tone}`,
      }, svgEl('path', { d: 'M0 1 L9 5 L0 9 z', fill: 'currentColor' })))));

  const edgesG = svgEl('g', {});
  const nodesG = svgEl('g', {});
  svg.append(edgesG, nodesG);

  // Column labels
  if (hasIngress) {
    nodesG.append(svgEl('text', { x: origX, y: 15, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 600, style: 'fill: var(--tblr-secondary-color); letter-spacing: 0.04em' }, t('LOCAL SERVICES').toUpperCase()));
  }
  nodesG.append(svgEl('text', { x: edgeX, y: 15, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 600, style: 'fill: var(--tblr-secondary-color); letter-spacing: 0.04em' }, t('CLOUDFLARE EDGE').toUpperCase()));

  // Left tier: Local origin services -> Hub
  if (hasIngress) {
    const startX = origX + origW / 2;
    const endX = hubX - hubW / 2;
    const topY = (H - (rules.length - 1) * rowH) / 2 + 8;
    rules.forEach((rule, idx) => {
      const py = topY + idx * rowH;
      const tone = running ? 'info' : 'danger';
      const pathId = `cf-orig-${idx}`;
      const c1x = startX + (endX - startX) * 0.45;
      const c2x = startX + (endX - startX) * 0.55;
      const d = `M${startX} ${py.toFixed(1)} C${c1x.toFixed(1)} ${py.toFixed(1)}, ${c2x.toFixed(1)} ${hubY.toFixed(1)}, ${endX} ${hubY.toFixed(1)}`;
      const g = svgEl('g', { class: `text-${tone}` });
      g.append(svgEl('path', {
        id: pathId, d, fill: 'none', stroke: 'currentColor',
        'stroke-width': running ? 1.5 : 1.2,
        'stroke-dasharray': running ? null : '4 3',
        opacity: running ? 0.78 : 0.45,
        'marker-start': `url(#cf-topo-${tone})`,
        'marker-end': `url(#cf-topo-${tone})`,
      }));
      if (animate) {
        const phase = -(idx % 4) * 0.5;
        g.append(packetDot(pathId, 2.8, phase), packetDot(pathId, 2.8, phase - 1.4, true));
      }
      edgesG.append(g);

      nodesG.append(
        svgEl('rect', {
          x: origX - origW / 2, y: py - origH / 2, width: origW, height: origH, rx: 8,
          style: 'fill: var(--tblr-bg-surface); stroke: var(--tblr-info)', 'stroke-width': 1.3,
        }),
        svgEl('text', { x: origX, y: py - 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, style: 'fill: var(--tblr-body-color)' }, trunc(rule.hostname, 30)),
        svgEl('text', { x: origX, y: py + 12, 'text-anchor': 'middle', 'font-size': 10, style: 'fill: var(--tblr-secondary-color)' }, trunc(rule.service, 32)));
    });
  }

  // Right tier: Hub -> Cloudflare Edge PoPs
  const startX = hubX + hubW / 2;
  const endX = edgeX - edgeW / 2;
  const topY = (H - (edgeNodes.length - 1) * rowH) / 2 + 8;
  edgeNodes.forEach((conn, idx) => {
    const py = topY + idx * rowH;
    const up = running && conns.length > 0;
    const tone = up ? 'success' : 'danger';
    const pathId = `cf-edge-${idx}`;
    const c1x = startX + (endX - startX) * 0.45;
    const c2x = startX + (endX - startX) * 0.55;
    const d = `M${startX} ${hubY.toFixed(1)} C${c1x.toFixed(1)} ${hubY.toFixed(1)}, ${c2x.toFixed(1)} ${py.toFixed(1)}, ${endX} ${py.toFixed(1)}`;
    const g = svgEl('g', { class: `text-${tone}` });
    g.append(svgEl('path', {
      id: pathId, d, fill: 'none', stroke: 'currentColor',
      'stroke-width': up ? 1.8 : 1.3,
      'stroke-dasharray': up ? null : '5 4',
      opacity: up ? 0.88 : 0.55,
      'marker-start': `url(#cf-topo-${tone})`,
      'marker-end': `url(#cf-topo-${tone})`,
    }));
    if (up && animate) {
      const phase = -(idx % 4) * 0.45;
      g.append(packetDot(pathId, 2.4, phase), packetDot(pathId, 2.4, phase - 1.2, true));
    }
    const mx = (startX + endX) / 2, my = (hubY + py) / 2;
    const pillText = conns.length ? `#${conn.index} · ${(conn.protocol || 'auto').toUpperCase()}` : (running ? (conn.protocol || 'auto').toUpperCase() : t('Stopped'));
    const pw = Math.max(66, pillText.length * 6.2 + 14);
    g.append(
      svgEl('rect', { x: mx - pw / 2, y: my - 9, width: pw, height: 18, rx: 4, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1, 'stroke-dasharray': up ? null : '3 2' }),
      svgEl('text', { x: mx, y: my + 3.5, 'text-anchor': 'middle', 'font-size': 9.5, 'font-weight': 600, fill: 'currentColor' }, pillText));
    edgesG.append(g);

    const title = conn.location ? conn.location.toUpperCase() : 'Cloudflare Edge';
    const sub = conn.ip || (up ? t('HA edge connection') : t('no active link'));
    nodesG.append(
      svgEl('rect', {
        x: edgeX - edgeW / 2, y: py - edgeH / 2, width: edgeW, height: edgeH, rx: 8,
        style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${tone})`, 'stroke-width': 1.5,
      }),
      svgEl('text', { x: edgeX, y: py - 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, style: 'fill: var(--tblr-body-color)' }, trunc(title, 24)),
      svgEl('text', { x: edgeX, y: py + 12, 'text-anchor': 'middle', 'font-size': 10.5, style: 'fill: var(--tblr-secondary-color)' }, trunc(sub, 28)));
  });

  // Center hub (This router · cloudflared)
  const hubSub = running
    ? tn('{n} HA connection', '{n} HA connections', conns.length || 1)
    : t('Stopped');
  const verText = data.ingress?.version != null ? `v${data.version ?? '?'} · cfg #${data.ingress.version}` : (data.version ? `v${data.version}` : '');
  nodesG.append(
    svgEl('rect', {
      x: hubX - hubW / 2, y: hubY - hubH / 2, width: hubW, height: hubH, rx: 10,
      style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${running ? 'primary' : 'danger'})`, 'stroke-width': 2,
    }),
    svgEl('text', { x: hubX, y: hubY - 11, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, style: 'fill: var(--tblr-body-color)' }, 'cloudflared'),
    svgEl('text', { x: hubX, y: hubY + 5, 'text-anchor': 'middle', 'font-size': 10.5, style: 'fill: var(--tblr-secondary-color)' }, hubSub),
    verText ? svgEl('text', { x: hubX, y: hubY + 20, 'text-anchor': 'middle', 'font-size': 9.5, style: 'fill: var(--tblr-secondary-color)' }, trunc(verText, 24)) : null);

  return svg;
}
