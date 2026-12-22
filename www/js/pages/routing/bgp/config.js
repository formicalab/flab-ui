// The BIRD configuration as the BGP tab shows it: a read-only card with the file (/etc/bird.conf, secrets already hidden by the
// backend), a syntax check, and, for each peer, the part of the file that defines it. Nothing here edits the file. The card is a section of the tab,
// the outcome of the check a Tabler alert, the sources of a peer's blocks scrolling boxes under their names.

import { h } from '../../../core/dom.js';
import { AuthError, can, ubus } from '../../../core/ubus.js';
import { alert, badge, button, cardHead, closeButton, muted, mono } from '../../../core/ui.js';
import { appLocale, fmtBytes } from '../../../core/format.js';
import { badgeButton, block, facts } from '../parts.js';
import { configOf, findBlock, nameOf, protocolBlocks } from './configmodel.js';
import { t, tn } from '../../../core/i18n.js';

// Runs `configure check` on the router and remembers the answer in the page state (`state.cfgCheck`); the page redraws around it.
async function runCheck(state, rerender) {
  state.cfgCheck = { busy: true };
  rerender();
  try {
    state.cfgCheck = { ...await ubus('flab.bgp', 'check'), at: Date.now() };
  } catch (e) {
    // An expired session goes back to the sign-in screen through the next poll.
    if (e instanceof AuthError) return state.reload();
    state.cfgCheck = { ok: false, output: e.message, at: Date.now() };
  }
  rerender();
}

// BIRD's output, or the source of a block of the file, in a box that scrolls on its own.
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

// The file with line numbers, comments dimmed and the lines of the selected block highlighted. A block comment or a `#` comment is
// dimmed from the column where the scanner saw it start.
function codeBox(config, state) {
  const selected = findBlock(config, state.cfgBlock?.kind, state.cfgBlock?.name);
  const lines = config.lines.at(-1) === '' ? config.lines.slice(0, -1) : config.lines;
  const rows = lines.map((line, i) => {
    const col = config.commentCols[i];
    const hit = selected && i + 1 >= selected.startLine && i + 1 <= selected.endLine;
    return h('div', { className: `cfg-line d-flex${hit ? ' cfg-hit bg-primary-lt' : ''}`, id: `cfg-line-${i + 1}` },
      h('span', { className: 'flex-shrink-0 pe-3 text-end text-secondary user-select-none', style: 'width: 3.4rem' }, String(i + 1)),
      h('span', { className: 'flex-grow-1 flex-shrink-0 pe-3' }, col >= 0 ? line.slice(0, col) : line, col >= 0 ? h('span', { className: 'text-secondary fst-italic' }, line.slice(col)) : null));
  });
  const box = h('div', {
    className: 'cfg-code border rounded bg-surface font-monospace small overflow-auto py-2', style: 'max-height: 32rem; line-height: 1.5; white-space: pre',
    tabIndex: 0, role: 'region', ariaLabel: t('BIRD configuration file, read only'), onscroll: () => { state.cfgScroll = box.scrollTop; },
  }, rows);
  // The box is in the page only after this function returns: restore the scroll position of the last draw, or jump to the block that was clicked.
  requestAnimationFrame(() => {
    const first = state.cfgJump && box.querySelector(`#cfg-line-${state.cfgJump}`);
    if (first) box.scrollTop = Math.max(0, first.offsetTop - box.offsetTop - 6);
    else box.scrollTop = state.cfgScroll ?? 0;
    state.cfgJump = null;
  });
  return box;
}

