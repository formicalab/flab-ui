// The cards of one WireGuard interface, which together are its section of the page: the interface card (its state, firewall zone, addresses, port,
// public key, MTU, and the buttons for its settings and for removing it) and the peers card (a table of the peers with the state of the last handshake, endpoint,
// allowed IPs and traffic, whose live rates are derived from successive byte counters; the buttons for adding a client or a site-to-site peer, and per row the
// cogwheel that opens the peer's settings). The options themselves are edited in the side panels of drawers.js.
// Also exports the findings (what looks wrong) and the rate recorder.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, datagrid, muted, mono, rollbackBadge, sortHead } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { copyValue } from '../../core/clipboard.js';
import { legend, note } from '../../core/forms.js';
import { createTracker, latest } from '../../core/rates.js';
import { fmtBytes, fmtLine, fmtSpan } from '../../core/format.js';
import { adminLinks, adminSentence, peerList, removeInterface, removePeer, restoreInterface, restorePeer, shortKey } from './model.js';
import { confirmDanger } from './edit.js';
import { openTool, toolboxAvailable } from '../index.js';

// Module-level so the rate history survives the redraw on every poll; a peer series is keyed by the
// interface and the peer's public key.
const tracker = createTracker();
// Tracker key of one peer of an interface.
const peerKey = (i, p) => `${i.name}/${p.public_key}`;

// An allowed IP that covers more than a single host (prefix shorter than /32 or /128): the peer is a whole
// network (a site), not one client.
const isNetwork = cidr => { const m = /\/(\d+)$/.exec(cidr); return m ? +m[1] < (cidr.includes(':') ? 128 : 32) : false; };
// What a peer is, from its allowed IPs: a full-tunnel gateway (a /0), a site (a network) or a client (hosts only).
const roleOf = p => p.allowed_ips.some(a => /\/0$/.test(a)) ? 'gateway' : p.allowed_ips.some(isNetwork) ? 'site' : 'client';
// [badge text, tooltip] for each peer role from roleOf().
const ROLE = {
  gateway: ['all traffic', 'A gateway: the peer is allowed to carry every address (0.0.0.0/0 or ::/0), so it is the way out to the internet'],
  site: ['site-to-site', 'A site-to-site link: a whole network behind the peer, another router, is in its Allowed IPs'],
  client: ['client', 'A single host, such as a phone or a laptop, with one address in the tunnel'],
};

// Feeds one poll into the tracker and drops peers that disappeared.
export function recordWireguard(data) {
  const seen = new Set();
  for (const i of data.interfaces) for (const p of i.peers) {
    seen.add(peerKey(i, p));
    tracker.record(peerKey(i, p), { rx: p.rx_bytes, tx: p.tx_bytes });
  }
  tracker.keep(seen);
}

// Latest rate of a peer's counter ('rx' or 'tx', bytes/s), or null before two samples exist.
export const rateNow = (i, p, dir) => latest(tracker.rates(peerKey(i, p), dir));

// What looks wrong on one interface, as { level, text }: disabled or down (returned alone), no firewall
// zone, peers not loaded / stale / never connected, and site peers whose routes are not installed.
// Disabled peers are skipped.
export function findings(i) {
  const out = [];
  if (!i.enabled) return [{ level: 'info', text: t('WireGuard interface {name} is disabled in the configuration.', { name: i.name }) }];
  if (!i.up) return [{ level: 'bad', text: t('WireGuard interface {name} is configured but not running.', { name: i.name }) }];
  if (!i.zone) out.push({ level: 'warn', text: t('{name} is in no firewall zone, so the default policies apply and its peers cannot reach the router or other networks.', { name: i.name }) });
  for (const p of i.peers) {
    const who = p.name ?? shortKey(p.public_key);
    if (!p.enabled) continue;
    if (p.state === 'down') out.push({ level: 'warn', text: t('Peer {who} is configured but not loaded in the kernel.', { who }) });
    else if (p.state === 'stale') out.push({ level: 'info', text: t('Peer {who}: last handshake {span} ago, so it is not connected right now.', { who, span: fmtSpan(p.handshake_age) }) });
    else if (p.state === 'never') out.push({ level: 'info', text: t('Peer {who} has not connected since {name} came up.', { who, name: i.name }) });
    if (roleOf(p) === 'site' && !p.route_allowed_ips) out.push({ level: 'warn', text: t('Peer {who} may carry {networks} but routes for them are not installed (route_allowed_ips is off).', { who, networks: p.allowed_ips.filter(isNetwork).join(', ') }) });
  }
  return out;
}

