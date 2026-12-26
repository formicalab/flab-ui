// IPsec page (route #ipsec): what the tunnels do and whether they work. strongSwan status from flab.ipsec, the networks
// routed into each tunnel from flab.routing (when the Routing module is installed), confirmed tunnel actions, and the
// rollback-protected /etc/config/ipsec editor (editor.js, write-only secrets). Stat cards on top, then the health banner,
// then Tabler's settings layout (core/sections.js): overview, follow a packet, comparison, security, one section per
// connection, configuration and the daemon. Throughput is derived in the browser from successive counter samples
// (rates.js), so every poll goes through record() before the data is rendered.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { AuthError, optional, ubus } from '../../core/ubus.js';
import { healthBanner, statCard, statCards, GRADE_KIND } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { searchControl, selectControl, pauseControl } from '../../core/controls.js';
import { fmtBps, fmtBytes } from '../../core/format.js';
import { record, rateOf } from './rates.js';
import { connectionCards, connId } from './connection.js';
import { connTitle } from './names.js';
import { daemonCard } from './daemon.js';
import { overviewCards, STATES } from './overview.js';
import { followCard } from './follow.js';
import { compareCard } from './compare.js';
import { securityCards } from './security.js';
import { ipsecConfigBusy, ipsecConfigPanel, ipsecEditor } from './editor.js';
import { carried, sites } from './reach.js';
import { routingAvailable } from '../index.js';

// View state that must survive the redraw on every poll: the overview's filter (text and state), the section on show,
// the paused flag, the tunnels switched off in the what-if, the open folds and the followed address (`input` is the form's
// text, `query` the address last asked about).
const state = { q: '', filter: 'all', section: 'overview', paused: false, reload: null, failed: new Set(), open: new Set(), input: '', query: null, inputError: null };

// Deep-link target called by pages/index.js when navigating directly to one connection from another page (such as BGP).
export function openConnection(key) {
  if (!key) return;
  state.section = key.startsWith('conn-') ? key : connId({ key: String(key) });
}

// The search box and the state selector of the overview card; they are created once per visit, the card places them.
let filters = null;

// The stat cards over all connections. Live throughput sums the latest browser-side rates of every child SA; the total
// below it sums each xfrm interface once (several SAs can share one interface) and so counts since the interface came up.
function summary(data) {
  const conns = data.connections;
  const up = conns.filter(c => c.state === 'ESTABLISHED').length;
  const worst = conns.reduce((a, c) => (!a || c.rating.score < a.rating.score ? c : a), null);

  let rx = 0, tx = 0, anyRate = false;
  const ifaces = new Map();
  for (const c of conns) {
    const r = rateOf(c);
    if (r) { rx += r.rx; tx += r.tx; anyRate = true; }
    for (const sa of c.children.flatMap(ch => ch.sas)) if (sa.iface) ifaces.set(sa.iface.name, sa.iface);
  }
  const totalRx = [...ifaces.values()].reduce((n, i) => n + (i.rx_bytes ?? 0), 0);
  const totalTx = [...ifaces.values()].reduce((n, i) => n + (i.tx_bytes ?? 0), 0);
  const allUp = up === conns.length;
  const gradeTone = worst ? GRADE_KIND[worst.rating.grade] ?? 'secondary' : 'secondary';
  const places = data.sites.filter(s => s.prefixes.length).length;
  const upText = !allUp ? t('{n} down', { n: conns.length - up })
    : !conns.length ? t('no connections configured')
      : places ? tn('{n} destination reachable', '{n} destinations reachable', places) : t('all connections up');
  const total = t('since up ↓ {rx} ↑ {tx}', { rx: fmtBytes(totalRx), tx: fmtBytes(totalTx) });

  return statCards(
    statCard('Tunnels established', `${up} / ${conns.length}`, upText,
      { iconName: 'shield-lock', tone: !conns.length ? 'secondary' : allUp ? 'success' : 'danger', valueClass: allUp ? '' : 'text-danger' }),
    statCard('Live throughput', anyRate ? `↓ ${fmtBps(rx)}` : '–', anyRate ? `${t('↑ {rate}', { rate: fmtBps(tx) })} · ${total}` : total, { iconName: 'activity' }),
    statCard('Weakest security grade', worst ? `${worst.rating.grade} (${worst.rating.score})` : '–', worst ? connTitle(worst) : t('no connection to rate'),
      { iconName: 'shield-check', tone: gradeTone, valueClass: worst && gradeTone !== 'success' && gradeTone !== 'secondary' ? `text-${gradeTone}` : '' }));
}

