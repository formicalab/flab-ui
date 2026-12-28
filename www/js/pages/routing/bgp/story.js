// "How routes flow": the path of BGP routes through this router, in both directions. What the neighbors send comes in
// through the sessions and the import filter into BIRD's table and on to the Linux kernel; what this router announces
// goes from its table through the export filter back to them. Each stage is a button to where it is explained; the dots
// move the way the routes do.
import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { cardHead } from '../../../core/ui.js';
import { fmtNum } from '../../../core/format.js';
import { leg } from '../../../core/path.js';
import { isUp, peerColor, peerLabels, cmpPrefix } from './util.js';
import { showFilterSource } from './config.js';
import { configOf, findBlock } from './configmodel.js';
import { t, tn } from '../../../core/i18n.js';

// `unique` also drops empty values; `sum` counts a missing figure as 0.
const unique = list => [...new Set(list.filter(Boolean))];
const sum = (list, f) => list.reduce((n, x) => n + (f(x) ?? 0), 0);

// One stage: an icon, what it is, its figure and a line of detail; a button when it leads somewhere.
function stage({ iconName, color = 'primary', title, value, sub, extra = null, onclick = null, hint = '' }) {
  return h(onclick ? 'button' : 'div', {
    ...(onclick ? { type: 'button', onclick, title: hint } : {}),
    className: `bgp-stage card card-sm mb-0${onclick ? ' card-link card-link-pop' : ''}`,
  }, h('div', { className: 'card-body d-flex flex-column align-items-center text-center gap-1 px-2' },
    h('span', { className: `avatar rounded-circle bg-${color}-lt` }, icon(iconName, 24)),
    h('div', { className: 'subheader' }, title),
    h('div', { className: 'h3 mb-0 text-break' }, value),
    sub ? h('div', { className: 'small text-secondary text-break' }, sub) : null,
    extra));
}

// A colored dot per peer with its short name, red when its session is down.
function sessionDots(data) {
  const labels = peerLabels(data.peers);
  return h('div', { className: 'd-flex flex-wrap justify-content-center gap-2 small' }, data.peers.map(p => h('span', { className: 'd-inline-flex align-items-center gap-1', title: `${p.name}: ${p.state}` },
    h('span', { className: `status-dot status-${isUp(p) ? peerColor(data, p.name) : 'red'}` }), labels.get(p.name))));
}

// The filters of one direction across the peers, as a stage that opens the first one in the configuration.
function filterStage(data, state, rerender, direction, value, sub) {
  const names = unique(data.peers.flatMap(p => p.channels.map(c => (direction === 'in' ? c.input_filter : c.output_filter))));
  const named = names.filter(n => n !== 'ACCEPT' && n !== 'REJECT');
  const config = configOf(data.config);
  const block = named.length ? findBlock(config, 'filter', named[0]) : null;
  return stage({
    iconName: 'shield-check', color: 'azure', title: direction === 'in' ? t('Import filter') : t('Export filter'), value, sub,
    extra: h('div', { className: 'small font-monospace text-break' }, names.length ? wrappable(names.join(', ')) : t('none')),
    onclick: block ? () => showFilterSource(state, rerender, named[0], block) : null, hint: t('Show the filter in the configuration'),
  });
}

// One direction: the stages and the legs between them. `spare` pads a shorter row so its stages line up with the longer one.
function row(label, stages, legOptions, spare = 0) {
  const gap = cls => h('div', { className: `bgp-flowleg d-none d-md-flex ${cls}`.trim() });
  return h('div', { className: 'vstack gap-2' },
    h('div', { className: 'subheader' }, label),
    h('div', { className: 'bgp-flowrow d-flex flex-column flex-md-row align-items-stretch gap-2 gap-md-0' },
      stages.flatMap((s, i) => {
        if (!i) return [s];
        const link = gap('');
        link.append(leg(legOptions.color, legOptions));
        return [link, s];
      }),
      Array.from({ length: spare }, () => [gap('invisible'), h('div', { className: 'bgp-stage invisible d-none d-md-block' })])));
}

// A name that may wrap after an underscore or before a prefix length.
const wrappable = text => text.split(/(?<=_)|(?=\/)/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]));

