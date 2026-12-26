// The Rules view of the Routing page: how the kernel picks a route, the policy rules of each address family in the order
// they are checked, each said in plain words with a link to its table, and the kernel settings that change routing.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, cardHead, datagrid, mono, muted } from '../../core/ui.js';
import { linkTo, rich } from './parts.js';
import { ruleOrigin, tableLabel } from './model.js';
import { t, tn } from '../../core/i18n.js';

//#region Words

// Each selector of `ip rule` in plain words.
const SELECTOR_TEXT = {
  from: v => t('from {source}', { source: v }),
  to: v => t('to {address}', { address: v }),
  iif: v => (v === 'lo' ? t('sent by this router') : t('arriving on {device}', { device: v })),
  oif: v => t('leaving through {device}', { device: v }),
  fwmark: v => t('marked {mark}', { mark: v }),
  uidrange: v => t('sent by users {range}', { range: v }),
  ipproto: v => t('of protocol {protocol}', { protocol: v }),
  sport: v => t('from port {port}', { port: v }),
  dport: v => t('to port {port}', { port: v }),
  tos: v => t('with type of service {value}', { value: v }),
  dsfield: v => t('with type of service {value}', { value: v }),
};

// Which packets a rule applies to, in words ("packets from 10.0.0.0/8, arriving on br-lan"); "every packet" when it has no condition.
export function conditionText(rule) {
  const parts = rule.selectors.map(([k, v]) => [k.replace(/^not /, ''), v]).filter(([k, v]) => !((k === 'from' || k === 'to') && v === 'all'))
    .map(([k, v]) => SELECTOR_TEXT[k]?.(v) ?? `${k} ${v}`);
  const negated = rule.selectors.some(([k]) => k.startsWith('not '));
  if (!parts.length) return negated ? t('no packet') : t('every packet');
  const list = parts.join(t(' and '));
  return negated ? t('every packet except those {conditions}', { conditions: list }) : t('packets {conditions}', { conditions: list });
}

// The rule as `ip rule` writes it, for those who read that.
function ruleLine(rule) {
  const sel = rule.selectors.map(([k, v]) => `${k} ${v}`).join(' ');
  const act = rule.action === 'lookup' ? `lookup ${rule.table}` : rule.action === 'goto' ? `goto ${rule.goto}` : rule.action;
  return `${sel} ${act}${rule.suppress_prefixlength != null ? ` suppress_prefixlength ${rule.suppress_prefixlength}` : ''}`;
}

//#endregion

//#region How the kernel decides

// The explanation at the top of the Rules view: the three steps in a picture, then the order the kernel works in and the
// cases that do not simply fall through to the next rule. Priority and table number are different things, which is easy
// to mix up because the well-known ones (0 and 255 for the local table, 32766 and 254 for main) are close.
function howCard() {
  const item = (...kids) => h('li', { className: 'mb-2' }, ...kids);
  const step = (text, last) => h('li', { className: `step-item${last ? ' active' : ''}` }, h('div', { className: 'h4 m-0' }, text));
  return h('div', { className: 'card' },
    cardHead({ iconName: 'info-circle', title: t('How the kernel picks a route') }),
    h('div', { className: 'rt-how card-body' },
      h('ul', { className: 'steps steps-counter mb-4' },
        step(t('A rule picks a table')), step(t('The most specific route wins')), step(t('The lowest metric breaks a tie'), true)),
      h('ol', { className: 'ps-4 mb-0' },
        item(h('strong', {}, t('Rules first.')), ' ', rich(t('The policy rules are checked from the lowest priority number to the highest. The first rule whose conditions match names a routing table to consult. A priority is only an order; it is not a table number (rule 0 looks up table 255, {local}).'), { local: mono('local') })),
        item(h('strong', {}, t('Routes live in tables.')), ' ', t('Every route, whatever its origin (static, connected, DHCP, BGP), sits in exactly one table, and it is considered only when a rule sends the lookup to that table.')),
        item(h('strong', {}, t('Then the longest prefix.')), ' ', t('Within the table the most specific matching destination wins, whatever its metric. A daemon such as BIRD first chooses its own best paths before exporting them to the kernel.')),
        item(h('strong', {}, t('Then the metric.')), ' ', t('Only between routes to the same destination in the same table, the lower metric wins; a higher metric makes a backup route that is used when the better one is gone (for example because its interface went down). A metric is never compared across tables: the table a rule selects is searched first, whatever the metrics elsewhere. A blank metric on a static route inherits the interface\'s.')),
        item(h('strong', {}, t('No route in that table?')), ' ', t('The kernel goes on to the next rule. If no rule produces a route, the destination is unreachable.')),
        item(h('strong', {}, t('Exceptions.')), ' ', rich(t('A matching blackhole, unreachable or prohibit route, or a rule with such an action, ends the lookup at once. A throw route means "not in this table, keep going". {suppress} counts a too-short match, such as a default route, as a miss.'), { suppress: mono('suppress_prefixlength') })))));
}

//#endregion

//#region Policy rules

