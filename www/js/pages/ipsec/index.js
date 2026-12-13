// IPsec page (route #ipsec): strongSwan status, confirmed tunnel actions (flab.ipsec action), and rollback-protected
// /etc/config/ipsec configuration editing (editor.js, write-only secrets). Stat cards on top, then health banner, then
// Tabler's settings layout (core/sections.js): daemon info, security score, UCI configuration, unified topology +
// connections overview, and one live status section per connection. Throughput is derived in the browser from
// successive counter samples (rates.js), so every poll goes through record() before the data is rendered.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { optional, ubus } from '../../core/ubus.js';
import { healthBanner, statCard, statCards, GRADE_KIND } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { searchControl, selectControl, pauseControl } from '../../core/controls.js';
import { pushEntry } from '../../core/backnav.js';
import { fmtBps, fmtBytes, fmtSpan } from '../../core/format.js';
import { record, series, latest } from './rates.js';
import { connectionCards, connId, connTitle } from './connection.js';
import { daemonCard, scoringCard } from './daemon.js';
import { overviewCard, STATES } from './overview.js';
import { ipsecConfigBusy, ipsecConfigPanel, ipsecEditor } from './editor.js';
import { routingAvailable } from '../index.js';

// View state that must survive the redraw on every poll: the overview's filter (text and state), the section on show and the paused flag.
const state = { q: '', filter: 'all', section: 'daemon', paused: false, reload: null };

