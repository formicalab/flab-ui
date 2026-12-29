// The pure side of editing a file as text with the shared editor (core/codeeditor.js): the line differences, the entry for
// the pending-changes bell, and the results of the router's syntax checks, which also block a save. No DOM.
import { t } from './i18n.js';

export const normLf = s => (s == null ? '' : String(s).replace(/\r\n?/g, '\n'));

const linesOf = s => {
  const lines = normLf(s).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

// The lines of two texts as [{ op: ' ' | '-' | '+', text, a, b }] (line numbers in each, null where the line is not).
export function diffLines(before, after) {
  const x = linesOf(before), y = linesOf(after);
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  const mx = x.slice(start, x.length - end), my = y.slice(start, y.length - end);
  // Longest common subsequence of the part that differs.
  const common = Array.from({ length: mx.length + 1 }, () => new Int32Array(my.length + 1));
  for (let i = mx.length - 1; i >= 0; i--)
    for (let j = my.length - 1; j >= 0; j--) common[i][j] = mx[i] === my[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const out = [];
  const keep = (i, j) => out.push({ op: ' ', text: x[i], a: i + 1, b: j + 1 });
  for (let k = 0; k < start; k++) keep(k, k);
  let i = 0, j = 0;
  while (i < mx.length || j < my.length) {
    if (i < mx.length && j < my.length && mx[i] === my[j]) { keep(start + i, start + j); i++; j++; }
    else if (j >= my.length || (i < mx.length && common[i + 1][j] >= common[i][j + 1])) { out.push({ op: '-', text: mx[i], a: start + i + 1, b: null }); i++; }
    else { out.push({ op: '+', text: my[j], a: null, b: start + j + 1 }); j++; }
  }
  for (let k = 0; k < end; k++) keep(x.length - end + k, y.length - end + k);
  return out;
}

export function changeCount(before, after) {
  const ops = diffLines(before, after);
  return { added: ops.filter(o => o.op === '+').length, removed: ops.filter(o => o.op === '-').length };
}

export const changeSummary = (before, after) => {
  const { added, removed } = changeCount(before, after);
  return t('{added} added, {removed} removed', { added, removed });
};

// The review entry of a changed file: a summary and the texts the bell's "View changes" compares. Null when unchanged.
export function fileChange(key, label, before, after) {
  if (normLf(before) === normLf(after)) return null;
  return { key, label, summary: changeSummary(before, after), diff: { title: label, before: normLf(before), after: normLf(after) } };
}

// What the router said about a text, by editor id: the editor fills it, the models read it.
const checks = new Map();

export function rememberCheck(id, text, items) {
  const list = checks.get(id) ?? new Map();
  checks.set(id, list);
  list.set(normLf(text), items);
  // Only the latest texts matter (undo brings one back).
  if (list.size > 20) list.delete(list.keys().next().value);
}

export const checkResult = (id, text) => checks.get(id)?.get(normLf(text));

// Errors the check found in an edited file, as review errors (they block Save; warnings do not).
export function checkProblems(id, key, label, before, after) {
  if (normLf(before) === normLf(after)) return [];
  return (checkResult(id, after) ?? []).filter(x => x.level === 'error')
    .map(x => ({ key, text: x.line ? t('{label}, line {n}: {message}', { label, n: x.line, message: x.message }) : `${label}: ${x.message}` }));
}
