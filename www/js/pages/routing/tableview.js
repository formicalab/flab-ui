// One routing table of the Routing page: what it is for in plain words, the rules that look it up (as links), where its
// routes come from, and its routes in the order a lookup prefers them.
import { h } from '../../core/dom.js';
import { badge, cardHead, muted } from '../../core/ui.js';
import { linkTo, originBar } from './parts.js';
import { originMix } from './model.js';
import { conditionText } from './rules.js';
import { tableRoutesCard } from './routelist.js';
import { t, tn } from '../../core/i18n.js';

// What each table is for, in plain words.
const ROLE_TEXT = {
  main: 'Ordinary routes: most packets end up here.',
  local: 'The addresses of this router and the broadcast addresses of its networks. The kernel checks it first (rule 0), so packets for the router itself never leave it.',
  default: 'A last resort, checked after the other tables; normally empty.',
  prelocal: 'Consulted before the local table.',
  220: 'Where strongSwan puts the routes of policy-based IPsec tunnels. Route-based tunnels (XFRM interfaces) leave it empty.',
};
const TABLE_ICON = { main: 'list-ul', local: 'router', default: 'archive', 220: 'shield-lock' };

// `name` is a routing table's name or number; all other tables share one icon.
export const tableIcon = name => TABLE_ICON[name] ?? 'diagram-3';

// The rules that send lookups to the table, as links that show the rule.
function usedBy(entry, data, nav) {
  const rules = data.rules.filter(r => r.action === 'lookup' && r.table === entry.name).sort((a, b) => a.family - b.family || a.priority - b.priority);
  if (!rules.length) return h('div', { className: 'alert alert-warning mb-0 py-2' }, t('No policy rule looks up this table, so its routes are never used.'));
  return h('div', { className: 'vstack gap-1' },
    h('div', { className: 'subheader' }, t('Used by')),
    h('div', { className: 'd-flex flex-wrap column-gap-4 row-gap-1 rt-usedby' }, rules.map(r => h('span', { className: 'd-inline-flex align-items-center flex-wrap gap-2' },
      badge(`IPv${r.family}`, 'info'), linkTo(t('rule {priority}', { priority: r.priority }), 'Show this rule', () => nav.openRule(r.family, r.priority)),
      h('span', { className: 'text-secondary small' }, conditionText(r))))));
}

// The two cards of a table's section. `entry` is one of tablesOf().
export function tableView(entry, data, state, rerender, ctx, hitKey) {
  const routes = data.routes.filter(r => r.table === entry.name);
  const installed = routes.filter(r => !r.configState);
  const shared = installed.filter(r => r.nexthops.length > 1).length;
  const header = h('div', { className: 'card rt-table-head' },
    cardHead({
      iconName: tableIcon(entry.name),
      title: t('Table {name}', { name: entry.name }),
      subtitle: entry.id != null && String(entry.id) !== entry.name ? t('number {id}', { id: entry.id }) : null,
      end: h('span', { className: 'badge-list' }, badge(`IPv4 ${entry.v4}`, 'info'), badge(`IPv6 ${entry.v6}`, 'info')),
    }),
    h('div', { className: 'card-body vstack gap-3' },
      h('p', { className: 'fs-3 mb-0' }, t(ROLE_TEXT[entry.name] ?? 'A custom table: packets get here only when a rule sends them.')),
      usedBy(entry, data, ctx.nav),
      routes.length ? h('div', { className: 'vstack gap-1' },
        h('div', { className: 'subheader' }, t('Where the routes come from')),
        originBar(originMix(routes))) : null,
      shared ? muted(tn('{n} route shares its traffic over several next hops.', '{n} routes share their traffic over several next hops.', shared)) : null));
  return [header, tableRoutesCard(data, state, rerender, ctx, entry.name, hitKey)];
}
