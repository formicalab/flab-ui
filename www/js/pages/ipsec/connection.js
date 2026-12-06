// The cards of one IPsec connection, which together are its section of the page: the header with the router-to-gateway flow diagram, the
// security score, the IKE SA, and for every tunnel (child SA) its details and its traffic. All numbers come from the flab.ipsec backend;
// nothing is computed here except presentation (names, units, throughput).

import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, datagrid, trend, muted, mono, GRADE_KIND } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtBytes, fmtBps, fmtSpan, fmtNum } from '../../core/format.js';
import { encName, hashName, keName, authName, isAead, stateKind } from './names.js';
import { series, latest } from './rates.js';
import { alg as chip, levelBar, lifetime } from './parts.js';
import { openTool, toolboxAvailable } from '../index.js';

// Helpers over the backend's security rating: the scored part with a given key (ike_enc, esp_pfs, ...),
// its level (good/fair/weak/...) used as a badge color, and a "0xhex (decimal)" number format.
const partOf = (conn, key) => conn.rating.parts.find(p => p.key === key);
// Rating level of one scored part, or '' when the part is absent.
const lvl = (conn, key) => partOf(conn, key)?.level ?? '';
// A number as "0xhex (decimal)", or a dash when missing.
const hex = n => n == null ? '–' : `0x${n.toString(16)} (${n})`;

// The id of a connection's section: the key (the name, or name#id for a second IKE SA) with what an id cannot hold made safe.
export const connId = conn => `conn-${conn.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
// The name a connection is listed under: a second IKE SA of the same connection carries its id.
export const connTitle = conn => conn.instance != null ? `${conn.name} #${conn.instance}` : conn.name;

//#region header and flow diagram
// The badges of a connection: IKE SA id, IKE version, state (unless `withState` is false: a table that has a column for it), and the warnings (not in the configuration, NAT, NAT-T port).
export function stateBadges(conn, withState = true) {
  return [
    conn.instance != null ? badge(`IKE SA #${conn.instance}`, '', 'This connection has several IKE SAs; each is shown separately') : null,
    conn.version ? badge(conn.version, 'info') : null,
    withState ? badge(conn.state, stateKind(conn.state)) : null,
    conn.orphan ? badge('Not in configuration', 'warning', 'The SA is still up but its connection is no longer loaded') : null,
    conn.ike?.nat ? badge('NAT detected', 'warning', 'A NAT device was detected between the peers') : null,
    conn.ike?.floated ? badge('IKE on UDP/4500', '', 'IKE moved to the NAT-T port') : null,
  ];
}

// One end of the flow diagram: icon, title, "host:port" and the IKE identity when known.
function node(iconName, title, addr, id) {
  return h('div', { className: 'border rounded bg-surface-secondary p-3 text-center h-100' },
    h('span', { className: 'text-primary' }, icon(iconName, 28)),
    h('div', { className: 'fw-semibold' }, title),
    h('div', { className: 'font-monospace text-break' }, addr),
    id ? h('div', { className: 'text-secondary small text-break' }, `ID ${id}`) : null);
}

