// Dialplan tab: Tabler's settings layout. At the left: the routing map, all the extensions, the contexts, the global variables and the number tester. A context shows its header (where
// calls come from and where they can go) and its extensions, each as a card with its steps; All extensions is a table of every extension with its context (a click opens it there).
// The filter (the pattern, an application or an argument) applies to every list, and typing in it opens All extensions.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { alert, badge, button, cardHead, emptyState, mono, muted } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { openEndpointDrawer } from './pjsip.js';
import { describePattern, extensionDials, globalVars, matchPattern } from './dialplanmodel.js';
import { acard, chip, dataTable, sectioned } from './parts.js';
import { extId, showExtension, stepsTable } from './steps.js';
import { rerender, state, visit } from './state.js';

// The values of state.ctx while the routing map, all the extensions, the global variables or the number tester are on show instead of a context.
const MAP = '@map', ALL = '@all', GLOBALS = '@globals', TESTER = '@tester';

// Typing in the filter opens the list of all the extensions, so the search covers every context.
const onFilter = () => { if (state.dq) state.ctx = ALL; };

// Whether the section on show lists extensions, which the filter narrows (the map, the global variables and the number tester have none).
const filterApplies = () => ![MAP, GLOBALS, TESTER].includes(state.ctx);

// The filter box (set by dialplanStats), to show or hide when the section on show changes.
let filterBox = null;

// One line of counts over the whole dialplan (the daemon's stat cards above stay the same on every tab), with the box that filters the extensions at its right; the
// box is only there on the sections that list extensions.
export function dialplanStats(dp) {
  const tot = dp.totals;
  const input = h('input', {
    className: 'form-control', type: 'search', placeholder: t('Filter extensions…'), value: state.dq,
    oninput: e => { state.dq = e.target.value; state.refocus = true; onFilter(); rerender(); },
  });
  input.setAttribute('aria-label', t('Filter extensions'));
  filterBox = h('div', { className: 'ast-filter input-icon', style: 'width: 22rem; max-width: 100%' }, input, h('span', { className: 'input-icon-addon' }, icon('search', 20)));
  filterBox.hidden = !filterApplies();
  // The redraw that a keystroke causes replaces the box: the new one takes the focus back.
  if (state.refocus) {
    state.refocus = false;
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
  }
  return h('div', { className: 'd-flex flex-wrap align-items-center justify-content-between gap-2' },
    h('div', { className: 'text-secondary' },
      [
        tn('{n} context', '{n} contexts', tot.contexts),
        tn('{n} extension', '{n} extensions', tot.extensions),
        tn('{n} step', '{n} steps', tot.steps),
        tn('{n} global variable', '{n} global variables', dp.globals.length),
        dp.redacted ? tn('{n} hidden value (PINs and passwords are not shown)', '{n} hidden values (PINs and passwords are not shown)', dp.redacted) : null,
      ].filter(Boolean).join(' · ')),
    filterBox);
}

// A dialed number (digits, + * #), as opposed to words.
const NUMBER = /^[+*#\d]+$/;

// Whether an extension matches the filter: every word is in its pattern, in an application or in the arguments of a step, or the filter is one number that the
// extension answers (its pattern matches it, as Asterisk would).
function matches(ext, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  if (words.length === 1 && NUMBER.test(words[0]) && matchPattern(ext.pattern, words[0])) return true;
  const hay = [ext.pattern, ...ext.steps.flatMap(s => [s.app, s.data, s.label ?? ''])].join(' ').toLowerCase();
  return words.every(w => hay.includes(w));
}

// Why an extension is in the list for the filter, when its pattern does not say so itself: it answers the number, or a step has the text. Null when nothing needs saying.
function why(ext, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || words.every(w => ext.pattern.toLowerCase().includes(w))) return null;
  if (words.length === 1 && NUMBER.test(words[0]) && matchPattern(ext.pattern, words[0])) return t('answers {num}', { num: words[0] });
  const step = ext.steps.find(s => words.every(w => `${s.app} ${s.data} ${s.label ?? ''}`.toLowerCase().includes(w)));
  if (!step) return t('matches across its steps');
  const text = `${step.app}(${step.data})`;
  return t('step {prio}: {text}', { prio: step.prio, text: text.length > 90 ? `${text.slice(0, 89)}…` : text });
}

// The line that says why an extension is listed, or nothing.
const whyNode = (ext, q) => { const text = why(ext, q); return text ? h('div', { className: 'small text-azure font-monospace text-break' }, text) : null; };

