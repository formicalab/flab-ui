// The controls of the Dynamic DNS page's options: the option tables of schema.js drawn with the shared controls of core/forms.js, for the global
// settings in their panel and for a service in its side panel (servicedrawer.js).
import { fieldRow } from '../../core/forms.js';
import { t } from '../../core/i18n.js';
import { providerLabel } from './model.js';

// The option keys whose value changes which other controls are shown, so changing one redraws the form.
const REDRAWS = new Set(['service_name', 'ip_source', 'use_https', 'use_ipv6']);

// The field `f` of a service with its drop-down options filled in from what the router reported (`data`), and the texts that depend
// on the other values.
function fieldFor(data, svc, f, values) {
  let g = f;
  if (f.dynamic === 'providers') g = { ...f, options: data.providers.map(p => p.name), labels: Object.fromEntries(data.providers.map(p => [p.name, providerLabel(p)])) };
  else if (f.dynamic === 'networks') g = { ...f, options: data.networks };
  else if (f.dynamic === 'devices') g = { ...f, options: data.devices };
  if (f.key === 'ip_network') g = { ...g, blank: t('Default ({val})', { val: values.use_ipv6 ? 'wan6' : 'wan' }) };
  if (f.secret) g = { ...g, placeholder: svc.secrets?.[f.key] ? t('stored; leave empty to keep it') : t('not set') };
  return g;
}

// Connects the control of one field to `values` (the draft's, or the copy a form works on), under the control name `id` (also used to mark
// errors). `ctx` is { data, canEdit, inputs, touched, redraw }: the page's, or the side panel's own.
export function controlFor(ctx, f, id, values, svc = null) {
  const field = svc ? fieldFor(ctx.data, svc, f, values) : f;
  return fieldRow(field, {
    id,
    get: () => values[f.key],
    set: v => { values[f.key] = v; if (svc && REDRAWS.has(f.key)) queueMicrotask(() => ctx.redraw()); },
    disabled: !ctx.canEdit,
    touched: ctx.touched,
    redraw: ctx.redraw,
    register: (el, index) => { if (index == null) ctx.inputs[id] = el; else (ctx.inputs[id] ??= [])[index] = el; },
  });
}