// This router <-> remote gateway diagram with the negotiated ESP cipher and PFS group on the link. Without
// a live IKE SA the endpoints come from the configuration (500 is the default IKE port); without an
// installed child SA the cipher shown is the one the rating took from the configuration.
function flow(conn) {
  const ike = conn.ike, cfg = conn.config;
  const sa = conn.children.find(c => c.sas.length)?.sas[0];
  const up = conn.state === 'ESTABLISHED';
  const local = ike ? `${ike.local_host}:${ike.local_port}` : `${cfg.local_addrs[0] ?? '%any'}:${cfg.local_port ?? 500}`;
  const remote = ike ? `${ike.remote_host}:${ike.remote_port}` : `${cfg.remote_addrs[0] ?? '%any'}:${cfg.remote_port ?? 500}`;
  const enc = sa ?? { encr: partOf(conn, 'esp_enc')?.value };

  return h('div', { className: 'row g-3 align-items-center' },
    h('div', { className: 'col-md-3' }, node('router', 'This router', local, ike?.local_id)),
    h('div', { className: `vpn-link ${up ? 'up' : 'down'} col-md-6 vstack gap-2 text-center` },
      h('div', { className: 'badge-list justify-content-center' },
        chip(`ESP · ${encName(enc.encr, enc.keysize)}`, lvl(conn, 'esp_enc')),
        sa?.ke ? chip(`PFS · ${keName(sa.ke)}`, lvl(conn, 'esp_pfs')) : chip('No PFS', 'weak'),
        sa?.kernel?.inbound?.encap ? chip(`UDP-encapsulated ${sa.kernel.inbound.encap.sport}→${sa.kernel.inbound.encap.dport}`, 'info') : null),
      h('div', { className: 'progress progress-sm' }, up ? h('div', { className: 'progress-bar progress-bar-indeterminate' }) : null),
      h('div', { className: 'text-secondary' }, up ? `${conn.version} tunnel · ${sa?.mode ?? ''}`.trim() : 'Tunnel is not established')),
    h('div', { className: 'col-md-3' }, node('cloud', 'Remote gateway', remote, ike?.remote_id)));
}

// Concrete remote gateway host/IP for Toolbox probing, or null when wildcarded (%any, 0.0.0.0, ::, or a subnet).
function remotePeerHost(conn) {
  const raw = String(conn.ike?.remote_host ?? conn.config?.remote_addrs?.[0] ?? '').trim();
  return raw && raw !== '%any' && raw !== '0.0.0.0' && raw !== '::' && !raw.includes('/') && !raw.startsWith('%') ? raw : null;
}

// The first card of a connection: its name, state and grade, and the flow diagram.
function headCard(conn) {
  const up = conn.state === 'ESTABLISHED';
  const r = conn.rating;
  const cfg = conn.config;
  const where = conn.ike ? `${conn.ike.local_host} ⇄ ${conn.ike.remote_host}` : `${cfg.local_addrs[0] ?? '%any'} ⇄ ${cfg.remote_addrs[0] ?? '%any'}`;
  const peer = toolboxAvailable() ? remotePeerHost(conn) : null;
  return h('div', { className: 'card ipsec-head' },
    h('div', { className: `card-status-top bg-${up ? 'success' : 'danger'}` }),
    cardHead({
      iconName: 'shield-lock', tone: up ? 'success' : 'danger', title: connTitle(conn), subtitle: where,
      end: [
        ...stateBadges(conn),
        peer ? button('Ping', 'activity', () => openTool('ping', peer), 'btn-outline-secondary', { title: `Ping remote gateway ${peer} in the Toolbox` }) : null,
        peer ? button('Traceroute', 'signpost-split', () => openTool('traceroute', peer), 'btn-outline-secondary', { title: `Trace the route to ${peer} in the Toolbox` }) : null,
        h('span', { className: `grade badge fs-3 bg-${GRADE_KIND[r.grade] ?? 'secondary'}-lt`, title: `Security score ${r.score}/100` },
          r.grade, h('span', { className: 'fw-normal ms-1' }, `${r.score}/100`)),
      ],
    }),
    h('div', { className: 'card-body' }, flow(conn)));
}
//#endregion

//#region score
// The security score of a connection: per-part score bars (the backend's rating.parts) and the list of warnings, which include the weaker algorithms the configuration also offers.
function scoreCard(conn) {
  const r = conn.rating;
  return   h('div', { className: 'card' },    cardHead({ iconName: 'shield-check', tone: GRADE_KIND[r.grade] ?? 'secondary', title: 'Security score', subtitle: `Grade ${r.grade}, ${r.score} of 100 points. The Security score section explains how it is worked out.` }),
    h('div', { className: 'card-body' },
      h('div', { className: 'parts row row-cols-1 row-cols-sm-2 row-cols-lg-4 g-3' }, r.parts.map(p => h('div', { className: 'part col' },
        h('div', { className: 'text-secondary small' }, p.label),
        levelBar(p.score, p.max, p.level, p.label),
        h('div', { className: 'small fw-semibold' }, `${Math.round(p.score * 10) / 10}/${p.max}`),
        p.note ? h('div', { className: 'text-secondary' }, p.note) : null))),
      r.warnings.length ? h('ul', { className: 'warnings list-unstyled vstack gap-2 mt-3 mb-0' }, r.warnings.map(w => h('li', { className: `${w.level} d-flex align-items-center gap-2 ${w.level === 'bad' ? 'text-danger' : 'text-warning'}` },
        h('span', { className: 'flex-shrink-0' }, icon(w.level === 'bad' ? 'shield-exclamation' : 'exclamation-triangle')), w.text))) : h('p', { className: 'text-secondary mt-3 mb-0' }, 'The score has no warnings.')));
}
//#endregion

