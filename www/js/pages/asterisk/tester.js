// Dialplan tab, Number tester: where would a dialed number go? The page walks the loaded dialplan the way Asterisk searches it (own extensions in
// order, then the includes) and also asks Asterisk itself (`dialplan show <exten>@<context>`) so a difference shows. No call is placed.
import { h } from '../../core/dom.js';
import { ubus } from '../../core/ubus.js';
import { alert, badge, button, mono, muted } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { describePattern, extensionDials, findExtension, globalVars } from './dialplanmodel.js';
import { endpointKind } from './pjsipmodel.js';
import { acard, dot, facts } from './parts.js';
import { jumpTo, stepsTable } from './steps.js';
import { rerender, state } from './state.js';

// The numbers the form accepts, the same set the backend accepts.
const VALID = /^[A-Za-z0-9_+*#.-]{1,64}$/;

// The sources the number can be dialed from: each endpoint (its context) and each context.
export function sources(dp, endpoints) {
  const eps = [...endpoints.values()].filter(e => e.context).map(e => ({ value: `ep:${e.name}`, role: e.role, label: t('Endpoint {name} ({role}, context {ctx})', { name: e.name, role: t(e.role), ctx: e.context }), context: e.context }));
  const ctxs = dp.contexts.map(c => ({ value: `ctx:${c.name}`, label: t('Context {name}', { name: c.name }), context: c.name }));
  return { eps, ctxs, all: [...eps, ...ctxs] };
}

// Runs the check: the local answer at once, then Asterisk's answer.
async function check(dp, list) {
  const st = state.test;
  const from = list.all.find(s => s.value === st.from) ?? list.all[0];
  const digits = st.digits.trim();
  st.error = null;
  st.server = null;
  if (!from) { st.error = t('There is no context to dial from.'); return rerender(); }
  if (!VALID.test(digits)) { st.local = undefined; st.error = t('Enter a number: digits, letters, + * # . or - (up to 64 characters).'); return rerender(); }
  st.source = from;
  st.dialed = digits;
  st.local = findExtension(dp, from.context, digits);
  st.invalid = st.local ? null : findExtension(dp, from.context, 'i');
  st.asking = true;
  rerender();
  try {
    st.server = await ubus('flab.asterisk', 'resolve', { context: from.context, exten: digits });
  } catch (e) {
    st.server = { found: false, error: e.message, failed: true };
  }
  st.asking = false;
  rerender();
}

// Whether Asterisk's answer agrees with ours, and a sentence about it.
function agreement(st) {
  if (st.asking) return { kind: 'info', text: t('Asking Asterisk…') };
  const s = st.server;
  if (!s) return null;
  if (s.failed || s.error) return { kind: 'warning', text: t('Asterisk could not be asked: {err}', { err: s.failed ? s.error : t(s.error) }) };
  const ours = st.local;
  if (!!ours !== s.found) {
    return {
      kind: 'danger',
      text: ours
        ? t('Asterisk finds no extension, but this page matched {pat} in {ctx}.', { pat: ours.extension.pattern, ctx: ours.context })
        : t('Asterisk matches {pat} in {ctx}, but this page found nothing.', { pat: s.pattern, ctx: s.in_context }),
    };
  }
  if (ours && (ours.context !== s.in_context || ours.extension.pattern !== s.pattern)) {
    return { kind: 'danger', text: t('Asterisk chooses {spat} in {sctx}; this page chose {opat} in {octx}.', { spat: s.pattern, sctx: s.in_context, opat: ours.extension.pattern, octx: ours.context }) };
  }
  return { kind: 'success', text: s.found ? t('Asterisk agrees: it chooses the same extension.') : t('Asterisk agrees: nothing matches.') };
}

// The icon of each agreement kind.
const AGREEMENT_ICON = { success: 'check-circle', info: 'info-circle', warning: 'exclamation-triangle', danger: 'x-circle' };

// What the call does after the match: the endpoints it can dial (with their live state), also through the subroutines and contexts it jumps to.
function outcome(dp, map, local) {
  const rows = [];
  for (const d of extensionDials(dp, local.context, local.extension, globalVars(dp))) {
    const through = d.through ? muted(` · ${t('through {ctx}', { ctx: d.through })}`) : null;
    if (d.kind === 'endpoint') {
      const tg = map.targets.find(x => x.id === `tg:${d.endpoint}`);
      rows.push(h('li', {}, dot(tg?.known ? endpointKind({ state: tg.state, role: tg.role }) : 'danger'), ' ', t('calls endpoint'), ' ', mono(d.endpoint), tg?.known ? muted(` · ${t(tg.state)}`) : [' ', badge('no such endpoint', 'warning')], through));
    } else if (d.kind === 'dynamic') rows.push(h('li', {}, t('calls an endpoint chosen at run time (the dialed number or a variable names it)'), through));
    else if (d.kind === 'local') rows.push(h('li', {}, t('calls a Local channel into context {ctx}', { ctx: d.context ?? '?' }), through));
  }
  return rows.length ? h('ul', { className: 'list-unstyled mb-0' }, rows) : h('div', { className: 'text-secondary' }, t('The extension places no call: it plays media, runs a script or jumps on.'));
}

// The tester view; `list` comes from sources(), `map` from buildMap().
export function testerView(dp, map, list) {
  const st = state.test;
  if (!st.from || !list.all.some(s => s.value === st.from)) st.from = (list.eps.find(s => s.role === 'phone') ?? list.eps[0] ?? list.ctxs[0])?.value ?? '';
  const select = h('select', { className: 'form-select form-select-sm', id: 'ast-from', title: t('Where the call enters the dialplan'), onchange: e => { st.from = e.target.value; } },
    list.eps.length ? h('optgroup', { label: t('Endpoints') }, list.eps.map(s => h('option', { value: s.value, selected: s.value === st.from }, s.label))) : null,
    h('optgroup', { label: t('Contexts') }, list.ctxs.map(s => h('option', { value: s.value, selected: s.value === st.from }, s.label))));
  const input = h('input', { className: 'form-control form-control-sm font-monospace', id: 'ast-digits', type: 'text', placeholder: t('e.g. 1002, 0612345678, +390612345678'), value: st.digits, autocomplete: 'off', spellcheck: false,
    oninput: e => { st.digits = e.target.value; } });
  const label = (text, id) => h('div', { className: 'col-auto' }, h('label', { className: 'form-label small text-secondary mb-0', htmlFor: id }, text));
  const form = h('form', { className: 'row g-2 align-items-center', onsubmit: e => { e.preventDefault(); check(dp, list); } },
    label(t('Dial from'), 'ast-from'), h('div', { className: 'col-12 col-lg' }, select),
    label(t('Number'), 'ast-digits'), h('div', { className: 'col-12 col-lg' }, input),
    h('div', { className: 'col-auto' }, button('Where does it go?', 'search', () => {}, 'btn-primary', { type: 'submit' })));

  const nodes = [acard('search', 'Number tester', h('div', { className: 'card-body ast-tester' }, form,
    h('div', { className: 'text-secondary mt-2' }, t('Nothing is dialed. The page follows the loaded dialplan the way Asterisk does: the context’s own extensions in the order Asterisk lists them (exact names first, then the most specific pattern), then the contexts it includes.')),
    st.error ? h('div', { className: 'text-danger mt-2' }, st.error) : null))];

  if (st.dialed && st.source && st.local !== undefined) {
    const ag = agreement(st);
    const r = st.local;
    nodes.push(acard('signpost-split', t('Dialing {num} from {src}', { num: st.dialed, src: st.source.label.replace(/ \(.*/, '') }), h('div', { className: 'card-body vstack gap-3' },
      ag ? alert(ag.kind, AGREEMENT_ICON[ag.kind], null, ag.text) : null,
      r ? h('div', {},
        facts([
          ['Context searched', mono(st.source.context)],
          ['Found in', r.via.length ? h('span', {}, mono(r.context), ' ', muted(r.via.length === 1 ? t('through the include {via}', { via: r.via.join(' → ') }) : t('through the includes {via}', { via: r.via.join(' → ') }))) : mono(r.context)],
          ['Extension', h('span', {}, h('span', { className: 'font-monospace fw-semibold' }, r.extension.pattern), ' ', muted(describePattern(r.extension.pattern)))],
          ['Then', outcome(dp, map, r)],
        ], '16rem'),
        h('div', { className: 'mt-3 d-flex gap-2' }, button('Show it in the browser', 'diagram-3', () => jumpTo(r.context, r.extension.pattern, null), 'btn-outline-primary')))
        : h('div', {}, h('div', { className: 'fw-semibold' }, t('No extension in {ctx} (or the contexts it includes) matches “{num}”.', { ctx: st.source.context, num: st.dialed })),
          st.invalid ? h('div', { className: 'text-secondary mt-1' }, t('The caller would reach the invalid-number extension “i” in {ctx}.', { ctx: st.invalid.context })) : h('div', { className: 'text-secondary mt-1' }, t('There is no “i” extension either, so Asterisk plays its invalid-number message and hangs up.'))),
    )));
    if (r) nodes.push(acard('list-ul', t('Steps of {pat} in {ctx}', { pat: r.extension.pattern, ctx: r.context }), stepsTable(dp, map, r.extension, { context: r.context, exten: r.extension.pattern })));
  }
  return nodes;
}