// What a rule does: consult a table (a link), jump to another rule, or drop the packet.
function actionText(rule, data, nav) {
  if (rule.action === 'lookup') {
    return h('span', {}, t('look in table'), ' ', linkTo(tableLabel(rule.table, data.table_ids), 'Show this table', () => nav.openTable(rule.table), 'fw-bold'),
      rule.suppress_prefixlength != null ? h('span', { className: 'text-secondary' }, ` ${rule.suppress_prefixlength === 0 ? t('but not its default route') : t('ignoring routes of /{length} or shorter', { length: rule.suppress_prefixlength })}`) : null);
  }
  if (rule.action === 'goto') return h('span', {}, t('continue at rule'), ' ', linkTo(String(rule.goto), 'Show this rule', () => nav.openRule(rule.family, rule.goto), 'fw-bold'));
  return badge(rule.action, rule.action === 'l3mdev' ? 'info' : 'danger', 'Matching packets are not routed');
}

// Who added a rule, as far as that can be told (see ruleOrigin).
function authorBadge(rule, data) {
  const o = ruleOrigin(rule, data);
  if (o.kind === 'kernel') return h('span', { className: 'badge bg-secondary-lt', title: o.title }, t('kernel default'));
  return badge(o.label === 'unknown' ? t('unknown') : o.label, o.kind === 'unknown' ? 'warning' : 'info', o.title);
}

// One rule of the ladder. A rule that sends to a table with no route has no effect and is faded.
function ruleItem(rule, data, nav) {
  const routes = rule.action === 'lookup' ? data.routes.filter(r => r.table === rule.table && r.family === rule.family && !r.configState).length : null;
  const idle = routes === 0;
  return h('li', { className: 'rt-rule list-group-item d-flex flex-wrap align-items-center column-gap-3 row-gap-2', id: `rt-rule-${rule.family}-${rule.priority}` },
    h('div', { className: 'rt-prio text-center flex-shrink-0', title: t('Priority: lower numbers are checked first') },
      h('div', { className: 'subheader' }, t('Rule')), h('div', { className: 'font-monospace fw-bold' }, String(rule.priority))),
    h('div', { className: `flex-fill min-w-0${idle ? ' opacity-50' : ''}` },
      h('div', { className: 'd-flex align-items-center flex-wrap column-gap-2 row-gap-1' },
        h('span', { className: 'text-break' }, conditionText(rule)), icon('arrow-right', 16, 'text-secondary'), actionText(rule, data, nav),
        routes == null ? null : h('span', { className: `badge ${idle ? 'badge-outline text-secondary' : 'bg-primary-lt'}` }, idle ? t('empty: no effect now') : tn('{n} route', '{n} routes', routes))),
      h('div', { className: 'small text-secondary font-monospace text-break' }, ruleLine(rule))),
    h('div', { className: 'ms-auto' }, authorBadge(rule, data)));
}

// The rules of one family as a ladder, in the order they are checked.
function familyRules(family, data, nav) {
  const rules = data.rules.filter(r => r.family === family).sort((a, b) => a.priority - b.priority);
  return h('div', { className: 'card' },
    cardHead({ iconName: 'list-ul', title: t('IPv{family} policy rules', { family }), subtitle: t('Checked from top to bottom; the first one that yields a route decides') }),
    h('ol', { className: 'list-group list-group-flush list-unstyled rt-rules mb-0' }, rules.length ? rules.map(r => ruleItem(r, data, nav)) : h('li', { className: 'list-group-item text-secondary' }, t('No policy rules'))));
}

//#endregion

//#region Kernel settings

// The switches of the kernel that change how packets are routed, in words; nothing for a plugin that does not report them.
function kernelCard(sysctl) {
  if (!sysctl) return null;
  const onOff = v => (v == null || v === '' ? muted('–') : v === '0' ? badge(t('off'), 'warning') : badge(t('on'), 'success'));
  const rp = { 0: t('off'), 1: t('strict: a packet must arrive on the interface its reply would use'), 2: t('loose: the source only has to be reachable somehow') }[sysctl.rp_filter];
  const hash = { 0: t('by addresses: all traffic between two hosts takes one path'), 1: t('by addresses and ports: each connection can take another path'), 2: t('by the inner packet of a tunnel'), 3: t('by custom fields') }[sysctl.multipath_hash];
  return h('div', { className: 'card rt-kernel' },
    cardHead({ iconName: 'gear', title: t('Kernel settings that affect routing') }),
    h('div', { className: 'card-body' }, datagrid([
      [t('IPv4 forwarding'), onOff(sysctl.ip_forward)],
      [t('IPv6 forwarding'), onOff(sysctl.v6_forwarding)],
      [t('Reverse path filter'), rp ?? muted('–')],
      [t('Load sharing (ECMP)'), hash ?? muted('–')],
    ])));
}

//#endregion

// The nodes of the Rules view.
export function rulesView(data, nav) {
  return [howCard(), ...[4, 6].map(f => familyRules(f, data, nav)), kernelCard(data.sysctl)];
}
