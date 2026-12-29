// The Squid page's diagram: who can reach the proxy, the listening ports, the access rules in order and where allowed
// requests go. Dots move only on the paths of clients that are connected now.
import { t, tn } from '../../core/i18n.js';
import { svgEl } from '../../core/dom.js';
import { packets } from '../../core/packets.js';
import { formatAddress, parseAddress, parseCidr } from '../../core/ip.js';
import { evaluate, firewallVerdict, makeRequest, PROBE_HOST, sampleAddress, transparentPort } from './rules.js';

const trunc = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ''));

// The rows of "who can reach it": one per subnet of a zone that lets the port in, one per zone otherwise.
function reachRows(data, parsed, port) {
  const active = (data.active?.clients ?? []).map(c => parseAddress(c.ip)).filter(Boolean);
  return (data.zones ?? []).flatMap(zone => {
    const nets = (data.networks ?? []).filter(n => n.zone === zone.name);
    const open = zone.input === 'ACCEPT' || (data.rules ?? []).some(r => r.src === zone.name && r.target === 'ACCEPT' && r.dest_port.includes(String(port)));
    if (!open || !nets.length) {
      const fw = firewallVerdict(data, zone.name, null, port);
      return [{ label: zone.name, cidr: null, state: fw.target === 'ACCEPT' ? 'depends' : 'firewall', rule: fw.rule, active: false }];
    }
    return nets.map(n => {
      const net = parseCidr(`${n.address}/${n.prefix}`);
      const cidr = `${formatAddress(net.family, net.network)}/${net.prefix}`;
      const fw = firewallVerdict(data, zone.name, cidr, port);
      const verdict = fw.target === 'ACCEPT' ? evaluate(parsed, makeRequest(sampleAddress(cidr), `http://${PROBE_HOST}/`)).action : null;
      return {
        label: n.iface, cidr, rule: fw.rule,
        state: fw.target !== 'ACCEPT' ? 'firewall' : verdict === 'allow' ? 'allowed' : verdict === 'deny' ? 'denied' : 'depends',
        active: active.some(a => a.family === net.family && a.value >= net.network && a.value <= net.last),
      };
    });
  });
}

const STATE = {
  allowed: { tone: 'success', mark: '✓', text: () => t('allowed') },
  firewall: { tone: 'danger', mark: '✕', text: () => t('blocked by the firewall') },
  denied: { tone: 'danger', mark: '✕', text: () => t('denied by the access rules') },
  depends: { tone: 'secondary', mark: '?', text: () => t('depends on the address') },
};

const text = (x, y, content, { size = 10.5, weight = 400, anchor = 'start', fill = 'var(--tblr-body-color)' } = {}) =>
  svgEl('text', { x, y, 'font-size': size, 'font-weight': weight, 'text-anchor': anchor, style: `fill: ${fill}` }, content);
const muted = 'var(--tblr-secondary-color)';
const box = (x, y, w, h, tone, extra = {}) => svgEl('rect', { x, y, width: w, height: h, rx: 7, 'stroke-width': 1.4, style: `fill: var(--tblr-bg-surface); stroke: var(--tblr-${tone})`, ...extra });

// A group that opens a section of the page when clicked or chosen with the keyboard.
function clickable(label, onClick, ...children) {
  const g = svgEl('g', { role: 'button', tabindex: 0, 'aria-label': label, style: 'cursor: pointer' }, ...children);
  g.addEventListener('click', onClick);
  g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } });
  return g;
}

function link(svg, d, tone, { dashed = false, moving = false } = {}) {
  const g = svgEl('g', { class: `text-${tone}` },
    svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, opacity: dashed ? 0.45 : 0.6, 'stroke-dasharray': dashed ? '4 4' : null }));
  // One way only: clients go out through the proxy, nothing is published back in.
  if (moving) g.append(...packets(d));
  svg.append(g);
}

const curve = (x1, y1, x2, y2) => { const mx = (x1 + x2) / 2; return `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`; };

