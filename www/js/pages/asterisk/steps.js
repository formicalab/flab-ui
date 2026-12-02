// Shared pieces of the Dialplan tab: the listing of an extension's steps (with what each step jumps to and dials) and the jump to a
// destination. Used by the browser and by the number tester.
import { h } from '../../core/dom.js';
import { badge, linkButton, muted } from '../../core/ui.js';
import { appInfo } from './apps.js';
import { globalVars, stepDials, stepJumps } from './dialplanmodel.js';
import { endpointKind } from './pjsipmodel.js';
import { dot } from './parts.js';
import { go, rerender, state, visit } from './state.js';

// A text with its ${variables} and $[expressions] marked, and the redaction marker flagged.
export function dataNodes(text) {
  return text.split(/(\$\{[^}]*\}|\$\[[^\]]*\]|<redacted>)/).filter(p => p !== '').map(part => {
    if (part === '<redacted>') return h('span', { className: 'badge bg-warning-lt', title: 'The value is hidden by flab-ui' }, part);
    if (part.startsWith('${') || part.startsWith('$[')) return h('span', { className: 'text-azure' }, part);
    return part;
  });
}

// The element id of an extension's section, so a jump can scroll to it.
export const extId = (ctxName, pattern) => `ast-ext-${[...`${ctxName}|${pattern}`].map(c => c.charCodeAt(0).toString(16)).join('')}`;

// Shows a destination in the browser view: selects the context, opens the extension, marks the step and scrolls to it. Back returns to the view it left.
export const jumpTo = (ctxName, pattern, prio) => visit(() => showExtension(ctxName, pattern, prio));

// The same, without a history entry (for a caller that makes its own). Every caller is on the Dialplan tab, so only the redraw is needed.
export function showExtension(ctxName, pattern, prio) {
  state.ctx = ctxName;
  state.ext = pattern;
  state.hl = prio ?? null;
  rerender();
  // The scroll waits a moment so that the redraw has put the extension's card in place.
  setTimeout(() => document.getElementById(extId(ctxName, pattern))?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120);
}

// The badge color of an application's category (see apps.js).
const APP_CLASS = { dial: 'bg-info-lt', flow: 'bg-warning-lt', media: 'bg-success-lt', end: 'bg-danger-lt', script: 'bg-purple-lt' };

// The jump and dial annotations of one step, as nodes: where it may go next and which endpoint it calls.
function annotations(dp, map, step, here) {
  const out = [];
  for (const j of stepJumps(dp, step, here)) {
    const same = j.context === here.context && j.exten === here.exten;
    const where = j.dynamic ? 'through a variable' : same ? `${j.prio}${j.label ? ` [${j.label}]` : ''}` : `${j.context},${j.exten},${j.prio}`;
    const text = `${j.branch === 'always' ? '→' : j.branch === 'then' ? '→ if true:' : '→ else:'} ${where}`;
    out.push(j.dynamic ? muted(text) : j.missing
      ? badge(`${text} (no such ${j.missing})`, 'warning')
      : linkButton(text, () => jumpTo(j.context, j.exten, j.prio), { title: j.cond ? `When ${j.cond}` : 'Show the destination' }, 'ast-jump text-start'));
  }
  for (const d of stepDials(step, globalVars(dp))) {
    if (d.kind === 'endpoint') {
      const t = map.targets.find(x => x.id === `tg:${d.endpoint}`);
      out.push(h('span', { className: 'text-nowrap', title: (t?.known ? `${d.endpoint}: ${t.state}` : `Asterisk has no endpoint ${d.endpoint}`) + (d.via ? ` (the value of ${d.via})` : '') },
        dot(t?.known ? endpointKind({ state: t.state, role: t.role }) : 'danger'), `calls ${d.endpoint}`));
    } else if (d.kind === 'dynamic') out.push(muted('calls an endpoint chosen at run time'));
    else if (d.kind === 'local') out.push(muted(`calls a Local channel into ${d.context ?? '?'}`));
  }
  return out;
}

// The steps of one extension as a table. `here` = { context, exten } for resolving jumps; the step with priority state.hl is marked.
export function stepsTable(dp, map, ext, here) {
  const rows = ext.steps.map(s => {
    const info = appInfo(s.app);
    return h('tr', { className: state.hl === s.prio && state.ext === here.exten && state.ctx === here.context ? 'ast-hl table-warning' : '' },
      h('td', { className: 'font-monospace text-secondary text-end', style: 'width: 2.5rem' }, String(s.prio)),
      h('td', {}, s.label ? h('span', { className: 'badge bg-secondary-lt font-monospace' }, s.label) : null),
      h('td', {}, h('span', { className: `ast-app ${info.cat} badge ${APP_CLASS[info.cat] ?? 'bg-secondary-lt'}`, title: info.text || s.app }, s.app)),
      h('td', { className: 'font-monospace text-break', style: 'min-width: 14rem' }, dataNodes(s.data)),
      h('td', { style: 'min-width: 10rem' }, h('div', { className: 'vstack align-items-start' }, annotations(dp, map, s, here))),
      h('td', { className: 'ast-src text-nowrap' }, s.source ? linkButton(`${s.source.file}:${s.source.line}`, () => visit(() => go('config', { file: s.source.file, line: s.source.line })),
        { title: 'Show this line in the configuration file' }, 'font-monospace') : null));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm card-table mb-0' },
    h('thead', {}, h('tr', {}, ['#', 'Label', 'Application', 'Arguments', 'Next', 'Source'].map(c => h('th', {}, c)))), h('tbody', {}, rows)));
}
