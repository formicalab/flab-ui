// The pictures of a next-hop lookup: the path the packet takes (with packet dots) and the walk through the policy rules
// that led to the route, saying at each rule why it did or did not decide. The walk comes from trace() in model.js.
import { h, svgEl } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { packets } from '../../core/packets.js';
import { badge, mono } from '../../core/ui.js';
import { linkTo, originBadge } from './parts.js';
import { originOf, routeKey, tableLabel, winReason } from './model.js';
import { conditionText } from './rules.js';
import { t, tn } from '../../core/i18n.js';

// Candidate routes of one table listed in a step before "+N more".
const MAX_CANDIDATES = 4;

//#region The path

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

// Where the packet goes, as a row of stops: who sends it, the table that decided, the exit, the next hop, the destination.
export function pathStrip(res, v, walk, names) {
  const nodes = [res.iif
    ? stop('laptop', res.src, t('arrives on {device}', { device: res.iif }), 'secondary')
    : stop('router', t('This router'), res.src ? t('as {source}', { source: res.src }) : t('sends the packet'))];
  const decided = walk?.agrees ? walk.winner : null;
  if (v.verdict === 'forward') {
    nodes.push(stop('signpost-split', t('Table {name}', { name: v.table }), decided ? t('rule {priority}', { priority: decided.rule.priority }) : null));
    const logical = names.get(v.dev);
    nodes.push(stop('ethernet', logical ?? v.dev, logical && logical !== v.dev ? v.dev : t('exit interface')));
    if (v.nextHop) nodes.push(stop('arrow-left-right', v.nextHop, t('next hop')));
    nodes.push(stop('globe2', res.dst, t('destination'), 'success'));
  } else if (v.verdict === 'drop') {
    nodes.push(stop('x-circle', t('Dropped'), t('{type} route in table {name}', { type: v.route.type, name: v.table }), 'danger'));
  } else if (['local', 'broadcast', 'multicast', 'anycast'].includes(v.verdict)) {
    nodes.push(stop('router', res.dst, v.verdict === 'local' ? t('one of this router\'s addresses') : t('stays on this link'), 'success'));
  } else {
    nodes.push(stop('x-circle', t('No route'), t('the packet cannot leave'), 'danger'));
  }
  const color = v.verdict === 'drop' || v.verdict === 'none' ? 'danger' : 'primary';
  return h('div', { className: 'rt-path d-flex flex-column flex-md-row align-items-center align-items-md-start gap-3 gap-md-2' },
    nodes.flatMap((node, i) => (i ? [leg(color), node] : [node])));
}

//#endregion

//#region The walk through the rules

// What each step of the walk says, with its icon and color.
function stepMeta(step) {
  switch (step.status) {
    case 'unmatched': return { iconName: 'x-lg', color: 'secondary', text: t('Its conditions do not match this packet.') };
    case 'jumped': return { iconName: 'x-lg', color: 'secondary', text: t('Jumped over.') };
    case 'goto': return { iconName: 'arrow-down', color: 'info', text: t('Goes on at rule {n}.', { n: step.rule.goto }) };
    case 'empty': return { iconName: 'x-lg', color: 'secondary', text: t('The table is empty, so the next rule is tried.') };
    case 'noroute': return { iconName: 'x-lg', color: 'secondary', text: t('No route in the table covers the address, so the next rule is tried.') };
    case 'suppressed': return { iconName: 'x-lg', color: 'warning', text: t('The best match is too general for this rule, which ignores it.') };
    case 'throw': return { iconName: 'arrow-down', color: 'warning', text: t('A throw route: not here, the next rule is tried.') };
    case 'drop': return step.route
      ? { iconName: 'x-circle', color: 'danger', text: t('A {type} route matches: the packet is dropped and no other rule is tried.', { type: step.route.type }) }
      : { iconName: 'x-circle', color: 'danger', text: t('The rule itself drops the packet.') };
    default: return { iconName: 'check2', color: 'success', text: t('Route found: the lookup ends here.') };
  }
}

