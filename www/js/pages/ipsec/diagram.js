// SVG diagrams for the IPsec page:
// 1. connectionDiagram(conn): two-layer Control Plane (Phase 1 IKE SA) vs. Data Plane (Phase 2 Child SA / Tunnel)
//    between This router and Remote gateway, with the moving-dot-over-line animation on installed tunnels.
// 2. topologyDiagram(conns, open): hub-and-spoke VPN map embedded at the top of the All connections card, linking This router to
//    each remote gateway with live status, throughput/grade, and moving-dot animation on established links.

import { h, onActivate } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { badge, mono, trend } from '../../core/ui.js';
import { fmtBps, fmtBytes, fmtNum, fmtSpan } from '../../core/format.js';
import { connTitle, encName, hashName, keName, authName } from './names.js';
import { series, latest } from './rates.js';
import { alg as chip } from './parts.js';
import { openBgpPeer } from '../index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// An SVG element with attributes (null ones skipped) and children; strings become text nodes.
const svgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

// Whether the user asked the system for less motion (no moving packet dots then).
const prefersReducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

// Smooth GPU-composited packet dot traveling along `pathId`, optionally in reverse (Peer -> Router).
function packetDot(pathId, dur = 2.4, delay = 0, reverse = false) {
  const attrs = { dur: `${dur}s`, begin: `${delay.toFixed(2)}s`, repeatCount: 'indefinite' };
  if (reverse) { attrs.keyPoints = '1;0'; attrs.keyTimes = '0;1'; attrs.calcMode = 'linear'; }
  const motion = svgEl('animateMotion', attrs, svgEl('mpath', { href: `#${pathId}` }));
  return svgEl('circle', { class: 'ipsec-packet-dot', r: 2.5, fill: 'currentColor', opacity: 0.9 }, motion);
}

// One endpoint card of the connection diagram: icon, title, "host:port", IKE identity, optional NAT flag, optional details, and optional bottom-aligned footer.
function endpointNode(iconName, title, addr, id, { behindNat = false, extra = null, footer = null } = {}) {
  return h('div', { className: 'border rounded bg-surface-secondary p-3 text-center h-100 d-flex flex-column gap-1' },
    h('div', { className: 'my-auto d-flex flex-column gap-1' },
      h('span', { className: 'text-primary' }, icon(iconName, 28)),
      h('div', { className: 'fw-semibold' }, t(title)),
      h('div', { className: 'font-monospace small text-break' }, addr),
      id ? h('div', { className: 'text-secondary small text-break' }, `ID ${id}`) : null,
      behindNat ? h('div', { className: 'mt-1' }, badge('Behind NAT', 'warning', t('NAT was detected on this endpoint'))) : null,
      extra),
    footer);
}

// Phase 1 UDP transport + NAT-T summary for the diagram header of an established connection.
function p1Transport(ike) {
  const lp = ike.local_port ?? 500;
  const rp = ike.remote_port ?? 500;
  const ports = lp === rp ? `UDP/${lp}` : `UDP/${lp}→${rp}`;
  if (ike.nat) {
    const label = ike.nat_local && ike.nat_remote ? t('{ports} · NAT-T (both sides)', { ports })
      : ike.nat_local ? t('{ports} · NAT-T (local NAT)', { ports })
      : ike.nat_remote ? t('{ports} · NAT-T (remote NAT)', { ports })
      : t('{ports} · NAT-T', { ports });
    return badge(label, 'warning', t('A NAT device was detected between the peers'));
  }
  if (ike.floated) return badge(t('{ports} · NAT-T (no NAT)', { ports }), 'info', t('IKE moved to the NAT-T port without NAT detected'));
  return h('span', { className: 'text-secondary', title: t('Direct IKE over UDP without NAT traversal') }, t('{ports} · Direct (no NAT)', { ports }));
}

// The xfrm interfaces the child SAs are bound to, each once.
function uniqueIfaces(children) {
  const ifaces = new Map();
  for (const ch of children) {
    for (const sa of ch.sas) if (sa.iface) ifaces.set(sa.iface.name, sa.iface);
  }
  return [...ifaces.values()];
}

