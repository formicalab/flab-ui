// The shared code editor and viewer: line numbers and colors, and for editing a textarea over the colored copy with a syntax
// check once typing pauses (each text is checked once). Without `onInput` it is read only. Options:
//   id          a stable name: scroll position and check results are kept per id across redraws
//   label       accessible name of the text
//   value       the text shown
//   highlight   text => [[{ text, kind }]], the tokens of each line
//   onInput     value => void; absent makes it read only
//   saved       the text on the router: only a different text is checked
//   check       async (or plain) text => [{ line, level: 'error' | 'warning', message }]; absent: nothing checks it
//   onChecked   called after a check, so the page can update the pending bell
//   onCheckFile read only: async () => the same list for the file on the router, shown with a Check button
//   reason      read only: why it cannot be edited here
//   marks       Map line -> class ('hit', 'uci', 'error', 'warning')
//   jumpTo      line to scroll to once
//   range       [first, last]: show only these lines (an excerpt; read only)
//   className   extra classes of the box
// Returns { node, input } (input is null when read only).
import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { button } from './ui.js';
import { checkResult, changeSummary, normLf, rememberCheck } from './filedraft.js';
import { openDiff } from './diffview.js';

const IDLE_MS = 1000;
const LINE_REM = 1.25;
const TOKEN_CLASS = {
  comment: 'text-secondary', keyword: 'text-purple', name: 'text-blue', type: 'text-pink', constant: 'text-pink', variable: 'text-blue',
  allow: 'text-success', deny: 'text-danger', address: 'text-cyan', number: 'text-orange', string: 'text-green', operator: 'text-secondary',
};

// Per id: scroll position, the check timer and state, and the editor on screen.
const editors = new Map();
const stateOf = id => editors.get(id) ?? editors.set(id, { top: 0, left: 0, timer: null, busy: false, failure: null, shown: null, fileResult: null }).get(id);

const spans = tokens => tokens.map(k => (TOKEN_CLASS[k.kind] ? h('span', { className: TOKEN_CLASS[k.kind] }, k.text) : k.text));

async function runCheck(id) {
  const state = stateOf(id);
  const shown = state.shown;
  // The read-only view (no input) has nothing to check.
  if (!shown?.input) return;
  if (state.busy) { shown.schedule(); return; }
  const text = shown.input.value;
  if (!shown.needsCheck(text)) return;
  state.busy = true;
  shown.paint();
  try {
    rememberCheck(id, text, await shown.check(text));
    state.failure = null;
  } catch (e) {
    state.failure = { text, message: e.message };
  }
  state.busy = false;
  // The page may show another editor, or the read-only view, by now.
  const now = state.shown;
  if (!now?.input) return;
  now.paint();
  now.onChecked?.();
  // Typing went on meanwhile.
  if (now.input.value !== text) now.schedule();
}

// The list of what a check found, each line a button that goes there.
const findingList = (items, goTo) => items.map(x => h('div', { className: x.level === 'error' ? 'text-danger' : 'text-warning' },
  x.line ? h('button', { type: 'button', className: 'btn btn-link btn-sm p-0 me-2 align-baseline', onclick: () => goTo(x.line) }, t('Line {n}', { n: x.line })) : null,
  // The checker's own words.
  x.message));

const marksOf = (given, items) => {
  const marks = new Map(given ?? []);
  for (const x of items ?? []) if (x.line && marks.get(x.line) !== 'error') marks.set(x.line, x.level);
  return marks;
};

function viewer(opts) {
  const state = stateOf(opts.id);
  const lines = opts.highlight(opts.value);
  const all = lines.length - (lines.at(-1)?.length ? 0 : 1);
  const [first, last] = opts.range ?? [1, all];
  const fileItems = state.fileResult?.text === opts.value ? state.fileResult.items : null;
  const marks = marksOf(opts.marks, fileItems);
  const rows = [];
  for (let n = first; n <= Math.min(last, all); n++)
    rows.push(h('div', { className: `fl-code-row ${marks.get(n) ?? ''}` }, h('span', { className: 'fl-code-num' }, String(n)), h('span', {}, spans(lines[n - 1]))));
  const box = h('div', {
    className: `fl-code-ro border rounded ${opts.className ?? ''}`, tabIndex: 0, role: 'region', ariaLabel: opts.label,
    onscroll: () => { state.top = box.scrollTop; },
  }, rows);
  const goTo = line => {
    const row = rows[line - first];
    // The box is positioned, so a row's offset is within it.
    if (row) box.scrollTop = Math.max(0, row.offsetTop - 6);
  };
  const status = h('div', { className: 'vstack gap-1 small', role: 'status' });
  const paintStatus = () => status.replaceChildren(...(fileItems == null ? [] : fileItems.length ? findingList(fileItems, goTo)
    : [h('div', { className: 'text-success' }, t('✓ The check passes.'))]));
  paintStatus();
  const run = opts.onCheckFile ? button('Check', 'check2', async () => {
    run.disabled = true;
    try { state.fileResult = { text: opts.value, items: await opts.onCheckFile() }; }
    catch (e) { state.fileResult = { text: opts.value, items: [{ line: null, level: 'error', message: e.message }] }; }
    state.shown?.redraw();
  }, 'btn-outline-secondary btn-sm') : null;
  const head = opts.reason || run ? h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' },
    opts.reason ? h('span', { className: 'text-secondary small d-inline-flex align-items-center gap-1' }, icon('lock', 14), opts.reason) : null,
    run ? h('span', { className: 'ms-auto' }, run) : null) : null;
  const node = h('div', { className: 'vstack gap-2' }, head, box, status);
  // A check result redraws just this viewer.
  state.shown = { redraw: () => node.replaceWith(viewer(opts).node) };
  requestAnimationFrame(() => (opts.jumpTo ? goTo(opts.jumpTo) : (box.scrollTop = state.top)));
  return { node, input: null };
}

