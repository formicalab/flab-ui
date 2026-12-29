// The home network map of the Overview: the Internet, the router and what hangs off it (Ethernet, Wi-Fi, VPNs), with the
// live rate on every link. Dots move on a link while it carries traffic, the thicker the line the more; a box opens its page,
// the Internet box the Internet details below. Narrow screens get the same map stacked top to bottom.
import { svgEl } from '../../core/dom.js';
import { packets } from '../../core/packets.js';
import { fmtDur, fmtLine, truncate } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';

// Below this many bytes per second a direction is taken as idle (housekeeping chatter).
const IDLE = 5000;

const text = (x, y, content, { size = 11, weight = 400, anchor = 'middle', fill = 'var(--tblr-body-color)' } = {}) =>
  svgEl('text', { x, y, 'font-size': size, 'font-weight': weight, 'text-anchor': anchor, style: `fill: ${fill}` }, content);
const muted = 'var(--tblr-secondary-color)';

// A node box with its title and the `lines` below it; `open` makes it a link. `rate` adds the live rate of its link as the last line.
function node({ x, y, w, h: height }, tone, title, lines, open, rate = null) {
  const rows = [
    [title, { size: 13, weight: 700 }],
    ...lines.map(line => [line, { size: 10.5, fill: muted }]),
    ...(rate ? [[`↓ ${fmtLine(rate.down)}  ↑ ${fmtLine(rate.up)}`, { size: 10.5, weight: 600 }]] : []),
  ];
  // 17 units a line, the block centred in the box.
  const first = y + height / 2 - (rows.length - 1) * 8.5 + 4;
  const g = svgEl('g', {},
    svgEl('rect', { x, y, width: w, height, rx: 10, 'stroke-width': 1.6, style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${tone})` }),
    rows.map(([content, style], i) => text(x + w / 2, first + i * 17, content, style)));
  if (open) {
    Object.entries({ role: 'link', tabindex: 0, 'aria-label': `${title}: ${lines.join(', ')}`, style: 'cursor: pointer' }).forEach(([k, v]) => g.setAttribute(k, v));
    g.addEventListener('click', open);
    g.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
  }
  return g;
}

// Opens `page`, or null when the menu does not offer it.
const pageLink = page => (document.querySelector(`a[href="#${page}"]`) ? () => { location.hash = `#${page}`; } : null);

// A link drawn from the router's side of the traffic: `down` flows along the path, `up` against it (`back` is the reverse path).
function link(d, back, rate, tone) {
  const busy = rate ? rate.down + rate.up : 0;
  const width = 1.5 + Math.min(4.5, Math.max(0, Math.log10(busy / 1000 + 1)));
  const down = (rate?.down ?? 0) > IDLE, up = (rate?.up ?? 0) > IDLE;
  return svgEl('g', { class: `text-${busy > IDLE ? tone : 'secondary'}` },
    svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': width.toFixed(1), opacity: 0.35 }),
    down && up ? packets(d, { both: true }) : down ? packets(d) : up ? packets(back) : []);
}

const rateText = (x, y, rate) => (rate
  ? [text(x, y - 3, `↓ ${fmtLine(rate.down)}`, { size: 10.5, weight: 600 }), text(x, y + 11, `↑ ${fmtLine(rate.up)}`, { size: 10.5, fill: muted })]
  : []);

// `view`: { nodes, rates (mapRates), internet: { online, ipv4, ipv6, uplink: { name, proto, uptime } | null },
// router: { name, model, prefix: the delegated IPv6 prefix | null }, health: 'success' | 'warning' | 'danger', openInternet() }.
export function networkMap({ nodes, rates, internet, router, health, openInternet }, narrow) {
  const right = [
    nodes.ethernet && { key: 'ethernet', tone: 'primary', title: t('Ethernet'), sub: t('{n} of {total} ports linked', { n: nodes.ethernet.linked, total: nodes.ethernet.total }), page: 'network' },
    nodes.wifi && { key: 'wifi', tone: 'info', title: 'Wi-Fi', sub: nodes.wifi.clients == null ? t('wireless networks') : tn('{n} device', '{n} devices', nodes.wifi.clients), page: 'radios' },
    ...nodes.vpns.map(v => ({ key: v.key, tone: 'purple', title: v.label, sub: t('{n} of {total} tunnels up', { n: v.online, total: v.total }), page: v.key === 'xfrm' ? 'ipsec' : 'wireguard' })),
  ].filter(Boolean);

  const isOnline = internet.online;
  const addresses = [internet.ipv4, internet.ipv6].filter(Boolean);
  const { uplink } = internet;
  const inetLines = !isOnline ? [t('Offline')] : [
    ...(addresses.length ? addresses : [t('Online')]),
    uplink && [uplink.name, uplink.proto, uplink.uptime != null ? t('up {dur}', { dur: fmtDur(uplink.uptime) }) : null].filter(Boolean).join(' · '),
  ].filter(Boolean);
  const routerLines = [router.model, router.prefix && truncate(router.prefix, 32)].filter(Boolean);
  // A box fits its title and its lines, 17 units each.
  const heightOf = (lines, min) => Math.max(min, (lines.length + 1) * 17 + 12);

  const W = narrow ? 360 : 800;
  // Boxes on the right also show the rate of their link. The Internet box is the widest, to hold an IPv6 address.
  const BW = 180, RH = 60, GAP = 8;
  const IW = narrow ? 260 : 230, IH = heightOf(inetLines, 46), rtH = heightOf(routerLines, 46);
  const rows = Math.max(right.length, 1);
  const H = narrow ? IH + 56 + rtH + 20 + rows * (RH + GAP) : Math.max(rows * (RH + GAP), IH, rtH) + 8;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('Home network map'), class: 'fl-netmap',
    style: `width: 100%; max-width: ${narrow ? 22 : 50}rem; height: auto; display: block; margin: 0 auto`,
  });
  const inet = narrow ? { x: (W - IW) / 2, y: 4, w: IW, h: IH } : { x: 4, y: (H - IH) / 2, w: IW, h: IH };
  const rt = narrow ? { x: (W - BW) / 2, y: inet.y + IH + 56, w: BW, h: rtH } : { x: (W - BW) / 2, y: (H - rtH) / 2, w: BW, h: rtH };

  // Internet to router: download flows from the Internet.
  const wan = narrow
    ? [`M${W / 2} ${inet.y + IH} L${W / 2} ${rt.y}`, `M${W / 2} ${rt.y} L${W / 2} ${inet.y + IH}`]
    : [`M${inet.x + IW} ${H / 2} L${rt.x} ${H / 2}`, `M${rt.x} ${H / 2} L${inet.x + IW} ${H / 2}`];
  svg.append(link(...wan, rates.internet, 'success'));
  svg.append(...rateText(narrow ? W / 2 + 62 : (inet.x + IW + rt.x) / 2, narrow ? inet.y + IH + 28 : H / 2 - 24, rates.internet));

  right.forEach((n, i) => {
    let box, path, back;
    if (narrow) {
      box = { x: W - BW - 4, y: rt.y + rtH + 20 + i * (RH + GAP), w: BW, h: RH };
      const x = 30 + i * 14, y = box.y + RH / 2, y0 = rt.y + rtH / 2;
      path = `M${rt.x} ${y0} C${x} ${y0}, ${x} ${y}, ${box.x} ${y}`;
      back = `M${box.x} ${y} C${x} ${y}, ${x} ${y0}, ${rt.x} ${y0}`;
    } else {
      box = { x: W - BW - 4, y: (H - right.length * (RH + GAP) + GAP) / 2 + i * (RH + GAP), w: BW, h: RH };
      const x0 = rt.x + BW, y0 = H / 2, x1 = box.x, y1 = box.y + RH / 2, mx = (x0 + x1) / 2;
      path = `M${x0} ${y0} C${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`;
      back = `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y0}, ${x0} ${y0}`;
    }
    svg.append(link(path, back, rates[n.key], n.tone), node(box, n.tone, n.title, [n.sub], pageLink(n.page), rates[n.key]));
  });

  svg.append(
    node(inet, isOnline ? 'success' : 'danger', t('Internet'), inetLines, openInternet),
    node(rt, health, router.name, routerLines, null));
  return svg;
}
