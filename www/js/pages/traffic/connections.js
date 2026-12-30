// The Connections tab of the Traffic page: the router's connection tracking table (flab.traffic connections), what it
// holds by protocol, state and host, and the entries themselves with the translated address when NAT changed it.
import { h, onActivate } from '../../core/dom.js';
import { badge, button, cardHead, healthBanner, muted, replyText, statCard, statCards } from '../../core/ui.js';
import { openClientDrawer } from '../../core/clientdrawer.js';
import { ubus, optional, can } from '../../core/ubus.js';
import { createSections } from '../../core/sections.js';
import { pushEntry } from '../../core/backnav.js';
import { legend } from '../../core/forms.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import {
  connectionFindings, endpoint, fmtPct, fmtSize, fmtTimeout, hostName, natSummary, protoLabel, protocolSummary, stateBadges,
  stateCount, tableLoad,
} from './model.js';
import { moreFooter } from './parts.js';

// The most entries drawn before "Show all".
const ROW_LIMIT = 100;

// Reverse-DNS names of addresses the router has no name for, address to name ('' when there is none), looked up while their table or list is on show. Kept across
// redraws, so each address is asked once. Batches of 5: the plugin gives a slow resolver 5 seconds a call; each batch that finds a name redraws.
const resolved = new Map();
async function lookupNames(addrs, rerender) {
  if (!can('flab.network', 'rdns')) return;
  const missing = addrs.filter(a => !resolved.has(a));
  for (const a of missing) resolved.set(a, '');
  for (let i = 0; i < missing.length; i += 5) {
    const reply = await optional(ubus('flab.network', 'rdns', { ips: missing.slice(i, i + 5) }));
    const found = Object.entries(reply?.names ?? {});
    for (const [addr, name] of found) resolved.set(addr, name);
    if (found.length) rerender();
  }
}

// The summary cards of the table.
function summary(data) {
  const a = data.aggregates;
  const ps = protocolSummary(a);
  const load = tableLoad(data.count, data.max);
  const top = a.sources.by_connections[0];
  const lostShare = data.parsed ? a.unreplied / data.parsed * 100 : 0;
  const off = a.offloaded ?? 0;
  const hwoff = a.hw_offloaded ?? 0;
  const offShare = data.parsed ? off / data.parsed * 100 : 0;
  const tone = load.level === 'bad' ? 'danger' : load.level === 'warn' ? 'warning' : 'primary';
  return statCards(
    statCard(t('Connections'), data.count != null ? fmtNum(data.count) : fmtNum(data.total), data.max ? t('of {max} · {pct}% used', { max: fmtNum(data.max), pct: fmtPct(load.pct) }) : t('no limit reported'), { iconName: 'diagram-3', tone, valueClass: load.level === 'bad' ? 'text-danger' : load.level === 'warn' ? 'text-warning' : '' }),
    statCard(t('By protocol'), `${fmtNum(ps.tcp)} TCP`, t('{udp} UDP · {icmp} ICMP · {other} other', { udp: fmtNum(ps.udp), icmp: fmtNum(ps.icmp), other: fmtNum(ps.other) }), { iconName: 'list-ul' }),
    statCard(t('Established'), fmtNum(stateCount(a, 'ESTABLISHED')), t('{n} waiting to close', { n: fmtNum(stateCount(a, 'TIME_WAIT')) }), { iconName: 'check-circle', tone: 'success' }),
    statCard(t('Offloaded'), fmtNum(off), off ? `${fmtPct(offShare)}% · ${fmtNum(hwoff)} HW · ${fmtNum(off - hwoff)} SW` : t('none in flowtable'), { iconName: 'speedometer2', tone: hwoff ? 'success' : off ? 'info' : 'secondary' }),
    statCard(t('Unanswered'), fmtNum(a.unreplied), t('{pct}% never got a reply', { pct: fmtPct(lostShare) }), { iconName: 'exclamation-triangle', tone: a.unreplied && lostShare >= 25 ? 'warning' : 'secondary', valueClass: a.unreplied && lostShare >= 25 ? 'text-warning' : '' }),
    statCard(t('Translated (NAT)'), fmtNum(a.nat), t('an address or port was rewritten'), { iconName: 'arrow-left-right' }),
    statCard(t('Busiest source'), top ? hostName(data.names, top.addr) : '–', top ? t('{n} connections', { n: fmtNum(top.connections) }) : t('nothing tracked'), { iconName: 'laptop' }));
}

// A host as its name, bold, over its address; the address alone when it has no name.
const hostLabel = (name, address) => (name
  ? h('div', { className: 'min-w-0 text-break' }, h('strong', {}, name), h('div', { className: 'font-monospace text-secondary' }, address))
  : h('span', { className: 'font-monospace' }, address));

