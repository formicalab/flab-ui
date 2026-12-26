// The cards of one IPsec connection, which together are its section of the page: the header with the router-to-gateway flow diagram, the
// security score, the IKE SA, and for every tunnel (child SA) its details and its traffic. All numbers come from the flab.ipsec backend;
// nothing is computed here except presentation (names, units, throughput).

import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, datagrid, muted, mono, GRADE_KIND } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { fmtBytes, fmtNum, fmtSpan } from '../../core/format.js';
import { connTitle, encName, encDetail, hashName, hashDetail, kexName, kexDetail, keName, authName, authDetail, isAead, stateKind } from './names.js';
import { alg as chip, fold, levelBar, lifetime } from './parts.js';
import { connectionDiagram } from './diagram.js';
import { ikeActions, childAction } from './actions.js';
import { openTool, toolboxAvailable } from '../index.js';
import { isAnyTs } from './reach.js';

// Helpers over the backend's security rating: the scored part with a given key (ike_enc, esp_pfs, ...),
// its level (good/fair/weak/...) used as a badge color, and a "0xhex (decimal)" number format.
const partOf = (conn, key) => conn.rating.parts.find(p => p.key === key);
// Rating level of one scored part, or '' when the part is absent.
const lvl = (conn, key) => partOf(conn, key)?.level ?? '';
// A number as "0xhex (decimal)", or a dash when missing.
const hex = n => n == null ? '–' : `0x${n.toString(16)} (${n})`;