// What an extension dials, as endpoint names (for the summary line of its card), also through the subroutines it calls.
function dialled(dp, ctx, ext) {
  const names = new Set();
  for (const d of extensionDials(dp, ctx.name, ext, globalVars(dp))) names.add(d.kind === 'endpoint' ? d.endpoint : d.kind === 'dynamic' ? t('any endpoint') : d.kind === 'local' ? 'Local' : d.tech);
  return [...names];
}

// The header of a context: where calls come from and where they can go.
function contextHeader(ctx, map) {
  const node = map.contexts.find(x => x.name === ctx.name);
  const chips = (list, title, go) => list.length ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, h('span', { className: 'text-secondary' }, title),
    ...list.map(n => go ? h('button', { type: 'button', className: 'badge bg-info-lt border-0 cursor-pointer', onclick: () => go(n) }, n) : chip(h('span', {}, n), ''))) : null;
  const rows = [
    chips(node?.entries ?? [], t('Entered by endpoints'), name => {
      const ep = map.endpointByName?.get(name);
      if (ep) openEndpointDrawer(ep);
    }),
    chips(ctx.includes ?? [], t('Includes'), name => visit(() => { state.ctx = name; state.ext = null; rerender(); })),
    chips(node?.jumps ?? [], t('Jumps to'), name => visit(() => { state.ctx = name; state.ext = null; rerender(); })),
    ctx.switches?.length ? chips(ctx.switches, t('Alternative switches')) : null,
  ].filter(Boolean);
  return h('div', { className: 'card' },
    cardHead({ iconName: 'list-ul', title: h('span', { className: 'font-monospace' }, ctx.name), subtitle: t('created by {creator}', { creator: ctx.creator }), end: ctx.included ? badge('included', 'info') : null }),
    rows.length ? h('div', { className: 'card-body vstack gap-2' }, rows) : null);
}

// One extension as a card: the pattern with what it means, then its steps.
function extensionCard(dp, map, ctx, ext) {
  const calls = dialled(dp, ctx, ext);
  const focus = state.ext === ext.pattern && state.ctx === ctx.name;
  return h('div', { className: `card ast-ext${focus ? ' focus border-primary' : ''}`, id: extId(ctx.name, ext.pattern) },
    h('div', { className: 'card-header' },
      h('h3', { className: 'card-title d-flex flex-wrap align-items-center gap-2 text-break' }, h('span', { className: 'font-monospace fw-semibold' }, ext.pattern),
        h('span', { className: 'text-secondary fw-normal' }, describePattern(ext.pattern))),
      h('div', { className: 'card-actions d-flex align-items-center gap-2' }, calls.length ? chip(t('calls {list}', { list: calls.join(', ') }), 'info') : null,
        h('span', { className: 'text-secondary' }, tn('{n} step', '{n} steps', ext.steps.length)))),
    state.dq && why(ext, state.dq) ? h('div', { className: 'card-body border-bottom py-2' }, whyNode(ext, state.dq)) : null,
    stepsTable(dp, map, ext, { context: ctx.name, exten: ext.pattern }));
}