// Dynamic local interface metadata (never hardcoding xfrm/interface names).
function localIfaceInfo(children) {
  const ifaces = uniqueIfaces(children);
  if (!ifaces.length) {
    return children.some(c => c.sas.length)
      ? h('div', { className: 'text-secondary small mt-2 pt-2 border-top' }, t('No bound tunnel interface'))
      : null;
  }
  return h('div', { className: 'vstack gap-2 mt-2 pt-2 border-top text-start small' }, ifaces.map(ifc => {
    const meta = [ifc.mtu != null ? `MTU ${ifc.mtu}` : null, ifc.zone ? t('zone {zone}', { zone: ifc.zone }) : null, ifc.tunlink ? t('via {link}', { link: ifc.tunlink }) : null].filter(Boolean).join(' · ');
    return h('div', { className: 'vstack gap-1' },
      h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        mono(ifc.name),
        badge(ifc.up ? 'up' : 'down', ifc.up ? 'success' : 'danger')),
      (ifc.local || ifc.peer) ? h('div', { className: 'text-secondary text-break' }, mono(`${ifc.local ?? '–'} ⇄ ${ifc.peer ?? '–'}`)) : null,
      ifc.addrs6?.length ? h('div', { className: 'text-secondary text-break' },
        h('span', { className: 'me-1' }, t('IPv6 address:')),
        ifc.addrs6.map(a => h('div', {}, mono(`${a.addr}${a.prefix != null ? '/' + a.prefix : ''}${a.peer ? ' ⇄ ' + a.peer : ''}`)))) : null,
      meta ? h('div', { className: 'text-secondary' }, meta) : null);
  }));
}

// Overall interface traffic counters pinned to the bottom of the router box, aligned with the Child SA footer.
function localIfaceCounters(children) {
  const ifaces = uniqueIfaces(children);
  if (!ifaces.length) return null;
  return h('div', { className: 'vstack gap-1 pt-2 mt-2 border-top text-start small' }, ifaces.map(ifc => {
    const errs = (ifc.rx_errors ?? 0) + (ifc.tx_errors ?? 0);
    const drops = (ifc.rx_dropped ?? 0) + (ifc.tx_dropped ?? 0);
    return h('div', { className: 'vstack gap-1' },
      h('div', { className: 'd-flex flex-wrap justify-content-between gap-1 text-secondary' },
        h('span', {}, `↓ ${fmtBytes(ifc.rx_bytes)} (${fmtNum(ifc.rx_packets)} ${t('pkts')})`),
        h('span', {}, `↑ ${fmtBytes(ifc.tx_bytes)} (${fmtNum(ifc.tx_packets)} ${t('pkts')})`)),
      (errs || drops) ? h('div', { className: 'text-warning' },
        [errs ? t('errors {rx}/{tx}', { rx: fmtNum(ifc.rx_errors), tx: fmtNum(ifc.tx_errors) }) : null,
          drops ? t('dropped {rx}/{tx}', { rx: fmtNum(ifc.rx_dropped), tx: fmtNum(ifc.tx_dropped) }) : null].filter(Boolean).join(' · ')) : null);
  }));
}

// Remote traffic selectors and optional BGP session links rendered inside the remote gateway node.
function remoteSelectorsSummary(children, bgpPeers = []) {
  const active = children.filter(c => c.sas.length);
  if (!active.length && !bgpPeers.length) return null;
  return h('div', { className: 'vstack gap-2 mt-2 pt-2 border-top text-start small' },
    active.length ? h('div', { className: 'vstack gap-1' },
      h('div', { className: 'text-secondary fw-semibold' }, t('Remote networks')),
      active.map(c => h('div', { className: 'text-break' },
        active.length > 1 ? h('span', { className: 'text-secondary me-1' }, `${c.name}:`) : null,
        mono(c.remote_ts.join(', '))))) : null,
    bgpPeers.length ? h('div', { className: 'vstack gap-1' },
      h('div', { className: 'text-secondary fw-semibold' }, t('BGP over tunnel')),
      h('div', { className: 'badge-list' }, bgpPeers.map(p => {
        const up = p.state === 'Established';
        const imported = (p.channels ?? []).reduce((n, ch) => n + (ch.routes?.imported ?? 0), 0);
        const label = up ? `${p.name} · ${tn('{n} route', '{n} routes', imported)}` : `${p.name} · ${p.state ?? t('down')}`;
        return h('button', {
          type: 'button',
          className: `badge bg-${up ? 'success' : 'danger'}-lt text-${up ? 'success' : 'danger'} border-0 cursor-pointer`,
          title: t('Open BGP peer {name}', { name: p.name }),
          onclick: () => openBgpPeer(p.name),
        }, label);
      }))) : null);
}

