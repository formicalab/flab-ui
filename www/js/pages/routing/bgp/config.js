// The BIRD configuration as the BGP tab shows it: a read-only card with the file (/etc/bird.conf, secrets already hidden by the
// backend) with syntax highlighting (highlight.js), an outline of its blocks, a syntax check whose error line is marked, and, for
// each peer, the part of the file that defines it. Names are links: a filter, template or constant goes to its definition and a
// neighbor to its peer. Nothing here edits the file. The card is a section of the tab, the outcome of the check a Tabler alert.

import { h } from '../../../core/dom.js';
import { AuthError, can, ubus } from '../../../core/ubus.js';
import { alert, badge, button, cardHead, closeButton, muted, mono } from '../../../core/ui.js';
import { appLocale, fmtBytes } from '../../../core/format.js';
import { block, facts } from '../parts.js';
import { configOf, findBlock, nameOf, protocolBlocks } from './configmodel.js';
import { highlight } from './highlight.js';
import { t, tn } from '../../../core/i18n.js';

// The color of each kind of token.
const TOKEN_CLASS = {
  comment: 'text-secondary fst-italic', keyword: 'text-purple', string: 'text-green', number: 'text-orange', address: 'text-cyan',
  name: 'text-blue fw-bold', constant: 'text-pink', operator: 'text-secondary',
};

// The highlighting of the last text, so a redraw on every poll does not lex an unchanged file again.
let memo = { text: null, hl: null };
// highlight(text), taken from `memo` when the text is unchanged.
const highlighted = text => {
  if (memo.text !== text) memo = { text, hl: highlight(text) };
  return memo.hl;
};

// The spans of one line; a token with a reference is a button when `onRef` can follow it.
function lineSpans(tokens, onRef) {
  return tokens.map(tk => {
    const cls = TOKEN_CLASS[tk.kind] ?? '';
    const go = tk.ref && onRef?.(tk.ref);
    if (go) return h('button', { type: 'button', className: `cfg-ref btn btn-link p-0 border-0 align-baseline ${cls}`, title: t('Go to it'), onclick: go }, tk.text);
    return cls ? h('span', { className: cls }, tk.text) : tk.text;
  });
}

// Whether a line holds only a comment (and blanks), which "Hide comments" leaves out.
const commentOnly = tokens => tokens.some(x => x.kind === 'comment') && tokens.every(x => x.kind === 'comment' || !x.text.trim());

// Runs `configure check` on the router and remembers the answer in the page state (`state.cfgCheck`); the page redraws around it.
async function runCheck(state, rerender) {
  state.cfgCheck = { busy: true };
  rerender();
  try {
    state.cfgCheck = { ...await ubus('flab.bgp', 'check'), at: Date.now() };
    if (!state.cfgCheck.ok) state.cfgJump = errorLine(state.cfgCheck);
  } catch (e) {
    // An expired session goes back to the sign-in screen through the next poll.
    if (e instanceof AuthError) return state.reload();
    state.cfgCheck = { ok: false, output: e.message, at: Date.now() };
  }
  rerender();
}

// The line BIRD's error names ("/etc/bird.conf:12:5 syntax error"), or null.
function errorLine(check) {
  if (!check || check.ok || check.busy) return null;
  const m = /\.conf:(\d+)(?::\d+)?[\s:]/.exec(check.output ?? '');
  return m ? Number(m[1]) : null;
}

// BIRD's output in a box that scrolls on its own.
const codeText = text => h('pre', { className: 'font-monospace small text-body bg-body-secondary rounded p-2 mt-2 mb-0 overflow-auto', style: 'max-height: 22rem' }, text);

// The outcome of the last check: green with BIRD's words when it passed, red with the error and its line number when not. The close
// button forgets it (`state.cfgCheck`), so the note does not stay until the page is left.
function checkNote(state, rerender) {
  const check = state.cfgCheck;
  if (!check) return null;
  if (check.busy) return h('div', { className: 'text-secondary small mb-3' }, t('Checking…'));
  const note = alert(check.ok ? 'success' : 'danger', check.ok ? 'check-circle' : 'x-circle', check.ok ? t('BIRD accepts this configuration.') : t('BIRD rejects this configuration.'),
    h('div', {}, check.output ? codeText(check.output) : null,
      h('div', { className: 'text-secondary small mt-2' }, t('Checked {time}; the check does not apply anything.', { time: new Date(check.at).toLocaleTimeString(appLocale()) }))),
    null, { className: `cfg-check ${check.ok ? 'ok' : 'bad'} alert-dismissible mb-3`, role: 'status', id: 'bgp-cfg-outcome' });
  note.append(closeButton(() => { state.cfgCheck = null; rerender(); }, t('Close'), { id: 'bgp-cfg-outcome-close' }));
  return note;
}

