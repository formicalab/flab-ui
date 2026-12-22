// One card per BGP peer: session, negotiated capabilities (both directions), one routing block per channel, the peer's part of the
// configuration file and the actions on the session. A Tabler card with a status edge in the peer's color (red when the session is down),
// its facts as label/value lists, the timers and shares as Tabler progress bars.

import { h } from '../../../core/dom.js';
import { t } from '../../../core/i18n.js';
import { icon } from '../../../core/icons.js';
import { badge, cardHead, muted, mono } from '../../../core/ui.js';
import { fmtNum, fmtBytes } from '../../../core/format.js';
import { bar, block, facts } from '../parts.js';
import { peerClass, peerColor, peerTitle, isUp, stateDot, stateKind, isPrivateAs } from './util.js';
import { peerActions } from './actions.js';
import { peerConfigSection } from './config.js';
import { openIpsec } from '../../index.js';

// Tooltip text for each capability name BIRD reports, with the defining RFC.
const CAP_HELP = {
  'Multiprotocol': 'Address families exchanged over the session (RFC 4760)',
  'Route refresh': 'Peer can be asked to resend its routes without resetting the session (RFC 2918)',
  'Graceful restart': 'Forwarding continues while the BGP control plane restarts (RFC 4724)',
  '4-octet AS numbers': 'Full 32-bit AS numbers (RFC 6793)',
  'Enhanced refresh': 'Route refresh with begin/end markers (RFC 7313)',
  'Long-lived graceful restart': 'Stale routes are kept for hours instead of minutes (RFC 9494)',
};

// Words in BIRD's "Session:" line mapped to [chip label, tooltip]; unknown words are shown as-is.
const SESSION_WORDS = { external: ['eBGP', 'Different AS'], internal: ['iBGP', 'Same AS'], multihop: ['multihop', 'Peer is not directly connected; TTL is raised'],
  direct: ['direct', 'Peer is on a directly connected network'], AS4: ['4-octet AS', 'Session uses 32-bit AS numbers'] };

// Countdown for a BGP timer ({ left, total } in seconds): a bar that turns amber in the last quarter,
// plus the remaining time; a dash when the timer is not running.
function timer(tm, what) {
  if (!tm) return muted('–');
  return h('div', { className: 'vstack gap-1' }, bar(tm.left, tm.total, tm.left / tm.total < 0.25 ? 'warning' : 'success', what),
    h('div', { className: 'text-secondary small', title: what }, t('{left} s left of {total} s', { left: tm.left.toFixed(0), total: tm.total })));
}

// Badges for the space-separated session flags (e.g. "external multihop AS4").
function sessionChips(session) {
  return h('div', { className: 'badge-list' }, (session ?? '').split(' ').filter(Boolean).map(w => {
    const [label, title] = SESSION_WORDS[w] ?? [w, ''];
    return badge(t(label), 'info', title);
  }));
}

// Finds the IPsec connection whose child SA carries this BGP peer (by xfrm interface name or peer tunnel IP).
function matchingIpsec(p, ipsec) {
  const conns = ipsec?.connections ?? [];
  return conns.find(c => c.children?.some(ch => ch.sas?.some(sa =>
    (p.iface && sa.iface?.name === p.iface) || (p.neighbor && sa.iface?.peer === p.neighbor)))) ?? null;
}

