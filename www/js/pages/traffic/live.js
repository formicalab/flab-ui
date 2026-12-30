// The Live tab of the Traffic page: how much each interface carries right now, and the totals.
//
// The counters come from flab.network (the same call, and the same rate tracker, as the Ethernet ports view: see
// network/shared.js and network/util.js), so rates are derived in the browser from successive polls and a short
// history is kept per interface (drawn with Tabler's sparkline). Interfaces are whatever the router reports; nothing is named here.
// With WED the Wi-Fi interfaces miss offloaded traffic, so their rates come from the stations' counters (flab.traffic).
import { h } from '../../core/dom.js';
import { badge, button, cardHead, healthBanner, muted, statCard, statCards, trend } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { legend } from '../../core/forms.js';
import { createTracker, latest } from '../../core/rates.js';
import { fmtBytes, fmtLine, fmtNum } from '../../core/format.js';
import { fmtSpeed, traffic } from '../network/util.js';
import { busiestRow, deviceRows, fmtPct, isLeaf, kindLabel, liveFindings, liveTotals, orderRows, tableLoad, utilization, wanLinks, withStations } from './model.js';
import { stationTotals } from '../../core/stations.js';
import { moreFooter, shareBar } from './parts.js';

// The most interface rows drawn before "Show all".
const ROW_LIMIT = 40;

// Station counters of Wi-Fi interfaces (see core/stations.js), fed once per poll.
const stationRates = createTracker();
const stationSums = new Map();

// Feeds the station counters of one poll (null without WED) into their tracker; call it once per poll.
export function recordStations(stations) {
  const totals = stationTotals(stationSums, stations ?? {});
  for (const [name, counters] of Object.entries(totals)) stationRates.record(name, counters);
  stationRates.keep(Object.keys(totals));
}

// A modem's network device is not in flab.network, whose tracker forgets what it does not list: it has its own.
const modemRates = createTracker();

// Feeds the counters of the modem rows of one poll into their tracker; call it once per poll.
export function recordModems(rows) {
  const modems = rows.filter(r => r.kind === 'modem');
  for (const r of modems) modemRates.record(r.name, { rx: r.rxBytes, tx: r.txBytes });
  modemRates.keep(modems.map(r => r.name));
}

// The rate of a row: from its stations when it is a Wi-Fi interface with them, a modem's from its own tracker, else from its own counters.
function rowRate(rows) {
  const own = new Map(rows.filter(r => r.clients != null || r.kind === 'modem').map(r => [r.name, r.kind === 'modem' ? modemRates : stationRates]));
  return name => {
    const tracker = own.get(name);
    if (!tracker) return traffic(name);
    const rx = tracker.rates(name, 'rx'), tx = tracker.rates(name, 'tx');
    return { rx, tx, rxNow: latest(rx), txNow: latest(tx) };
  };
}

// The stat cards: the WAN rate, everything the interfaces carry, the busiest interface, the connection table's
// fill and what the WAN moved since boot. `wan` is the WAN links, `rows` the device rows, `rateOf(name)` a row's rates.
function summary(rows, wan, status, rateOf) {
  const totals = liveTotals(rows, rateOf);
  const busy = busiestRow(rows, rateOf);
  const wanRows = [...new Set(wan.map(w => w.counters))].map(n => rows.find(r => r.name === n)).filter(Boolean);
  // A port under a VLAN WAN that other VLAN devices share counts their traffic too.
  const shared = wan.some(w => w.counters !== w.row && rows.filter(r => r.kind === 'vlan' && r.parent === w.counters).length > 1);
  let wrx = 0, wtx = 0, sinceRx = 0, sinceTx = 0;
  for (const r of wanRows) {
    const rate = rateOf(r.name);
    wrx += rate.rxNow ?? 0;
    wtx += rate.txNow ?? 0;
    sinceRx += r.rxBytes ?? 0;
    sinceTx += r.txBytes ?? 0;
  }
  const load = tableLoad(status?.count, status?.max);
  const wanName = wan.map(w => w.iface).join(', ');
  const tone = load.level === 'bad' ? 'danger' : load.level === 'warn' ? 'warning' : 'primary';
  return statCards(
    wanRows.length
      ? statCard(t('WAN throughput'), `↓ ${fmtLine(wrx)}`, `↑ ${fmtLine(wtx)} · ${wanName} (${wanRows.map(r => r.name).join(', ')})`, { iconName: 'globe2' })
      : statCard(t('WAN throughput'), wan.length ? t('not measured') : t('no WAN found'), wan.length ? t('{name}: its device has no counters here', { name: wanName }) : t('no interface has a default route'), { iconName: 'globe2', tone: 'secondary' }),
    statCard(t('All interfaces'), `↓ ${fmtLine(totals.rx)}`, t('↑ {rate} · {n} ports (routed traffic counts on both sides)', { rate: fmtLine(totals.tx), n: totals.n }), { iconName: 'ethernet' }),
    statCard(t('Busiest interface'), busy ? busy.row.name : t('idle'), busy ? `↓ ${fmtLine(busy.rx)} · ↑ ${fmtLine(busy.tx)}` : t('no traffic right now'), { iconName: 'activity' }),
    statCard(t('Connections'), status?.count != null ? fmtNum(status.count) : t('n/a'), status?.max ? t('of {max} · {pct}% used', { max: fmtNum(status.max), pct: fmtPct(load.pct) }) : t('no connection tracking'), { iconName: 'diagram-3', tone, valueClass: load.level === 'bad' ? 'text-danger' : load.level === 'warn' ? 'text-warning' : '' }),
    statCard(t('WAN since boot'), wanRows.length ? `↓ ${fmtBytes(sinceRx)}` : '–', wanRows.length ? t(shared ? '↑ {bytes} · the port under the WAN, with its other VLANs' : '↑ {bytes} · the counters of the WAN device', { bytes: fmtBytes(sinceTx) }) : t('no WAN counters'), { iconName: 'download' }));
}

