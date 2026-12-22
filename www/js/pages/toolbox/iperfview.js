// The iperf3 server's page: the state of the server with its countdown, the addresses and commands a client uses, the test
// that is running or ran last with a live throughput chart, and the history of the tests before it. The meaning of the
// output comes from iperfmodel.js; the page repaints it every time new output arrives (twice a second), so the countdown
// and the chart move while a test runs.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { copyButton } from '../../core/clipboard.js';
import { appLocale, fmtBytes } from '../../core/format.js';
import { badge, cardHead, mono, muted, spinner, trend } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { stat, statGrid } from './diagviews.js';
import { throughputChart } from './charts.js';
import { clientCommand, describeTest, fmtBitrate, fmtClock, parseIperf, remaining } from './iperfmodel.js';
import { banner, fold, rich } from './parts.js';

// A command line with its Copy button.
const commandLine = (text, note) => h('div', { className: 'rt-cmd d-flex align-items-center flex-wrap gap-3 border rounded bg-surface-secondary px-2 py-1' },
  h('code', { className: 'user-select-all' }, text), note ? h('span', { className: 'text-secondary small flex-fill' }, note) : null, copyButton(text));

// The rate of a test: the one iperf3 reported for the whole run, or the mean of the seconds seen so far; null with no second yet.
const averageBps = test => test.summary?.bps ?? (test.intervals.length ? test.intervals.reduce((a, i) => a + i.bps, 0) / test.intervals.length : null);

// The state line of the server: a pulsing dot and the countdown while it listens, or how it ended.
function serverState(job, parsed, port, bind) {
  const elapsed = Math.max(0, ((job.t1 ?? Date.now()) - job.t0) / 1000);
  if (job.running) {
    const left = remaining(job.limit, elapsed);
    return h('div', { className: 'rt-iperf-state card card-sm' }, h('div', { className: 'card-status-top bg-success' }),
      h('div', { className: 'card-body vstack gap-2' },
        h('div', { className: 'rt-iperf-head d-flex align-items-center flex-wrap gap-2' }, h('span', { className: 'status-dot status-green status-dot-animated' }), h('strong', {}, t('Listening on port {port}', { port })),
          muted(` ${bind ? t('at {address} only', { address: bind }) : t('on every address')}`), h('span', { className: 'rt-iperf-left ms-auto font-monospace fs-3 fw-bold' }, t('{time} left', { time: fmtClock(left) }))),
        h('div', { className: 'rt-countdown progress progress-sm', title: t('Time until the server stops by itself') }, h('div', { className: 'progress-bar', style: `width:${Math.min(100, elapsed / job.limit * 100).toFixed(1)}%` }))));
  }
  const why = job.stopRequested || job.stopped ? t('Stopped.') : job.timedOut ? t('The time was up, so the server stopped by itself.') : parsed.errors.length ? t('The server could not run.') : parsed.terminated ? t('The server was stopped.') : t('The server stopped.');
  return h('div', { className: 'rt-iperf-state ended card card-sm' }, h('div', { className: 'card-status-top bg-secondary' }),
    h('div', { className: 'card-body' }, h('div', { className: 'rt-iperf-head d-flex align-items-center flex-wrap gap-2' }, icon('check-circle'), h('strong', {}, why))));
}