//#region IKE SA
// The IKE SA card: the negotiated parameters when the SA exists, else the configured proposals and settings.
function ikeCard(conn) {
  const ike = conn.ike, cfg = conn.config;
  const authClass = (cfg.remote_auth[0] ?? cfg.local_auth[0])?.auth;
  const remoteId = cfg.remote_auth[0]?.id;
  const card = (subtitle, rows) => h('div', { className: 'card' }, cardHead({ iconName: 'key', title: 'IKE security association', subtitle }), h('div', { className: 'card-body' }, datagrid(rows)));
  const proposals = cfg.proposals.map(p => h('div', { className: 'badge-list' },
    ...(p.encr ?? []).map(e => chip(e.replace(/_/g, '-'))), ...(p.prf ?? []).map(e => chip(hashName(e))), ...(p.ke ?? []).map(e => chip(keName(e)))));

  if (!ike) {
    return card('Not established: the values below are the configured ones', [
      ['State', badge('DOWN', 'danger')],
      ['Configured proposals', h('div', { className: 'vstack gap-1' }, proposals)],
      ['Authentication', chip(authName(authClass), lvl(conn, 'ike_auth'), authClass)],
      ['Remote ID', remoteId ? copyValue(remoteId) : muted('any')],
      ['Rekey interval', fmtSpan(cfg.rekey_time)],
      ['Liveness (DPD)', cfg.dpd_delay ? `every ${cfg.dpd_delay}s` : 'disabled'],
    ]);
  }

  const aead = isAead(ike.encr);
  return card(`${ike.initiator ? 'This router started it' : 'The remote gateway started it'} · established ${fmtSpan(ike.established)} ago`, [
    ['State', badge(ike.state, stateKind(ike.state))],
    ['Role', ike.initiator ? 'Initiator (this router)' : 'Responder'],
    ['Encryption', chip(encName(ike.encr, ike.keysize), lvl(conn, 'ike_enc'), `${ike.encr}, ${ike.keysize ?? '?'}-bit key${aead ? ' · authenticated encryption' : ''}`)],
    ['Integrity', ike.integ ? chip(hashName(ike.integ), lvl(conn, 'ike_prf')) : muted(aead ? 'included (AEAD)' : '–')],
    ['PRF', chip(hashName(ike.prf), lvl(conn, 'ike_prf'), ike.prf)],
    ['Key exchange', chip(keName(ike.ke), lvl(conn, 'ike_ke'), ike.ke)],
    ['Authentication', chip(authName(authClass), lvl(conn, 'ike_auth'), authClass)],
    ['Peer IDs', mono(`${ike.local_id} ⇄ ${ike.remote_id}`)],
    ['SPIs', mono(`${ike.initiator_spi.slice(0, 8)}… / ${ike.responder_spi.slice(0, 8)}…`)],
    ['Established', `${fmtSpan(ike.established)} ago`],
    ['Lifetime', h('div', {}, lifetime({ elapsed: ike.established, rekeyIn: ike.rekey_time }),
      h('div', { className: 'text-secondary small mt-1' }, `rekey in ${fmtSpan(ike.rekey_time)} (every ${fmtSpan(cfg.rekey_time)})`))],
    ['Reauthentication', cfg.reauth_time ? `every ${fmtSpan(cfg.reauth_time)}` : 'disabled (make-before-break rekeying)'],
    ['Liveness (DPD)', cfg.dpd_delay ? `probe every ${cfg.dpd_delay}s` : badge('disabled', 'warning')],
    ['Unique IDs', cfg.unique ?? '–'],
  ]);
}
//#endregion