// Facts of the session: FSM state, both endpoints, timers, TX queue, and the last error or
// the next connect attempt when the session is down. Optional rows are null and skipped by facts().
function sessionBlock(p, ipsec = null) {
  const tunnel = matchingIpsec(p, ipsec);
  const tunnelLink = tunnel ? h('button', {
    type: 'button',
    className: `badge bg-${tunnel.state === 'ESTABLISHED' ? 'success' : 'danger'}-lt text-${tunnel.state === 'ESTABLISHED' ? 'success' : 'danger'} border-0 cursor-pointer ms-2`,
    title: t('Open IPsec tunnel {name}', { name: tunnel.name }),
    onclick: () => openIpsec(tunnel.key),
  }, `IPsec · ${tunnel.name}`) : null;
  return block(t('BGP session'), facts([
    [t('State'), h('span', { className: 'badge-list' }, badge(p.state, stateKind(p.state)), p.state !== p.protocol_state && p.protocol_state ? badge(t('protocol {state}', { state: p.protocol_state }), '') : null)],
    [t('Neighbor'), h('span', {}, mono(p.neighbor ?? '–'), ` · AS ${p.neighbor_as ?? '–'}`, isPrivateAs(p.neighbor_as) ? ` ${t('(private)')}` : '')],
    [t('Neighbor ID'), mono(p.router_id ?? '–')],
    [t('Local'), h('span', {}, mono(p.source_address ?? '–'), ` · AS ${p.local_as ?? '–'}`)],
    [t('Session type'), sessionChips(p.session)],
    [t('Carried over'), p.iface ? h('span', {}, mono(p.iface), tunnelLink ?? ` ${t('(xfrm interface of an IPsec tunnel)')}`) : (tunnelLink ?? muted(t('unknown')))],
    [t('Since'), h('span', { title: t('BIRD prints only the date for sessions older than a day') }, p.since ?? '–')],
    [t('Hold timer'), timer(p.hold_timer, t('Session is declared dead when this reaches zero'))],
    [t('Keepalive timer'), timer(p.keepalive_timer, t('Time until the next keepalive is sent'))],
    [t('Send hold timer'), timer(p.send_hold_timer, t('Closes the session if the peer stops reading our messages'))],
    [t('TX queue'), p.tx_pending != null ? t('{bytes} pending', { bytes: fmtBytes(p.tx_pending) }) : '–'],
    p.last_error ? [t('Last error'), h('span', { className: 'text-danger' }, p.last_error)] : null,
    p.connect_delay ? [t('Next connect attempt'), timer(p.connect_delay, t('BIRD retries the TCP connection when this reaches zero'))] : null,
  ]));
}

// One-line detail of a capability (announced address families, graceful-restart time), or null.
function capDetail(cap) {
  if (!cap) return null;
  const d = cap.details ?? {};
  const parts = [];
  if (d.af_announced) parts.push(d.af_announced);
  if (d.restart_time) parts.push(t('restart {seconds}s', { seconds: d.restart_time }));
  return parts.length ? parts.join(' · ') : null;
}

// Table cell: check mark when this side offers the capability, cross otherwise, plus its detail.
function capCell(cap) {
  return h('td', { className: 'text-nowrap' },
    cap ? h('span', { className: 'd-inline-flex align-middle' }, icon('check-circle', 15, 'text-success')) : h('span', { className: 'd-inline-flex align-middle' }, icon('x-circle', 15, 'text-secondary')),
    capDetail(cap) ? h('small', { className: 'text-secondary ms-2' }, capDetail(cap)) : null);
}

// Capability comparison, one row per capability offered by either side. A capability is only in use
// when both sides send it, so one-sided rows are highlighted as mismatches.
function capsBlock(p) {
  const names = [...new Set([...p.local_caps.map(c => c.name), ...p.neighbor_caps.map(c => c.name)])];
  // The capability called `name` in one side's list, or undefined when that side does not offer it.
  const find = (list, name) => list.find(c => c.name === name);
  // One row per capability offered by either side.
  const rows = names.map(name => {
    const l = find(p.local_caps, name), n = find(p.neighbor_caps, name);
    return h('tr', { className: l && n ? '' : 'mismatch table-warning', title: l && n ? '' : t('Only one side offers this capability, so it is not in use') },
      h('td', {}, h('span', { title: CAP_HELP[name] ? t(CAP_HELP[name]) : '' }, name)), capCell(l), capCell(n));
  });
  return block(t('Capabilities'), h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter' },
    h('thead', {}, h('tr', {}, h('th', {}, t('Capability')), h('th', {}, t('This router')), h('th', {}, t('Neighbor')))),
    h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 3, className: 'text-secondary' }, t('No capabilities negotiated')))))));
}

// Rows ([stats key, label]) and columns ([counter key, heading]) of the per-channel route statistics.
const STAT_ROWS = [['import_updates', 'Import updates'], ['import_withdraws', 'Import withdraws'], ['export_updates', 'Export updates'], ['export_withdraws', 'Export withdraws']];
const STAT_COLS = [['received', 'received'], ['rejected', 'rejected'], ['filtered', 'filtered'], ['ignored', 'ignored'], ['accepted', 'accepted']];