// One small list of hosts for a top-hosts card: the host (name above its address), its connections and, when the
// router keeps byte counters, its traffic. A click filters the table to that host.
function hostList(caption, list, names, acct, pick) {
  const rows = list.map(x => {
    const inspect = t('Inspect {name}', { name: names[x.addr] ?? x.addr });
    return h('tr', { className: 'cursor-pointer', tabIndex: 0, title: t('Show only this host'), onclick: () => pick(x.addr), onkeydown: onActivate(() => pick(x.addr)) },
      h('td', {}, h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        hostLabel(names[x.addr], x.addr),
        button('', 'laptop', e => { e.stopPropagation(); openClientDrawer({ ip: x.addr, name: names[x.addr] }); }, 'btn-icon btn-ghost-secondary btn-sm', { title: inspect, ariaLabel: inspect }))),
      h('td', { className: 'text-end text-nowrap' }, fmtNum(x.connections), x.unreplied ? h('div', {}, badge(t('{n} unanswered', { n: fmtNum(x.unreplied) }), 'warning')) : null),
      acct ? h('td', { className: 'text-end text-nowrap' }, fmtBytes(x.bytes)) : null);
  });
  return h('div', { className: 'col-12 col-lg-6' },
    h('h3', { className: 'subheader mb-2' }, caption),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-hover tr-hosts' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Host')), h('th', { className: 'text-end' }, t('Connections')), acct ? h('th', { className: 'text-end' }, t('Traffic')) : null)),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: acct ? 3 : 2, className: 'text-secondary' }, t('Nothing to show')))))));
}

// A card with the busiest hosts as sources (who opens connections) or destinations (who is contacted): by number of
// connections and by traffic.
function topCard(title, lists, data, pick) {
  const acct = data.acct !== false;
  return h('div', { className: 'card' },
    cardHead({ iconName: title === 'Busiest sources' ? 'arrow-up' : 'arrow-down', title, subtitle: t('of the {n} entries analyzed', { n: fmtNum(data.parsed) }) }),
    h('div', { className: 'card-body' },
      h('div', { className: 'row g-4' },
        hostList(t('By connections'), lists.by_connections, data.names, acct, pick),
        acct ? hostList(t('By traffic'), lists.by_bytes, data.names, acct, pick) : null)));
}

// The original-direction cell of an entry: source → destination, each as its name over its address and port (see hostLabel).
function flowCell(e, names) {
  return h('div', { className: 'd-flex align-items-start gap-2' },
    hostLabel(names[e.src], endpoint(e.src, e.sport)),
    h('span', { className: 'text-secondary' }, '→'),
    hostLabel(names[e.dst], endpoint(e.dst, e.dport)));
}

// The translated cell: which kind of NAT changed the entry and what the other side sees.
function natCell(e) {
  const n = natSummary(e);
  if (!n) return muted('–');
  const label = { source: 'SNAT', destination: 'DNAT', both: 'SNAT + DNAT' }[n.kind];
  const title = { source: 'Source NAT (masquerade): the source address or port was rewritten', destination: 'Destination NAT (port forward): the destination address or port was rewritten', both: 'Both the source and the destination were rewritten' }[n.kind];
  return h('div', {}, badge(label, 'info', title), h('div', { className: 'font-monospace small' }, n.text));
}

// The packets and bytes cell of an entry (original direction ↑, reply ↓), or a dash when the router keeps no counters.
function sizeCell(e) {
  const s = fmtSize(e);
  if (!s) return muted('–');
  return h('div', {}, h('div', {}, s.bytes), h('div', { className: 'text-secondary small' }, t('{n} packets', { n: s.packets })));
}

