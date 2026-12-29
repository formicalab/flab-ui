// The traffic map of the Routing page: this router on the left and its exits on the right (the internet, remote
// networks, VPN tunnels, local networks and what is dropped), with packets moving to each exit. Every destination is a
// button that follows a packet there. The exits come from exitGroups() in model.js.
//
// The connectors use a 0..100 viewBox stretched over the whole column, so every exit cell has the same height (a grid with
// equal rows, padding instead of gaps): an exit's vertical center is then exactly (index + 0.5) / count of the column.
import { h, svgEl } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { packets } from '../../core/packets.js';
import { badge, cardHead } from '../../core/ui.js';
import { linkTo } from './parts.js';
import { ORIGINS, exampleQuery, originOf } from './model.js';
import { t, tn } from '../../core/i18n.js';

// Destinations shown on an exit before "+N more".
const MAX_CHIPS = 8;

// How each kind of exit looks.
const KINDS = {
  internet: { iconName: 'globe2', color: 'primary', label: 'The internet' },
  remote: { iconName: 'arrow-left-right', color: 'purple', label: 'Remote networks' },
  vpn: { iconName: 'shield-lock', color: 'cyan', label: 'VPN tunnels' },
  lan: { iconName: 'network', color: 'green', label: 'Local networks' },
  drop: { iconName: 'x-circle', color: 'red', label: 'Dropped' },
};

// The name of a destination on a chip; the default route is "everything else".
const chipText = r => (r.len === 0 ? (r.family === 6 ? t('everything else (IPv6)') : t('everything else')) : r.prefix);

// One destination of an exit: a button in the color of its origin that follows a packet there. A destination that only
// some of the exit's devices carry says which.
function chip(r, nav, group) {
  const origin = ORIGINS[originOf(r)];
  const devs = [...new Set(r.nexthops.map(n => n.dev).filter(Boolean))];
  const only = devs.length && devs.length < group.devs.length ? ` (${devs.join(' + ')})` : '';
  return h('button', {
    type: 'button', className: `rt-chip badge bg-${origin.color}-lt border-0 cursor-pointer${r.len === 0 ? ' fw-bold' : ' font-monospace'}`,
    title: t('{origin}: follow a packet there', { origin: t(origin.label) }) + only, onclick: () => nav.lookup(exampleQuery(r)),
  }, chipText(r));
}

// One exit as a card with a colored edge.
function exitCard(group, nav) {
  const kind = KINDS[group.kind];
  const dests = [...group.destinations].sort((a, b) => (b.len === 0) - (a.len === 0) || a.family - b.family || a.len - b.len);
  const more = dests.length - MAX_CHIPS;
  const names = group.kind === 'drop' ? t('Nowhere') : group.names.join(' + ');
  const sharing = group.destinations.some(r => r.nexthops.length > 1);
  const card = h('div', { className: `rt-exit card card-sm flex-fill mb-0${group.down ? ' bg-danger-lt' : ''}` },
    h('div', { className: `card-status-start bg-${group.down ? 'danger' : kind.color}` }),
    h('div', { className: 'card-body d-flex flex-wrap align-items-center column-gap-3 row-gap-2' },
      h('span', { className: `avatar bg-${kind.color}-lt flex-shrink-0` }, icon(kind.iconName, 22)),
      h('div', { className: 'rt-exit-name min-w-0' },
        h('div', { className: 'subheader' }, t(kind.label)),
        h('div', { className: 'fw-bold fs-3 text-break' }, group.kind === 'drop' || !group.devs.length ? names : linkTo(names, 'Show this interface', () => nav.openInterface(group.names[0]))),
        h('div', { className: 'small text-secondary font-monospace text-break' }, group.devs.join(' + ')),
        h('div', { className: 'badge-list mt-1' },
          sharing ? badge(t('load shared'), 'info', 'Traffic is split over several next hops') : null,
          group.down ? badge(t('down'), 'danger', 'Every next hop of this exit is down') : null)),
      h('div', { className: 'rt-exit-dests badge-list flex-fill justify-content-start' },
        dests.slice(0, MAX_CHIPS).map(r => chip(r, nav, group)),
        more > 0 ? linkTo(t('+{n} more', { n: more }), 'Show them in All routes', () => nav.openAll({ q: group.devs[0] ?? '', table: 'main' }), 'small') : null)));
  card.dataset.rtExit = group.key;
  return h('div', { className: 'd-flex py-1' }, card);
}

// The connectors from the router to each exit.
function links(groups) {
  const svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'rt-links w-100 h-100 d-block', 'aria-hidden': 'true' });
  groups.forEach((group, i) => {
    const y = ((i + 0.5) / groups.length * 100).toFixed(2);
    const d = `M0,50 C50,50 50,${y} 100,${y}`;
    const dead = group.down || group.kind === 'drop';
    const color = dead ? 'danger' : KINDS[group.kind].color;
    svg.append(svgEl('path', {
      d, class: `text-${color}`, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, opacity: 0.45, 'vector-effect': 'non-scaling-stroke',
      ...(dead ? { 'stroke-dasharray': '4 6' } : {}),
    }));
    if (!dead) svg.append(...packets(d, { cls: `text-${color}` }));
  });
  return h('div', { className: 'rt-map-links d-none d-lg-block flex-shrink-0' }, svg);
}

// The map card for the exits `groups`.
export function mapCard(groups, nav) {
  const destinations = groups.reduce((n, g) => n + g.destinations.length, 0);
  const router = h('div', { className: 'rt-router align-self-center flex-shrink-0 border border-primary rounded-3 bg-surface-secondary p-3 d-flex flex-column align-items-center gap-1 text-center mx-auto mx-lg-0 mb-3 mb-lg-0' },
    icon('router', 40, 'text-primary'),
    h('div', { className: 'fw-bold' }, t('This router')),
    h('div', { className: 'small text-secondary' }, t('picks the exit by the destination address')));
  return h('div', { className: 'card rt-map' },
    cardHead({ iconName: 'diagram-2', title: t('Where your traffic goes'), subtitle: tn('{n} destination · click one to follow a packet there', '{n} destinations · click one to follow a packet there', destinations) }),
    h('div', { className: 'card-body d-flex flex-column flex-lg-row align-items-stretch' },
      groups.length ? [router, links(groups), h('div', { className: 'rt-exits d-grid flex-fill min-w-0' }, groups.map(g => exitCard(g, nav)))]
        : h('div', { className: 'text-secondary' }, t('The main table has no routes.'))));
}
