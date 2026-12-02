// The panel of the global defaults (the first `defaults` section of /etc/config/firewall): the default policies, the protections, flow offloading and the
// kernel switches, each group under its own heading. The controls come from the option table in schema.js through core/forms.js; edits go straight into
// the page's draft.
import { h } from '../../core/dom.js';
import { badge, cardHead } from '../../core/ui.js';
import { fieldRow } from '../../core/forms.js';
import { DEFAULT_FIELDS, DEFAULT_GROUPS } from './schema.js';
import { isShown } from './edit.js';
import { fieldSection } from './parts.js';

// The options whose value decides which other controls are shown, so changing one redraws the page.
const REDRAWS = new Set(['synflood_protect', 'flow_offloading']);

// The header of the panel: the policies and the offloading mode that are in force.
export function defaultsHead(draft) {
  const d = draft.defaults;
  return cardHead({
    iconName: 'gear', title: 'Global settings',
    subtitle: 'The defaults section: default policies, protections, flow offloading and kernel switches',
    end: [
      badge(`input ${(d.input || 'drop').toLowerCase()}`, 'info', 'Default policy for traffic to the router, for a zone with none of its own'),
      badge(`forward ${(d.forward || 'drop').toLowerCase()}`, 'info', 'Default policy for traffic between interfaces of a zone, for a zone with none of its own'),
      d.flow_offloading ? badge(d.flow_offloading_hw ? 'hardware offloading' : 'software offloading', 'success') : null,
    ],
  });
}

// The body. `ctx` is { draft, canEdit, inputs, touched(), redraw() }: the draft's `defaults` values are edited in place, `inputs` collects the
// controls by option name so the page can mark the ones that hold an error.
export function defaultsBody(ctx) {
  const values = ctx.draft.defaults;
  const groups = DEFAULT_GROUPS.map(g => {
    const fields = DEFAULT_FIELDS.filter(f => f.group === g.id && isShown(f, values));
    if (!fields.length) return null;
    const nodes = fields.map(f => fieldRow(f.type === 'enum' && f.default != null ? { ...f, blank: `Default (${f.labels?.[f.default] ?? f.default})` } : f, {
      id: `defaults-${f.key}`,
      get: () => values[f.key],
      set: v => { values[f.key] = v; if (REDRAWS.has(f.key)) queueMicrotask(() => ctx.redraw()); },
      disabled: !ctx.canEdit,
      touched: ctx.touched,
      redraw: ctx.redraw,
      register: el => { ctx.inputs[`defaults:${f.key}`] = el; },
    }));
    return fieldSection(g, nodes, { columns: true });
  });
  return h('div', { className: 'fw-defaults vstack gap-4' }, groups);
}
