// The test packet of the traffic map: a dot sent along one path the way the verdict treats it, with the verdict in a pill
// beside the line. ACCEPT (and a port forward, MARK or NOTRACK) arrives, REJECT is refused at the destination, DROP
// vanishes short of it. With reduced motion only the pill and the mark of a refusal are shown.
import { svgEl } from '../../core/dom.js';

const CYCLE = 2.4;  // seconds of one send, repeated while shown

const TONE = { ACCEPT: 'success', REJECT: 'danger', DROP: 'body' };

// An <animate> of `attributeName` through `values` at `keyTimes` (shares of the cycle).
const animate = (attributeName, values, keyTimes, begin) => svgEl('animate', { attributeName, values, keyTimes, dur: `${CYCLE}s`, begin, repeatCount: 'indefinite' });
// Motion along `path`: at each of `keyTimes` the element is at the share `keyPoints` of the way.
const motion = (path, keyPoints, keyTimes, begin) => svgEl('animateMotion', { path, keyPoints, keyTimes, calcMode: 'linear', dur: `${CYCLE}s`, begin, repeatCount: 'indefinite' });

// The moving packet; `animations` are SMIL children (animate, motion).
const dot = (color, ...animations) => svgEl('circle', { r: 6, style: `fill: var(--tblr-${color}); stroke: var(--tblr-bg-surface)`, 'stroke-width': 2 }, ...animations);

// The red X centered at the point where a packet is stopped.
const cross = ({ x, y }, ...animations) => svgEl('path', {
  d: `M${x - 6} ${y - 6} l12 12 m0 -12 l-12 12`, fill: 'none', style: 'stroke: var(--tblr-danger)', 'stroke-width': 3, 'stroke-linecap': 'round',
}, ...animations);

// The verdict beside the middle of the line, on the side facing up.
function verdictPill(line, len, verdict, label) {
  const a = line.getPointAtLength(len / 2 - 2), b = line.getPointAtLength(len / 2 + 2);
  const n = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let nx = -(b.y - a.y) / n, ny = (b.x - a.x) / n;
  if (ny > 0 || (ny === 0 && nx < 0)) { nx = -nx; ny = -ny; }
  const w = label.length * 8 + 18;
  // Far enough from the line that a pill next to a steep one does not cover it.
  const off = 24 + Math.abs(nx) * (w / 2 - 10);
  const x = (a.x + b.x) / 2 + nx * off, y = (a.y + b.y) / 2 + ny * off;
  const tone = TONE[verdict] ?? 'info';
  return svgEl('g', { class: 'fw-verdict' },
    svgEl('rect', { x: x - w / 2, y: y - 11, width: w, height: 22, rx: 11, style: `fill: var(--tblr-${tone === 'body' ? 'body-color' : tone})` }),
    svgEl('text', { x, y: y + 4.5, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, style: `fill: var(--tblr-${tone === 'body' ? 'bg-surface' : `${tone}-fg`}, #fff)` }, label));
}

// The elements that show `verdict` for a packet sent along the path element `line`; `begin` is the SVG time they start at
// and `label` the text of the pill.
export function testPacket(line, verdict, begin, label = verdict) {
  const d = line.getAttribute('d');
  const len = line.getTotalLength();
  const pill = verdictPill(line, len, verdict, label);
  const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const end = line.getPointAtLength(len);
  const short = line.getPointAtLength(len * 0.72);
  if (still) return verdict === 'DROP' ? [cross(short), pill] : verdict === 'REJECT' ? [cross(end), pill] : [pill];
  if (verdict === 'DROP') {
    return [
      dot('primary', motion(d, '0;0.72;0.72', '0;0.55;1', begin), animate('opacity', '1;1;0;0', '0;0.55;0.7;1', begin)),
      cross(short, animate('opacity', '0;0;1;1;0', '0;0.55;0.65;0.9;1', begin)),
      pill,
    ];
  }
  if (verdict === 'REJECT') {
    return [
      dot('primary', motion(d, '0;1;1', '0;0.55;1', begin), animate('opacity', '1;1;0;0', '0;0.55;0.6;1', begin)),
      cross(end, animate('opacity', '0;0;1;1;0', '0;0.54;0.55;0.9;1', begin)),
      pill,
    ];
  }
  return [
    dot('primary', motion(d, '0;1;1', '0;0.6;1', begin), animate('opacity', '1;1;0;0', '0;0.6;0.85;1', begin)),
    svgEl('circle', { cx: end.x, cy: end.y, r: 6, fill: 'none', style: `stroke: var(--tblr-${TONE[verdict] ?? 'info'})`, 'stroke-width': 2 },
      animate('r', '6;6;16;16', '0;0.6;0.85;1', begin), animate('opacity', '0;0;1;0;0', '0;0.59;0.6;0.85;1', begin)),
    pill,
  ];
}