// The routes of the table that cover the address, the winner first, each with why it won or lost.
function candidateList(step, inventory, nav) {
  const [best] = step.candidates;
  if (!best) return null;
  const reasons = { only: t('the only route that covers the address'), longest: t('the most specific route (longest prefix)'), metric: t('same prefix, lowest metric') };
  const rows = step.candidates.slice(0, MAX_CANDIDATES).map((r, i) => {
    const won = i === 0 && step.status !== 'suppressed';
    const why = won ? reasons[winReason(step.candidates)] : i === 0 ? t('ignored by the rule') : r.len < best.len ? t('less specific') : t('higher metric');
    const hop = r.nexthops[0];
    const via = r.nexthops.length > 1
      ? t('{n} next hops: {list}', { n: r.nexthops.length, list: r.nexthops.map(n => n.dev ?? n.via).join(', ') })
      : [hop?.via ? `via ${hop.via}` : null, hop?.dev ? `dev ${hop.dev}` : null].filter(Boolean).join(' ') || r.type;
    const marked = inventory.find(x => routeKey(x) === routeKey(r) && !x.configState) ?? r;
    return h('div', { className: `rt-candidate d-flex flex-wrap align-items-center column-gap-3 row-gap-1 py-1${won ? '' : ' text-secondary'}` },
      icon(won ? 'check2' : 'x-lg', 16, won ? 'text-success' : 'text-secondary'),
      linkTo(r.len === 0 ? 'default' : r.prefix, 'Show this route in its table', () => nav.openTable(r.table, routeKey(r)), `font-monospace${won ? ' fw-bold' : ''}`),
      h('span', { className: 'small font-monospace' }, via),
      originBadge(originOf(marked)),
      r.metric != null ? h('span', { className: 'small' }, t('metric {metric}', { metric: r.metric })) : null,
      h('span', { className: 'small ms-auto' }, why));
  });
  const rest = step.candidates.length - MAX_CANDIDATES;
  return h('div', { className: 'border-top mt-2 pt-2' }, rows, rest > 0 ? h('div', { className: 'small text-secondary' }, tn('{n} more route covers the address.', '{n} more routes cover the address.', rest)) : null);
}

// One rule of the walk.
function stepItem(step, data, inventory, nav) {
  const meta = stepMeta(step);
  const { rule } = step;
  const active = step.status === 'hit' || step.status === 'drop';
  const table = rule.action === 'lookup' ? linkTo(tableLabel(rule.table, data.table_ids), 'Show this table', () => nav.openTable(rule.table), 'fw-bold') : badge(rule.action, 'danger');
  return h('li', { className: `timeline-event rt-step rt-step-${step.status}` },
    h('div', { className: `timeline-event-icon bg-${meta.color}-lt` }, icon(meta.iconName, 18)),
    h('div', { className: `card card-sm timeline-event-card${active ? ` border-${meta.color}` : ''}` }, h('div', { className: 'card-body' },
      h('div', { className: `d-flex flex-wrap align-items-center column-gap-2${active ? '' : ' text-secondary'}` },
        linkTo(t('Rule {priority}', { priority: rule.priority }), 'Show this rule', () => nav.openRule(rule.family, rule.priority), 'fw-bold'),
        h('span', {}, conditionText(rule)), icon('arrow-right', 14), table),
      h('div', { className: active ? 'fw-medium' : 'small text-secondary' }, meta.text),
      active || step.status === 'suppressed' || step.status === 'throw' ? candidateList(step, inventory, nav) : null)));
}

// Several rules in a row whose conditions do not match, as one step with a link to each.
function skippedItem(steps, nav) {
  return h('li', { className: 'timeline-event rt-step rt-step-unmatched' },
    h('div', { className: 'timeline-event-icon bg-secondary-lt' }, icon('x-lg', 18)),
    h('div', { className: 'card card-sm timeline-event-card' }, h('div', { className: 'card-body text-secondary' },
      h('div', { className: 'd-flex flex-wrap align-items-center column-gap-2' }, steps.map(({ rule }) => linkTo(t('Rule {priority}', { priority: rule.priority }), 'Show this rule', () => nav.openRule(rule.family, rule.priority)))),
      h('div', { className: 'small' }, t('Their conditions do not match this packet.')))));
}

// The rules in the order they were read up to the one that decided; a run of rules that do not match is one step, and
// the later rules are only counted.
export function ruleWalk(walk, data, inventory, nav) {
  const read = walk.steps.filter(s => s.status !== 'unread');
  const unread = walk.steps.length - read.length;
  const items = [];
  for (let i = 0; i < read.length;) {
    let j = i;
    while (j < read.length && read[j].status === 'unmatched') j++;
    if (j - i > 1) {
      items.push(skippedItem(read.slice(i, j), nav));
      i = j;
    } else {
      items.push(stepItem(read[i], data, inventory, nav));
      i++;
    }
  }
  return h('div', { className: 'rt-walk vstack gap-2' },
    h('div', { className: 'subheader' }, t('How the kernel got there')),
    walk.agrees ? null : h('div', { className: 'alert alert-warning mb-0 py-2' }, t('This step-by-step view, worked out from the listed rules and routes, does not fully match the kernel\'s answer. The answer above is the kernel\'s own.')),
    h('ul', { className: 'timeline mb-0' },
      items,
      unread ? h('li', { className: 'timeline-event rt-step-unread' },
        h('div', { className: 'timeline-event-icon bg-secondary-lt' }, mono('…')),
        h('div', { className: 'timeline-event-card text-secondary small py-2' }, tn('{n} later rule is never read.', '{n} later rules are never read.', unread))) : null));
}

//#endregion