// The id of a connection's section: the key (the name, or name#id for a second IKE SA) with what an id cannot hold made safe.
export const connId = conn => `conn-${conn.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;

//#region header and flow diagram
// Human-readable NAT badge text when NAT is detected on an IKE SA.
function natLabel(ike) {
  if (ike.nat_local && ike.nat_remote) return t('NAT (both sides)');
  if (ike.nat_local) return t('NAT (local)');
  if (ike.nat_remote) return t('NAT (remote)');
  return t('NAT detected');
}

// The badges of a connection: IKE SA id, IKE version, state (unless `withState` is false: a table that has a column for it), and the warnings (not in the configuration, NAT, NAT-T port).
export function stateBadges(conn, withState = true) {
  return [
    conn.instance != null ? badge(t('IKE SA #{id}', { id: conn.instance }), '', t('This connection has several IKE SAs; each is shown separately')) : null,
    conn.version ? badge(conn.version, 'info') : null,
    withState ? badge(conn.state, stateKind(conn.state)) : null,
    conn.orphan ? badge('Not in configuration', 'warning', t('The SA is still up but its connection is no longer loaded')) : null,
    conn.ike?.nat ? badge(natLabel(conn.ike), 'warning', t('A NAT device was detected between the peers')) : null,
    conn.ike?.floated ? badge('IKE on UDP/4500', '', t('IKE moved to the NAT-T port')) : null,
  ];
}

// Concrete remote gateway host/IP for Toolbox probing, or null when wildcarded (%any, 0.0.0.0, ::, or a subnet).
function remotePeerHost(conn) {
  const raw = String(conn.ike?.remote_host ?? conn.config?.remote_addrs?.[0] ?? '').trim();
  return raw && raw !== '%any' && raw !== '0.0.0.0' && raw !== '::' && !raw.includes('/') && !raw.startsWith('%') ? raw : null;
}

// Finds BGP peers (from optional flab.bgp status) carried over any xfrm interface or peer address of `conn`.
function matchingBgpPeers(conn, bgp) {
  const peers = bgp?.daemon?.running ? (bgp.peers ?? []) : [];
  if (!peers.length) return [];
  const ifaces = new Set();
  const ips = new Set();
  for (const ch of conn.children) {
    for (const sa of ch.sas) {
      if (sa.iface?.name) ifaces.add(sa.iface.name);
      if (sa.iface?.peer) ips.add(sa.iface.peer);
    }
  }
  return peers.filter(p => (p.iface && ifaces.has(p.iface)) || (p.neighbor && ips.has(p.neighbor)));
}

// What the tunnel does, in words: what goes into it, how it is protected and what happens without it.
function summaryText(conn, data) {
  const gateway = conn.ike?.remote_host ?? conn.config.remote_addrs[0] ?? '?';
  if (conn.state !== 'ESTABLISHED') {
    return [t('Not connected: there is no IKE SA with {gateway}, so nothing is sent through this tunnel.', { gateway })];
  }
  const sa = conn.children.flatMap(c => c.sas)[0];
  if (!sa) return [t('Connected to {gateway}, but no child SA is installed, so no traffic is protected yet.', { gateway })];
  const mine = data.prefixes.filter(p => p.carriers.includes(conn.key));
  const site = data.sites.find(s => s.conns.includes(conn));
  const nets = mine.length
    ? (site?.label && site.label !== 'default'
      ? tn('{n} network in {prefix}', '{n} networks in {prefix}', mine.length, { prefix: site.label })
      : tn('{n} network', '{n} networks', mine.length))
    : t('the traffic selectors');
  const out = [t('Connected for {time}. Traffic for {networks} is encrypted with {cipher} before it leaves through {wan}; {gateway} decrypts it.', {
    time: fmtSpan(conn.ike.established), networks: nets, cipher: encName(sa.encr, sa.keysize), wan: sa.iface?.tunlink ?? t('the WAN'), gateway })];
  if (mine.length) {
    const others = [...new Set(mine.flatMap(p => p.carriers).filter(k => k !== conn.key))]
      .map(k => data.connections.find(c => c.key === k)).filter(Boolean).map(connTitle);
    const single = mine.filter(p => p.carriers.length < 2 && !p.standby.length).length;
    if (!single) out.push(t('These networks are also reached over {names}, so losing only this tunnel cuts off none of them.', { names: others.join(', ') }));
    else out.push(tn('{n} of them has no other tunnel.', '{n} of them have no other tunnel.', single));
  }
  const child = conn.children.find(c => c.sas.length);
  if (child?.rekey_time && conn.config.rekey_time) out.push(t('New data keys every {child}, new control keys every {ike}.', { child: fmtSpan(child.rekey_time), ike: fmtSpan(conn.config.rekey_time) }));
  return out;
}

// The first card of a connection: its name, state and grade, and the two-layer Phase 1 / Phase 2 diagram.
function headCard(conn, onReload, bgp, data) {
  const up = conn.state === 'ESTABLISHED';
  const r = conn.rating;
  const cfg = conn.config;
  const where = conn.ike ? `${conn.ike.local_host} ⇄ ${conn.ike.remote_host}` : `${cfg.local_addrs[0] ?? '%any'} ⇄ ${cfg.remote_addrs[0] ?? '%any'}`;
  const peer = toolboxAvailable() ? remotePeerHost(conn) : null;
  const bgpPeers = matchingBgpPeers(conn, bgp);
  const warnings = r.warnings.filter(w => !/Authenticated with a pre-shared key/i.test(w.text));
  const networks = data.prefixes.filter(p => p.carriers.includes(conn.key)).map(p => p.prefix);
  return h('div', { className: 'card ipsec-head' },
    h('div', { className: `card-status-top bg-${up ? 'success' : 'danger'}` }),
    cardHead({
      iconName: 'shield-lock', tone: up ? 'success' : 'danger', title: connTitle(conn), subtitle: where,
      end: [
        ...stateBadges(conn),
        ...ikeActions(conn, onReload),
        peer ? button('Ping', 'activity', () => openTool('ping', peer), 'btn-outline-secondary', { title: t('Ping remote gateway {peer} in the Toolbox', { peer }) }) : null,
        peer ? button('Traceroute', 'signpost-split', () => openTool('traceroute', peer), 'btn-outline-secondary', { title: t('Trace the route to {peer} in the Toolbox', { peer }) }) : null,
        h('span', { className: `grade badge fs-4 bg-${GRADE_KIND[r.grade] ?? 'secondary'}-lt`, title: t('Security score {score}/100', { score: r.score }) },
          r.grade, h('span', { className: 'fw-normal ms-1' }, `${r.score}/100`)),
      ],
    }),
    h('div', { className: 'card-body' },
      h('div', { className: 'ipsec-summary d-flex gap-3 mb-3' },
        h('span', { className: `avatar avatar-sm rounded-circle flex-shrink-0 bg-${up ? 'success' : 'danger'}-lt` }, icon(up ? 'lock' : 'x-circle', 18)),
        h('div', { className: 'fs-3' }, summaryText(conn, data).join(' '))),
      connectionDiagram(conn, bgpPeers, networks),
      warnings.length ? h('ul', { className: 'warnings list-unstyled vstack gap-2 mt-3 mb-0 pt-3 border-top' },
        warnings.map(w => h('li', { className: `${w.level} d-flex align-items-center gap-2 ${w.level === 'bad' ? 'text-danger' : 'text-warning'}` },
          h('span', { className: 'flex-shrink-0' }, icon(w.level === 'bad' ? 'shield-exclamation' : 'exclamation-triangle')), w.key ? t(w.key, w.vars) : t(w.text)))) : null));
}
//#endregion

//#region shared algorithm + score helpers
// The points earned and possible over the scored parts `keys`, or null when none is rated.
const scoreSubtotal = (conn, keys) => {
  let got = 0, max = 0;
  for (const k of keys) {
    const p = partOf(conn, k);
    if (p) { got += p.score; max += p.max; }
  }
  return max ? { got: Math.round(got * 10) / 10, max } : null;
};

// A phase's "got / max pts" badge: green from 85 %, amber from 60 %, else red.
const scoreBadge = (conn, keys) => {
  const s = scoreSubtotal(conn, keys);
  if (!s) return null;
  const pct = s.got / s.max;
  const tone = pct >= 0.85 ? 'success' : pct >= 0.6 ? 'warning' : 'danger';
  return badge(t('{got} / {max} pts', { got: s.got, max: s.max }), tone, t('Points earned in this phase'));
};

// Renders an algorithm badge alongside its dynamic explanation and, when a scored part is attached, its inline score bar.
function algoRow(badgeNode, detail, part) {
  return h('div', { className: 'vstack gap-1' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
      badgeNode,
      part ? h('span', { className: 'text-secondary small fw-semibold' }, t('{score}/{max} pts', { score: Math.round(part.score * 10) / 10, max: part.max })) : null),
    part ? h('div', { style: 'max-width: 14rem' }, levelBar(part.score, part.max, part.level, t(part.label))) : null,
    detail ? h('div', { className: 'text-secondary small' }, detail) : null,
    part?.note ? h('div', { className: 'text-secondary small' }, part.note_list ? part.note_list.map(n => t(n)).join(', ') : t(part.note)) : null);
}

// The configured proposals as boxes, one row of badges per transform type (`includePfs` words the key exchange as PFS).
function proposalList(proposals, { includePfs = false } = {}) {
  if (!proposals?.length) return muted('none configured');
  return h('div', { className: 'vstack gap-2' }, proposals.map(p => h('div', { className: 'vstack gap-1 border rounded p-2 bg-surface-secondary' },
    p.encr?.length ? h('div', { className: 'badge-list align-items-center' }, h('span', { className: 'text-secondary small me-1' }, t('Encryption:')), ...p.encr.map(e => chip(e.replace(/_/g, '-')))) : null,
    p.integ?.length ? h('div', { className: 'badge-list align-items-center' }, h('span', { className: 'text-secondary small me-1' }, t('Integrity:')), ...p.integ.map(e => chip(hashName(e)))) : null,
    p.prf?.length ? h('div', { className: 'badge-list align-items-center' }, h('span', { className: 'text-secondary small me-1' }, t('PRF:')), ...p.prf.map(e => chip(hashName(e)))) : null,
    p.ke?.length ? h('div', { className: 'badge-list align-items-center' }, h('span', { className: 'text-secondary small me-1' }, t(includePfs ? 'PFS:' : 'Key exchange:')), ...p.ke.map(e => chip(keName(e)))) : null,
    p.ake1?.length ? h('div', { className: 'badge-list align-items-center' }, h('span', { className: 'text-secondary small me-1' }, t('Hybrid:')), ...p.ake1.map(e => chip(keName(e)))) : null)));
}
//#endregion

//#region IKE SA (Phase 1)
// The IKE SA card (Phase 1): authenticated control channel + Phase 1 security score & algorithm details.
function ikeCard(conn, ui) {
  const ike = conn.ike, cfg = conn.config;
  const authClass = (cfg.remote_auth[0] ?? cfg.local_auth[0])?.auth;
  const remoteId = cfg.remote_auth[0]?.id;
  const p1Keys = ['ike_enc', 'ike_prf', 'ike_ke', 'ike_auth'];
  const card = (subtitle, rows, details = null) => h('div', { className: 'card h-100' },
    cardHead({ iconName: 'key', title: 'Phase 1 · IKE security association', subtitle, end: [scoreBadge(conn, p1Keys)] }),
    h('div', { className: 'card-body' },
      h('p', { className: 'text-secondary small mb-3' }, t('Authenticated control channel between the two gateways: verifies peer identities, negotiates keys, and manages rekeying.')),
      datagrid(rows),
      details ? fold(ui, `ike-${conn.key}`, t('Protocol details'), h('div', { className: 'mt-3' }, datagrid(details)), 'mt-3') : null));

  if (!ike) {
    return card('Not established — showing configured Phase 1 proposals', [
      ['Configured proposals', proposalList(cfg.proposals)],
      ['Authentication', algoRow(chip(authName(authClass), lvl(conn, 'ike_auth'), authClass), authDetail(authClass), partOf(conn, 'ike_auth'))],
      ...(remoteId ? [['Remote ID', copyValue(remoteId)]] : []),
      ['Rekey interval', fmtSpan(cfg.rekey_time)],
      ['Liveness (DPD)', cfg.dpd_delay ? t('probe every {s}s', { s: cfg.dpd_delay }) : badge('disabled', 'warning')],
    ]);
  }

  const aead = isAead(ike.encr);
  const who = ike.initiator ? t('Initiated by this router') : t('Initiated by remote gateway');
  const lp = ike.local_port ?? 500;
  const rp = ike.remote_port ?? 500;
  const ports = lp === rp ? `UDP/${lp}` : `UDP/${lp}→${rp}`;
  const natCell = ike.nat
    ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
      badge(natLabel(ike), 'warning'),
      h('span', { className: 'text-secondary small' }, `${ports} (NAT-T)`))
    : ike.floated
      ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
        badge('IKE on UDP/4500', 'info'),
        h('span', { className: 'text-secondary small' }, t('No NAT detected')))
      : t('Direct · {ports} (no NAT)', { ports });
  return card(`${who} · ${t('established {time} ago', { time: fmtSpan(ike.established) })}`, [
    ['Encryption', algoRow(chip(encName(ike.encr, ike.keysize), lvl(conn, 'ike_enc'), ike.encr), encDetail(ike.encr, ike.keysize), partOf(conn, 'ike_enc'))],
    ...(!aead && ike.integ ? [['Integrity', algoRow(chip(hashName(ike.integ), lvl(conn, 'ike_prf'), ike.integ), hashDetail(ike.integ, 'integ'))]] : []),
    ['PRF', algoRow(chip(hashName(ike.prf), lvl(conn, 'ike_prf'), ike.prf), hashDetail(ike.prf, 'prf'), partOf(conn, 'ike_prf'))],
    ['Key exchange', algoRow(chip(kexName(ike.ke, ike.ake), lvl(conn, 'ike_ke'), ike.ke), kexDetail(ike.ke, ike.ake), partOf(conn, 'ike_ke'))],
    ['Authentication', algoRow(chip(authName(authClass), lvl(conn, 'ike_auth'), authClass), authDetail(authClass), partOf(conn, 'ike_auth'))],
    ['NAT traversal', natCell],
    ['Lifetime', h('div', {}, lifetime({ elapsed: ike.established, rekeyIn: ike.rekey_time }),
      h('div', { className: 'text-secondary small mt-1' }, `${t('rekey in {time}', { time: fmtSpan(ike.rekey_time) })} · ${t('interval {time}', { time: fmtSpan(cfg.rekey_time) })}${cfg.reauth_time ? ` · ${t('reauth {time}', { time: fmtSpan(cfg.reauth_time) })}` : ''}`))],
    ['Liveness (DPD)', cfg.dpd_delay ? t('probe every {s}s', { s: cfg.dpd_delay }) : badge('disabled', 'warning')],
  ], [['SPIs', copyValue(`${ike.initiator_spi} / ${ike.responder_spi}`)]]);
}
//#endregion

//#region child SA (Phase 2 tunnel)
// What each DPD or close action does, in words.
const ACTION_DESC = {
  restart: 're-negotiates the tunnel automatically',
  clear: 'tears down the Child SA without restarting',
  trap: 'installs a kernel policy to re-establish on matching traffic',
  none: 'leaves the SA as-is',
};

// A DPD or close action with its explanation.
const actionCell = val => val
  ? h('div', {}, mono(val), ACTION_DESC[val] ? h('div', { className: 'text-secondary small' }, t(ACTION_DESC[val])) : null)
  : muted('–');

// The tunnel (Phase 2 / child SA) card: data-plane ESP/XFRM tunnel + Phase 2 security score & algorithm details.
function tunnelCard(conn, child, onReload, ui) {
  const title = t('Phase 2 · Tunnel · {name}', { name: `${child.name}${child.orphan ? ` (${t('not in configuration')})` : ''}` });
  const sa = child.sas[0];
  const selectors = `${child.local_ts.join(', ')} ⇄ ${child.remote_ts.join(', ')}`;
  const closing = [['On DPD failure', actionCell(child.dpd_action)], ['On close', actionCell(child.close_action)]];
  const rekeyLimits = [
    child.rekey_time ? t('every {time}', { time: fmtSpan(child.rekey_time) }) : null,
    child.rekey_bytes ? t('{bytes} limit', { bytes: fmtBytes(child.rekey_bytes) }) : null,
    child.rekey_packets ? t('{pkts} pkts limit', { pkts: fmtNum(child.rekey_packets) }) : null,
  ].filter(Boolean).join(' · ');
  const p2Keys = ['esp_enc', 'esp_pfs', 'hygiene'];
  const card = (subtitle, rows, details = null, open = false) => {
    if (open) ui.open.add(`child-${conn.key}-${child.name}`);
    return h('div', { className: 'card h-100' },
      cardHead({ iconName: 'arrows-exchange', title, subtitle, end: [childAction(conn, child, onReload), scoreBadge(conn, p2Keys)] }),
      h('div', { className: 'card-body' },
        h('p', { className: 'text-secondary small mb-3' }, t('Data-plane IPsec tunnel installed in the Linux kernel (XFRM): encrypts and authenticates IP packets matching the traffic selectors.')),
        datagrid(rows),
        details ? fold(ui, `child-${conn.key}-${child.name}`, t('Kernel details'), h('div', { className: 'mt-3' }, datagrid(details)), 'mt-3') : null));
  };

  if (!sa) {
    return card('Not installed — showing configured Phase 2 settings', [
      ['Traffic selectors', copyValue(selectors)],
      ['Configured ESP proposals', proposalList(child.esp_proposals, { includePfs: true })],
      ['Child rekey', rekeyLimits || '–'],
      ...closing,
    ]);
  }

  const kin = sa.kernel.inbound, kout = sa.kernel.outbound;
  const esnOn = (child.esp_proposals[0]?.sn ?? []).some(s => s !== 'NO_EXT_SEQ');
  const esn = esnOn ? t('On (64-bit sequence numbers)') : t('Off (32-bit sequence numbers)');
  const failed = (kin?.replay_failed ?? 0) + (kout?.replay_failed ?? 0);
  const aead = isAead(sa.encr);
  const k = kin?.aead ?? kin?.enc;
  const encap = kin?.encap ?? kout?.encap;
  const hygiene = partOf(conn, 'hygiene');

  const shownKe = sa.ke ?? sa.ke_configured;
  const shownAke = sa.ke ? sa.ake : sa.ake_configured;

  return card(`${sa.protocol} · ${sa.mode} · ${t('installed {time} ago', { time: fmtSpan(sa.install_time) })}`, [
    ...(child.sas.length > 1 ? [['Rekey overlap', badge(t('{n} SAs (rekeying)', { n: child.sas.length }), 'info')]] : []),
    ['ESP encryption', algoRow(chip(encName(sa.encr, sa.keysize), lvl(conn, 'esp_enc'), sa.encr), encDetail(sa.encr, sa.keysize), partOf(conn, 'esp_enc'))],
    ...(!aead && sa.integ ? [['Integrity', algoRow(chip(hashName(sa.integ), '', sa.integ), hashDetail(sa.integ, 'integ'))]] : []),
    ['Forward secrecy (PFS)', algoRow(
      sa.ke
        ? chip(kexName(sa.ke, sa.ake), lvl(conn, 'esp_pfs'), sa.ke)
        : sa.ke_configured
          ? chip(t('{ke} (on rekey)', { ke: kexName(sa.ke_configured, sa.ake_configured) }), lvl(conn, 'esp_pfs'), sa.ke_configured)
          : chip('none', 'weak'),
      kexDetail(shownKe, shownAke),
      partOf(conn, 'esp_pfs'))],
    ['Encapsulation', encap ? `UDP ${encap.sport} → ${encap.dport} (NAT-T)` : sa.encap ? t('UDP encapsulation (NAT-T)') : t('Native ESP (IP protocol 50)')],
    ['Traffic selectors', h('div', {}, copyValue(selectors), child.remote_ts.some(isAnyTs) ? h('div', { className: 'text-secondary small' }, t('Any address: the routing table decides what goes into the tunnel.')) : null)],
    ['Lifetime & hygiene', algoRow(
      h('div', { className: 'w-100' },
        lifetime({ elapsed: sa.install_time, rekeyIn: sa.rekey_time, expiresIn: sa.life_time }),
        h('div', { className: 'text-secondary small mt-1' }, `${t('rekey in {time}', { time: fmtSpan(sa.rekey_time) })} · ${t('hard expiry in {time}', { time: fmtSpan(sa.life_time) })}${rekeyLimits ? ` · ${rekeyLimits}` : ''}`)),
      null, hygiene)],
    ...closing,
  ], [
    ...(k ? [['Kernel XFRM cipher', mono(`${k.name} · ${k.bits}-bit${k.icv ? ` · ICV ${k.icv}` : ''}`)]] : []),
    ['ESN & replay window', h('span', {}, `${esn} · ${t('in {in} · out {out}', { in: kin?.replay_window ?? '–', out: kout?.replay_window ?? '–' })} `,
      failed ? badge(t('{n} failed', { n: failed }), 'danger') : badge('0 failed', 'success'))],
    ['Crypto offload', kin?.offload ? badge(t('Hardware · {name}', { name: kin.offload }), 'success') : t('Software')],
    ['SPI in / out', copyValue(`${sa.spi_in} / ${sa.spi_out}`)],
    ['XFRM if_id', mono(hex(sa.if_id))],
  ], failed > 0);
}
//#endregion

//#region traffic
// The cards of a connection's section: the header with what it does and the unified diagram (interface, live traffic sparkline,
// counters), then Phase 1 and the Phase 2 tunnel of each child SA side by side. `data` carries the networks and
// destinations (index.js), `ui.open` the folds left open.
export function connectionCards(conn, onReload, bgp, data, ui) {
  return [
    headCard(conn, onReload, bgp, data),
    h('div', { className: 'row g-3 ipsec-phases' },
      [ikeCard(conn, ui), ...conn.children.map(c => tunnelCard(conn, c, onReload, ui))].map(card => h('div', { className: 'col-xxl-6' }, card))),
  ];
}
