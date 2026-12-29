// The Access section of the Squid page: who may use the proxy, blocked sites, allowed ports, the standard protections,
// rules written by hand and a "would this be allowed?" tester.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, button, mono, muted } from '../../core/ui.js';
import { parseAddress, parseCidr } from '../../core/ip.js';
import { evaluate, firewallVerdict, makeRequest, parseConf, transparentPort, zoneOf } from './rules.js';
import {
  addProtection, addValues, blockedSites, cleanAddress, cleanDomain, cleanPorts, covered, customRules, lanNetworks, networkState,
  otherValues, portList, protections, removeValues, setBlockedSites, setNetwork, setPortList,
} from './policy.js';
import { wantedRedirects } from './model.js';
import { clientRows, confOf, editConf, live, portOf, subsection, table } from './shared.js';

export const PROTECTION_TEXT = {
  ports: ['Unsafe ports are refused', 'Unsafe ports are not refused.'],
  connect: ['HTTPS tunnels only go to HTTPS ports', 'HTTPS tunnels can reach any port.'],
  local: ["The router's own services are out of reach", "Clients can reach the router's own services on 127.0.0.1 through the proxy."],
  manager: ['Only the router reads the proxy statistics', 'Clients can read the proxy statistics.'],
  others: ['Everyone else is refused', 'Addresses that are not listed can use the proxy.'],
};

const toggle = (checked, disabled, label, onchange) => h('label', { className: 'form-check form-switch mb-0' },
  h('input', { className: 'form-check-input', type: 'checkbox', checked, disabled, ariaLabel: label, onchange: e => onchange(e.target.checked) }));

function networkRows(ctx) {
  const conf = confOf(ctx);
  return lanNetworks(ctx.data).map(n => {
    const st = networkState(conf, n.subnets);
    const fw = n.v4 ? firewallVerdict(ctx.data, n.zone, n.v4, portOf(ctx)) : firewallVerdict(ctx.data, n.zone, null, portOf(ctx));
    const v4On = n.v4 && networkState(conf, [n.v4]).state !== 'off';
    const note = st.state === 'wider' ? t('allowed by {entry}; change it in Advanced', { entry: st.by })
      : st.state === 'other' ? (st.rule == null ? t('allowed because no rule refuses it; change it in Advanced') : t('allowed by rule {n}; change it in Advanced', { n: st.rule + 1 }))
        : st.state === 'limited' ? t('allowed by rule {n} only under conditions; change it in Advanced', { n: st.rule + 1 })
          : st.state === 'partial' && v4On ? t('IPv6 is not allowed yet') : null;
    const locked = ['wider', 'other', 'limited'].includes(st.state);
    const blocked = fw.target !== 'ACCEPT';
    return h('tr', {},
      h('td', { className: 'fw-medium' }, n.iface),
      h('td', { className: 'font-monospace small' }, n.subnets.map(s => h('div', {}, s)),
        note ? h('div', { className: 'text-warning', style: 'font-family: var(--tblr-body-font-family)' }, note,
          st.state === 'partial' && ctx.canEdit ? [' ', h('button', { type: 'button', className: 'btn btn-sm btn-link p-0 align-baseline', onclick: () => editConf(ctx, c => addValues(c, st.missing)) }, t('Add'))] : null) : null),
      h('td', {}, blocked ? h('div', {}, badge(t('blocked'), 'danger'), ' ', h('a', { href: '#firewall', className: 'small', title: fw.rule ?? '' }, t('Firewall'))) : muted(t('open'))),
      h('td', { className: 'text-end' }, toggle(st.state === 'on' || locked || Boolean(v4On), !ctx.canEdit || !ctx.draft || locked,
        t('Allow {network}', { network: n.iface }), on => editConf(ctx, c => setNetwork(c, n.subnets, on)))));
  });
}