// Deep-link target called by pages/index.js when navigating directly to one connection from another page (such as BGP).
export function openConnection(key) {
  if (!key) return;
  state.section = key.startsWith('conn-') ? key : `conn-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

// The layout on screen, for the Back button to put the section it left on show again.
let shown = null;
// The search box and the state selector of the overview card; they are created once per visit, the card places them.
let filters = null;

// The stat cards over all connections. Live throughput sums the latest browser-side rates of every child SA; total traffic sums each xfrm
// interface once (several SAs can share one interface) and so counts since the interface came up; "next rekey" is the soonest IKE or child
// SA rekey.
function summary(data) {
  const conns = data.connections;
  const up = conns.filter(c => c.state === 'ESTABLISHED').length;
  const worst = conns.reduce((a, c) => (!a || c.rating.score < a.rating.score ? c : a), null);

  let rx = 0, tx = 0, anyRate = false;
  const ifaces = new Map();
  let nextRekey = null;
  for (const c of conns) {
    if (c.ike?.rekey_time != null && (!nextRekey || c.ike.rekey_time < nextRekey.s)) nextRekey = { s: c.ike.rekey_time, what: `${connTitle(c)} IKE SA` };
    for (const child of c.children) {
      const r = latest(series(c, child));
      if (r.rx != null) { rx += r.rx; tx += r.tx; anyRate = true; }
      for (const sa of child.sas) {
        if (sa.iface) ifaces.set(sa.iface.name, sa.iface);
        if (sa.rekey_time != null && (!nextRekey || sa.rekey_time < nextRekey.s)) nextRekey = { s: sa.rekey_time, what: `${connTitle(c)} · ${child.name} child SA` };
      }
    }
  }
  const totalRx = [...ifaces.values()].reduce((n, i) => n + (i.rx_bytes ?? 0), 0);
  const totalTx = [...ifaces.values()].reduce((n, i) => n + (i.tx_bytes ?? 0), 0);
  const allUp = up === conns.length;
  const gradeTone = worst ? GRADE_KIND[worst.rating.grade] ?? 'secondary' : 'secondary';

  return statCards(
    statCard('Tunnels established', `${up} / ${conns.length}`, allUp ? (conns.length ? t('all connections up') : t('no connections configured')) : t('{n} down', { n: conns.length - up }),
      { iconName: 'shield-lock', tone: !conns.length ? 'secondary' : allUp ? 'success' : 'danger', valueClass: allUp ? '' : 'text-danger' }),
    statCard('Weakest security grade', worst ? `${worst.rating.grade} (${worst.rating.score})` : '–', worst ? connTitle(worst) : t('no connection to rate'),
      { iconName: 'shield-check', tone: gradeTone, valueClass: worst && gradeTone !== 'success' && gradeTone !== 'secondary' ? `text-${gradeTone}` : '' }),
    statCard('Live throughput', anyRate ? `↓ ${fmtBps(rx)}` : '–', anyRate ? t('↑ {rate} · all tunnels', { rate: fmtBps(tx) }) : t('measuring…'), { iconName: 'activity' }),
    statCard('Total traffic', `↓ ${fmtBytes(totalRx)}`, t('↑ {bytes} · since up', { bytes: fmtBytes(totalTx) }), { iconName: 'arrows-exchange' }),
    statCard('Next rekey', nextRekey ? fmtSpan(nextRekey.s) : '–', nextRekey ? nextRekey.what : t('no tunnel is up'), { iconName: 'clock-history' }));
}

// What needs attention, as { level, text }: a stopped daemon, a connection that is not established, one that is not in the loaded configuration,
// and anti-replay failures the kernel counted.
function findings(data) {
  const out = [];
  const d = data.daemon;
  if (!d.running) out.push(d.configured === false
    ? { level: 'info', text: t('strongSwan is not running because no connection is configured in /etc/config/swanctl.') }
    : { level: 'bad', text: t('charon, the strongSwan daemon, is not running or its VICI socket is unreachable, so no tunnel can come up.') });
  for (const c of data.connections) {
    const name = connTitle(c);
    if (c.state !== 'ESTABLISHED') out.push({ level: 'bad', text: t('Connection {name} is {state}: no IKE SA is established with the remote gateway.', { name, state: c.state.toLowerCase() }) });
    if (c.orphan) out.push({ level: 'warn', text: t('{name} is up but its connection is not in the loaded configuration, so its authentication and lifetimes cannot be rated.', { name }) });
    const failed = c.children.flatMap(ch => ch.sas).reduce((n, sa) => n + (sa.kernel.inbound?.replay_failed ?? 0) + (sa.kernel.outbound?.replay_failed ?? 0), 0);
    if (failed) out.push({ level: 'bad', text: tn('Connection {name}: the kernel rejected {n} packet as a replay. Look at its tunnel details.', 'Connection {name}: the kernel rejected {n} packets as replays. Look at its tunnel details.', failed, { name }) });
  }
  return out;
}

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  isPaused: () => state.paused || ipsecConfigBusy(),

  // Fetches the status (plus optional BGP peer status and non-secret UCI config) and feeds the counters to the rate tracker.
  load: async () => {
    const [data, bgp, uciConfig] = await Promise.all([
      ubus('flab.ipsec', 'status'),
      routingAvailable() ? optional(ubus('flab.bgp', 'status')) : null,
      optional(ubus('flab.ipsec', 'config')),
    ]);
    record(data);
    return ipsecEditor.withStaged({ ...data, bgp, uciConfig });
  },

  // Command-bar controls, created once per visit: pause and the pending-changes editor. The overview's filters are made here too and placed by its card.
  controls({ rerender, reload }) {
    state.reload = reload;
    const filter = selectControl(state, 'filter', rerender, 'Connection state');
    filter.setOptions(STATES);
    filters = { search: searchControl(state, 'q', rerender, 'Filter connections…'), filter };
    return { nodes: [pauseControl(state), ipsecEditor.attach(reload)] };
  },

  view(data, rerender) {
    const conns = data.connections;
    const up = conns.filter(c => c.state === 'ESTABLISHED').length;
    const items = [
      { id: 'daemon', title: 'strongSwan daemon', iconName: 'cpu', blurb: data.daemon.running ? t('running · version {version}', { version: data.daemon.version ?? '?' }) : t('not running'), group: 'Daemon' },
      { id: 'score', title: 'Security score', iconName: 'shield-check', blurb: 'how the grade is worked out', group: 'Daemon' },
      ...(data.uciConfig?.available ? [{ id: 'config', title: 'Configuration', iconName: 'gear', blurb: '/etc/config/ipsec', group: 'Daemon' }] : []),
      { id: 'overview', title: 'All connections', iconName: 'list-ul', blurb: `${tn('{n} connection', '{n} connections', conns.length)} · ${t('{up} established', { up })}`, group: 'Current status: Overview' },
      ...conns.map(c => ({ id: connId(c), title: connTitle(c), iconName: 'shield-lock', blurb: t('{state} · grade {grade}', { state: t(c.state.toLowerCase()), grade: c.rating.grade }), group: 'Current status: Connections' })),
    ];
    const layout = createSections({ prefix: 'ipsec', label: 'IPsec sections', items, current: state.section, onPick: id => { state.section = id; } });
    shown = layout;

    // A move from the overview to a connection is not a route change, so it takes a history entry: Back returns to the section the user left.
    const open = conn => {
      const before = layout.current;
      pushEntry(() => shown?.show(before));
      layout.show(connId(conn));
    };

    layout.panelOf('daemon', daemonCard(data.daemon));
    layout.panelOf('score', scoringCard());
    if (data.uciConfig?.available) layout.panelOf('config', ipsecConfigPanel(data, rerender));
    layout.panelOf('overview', overviewCard(conns, filters, state, open));
    for (const c of conns) {
      layout.panelOf(connId(c), connectionCards(c, state.reload, data.bgp));
      layout.panels[connId(c)].classList.add('ipsec-conn', c.state === 'ESTABLISHED' ? 'is-up' : 'is-down');
    }

    return [
      summary(data),
      healthBanner(findings(data), conns.length ? t('All connections are established and the daemon is running.') : t('Nothing needs attention.')),
      h('div', {}, layout.build()),
    ];
  },
};
