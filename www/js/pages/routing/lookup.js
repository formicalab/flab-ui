// The "Next-hop lookup" card of the Routing page: a destination (and optionally a source address and the
// interface a packet arrives on, which policy rules can match) goes in, and what the kernel would do with the
// packet comes out: the next hop, the interface, the source address, the route and routing table that answered
// and the policy rules that consulted that table. The answer comes from `ip route get` (flab.routing lookup).
//
// The lookup is part of the page's poll: once a query is set, every refresh asks the kernel again, so the answer
// follows route changes (a failover shows up on its own). The form is not redrawn while one of its fields has
// focus (the page pauses polling then), and its text lives in the page's state. Tabler's form controls, card with a status
// edge (green: forwarded, blue: local, amber: cannot look up, red: no route), and datagrid.
import { h, onEnter } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, datagrid, mono, muted } from '../../core/ui.js';
import { openTool, toolboxAvailable } from '../index.js';
import { DROPS, interpret, isAddress, routeText, rulesFor, tableLabel } from './model.js';
import { t } from '../../core/i18n.js';

// The device name with its logical interface (netifd name) next to it when that differs.
export function deviceText(dev, names) {
  if (!dev) return muted('–');
  const logical = names.get(dev);
  return h('span', { className: 'd-inline-flex align-items-center flex-wrap gap-2' }, mono(dev), logical && logical !== dev ? badge(logical, 'info', 'network interface') : null);
}

// The rules that send lookups to a table, as text ("rule 220: from all").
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
      className: 'form-control form-control-sm font-monospace', type: 'text', placeholder, value: state.form[key], spellcheck: false, autocomplete: 'off',
      oninput: e => { state.form[key] = e.target.value; },
      onkeydown: onEnter(() => submit(state)),
    }));
  const iif = h('select', { className: 'form-select form-select-sm', onchange: e => { state.form.iif = e.target.value; } },
    h('option', { value: '' }, t('any / this router')), devices.map(d => h('option', { value: d }, d)));
  iif.value = state.form.iif;
  return h('div', { className: 'row g-3 align-items-end' },
    field('dst', t('Destination'), t('e.g. 1.1.1.1 or 2606:4700:4700::1111'), t('The address a packet is sent to')),
    field('src', t('From (optional)'), t('source address'), t('The source address of the packet; policy rules can depend on it')),
    h('label', { className: 'rt-field col-12 col-md-6 col-xl', title: t('The interface the packet arrives on, to simulate forwarded traffic') }, h('div', { className: 'form-label' }, t('Arrives on (optional)')), iif),
    h('div', { className: 'rt-actions col-12 col-md-6 col-xl-auto btn-list' }, button(t('Look up'), 'search', () => submit(state), 'btn-primary'), state.query ? button(t('Clear'), 'x-lg', () => clear(state)) : null),
    state.formError ? h('div', { className: 'rt-error col-12 text-danger d-flex align-items-center gap-2' }, icon('x-circle'), state.formError) : null);
}

// The answer: a headline with what happens to the packet, then the details.
function answer(data, state, names) {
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

  const rows = [];
  if (v.verdict === 'forward') {
    rows.push([t('Next hop'), v.nextHop ? mono(v.nextHop) : muted(t('none: the destination is on the link'))]);
    rows.push([t('Interface'), deviceText(v.dev, names)]);
    rows.push([t('Source address'), v.src ? mono(v.src) : muted(t('the packet keeps its own'))]);
  } else if (['local', 'broadcast', 'multicast', 'anycast'].includes(v.verdict)) {
    rows.push([t('Interface'), deviceText(v.dev, names)]);
    if (v.src) rows.push([t('Address'), mono(v.src)]);
  }
  if (route) {
    rows.push([DROPS.includes(route.type) ? t('Dropping route') : t('Matched route'), h('pre', { className: 'rt-route font-monospace small text-body bg-body-secondary rounded p-2 mb-0 text-wrap' }, routeText(route)), true]);
    const rules = rulesFor(data.status, route.table).filter(r => r.family === route.family);
    rows.push([t('Routing table'), h('span', { className: 'd-inline-flex align-items-center flex-wrap gap-2' },
      mono(tableLabel(route.table, data.status.table_ids)),
      state.table !== route.table ? button(t('Show this table'), 'list-ul', () => { state.table = route.table; state.rerender(); }) : null)]);
    if (rules.length) rows.push([t('Chosen by'), h('span', {}, rules.map(r => h('div', {}, ruleText(r))))]);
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

  return h('div', { className: `rt-result card card-sm mt-3 ${verdictClass}` },
    h('div', { className: `card-status-start bg-${tone}` }),
    h('div', { className: 'card-body vstack gap-3' },
      h('div', { className: 'd-flex align-items-center flex-wrap gap-2' }, h('span', { className: `text-${tone} d-inline-flex` }, icon(icons, 20)), h('strong', { className: 'fs-3' }, headline), h('span', { className: 'rt-for text-secondary' }, t('for {address}', { address: res.dst ?? '' }))),
      h('div', { className: 'text-secondary' }, v.text),
      rows.length ? datagrid(rows) : null,
      res.raw ? h('div', { className: 'rt-raw vstack gap-2' }, h('div', { className: 'subheader' }, t('What the kernel said')),
        h('pre', { className: 'font-monospace small mb-0 text-wrap border rounded bg-surface-secondary p-2' }, `ip route get:\n${res.raw.get}\n\n${t('matching route (fibmatch):')}\n${res.raw.match}`)) : null));
}

// The card. `devices` are the interfaces offered as the arrival interface, `names` maps devices to interfaces.
export function lookupCard(data, state, devices, names) {
  return h('div', { className: 'card' },
    cardHead({ iconName: 'search', title: t('Next-hop lookup'), subtitle: t('Where the kernel would send a packet, using every routing table and policy rule') }),
    h('div', { className: 'card-body rt-lookup' },
      form(state, devices),
      state.query && data.lookup ? answer(data, state, names)
        : h('div', { className: 'text-secondary mt-3' }, t('Enter an address to see the next hop, the interface and the route that would be used.'))));
}