// The entries table card: the entries the router returned (already filtered, sorted and cut), at most ROW_LIMIT
// drawn until "Show all".
function entriesCard(data, state, rerender) {
  const shown = state.all ? data.entries : data.entries.slice(0, ROW_LIMIT);
  const rows = shown.map(e => h('tr', { className: (e.flags ?? []).includes('UNREPLIED') ? 'tr-lost table-warning' : '' },
    h('td', {}, h('div', {}, badge(e.family === 6 ? 'v6' : 'v4', ''), ' ', protoLabel(e))),
    h('td', {}, flowCell(e, data.names)),
    h('td', {}, natCell(e)),
    h('td', {}, h('div', { className: 'badge-list' }, stateBadges(e).map(b => badge(b.text, b.kind, b.title)))),
    h('td', { className: 'text-end' }, fmtTimeout(e)),
    h('td', {}, sizeCell(e))));
  const sorted = { bytes: t('most traffic first'), packets: t('most packets first'), timeout: t('longest remaining life first') }[data.request.sort];
  return h('div', { className: 'card' }, cardHead({ iconName: 'list-ul', title: 'Connections', subtitle: t('{shown} shown of {matched} matching · {sorted}', { shown: fmtNum(data.entries.length), matched: fmtNum(data.matched), sorted }) }),
    legend([[
      t('One row per tracked connection. '), h('strong', {}, t('Original')), t(' is what the sender used (↑ is the direction of the first packet, ↓ the replies); '),
      h('strong', {}, t('Translated')), t(' appears when the router rewrote an address or port: SNAT is the masquerade of the LAN behind the WAN address, DNAT a port forward from outside. '),
      h('strong', {}, 'UNREPLIED'), t(' marks connections that never got an answer. The remaining life is the kernel timeout; a flow in the flow table is offloaded and has none.')]]),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table card-table table-hover tr-conns', style: 'min-width: 60rem' },
      h('thead', {}, h('tr', {}, ['Protocol', 'Original', 'Translated (NAT)', 'State', 'Time left', data.acct === false ? 'Size (counters off)' : 'Size'].map((c, i) => h('th', { className: i === 4 ? 'text-end' : '' }, t(c))))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 6, className: 'text-secondary' }, state.q || state.proto !== 'all' || state.scope !== 'all' ? t('No connection matches the filter') : t('The table is empty')))))),
    data.entries.length > shown.length ? moreFooter(t('Showing the first {shown} of {total} entries.', { shown: shown.length, total: data.entries.length }),
      button(t('Show all {n}', { n: data.entries.length }), null, () => { state.all = true; rerender(); })) : null,
    data.matched > data.entries.length ? moreFooter(t('The router returned {returned} of the {matched} matching entries; raise the row limit or narrow the filter to see others.', { returned: fmtNum(data.entries.length), matched: fmtNum(data.matched) })) : null);
}

// The nodes of the Connections tab. `data` is the flab.traffic connections reply and `pick` filters the table to one
// host (a click on a host in the top lists).
export function connectionsView(data, state, rerender, pick) {
  if (!data.ok) return [healthBanner([{ level: 'bad', text: replyText(data, data.error) }], '')];
  const findings = connectionFindings(data);
  if (!data.available) return [healthBanner(findings, '')];
  // A click on a host in the top lists filters the table to it, so the table is the section to show. Back returns to that list, without the filter.
  const pickHost = addr => {
    const from = { csec: state.csec, q: state.q };
    const y = window.scrollY;
    pushEntry(() => {
      state.csec = from.csec;
      pick(from.q);
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
    });
    state.csec = 'table';
    pick(addr);
  };
  // Addresses the router does not know get their name from reverse DNS, the router's own names first. The lists and the table ask for their own while they are on show:
  // the destinations list for its hosts, the table for both ends of its first ROW_LIMIT rows (not the rows "Show all" adds).
  const destinations = data.aggregates.destinations;
  const onShow = {
    table: () => data.entries.slice(0, ROW_LIMIT).flatMap(e => [e.src, e.dst]),
    destinations: () => [...destinations.by_connections, ...destinations.by_bytes].map(x => x.addr),
  };
  const lookUp = section => onShow[section] && lookupNames([...new Set(onShow[section]())].filter(a => !data.names[a]), rerender);
  const named = { ...data, names: { ...Object.fromEntries([...resolved].filter(([, name]) => name)), ...data.names } };
  const layout = createSections({
    prefix: 'cn', label: 'Connection sections', current: state.csec,
    onPick: id => { state.csec = id; lookUp(id); },
    items: [
      { id: 'table', title: 'Connections', iconName: 'list-ul', blurb: t('{n} matching', { n: fmtNum(data.matched) }), group: 'Table' },
      { id: 'sources', title: 'Busiest sources', iconName: 'arrow-up', blurb: 'Who opens connections', group: 'Hosts' },
      { id: 'destinations', title: 'Busiest destinations', iconName: 'arrow-down', blurb: 'Who is contacted', group: 'Hosts' },
    ],
  });
  layout.panelOf('table', entriesCard(named, state, rerender));
  layout.panelOf('sources', topCard('Busiest sources', data.aggregates.sources, data, pickHost));
  layout.panelOf('destinations', topCard('Busiest destinations', destinations, named, pickHost));
  lookUp(state.csec ?? 'table');
  return [
    summary(data),
    healthBanner(findings, 'The connection table is healthy.'),
    h('div', {}, layout.build()),
  ];
}
