// Unified Path Inspector drawer for the Firewall page: clicking any cell in the matrix or any arrow in the topology
// diagram opens this panel showing the exact fw4 evaluation order for `src -> dest`:
//   Step 1: specific traffic rules and port forwards matching this path (evaluated first)
//   Step 2: the default verdict governing this path (zone Input / Output / Intra-zone forward, or inter-zone forwarding)
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { badge, button, mono } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { buildMatrix, ROUTER } from './model.js';

const VERDICT_BADGE = { ACCEPT: 'success', REJECT: 'danger', DROP: '', DNAT: 'info' };

const endLabel = end => (end === ROUTER ? t('Router') : end);

// Matches enabled rules and port forwards that apply to `src -> dest` (mirrors buildMatrix() semantics).
function matchingItems(fw, src, dest) {
  const names = fw.zones.filter(z => z.enabled).map(z => z.name);
  const hasSrc = r => (r.src === '*' ? names.includes(src) : r.src ? r.src === src : src === ROUTER);
  const hasDest = r => (r.dest === '*' ? names.includes(dest) : r.dest ? r.dest === dest : dest === ROUTER);
  const rules = (fw.rules ?? []).filter(r => r.enabled && hasSrc(r) && hasDest(r));
  const redirects = (fw.redirects ?? []).filter(r => r.enabled && r.kind !== 'nat' && r.target === 'DNAT' && hasSrc(r) && hasDest(r));
  return { rules, redirects };
}

// Describes what kind of fw4 path `src -> dest` is.
function pathMeta(src, dest) {
  if (src === ROUTER) return { kind: 'output', zone: dest, field: 'output', dir: 'Output', subtitle: t('Output: traffic from the router to zone "{zone}"', { zone: dest }) };
  if (dest === ROUTER) return { kind: 'input', zone: src, field: 'input', dir: 'Input', subtitle: t('Input: traffic from zone "{zone}" to the router itself', { zone: src }) };
  if (src === dest) return { kind: 'intra', zone: src, field: 'forward', dir: 'Intra-zone forward', subtitle: t('Intra-zone forward: traffic between interfaces inside zone "{zone}"', { zone: src }) };
  return { kind: 'cross', zone: null, field: null, dir: 'Inter-zone forwarding', subtitle: t('Inter-zone forwarding: traffic from zone "{src}" to zone "{dest}"', { src, dest }) };
}

// Opens the Path Inspector drawer for `src -> dest`. `getFw()` returns the current effectiveView so the drawer redraws live after edits.
export function openPathDrawer({ src, dest, getFw, ctx, onClose }) {
  const meta = pathMeta(src, dest);
  const title = `${endLabel(src)} → ${endLabel(dest)}`;

  const renderBody = () => {
    const fw = getFw();
    const m = buildMatrix(fw);
    const cell = m.rows.find(r => r.src === src)?.cells[m.ends.indexOf(dest)];
    if (!cell) return h('div', { className: 'text-secondary' }, t('This path is no longer present.'));

    const { rules, redirects } = matchingItems(fw, src, dest);
    const matches = [
      ...rules.map(r => ({ kind: 'rules', id: r.id, name: r.name || r.key || r.id, target: r.target, words: r.words })),
      ...redirects.map(r => ({ kind: 'redirects', id: r.id, name: r.name || r.key || r.id, target: 'DNAT', words: r.words })),
    ];

    // Step 1: specific rules & port forwards evaluated before the default verdict.
    const step1 = h('section', { className: 'vstack gap-2' },
      h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        h('div', { className: 'subheader mb-0' }, t('Step 1 · Specific rules & port forwards')),
        badge(tn('{n} match', '{n} matches', matches.length), matches.length ? 'warning' : '')),
      h('p', { className: 'text-secondary small mb-1' }, t('Evaluated first. A matching rule overrides the default verdict below for that specific traffic.')),
      matches.length
        ? h('div', { className: 'list-group list-group-flush border rounded' }, matches.map(item => {
          const canOpen = Boolean(ctx?.canEdit && item.id != null && ctx.edit);
          const row = h('div', {
            className: `list-group-item d-flex align-items-start justify-content-between gap-2${canOpen ? ' list-group-item-action cursor-pointer' : ''}`,
            ...(canOpen ? { role: 'button', tabIndex: 0, onclick: () => ctx.edit(item.kind, item.id) } : {}),
          },
          h('div', { className: 'min-width-0' },
            h('div', { className: 'fw-medium text-truncate' }, item.name),
            item.words ? h('div', { className: 'text-secondary small text-truncate' }, item.words) : null),
          badge(item.target, VERDICT_BADGE[item.target] ?? ''));
          return row;
        }))
        : h('div', { className: 'text-secondary small border rounded p-3' }, t('No specific rule overrides this path.')));

    // Step 2: default verdict governing this path (read-only explanation + cogwheel link to the real zone settings).
    let controlNode = null;
    if (meta.kind === 'cross') {
      const allowed = cell.policy === 'ACCEPT';
      const fallback = fw.defaults?.forward ?? 'REJECT';
      const srcZone = fw.zones.find(z => z.name === src);
      controlNode = h('div', { className: 'vstack gap-2' },
        h('p', { className: 'text-secondary small mb-1' }, allowed
          ? t('Allowed by inter-zone forwarding from zone "{src}" to zone "{dest}".', { src, dest })
          : t('No inter-zone forwarding from zone "{src}" to zone "{dest}": packets fall back to the global Forward policy ({verdict}).', { src, dest, verdict: fallback })),
        ctx?.canEdit && srcZone?.id != null
          ? h('div', {}, button(t('Open zone "{zone}" settings', { zone: src }), 'gear', () => ctx.edit('zones', srcZone.id), 'btn-outline-secondary'))
          : null,
        !allowed ? h('div', { className: 'text-secondary small' },
          t('To change the fallback verdict for all unforwarded zone pairs, change Forward in Default policies above the matrix.')) : null);
    } else {
      const zoneObj = fw.zones.find(z => z.name === meta.zone);
      controlNode = h('div', { className: 'vstack gap-2' },
        h('p', { className: 'text-secondary small mb-1' },
          t('Controlled by zone "{zone}" {dir} policy.', { zone: meta.zone, dir: t(meta.dir) })),
        ctx?.canEdit && zoneObj?.id != null
          ? h('div', {}, button(t('Open zone "{zone}" settings', { zone: meta.zone }), 'gear', () => ctx.edit('zones', zoneObj.id), 'btn-outline-secondary'))
          : null);
    }

    const step2 = h('section', { className: 'vstack gap-2' },
      h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        h('div', { className: 'subheader mb-0' }, t('Step 2 · Default verdict')),
        badge(cell.policy, VERDICT_BADGE[cell.policy] ?? '')),
      controlNode);

    const netNote = meta.zone
      ? (() => {
        const z = fw.zones.find(x => x.name === meta.zone);
        return z?.networks?.length ? h('div', { className: 'text-secondary small' }, t('Zone interfaces:'), ' ', mono(z.networks.join(', '))) : null;
      })()
      : null;

    return h('div', { className: 'vstack gap-4' }, netNote, step1, h('hr', { className: 'my-0' }), step2);
  };

  const drawer = openDrawer({
    title,
    subtitle: meta.subtitle,
    icon: icon('shield-check', 20),
    body: renderBody(),
    onClose,
  });
  return drawer;
}
