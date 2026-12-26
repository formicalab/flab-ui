// The "Ask" card of the Routing page: a destination (and optionally a source address and the interface a packet arrives
// on, which policy rules can match) goes in, and what the kernel would do with the packet comes out: a picture of its
// path, the walk through the policy rules that chose the route, and the details. The answer comes from `ip route get`
// (flab.routing lookup).
//
// The lookup is part of the page's poll: once a query is set, every refresh asks the kernel again, so the answer
// follows route changes (a failover shows up on its own). The form is not redrawn while one of its fields has
// focus (the page pauses polling then), and its text lives in the page's state.
import { h, onEnter } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { button, cardHead, datagrid, mono, muted } from '../../core/ui.js';
import { openTool, toolboxAvailable } from '../index.js';
import { DROPS, exampleQuery, interpret, isAddress, routeKey, routeText, rulesFor, tableLabel, trace } from './model.js';
import { linkTo } from './parts.js';
import { deviceLink } from './routelist.js';
import { pathStrip, ruleWalk } from './journey.js';
import { t } from '../../core/i18n.js';

// A rule as text ("rule 220: from any source").
function ruleText(rule) {
  const sel = rule.selectors.map(([k, v]) => (k === 'from' && v === 'all' ? t('from any source') : `${k} ${v}`)).join(', ');
  return sel ? t('rule {priority}: {selectors}', { priority: rule.priority, selectors: sel }) : t('rule {priority}', { priority: rule.priority });
}

// Checks the form and, when it is valid, makes it the page's query and asks for a fresh poll; otherwise
// shows what is wrong. `state.rerender` and `state.reload` are set by the page's controls.
function submit(state) {
  const f = state.form;
  const dst = f.dst.trim(), src = f.src.trim();
  state.formError = !isAddress(dst) ? t('Enter an IPv4 or IPv6 address to look up.')
    : src && !isAddress(src) ? t('The source must be an IPv4 or IPv6 address.')
      : f.iif && !src ? t('A packet that arrives on an interface needs a source address.') : null;
  if (state.formError) return state.rerender();
  state.query = { dst, src, iif: f.iif };
  state.reveal = true;
  state.reload();
}

// Forgets the query and the form.
function clear(state) {
  state.form = { dst: '', src: '', iif: '' };
  state.query = null;
  state.formError = null;
  state.rerender();
}

// The form: destination, optional source and arrival interface, and the buttons.
function form(state, devices) {
  // A labeled text input bound to state.form[key]; Enter submits the lookup.
  const field = (key, label, placeholder, title) => h('label', { className: 'rt-field col-12 col-md-6 col-xl', title },
    h('div', { className: 'form-label' }, label),
    h('input', {
      className: 'form-control font-monospace', type: 'text', placeholder, value: state.form[key], spellcheck: false, autocomplete: 'off',
      oninput: e => { state.form[key] = e.target.value; },
      onkeydown: onEnter(() => submit(state)),
    }));
  const iif = h('select', { className: 'form-select', onchange: e => { state.form.iif = e.target.value; } },
    h('option', { value: '' }, t('any / this router')), devices.map(d => h('option', { value: d }, d)));
  iif.value = state.form.iif;
  return h('div', { className: 'row g-3 align-items-end' },
    field('dst', t('Destination'), t('e.g. 1.1.1.1 or 2606:4700:4700::1111'), t('The address a packet is sent to')),
    field('src', t('From (optional)'), t('source address'), t('The source address of the packet; policy rules can depend on it')),
    h('label', { className: 'rt-field col-12 col-md-6 col-xl', title: t('The interface the packet arrives on, to simulate forwarded traffic') }, h('div', { className: 'form-label' }, t('Arrives on (optional)')), iif),
    h('div', { className: 'rt-actions col-12 col-md-6 col-xl-auto btn-list' }, button(t('Look up'), 'search', () => submit(state), 'btn-primary'), state.query ? button(t('Clear'), 'x-lg', () => clear(state)) : null),
    state.formError ? h('div', { className: 'rt-error col-12 text-danger d-flex align-items-center gap-2' }, icon('x-circle'), state.formError) : null);
}

// Buttons that ask about addresses taken from the router's own routes, one per exit.
function examples(groups, nav) {
  const queries = new Map();
  for (const g of groups) if (g.destinations[0]) { const q = exampleQuery(g.destinations[0]); if (q.dst && !queries.has(q.dst)) queries.set(q.dst, q); }
  if (!queries.size) return null;
  return h('div', { className: 'rt-examples d-flex flex-wrap align-items-center gap-2 mt-3' },
    h('span', { className: 'text-secondary' }, t('Try:')),
    [...queries.values()].slice(0, 5).map(q => h('button', { type: 'button', className: 'btn btn-sm btn-pill font-monospace', onclick: () => nav.lookup(q) }, q.dst)));
}