// Badge for a peer's state. WireGuard has no connection state: "connected" means a handshake happened
// within the last 3 minutes (the backend derives `state` from the handshake age).
const stateBadge = p => ({
  connected: badge('connected', 'success', 'A handshake happened in the last 3 minutes'),
  stale: badge('no recent handshake', 'warning', 'The last handshake is older than 3 minutes'),
  never: badge('never connected', '', 'No handshake since the interface came up'),
  down: badge('not loaded', 'danger', 'Configured, but the kernel does not have this peer'),
})[p.state];

// The words under an interface's name in the list on the left.
export function interfaceBlurb(item) {
  if (item.removed) return t('removed when saved');
  if (item.isNew) return t('new, not saved yet');
  const i = item.data;
  const state = !i.enabled ? t('disabled') : i.up ? t('up') : t('down');
  return `${state} · ${tn('{n} peer', '{n} peers', i.peers.length)}`;
}

//#region The interface card

// The header of the interface card: name and what it is, its state and firewall zone, and the buttons for its settings and for removing it (or taking the
// removal back). A new interface (`item.data` is null) is only a name and what the form holds.
function ifaceHead(ctx, item) {
  const i = item.data;
  const key = `if:${item.id}`;
  const name = item.name.trim() || t('New interface');
  if (item.removed) {
    return cardHead({ iconName: 'trash', tone: 'danger', title: name, subtitle: t('{name} and its peers are removed when you save', { name }),
      end: [badge('to be removed', 'danger'), button('Undo', 'arrow-counterclockwise', () => { restoreInterface(ctx.draft, item.id); ctx.touched(); ctx.redraw(); })] });
  }
  const settings = item.editable ? button('Settings', 'gear', () => ctx.openInterface(item.id), 'btn-outline-secondary', { title: t('Every option of the interface {name}', { name }) }) : null;
  const remove = item.editable ? button(item.isNew ? 'Discard' : 'Remove', 'trash', async () => {
    const you = item.data ? adminSentence(adminLinks(ctx.data), item.name) : null;
    if (you && !(await ctx.hold(() => confirmDanger({ title: t('Remove {name}?', { name: item.name }), paragraphs: [you, t('Removing {name} and its peers ends that connection once you save. If this page cannot reach the router afterwards, the router puts the old settings back by itself within 30 seconds.', { name: item.name })], confirmLabel: 'Remove interface' })))) return;
    removeInterface(ctx.draft, item.id);
    ctx.touched();
    ctx.redraw();
  }, 'btn-outline-secondary', { disabled: !ctx.canEdit, title: item.isNew ? 'Throw this interface away' : t('Remove {name} and its peers', { name }) }) : null;
  if (!i) return cardHead({ iconName: 'key', tone: 'info', title: name, subtitle: 'Not saved yet', end: [item.editable ? rollbackBadge(30) : null, badge('new', 'info', 'Not saved yet'), settings, remove] });
  const state = !i.enabled ? ['disabled', ''] : i.up ? ['up', 'success'] : ['down', 'danger'];
  const tone = !i.enabled ? 'secondary' : i.up ? 'success' : 'danger';
  const checkTunnel = i.up && toolboxAvailable() && i.peers.some(p => p.allowed_ips.some(a => /\/0$/.test(a)))
    ? button('Check tunnel', 'check-circle', () => openTool('check', '', { source: i.name }), 'btn-outline-secondary', { title: t('Run a connectivity check through {name} in the Toolbox', { name: i.name }) })
    : null;
  return cardHead({
    iconName: 'key', tone, title: i.name, subtitle: tn('{n} peer · {connected} connected', '{n} peers · {connected} connected', i.peers.length, { connected: i.peers.filter(p => p.state === 'connected').length }),
    end: [item.editable ? rollbackBadge(30) : null, badge(state[0], state[1]), i.zone ? badge(t('zone {zone}', { zone: i.zone }), 'info', 'Firewall zone of this interface') : badge('no firewall zone', 'warning'), checkTunnel, settings, remove],
  });
}