// A row of buttons, one per block of the file worth jumping to: protocols, templates and filters.
function blockIndex(config, state, rerender) {
  const blocks = config.blocks.filter(b => nameOf(b) && ['protocol', 'template', 'filter'].includes(b.kind));
  const label = b => b.kind === 'protocol' ? nameOf(b) : `${b.kind} ${b.name}`;
  return h('div', { className: 'd-flex flex-wrap align-items-center gap-2 my-3' }, h('span', { className: 'text-secondary small' }, t('Jump to')),
    blocks.map(b => {
      const selected = state.cfgBlock?.name === nameOf(b) && state.cfgBlock?.kind === b.kind;
      const lines = t('Lines {start}-{end}', { start: b.startLine, end: b.endLine });
      const chip = badgeButton(label(b), b.name ? lines : t('{lines}; BIRD names this protocol itself, as the file does not', { lines }),
        () => { state.cfgBlock = { kind: b.kind, name: nameOf(b) }; state.cfgJump = b.firstLine; rerender(); }, selected ? 'success' : '');
      chip.classList.add('cfg-chip');
      return chip;
    }));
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
  const meta = h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mb-3' },
    mono(reply.path), badge(fmtBytes(reply.size), ''),
    badge(t('modified {time}', { time: new Date(reply.mtime * 1000).toLocaleString(appLocale()) }), stale ? 'warning' : ''),
    loaded == null ? null : stale
      ? badge(t('changed after BIRD read it'), 'warning', 'The running configuration may differ from the file: run "birdc configure" to apply it')
      : badge(t('read by BIRD'), 'success', t('BIRD last reconfigured at {time}, after the file was last changed', { time: new Date(loaded * 1000).toLocaleString(appLocale()) })),
    reply.redacted ? badge(tn('{n} secret hidden', '{n} secrets hidden', reply.redacted), 'info', 'Passwords and keys never leave the router') : null,
    reply.truncated ? badge(t('shown truncated'), 'warning', 'Only the first part of a very large file is shown') : null,
    can('flab.bgp', 'check') ? button(t('Check'), 'check2', () => runCheck(state, rerender), 'btn-outline-secondary', { id: 'bgp-cfg-check', title: t('Ask BIRD to parse the file without applying it') }) : null);
  const count = config.lines.length - (config.lines.at(-1) === '' ? 1 : 0);
  return wrap(tn('{n} line · read only', '{n} lines · read only', count),
    h('div', {}, meta, checkNote(state, rerender), blockIndex(config, state, rerender), codeBox(config, state)));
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

// The section of a peer's card that says where the peer comes from: its lines in the file, the template it inherits from, and buttons that show
// its protocol block, template and filters in the Configuration section. `null` when no file was read; a note when the peer is not defined in the file.
export function peerConfigSection(p, data, state, rerender) {
  const config = configOf(data.config);
  if (!config) return null;
  const { own, template } = protocolBlocks(config, p.name);
  if (!own) return block(t('Configuration'), muted(t('{name} is not defined in {path} (for example, it was created dynamically).', { name: p.name, path: data.config.path })));
  const names = [...new Set(p.channels.flatMap(c => [c.input_filter, c.output_filter]).filter(f => f && f !== 'ACCEPT' && f !== 'REJECT'))];
  const filters = names.map(n => findBlock(config, 'filter', n)).filter(Boolean);
  return block(t('Configuration'),
    facts([
      [t('Defined in'), t('{path}, lines {start}–{end}', { path: data.config.path, start: own.startLine, end: own.endLine })],
      template ? [t('Template'), badge(template.name, 'info', t('Settings inherited from the template, lines {start}–{end}', { start: template.startLine, end: template.endLine }))] : null,
    ]),
    // The blocks are in the Configuration section: a button puts it on show with the block highlighted.
    h('div', { className: 'btn-list' }, [
      [t('Protocol block'), own],
      template ? [t('Template {name}', { name: template.name }), template] : null,
      ...filters.map(f => [t('Filter {name}', { name: f.name }), f]),
    ].filter(Boolean).map(([label, b]) => button(label, 'journal-text', () => {
      state.cfgBlock = { kind: b.kind, name: nameOf(b) };
      state.cfgJump = b.firstLine;
      state.showConfig?.();
      rerender?.();
    }, 'btn-outline-secondary', { title: t('Show this block in the configuration') }))));
}