// Where a reference in the file leads: a block of the file, the line of a constant, or a peer's page.
function refAction(ref, config, data, state, rerender) {
  if (ref.kind === 'filter' || ref.kind === 'template') {
    const target = findBlock(config, ref.kind, ref.name);
    return target ? () => select(state, rerender, target) : null;
  }
  if (ref.kind === 'define') {
    const line = highlighted(data.config.text).defines.get(ref.name);
    return line ? () => { state.cfgBlock = null; state.cfgJump = line; rerender(); } : null;
  }
  const peer = data.peers.find(p => (ref.kind === 'neighbor' ? p.neighbor === ref.address : p.name === ref.name));
  return peer && state.showSection ? () => state.showSection(`peer-${peer.name}`) : null;
}

// Highlights a block and scrolls the file to it.
function select(state, rerender, target) {
  state.cfgBlock = { kind: target.kind, name: nameOf(target) };
  state.cfgJump = target.firstLine;
  rerender();
}

// The file with line numbers, highlighted; the lines of the selected block and of a failed check marked.
function codeBox(config, data, state, rerender) {
  const selected = findBlock(config, state.cfgBlock?.kind, state.cfgBlock?.name);
  const failed = errorLine(state.cfgCheck);
  const { lines } = highlighted(data.config.text);
  const count = lines.length - (lines.at(-1).length ? 0 : 1);
  const onRef = ref => refAction(ref, config, data, state, rerender);
  // Blank lines left by hidden comments collapse, including those at the top of the file.
  let blank = true;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const tokens = lines[i];
    if (state.cfgHide) {
      if (commentOnly(tokens) && i + 1 !== failed) continue;
      const empty = !tokens.some(x => x.text.trim());
      if (empty && blank) continue;
      blank = empty;
    }
    const hit = selected && i + 1 >= selected.startLine && i + 1 <= selected.endLine;
    rows.push(h('div', { className: `cfg-line d-flex${hit ? ' cfg-hit bg-primary-lt' : ''}${i + 1 === failed ? ' cfg-error bg-danger-lt' : ''}`, id: `cfg-line-${i + 1}` },
      h('span', { className: 'flex-shrink-0 pe-3 text-end text-secondary user-select-none', style: 'width: 3.4rem' }, String(i + 1)),
      h('span', { className: 'flex-grow-1 flex-shrink-0 pe-3' }, lineSpans(tokens, onRef))));
  }
  const box = h('div', {
    className: 'cfg-code border rounded bg-surface font-monospace small overflow-auto py-2', style: 'max-height: 70vh; line-height: 1.5; white-space: pre',
    tabIndex: 0, role: 'region', ariaLabel: t('BIRD configuration file, read only'), onscroll: () => { state.cfgScroll = box.scrollTop; },
  }, rows);
  // The box is in the page only after this function returns: restore the scroll position of the last draw, or jump to the block that was clicked.
  requestAnimationFrame(() => {
    // A hidden comment line has no element, so the first line shown from there on.
    const first = state.cfgJump && [...box.querySelectorAll('.cfg-line')].find(el => Number(el.id.slice(9)) >= state.cfgJump);
    if (first) box.scrollTop = Math.max(0, first.offsetTop - box.offsetTop - 6);
    else box.scrollTop = state.cfgScroll ?? 0;
    state.cfgJump = null;
  });
  return box;
}

// The outline of the file: its protocols, templates, filters, functions and constants; a click goes there.
function outline(config, data, state, rerender) {
  const item = (label, title, active, onclick) => h('button', {
    type: 'button', className: `cfg-chip list-group-item list-group-item-action py-1 px-2 font-monospace small text-truncate${active ? ' active' : ''}`, title, onclick,
  }, label);
  const group = (heading, items) => (items.length ? [h('div', { className: 'list-group-header py-1 px-2' }, heading), ...items] : []);
  const blocks = kind => config.blocks.filter(b => b.kind === kind && nameOf(b)).map(b => {
    const lines = t('Lines {start}-{end}', { start: b.startLine, end: b.endLine });
    return item(kind === 'protocol' ? nameOf(b) : `${kind} ${b.name}`, b.name ? lines : t('{lines}; BIRD names this protocol itself, as the file does not', { lines }),
      state.cfgBlock?.kind === kind && state.cfgBlock?.name === nameOf(b), () => select(state, rerender, b));
  });
  const defines = [...highlighted(data.config.text).defines].map(([name, line]) => item(name, t('Lines {start}-{end}', { start: line, end: line }), false,
    () => { state.cfgBlock = null; state.cfgJump = line; rerender(); }));
  return h('nav', { className: 'cfg-outline list-group list-group-flush border rounded overflow-auto', style: 'max-height: 70vh', ariaLabel: t('Outline') },
    group(t('Protocols'), blocks('protocol')), group(t('Templates'), blocks('template')), group(t('Filters'), blocks('filter')),
    group(t('Functions'), blocks('function')), group(t('Constants'), defines));
}

