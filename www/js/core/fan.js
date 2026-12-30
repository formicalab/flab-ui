// A fan-out map, drawn the same way by the Routing page and the Overview: a hub at the left, a card per row at the right and a curved line from the hub to each
// card, with packets moving along it. The lines use a 0..100 viewBox stretched over the whole column and follow the middles of the cards as they are laid out.
import { h, svgEl } from './dom.js';
import { icon } from './icons.js';
import { packets } from './packets.js';

// The line from the hub to a card whose middle is at `y` (0..100), and the way back.
const curves = y => [`M0,50 C50,50 50,${y} 100,${y}`, `M100,${y} C50,${y} 50,50 0,50`];

// The lines of the rows: [{ card, color, dead, flow: 'out' | 'in' | 'both' | null, width }]; `out` moves the packets from the hub to the card. A dead row's line is
// dashed. Returns the column and `place(ys)`, which moves the lines to the middles of the cards.
function lines(rows) {
  const svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'fl-fan-svg w-100 h-100 d-block', 'aria-hidden': 'true' });
  const drawn = rows.map((r, i) => {
    const [d, back] = curves(((i + 0.5) / rows.length * 100).toFixed(2));
    const line = svgEl('path', {
      d, class: `text-${r.color}`, fill: 'none', stroke: 'currentColor', 'stroke-width': r.width ?? 1.5, opacity: 0.45, 'vector-effect': 'non-scaling-stroke',
      ...(r.dead ? { 'stroke-dasharray': '4 6' } : {}),
    });
    const dots = !r.dead && r.flow ? packets(r.flow === 'in' ? back : d, { both: r.flow === 'both', cls: `text-${r.color}` }) : [];
    svg.append(line, ...dots);
    return { line, dots, inward: r.flow === 'in' };
  });
  const place = ys => drawn.forEach(({ line, dots, inward }, i) => {
    const [d, back] = curves(ys[i]);
    line.setAttribute('d', d);
    for (const dot of dots) dot.setAttribute('d', inward ? back : d);
  });
  return { column: h('div', { className: 'fl-fan-links d-none d-lg-block flex-shrink-0' }, svg), place };
}

// A row's card with a colored edge: an avatar, a small heading over the name and what it is, badges, and the body beside them.
export function fanCard({ color, edge = color, tint = '', iconName, heading, name, note = null, badges = [], body, cls = '' }) {
  return h('div', { className: `${cls} card card-sm flex-fill mb-0${tint}`.trim() },
    h('div', { className: `card-status-start bg-${edge}` }),
    h('div', { className: 'card-body d-flex flex-wrap align-items-center column-gap-3 row-gap-2' },
      h('span', { className: `avatar bg-${color}-lt flex-shrink-0` }, icon(iconName, 22)),
      h('div', { className: 'fl-fan-name min-w-0' },
        h('div', { className: 'subheader' }, heading),
        h('div', { className: 'fw-bold fs-3 text-break' }, name),
        note ? h('div', { className: 'small text-secondary text-break' }, note) : null,
        h('div', { className: 'badge-list mt-1' }, badges)),
      body));
}

// The hub's box with its `content`, in the frame color `tone`.
export const fanHub = (tone, ...content) => h('div', {
  className: `fl-fan-hub align-self-center flex-shrink-0 border border-${tone} rounded-3 bg-surface-secondary p-3 d-flex flex-column align-items-center gap-1 text-center mx-auto mx-lg-0 mb-3 mb-lg-0`,
}, content);

// The hub beside the cards of `rows`; narrow screens stack them without the lines.
export function fanMap(hub, rows) {
  const grid = h('div', { className: 'fl-fan-rows d-grid align-content-start flex-fill min-w-0' }, rows.map(r => h('div', { className: 'd-flex py-1' }, r.card)));
  const fan = lines(rows);
  const follow = new ResizeObserver(() => {
    if (grid.offsetHeight) fan.place([...grid.children].map(c => ((c.offsetTop - grid.offsetTop + c.offsetHeight / 2) / grid.offsetHeight * 100).toFixed(2)));
  });
  for (const el of [grid, ...grid.children]) follow.observe(el);
  return h('div', { className: 'd-flex flex-column flex-lg-row align-items-stretch' }, hub, fan.column, grid);
}