//#region child SA (tunnel)
// The tunnel (child SA) card: selectors, negotiated ESP cipher, kernel XFRM state (replay window, NAT-T
// encapsulation, offload) and lifetimes; a configured child without an installed SA shows only its settings.
function tunnelCard(conn, child) {
  const title = `Tunnel · ${child.name}${child.orphan ? ' (not in configuration)' : ''}`;
  const sa = child.sas[0];
  const selectors = `${child.local_ts.join(', ')} ⇄ ${child.remote_ts.join(', ')}`;
  const closing = [['On DPD failure', child.dpd_action], ['On close', child.close_action]];
  const card = (subtitle, rows) => h('div', { className: 'card' }, cardHead({ iconName: 'arrows-exchange', title, subtitle }), h('div', { className: 'card-body' }, datagrid(rows)));

  if (!sa) {
    return card('Not installed: the values below are the configured ones', [
      ['State', badge('NOT INSTALLED', 'danger')],
      ['Traffic selectors', copyValue(selectors)],
      ['Child rekey', child.rekey_time ? `every ${fmtSpan(child.rekey_time)}` : '–'],
      ...closing,
    ]);
  }

  const kin = sa.kernel.inbound, kout = sa.kernel.outbound;
  const esn = (child.esp_proposals[0]?.sn ?? []).some(s => s !== 'NO_EXT_SEQ') ? 'On (64-bit sequence numbers)' : 'Off (32-bit sequence numbers)';
  const failed = (kin?.replay_failed ?? 0) + (kout?.replay_failed ?? 0);
  const aead = isAead(sa.encr);
  const k = kin?.aead ?? kin?.enc;

  return card(`${sa.protocol} · ${sa.mode} · installed ${fmtSpan(sa.install_time)} ago`, [
    ['State', h('span', {}, badge(sa.state, stateKind(sa.state)), child.sas.length > 1 ? badge(`${child.sas.length} SAs (rekeying)`, 'info') : null)],
    ['Protocol', `${sa.protocol} · ${sa.mode}`],
    ['Encryption', chip(encName(sa.encr, sa.keysize), lvl(conn, 'esp_enc'), sa.encr)],
    ['Integrity', sa.integ ? chip(hashName(sa.integ)) : muted(aead ? 'included (AEAD)' : '–')],
    ['Forward secrecy', sa.ke ? chip(keName(sa.ke), lvl(conn, 'esp_pfs'), sa.ke) : chip('none', 'weak')],
    ['Kernel cipher', k ? mono(`${k.name} · ${k.bits}-bit${k.icv ? ` · ICV ${k.icv}` : ''}`) : muted('n/a')],
    ['ESN', esn],
    ['Replay window', h('span', {}, `in ${kin?.replay_window ?? '–'} · out ${kout?.replay_window ?? '–'} `,
      failed ? badge(`${failed} failed`, 'danger') : badge('0 failed', 'success'))],
    ['Encapsulation', kin?.encap ? `UDP ${kin.encap.sport} → ${kin.encap.dport} (NAT-T)` : 'None (native ESP, IP protocol 50)'],
    ['Crypto offload', kin?.offload ? badge(`Hardware · ${kin.offload}`, 'success') : badge('Software', '')],
    ['SPI in / out', copyValue(`${sa.spi_in} / ${sa.spi_out}`)],
    ['XFRM if_id', mono(hex(sa.if_id))],
    ['Traffic selectors', copyValue(selectors)],
    ['Installed', `${fmtSpan(sa.install_time)} ago`],
    ['Lifetime', h('div', {}, lifetime({ elapsed: sa.install_time, rekeyIn: sa.rekey_time, expiresIn: sa.life_time }),
      h('div', { className: 'text-secondary small mt-1' }, `rekey in ${fmtSpan(sa.rekey_time)} · hard expiry in ${fmtSpan(sa.life_time)}`))],
    ['Child rekey', child.rekey_time ? `every ${fmtSpan(child.rekey_time)}` : '–'],
    ...closing,
  ]);
}
//#endregion

