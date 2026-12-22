// The drawer that explains how BIRD chose among the routes of one prefix: every candidate with the values the selection rules compare,
// and, for each one that was not chosen, the rule it lost on. The reasoning is in routemodel.js; this only draws it. Each candidate is a
// Tabler card with a status edge (green: best, blue: equal-cost path), its figures a datagrid.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { badge, datagrid, mono, muted } from '../../../core/ui.js';
import { openDrawer } from '../../../core/drawer.js';
import { RULE_LABELS, explainPrefix } from './routemodel.js';
import { asPath, peerDot } from './util.js';
import { t, tn } from '../../../core/i18n.js';
import { appLocale } from '../../../core/format.js';

// The badge of a row: what the route is for BIRD, and the color of its card's status edge.
const ROLE = {
  best: ['Best', 'success', 'The route BIRD uses', 'success'],
  ecmp: ['ECMP', 'info', 'Installed in the kernel next to the best path', 'info'],
  backup: ['Backup', '', 'Valid, used only if the better paths disappear', 'secondary'],
  other: ['Not selected', '', 'A route of another protocol', 'secondary'],
};

// The card of one candidate: who offers it, its badge, the figures BIRD compared, and why it was or was not chosen.
function item(r, data) {
  const c = r.candidate;
  const [label, kind, title, edge] = ROLE[r.role];
  const bgp = c.kind === 'bgp';
  return h('div', { className: `bgp-why-item card card-sm mb-0 ${r.role}` },
    h('div', { className: `card-status-start bg-${edge}` }),
    h('div', { className: 'card-body' },
      h('div', { className: 'd-flex flex-wrap align-items-center justify-content-between gap-2 mb-2' },
        bgp ? h('strong', { className: 'd-inline-flex align-items-center gap-2' }, peerDot(data, c.peer), c.peer) : h('span', {}, mono(c.peer), ' ', muted(t('(not BGP)'))),
        badge(t(label), kind, title)),
      datagrid([
        [t('Preference'), c.preference ?? '–'],
        ...(bgp ? [
          [t('Local pref'), c.localPref],
          [t('AS path'), asPath(c.path.as_path)],
          [t('Origin'), c.origin ?? '–'],
          ['MED', c.med],
          [t('Learned over'), c.external ? 'eBGP' : 'iBGP'],
          [t('Router ID'), c.routerId ? mono(c.routerId) : '–'],
        ] : []),
      ]),
      h('p', { className: 'bgp-why small mt-2 mb-0' }, r.reason)));
}

// Opens the drawer for `prefix`, from the data of the poll that is on screen (the drawer does not follow later polls: it says when it
// was drawn).
export function openRouteDetail(prefix, data) {
  const ex = explainPrefix(data, prefix);
  const body = h('div', {},
    ex.rows.length ? h('div', { className: 'bgp-why-list vstack gap-2' }, ex.rows.map(r => item(r, data))) : muted(t('BIRD has no route for this prefix any more.')),
    h('div', { className: 'subheader mt-3' }, t('How BIRD decides')),
    h('p', { className: 'text-secondary small' }, t('Between routes of one prefix BIRD first prefers the higher route preference, then applies these rules in order; the first rule on which two routes differ decides (BIRD 3 documentation, BGP route selection):')),
    h('ol', { className: 'small' }, RULE_LABELS.map(label => h('li', {}, t(label)))),
    h('p', { className: 'text-secondary small' }, t('BIRD\'s last rule, the distance to the boundary router (IGP metric), is not reported by BIRD and so is not shown. Paths that tie up to the router ID are installed together in the kernel when multipath is on (merge paths).')));
  openDrawer({
    title: prefix, icon: icon('signpost-split'),
    subtitle: tn('{n} route · as of {time}', '{n} routes · as of {time}', ex.rows.length, { time: new Date().toLocaleTimeString(appLocale()) }),
    body,
  });
}
