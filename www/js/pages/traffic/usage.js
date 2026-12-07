// The Usage tab of the Traffic page: how much data each host and each protocol moved in one nlbwmon accounting period
// (flab.traffic usage_periods and usage). The numbers are what nlbwmon has counted since the period started.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openClientDrawer } from '../../core/clientdrawer.js';
import { alert, button, cardHead, emptyState, healthBanner, muted, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { legend } from '../../core/forms.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { describePeriod, filterHosts, fmtPct, mergeHosts, protocolRows, share, sortHosts, usageFindings, usageTotals } from './model.js';
import { moreFooter, shareBar } from './parts.js';

// The most host rows drawn before "Show all".
const ROW_LIMIT = 50;

// The note above the summary cards, a Tabler alert: the accounting period the numbers belong to (its dates, its length so far and, for the running
// one, when it ends and the counters start again from zero), then what the numbers are and what they depend on. `period` is the
// reply's accounting window; without one (no data yet) only the second part is shown.
const note = period => {
  const p = describePeriod(period);
  return alert('info', 'info-circle', null, [
    p ? h('div', { className: 'tr-note-period mb-2' }, h('strong', {}, 'Accounting period: '), `${p.title} (${p.days}). ${p.detail}`) : null,
    h('div', {},
      'These are the bytes nlbwmon has counted since the selected period started, per local host. ',
      h('strong', {}, 'Download'), ' is what a host received and ', h('strong', {}, 'upload'), ' what it sent. ',
      'nlbwmon must be running to count: nothing is recorded while it is stopped, and only traffic of the networks listed as local_network in /etc/config/nlbwmon is counted. ',
      'A new period begins on the day set by database_interval there.')], null, { className: 'mb-0 tr-note' });
};

// A share bar with its percentage.
const shareCell = fraction => shareBar(fraction * 100);

// The summary cards of a period. `days` is how many days the period covers so far.
function summary(usage, hosts) {
  const t = usageTotals(usage);
  const top = hosts[0];
  const days = usage.window?.days;
  return statCards(
    statCard('Period total', fmtBytes(t.total), days ? `downloaded and uploaded by local hosts · ${fmtBytes(t.total / days)} a day on average` : 'downloaded and uploaded by local hosts', { iconName: 'activity' }),
    statCard('Download', fmtBytes(t.rx), `${fmtPct(share(t.rx, t.total) * 100)}% of the total`, { iconName: 'download' }),
    statCard('Upload', fmtBytes(t.tx), `${fmtPct(share(t.tx, t.total) * 100)}% of the total`, { iconName: 'upload', tone: 'success' }),
    statCard('Top host', top ? (top.name ?? top.ips[0] ?? top.mac ?? top.key) : '–', top ? `${fmtBytes(top.total)} · ${fmtPct(share(top.total, t.total) * 100)}% of the total` : 'nothing counted', { iconName: 'laptop' }),
    statCard('Hosts', fmtNum(hosts.length), 'devices with traffic in this period', { iconName: 'hdd-stack' }),
    statCard('Connections', fmtNum(t.conns), 'counted in this period', { iconName: 'diagram-3' }));
}

// A sortable column header (Tabler's table-sort button): a click sorts by the column and a second click reverses it.
function sortHead(label, key, state, rerender, numeric) {
  const active = state.hsort.key === key;
  const dir = active ? (state.hsort.dir > 0 ? 'asc' : 'desc') : '';
  return h('th', { className: numeric ? 'text-end' : '' },
    h('button', { type: 'button', className: `table-sort ${dir}`.trim(), title: 'Sort', onclick: () => { state.hsort = { key, dir: active ? -state.hsort.dir : (key === 'name' ? 1 : -1) }; rerender(); } }, label));
}

// The host cell: its name above its MAC and addresses, with a warning when its counters cannot be right.
function hostCell(host) {
  return h('div', {},
    h('strong', {}, host.name ?? host.ips[0] ?? host.mac ?? host.key),
    host.name || host.mac ? h('div', { className: 'font-monospace text-secondary' }, host.mac ?? '') : null,
    host.suspect ? h('div', { className: 'tr-suspect d-flex align-items-center gap-1 mt-1 small text-warning', title: 'In at least one direction this device averages fewer bytes per packet than the smallest IP packet, so nlbwmon\'s counts for it are wrong.' }, icon('exclamation-triangle'), 'counters look wrong') : null);
}

// The hosts card: one row per device (its IPv4 and IPv6 rows merged by MAC), filtered by the page's filter text,
// sorted by the clicked column, at most ROW_LIMIT drawn until "Show all".
function hostsCard(usage, hosts, state, rerender) {
  const t = usageTotals(usage);
  const list = sortHosts(filterHosts(hosts, state.hq), state.hsort);
  const shown = state.hall ? list : list.slice(0, ROW_LIMIT);
  const inspect = x => openClientDrawer({ mac: x.mac, ips: x.ips, name: x.name });
  const rows = shown.map(x => h('tr', { className: 'cursor-pointer', tabIndex: 0, title: 'Inspect client 360°', onclick: () => inspect(x), onkeydown: onActivate(() => inspect(x)) },
    h('td', {}, hostCell(x)),
    h('td', {}, x.ips.length ? h('div', { className: 'font-monospace lh-sm vstack gap-1' }, x.ips.map(ip => h('div', {}, ip))) : muted('–')),
    h('td', { className: 'text-end' }, fmtBytes(x.rx)),
    h('td', { className: 'text-end' }, fmtBytes(x.tx)),
    h('td', { className: 'text-end' }, h('strong', {}, fmtBytes(x.total))),
    h('td', {}, shareCell(share(x.total, t.total))),
    h('td', { className: 'text-end' }, fmtNum(x.conns))));
  return h('div', { className: 'card' }, cardHead({ iconName: 'hdd-stack', title: 'Hosts', subtitle: `${fmtNum(list.length)} of ${fmtNum(hosts.length)} · one row per device, its IPv4 and IPv6 addresses together` }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover tr-usage', style: 'min-width: 46rem' },
      h('thead', {}, h('tr', {},
        sortHead('Host', 'name', state, rerender, false), h('th', {}, 'Addresses'),
        sortHead('Download', 'download', state, rerender, true), sortHead('Upload', 'upload', state, rerender, true),
        sortHead('Total', 'total', state, rerender, true), h('th', {}, 'Share of the total'), sortHead('Connections', 'conns', state, rerender, true))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 7, className: 'text-secondary' }, state.hq ? 'No host matches the filter' : 'No host has traffic in this period'))))),
    list.length > shown.length ? moreFooter(`Showing the first ${shown.length} of ${list.length} hosts.`,
      button(`Show all ${list.length}`, null, () => { state.hall = true; rerender(); })) : null);
}