// The addresses clients connect to and the commands that start a test, from the router's addresses (`info.addresses`, with
// the firewall zone and what it does with traffic addressed to the router). Addresses whose zone refuses it are listed apart.
function connectPanel(info, port, bind) {
  const all = (info?.addresses ?? []).filter(a => !bind || a.ip === bind);
  const open = all.filter(a => a.input === 'ACCEPT');
  const blocked = all.filter(a => a.input !== 'ACCEPT');
  const first = open.find(a => a.family === 4) ?? open[0];
  // One address the iperf3 server can be reached at, with the zone and whether its firewall zone accepts input.
  const row = a => {
    const zone = a.zone ?? t('none');
    return h('div', { className: 'list-group-item d-flex align-items-center flex-wrap gap-2' }, badge(a.iface, '', t('{device} · zone {zone}', { device: a.device ?? '', zone })), mono(a.ip), a.input === 'ACCEPT' ? null : badge(t('zone {zone}: {policy}', { zone, policy: a.input.toLowerCase() }), 'warning', t('The firewall does not accept traffic for the router from this zone')));
  };
  return h('div', { className: 'rt-connect card' },
    cardHead({ iconName: 'laptop', title: t('Connect from a computer'), subtitle: t('The addresses of the router and the commands that start a test') }),
    open.length ? h('div', { className: 'list-group list-group-flush' }, open.map(row)) : h('div', { className: 'card-body' }, banner(t('No address of the router is in a zone that accepts traffic for it, so no client can connect. Add a firewall rule for this port, or choose another zone.'), 'warn')),
    first ? h('div', { className: 'card-body vstack gap-2 border-top' },
      commandLine(clientCommand(first.ip, { port }), t('upload: the computer sends, the router receives')),
      commandLine(clientCommand(first.ip, { port, reverse: true }), t('download: the router sends')),
      commandLine(clientCommand(first.ip, { port, streams: 4 }), t('four parallel streams')),
      commandLine(clientCommand(first.ip, { port, udp: true, rate: '500M' }), t('UDP at 500 Mbit/s, with jitter and loss'))) : null,
    blocked.length ? h('div', { className: 'card-footer' }, fold('tb-iperf-blocked', t('Addresses the firewall blocks ({n})', { n: blocked.length }), h('div', { className: 'list-group list-group-flush' }, blocked.map(row)), { cls: 'rt-raw' })) : null);
}
// The figures of a test: the rate (now, or the average of a finished one), the peak, what moved, and the extras of the
// protocol (retransmits for TCP, jitter and loss for UDP) and of the router (its CPU use).
function testStats(test, live) {
  const peak = Math.max(0, ...test.intervals.map(i => i.bps));
  const now = test.intervals.at(-1)?.bps ?? null;
  const s = test.summary;
  const bytes = s?.bytes ?? null;
  const lossKind = s?.lostPct > 5 ? 'bad' : s?.lostPct > 0 ? 'warn' : '';
  const stats = [stat(live ? t('Now') : t('Average'), fmtBitrate(live ? now : averageBps(test)), 'ok'), stat(t('Peak'), fmtBitrate(peak || null))];
  if (bytes != null) stats.push(stat(t('Transferred'), fmtBytes(bytes)));
  if (test.protocol === 'UDP') {
    const last = test.intervals.at(-1);
    stats.push(stat('Jitter', (s?.jitter ?? last?.jitter) == null ? '–' : `${(s?.jitter ?? last.jitter).toFixed(3)} ms`));
    stats.push(stat(t('Lost'), s?.lost == null ? (last?.lost == null ? '–' : `${last.lost}`) : t('{lost} of {total} ({pct}%)', { lost: s.lost, total: s.packets, pct: s.lostPct.toFixed(1) }), lossKind));
  } else if (s?.retransmits != null) stats.push(stat(t('Retransmits'), String(s.retransmits), s.retransmits > 100 ? 'warn' : ''));
  if (s?.cpuServer != null) stats.push(stat(t('Router CPU'), `${Math.round(s.cpuServer)}%`, s.cpuServer > 90 ? 'warn' : ''));
  return statGrid(stats);
}