// The card with the whole file, a section of the tab. `null` when the router's
// plugin has no `config` method (an older package).
export function configCard(data, state, rerender) {
  const reply = data.config;
  if (!reply) return null;
  // The card; `sub` is the subtitle under its title.
  const wrap = (sub, body) => h('div', { className: 'card' }, cardHead({ iconName: 'journal-text', title: t('BIRD configuration'), subtitle: sub }), h('div', { className: 'card-body' }, body));
  if (!reply.available) return wrap(reply.path, h('div', { className: 'text-secondary' }, t('{path} does not exist on this router, so BIRD runs without a configuration file.', { path: reply.path })));
  const config = configOf(reply);
  const loaded = data.daemon?.reconfigured;
  const stale = loaded != null && reply.mtime > loaded;
  const hide = h('input', { type: 'checkbox', className: 'form-check-input', checked: Boolean(state.cfgHide), onchange: () => { state.cfgHide = !state.cfgHide; rerender(); } });
  const meta = h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mb-3' },
    mono(reply.path), badge(fmtBytes(reply.size), ''),
    badge(t('modified {time}', { time: new Date(reply.mtime * 1000).toLocaleString(appLocale()) }), stale ? 'warning' : ''),
    loaded == null ? null : stale
      ? badge(t('changed after BIRD read it'), 'warning', 'The running configuration may differ from the file: run "birdc configure" to apply it')
      : badge(t('read by BIRD'), 'success', t('BIRD last reconfigured at {time}, after the file was last changed', { time: new Date(loaded * 1000).toLocaleString(appLocale()) })),
    reply.redacted ? badge(tn('{n} secret hidden', '{n} secrets hidden', reply.redacted), 'info', 'Passwords and keys never leave the router') : null,
    reply.truncated ? badge(t('shown truncated'), 'warning', 'Only the first part of a very large file is shown') : null,
    h('label', { className: 'cfg-hide form-check form-switch m-0 ms-auto' }, hide, h('span', { className: 'form-check-label' }, t('Hide comments'))),
    can('flab.bgp', 'check') ? button(t('Check'), 'check2', () => runCheck(state, rerender), 'btn-outline-secondary', { id: 'bgp-cfg-check', title: t('Ask BIRD to parse the file without applying it') }) : null);
  const count = config.lines.length - (config.lines.at(-1) === '' ? 1 : 0);
  return wrap(tn('{n} line · read only', '{n} lines · read only', count),
    h('div', {}, meta, checkNote(state, rerender), h('div', { className: 'row g-3' },
      h('div', { className: 'col-12 col-xl-3' }, outline(config, data, state, rerender)),
      h('div', { className: 'col-12 col-xl-9 min-w-0' }, codeBox(config, data, state, rerender)))));
}

// Opens the configuration section at the source of a filter (a badge of the table or a tag of the diagram): puts the section on show, highlights
// the filter and scrolls the file to it.
export function showFilterSource(state, rerender, name, block) {
  state.showConfig?.();
  state.cfgBlock = { kind: 'filter', name };
  state.cfgJump = block.firstLine;
  rerender();
  requestAnimationFrame(() => document.querySelector('.cfg-code')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

// The section of a peer's card that says where the peer comes from: its lines in the file, the template it inherits from, its own block
// highlighted, and buttons that show its protocol block, template and filters in the Configuration section. `null` when no file was
// read; a note when the peer is not defined in the file.
export function peerConfigSection(p, data, state, rerender) {
  const config = configOf(data.config);
  if (!config) return null;
  const { own, template } = protocolBlocks(config, p.name);
  if (!own) return block(t('Configuration'), muted(t('{name} is not defined in {path} (for example, it was created dynamically).', { name: p.name, path: data.config.path })));
  const names = [...new Set(p.channels.flatMap(c => [c.input_filter, c.output_filter]).filter(f => f && f !== 'ACCEPT' && f !== 'REJECT'))];
  const filters = names.map(n => findBlock(config, 'filter', n)).filter(Boolean);
  const { lines } = highlighted(data.config.text);
  const snippet = h('div', { className: 'cfg-snippet border rounded bg-surface font-monospace small overflow-auto py-2', style: 'white-space: pre; line-height: 1.5' },
    lines.slice(own.startLine - 1, own.endLine).map((tokens, i) => h('div', { className: 'd-flex' },
      h('span', { className: 'flex-shrink-0 pe-3 text-end text-secondary user-select-none', style: 'width: 3.4rem' }, String(own.startLine + i)),
      h('span', { className: 'pe-3' }, lineSpans(tokens)))));
  return block(t('Configuration'),
    facts([
      [t('Defined in'), t('{path}, lines {start}–{end}', { path: data.config.path, start: own.startLine, end: own.endLine })],
      template ? [t('Template'), badge(template.name, 'info', t('Settings inherited from the template, lines {start}–{end}', { start: template.startLine, end: template.endLine }))] : null,
    ]),
    snippet,
    // The blocks are in the Configuration section: a button puts it on show with the block highlighted.
    h('div', { className: 'btn-list' }, [
      [t('Protocol block'), own],
      template ? [t('Template {name}', { name: template.name }), template] : null,
      ...filters.map(f => [t('Filter {name}', { name: f.name }), f]),
    ].filter(Boolean).map(([label, b]) => button(label, 'journal-text', () => {
      state.showConfig?.();
      select(state, rerender, b);
    }, 'btn-outline-secondary', { title: t('Show this block in the configuration') }))));
}
