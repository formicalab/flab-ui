// Configuration files tab: the Asterisk configuration files, read only, secrets redacted, with the sections to jump to and the line a dialplan step came from. The files are the
// sections of Tabler's settings layout: the one picked is read from the router and shown.
import { h } from '../../core/dom.js';
import { ubus } from '../../core/ubus.js';
import { badge, emptyState, muted, button } from '../../core/ui.js';
import { appLocale, fmtBytes } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { readLines, sections, splitOption } from './configmodel.js';
import { acard, sectioned } from './parts.js';
import { dataNodes } from './steps.js';
import { reload, rerender, state } from './state.js';

// Reads the file index and the selected file (pjsip.conf, or the first file with content, when none is chosen yet).
export async function loadConfig() {
  const index = await ubus('flab.asterisk', 'config');
  const files = index.files ?? [];
  let file = state.file;
  if (!file || !files.some(f => f.key === file)) file = (files.find(f => f.key === 'pjsip.conf') ?? files.find(f => f.active > 0) ?? files[0])?.key ?? null;
  state.file = file;
  if (!file) return { files, reloaded: index.reloaded, file: null };
  const doc = await ubus('flab.asterisk', 'config', { file });
  return { files: doc.files ?? files, reloaded: index.reloaded, file: doc };
}

// The text colors of a line by kind; a comment is dimmed, a section is the heading, an #include stands out.
const KIND_CLASS = { comment: 'text-secondary', section: 'text-primary fw-bold', include: 'text-warning' };

// One line of the file: number and text, colored by kind.
function lineNode(l, hl) {
  const body = (() => {
    if (l.kind === 'option') {
      const o = splitOption(l.text);
      return o ? [o.indent, h('span', { className: 'k text-azure' }, o.key), o.sep, h('span', { className: 'v' }, dataNodes(o.value)), h('span', { className: 'c text-secondary' }, o.comment)] : [l.text];
    }
    return [l.kind === 'exten' || l.kind === 'other' ? dataNodes(l.text) : l.text];
  })();
  return h('div', { className: `ast-ln ${l.kind} d-flex${hl === l.no ? ' hl bg-warning-lt' : ''}`, id: `ast-line-${l.no}`, style: 'white-space: pre-wrap' },
    h('span', { className: 'no flex-shrink-0 pe-3 text-end text-secondary user-select-none', style: 'width: 3.5rem' }, String(l.no)),
    h('span', { className: `tx flex-fill pe-3 text-break ${KIND_CLASS[l.kind] ?? ''}`.trim(), style: 'min-width: 0' }, body, l.text === '' ? ' ' : ''));
}

// The Configuration files tab's nodes for the result of loadConfig().
export function configView(cfg) {
  if (!cfg.files.length) return [emptyState('No Asterisk configuration file was found in /etc/asterisk.')];
  const visible = cfg.files.filter(f => !state.hideEmpty || f.active > 0 || f.key === state.file);
  const items = visible.map(f => ({ id: f.key, title: f.name, raw: true, iconName: 'journal-text', blurb: `${f.active != null ? t('{n} active', { n: f.active }) : t('no settings')}${f.changed ? ` · ${t('changed')}` : ''}`, group: 'Files' }));
  const footer = button(state.hideEmpty ? 'Show files with no settings' : 'Hide files with no settings', null, () => { state.hideEmpty = !state.hideEmpty; rerender(); }, 'btn-outline-secondary w-100');
  // The list of files at the left: only the one that is read has a panel with content; picking another reads it.
  const filesLayout = panel => [sectioned('config', t('Configuration files'), items, layout => layout.panelOf(state.file, panel), {
    current: state.file, footer,
    onPick: id => { state.file = id; state.line = null; state.lineScrolled = false; reload(); },
  })];
  const doc = cfg.file;
  if (!doc || doc.error) return filesLayout(acard('journal-text', 'The file cannot be read', h('div', { className: 'card-body text-danger' }, doc?.error ? t(doc.error) : t('The file cannot be read.'))));

  const lines = readLines(doc.text);
  const secs = sections(lines);
  const jump = h('select', { className: 'form-select form-select-sm w-auto mw-100', title: t('Jump to a section'), onchange: e => { document.getElementById(`ast-line-${e.target.value}`)?.scrollIntoView({ block: 'start' }); e.target.value = ''; } },
    h('option', { value: '' }, t('Jump to a section ({n})…', { n: secs.length })), secs.map(s => h('option', { value: s.line }, `${s.name}${s.type ? ` · ${s.type}` : ''}  (${t('line {n}', { n: s.line })})`)));
  const head = h('div', { className: 'card-body border-bottom vstack gap-2' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, muted(t('{size} · modified {when}', { size: fmtBytes(doc.size), when: new Date(doc.mtime * 1000).toLocaleString(appLocale()) })),
      doc.changed ? badge('changed after Asterisk loaded it', 'warning') : null,
      doc.redacted ? badge(tn('{n} secret hidden', '{n} secrets hidden', doc.redacted), 'info') : null,
      doc.truncated ? badge('shown in part', 'warning') : null),
    secs.length ? jump : null);
  const code = h('div', { className: 'ast-code overflow-auto font-monospace small py-2', style: 'max-height: 70vh', role: 'region', 'aria-label': t('Contents of {name}', { name: doc.name }) }, lines.map(l => lineNode(l, state.line)));
  if (state.line && !state.lineScrolled) {
    state.lineScrolled = true;
    // Once per jump, after the redraw has put the lines in place.
    setTimeout(() => document.getElementById(`ast-line-${state.line}`)?.scrollIntoView({ block: 'center' }), 80);
  }
  return filesLayout(acard('journal-text', h('span', {}, doc.name), [head, code], { subtitle: h('span', {}, doc.path) }));
}