// What an ACL stands for, in a few words: its values, or what Squid's built-in ACL means.
function meaning(name, acls) {
  const acl = acls.get(name);
  if (!acl) {
    const builtin = {
      all: () => t('everyone'), localhost: () => t('the router itself'), to_localhost: () => t("the router's own services"),
      to_linklocal: () => t('link-local addresses'), manager: () => t('proxy statistics'),
    }[name];
    return builtin ? builtin() : name;
  }
  const values = acl.values.join(', ');
  if (acl.type === 'src') return t('from {values}', { values });
  if (acl.type === 'dst' || acl.type === 'dstdomain') return t('to {values}', { values });
  if (acl.type === 'port') return t('port {values}', { values });
  if (acl.type === 'method') return values;
  return `${acl.type} ${values}`;
}

// The second line of a rule: every condition must hold.
const explain = (rule, acls) => rule.terms
  .map(term => (term.not ? t('not {condition}', { condition: meaning(term.name, acls) }) : meaning(term.name, acls)))
  .join(` ${t('and')} `);

// `view`: { data, parsed, port, transparent, warn: Set of 'clients' | 'listener' | 'rules', jump(section) }.
export function proxyDiagram({ data, parsed, port, transparent, warn, jump }) {
  const rows = reachRows(data, parsed, port);
  const rules = parsed.rules;
  const running = Boolean(data.service?.running);
  const anyActive = running && (data.active?.total ?? 0) > 0;

  const ROW = 48, RULE = 36, TOP = 34;
  const W = 1060;
  const rulesX = 500, rulesW = 350, outX = 906;
  const height = Math.max(rows.length * ROW, rules.length * RULE + 34, 3 * ROW) + TOP + 8;
  const mid = TOP + (height - TOP - 8) / 2;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${height}`, role: 'img', 'aria-label': t('How the Squid proxy handles requests'),
    style: 'width: 100%; min-width: 50rem; max-width: 78rem; height: auto; display: block; margin: 0 auto',
  });

  const header = (x, label, at) => svg.append(text(x, 16, `${label.toUpperCase()}${at && warn.has(at) ? '  ⚠' : ''}`,
    { size: 10, weight: 600, fill: at && warn.has(at) ? 'var(--tblr-warning)' : muted }));
  header(8, t('Who can reach it'), 'clients');
  header(290, t('Squid listens on'), 'listener');
  header(rulesX, t('Access rules, in order'), 'rules');
  header(outX, t('Allowed requests'), null);

  // A transparent port that is only in the draft is not missing yet.
  const listeners = [{ port, label: t('proxy'), up: !running || (data.listening ?? []).includes(Number(port)) }];
  if (transparent) {
    const up = (data.listening ?? []).includes(transparent);
    const pending = !up && transparentPort(data.squid_conf) !== transparent;
    listeners.push({ port: transparent, label: pending ? t('after saving') : t('transparent (port 80)'), up: up || pending });
  }
  const lh = 44, lx = 290, lw = 160;
  const ly = i => mid - (listeners.length * (lh + 10) - 10) / 2 + i * (lh + 10);

  // Clients and the paths to the first listener
  const rowTop = TOP + (height - TOP - 8 - rows.length * ROW) / 2;
  rows.forEach((row, i) => {
    const y = rowTop + i * ROW + 4;
    const s = STATE[row.state];
    const sub = [row.cidr, s.text()].filter(Boolean).join(' · ');
    svg.append(clickable(t('{name}: {state}', { name: row.label, state: s.text() }), () => jump('access'),
      box(8, y, 240, ROW - 8, s.tone),
      text(18, y + 16, trunc(row.label, 24), { size: 11.5, weight: 700 }),
      text(18, y + 31, trunc(sub, 46), { size: 9.5, fill: muted }),
      text(236, y + 17, s.mark, { size: 13, weight: 700, anchor: 'end', fill: `var(--tblr-${s.tone})` }),
      svgEl('title', {}, row.rule ? `${sub} (${row.rule})` : sub)));
    const cy = y + (ROW - 8) / 2;
    if (row.state === 'allowed') {
      link(svg, curve(248, cy, lx, ly(0) + lh / 2), running ? 'success' : 'danger', { moving: row.active && running, dashed: !running });
      if (transparent) link(svg, curve(248, cy, lx, ly(1) + lh / 2), 'info', { moving: row.active && running });
    }
  });

  listeners.forEach((l, i) => {
    const y = ly(i);
    svg.append(clickable(t('Port {port}', { port: l.port }), () => jump('settings'),
      box(lx, y, lw, lh, !running || !l.up ? 'danger' : i ? 'info' : 'primary'),
      text(lx + lw / 2, y + 18, `:${l.port}`, { size: 13, weight: 700, anchor: 'middle' }),
      text(lx + lw / 2, y + 34, !running ? t('Stopped') : l.up ? l.label : t('not listening'), { size: 9.5, anchor: 'middle', fill: muted })));
    link(svg, curve(lx + lw, y + lh / 2, rulesX, mid), running ? 'primary' : 'danger', { moving: anyActive && i === 0, dashed: !running });
  });
  if (data.stats) {
    const requests = data.stats.reduce((n, c) => n + c.requests, 0);
    const hits = data.stats.reduce((n, c) => n + c.hits, 0);
    svg.append(text(lx + lw / 2, ly(listeners.length - 1) + lh + 18, tn('{n} request', '{n} requests', requests), { size: 10, anchor: 'middle', fill: muted }));
    if (requests) svg.append(text(lx + lw / 2, ly(listeners.length - 1) + lh + 32, t('{p}% from cache', { p: Math.round((hits / requests) * 100) }), { size: 10, anchor: 'middle', fill: muted }));
  }

  // The http_access lines as they are in the file, each with what its ACLs hold
  const rulesH = Math.max(rules.length, 1) * RULE + 8;
  const rulesY = mid - rulesH / 2;
  const list = clickable(t('Access rules, in order'), () => jump('access'), box(rulesX, rulesY, rulesW, rulesH, warn.has('rules') ? 'warning' : 'border-color'));
  if (!rules.length) list.append(text(rulesX + rulesW / 2, mid + 4, t('no rules: everything is denied'), { anchor: 'middle', fill: muted }));
  rules.forEach((rule, i) => {
    const y = rulesY + 4 + i * RULE;
    const tone = rule.action === 'allow' ? 'success' : 'danger';
    const meant = explain(rule, parsed.acls);
    list.append(
      text(rulesX + 12, y + 16, String(i + 1), { size: 10, fill: muted }),
      svgEl('rect', { x: rulesX + 26, y: y + 4, width: 46, height: 17, rx: 4, style: `fill: var(--tblr-${tone}); opacity: 0.14` }),
      text(rulesX + 49, y + 16, rule.action.toUpperCase(), { size: 9.5, weight: 700, anchor: 'middle', fill: `var(--tblr-${tone})` }),
      text(rulesX + 80, y + 16, trunc(rule.text, 40), { size: 11, weight: 600 }),
      text(rulesX + 80, y + 30, trunc(meant, 52), { size: 9.5, fill: muted }),
      // Hovering shows the whole directive and all the values.
      svgEl('rect', { x: rulesX, y, width: rulesW, height: RULE, fill: 'transparent' }, svgEl('title', {}, `http_access ${rule.action} ${rule.text}\n${meant}`)));
  });
  svg.append(list);

  // Outputs
  const outputs = [
    { title: 'HTTP', sub: parsed.cacheDir ? t('cached on disk and in memory') : t('cached in memory') },
    { title: 'HTTPS', sub: t('tunneled, not cached') },
  ];
  outputs.forEach((o, i) => {
    const y = mid - 52 + i * 60;
    svg.append(
      box(outX, y, 148, 44, 'success'),
      text(outX + 74, y + 18, `${o.title} → Internet`, { size: 11.5, weight: 700, anchor: 'middle' }),
      text(outX + 74, y + 33, trunc(o.sub, 30), { size: 9.5, anchor: 'middle', fill: muted }));
    link(svg, curve(rulesX + rulesW, mid, outX, y + 22), 'success', { moving: anyActive });
  });

  return svg;
}