// Tiny inline SVG line: bidi (Phase 1 control) or unidirectional left/right with moving packet dot (Phase 2 data).
function inlineLine({ dir = 'bidi', toneClass = 'text-primary', label = '', dashed = false, animate = false }) {
  const W = 180, H = 12, x1 = 6, x2 = W - 6, y = 6;
  const uid = `${dir}-${Math.random().toString(36).slice(2, 8)}`;
  const pathId = `ipsec-ln-${uid}`;
  const d = dir === 'left' ? `M${x2} ${y} L${x1} ${y}` : `M${x1} ${y} L${x2} ${y}`;
  const markerId = `ipsec-mk-${uid}`;

  return svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    style: 'width: 100%; height: 12px; display: block; overflow: visible',
    class: toneClass,
    role: 'img',
    'aria-label': label,
  },
  svgEl('defs', {},
    svgEl('marker', {
      id: markerId, viewBox: '0 0 10 10', refX: 8, refY: 5,
      markerWidth: 5, markerHeight: 5, orient: 'auto-start-reverse', class: toneClass,
    }, svgEl('path', { d: 'M0 1 L9 5 L0 9 z', fill: 'currentColor' }))),
  svgEl('path', {
    id: pathId,
    d,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.5,
    'stroke-dasharray': dashed ? '4 3' : null,
    'marker-start': dir === 'bidi' ? `url(#${markerId})` : null,
    'marker-end': `url(#${markerId})`,
  }),
  animate ? packetDot(pathId, 2.0, 0) : null,
  animate && dir === 'bidi' ? packetDot(pathId, 2.0, -1.0, true) : null);
}