// The protocol card: the traffic of the period by application protocol as nlbwmon recognizes it (HTTPS, DNS, ...),
// or by transport and port where it does not.
function protocolsCard(l7) {
  const rows = protocolRows(l7?.rows ?? [], 12);
  const body = rows.map(p => h('tr', {},
    h('td', {}, h('strong', {}, p.label)),
    h('td', { className: 'text-end' }, fmtBytes(p.rx)),
    h('td', { className: 'text-end' }, fmtBytes(p.tx)),
    h('td', { className: 'text-end' }, h('strong', {}, fmtBytes(p.total))),
    h('td', {}, shareCell(p.share)),
    h('td', { className: 'text-end' }, fmtNum(p.conns))));
  return h('div', { className: 'card' }, cardHead({ iconName: 'diagram-3', title: 'Protocols', subtitle: 'what the traffic was, by application protocol' }),
    legend(['nlbwmon names a flow after its application protocol (HTTPS, DNS, ...) from /usr/share/nlbwmon/protocols; a flow it does not know is listed by transport and port ("TCP 8443").']),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover tr-usage', style: 'min-width: 40rem' },
      h('thead', {}, h('tr', {}, ['Protocol', 'Download', 'Upload', 'Total', 'Share of the total', 'Connections'].map((c, i) => h('th', { className: i === 1 || i === 2 || i === 3 || i === 5 ? 'text-end' : '' }, c)))),
      h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colSpan: 6, className: 'text-secondary' }, 'Nothing counted in this period'))))));
}

// The nodes of the Usage tab. `data` is { status, periods, period, hosts, l7 } as loaded by the page; the tab is not
// offered without nlbw, but a poll can still arrive after nlbw was removed, so that case has its own message.
export function usageView(data, state, rerender) {
  if (!data.status?.nlbw) return [emptyState(
    'nlbw is not installed on this router, so per-host usage is not available.',
    h('a', { href: '#services', className: 'btn btn-sm btn-outline-secondary' }, 'Open Services'))];
  const findings = usageFindings(data.status, data.hosts);
  if (!data.periods?.running || !data.hosts?.ok) return [healthBanner(findings, ''), note()];
  const hosts = mergeHosts(data.hosts.rows, data.hosts.names);
  const layout = createSections({
    prefix: 'us', label: 'Usage sections', current: state.usec, onPick: id => { state.usec = id; },
    items: [
      { id: 'hosts', title: 'Hosts', iconName: 'hdd-stack', blurb: `${fmtNum(hosts.length)} device${hosts.length === 1 ? '' : 's'}`, group: 'Usage' },
      { id: 'protocols', title: 'Protocols', iconName: 'diagram-3', blurb: 'What the traffic was', group: 'Usage' },
    ],
  });
  layout.panelOf('hosts', hostsCard(data.hosts, hosts, state, rerender));
  layout.panelOf('protocols', protocolsCard(data.l7));
  return [
    note(data.hosts.window),
    summary(data.hosts, hosts),
    healthBanner(findings, `nlbwmon is counting: ${data.period === 'current' ? 'the current period' : `the period from ${data.period}`} holds traffic of ${fmtNum(hosts.length)} hosts.`),
    h('div', {}, layout.build()),
  ];
}