// The link cell of a row: a badge with the speed when the carrier is up, or a neutral "down" (an unplugged port is normal).
function linkCell(r) {
  if (r.kind === 'bridge' || r.kind === 'vlan') return badge(r.up ? t('up') : t('down'), r.up ? 'success' : '');
  return r.carrier ? h('span', {}, badge(t('up'), 'success'), r.speed ? h('span', { className: 'text-secondary ms-2' }, fmtSpeed(r.speed)) : null) : badge(t('down'), '');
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
function historyCell(rate) {
  if (rate.rx.length < 3 && rate.tx.length < 3) return muted(t('measuring…'));
  const scale = { min: 0, max: Math.max(1, ...rate.rx, ...rate.tx), height: '1.1rem' };
  return h('div', { className: 'd-flex flex-column gap-1', style: 'width: 9rem' },
    line(rate.rx, scale, 'primary', t('Download history')),
    line(rate.tx, scale, 'success', t('Upload history')));
}

// The since-boot cell: the interface's counters, or for Wi-Fi with station counters the sum of the connected ones.
function bytesCell(r) {
  if (r.rxBytes == null) return muted('–');
  return h('span', {}, `↓ ${fmtBytes(r.rxBytes)}`, h('br'), h('span', { className: 'text-secondary' }, `↑ ${fmtBytes(r.txBytes)}`),
    r.clients == null ? null : h('div', { className: 'text-secondary small' }, tn('{n} client connected', '{n} clients connected', r.clients)));
}

// The interface table. A bridge, a VLAN device and the CPU port repeat what their ports carry, so they are dimmed and
// left out of the totals. With `offload` (hardware flow offload or WED) the software devices miss what bypasses the CPU.
function interfaceTable(rows, wanSet, offload, rateOf, state, rerender) {
  const shown = state.liveAll ? rows : rows.slice(0, ROW_LIMIT);
  const body = shown.map(r => {
    const rate = rateOf(r.name);
    return h('tr', { className: isLeaf(r) ? '' : 'tr-dim opacity-50' },
      h('td', {}, nameCell(r, wanSet)),
      h('td', {}, linkCell(r)),
      h('td', { className: 'text-end num' }, h('span', { className: 'text-primary fw-semibold' }, rate.rxNow == null ? '…' : fmtLine(rate.rxNow))),
      h('td', { className: 'text-end num' }, h('span', { className: 'text-success fw-semibold' }, rate.txNow == null ? '…' : fmtLine(rate.txNow))),
      h('td', {}, historyCell(rate)),
      h('td', {}, loadCell(r, rate)),
      h('td', { className: 'text-end num text-nowrap' }, bytesCell(r)));
  });
  return h('div', { className: 'card' }, cardHead({ iconName: 'speedometer2', title: 'Interfaces', subtitle: t('{n} devices · refreshed every few seconds', { n: rows.length }) }),
    legend([[t('Rates are measured in this browser from the interface counters between polls: '),
      h('span', { className: 'text-primary fw-semibold' }, t('↓ download')), t(' and '), h('span', { className: 'text-success fw-semibold' }, t('↑ upload')), t(' as the router sees them on that port. '),
      t('Dimmed rows (bridges, VLANs, the CPU port) repeat the traffic of the ports under them and are not added to the totals. The chart covers the last minutes the page was open.'),
      offload ? ' ' + t('Offloaded traffic bypasses the CPU, so VLAN and bridge rows count only part of it; the Ethernet ports count all of it.') : null,
      rows.some(r => r.clients != null) ? ' ' + t('Wi-Fi rows are counted from their connected clients.') : null]]),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover tr-live', style: 'min-width: 52rem' },
      h('thead', {}, h('tr', {}, ['Interface', 'Link', 'Download', 'Upload', 'History', 'Link load', 'Since boot'].map((c, i) => h('th', { className: i === 2 || i === 3 || i === 6 ? 'text-end' : '' }, t(c))))),
      h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colSpan: 7, className: 'text-secondary' }, t('The router reports no network devices')))))),
    rows.length > shown.length ? moreFooter(t('Showing the first {shown} of {total} devices.', { shown: shown.length, total: rows.length }),
      button(t('Show all {n}', { n: rows.length }), null, () => { state.liveAll = true; rerender(); })) : null);
}

// The nodes of the Live tab for one poll: `wired` is { net, ifs } from loadWired(), `status` the flab.traffic status
// (null when the plugin is not installed) and `devices` netifd's device status (for a modem's counters).
export function liveView({ wired, status, devices }, state, rerender) {
  const rows = withStations(deviceRows(wired.net, wired.ifs, devices), status?.stations);
  const wan = wanLinks(wired.ifs, rows);
  const wanSet = new Set(wan.flatMap(w => [w.row, w.counters]).filter(Boolean));
  const rateOf = rowRate(rows);
  return [
    summary(rows, wan, status, rateOf),
    healthBanner(liveFindings(status), 'Nothing needs attention.'),
    interfaceTable(orderRows(rows, wanSet), wanSet, status?.offload_hw, rateOf, state, rerender),
  ];
}