// Two-layer connector between This router and Remote gateway:
// - Top box: Phase 1 · IKE SA (authenticated control channel) with solid bidirectional blue line & Phase 1 algos
// - Bottom box(es): Phase 2 · Tunnel (data plane) with directional inline arrows + moving dots, sparklines, algos & SA counters.
export function connectionDiagram(conn, bgpPeers = []) {
  const ike = conn.ike, cfg = conn.config;
  const up = conn.state === 'ESTABLISHED';
  const local = ike ? `${ike.local_host}:${ike.local_port}` : `${cfg.local_addrs[0] ?? '%any'}:${cfg.local_port ?? 500}`;
  const remote = ike ? `${ike.remote_host}:${ike.remote_port}` : `${cfg.remote_addrs[0] ?? '%any'}:${cfg.remote_port ?? 500}`;
  const partLvl = key => conn.rating.parts.find(p => p.key === key)?.level ?? '';
  // The configured ESP cipher, shown when no child SA is installed.
  const espCipher = conn.rating.parts.find(p => p.key === 'esp_enc')?.value;
  const authClass = (cfg.remote_auth[0] ?? cfg.local_auth[0])?.auth;
  const animate = !prefersReducedMotion();

  const p1Box = h('div', { className: 'border rounded bg-surface-secondary p-2 vstack gap-2 text-start' },
    h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2 small' },
      h('span', { className: 'fw-semibold text-body' }, t('Phase 1 · {version} control channel', { version: conn.version ?? 'IKE' })),
      up ? p1Transport(ike) : h('span', { className: 'text-secondary' }, t('Down'))),
    h('div', { className: 'd-flex align-items-center gap-2 small' },
      h('span', { className: `text-nowrap ${up ? 'text-primary' : 'text-danger'}` }, t(up ? 'Control IKE' : 'Control down')),
      h('div', { className: 'flex-fill' }, inlineLine({
        dir: 'bidi',
        toneClass: up ? 'text-primary' : 'text-danger',
        label: t(up ? 'Bidirectional IKE control traffic' : 'Control channel down'),
        dashed: !up,
      }))),
    up ? h('div', { className: 'badge-list' },
      chip(encName(ike.encr, ike.keysize), partLvl('ike_enc')),
      chip(hashName(ike.prf), partLvl('ike_prf')),
      chip(keName(ike.ke), partLvl('ike_ke')),
      chip(authName(authClass), partLvl('ike_auth'))) : null);

  const activeChildren = conn.children.filter(c => c.sas.length);
  const dirTrack = (dir, label, now, values, cls) => h('div', { className: 'rate vstack gap-1' },
    h('div', { className: 'd-flex align-items-center gap-2 small' },
      h('span', { className: `text-nowrap ${cls}` }, t(dir === 'right' ? 'Router → Peer' : 'Peer → Router')),
      h('div', { className: 'flex-fill' }, inlineLine({
        dir,
        toneClass: cls,
        label: t(dir === 'right' ? 'Outbound traffic from router to peer' : 'Inbound traffic from peer to router'),
        animate,
      })),
      h('span', { className: 'text-nowrap' }, h('b', {}, fmtBps(now)), h('span', { className: 'text-secondary' }, ` ${t(label)}`))),
    trend(values, { min: 0, label: t('Throughput {dir}', { dir: t(label) }), cls, height: '2rem' }));

  const p2Boxes = activeChildren.length
    ? activeChildren.map(child => {
      const csa = child.sas[0];
      const s = series(conn, child);
      const now = latest(s);
      const encap = csa.kernel?.inbound?.encap ?? csa.kernel?.outbound?.encap;
      const encapChip = encap
        ? chip(t('UDP-encap {sport}→{dport} (NAT-T)', { sport: encap.sport, dport: encap.dport }), 'info', t('ESP packets are encapsulated in UDP for NAT traversal'))
        : csa.encap
          ? chip(t('UDP-encap (NAT-T)'), 'info', t('ESP packets are encapsulated in UDP for NAT traversal'))
          : chip(t('Native ESP · proto 50'), '', t('Direct IP protocol 50 encapsulation without UDP/NAT-T overhead'));
      const pfsChip = csa.ke
        ? chip(`PFS · ${keName(csa.ke)}`, partLvl('esp_pfs'))
        : csa.ke_configured
          ? chip(t('PFS · {ke} (on rekey)', { ke: keName(csa.ke_configured) }), partLvl('esp_pfs'), t('Initial IKEv2 child SA created during IKE_AUTH; PFS key exchange runs on the first rekey'))
          : chip(t('No PFS'), 'weak');
      return h('div', { className: 'border rounded bg-surface-secondary p-2 vstack gap-2 text-start' },
        h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2 small' },
          h('span', { className: 'fw-semibold text-body' }, t('Phase 2 · {protocol} {mode} · {name}', { protocol: csa.protocol, mode: csa.mode, name: child.name })),
          csa.iface ? mono(csa.iface.name) : null),
        h('div', { className: 'badge-list' },
          chip(`ESP · ${encName(csa.encr, csa.keysize)}`, partLvl('esp_enc')),
          pfsChip,
          encapChip),
        dirTrack('right', 'out', now.tx, s.tx, 'text-green'),
        dirTrack('left', 'in', now.rx, s.rx, 'text-primary'),
        h('div', { className: 'd-flex flex-wrap justify-content-between gap-2 text-secondary small pt-1 border-top' },
          h('span', {}, `${t('Child SA (since rekey):')} ↑ ${fmtBytes(csa.bytes_out)} (${fmtNum(csa.packets_out)} ${t('pkts')}) · ↓ ${fmtBytes(csa.bytes_in)} (${fmtNum(csa.packets_in)} ${t('pkts')})`),
          h('span', {}, t('used {out} / {in} ago', { out: fmtSpan(csa.use_out), in: fmtSpan(csa.use_in) }))));
    })
    : [h('div', { className: 'border rounded bg-surface-secondary p-2 vstack gap-2 text-start' },
      h('div', { className: 'd-flex justify-content-between align-items-center small' },
        h('span', { className: 'fw-semibold text-body' }, t('Phase 2 · Data tunnel')),
        h('span', { className: 'text-danger' }, t(up ? 'Not installed' : 'Tunnel is not established'))),
      inlineLine({ dir: 'bidi', toneClass: 'text-danger', label: t('Tunnel is not established'), dashed: true }),
      espCipher ? h('div', { className: 'badge-list' }, chip(`ESP · ${encName(espCipher)}`, partLvl('esp_enc'))) : null)];

  return h('div', { className: 'row g-3 align-items-stretch' },
    h('div', { className: 'col-md-3' }, endpointNode('router', 'This router', local, ike?.local_id, {
      behindNat: Boolean(ike?.nat_local),
      extra: localIfaceInfo(conn.children),
      footer: localIfaceCounters(conn.children),
    })),
    h('div', { className: `vpn-link ${up ? 'up' : 'down'} col-md-6 vstack gap-2 justify-content-center` },
      p1Box,
      ...p2Boxes),
    h('div', { className: 'col-md-3' }, endpointNode('cloud', 'Remote gateway', remote, ike?.remote_id, {
      behindNat: Boolean(ike?.nat_remote),
      extra: remoteSelectorsSummary(conn.children, bgpPeers),
    })));
}

