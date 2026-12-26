// A packet's path as a row of stops joined by lines with packet dots, used by the pages that show where traffic goes.
import { h, svgEl } from './dom.js';
import { icon } from './icons.js';
import { packets } from './packets.js';

// A stop of the path: an icon in a circle with a title and a line under it.
export const stop = (iconName, title, sub, color = 'primary') => h('div', { className: 'rt-stop d-flex flex-column align-items-center text-center gap-1 flex-shrink-0' },
  h('span', { className: `avatar avatar-lg rounded-circle bg-${color}-lt` }, icon(iconName, 28)),
  h('div', { className: 'fw-bold text-break' }, title),
  sub ? h('div', { className: 'small text-secondary text-break' }, sub) : null);

// The line between two stops, with packets moving along it; hidden where the stops stack. `both` sends packets each way,
// `reverse` sends them right to left, and `dead` draws a dashed line with none.
export function leg(color = 'primary', { both = false, reverse = false, dead = false } = {}) {
  const d = reverse ? 'M100,5 L0,5' : 'M0,5 L100,5';
  const svg = svgEl('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: `rt-leg-svg w-100 text-${color}`, 'aria-hidden': 'true' },
    svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, opacity: 0.45, 'vector-effect': 'non-scaling-stroke', ...(dead ? { 'stroke-dasharray': '4 6' } : {}) }),
    ...(dead ? [] : packets(d, { both })));
  return h('div', { className: 'rt-leg flex-fill d-none d-md-flex align-items-center' }, svg);
}
