// The VPN map of the overview: this router on the left, one label per tunnel in the middle and, on the right, what the
// tunnels lead to. Packet dots move on the tunnels that are up; a tunnel that is down, or switched off in the what-if,
// is dashed. A tunnel (line or label) opens its page.
import { h, onActivate, svgEl } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { packets } from '../../core/packets.js';
import { fmtBps } from '../../core/format.js';
import { connTitle } from './names.js';
import { rateOf } from './rates.js';

const W = 880;
const ROW = 54, GAP = 16;
const HUB = { x: 8, w: 150 };
const PILL = { x: 320, w: 190, h: 40 };
const SITE = { x: 650, w: 222 };

// SVG text neither wraps nor truncates: at most `n` characters, the last one an ellipsis.
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const text = (x, y, value, { size = 12, weight = 400, fill = 'var(--tblr-body-color)', anchor = 'middle' } = {}) =>
  svgEl('text', { x, y, 'text-anchor': anchor, 'font-size': size, 'font-weight': weight, style: `fill: ${fill}` }, value);

// 'up', 'down' or 'failed' (switched off in the what-if).
const tunnelState = (conn, failed) => (failed.has(conn.key) ? 'failed' : conn.state === 'ESTABLISHED' ? 'up' : 'down');

const TONE = { up: 'success', down: 'danger', failed: 'warning' };

// `groups` are [{ conns, title, sub, takeover }] (takeover: the line shown once the group's own tunnels are gone but
// standby ones help); `failed` holds the keys switched off; `open(conn)` shows a connection's page.
export function vpnMap(groups, failed, open) {
  const conns = groups.flatMap(g => g.conns);
  if (!conns.length) return null;
  const rows = [];
  let y = 8;
  for (const group of groups) {
    const top = y;
    for (const conn of group.conns) {
      rows.push({ conn, y: y + ROW / 2 });
      y += ROW;
    }
    group.top = top;
    group.bottom = y;
    y += GAP;
  }
  const H = Math.max(120, y - GAP + 8);
  const hubY = H / 2;
  const from = HUB.x + HUB.w;
  const mid = (from + PILL.x) / 2;

  const edges = rows.map(({ conn, y: cy }) => {
    const state = tunnelState(conn, failed);
    const tone = TONE[state];
    const d = `M${from} ${hubY} C${mid} ${hubY}, ${mid} ${cy}, ${PILL.x} ${cy} L${SITE.x} ${cy}`;
    const go = () => open(conn);
    const g = svgEl('g', { class: `text-${tone} cursor-pointer ipsec-edge ipsec-edge-${state}`, role: 'button', tabindex: 0 });
    g.addEventListener('click', go);
    g.addEventListener('keydown', onActivate(go));
    const sub = [conn.ike?.remote_host ?? conn.config.remote_addrs[0] ?? '%any', conn.ike?.nat || conn.ike?.floated ? 'NAT-T' : null].filter(Boolean).join(' · ');
    const rate = state === 'up' ? rateOf(conn) : null;
    g.append(...[
      svgEl('title', {}, t('Show everything about {name}', { name: connTitle(conn) })),
      svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': 16 }),
      svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, opacity: 0.55, 'stroke-dasharray': state === 'up' ? null : '6 5' }),
      ...(state === 'up' ? packets(d, { both: true }) : []),
      svgEl('rect', { x: PILL.x, y: cy - PILL.h / 2, width: PILL.w, height: PILL.h, rx: 8, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1.5, 'stroke-dasharray': state === 'up' ? null : '4 3' }),
      text(PILL.x + PILL.w / 2, cy - 3, clip(connTitle(conn), 24), { size: 12.5, weight: 700 }),
      text(PILL.x + PILL.w / 2, cy + 13, state === 'failed' ? t('simulated failure') : state === 'down' ? t('down') : sub, { size: 10.5, fill: state === 'up' ? 'var(--tblr-secondary-color)' : 'currentColor' }),
      rate ? text((PILL.x + PILL.w + SITE.x) / 2, cy - 7, `↓ ${fmtBps(rate.rx)}  ↑ ${fmtBps(rate.tx)}`, { size: 10, fill: 'var(--tblr-secondary-color)' }) : null,
    ].filter(Boolean));
    return g;
  });

  const boxes = groups.map(group => {
    const states = group.conns.map(c => tunnelState(c, failed));
    const lost = states.every(s => s !== 'up');
    const tone = lost && !group.takeover ? 'danger' : states.some(s => s !== 'up') ? 'warning' : 'success';
    const top = group.top + 6, height = group.bottom - group.top - 12;
    const cy = top + height / 2;
    const sub = !lost ? group.sub : group.takeover ?? t('not reachable');
    return svgEl('g', { class: `ipsec-site ipsec-site-${tone}` },
      svgEl('rect', { x: SITE.x, y: top, width: SITE.w, height, rx: 10, style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${tone})`, 'stroke-width': 2 }),
      text(SITE.x + SITE.w / 2, cy - 4, clip(group.title, 28), { size: 13, weight: 700 }),
      text(SITE.x + SITE.w / 2, cy + 13, clip(sub, 42), { size: 10.5, fill: lost ? `var(--tblr-${tone})` : 'var(--tblr-secondary-color)' }));
  });

  const up = conns.filter(c => tunnelState(c, failed) === 'up').length;
  const hub = [
    svgEl('rect', { x: HUB.x, y: hubY - 32, width: HUB.w, height: 64, rx: 12, style: 'fill: var(--tblr-bg-surface); stroke: var(--tblr-primary)', 'stroke-width': 2.5 }),
    text(HUB.x + HUB.w / 2, hubY - 4, t('This router'), { size: 13.5, weight: 700 }),
    text(HUB.x + HUB.w / 2, hubY + 14, tn('{n} tunnel up', '{n} tunnels up', up), { size: 11, fill: 'var(--tblr-secondary-color)' }),
  ];
  return h('div', { className: 'overflow-auto' }, svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`, class: 'ipsec-map d-block mx-auto', role: 'img', 'aria-label': t('IPsec VPN topology map'),
  }, ...edges, ...boxes, ...hub));
}