// Hub-and-spoke VPN topology SVG for the All connections overview: This router on the left,
// each connection's remote gateway on the right, with moving-dot animation on established links.
export function topologyDiagram(conns, open) {
  if (!conns.length) return null;

  const W = 760;
  const rowH = 68;
  const H = Math.max(168, conns.length * rowH + 32);
  const hubX = 112, hubY = H / 2;
  const hubW = 152, hubH = 64;
  const peerX = 626, peerW = 216, peerH = 48;
  const animate = !prefersReducedMotion();

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    style: 'width: 100%; max-width: 54rem; height: auto; display: block; margin: 0 auto',
    role: 'img',
    'aria-label': t('IPsec VPN topology map'),
  });

  const defs = svgEl('defs', {},
    ['success', 'danger'].map(tone =>
      svgEl('marker', {
        id: `ipsec-topo-${tone}`, viewBox: '0 0 10 10', refX: 8, refY: 5,
        markerWidth: 5.5, markerHeight: 5.5, orient: 'auto-start-reverse', class: `text-${tone}`,
      }, svgEl('path', { d: 'M0 1 L9 5 L0 9 z', fill: 'currentColor' }))));
  svg.append(defs);

  const edgesG = svgEl('g', {});
  const nodesG = svgEl('g', {});
  svg.append(edgesG, nodesG);

  const startX = hubX + hubW / 2;
  const endX = peerX - peerW / 2;
  const topY = (H - (conns.length - 1) * rowH) / 2;

  conns.forEach((conn, idx) => {
    const py = topY + idx * rowH;
    const up = conn.state === 'ESTABLISHED';
    const tone = up ? 'success' : 'danger';
    const pathId = `ipsec-topo-edge-${idx}`;
    const c1x = startX + (endX - startX) * 0.45;
    const c2x = startX + (endX - startX) * 0.55;
    const d = `M${startX} ${hubY.toFixed(1)} C${c1x.toFixed(1)} ${hubY.toFixed(1)}, ${c2x.toFixed(1)} ${py.toFixed(1)}, ${endX} ${py.toFixed(1)}`;

    const installed = conn.children.filter(c => c.sas.length).length;
    const linkText = up
      ? tn('{installed}/{total} tunnel up', '{installed}/{total} tunnels up', conn.children.length, { installed, total: conn.children.length })
      : t(conn.state);

    const go = () => open(conn);
    const edgeG = svgEl('g', { class: `text-${tone} cursor-pointer`, role: 'button', tabindex: 0 });
    edgeG.addEventListener('click', go);
    edgeG.addEventListener('keydown', onActivate(go));
    edgeG.append(
      svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': 14 }),
      svgEl('path', {
        id: pathId, d, fill: 'none', stroke: 'currentColor',
        'stroke-width': up ? 1.8 : 1.3,
        'stroke-dasharray': up ? null : '5 4',
        opacity: up ? 0.88 : 0.6,
        'marker-start': `url(#ipsec-topo-${tone})`,
        'marker-end': `url(#ipsec-topo-${tone})`,
      }));
    if (up && animate) {
      const phase = -(idx % 5) * 0.45;
      edgeG.append(packetDot(pathId, 2.6, phase), packetDot(pathId, 2.6, phase - 1.3, true));
    }

    // Pill label centered on the Bezier midpoint, plus a compact NAT-T / UDP/4500 pill when NAT-T is active.
    const mx = (startX + endX) / 2, my = (hubY + py) / 2;
    const nattTag = up && conn.ike?.nat
      ? `NAT-T · UDP/${conn.ike.local_port ?? 4500}`
      : up && conn.ike?.floated ? 'UDP/4500' : null;
    const pw = Math.max(76, linkText.length * 6.2 + 16);
    const pillY = nattTag ? my - 15 : my - 9;
    edgeG.append(
      svgEl('rect', { x: mx - pw / 2, y: pillY, width: pw, height: 18, rx: 4, style: 'fill: var(--tblr-bg-surface); stroke: currentColor', 'stroke-width': 1, 'stroke-dasharray': up ? null : '3 2' }),
      svgEl('text', { x: mx, y: pillY + 12.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 600, fill: 'currentColor' }, linkText));
    if (nattTag) {
      const nw = Math.max(58, nattTag.length * 5.8 + 12);
      const nTone = conn.ike.nat ? 'warning' : 'info';
      edgeG.append(
        svgEl('rect', { x: mx - nw / 2, y: pillY + 20, width: nw, height: 15, rx: 3.5, style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${nTone})`, 'stroke-width': 1 }),
        svgEl('text', { x: mx, y: pillY + 30.5, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 600, style: `fill: var(--tblr-${nTone})` }, nattTag));
    }
    edgesG.append(edgeG);

    const title = connTitle(conn);
    const nets = [...new Set(conn.children.flatMap(c => c.remote_ts))].join(', ');
    const peerSub = nets || (conn.ike ? `${conn.ike.remote_host}:${conn.ike.remote_port}` : (conn.config.remote_addrs[0] ?? '%any'));
    const peerG = svgEl('g', { class: 'cursor-pointer', role: 'button', tabindex: 0 });
    peerG.addEventListener('click', go);
    peerG.addEventListener('keydown', onActivate(go));
    peerG.append(
      svgEl('rect', {
        x: peerX - peerW / 2, y: py - peerH / 2, width: peerW, height: peerH, rx: 8,
        style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${up ? 'success' : 'danger'})`, 'stroke-width': 1.5,
      }),
      svgEl('text', { x: peerX, y: py - 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, style: 'fill: var(--tblr-body-color)' }, title.length > 26 ? `${title.slice(0, 25)}…` : title),
      svgEl('text', { x: peerX, y: py + 12, 'text-anchor': 'middle', 'font-size': 10.5, style: 'fill: var(--tblr-secondary-color)' }, peerSub.length > 30 ? `${peerSub.slice(0, 29)}…` : peerSub));
    nodesG.append(peerG);
  });

  // Hub node (This router)
  const upCount = conns.filter(c => c.state === 'ESTABLISHED').length;
  const nattCount = conns.filter(c => c.state === 'ESTABLISHED' && (c.ike?.nat || c.ike?.floated)).length;
  nodesG.append(
    svgEl('rect', {
      x: hubX - hubW / 2, y: hubY - hubH / 2, width: hubW, height: hubH, rx: 10,
      style: 'fill: var(--tblr-bg-surface); stroke: var(--tblr-primary)', 'stroke-width': 2,
    }),
    svgEl('text', { x: hubX, y: hubY - 5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, style: 'fill: var(--tblr-body-color)' }, t('This router')),
    svgEl('text', { x: hubX, y: hubY + 13, 'text-anchor': 'middle', 'font-size': 11, style: 'fill: var(--tblr-secondary-color)' }, t('{up} / {total} established', { up: upCount, total: conns.length })));

  return { svg, nattCount };
}
