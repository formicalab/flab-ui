// The DNS page's Files section: the user's own Unbound files in the shared code editor, checked with unbound-checkconf, and
// saved with a restart of Unbound that falls back to the previous files (flab.dns file_save, save_status).
import { AuthError, can, ubus } from '../../core/ubus.js';
import { h, sleep } from '../../core/dom.js';
import { badge, mono, muted } from '../../core/ui.js';
import { codeEditor } from '../../core/codeeditor.js';
import { checkProblems, fileChange, normLf } from '../../core/filedraft.js';
import { t } from '../../core/i18n.js';

// The clauses of unbound.conf that start a section.
const SECTIONS = new Set(['server', 'forward-zone', 'stub-zone', 'auth-zone', 'view', 'remote-control', 'python', 'dynlib', 'cachedb', 'ipset', 'dnstap', 'rpz']);

const LEXEMES = [
  ['comment', /#.*/y],
  ['string', /"[^"]*"?|'[^']*'?/y],
  ['key', /[A-Za-z][A-Za-z0-9-]*:(?=\s|$)/y],
  ['address', /(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?(?:@\d+)?|\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?(?:@\d+)?/y],
  ['number', /\d+(?![\w.-])/y],
  ['constant', /(?:yes|no)(?![\w.-])/y],
  ['', /\s+|[^\s#"']+/y],
];

// [[{ text, kind }]] per line; the tokens of a line, joined, are the line.
export function highlightUnbound(text) {
  return text.split('\n').map(line => {
    const tokens = [];
    for (let i = 0; i < line.length;) {
      for (const [kind, re] of LEXEMES) {
        re.lastIndex = i;
        const m = re.exec(line);
        if (!m?.[0]) continue;
        const word = m[0];
        tokens.push({ text: word, kind: kind === 'key' ? (SECTIONS.has(word.slice(0, -1)) ? 'type' : 'keyword') : kind });
        i += word.length;
        break;
      }
    }
    return tokens;
  });
}

// What a check result says about one file: [{ line, level, message }], errors of other files with their name.
export function unboundFindings(reply, path) {
  if (reply.error) return [{ line: null, level: 'error', message: reply.error }];
  const items = [];
  for (const row of (reply.output ?? '').split('\n')) {
    const at = /^(.+?):(\d+): (error|warning): (.*)$/.exec(row);
    if (at) {
      const [, file, line, level, message] = at;
      items.push(file === path ? { line: Number(line), level, message } : { line: null, level, message: `${file}:${line}: ${message}` });
    } else {
      const other = /\b(fatal error|error|warning): (.*)$/.exec(row);
      if (other) items.push({ line: null, level: other[1] === 'warning' ? 'warning' : 'error', message: other[2] });
    }
  }
  if (!reply.ok && !items.some(x => x.level === 'error')) items.push({ line: null, level: 'error', message: (reply.output ?? '').trim() });
  if (reply.unused?.some(name => path.endsWith(`/${name}`))) items.push({ line: null, level: 'warning', message: t('Unbound does not include this file.') });
  return items;
}

const check = path => async () => unboundFindings(await ubus('flab.dns', 'files_check'), path);

const editorId = name => `unbound-${name}`;
export const filesEditable = () => can('flab.dns', 'file_save') && can('flab.dns', 'draft_check');
const editable = f => filesEditable() && f.exists && !f.truncated;

// The part of the page's draft for the files: { name: text } of those that may be edited.
export const filesDraft = data => Object.fromEntries((data.files ?? []).filter(editable).map(f => [f.name, f.text]));

const edited = (data, draft) => (data.files ?? []).filter(f => draft.files?.[f.name] != null && normLf(draft.files[f.name]) !== normLf(f.text));

export const fileChanges = (data, draft) => edited(data, draft).map(f => fileChange(`file:${f.name}`, f.path, f.text, draft.files[f.name]));

export function fileProblems(data, draft) {
  const files = edited(data, draft);
  return {
    errors: files.flatMap(f => checkProblems(editorId(f.name), `file:${f.name}`, f.path, f.text, draft.files[f.name])),
    warnings: files.length ? ['Saving the files restarts Unbound: names are not resolved for a few seconds. If Unbound does not start, the previous files come back.'] : [],
  };
}

// Saves the edited files and waits for the router to say how the restart went.
export async function saveFiles(base, draft) {
  const files = edited(base, draft).map(f => ({ name: f.name, content: draft.files[f.name], base: f.text }));
  if (!files.length) return;
  const saved = await ubus('flab.dns', 'file_save', { files });
  if (!saved.ok) throw new Error(saved.error);
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    let state;
    try { ({ state } = await ubus('flab.dns', 'save_status')); }
    catch (e) {
      if (e instanceof AuthError) throw e;
      continue;
    }
    if (state === 'ok') return;
    if (state === 'restored') throw new Error(t('Unbound did not start with the new files, so the previous ones are back. The system log says why.'));
    if (state === 'failed') throw new Error(t('Unbound does not start, also with the previous files. Check the system log on the router.'));
  }
  throw new Error(t('The router has not reported the outcome of the restart yet. Reload the page in a while.'));
}

// The section body for the reply of flab.dns `files`; `edit` is { draft, saved, busy, inputs, touched, checked } when the
// files may be edited (`draft` and `saved` by name), else null.
export function filesBody(files, edit) {
  return h('div', { className: 'vstack gap-4' }, files.map(f => h('div', { className: 'vstack gap-2 dns-file' },
    h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' },
      mono(f.path),
      f.pending ? badge(t('changed since Unbound started'), 'warning', 'Restart Unbound to use it') : null,
      f.truncated ? badge(t('shown truncated'), 'warning', 'Only the first part of a very large file is shown') : null),
    f.exists ? fileEditor(f, edit) : muted(t('This file does not exist.')))));
}

function fileEditor(f, edit) {
  const common = { id: editorId(f.name), label: f.path, highlight: highlightUnbound, className: 'fl-code-short' };
  if (!edit || edit.draft[f.name] == null) {
    return codeEditor({
      ...common, value: f.text, onCheckFile: check(f.path),
      reason: f.truncated ? t('The file is too large to edit here.') : t('This login may not change it.'),
    }).node;
  }
  if (edit.busy) return codeEditor({ ...common, value: edit.draft[f.name], reason: t('Saving…') }).node;
  const view = codeEditor({
    ...common, value: edit.draft[f.name], saved: edit.saved[f.name],
    onInput: value => { edit.draft[f.name] = value; edit.touched(); },
    check: async content => unboundFindings(await ubus('flab.dns', 'draft_check', { files: [{ name: f.name, content }] }), f.path),
    onChecked: edit.checked,
  });
  edit.inputs[`file:${f.name}`] = view.input;
  return view.node;
}
