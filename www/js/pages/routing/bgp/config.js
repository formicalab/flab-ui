// The BIRD configuration as the BGP tab shows it: a card with the file (/etc/bird.conf, secrets hidden by the backend) in the
// shared code editor, editable by a login that may save it (editor.js), an outline of its blocks, and, for each peer, the part
// of the file that defines it. The card is a section of the tab.

import { h } from '../../../core/dom.js';
import { can, ubus } from '../../../core/ubus.js';
import { badge, button, cardHead, muted, mono } from '../../../core/ui.js';
import { appLocale, fmtBytes } from '../../../core/format.js';
import { codeEditor } from '../../../core/codeeditor.js';
import { BIRD_ID, birdEditable, birdEditor, birdFindings } from './editor.js';
import { block, facts } from '../parts.js';
import { configOf, findBlock, nameOf, protocolBlocks } from './configmodel.js';
import { highlight } from './highlight.js';
import { t, tn } from '../../../core/i18n.js';

// The highlighting of the last text, so a redraw on every poll does not lex an unchanged file again.
let memo = { text: null, hl: null };
// highlight(text), taken from `memo` when the text is unchanged.
const highlighted = text => {
  if (memo.text !== text) memo = { text, hl: highlight(text) };
  return memo.hl;
};
const lines = text => highlighted(text).lines;

// Highlights a block and scrolls the file to it.
function select(state, rerender, target) {
  state.cfgBlock = { kind: target.kind, name: nameOf(target) };
  state.cfgJump = 'block';
  rerender();
}

// The file in the shared editor (or viewer, when this login may not change it), the lines of the selected block marked. The
// editor checks an edited text by itself; the viewer offers to check the file on the router.
function codeBox(config, text, data, state) {
  const selected = findBlock(config, state.cfgBlock?.kind, state.cfgBlock?.name);
  const marks = new Map();
  if (selected) for (let n = selected.startLine; n <= selected.endLine; n++) marks.set(n, 'hit');
  const jumpTo = state.cfgJump === 'block' ? selected?.firstLine : state.cfgJump;
  state.cfgJump = null;
  const common = { id: BIRD_ID, value: text, highlight: lines, marks, jumpTo, className: 'cfg-code fl-code-tall' };
  const editable = birdEditable(data);
  if (!editable || birdEditor.state.busy) {
    const reason = editable ? t('Saving…') : data.config.truncated ? t('The file is too large to edit here.')
      : !data.daemon.running ? t('BIRD is not running, so changes cannot be applied here.') : t('This login may not change it.');
    const onCheckFile = !editable && data.daemon.running && can('flab.bgp', 'check') ? async () => birdFindings(await ubus('flab.bgp', 'check')) : undefined;
    return codeEditor({ ...common, label: t('BIRD configuration file, read only'), reason, onCheckFile }).node;
  }
  return codeEditor({
    ...common, label: data.config.path, saved: birdEditor.state.base.config.text,
    onInput: value => {
      // The block's line numbers no longer match the text.
      marks.clear();
      state.cfgBlock = null;
      birdEditor.state.draft.text = value;
      birdEditor.state.message = null;
      birdEditor.renderBar(true);
    },
    check: async content => birdFindings(await ubus('flab.bgp', 'draft_check', { content })),
    onChecked: () => birdEditor.renderBar(true),
  }).node;
}

// The outline of the file: its protocols, templates, filters, functions and constants; a click goes there.
function outline(config, text, state, rerender) {
  const item = (label, title, active, onclick) => h('button', {
    type: 'button', className: `cfg-chip list-group-item list-group-item-action py-1 px-2 font-monospace small text-truncate${active ? ' active' : ''}`, title, onclick,
  }, label);
  const group = (heading, items) => (items.length ? [h('div', { className: 'list-group-header py-1 px-2' }, heading), ...items] : []);
  const blocks = kind => config.blocks.filter(b => b.kind === kind && nameOf(b)).map(b => {
    const range = t('Lines {start}-{end}', { start: b.startLine, end: b.endLine });
    return item(kind === 'protocol' ? nameOf(b) : `${kind} ${b.name}`, b.name ? range : t('{lines}; BIRD names this protocol itself, as the file does not', { lines: range }),
      state.cfgBlock?.kind === kind && state.cfgBlock?.name === nameOf(b), () => select(state, rerender, b));
  });
  const defines = [...highlighted(text).defines].map(([name, line]) => item(name, t('Lines {start}-{end}', { start: line, end: line }), false,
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
  // The outline follows the text being edited.
  const text = birdEditable(data) && birdEditor.state.draft ? birdEditor.state.draft.text : reply.text;
  const config = configOf({ ...reply, text });
  const loaded = data.daemon?.reconfigured;
  const stale = loaded != null && reply.mtime > loaded;
  const meta = h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mb-3' },
    mono(reply.path), badge(fmtBytes(reply.size), ''),
    badge(t('modified {time}', { time: new Date(reply.mtime * 1000).toLocaleString(appLocale()) }), stale ? 'warning' : ''),
    loaded == null ? null : stale
      ? badge(t('changed after BIRD read it'), 'warning', 'The running configuration may differ from the file: run "birdc configure" to apply it')
      : badge(t('read by BIRD'), 'success', t('BIRD last reconfigured at {time}, after the file was last changed', { time: new Date(loaded * 1000).toLocaleString(appLocale()) })),
    reply.redacted ? badge(tn('{n} secret hidden', '{n} secrets hidden', reply.redacted), 'info', 'Passwords and keys never leave the router') : null,
    reply.truncated ? badge(t('shown truncated'), 'warning', 'Only the first part of a very large file is shown') : null);
  const count = config.lines.length - (config.lines.at(-1) === '' ? 1 : 0);
  return wrap(tn('{n} line', '{n} lines', count),
    h('div', {}, meta, h('div', { className: 'row g-3' },
      h('div', { className: 'col-12 col-xl-3' }, outline(config, text, state, rerender)),
      h('div', { className: 'col-12 col-xl-9 min-w-0 bgp-config' }, codeBox(config, text, data, state)))));
}

// Opens the configuration section at the source of a filter (a badge of the table or a tag of the diagram): puts the section on show, highlights
// the filter and scrolls the file to it.
export function showFilterSource(state, rerender, name) {
  state.showConfig?.();
  state.cfgBlock = { kind: 'filter', name };
  state.cfgJump = 'block';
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
  const snippet = codeEditor({
    id: `bird-peer-${p.name}`, label: t('Configuration'), value: data.config.text, highlight: lines, range: [own.startLine, own.endLine], className: 'cfg-snippet fl-code-short',
  }).node;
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
