// Small pieces the cards of the Overview share: an outline chip and Tabler's progress bar.
import { h } from '../../core/dom.js';

// A small outline badge for a fact such as a partition or a file system type.
export const chip = (text, title = '') => h('span', { className: 'badge badge-outline text-secondary', title }, text);

// A router-reported percentage as a number clamped to 0-100, so an odd value cannot add CSS declarations to the style string.
const barValue = v => Math.min(100, Math.max(0, Number(v) || 0));

// Tabler's progress bar (https://docs.tabler.io/ui/components/progress) for a percentage; `color` is a bg-* class or nothing.
export function progress(label, value, color = '', size = 'progress-sm') {
  const bar = h('div', { className: `progress-bar ${color}`.trim(), style: `width:${barValue(value)}%`, role: 'progressbar', ariaLabel: label });
  bar.setAttribute('aria-valuenow', String(Math.round(barValue(value))));
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  return h('div', { className: `progress ${size}` }, bar);
}