export function codeEditor(opts) {
  if (!opts.onInput) return viewer(opts);
  const { id, saved, check, highlight } = opts;
  const state = stateOf(id);
  const gutter = h('div', { className: 'fl-code-gutter', ariaHidden: 'true' });
  const view = h('div', { className: 'fl-code-view', ariaHidden: 'true' });
  const status = h('div', { className: 'vstack gap-1 small', role: 'status' });
  const input = h('textarea', {
    value: opts.value, spellcheck: false, ariaLabel: opts.label, wrap: 'off',
    oninput: () => { opts.onInput(input.value); paint(); schedule(); },
    onscroll: () => sync(),
  });

  const sync = () => {
    state.top = input.scrollTop;
    state.left = input.scrollLeft;
    view.scrollTop = gutter.scrollTop = input.scrollTop;
    view.scrollLeft = input.scrollLeft;
  };
  const changed = text => normLf(text) !== normLf(saved);
  const needsCheck = text => Boolean(check) && changed(text) && !checkResult(id, text);
  const schedule = () => {
    clearTimeout(state.timer);
    if (needsCheck(input.value)) state.timer = setTimeout(() => runCheck(id), IDLE_MS);
  };
  const goTo = line => {
    const lines = input.value.split('\n');
    const start = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
    input.focus({ preventScroll: true });
    input.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    scrollTo(line);
  };
  const scrollTo = line => {
    input.scrollTop = Math.max(0, line - 4) * LINE_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);
    sync();
  };

  function statusNodes(text) {
    if (!changed(text)) return [];
    const summary = h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' },
      h('span', { className: 'text-secondary' }, changeSummary(saved, text)),
      h('button', { type: 'button', className: 'btn btn-link btn-sm p-0 align-baseline', onclick: () => openDiff({ title: opts.label, before: saved, after: input.value }) }, t('View changes')));
    if (!check) return [summary, h('div', { className: 'text-secondary' }, t('This text is not checked before saving.'))];
    const items = checkResult(id, text);
    if (!items) {
      if (state.failure?.text === text) return [summary, h('div', { className: 'text-danger' }, t('The check could not run: {message}', { message: state.failure.message }))];
      return [summary, h('div', { className: 'text-secondary' }, state.busy ? t('Checking…') : t('Checked when you pause typing.'))];
    }
    return [summary, ...(items.length ? findingList(items, goTo) : [h('div', { className: 'text-success' }, t('✓ The check passes.'))])];
  }

  function paint() {
    const text = input.value;
    const marks = marksOf(opts.marks, changed(text) ? checkResult(id, text) : null);
    const lines = highlight(text);
    // Spare lines at the end let the copy scroll as far as the textarea does.
    const spare = () => [h('div', { className: 'fl-code-line' }), h('div', { className: 'fl-code-line' })];
    view.replaceChildren(...lines.map((tokens, i) => h('div', { className: `fl-code-line ${marks.get(i + 1) ?? ''}` }, spans(tokens))), ...spare());
    gutter.replaceChildren(...lines.map((_, i) => h('div', { className: `fl-code-line ${marks.get(i + 1) ?? ''}` }, String(i + 1))), ...spare());
    status.replaceChildren(...statusNodes(text));
    sync();
  }

  state.shown = { input, paint, schedule, needsCheck, check, onChecked: opts.onChecked };
  paint();
  // Scroll offsets apply only once the editor is in the page.
  requestAnimationFrame(() => {
    if (opts.jumpTo) return scrollTo(opts.jumpTo);
    input.scrollTop = state.top;
    input.scrollLeft = state.left;
    sync();
  });
  schedule();
  return { node: h('div', { className: 'vstack gap-2' }, h('div', { className: `fl-code ${opts.className ?? ''}` }, gutter, view, input), status), input };
}
