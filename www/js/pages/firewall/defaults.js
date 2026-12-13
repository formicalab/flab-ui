// The global defaults (the first `defaults` section of /etc/config/firewall): the default policies card (placed directly above the zone matrix so
// verdict changes preview live in the matrix) and the Global settings panel (protections, flow offloading and kernel switches).
import { h } from '../../core/dom.js';
import { badge, cardHead, rollbackBadge } from '../../core/ui.js';
import { fieldRow } from '../../core/forms.js';
import { t } from '../../core/i18n.js';
import { DEFAULT_FIELDS, DEFAULT_GROUPS } from './schema.js';
import { isShown } from './edit.js';
import { fieldSection } from './parts.js';

// The options whose value decides which other controls are shown, so changing one redraws the page.
const REDRAWS = new Set(['synflood_protect', 'flow_offloading']);

// Verdict button colors matching the matrix: green ACCEPT, red REJECT, dark DROP.
const VERDICT_BTN = { ACCEPT: 'btn-success', REJECT: 'btn-danger', DROP: 'btn-dark' };
const VERDICT_BADGE = { ACCEPT: 'success', REJECT: 'danger', DROP: '' };
const VERDICT_TIP = {
  ACCEPT: 'ACCEPT: allows packets',
  REJECT: 'REJECT: refuses packets with a reply (TCP RST / ICMP unreachable)',
  DROP: 'DROP: silently discards packets with no reply',
};

// Segmented ACCEPT / REJECT / DROP selector for one default policy field (`input`, `output`, `forward`).
function policyPicker(f, ctx) {
  const values = ctx.draft.defaults;
  const active = (values[f.key] || f.default || 'DROP').toUpperCase();
  const group = h('div', { className: 'btn-group w-100', role: 'group', ariaLabel: t(f.label) },
    f.options.map(verdict => {
      const on = active === verdict;
      const btn = h('button', {
        type: 'button',
        className: `btn btn-sm fw-bold ${on ? VERDICT_BTN[verdict] : 'btn-outline-secondary'}`,
        title: t(VERDICT_TIP[verdict]),
        disabled: !ctx.canEdit,
        onclick: () => {
          if (active === verdict) return;
          values[f.key] = verdict;
          ctx.touched();
          ctx.redraw();
        },
      }, verdict);
      btn.setAttribute('aria-pressed', String(on));
      return btn;
    }));
  ctx.inputs[`defaults:${f.key}`] = group;
  return h('div', { className: 'col-md-4 set-field' },
    h('label', { className: 'form-label' }, t(f.label)),
    group,
    f.hint ? h('div', { className: 'text-secondary small mt-1' }, t(f.hint)) : null);
}

// The Default policies card, placed directly above the zone matrix so changing `defaults.forward` previews live in the matrix.
export function defaultPoliciesCard(ctx) {
  const g = DEFAULT_GROUPS.find(x => x.id === 'policy');
  const fields = DEFAULT_FIELDS.filter(f => f.group === 'policy');
  const subtitle = [
    h('div', {}, t('The verdict for traffic that no zone, rule or forwarding decides. A zone with an empty policy uses these.')),
    h('div', {}, t('Without a value the firewall drops (OpenWrt\'s own configuration sets input and forward to REJECT and output to ACCEPT).')),
  ];
  return h('div', { className: 'card fw-defaults' },
    cardHead({ iconName: 'shield-lock', title: g.title, subtitle, end: rollbackBadge(30) }),
    h('div', { className: 'card-body' }, h('div', { className: 'row g-3' }, fields.map(f => policyPicker(f, ctx)))));
}

// The header of the Global settings panel: active default verdicts and offloading mode.
export function defaultsHead(draft) {
  const d = draft.defaults;
  const inp = (d.input || 'DROP').toUpperCase();
  const fwd = (d.forward || 'DROP').toUpperCase();
  return cardHead({
    iconName: 'gear', title: 'Global settings',
    subtitle: 'Protections, flow offloading and kernel switches',
    end: [
      rollbackBadge(30),
      badge(`input ${inp}`, VERDICT_BADGE[inp] ?? '', 'Default policy for traffic to the router, for a zone with none of its own'),
      badge(`forward ${fwd}`, VERDICT_BADGE[fwd] ?? '', 'Default policy for unforwarded inter-zone traffic and zones with none of their own'),
      d.flow_offloading ? badge(d.flow_offloading_hw ? t('hardware offloading') : t('software offloading'), 'success') : null,
    ],
  });
}

// The body of Global settings (Protection, Flow offloading, Advanced — Default policies live above the zone matrix).
export function defaultsBody(ctx) {
  const values = ctx.draft.defaults;
  const groups = DEFAULT_GROUPS.filter(g => g.id !== 'policy').map(g => {
    const fields = DEFAULT_FIELDS.filter(f => f.group === g.id && isShown(f, values));
    if (!fields.length) return null;
    const nodes = fields.map(f => fieldRow(f, {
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