// Whether an extension is a number a caller dials (1001, _0[1-9]., _X.) and not a special or named one (s, h, i, t, a name used with Goto/Gosub).
const isNumber = pattern => /^_?[0-9NXZ+*#[]/.test(pattern);

// All the extensions as lists with the context each belongs to and what it dials (`found` is [context, matching extensions] pairs): first the numbers, in numerical
// order, then the special and named ones. A row opens the extension in its context.
function allExtensions(dp, found) {
  const all = found.flatMap(([context, es]) => es.map(extension => ({ context, extension })));
  const byPattern = (a, b) => a.extension.pattern.replace(/^_/, '').localeCompare(b.extension.pattern.replace(/^_/, ''), undefined, { numeric: true }) || a.context.name.localeCompare(b.context.name);
  const card = (iconName, title, subtitle, items) => {
    const rows = items.sort(byPattern).map(({ context: c, extension: e }) => {
      const open = () => visit(() => { state.back = 'all'; showExtension(c.name, e.pattern, null); });
      const calls = dialled(dp, c, e);
      return h('tr', { className: 'ast-row cursor-pointer', tabIndex: 0, title: t('Show this extension in its context'), onclick: open, onkeydown: onActivate(open) },
        h('td', {}, h('span', { className: 'font-monospace fw-semibold' }, e.pattern), h('div', { className: 'text-secondary' }, describePattern(e.pattern)), whyNode(e, state.dq)),
        h('td', {}, mono(c.name)),
        h('td', {}, calls.length ? h('div', { className: 'd-flex flex-wrap gap-1' }, calls.map(n => chip(h('span', {}, n), 'info'))) : muted('–')),
        h('td', { className: 'text-nowrap' }, String(e.steps.length)));
    });
    return acard(iconName, title, dataTable(['Extension', 'Context', 'Dials', 'Steps'], h('tbody', {}, rows), 'table-hover'), { subtitle: `${t(subtitle)}, ${tn('{n} extension', '{n} extensions', items.length)}` });
  };
  const numbers = all.filter(x => isNumber(x.extension.pattern)), special = all.filter(x => !isNumber(x.extension.pattern));
  if (!all.length) return [emptyState('No extension matches the filter.')];
  return [
    numbers.length ? card('telephone', 'Numbers', 'what a caller can dial', numbers) : null,
    special.length ? card('list-ul', 'Special and named extensions', 's, h, i, t and the ones reached by Goto or Gosub', special) : null,
  ].filter(Boolean);
}

// The global variables of the dialplan.
function globalsCard(dp) {
  return acard('gear', 'Global variables', h('div', { className: 'card-body vstack gap-1' },
    dp.globals.map(g => h('div', {}, mono(g.name), ' = ', h('span', { className: 'font-monospace' }, g.value === '<redacted>' ? h('span', { className: 'badge bg-warning-lt' }, g.value) : g.value)))),
  { subtitle: tn('{n} variable', '{n} variables', dp.globals.length) });
}

// The Dialplan view: the routing map, all the extensions, one section per context, the global variables and the number tester (panels holds the nodes of the map, see map.mapView,
// and of the tester, see tester.testerView).
export function browseView(dp, map, panels) {
  const ctx = dp.contexts.find(c => c.name === state.ctx);
  if (ctx) state.ctx = ctx.name;
  else if (![MAP, GLOBALS, TESTER].includes(state.ctx) || (state.ctx === GLOBALS && !dp.globals.length)) state.ctx = ALL;
  if (!dp.contexts.length && !dp.globals.length) return emptyState('The dialplan has no context.');
  const found = dp.contexts.map(c => [c, c.extensions.filter(e => matches(e, state.dq))]).filter(([, es]) => es.length);
  const items = [
    { id: 'map', title: 'Routing map', iconName: 'signpost-split', blurb: 'Endpoints, contexts and what they dial', group: 'Routing' },
    { id: 'tester', title: 'Number tester', iconName: 'search', blurb: 'Where does a number go?', group: 'Routing' },
    { id: 'all', title: 'All extensions', iconName: 'list-ul', blurb: state.dq ? t('{matched} of {total} match', { matched: found.reduce((n, [, es]) => n + es.length, 0), total: dp.totals.extensions }) : tn('{n} extension', '{n} extensions', dp.totals.extensions), group: 'Contexts' },
    ...dp.contexts.map(c => {
      const node = map.contexts.find(x => x.name === c.name);
      return { id: `ctx-${c.name}`, title: c.name, raw: true, iconName: 'list-ul', blurb: `${t('{n} ext.', { n: c.extensions.length })}${node && !node.reached && map.entries.length ? ` · ${t('not reached')}` : ''}`, group: 'Contexts' };
    }),
    ...(dp.globals.length ? [{ id: 'globals', title: 'Global variables', iconName: 'gear', blurb: tn('{n} variable', '{n} variables', dp.globals.length), group: 'Dialplan' }] : []),
  ];
  return [
    dp.truncated ? alert('info', 'info-circle', null, 'The dialplan is larger than the page reads; the end of it is missing.') : null,
    sectioned('browse', t('Dialplan sections'), items, layout => {
      for (const c of dp.contexts) {
        const exts = c.extensions.filter(e => matches(e, state.dq));
        layout.panelOf(`ctx-${c.name}`, state.back && c.name === state.ctx ? h('div', {}, button('Back to all extensions', null, () => history.back(), 'btn-outline-secondary')) : null, contextHeader(c, map),
          exts.length ? exts.map(e => extensionCard(dp, map, c, e)) : emptyState(c.extensions.length ? 'No extension of this context matches the filter.' : 'This context has no extension of its own.'));
      }
      layout.panelOf('all', ...allExtensions(dp, found));
      if (dp.globals.length) layout.panelOf('globals', globalsCard(dp));
      layout.panelOf('map', ...panels.map);
      layout.panelOf('tester', ...panels.tester);
    }, {
      current: ctx ? `ctx-${ctx.name}` : { [MAP]: 'map', [TESTER]: 'tester', [GLOBALS]: 'globals' }[state.ctx] ?? 'all',
      onPick: id => { state.back = null; state.ctx = id === 'map' ? MAP : id === 'all' ? ALL : id === 'globals' ? GLOBALS : id === 'tester' ? TESTER : id.slice(4); state.ext = null; state.hl = null; if (filterBox) filterBox.hidden = !filterApplies(); },
    }),
  ];
}
