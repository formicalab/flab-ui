// Traffic on a diagram's line, drawn the same way everywhere: round dots ("packets") moving along it. A two-way link (a tunnel,
// a session, a call) sends them both ways; a one-way path, from its start to its end. The caller draws the line itself.
import { svgEl } from './dom.js';

// Dot diameter, spacing and speed in screen pixels: the stroke does not scale, so they look alike on a scaled or stretched diagram.
const SIZE = 6;
const GAP = 48;
const SPEED = 40;

// The dots for the path `d`, as elements to put after its line; they take the current text color and `cls` adds classes. There are
// none when the user asked the system for less motion.
export function packets(d, { both = false, cls = '' } = {}) {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return [];
  // The way back has another spacing, so the two streams do not all cross at once. Zero-length dashes with round caps are the dots.
  return (both ? [GAP, -GAP * 1.25] : [GAP]).map(step => {
    const gap = Math.abs(step);
    const dur = gap / SPEED;
    // Starting from the clock keeps the dots where they were when a poll redraws the diagram.
    const begin = `-${((performance.now() / 1000) % dur).toFixed(2)}s`;
    return svgEl('path', {
      d, class: `fl-packets ${cls}`.trim(), fill: 'none', stroke: 'currentColor', 'stroke-width': SIZE, 'stroke-linecap': 'round',
      'stroke-dasharray': `0 ${gap}`, 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none',
    }, svgEl('animate', { attributeName: 'stroke-dashoffset', from: 0, to: -step, dur: `${dur}s`, begin, repeatCount: 'indefinite' }));
  });
}