// The interface card: header, notes, then the live settings: addresses, listen port, public key (not secret; the private key never reaches the browser), MTU and
// firewall mark when set, and the totals.
function interfaceCard(ctx, item) {
  const i = item.data;
  const head = ifaceHead(ctx, item);
  if (item.removed) return h('div', { className: 'card wg-card' }, head);
  const editable = item.editable;
  const d = ctx.draft.interfaces[item.id];
  const notes = [
    !editable ? note('info', t('{name} is not in /etc/config/network (it was created at run time, for example with wg-quick), so it cannot be edited here.', { name: item.name })) : null,
    editable && i && i.enabled && !i.zone ? note('warn', t('{name} is in no firewall zone, so the default policies apply and its peers cannot reach the router or other networks. Assign it to a zone on the Firewall page. ', { name: item.name }), h('a', { href: '#firewall' }, t('Open the Firewall page'))) : null,
    item.isNew ? note('info', 'This interface is not saved yet. Review the changes in the bell at the top and save, and the router brings it up; then you can add clients. Put it in a firewall zone on the Firewall page afterwards.') : null,
  ].filter(Boolean);
  const body = i
    ? datagrid([
      ['Addresses', i.addresses.length ? h('div', {}, i.addresses.map(a => h('div', {}, copyValue(a)))) : muted('none')],
      ['Listen port', i.listen_port != null ? `UDP ${i.listen_port}` : muted('random')],
      ['Public key', i.public_key ? h('span', { className: 'wg-key', title: t('Share this with peers; it is not secret') }, copyValue(i.public_key)) : muted('not running')],
      ['MTU', i.mtu ?? '–'],
      i.fwmark && i.fwmark !== 'off' ? ['Firewall mark', mono(i.fwmark)] : null,
      i.rx_bytes != null ? ['Traffic since it came up', `↓ ${fmtBytes(i.rx_bytes)} · ↑ ${fmtBytes(i.tx_bytes)}`] : null,
    ])
    : datagrid([
      ['Addresses', d.values.addresses.some(a => a.trim()) ? h('div', {}, d.values.addresses.filter(a => a.trim()).map(a => h('div', {}, mono(a.trim())))) : muted('none yet')],
      ['Listen port', d.values.listen_port.trim() ? `UDP ${d.values.listen_port.trim()}` : muted('random')],
    ]);
  return h('div', { className: `card wg-card${item.isNew ? ' wg-new border-info' : ''}` },
    h('div', { className: `card-status-top ${!i ? 'bg-info' : !i.enabled ? 'bg-secondary' : i.up ? 'bg-success' : 'bg-danger'}` }),
    head,
    h('div', { className: 'card-body vstack gap-3' }, ...notes, body));
}

//#endregion

//#region The peers card

// The peer as the table shows it: the live view when the plugin has one, else (a peer added in the form) a view made from the draft.
function viewOf(ctx, item, pe) {
  if (pe.p) return pe.p;
  const v = ctx.draft.interfaces[item.id].peers[pe.id];
  const port = v.endpoint_port.trim();
  return {
    name: v.description.trim() || undefined, public_key: v.public_key.trim(),
    endpoint: v.endpoint_host.trim() ? `${v.endpoint_host.trim()}${port ? `:${port}` : ''}` : null,
    allowed_ips: v.allowed_ips.map(a => a.trim()).filter(Boolean), route_allowed_ips: v.route_allowed_ips,
    keepalive: Number(v.persistent_keepalive) || null, handshake_age: null, state: 'new', rx_bytes: null, tx_bytes: null, configured: false, enabled: !v.disabled,
  };
}

// Host or IP part of a WireGuard peer endpoint ("host:port" or "[ipv6]:port").
function endpointHost(ep) {
  if (!ep) return null;
  const m = /^\[([^\]]+)\]:\d+$/.exec(ep) ?? /^([^:]+):\d+$/.exec(ep);
  return m ? m[1] : ep;
}