// A list of removable entries with a box that adds one.
function entryList(ctx, { key, entries, placeholder, addLabel, empty, parse, invalid, add, remove }) {
  const error = h('div', { className: 'text-danger small', hidden: true });
  const input = h('input', {
    className: 'form-control form-control-sm font-monospace', style: 'max-width: 18rem', placeholder, value: live.add[key], spellcheck: false,
    disabled: !ctx.canEdit || !ctx.draft, ariaLabel: addLabel,
    oninput: e => { live.add[key] = e.target.value; input.classList.remove('is-invalid'); error.hidden = true; },
    onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } },
  });
  const submit = () => {
    const value = parse(live.add[key]);
    const problem = value == null ? invalid : add(value);
    if (problem) {
      input.classList.add('is-invalid');
      error.textContent = problem;
      error.hidden = false;
      return;
    }
    live.add[key] = '';
    ctx.rerender();
  };
  return h('div', { className: 'vstack gap-2' },
    entries.length
      ? h('div', { className: 'd-flex flex-wrap gap-2' }, entries.map(v => h('span', { className: 'badge bg-secondary-lt d-inline-flex align-items-center gap-2 text-lowercase font-monospace' }, v,
        ctx.canEdit ? h('button', { type: 'button', className: 'btn-close', style: 'font-size: 0.6rem', ariaLabel: t('Remove {entry}', { entry: v }), onclick: () => remove(v) }) : null)))
      : h('div', { className: 'text-secondary small' }, empty),
    ctx.canEdit ? h('div', {}, h('div', { className: 'd-flex gap-2' }, input, button('Add', 'plus-lg', submit)), error) : null);
}

function portsInput(ctx, name, label) {
  const list = portList(confOf(ctx), name);
  if (!list.length) return null;
  const error = h('div', { className: 'text-danger small', hidden: true }, t('Ports are numbers or ranges such as 8000-8100.'));
  const input = h('input', {
    className: 'form-control form-control-sm font-monospace', value: list.join(', '), disabled: !ctx.canEdit || !ctx.draft, ariaLabel: label,
    onchange: e => {
      const ports = cleanPorts(e.target.value);
      if (!ports) { input.classList.add('is-invalid'); error.hidden = false; return; }
      if (ports.join() !== list.join()) editConf(ctx, c => setPortList(c, name, ports));
    },
  });
  return h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, label), input, error);
}

// The answer of the tester: what the firewall and then the access rules say about one client and URL.
function probeResult(ctx) {
  const { data } = ctx;
  const { client, url } = live.probe;
  if (!client.trim() || !url.trim()) return h('div', { className: 'text-secondary' }, t('Enter a client address and a URL.'));
  const req = makeRequest(client.trim(), url.trim());
  if (!req) return h('div', { className: 'text-danger' }, t('That is not an IP address and a URL.'));
  const conf = confOf(ctx);
  const parsed = parseConf(conf);
  const host = `${client.trim()}/${req.src.family === 4 ? 32 : 128}`;
  const transparent = transparentPort(conf);
  const redirected = transparent && req.port === 80 && req.method === 'GET'
    && wantedRedirects(data, conf).some(w => { const net = parseCidr(w.cidr); return net.family === req.src.family && req.src.value >= net.network && req.src.value <= net.last; });
  const zone = req.src.family === 4 ? zoneOf(data.networks, host) : null;
  const fw = zone ? firewallVerdict(data, zone.zone, host, portOf(ctx)) : null;
  const verdict = evaluate(parsed, req);
  const blocked = fw && fw.target !== 'ACCEPT' && !redirected;
  const rule = verdict.index == null ? null : parsed.rules[verdict.index];

  return h('div', { className: 'vstack gap-2' },
    redirected ? h('div', {}, t('Sent to Squid transparently, on port {port}.', { port: transparent })) : null,
    blocked
      ? h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' }, badge('DENY', 'danger'), t('Blocked by the firewall before it reaches Squid.'), fw.rule ? muted(fw.rule) : null)
      : h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' },
        badge(verdict.action === 'unknown' ? '?' : verdict.action.toUpperCase(), verdict.action === 'allow' ? 'success' : verdict.action === 'deny' ? 'danger' : 'warning'),
        h('span', {}, verdict.action === 'unknown' ? t('rule {n} uses a condition this page cannot evaluate', { n: verdict.index + 1 })
          : rule ? t('decided by rule {n}', { n: verdict.index + 1 }) : t('no rule matched, so Squid does the opposite of the last one')),
        rule ? mono(`http_access ${rule.action} ${rule.text}`) : null),
    !zone ? h('div', { className: 'text-secondary small' }, t('The firewall is checked for IPv4 addresses on the router’s networks only.')) : null,
    req.method === 'CONNECT' ? h('div', { className: 'text-secondary small' }, t('HTTPS is judged by host and port only; the path stays encrypted.')) : null,
    req.host !== 'localhost' && !parseAddress(req.host) ? h('div', { className: 'text-secondary small' }, t('Host names are not resolved here; they are taken to be public addresses.')) : null);
}