// Import/export update counters of a channel (cumulative since the session came up); non-zero
// "rejected" and "filtered" counts are highlighted because they mean routes were dropped by policy.
function statsTable(stats) {
  // One counter cell; a dash when the counter is missing, highlighted when routes were rejected or filtered.
  const cell = (v, col) => h('td', { className: `text-end${v > 0 && (col === 'rejected' || col === 'filtered') ? ' stat-warn text-warning fw-semibold' : ''}` }, v == null ? '–' : fmtNum(v));
  return h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter small' },
    h('thead', {}, h('tr', {}, h('th', {}, t('Route changes')), STAT_COLS.map(([, l]) => h('th', { className: 'text-end' }, t(l))))),
    h('tbody', {}, STAT_ROWS.map(([key, label]) => h('tr', {}, h('td', {}, t(label)), STAT_COLS.map(([col]) => cell(stats?.[key]?.[col], col)))))));
}

// Block for one address-family channel: state, table, filters, route counts and statistics. A peer
// without channels gets a "No channel." placeholder (ch = null).
function channelBlock(ch) {
  if (!ch) return block(t('Routing'), muted(t('No channel.')));
  const r = ch.routes ?? {};
  const upState = s => s ? badge(s, /UP|READY/.test(s) ? 'success' : 'warning') : muted('–');
  return block(t('Routing · {afi}', { afi: ch.afi }),
    facts([
      [t('Channel'), upState(ch.state)],
      [t('Import / export'), h('span', { className: 'badge-list' }, upState(ch.import_state), upState(ch.export_state))],
      [t('Table'), mono(ch.table ?? '–')],
      [t('Preference'), ch.preference ?? '–'],
      [t('Import filter'), ch.input_filter ? badge(ch.input_filter, 'info', 'Applied to every received route') : muted(t('none'))],
      [t('Export filter'), ch.output_filter ? badge(ch.output_filter, 'info', 'Decides what is announced to the peer') : muted(t('none'))],
      [t('BGP next hop'), mono(ch.bgp_next_hop ?? '–')],
      [t('Routes'), h('div', { className: 'vstack gap-1' }, t('{imported} imported · {exported} announced · {preferred} best', { imported: fmtNum(r.imported ?? 0), exported: fmtNum(r.exported ?? 0), preferred: fmtNum(r.preferred ?? 0) }),
        bar(r.preferred ?? 0, r.imported || 1, 'success', t('Best routes among the imported ones')))],
    ]),
    statsTable(ch.stats));
}

// The card for one peer: header (avatar and status edge in the peer's Tabler color, from util.js, or red when down; state badge and the
// actions when the login may run them), then session, capabilities, one routing block per channel and, when the configuration file was read,
// where the peer is defined. `ctx` is { state, rerender }: the page state, which runs the actions, and the redraw.
export function peerCard(p, data, ctx) {
  const up = isUp(p);
  const tone = up ? peerColor(data, p.name) : 'danger';
  const config = peerConfigSection(p, data, ctx.state, ctx.rerender);
  const actions = peerActions(p, ctx.state);
  return h('div', { className: `card bgp-card ${peerClass(data, p.name)} ${up ? 'is-up' : 'is-down'}` },
    h('div', { className: `card-status-top bg-${tone}` }),
    cardHead({
      iconName: 'arrow-left-right', tone,
      title: h('span', { className: 'd-inline-flex align-items-center gap-2' }, stateDot(up), h('span', { className: 'name' }, peerTitle(p))),
      subtitle: h('span', { className: 'font-monospace' }, p.neighbor ? `${p.name} · ${p.neighbor}` : p.name),
      end: [badge(p.state, stateKind(p.state)), actions],
    }),
    h('div', { className: 'card-body' }, h('div', { className: 'row g-4' },
      h('div', { className: 'col-12 col-lg-6 col-xxl-4' }, sessionBlock(p, data.ipsec)),
      h('div', { className: 'col-12 col-lg-6 col-xxl-4' }, capsBlock(p)),
      h('div', { className: 'col-12 col-xxl-4' }, h('div', { className: 'vstack gap-4' }, p.channels.length ? p.channels.map(c => channelBlock(c)) : channelBlock(null), config)))));
}