// The cell with the buttons of a peer row: Ping (when the peer has an endpoint and the Toolbox is installed), the cogwheel (opens the side panel of the peer's
// options), remove (asks first when this is probably the administrator's own tunnel) and undo.
function peerActions(ctx, item, pe, p) {
  const epHost = !pe.removed && toolboxAvailable() ? endpointHost(p.endpoint) : null;
  const pingLabel = epHost ? t('Ping endpoint {host}', { host: epHost }) : '';
  const ping = epHost ? button('', 'activity', () => openTool('ping', epHost), 'btn-icon btn-ghost-secondary', { title: t('Ping endpoint {host} in the Toolbox', { host: epHost }), ariaLabel: pingLabel }) : null;
  if (!pe.editable) return h('td', { className: 'text-end' }, ping ? h('div', { className: 'btn-list flex-nowrap justify-content-end' }, ping) : null);
  const label = p.name ?? (shortKey(p.public_key) || t('this peer'));
  if (pe.removed) return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' },
    button('Undo', 'arrow-counterclockwise', () => { restorePeer(ctx.draft, item.id, pe.id); ctx.touched(); ctx.redraw(); })));
  const settingsLabel = t('Settings of peer {peer}', { peer: label });
  const settings = button('', 'gear', () => ctx.openPeer(item.id, pe.id), 'btn-icon btn-ghost-secondary', { title: settingsLabel, ariaLabel: settingsLabel });
  const removeLabel = t('Remove peer {peer}', { peer: label });
  const remove = button('', 'x-lg', async () => {
    const you = pe.p ? adminSentence(adminLinks(ctx.data), item.name, pe.p) : null;
    if (you && !(await ctx.hold(() => confirmDanger({ title: t('Remove peer {peer}?', { peer: label }), paragraphs: [you, t('Removing this peer ends that connection once you save. If this page cannot reach the router afterwards, the router puts the old settings back by itself within 30 seconds.')], confirmLabel: 'Remove peer' })))) return;
    removePeer(ctx.draft, item.id, pe.id);
    ctx.touched();
    ctx.redraw();
  }, 'btn-icon btn-ghost-danger', { disabled: !ctx.canEdit, title: removeLabel, ariaLabel: removeLabel });
  return h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, ping, settings, remove));
}

// One peer row: identity and role, endpoint, allowed IPs (networks highlighted), handshake state and traffic, and the buttons. Disabled peers are dimmed;
// peers added with `wg set` are flagged as not in the configuration. A click on the row opens the peer's side panel.
function peerRow(ctx, item, pe) {
  const i = item.data;
  const p = viewOf(ctx, item, pe);
  const [roleText, roleTitle] = ROLE[roleOf(p)];
  const rx = i && pe.p ? rateNow(i, p, 'rx') : null, tx = i && pe.p ? rateNow(i, p, 'tx') : null;
  const mark = `peer:${item.id}:${pe.id}`;
  const tint = pe.removed ? 'table-danger' : pe.isNew ? 'table-info' : '';
  const open = e => { if (!e.target.closest('button, a')) ctx.openPeer(item.id, pe.id); };
  const click = pe.editable && !pe.removed ? { onclick: open, title: t('Open the settings of this peer') } : {};
  return h('tr', { id: `wg-${mark.replace(/[^A-Za-z0-9_-]/g, '-')}`, className: [p.enabled && !pe.removed ? '' : 'wg-off opacity-50', tint, ctx.active === mark ? 'table-active' : '', click.onclick ? 'cursor-pointer' : ''].filter(Boolean).join(' '), ...click },
    h('td', { style: 'min-width: 13rem' }, p.name ? h('strong', {}, p.name) : muted('unnamed'), ' ', badge(roleText, 'info', roleTitle),
      pe.isNew ? [' ', badge('new', 'info', 'Not saved yet')] : null, pe.removed ? [' ', badge('to be removed', 'danger')] : null,
      h('div', {}, p.public_key ? h('span', { className: 'small text-secondary', title: p.public_key }, copyValue(shortKey(p.public_key), p.public_key)) : h('span', { className: 'small text-secondary' }, t('no valid public key'))),
      pe.isNew || p.configured ? null : h('div', { className: 'text-secondary small' }, t('not in the configuration (added at run time)'))),
    h('td', { className: 'text-nowrap' }, p.endpoint ? copyValue(p.endpoint) : muted('none yet (roaming peer)'),
      p.keepalive ? h('div', { className: 'text-secondary small' }, t('keepalive {n}s', { n: p.keepalive })) : null),
    h('td', {}, h('div', { className: 'd-flex flex-wrap gap-2 align-items-center' }, p.allowed_ips.map(a => h('span', { className: isNetwork(a) ? 'fw-medium text-primary' : '' }, copyValue(a)))),
      p.allowed_ips.some(isNetwork) ? h('div', { className: 'text-secondary small mt-1' }, p.route_allowed_ips ? t('routes installed') : t('routes not installed')) : null),
    h('td', {}, pe.isNew ? muted('not saved yet') : [stateBadge(p),
      p.handshake_age != null ? h('div', { className: 'text-secondary small num' }, t('{span} ago', { span: fmtSpan(p.handshake_age) })) : null]),
    h('td', { className: 'text-end num text-nowrap' }, pe.isNew ? null : [h('div', {}, icon('arrow-down', 12), fmtLine(rx)), h('div', {}, icon('arrow-up', 12), fmtLine(tx))]),
    h('td', { className: 'text-end num text-nowrap' }, pe.isNew ? null : [h('div', {}, icon('arrow-down', 12), fmtBytes(p.rx_bytes ?? 0)), h('div', {}, icon('arrow-up', 12), fmtBytes(p.tx_bytes ?? 0))]),
    peerActions(ctx, item, pe, p));
}