// The answer: a headline with what happens to the packet, its path, how the kernel got there, and the details.
function answer(data, state, ctx) {
  const { names, nav, inventory } = ctx;
  const res = data.lookup;
  const v = interpret(res, data.status.routes);
  const route = v.route ?? null;
  const verdictClass = { forward: 'ok', local: 'info', broadcast: 'info', multicast: 'info', anycast: 'info', drop: 'bad', none: 'bad', invalid: 'warn', error: 'warn' }[v.verdict];
  const headline = {
    forward: v.nextHop ? t('Next hop {address}', { address: v.nextHop }) : t('Directly connected'),
    local: t('Local address'), broadcast: t('Broadcast address'), multicast: t('Multicast address'), anycast: t('Anycast address'),
    drop: t('Dropped'), none: t('No route'), invalid: t('Cannot look this up'), error: t('The kernel refused the lookup'),
  }[v.verdict];
  const icons = { ok: 'arrow-right', info: 'info-circle', bad: 'x-circle', warn: 'exclamation-triangle' }[verdictClass];
  const tone = { ok: 'success', info: 'info', bad: 'danger', warn: 'warning' }[verdictClass];
  const walk = res.ok && !['invalid', 'error'].includes(v.verdict) ? trace(inventory, data.status.rules, { dst: res.dst, src: res.src, iif: res.iif, match: res.match }) : null;

  const rows = [];
  if (v.verdict === 'forward') {
    rows.push([t('Next hop'), v.nextHop ? mono(v.nextHop) : muted(t('none: the destination is on the link'))]);
    rows.push([t('Interface'), deviceLink(v.dev, names, nav)]);
    rows.push([t('Source address'), v.src ? mono(v.src) : muted(t('the packet keeps its own'))]);
  } else if (['local', 'broadcast', 'multicast', 'anycast'].includes(v.verdict)) {
    rows.push([t('Interface'), deviceLink(v.dev, names, nav)]);
    if (v.src) rows.push([t('Address'), mono(v.src)]);
  }
  if (route) {
    rows.push([DROPS.includes(route.type) ? t('Dropping route') : t('Matched route'), h('pre', { className: 'rt-route rt-prewrap font-monospace small text-body bg-body-secondary rounded p-2 mb-0' }, routeText(route)), true]);
    // The walk says which rule decided; without one, every rule that looks up the table is named.
    const rules = walk?.agrees && walk.winner?.route?.table === route.table ? [walk.winner.rule] : rulesFor(data.status, route.table).filter(r => r.family === route.family);
    rows.push([t('Routing table'), h('span', { className: 'd-inline-flex align-items-center flex-wrap gap-2' },
      mono(tableLabel(route.table, data.status.table_ids)),
      button(t('Show this table'), 'list-ul', () => nav.openTable(route.table, routeKey(route))))]);
    if (rules.length) rows.push([t('Chosen by'), h('span', {}, rules.map(r => h('div', {}, linkTo(ruleText(r), 'Show this rule', () => nav.openRule(r.family, r.priority)))))]);
  }
  if (v.paths > 1) {
    rows.push([t('Equal-cost paths'), h('span', {}, t('{n} next hops share the load: {list}. The kernel picks one per flow; this answer is the one it chose for this packet.', { n: v.paths, list: route.nexthops.map(n => n.via ?? n.dev).join(', ') })), true]);
  }
  // A packet that is forwarded can be tried for real: the Toolbox (an optional package) opens with the destination filled in.
  if (v.verdict === 'forward' && toolboxAvailable()) {
    rows.push([t('Try it'), h('span', { className: 'rt-try btn-list' },
      button('Ping', 'activity', () => openTool('ping', res.dst)), button('Traceroute', 'diagram-3', () => openTool('traceroute', res.dst)))]);
  }
  if (res.src || res.iif) {
    const text = res.src && res.iif ? t('a packet from {source} arriving on {device}', { source: res.src, device: res.iif })
      : res.src ? t('a packet from {source}', { source: res.src }) : t('a packet arriving on {device}', { device: res.iif });
    rows.push([t('Looked up as'), h('span', {}, text)]);
  }

  return h('div', { className: `rt-result card mt-4 ${verdictClass}` },
    h('div', { className: `card-status-top bg-${tone}` }),
    h('div', { className: 'card-body vstack gap-4' },
      h('div', {},
        h('div', { className: 'd-flex align-items-center flex-wrap gap-2' }, h('span', { className: `text-${tone} d-inline-flex` }, icon(icons, 28)), h('strong', { className: 'h2 mb-0' }, headline), h('span', { className: 'rt-for text-secondary fs-3' }, t('for {address}', { address: res.dst ?? '' }))),
        h('div', { className: 'text-secondary' }, v.text)),
      walk ? pathStrip(res, v, walk, names) : null,
      h('div', { className: 'row g-4' },
        walk ? h('div', { className: 'col-xxl-7' }, ruleWalk(walk, data.status, inventory, nav)) : null,
        rows.length ? h('div', { className: walk ? 'col-xxl-5' : 'col-12' }, datagrid(rows)) : null),
      res.raw ? h('details', { className: 'rt-raw', open: state.rawOpen, ontoggle: e => { state.rawOpen = e.target.open; } }, h('summary', { className: 'subheader' }, t('What the kernel said')),
        h('pre', { className: 'rt-prewrap font-monospace small mb-0 mt-2 border rounded bg-surface-secondary p-2' }, `ip route get:\n${res.raw.get}\n\n${t('matching route (fibmatch):')}\n${res.raw.match}`)) : null));
}

// The card. `ctx` is { names, nav, inventory (every route, configured ones marked), groups (exitGroups), devices }.
export function lookupCard(data, state, ctx) {
  const shown = state.query && data.lookup;
  // After a click that asks a question, the answer is brought into view once it is drawn.
  if (shown && state.reveal && data.lookup.dst === state.query.dst) {
    state.reveal = false;
    requestAnimationFrame(() => document.querySelector('.rt-result')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }
  return h('div', { className: 'card' },
    cardHead({ iconName: 'search', title: t('Where does a packet go?'), subtitle: t('Ask the kernel: it uses every routing table and policy rule') }),
    h('div', { className: 'card-body rt-lookup' },
      form(state, ctx.devices),
      examples(ctx.groups, ctx.nav),
      shown ? answer(data, state, ctx)
        : h('div', { className: 'text-secondary mt-3' }, t('Enter an address to see the next hop, the interface and the route that would be used.'))));
}