// The card of the latest test: who, what kind, the figures and the chart.
function latestTest(test, running) {
  const live = !test.done && !test.aborted && running;
  const succeeded = test.done && !test.error && (test.summary != null || test.intervals.length > 0);
  const state = test.aborted ? badge(t('interrupted'), 'warning', test.error ?? t('The client went away before the test ended')) : test.done ? badge(t('finished'), succeeded ? 'success' : '') : badge(t('running'), 'info');
  const tone = test.aborted ? 'warning' : succeeded ? 'success' : test.done ? 'secondary' : 'primary';
  return h('div', { className: 'rt-iperf-test card' }, h('div', { className: `card-status-top bg-${tone}` }),
    cardHead({ iconName: test.direction === 'download' ? 'arrow-down' : 'arrow-up', tone, title: h('span', {}, describeTest(test)),
      subtitle: [rich(t('from {client}'), { client: mono(test.client.host) }), test.startedAt ? ` · ${new Date(test.startedAt).toLocaleTimeString(appLocale())}` : null], end: state }),
    h('div', { className: 'card-body vstack gap-3' }, testStats(test, live),
      test.intervals.length || live ? throughputChart(test.intervals, { duration: test.duration, target: test.target, live }) : null));
}
// The earlier tests, newest first: a row with the test, the client, the average rate with a small chart, and the details.
function history(tests) {
  if (!tests.length) return null;
  const rows = [...tests].reverse().map(test => {
    const s = test.summary;
    const extra = test.protocol === 'UDP' ? (s?.lost == null ? '' : t('{jitter} ms jitter · {pct}% lost', { jitter: s.jitter?.toFixed(3) ?? '–', pct: s.lostPct.toFixed(1) })) : s?.retransmits != null ? t('{n} retransmits', { n: s.retransmits }) : '';
    return h('tr', { className: test.aborted ? 'rt-down table-danger' : '' },
      h('td', { className: 'text-end font-monospace' }, String(test.n)), h('td', {}, test.startedAt ? new Date(test.startedAt).toLocaleTimeString(appLocale()) : '–'),
      h('td', {}, mono(test.client.host)), h('td', {}, describeTest(test), test.aborted ? [' ', badge(t('interrupted'), 'warning')] : null),
      h('td', { className: 'text-end text-nowrap' }, fmtBitrate(averageBps(test))),
      h('td', {}, test.intervals.length > 2 ? h('div', { style: 'width: 6rem' }, trend(test.intervals.map(i => i.bps), { label: t('Throughput of each second'), height: '1.5rem' })) : null),
      h('td', { className: 'text-secondary' }, extra));
  });
  return h('div', { className: 'rt-iperf-history card card-sm overflow-hidden' }, cardHead({ iconName: 'clock-history', title: t('Earlier tests'), subtitle: t('{n} before the latest', { n: tests.length }) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter table-hover card-table rt-compare' },
      h('thead', {}, h('tr', {}, ['#', t('Time'), t('Client'), t('Test'), t('Rate'), '', t('Details')].map((c, i) => h('th', { className: i === 0 || i === 4 ? 'text-end' : '' }, c)))),
      h('tbody', {}, rows))));
}

// The iperf3 server's result: the state and countdown, the exposure warning, how to connect, the latest test and the history.
// `status` is the plugin's answer (it carries the router's addresses and the zones that would expose the server).
export function iperfBody(job, status) {
  const parsed = parseIperf(job.text);
  const info = status?.iperf;
  const port = job.iperf?.port ?? info?.port ?? 5201;
  const bind = job.iperf?.bind ?? null;
  const exposed = !bind && (info?.exposed ?? []).length ? info.exposed : [];
  const latest = parsed.tests.at(-1) ?? null;
  return h('div', { className: 'rt-iperf vstack gap-3' },
    serverState(job, parsed, port, bind),
    exposed.length && job.running ? banner(t('The zone {zone} accepts traffic for the router, so while this server runs on every address it can be reached from the internet. Stop it when you are done, or listen on one LAN address only.', { zone: exposed.join(', ') }), 'warn') : null,
    parsed.errors.map(e => banner(e)),
    job.running ? (job.connectEl ??= connectPanel(info, port, bind)) : null,
    latest ? latestTest(latest, job.running) : job.running ? h('div', { className: 'd-flex align-items-center gap-2 text-secondary' }, spinner(t('Waiting for client')), t('Waiting for a client to connect…')) : h('div', { className: 'text-secondary' }, t('No client connected while the server was running.')),
    history(parsed.tests.slice(0, -1)));
}