// Persistent column sort for the WireGuard peers table.
const peerSort = { key: null, dir: 1 };

// The peers card: the buttons that add a client or a site-to-site peer, the legend and the table of the interface's peers.
function peersCard(ctx, item) {
  const i = item.data;
  const cols = [
    ['name', 'Peer', pe => (viewOf(ctx, item, pe).name ?? '').toLowerCase()],
    [null, 'Endpoint', null],
    [null, 'Allowed IPs', null],
    ['handshake', 'Handshake', pe => viewOf(ctx, item, pe).handshake_age ?? 1e12],
    ['rate', 'Traffic now', pe => (i && pe.p ? (rateNow(i, pe.p, 'rx') ?? 0) + (rateNow(i, pe.p, 'tx') ?? 0) : -1)],
    ['total', 'Total', pe => (pe.p ? (pe.p.rx_bytes ?? 0) + (pe.p.tx_bytes ?? 0) : -1)],
    [null, '', null],
  ];
  const rawPeers = peerList(item, ctx.draft);
  const activeCol = cols.find(([k]) => k && k === peerSort.key);
  const peers = activeCol
    ? [...rawPeers].sort((a, b) => {
      const x = activeCol[2](a), y = activeCol[2](b);
      return (x < y ? -1 : x > y ? 1 : 0) * peerSort.dir;
    })
    : rawPeers;
  const live = peers.filter(pe => !pe.removed).length;
  const canEdit = ctx.canEdit;
  const client = button('Add client', 'plus-lg', () => ctx.openClient(item), 'btn-outline-primary',
    item.isNew ? { disabled: true, title: 'Save the interface first: the client needs the interface\'s public key.' } : { disabled: !canEdit, title: 'Set up a phone, a laptop or another client: its keys are made here and its configuration is shown once, as a QR code and as text' });
  const site = button('Add site-to-site peer', 'plus-lg', () => ctx.openPeer(item.id, null, { route_allowed_ips: true }), 'btn-outline-secondary',
    { disabled: !canEdit, title: 'Connect another router, so that its network and yours can reach each other (a site-to-site link): you need its public key, its endpoint and the networks behind it. Routes for those networks are created.' });
  const head = cols.map(([key, label], n) => {
    const cls = n >= 4 && n <= 5 ? 'text-end' : '';
    if (!key) return h('th', { className: cls }, label ? t(label) : '');
    const active = peerSort.key === key;
    return sortHead(label, active ? peerSort.dir : 0, () => { peerSort.dir = active ? -peerSort.dir : (key === 'rate' || key === 'total' ? -1 : 1); peerSort.key = key; ctx.redraw(); }, { cls });
  });
  return h('div', { className: 'card wg-peers' },
    cardHead({ iconName: 'people', title: 'Peers', subtitle: tn('{n} peer on {name}', '{n} peers on {name}', live, { name: item.name.trim() || t('this interface') }), end: item.editable ? [client, site] : null }),
    peers.length ? legend(['The badge after a peer\'s name says what it is. client: a single host, such as a phone or a laptop. site-to-site: a whole network behind another router (make one with Add site-to-site peer). all traffic: a gateway that carries every address. A click on a row, or its cogwheel, opens the peer\'s settings.']) : null,
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover wg-table', style: 'min-width: 52rem' },
      h('thead', {}, h('tr', {}, head)),
      h('tbody', {}, peers.length ? peers.map(pe => peerRow(ctx, item, pe)) : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' },
        item.isNew ? t('No peers yet. Save the interface, then add a client; a site-to-site peer can be added now.') : t('No peers are configured on this interface. Add a client for a phone or a laptop, or a site-to-site peer for another router.')))))));
}

//#endregion

// The cards of an interface's section, one under the other: the interface and its peers (a removed interface is only its card, with Undo).
export function interfaceCards(ctx, item) {
  return item.removed ? [interfaceCard(ctx, item)] : [interfaceCard(ctx, item), peersCard(ctx, item)];
}
