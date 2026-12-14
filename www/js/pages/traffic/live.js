// The Live tab of the Traffic page: how much each interface carries right now, and the totals.
//
// The counters come from flab.network (the same call, and the same rate tracker, as the Ethernet ports view: see
// network/shared.js and network/util.js), so rates are derived in the browser from successive polls and a short
// history is kept per interface (drawn with Tabler's sparkline). Interfaces are whatever the router reports; nothing is named here.
import { h } from '../../core/dom.js';
import { badge, button, cardHead, healthBanner, muted, statCard, statCards, trend } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { legend } from '../../core/forms.js';
import { fmtBytes, fmtLine, fmtNum } from '../../core/format.js';
import { fmtSpeed, traffic } from '../network/util.js';
import { busiestRow, deviceRows, fmtPct, isLeaf, kindLabel, liveFindings, liveTotals, orderRows, tableLoad, utilization, wanLinks } from './model.js';
import { moreFooter, shareBar } from './parts.js';

// The most interface rows drawn before "Show all".
const ROW_LIMIT = 40;

// The stat cards: the WAN rate, everything the interfaces carry, the busiest interface, the connection table's
// fill and what the WAN moved since boot. `wan` is the WAN links, `rows` the device rows.
function summary(rows, wan, status) {
  const totals = liveTotals(rows, traffic);
  const busy = busiestRow(rows, traffic);
  const wanRows = wan.map(w => rows.find(r => r.name === w.row)).filter(Boolean);
  let wrx = 0, wtx = 0, sinceRx = 0, sinceTx = 0;
  for (const r of wanRows) {
    const t = traffic(r.name);
    wrx += t.rxNow ?? 0;
    wtx += t.txNow ?? 0;
    sinceRx += r.rxBytes ?? 0;
    sinceTx += r.txBytes ?? 0;
  }
  const load = tableLoad(status?.count, status?.max);
  const wanName = wan.map(w => w.iface).join(', ');
  const tone = load.level === 'bad' ? 'danger' : load.level === 'warn' ? 'warning' : 'primary';
  return statCards(
    wanRows.length
      ? statCard('WAN throughput', `↓ ${fmtLine(wrx)}`, `↑ ${fmtLine(wtx)} · ${wanName} (${wanRows.map(r => r.name).join(', ')})`, { iconName: 'globe2' })
      : statCard('WAN throughput', wan.length ? 'not measured' : 'no WAN found', wan.length ? `${wanName}: its device has no counters here` : 'no interface has a default route', { iconName: 'globe2', tone: 'secondary' }),
    statCard('All interfaces', `↓ ${fmtLine(totals.rx)}`, `↑ ${fmtLine(totals.tx)} · ${totals.n} ports (routed traffic counts on both sides)`, { iconName: 'ethernet' }),
    statCard('Busiest interface', busy ? busy.row.name : 'idle', busy ? `↓ ${fmtLine(busy.rx)} · ↑ ${fmtLine(busy.tx)}` : 'no traffic right now', { iconName: 'activity' }),
    statCard('Connections', status?.count != null ? fmtNum(status.count) : 'n/a', status?.max ? `of ${fmtNum(status.max)} · ${fmtPct(load.pct)}% used` : 'no connection tracking', { iconName: 'diagram-3', tone, valueClass: load.level === 'bad' ? 'text-danger' : load.level === 'warn' ? 'text-warning' : '' }),
    statCard('WAN since boot', wanRows.length ? `↓ ${fmtBytes(sinceRx)}` : '–', wanRows.length ? `↑ ${fmtBytes(sinceTx)} · the counters of the WAN device` : 'no WAN counters', { iconName: 'download' }));
}

// The link cell of a row: a badge with the speed when the carrier is up, or a neutral "down" (an unplugged port is normal).
function linkCell(r) {
  if (r.kind === 'bridge' || r.kind === 'vlan') return badge(r.up ? 'up' : 'down', r.up ? 'success' : '');
  return r.carrier ? h('span', {}, badge('up', 'success'), r.speed ? h('span', { className: 'text-secondary ms-2' }, fmtSpeed(r.speed)) : null) : badge('down', '');
}

// The interface cell: its name, the logical interfaces that use it, and what it is.
function nameCell(r, wanSet) {
  return h('div', {},
    h('div', { className: 'd-flex flex-wrap align-items-center gap-1' }, h('strong', {}, r.name), wanSet.has(r.name) ? badge('WAN', 'info') : null,
      r.logical.map(n => h('span', { className: 'badge badge-outline' }, n))),
    h('div', { className: 'text-secondary small' }, kindLabel(r)));
}