// What needs attention, as { level, text }: a stopped daemon, a connection that is not established, one that is not in the loaded configuration,
// and anti-replay failures the kernel counted.
function findings(data) {
  const out = [];
  const d = data.daemon;
  if (!d.running) out.push(d.configured === false
    ? { level: 'info', text: t('strongSwan is not running because /etc/config/ipsec has no connection to run, or the service is switched off there.') }
    : { level: 'bad', text: t('charon, the strongSwan daemon, is not running or its VICI socket is unreachable, so no tunnel can come up.') });
  for (const c of data.connections) {
    const name = connTitle(c);
    if (c.state !== 'ESTABLISHED') out.push({ level: 'bad', text: t('Connection {name} is {state}: no IKE SA is established with the remote gateway.', { name, state: t(c.state.toLowerCase()) }) });
    if (c.orphan) out.push({ level: 'warn', text: t('{name} is up but its connection is not in the loaded configuration, so its authentication and lifetimes cannot be rated.', { name }) });
    const failed = c.children.flatMap(ch => ch.sas).reduce((n, sa) => n + (sa.kernel.inbound?.replay_failed ?? 0) + (sa.kernel.outbound?.replay_failed ?? 0), 0);
    if (failed) out.push({ level: 'bad', text: tn('Connection {name}: the kernel rejected {n} packet as a replay. Look at its tunnel details.', 'Connection {name}: the kernel rejected {n} packets as replays. Look at its tunnel details.', failed, { name }) });
  }
  return out;
}

// The kernel's answer for the followed address; a failure becomes an answer the section shows.
const lookup = dst => ubus('flab.routing', 'lookup', { dst }).catch(e => {
  if (e instanceof AuthError) throw e;
  return { ok: false, error: e.message, dst };
});

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  isPaused: () => state.paused || ipsecConfigBusy() || Boolean(document.activeElement?.closest?.('.ipsec-follow input')),

  // Fetches the status (plus optional BGP peers, routes, the followed address and the non-secret UCI config) and feeds
  // the counters to the rate tracker.
  load: async () => {
    const routing = routingAvailable();
    const [data, bgp, uciConfig, routes, followed] = await Promise.all([
      ubus('flab.ipsec', 'status'),
      routing ? optional(ubus('flab.bgp', 'status')) : null,
      optional(ubus('flab.ipsec', 'config')),
      routing ? optional(ubus('flab.routing', 'status')) : null,
      routing && state.query ? lookup(state.query) : null,
    ]);
    record(data);
    return ipsecEditor.withStaged({ ...data, bgp, uciConfig, routing: routes, lookup: followed });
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
    for (const key of [...state.failed]) if (!conns.some(c => c.key === key)) state.failed.delete(key);
    // The routing table says what goes into each tunnel; without it the page shows the tunnels but not where they lead.
    const routes = data.routing?.available ? data.routing.routes : null;
    const prefixes = carried(conns, routes ?? [], data.bgp?.paths ?? []);
    const model = { ...data, routes, prefixes, sites: sites(conns, prefixes, data.uciConfig?.secrets ?? []) };

    const items = [
      { id: 'overview', title: 'Overview', iconName: 'diagram-3', blurb: `${tn('{n} connection', '{n} connections', conns.length)} · ${t('{up} established', { up })}`, group: 'Your VPN' },
      ...(routes ? [{ id: 'follow', title: 'Follow a packet', iconName: 'signpost-split', blurb: 'does it go through the VPN?', group: 'Your VPN' }] : []),
      ...(conns.length > 1 ? [{ id: 'compare', title: 'Compare tunnels', iconName: 'arrows-exchange', blurb: 'settings side by side', group: 'Your VPN' }] : []),
      { id: 'score', title: 'Security', iconName: 'shield-check', blurb: 'grades and how to raise them', group: 'Your VPN' },
      ...conns.map(c => ({ id: connId(c), title: connTitle(c), raw: true, iconName: 'shield-lock', blurb: t('{state} · grade {grade}', { state: t(c.state.toLowerCase()), grade: c.rating.grade }), group: 'Tunnels' })),
      ...(data.uciConfig?.available ? [{ id: 'config', title: 'Configuration', iconName: 'gear', blurb: '/etc/config/ipsec', group: 'Setup' }] : []),
      { id: 'daemon', title: 'strongSwan daemon', iconName: 'cpu', blurb: data.daemon.running ? t('running · version {version}', { version: data.daemon.version ?? '?' }) : t('not running'), group: 'Setup' },
    ];
    const layout = createSections({ prefix: 'ipsec', label: 'IPsec sections', items, current: state.section, onPick: id => { state.section = id; } });

    // A move from the overview to a connection uses layout.jump() so Back returns cleanly to the section the user left.
    model.open = conn => layout.jump(connId(conn));

    layout.panelOf('overview', overviewCards(model, filters, state, model.open, rerender));
    if (routes) {
      layout.panelOf('follow', followCard(model, state, address => {
        state.query = address;
        if (address) state.reload();
        else rerender();
      }));
    }
    if (conns.length > 1) layout.panelOf('compare', compareCard(model));
    layout.panelOf('score', securityCards(model, state));
    for (const c of conns) {
      layout.panelOf(connId(c), connectionCards(c, state.reload, data.bgp, model, state));
      layout.panels[connId(c)].classList.add('ipsec-conn', c.state === 'ESTABLISHED' ? 'is-up' : 'is-down');
    }
    if (data.uciConfig?.available) layout.panelOf('config', ipsecConfigPanel(data, rerender));
    layout.panelOf('daemon', daemonCard(data.daemon));

    return [
      summary(model),
      healthBanner(findings(data), conns.length ? t('All connections are established and the daemon is running.') : t('Nothing needs attention.')),
      h('div', {}, layout.build()),
    ];
  },
};