// The card. `ctx` is { state, rerender }.
export function storyCard(data, { state, rerender }) {
  if (!data.peers.length) return null;
  const up = data.peers.filter(isUp).length;
  const asns = unique(data.peers.map(p => p.neighbor_as));
  const channels = data.peers.flatMap(p => p.channels);
  const learned = unique(data.paths.map(p => p.prefix));
  const announced = unique(data.peers.flatMap(p => p.exported.map(e => e.prefix))).sort(cmpPrefix);
  const installed = unique(data.paths.filter(p => p.in_kernel).map(p => p.prefix));
  const multipath = unique(data.paths.filter(p => p.best && p.kernel_paths > 1).map(p => p.prefix));
  const accepted = sum(channels, c => c.routes?.imported);
  const dropped = sum(channels, c => (c.stats?.import_updates?.filtered ?? 0) + (c.stats?.import_updates?.rejected ?? 0));
  const blocked = sum(channels, c => c.stats?.export_updates?.filtered);
  const tables = unique(channels.map(c => c.table));
  const sources = unique(data.peers.flatMap(p => p.exported.map(e => e.protocol)));
  const go = id => () => state.showSection?.(id);
  const dead = !up;

  const neighbors = direction => stage({
    iconName: 'cloud', color: 'purple', title: t('Neighbors'), value: asns.map(a => `AS ${a}`).join(', '),
    sub: direction === 'in' ? tn('offer {n} prefix', 'offer {n} prefixes', learned.length) : tn('receive {n} prefix', 'receive {n} prefixes', announced.length),
    onclick: go(direction === 'in' ? 'failover' : 'announced'), hint: direction === 'in' ? t('Show who carries what') : t('Show what is announced'),
  });
  const sessions = () => stage({
    iconName: 'arrow-left-right', color: up === data.peers.length ? 'green' : 'red', title: t('Sessions'), value: t('{up} of {total} up', { up, total: data.peers.length }),
    extra: sessionDots(data), onclick: go('sessions'), hint: t('Compare the sessions'),
  });

  return h('div', { className: 'card bgp-story' },
    cardHead({ iconName: 'diagram-2', title: t('How routes flow'), subtitle: t('What the neighbors send, and what this router sends back. Click a stage to see it.') }),
    h('div', { className: 'card-body vstack gap-4' },
      row(t('Learned: from the neighbors to the forwarding table'), [
        neighbors('in'),
        sessions(),
        filterStage(data, state, rerender, 'in', tn('{n} route in', '{n} routes in', accepted, { n: fmtNum(accepted) }), tn('{n} update dropped', '{n} updates dropped', dropped, { n: fmtNum(dropped) })),
        stage({ iconName: 'list-ul', title: t('BIRD table'), value: tables.join(', ') || '–', sub: t('{routes} routes for {prefixes} prefixes', { routes: fmtNum(data.daemon.routes), prefixes: fmtNum(data.daemon.prefixes) }), onclick: go('routes'), hint: t('Show the learned routes') }),
        stage({ iconName: 'cpu', color: 'green', title: t('Linux kernel'), value: tn('{n} prefix', '{n} prefixes', installed.length), sub: tn('{n} load-shared', '{n} load-shared', multipath.length), onclick: () => state.openKernel?.(), hint: t('Show them in the routing table') }),
      ], { color: dead ? 'danger' : 'primary', dead }),
      row(t('Announced: from this router back to the neighbors'), [
        neighbors('out'),
        sessions(),
        filterStage(data, state, rerender, 'out', tn('{n} route out', '{n} routes out', announced.length), tn('{n} update blocked', '{n} updates blocked', blocked, { n: fmtNum(blocked) })),
        stage({ iconName: 'megaphone', color: 'orange', title: t('Offered to them'), value: announced.length ? wrappable(announced.slice(0, 3).join(', ') + (announced.length > 3 ? ` +${announced.length - 3}` : '')) : '–', sub: sources.length ? t('from {protocols}', { protocols: sources.join(', ') }) : null, onclick: go('protocols'), hint: t('Show the BIRD protocols') }),
      ], { color: dead ? 'danger' : 'orange', dead, reverse: true }, 1)));
}