// The load cell: the share of the link speed the busier direction uses, as a bar and a number (red from 90 %, amber from 60 %).
function loadCell(r, rate) {
  const u = utilization(r, rate);
  if (u == null) return muted('–');
  return shareBar(u, u >= 90 ? 'bg-danger' : u >= 60 ? 'bg-warning' : 'bg-success');
}

// A sparkline of one direction in a Tabler color. The stroke and the fill are set on the sparkline itself, from that color, so the drawing
// has the color of the number of its direction in the cells beside it.
function line(values, scale, color, label) {
  const el = trend(values, { ...scale, cls: `text-${color}`, label });
  if (el.classList.contains('sparkline')) {
    el.style.setProperty('--tblr-sparkline-stroke', `var(--tblr-${color})`);
    el.style.setProperty('--tblr-sparkline-fill', `color-mix(in oklab, var(--tblr-${color}) 12%, transparent)`);
  }
  return el;
}

// The history cell: the last minutes of download and of upload as two sparklines on one scale, so they can be compared.
function historyCell(t) {
  if (t.rx.length < 3 && t.tx.length < 3) return muted('measuring…');
  const scale = { min: 0, max: Math.max(1, ...t.rx, ...t.tx), height: '1.1rem' };
  return h('div', { className: 'd-flex flex-column gap-1', style: 'width: 9rem' },
    line(t.rx, scale, 'primary', 'Download history'),
    line(t.tx, scale, 'success', 'Upload history'));
}

// The interface table. A bridge, a VLAN device and the CPU port repeat what their ports carry, so they are dimmed and
// left out of the totals.
function interfaceTable(rows, wanSet, state, rerender) {
  const shown = state.liveAll ? rows : rows.slice(0, ROW_LIMIT);
  const body = shown.map(r => {
    const t = traffic(r.name);
    return h('tr', { className: isLeaf(r) ? '' : 'tr-dim opacity-50' },
      h('td', {}, nameCell(r, wanSet)),
      h('td', {}, linkCell(r)),
      h('td', { className: 'text-end num' }, h('span', { className: 'text-primary fw-semibold' }, t.rxNow == null ? '…' : fmtLine(t.rxNow))),
      h('td', { className: 'text-end num' }, h('span', { className: 'text-success fw-semibold' }, t.txNow == null ? '…' : fmtLine(t.txNow))),
      h('td', {}, historyCell(t)),
      h('td', {}, loadCell(r, t)),
      h('td', { className: 'text-end num text-nowrap' }, r.rxBytes == null ? muted('–') : h('span', {}, `↓ ${fmtBytes(r.rxBytes)}`, h('br'), h('span', { className: 'text-secondary' }, `↑ ${fmtBytes(r.txBytes)}`))));
  });
  return h('div', { className: 'card' }, cardHead({ iconName: 'speedometer2', title: 'Interfaces', subtitle: `${rows.length} devices · refreshed every few seconds` }),
    legend([['Rates are measured in this browser from the interface counters between polls: ',
      h('span', { className: 'text-primary fw-semibold' }, '↓ download'), ' and ', h('span', { className: 'text-success fw-semibold' }, '↑ upload'), ' as the router sees them on that port. ',
      'Dimmed rows (bridges, VLANs, the CPU port) repeat the traffic of the ports under them and are not added to the totals. The chart covers the last minutes the page was open.']]),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover tr-live', style: 'min-width: 52rem' },
      h('thead', {}, h('tr', {}, ['Interface', 'Link', 'Download', 'Upload', 'History', 'Link load', 'Since boot'].map((c, i) => h('th', { className: i === 2 || i === 3 || i === 6 ? 'text-end' : '' }, t(c))))),
      h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colSpan: 7, className: 'text-secondary' }, t('The router reports no network devices')))))),
    rows.length > shown.length ? moreFooter(`Showing the first ${shown.length} of ${rows.length} devices.`,
      button(`Show all ${rows.length}`, null, () => { state.liveAll = true; rerender(); })) : null);
}

// The nodes of the Live tab for one poll: `wired` is { net, ifs } from loadWired(), `status` the flab.traffic status
// (null when the plugin is not installed).
export function liveView({ wired, status }, state, rerender) {
  const rows = deviceRows(wired.net, wired.ifs);
  const wan = wanLinks(wired.ifs, rows);
  const wanSet = new Set(wan.map(w => w.row).filter(Boolean));
  return [
    summary(rows, wan, status),
    healthBanner(liveFindings(status), 'Nothing needs attention.'),
    interfaceTable(orderRows(rows, wanSet), wanSet, state, rerender),
  ];
}