function tester(ctx) {
  const result = h('div', {}, probeResult(ctx));
  const field = (key, label, placeholder) => {
    const input = h('input', {
      className: 'form-control form-control-sm font-monospace', value: live.probe[key], placeholder, spellcheck: false, ariaLabel: label,
      oninput: e => { live.probe[key] = e.target.value; result.replaceChildren(probeResult(ctx)); },
    });
    return { input, node: h('div', { className: 'col-md-6' }, h('label', { className: 'form-label' }, label), input) };
  };
  const client = field('client', t('Client IP'), '192.168.1.10');
  client.input.setAttribute('list', 'squid-clients');
  return h('div', { className: 'vstack gap-2' },
    h('div', { className: 'row g-2' }, client.node, field('url', t('URL'), 'http://example.com/').node),
    h('datalist', { id: 'squid-clients' }, clientRows(ctx.data).map(c => h('option', { value: c.ip }, c.name))),
    result);
}

export function accessPanel(ctx) {
  const conf = confOf(ctx);
  const parsed = parseConf(conf);
  const subnets = lanNetworks(ctx.data).flatMap(n => n.subnets);
  const sites = blockedSites(conf);
  const custom = customRules(parsed);
  const transparent = transparentPort(conf);

  return h('div', { className: 'vstack gap-3 squid-form' },
    h('div', { className: 'vstack gap-2' }, h('div', { className: 'subheader mb-0' }, t('Who may use the proxy')),
      table([[t('Network')], [t('Addresses')], [t('Firewall')], [t('Allow'), 'text-end']], networkRows(ctx)),
      h('div', { className: 'subheader mb-0 mt-2' }, t('Other addresses')),
      entryList(ctx, {
        key: 'address', entries: otherValues(conf, subnets), placeholder: '10.8.0.0/24', addLabel: t('Address or network'), empty: t('None.'),
        parse: cleanAddress, invalid: t('Enter an IP address or a network such as 10.8.0.0/24.'),
        add: v => { editConf(ctx, c => addValues(c, [v])); return null; },
        remove: v => editConf(ctx, c => removeValues(c, x => x === v)),
      })),
    subsection(t('Blocked sites'),
      entryList(ctx, {
        key: 'site', entries: sites, placeholder: 'example.com', addLabel: t('Domain to block'), empty: t('No site is blocked.'),
        parse: cleanDomain, invalid: t('Enter a domain such as example.com.'),
        add: v => {
          if (covered(sites, v)) return t('{domain} is already blocked.', { domain: v });
          editConf(ctx, c => setBlockedSites(c, [...sites, v]));
          return null;
        },
        remove: v => editConf(ctx, c => setBlockedSites(c, sites.filter(x => x !== v))),
      }),
      h('div', { className: 'form-hint' }, transparent
        ? t('A blocked domain includes its subdomains. It applies to devices set up to use the proxy and to plain HTTP sent through it transparently; other HTTPS traffic is not blocked.')
        : t('A blocked domain includes its subdomains. It applies only to devices that use the proxy.'))),
    portList(conf, 'Safe_ports').length || portList(conf, 'SSL_ports').length
      ? subsection(t('Allowed ports'), h('div', { className: 'row g-2' }, portsInput(ctx, 'Safe_ports', t('Web ports')), portsInput(ctx, 'SSL_ports', t('HTTPS ports'))))
      : null,
    subsection(t('Protections'), h('ul', { className: 'list-unstyled vstack gap-1 mb-0' }, protections(conf).map(p => h('li', { className: 'd-flex align-items-center gap-2 flex-wrap' },
      badge(p.ok ? '✓' : p.ok === false ? '✕' : '?', p.ok ? 'success' : p.ok === false ? 'danger' : 'warning'),
      h('span', {}, t(PROTECTION_TEXT[p.key][0])),
      p.ok === false && ctx.canEdit ? button('Add', 'plus-lg', () => editConf(ctx, c => addProtection(c, p.key)), 'btn-outline-primary', { ariaLabel: t('Add: {protection}', { protection: t(PROTECTION_TEXT[p.key][0]) }) }) : null)))),
    subsection(t('Custom rules'), custom.length
      ? [table([['#'], [t('Action')], [t('Rule')]], custom.map(r => h('tr', {}, h('td', { className: 'text-secondary small' }, String(r.index + 1)),
        h('td', {}, badge(r.action.toUpperCase(), r.action === 'allow' ? 'success' : 'danger')), h('td', { className: 'font-monospace small' }, r.text)))),
      h('div', { className: 'form-hint' }, t('Written by hand in squid.conf and kept as they are. Change them in Advanced.'))]
      : h('div', { className: 'text-secondary small' }, t('None: the controls above describe every rule.'))),
    subsection(t('Would this be allowed?'), tester(ctx)));
}