//#region traffic
// Throughput and xfrm interface card for a child SA: live rates and sparkline from the browser-side
// tracker (rates.js), interface counters, and the SA's own byte/packet totals.
function trafficCard(conn, child) {
  const sa = child.sas[0];
  const card = (subtitle, ...body) => h('div', { className: 'card' }, cardHead({ iconName: 'activity', title: `Traffic · ${child.name}`, subtitle }), h('div', { className: 'card-body' }, ...body));
  if (!sa) return card('No traffic', h('p', { className: 'text-secondary mb-0' }, 'The tunnel is down, so nothing is carried.'));

  const s = series(conn, child);
  const now = latest(s);
  const ifc = sa.iface;
  const ifaceRows = ifc ? [
    ['Interface', h('span', {}, mono(ifc.name), ' ', badge(ifc.up ? 'up' : 'down', ifc.up ? 'success' : 'danger'))],
    ['Tunnel address', mono(`${ifc.local ?? '–'} ⇄ ${ifc.peer ?? '–'}`)],
    ...(ifc.addrs6?.length ? [['IPv6 address', h('div', {}, ifc.addrs6.map(a => h('div', {}, mono(`${a.addr}${a.prefix != null ? '/' + a.prefix : ''}${a.peer ? ' ⇄ ' + a.peer : ''}`))))]] : []),
    ['MTU · zone · link', `${ifc.mtu ?? '–'} · ${ifc.zone ?? '–'} · via ${ifc.tunlink ?? '–'}`],
    ['Received', `${fmtBytes(ifc.rx_bytes)} · ${fmtNum(ifc.rx_packets)} pkts`],
    ['Sent', `${fmtBytes(ifc.tx_bytes)} · ${fmtNum(ifc.tx_packets)} pkts`],
    ['Errors (rx / tx)', h('span', {}, `${fmtNum(ifc.rx_errors)} / ${fmtNum(ifc.tx_errors)} `, ifc.tx_errors || ifc.rx_errors ? badge('check', 'warning') : null)],
    ['Dropped (rx / tx)', `${fmtNum(ifc.rx_dropped)} / ${fmtNum(ifc.tx_dropped)}`],
  ] : [['Interface', muted('no xfrm interface bound to this if_id')]];

  // One direction of the live throughput: arrow, latest rate (`now`, bytes/s) and the trend of the samples (`values`).
  const rate = (iconName, label, now, values, cls) => h('div', { className: 'rate d-flex align-items-center gap-3' },
    h('div', { className: 'text-nowrap', style: 'min-width: 9rem' }, icon(iconName), ' ', h('b', {}, fmtBps(now)), h('span', { className: 'text-secondary' }, ` ${label}`)),
    h('div', { className: 'flex-fill' }, trend(values, { min: 0, label: `Throughput ${label}`, cls, height: '2rem' })));

  return card(ifc ? `Interface ${ifc.name}` : 'No xfrm interface',
    h('div', { className: 'traffic vstack gap-2 mb-3' },
      rate('arrow-down', 'in', now.rx, s.rx, 'text-primary'),
      rate('arrow-up', 'out', now.tx, s.tx, 'text-green')),
    datagrid([
      ...ifaceRows,
      ['Current SA in / out', `${fmtBytes(sa.bytes_in)} / ${fmtBytes(sa.bytes_out)}`],
      ['Packets in / out', `${fmtNum(sa.packets_in)} / ${fmtNum(sa.packets_out)}`],
      ['Last used', `${fmtSpan(sa.use_in)} / ${fmtSpan(sa.use_out)} ago`],
    ]));
}
//#endregion

// The cards of a connection's section, one under the other: header and flow diagram, score, IKE SA, then the details and traffic of each tunnel.
export function connectionCards(conn) {
  return [headCard(conn), scoreCard(conn), ikeCard(conn), ...conn.children.flatMap(c => [tunnelCard(conn, c), trafficCard(conn, c)])];
}
