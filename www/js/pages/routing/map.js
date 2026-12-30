// The traffic map of the Routing page: this router on the left and its exits on the right (the internet, remote
// networks, VPN tunnels, local networks and what is dropped), with packets moving to each exit. Every destination is a
// button that follows a packet there. The exits come from exitGroups() in model.js; core/fan.js draws the map.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { fanCard, fanHub, fanMap } from '../../core/fan.js';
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
  const card = fanCard({
    cls: 'rt-exit', color: kind.color, edge: group.down ? 'danger' : kind.color, tint: group.down ? ' bg-danger-lt' : '', iconName: kind.iconName, heading: t(kind.label),
    name: group.kind === 'drop' || !group.devs.length ? names : linkTo(names, 'Show this interface', () => nav.openInterface(group.names[0])),
    note: h('span', { className: 'font-monospace' }, group.devs.join(' + ')),
    badges: [sharing ? badge(t('load shared'), 'info', 'Traffic is split over several next hops') : null,
      group.down ? badge(t('down'), 'danger', 'Every next hop of this exit is down') : null],
    body: h('div', { className: 'rt-exit-dests badge-list flex-fill justify-content-start' },
      dests.slice(0, MAX_CHIPS).map(r => chip(r, nav, group)),
      more > 0 ? linkTo(t('+{n} more', { n: more }), 'Show them in All routes', () => nav.openAll({ q: group.devs[0] ?? '', table: 'main' }), 'small') : null),
  });
  card.dataset.rtExit = group.key;
  return card;
}

// The map card for the exits `groups`.
export function mapCard(groups, nav) {
  const destinations = groups.reduce((n, g) => n + g.destinations.length, 0);
  const router = () => fanHub('primary',
    icon('router', 40, 'text-primary'),
    h('div', { className: 'fw-bold' }, t('This router')),
    h('div', { className: 'small text-secondary' }, t('picks the exit by the destination address')));
  return h('div', { className: 'card rt-map' },
    cardHead({ iconName: 'diagram-2', title: t('Where your traffic goes'), subtitle: tn('{n} destination · click one to follow a packet there', '{n} destinations · click one to follow a packet there', destinations) }),
    h('div', { className: 'card-body' },
      groups.length ? fanMap(router(), groups.map(g => {
        const dead = g.down || g.kind === 'drop';
        return { card: exitCard(g, nav), color: dead ? 'danger' : KINDS[g.kind].color, dead, flow: 'out' };
      })) : h('div', { className: 'text-secondary' }, t('The main table has no routes.'))));
}
