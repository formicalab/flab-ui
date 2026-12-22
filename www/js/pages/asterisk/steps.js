// Shared pieces of the Dialplan tab: the listing of an extension's steps (with what each step jumps to and dials) and the jump to a
// destination. Used by the browser and by the number tester.
import { h } from '../../core/dom.js';
import { badge, linkButton, muted } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { appInfo } from './apps.js';
import { globalVars, stepDials, stepJumps } from './dialplanmodel.js';
import { endpointKind } from './pjsipmodel.js';
import { dot } from './parts.js';
import { go, rerender, state, visit } from './state.js';

// A text with its ${variables} and $[expressions] marked, and the redaction marker flagged.
export function dataNodes(text) {
  return text.split(/(\$\{[^}]*\}|\$\[[^\]]*\]|<redacted>)/).filter(p => p !== '').map(part => {
    if (part === '<redacted>') return h('span', { className: 'badge bg-warning-lt', title: t('The value is hidden by flab-ui') }, part);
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
    const where = j.dynamic ? t('through a variable') : same ? `${j.prio}${j.label ? ` [${j.label}]` : ''}` : `${j.context},${j.exten},${j.prio}`;
    const text = `${j.branch === 'always' ? '→' : j.branch === 'then' ? t('→ if true:') : t('→ else:')} ${where}`;
    const missingText = j.missing === 'context'
      ? t('{text} (no such context)', { text })
      : j.missing === 'extension'
        ? t('{text} (no such extension)', { text })
        : t('{text} (no such label)', { text });
    out.push(j.dynamic ? muted(text) : j.missing
      ? badge(missingText, 'warning')
      : linkButton(h('span', {}, text), () => jumpTo(j.context, j.exten, j.prio), { title: j.cond ? t('When {cond}', { cond: j.cond }) : t('Show the destination') }, 'ast-jump text-start'));
  }
  for (const d of stepDials(step, globalVars(dp))) {
    if (d.kind === 'endpoint') {
      const tg = map.targets.find(x => x.id === `tg:${d.endpoint}`);
      out.push(h('span', { className: 'text-nowrap', title: (tg?.known ? `${d.endpoint}: ${t(tg.state)}` : t('Asterisk has no endpoint {name}', { name: d.endpoint })) + (d.via ? ` (${t('the value of {via}', { via: d.via })})` : '') },
        dot(tg?.known ? endpointKind({ state: tg.state, role: tg.role }) : 'danger'), t('calls {name}', { name: d.endpoint })));
    } else if (d.kind === 'dynamic') out.push(muted('calls an endpoint chosen at run time'));
    else if (d.kind === 'local') out.push(muted(t('calls a Local channel into {ctx}', { ctx: d.context ?? '?' })));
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
      h('td', { className: 'ast-src text-nowrap' }, s.source ? linkButton(h('span', {}, `${s.source.file}:${s.source.line}`), () => visit(() => go('config', { file: s.source.file, line: s.source.line })),
        { title: t('Show this line in the configuration file') }, 'font-monospace') : null));
  });
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm card-table mb-0' },
    h('thead', {}, h('tr', {}, ['#', 'Label', 'Application', 'Arguments', 'Next{column}', 'Source'].map(c => h('th', {}, t(c, { column: '' }))))), h('tbody', {}, rows)));
}
