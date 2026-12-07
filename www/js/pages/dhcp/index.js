// DHCP page (route #dhcp): odhcpd, the router's DHCPv6 and router-advertisement server, and its DHCPv4 server when it
// is the main one (otherwise dnsmasq serves DHCPv4 and the page shows dnsmasq's leases). It shows the leases
// handed out right now, the static leases and the IPv6 prefixes announced, and edits the config
// behind them: the static leases, the network boot entries, every option of each interface pool (pools can be added and
// removed) and of the daemon, and the server DUID (the option tables are in
// schema.js, taken from the odhcpd source; validation, the change list and the UCI operations in model.js).
// The layout is Tabler's settings layout (core/sections.js): the clients, the advertised prefixes, the daemon, the network boot entries and the pools are
// listed on the left and the one picked is the panel on the right. The daemon's options are in its panel; a pool, a static lease and a boot entry are
// edited in a side panel (drawers.js), as the zones of the DNS resolver are.
//
// It reads through rpcd's `uci` object (the dhcp config), its `file` object (dnsmasq's lease file), the daemons' own `dhcp` ubus object
// and `flab.network config` (the globals section of the network config, without the secrets around it), and writes
// through core/uci.js applyChange(): stage, apply with the rollback countdown, read the config back, confirm.
// The controls and the review in the bell are shared with System settings (core/forms.js). The page redraws on every
// poll, so polling is suspended while there is something to lose: unsaved edits, a focused control, an open side panel or a save, or
// when Pause is pressed.
import { h } from '../../core/dom.js';
import { optional, ubus } from '../../core/ubus.js';
import { button, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { pauseControl, searchControl, selectControl } from '../../core/controls.js';
import { note } from '../../core/forms.js';
import { createEditor } from '../../core/editpage.js';
import { uci } from '../../core/uci.js';
import { globalsSection } from '../../core/netconfig.js';
import { announcedCard } from './prefixes.js';
import { daemonBody, daemonHead, poolBlurb, poolBody, poolHead } from './pools.js';
import { bootCard } from './boot6.js';
import { CLIENT_TYPES, clientsCard } from './clients.js';
import { openBootDrawer, openHostDrawer, openPoolDrawer } from './drawers.js';
import { CONFIG, addPool, changesOf, checkApplied, clientList, dhcpv4Server, dnsmasqLeaseFile, draftFrom, freeInterfaces, isDirty, newBoot, newHost, plan, poolList, problems, readDhcp } from './model.js';
import { GLOBAL_CONFIG } from './schema.js';

// The draft, the review in the bell, saving and discarding, shared with the other editing pages (core/editpage.js). The
// page writes two configs: the pools and static leases in dhcp, the server DUID in network. Only that one section of
// the network config is ever read, through `flab.network config` (the rest holds secrets, and the login may not `uci get` the
// network config), so the check after a save reads just what it needs.
const readGlobals = async () => globalsSection(await ubus('flab.network', 'config'));
const editor = createEditor({
  config: [CONFIG, GLOBAL_CONFIG],
  readBack: cfg => readDhcp(cfg),
  readAfter: async () => readDhcp(await uci.get(CONFIG), null, null, null, null, null, {}, await optional(readGlobals())),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(after, draft),
  // The Show button of an error or a change in the review: puts the section on show; an item's option opens in its side panel.
  jump: key => {
    const [kind, id, field] = key.split(':');
    if (kind === 'pool') { shown?.layout.jump(`pool-${id}`); if (field) shown?.ctx.openPool(id); return; }
    if (kind === 'host') { shown?.layout.jump('clients'); shown?.ctx.openHost(id); return; }
    if (kind === 'boot6') { shown?.layout.jump('boot'); shown?.ctx.openBoot(id); return; }
    shown?.layout.jump('daemon');
    shown?.ctx.inputs[key]?.focus?.();
  },
});
const { state } = editor;

// What survives the redraw on every poll: the section on show, the side panel that is open and the row it belongs to (`host:<key>`, `boot:<key>`), and the
// page on screen (for the review's Show buttons).
const ui = { section: null, drawer: null, active: null };
let shown = null;

// The filter of the clients list (text, interface and type). The controls survive redraws, and the state survives the page's
// polling.
const filter = { q: '', iface: 'all', type: 'all' };
let clientControls = null;
// The Pause button's flag (the editor's state is separate).
const live = { paused: false };

// Reads the config, the leases and announcements, the interfaces and the daemons' state, plus how many changes
// are already staged in this session (applying would commit those too, so the page warns about them). The ubus
// replies are optional: a stopped odhcpd has no `dhcp` object, and the page still shows and edits the config.
// dnsmasq's lease file is read only when dnsmasq is the DHCPv4 server.
async function load() {
  const [cfg, v4, v6, ra, dump, svc, dnsSvc, net] = await Promise.all([
    uci.get(CONFIG),
    optional(ubus('dhcp', 'ipv4leases')), optional(ubus('dhcp', 'ipv6leases')), optional(ubus('dhcp', 'ipv6ra')),
    optional(ubus('network.interface', 'dump')), optional(ubus('service', 'list', { name: 'odhcpd' })),
    optional(ubus('service', 'list', { name: 'dnsmasq' })),
    optional(readGlobals()),
  ]);
  const dns = { svc: dnsSvc, leases: null, now: Date.now() / 1000 };
  if (dhcpv4Server(cfg, dnsSvc) === 'dnsmasq') dns.leases = (await optional(ubus('file', 'read', { path: dnsmasqLeaseFile(cfg) })))?.data ?? null;
  return editor.withStaged(readDhcp(cfg, v4, v6, ra, dump, svc, dns, net));
}

//#region Pieces of the page

// The summary cards: the daemon, the two kinds of lease and the static leases.
function summary(data) {
  const running = data.daemonRunning;
  const static4 = data.leases4.filter(l => l.static).length;
  const static6 = data.leases6.filter(l => l.static).length;
  const prefixClients = data.leases6.filter(l => l.prefixes.length).length;
  const active = clientList(data, draftFrom(data)).filter(c => c.row && c.v4.length + c.v6.length > 0).length;
  const by = data.server === 'dnsmasq' ? ' · from dnsmasq' : '';
  return statCards(
    statCard('odhcpd', running == null ? 'Unknown' : running ? 'Running' : 'Stopped',
      data.server === 'odhcpd' ? 'the main DHCPv4 server' : data.server === 'dnsmasq' ? 'DHCPv6 and router advertisements; dnsmasq serves DHCPv4' : 'DHCPv4 is left to another server',
      { iconName: 'cpu', tone: running === false ? 'danger' : running ? 'success' : 'secondary', valueClass: running === false ? 'text-danger' : '' }),
    statCard('DHCPv4 leases', String(data.leases4.length), `${static4} static · ${data.leases4.length - static4} dynamic${by}`, { iconName: 'laptop' }),
    statCard('DHCPv6 leases', String(data.leases6.length), `${static6} static · ${data.leases6.length - static6} dynamic · ${prefixClients} with IA_PD`, { iconName: 'globe2' }),
    statCard('Static leases', String(data.hosts.length), `${active} with a lease now`, { iconName: 'pin-angle-fill' }));
}

//#endregion

export default {
  interval: 10000,
  // A redraw would take the focus away from a control, or rebuild the side panel under the user's hands.
  isPaused: () => live.paused || Boolean(ui.drawer?.isOpen()) || editor.paused('.dhcp-form'),

  load,

  controls({ rerender, reload }) {
    const iface = selectControl(filter, 'iface', rerender, 'Show the clients of one interface');
    iface.setOptions([['all', 'All interfaces']]);
    const type = selectControl(filter, 'type', rerender, 'Show static or dynamic leases');
    type.setOptions(CLIENT_TYPES);
    clientControls = { search: searchControl(filter, 'q', rerender, 'Filter clients…'), iface, type };
    return {
      nodes: [pauseControl(live), editor.attach(reload)],
      update(data) {
        const names = [...new Set([...data.pools.map(p => p.iface), ...clientList(data, state.draft ?? draftFrom(data)).map(c => c.iface).filter(Boolean)])].sort();
        clientControls.iface.setOptions([['all', 'All interfaces'], ...names.map(n => [n, n])]);
      },
    };
  },

  view(data, rerender) {
    const canEdit = editor.begin(data, rerender);
    const ctx = { data, draft: state.draft, canEdit, inputs: {}, active: ui.active, redraw: () => editor.redraw(), touched: () => {}, sync: () => {}, openPool: () => {}, openHost: () => {}, openBoot: () => {} };
    ctx.touched = editor.touched(ctx);

    let addedFromDrawer = false;
    const pendingStatic = (() => { try { return sessionStorage.getItem('flab-dhcp-new-static'); } catch { return null; } })();
    if (pendingStatic) {
      try {
        sessionStorage.removeItem('flab-dhcp-new-static');
        const req = JSON.parse(pendingStatic);
        if (canEdit && req) {
          const row = newHost(state.draft);
          row.values = { ...row.values, name: req.name ?? '', mac: req.mac ?? '', ip: req.ip ?? '' };
          ui.section = 'clients';
          addedFromDrawer = true;
        }
      } catch {}
    }

    const pools = poolList(data, state.draft);
    const clients = clientList(data, state.draft);
    const prefixes = data.ra.reduce((n, a) => n + a.prefixes.length, 0);
    const running = data.daemonRunning;
    const items = [
      { id: 'clients', title: 'Clients', iconName: 'laptop', blurb: `${clients.length} client${clients.length === 1 ? '' : 's'} · ${clients.filter(c => c.row && !c.row.removed).length} static`, group: 'Live' },
      { id: 'prefixes', title: 'Advertised prefixes', iconName: 'broadcast', blurb: `${prefixes} prefix${prefixes === 1 ? '' : 'es'}`, group: 'Live' },
      { id: 'daemon', title: 'odhcpd daemon', iconName: 'cpu', blurb: running == null ? 'state not available' : running ? 'running' : 'not running', group: 'Server' },
      { id: 'boot', title: 'Network boot', iconName: 'hdd-network', blurb: `${state.draft.boot6.filter(r => !r.removed).length} boot file${state.draft.boot6.filter(r => !r.removed).length === 1 ? '' : 's'}`, group: 'Server' },
      ...pools.map(p => ({ id: `pool-${p.section}`, title: `Pool ${p.iface}`, iconName: p.removed ? 'trash' : 'ethernet', blurb: poolBlurb(ctx, p), group: 'Pools' })),
    ];
    const free = freeInterfaces(data, state.draft);
    const add = button('Add pool', 'plus-lg', () => ctx.openPool(null), 'btn-outline-primary w-100', { disabled: !canEdit || !free.length, title: free.length ? 'Serve another interface' : 'Every interface already has a pool' });
    const layout = createSections({
      prefix: 'dhcp', label: 'DHCP sections', items, current: ui.section, onPick: id => { ui.section = id; },
      footer: h('div', { className: 'vstack gap-2' }, add, h('span', { className: 'text-secondary small' }, free.length
        ? 'A pool serves one interface: DHCPv4, DHCPv6 and router advertisements, each with its own options.'
        : 'Every interface already has a pool.')),
    });

    // Opens a side panel and marks the row it is about. `make(onClose)` opens the panel.
    const rowOf = mark => (mark ? document.getElementById(`dhcp-${mark.replace(':', '-')}`) : null);
    const openPanel = (mark, make) => {
      ui.drawer = make(() => {
        rowOf(mark)?.classList.remove('table-active');
        ui.drawer = null;
        ui.active = null;
      });
      ui.active = mark;
      rowOf(mark)?.classList.add('table-active');
    };
    // Opens the panel of a pool (null: a new one). Accepting it changes the draft; a new pool is shown as soon as it exists.
    ctx.openPool = section => {
      if (section == null ? !free.length : !pools.some(p => p.section === section && !p.removed)) return;
      openPanel(null, onClose => openPoolDrawer({
        data, getDraft: () => state.draft, canEdit, section, onClose,
        onSave: ({ iface, values }) => {
          if (section == null) { const created = addPool(data, state.draft, iface); state.draft.pools[created] = values; ui.section = `pool-${created}`; } else state.draft.pools[section] = values;
          ctx.touched();
          ctx.redraw();
        },
      }));
    };
    // Opens the panel of a static lease (null: a new one, starting from `prefill`).
    ctx.openHost = (rowKey, prefill = null) => {
      if (rowKey != null && !state.draft.hosts.some(r => r.key === rowKey && !r.removed)) return;
      openPanel(rowKey == null ? null : `host:${rowKey}`, onClose => openHostDrawer({
        data, getDraft: () => state.draft, canEdit, rowKey, prefill, onClose,
        onSave: values => {
          if (rowKey == null) { newHost(state.draft).values = values; ui.section = 'clients'; } else state.draft.hosts.find(r => r.key === rowKey).values = values;
          ctx.touched();
          ctx.redraw();
        },
      }));
    };
    // Opens the panel of a network boot entry (null: a new one).
    ctx.openBoot = rowKey => {
      if (rowKey != null && !state.draft.boot6.some(r => r.key === rowKey && !r.removed)) return;
      openPanel(rowKey == null ? null : `boot:${rowKey}`, onClose => openBootDrawer({
        data, getDraft: () => state.draft, canEdit, rowKey, onClose,
        onSave: values => {
          if (rowKey == null) { newBoot(state.draft).values = values; ui.section = 'boot'; } else state.draft.boot6.find(r => r.key === rowKey).values = values;
          ctx.touched();
          ctx.redraw();
        },
      }));
    };

    layout.panelOf('clients', clientsCard(ctx, filter, { controls: clientControls }));
    layout.panelOf('prefixes', announcedCard(data));
    layout.panel('daemon', daemonHead(ctx), daemonBody(ctx));
    layout.panelOf('boot', bootCard(ctx));
    for (const p of pools) layout.panel(`pool-${p.section}`, poolHead(ctx, p), poolBody(ctx, p));

    // Called after every edit: marks the controls of the daemon that hold an error, and the sections that hold one (an item's errors are found in the
    // draft, as its controls are in the side panel), and refreshes the banner.
    ctx.sync = () => {
      editor.markErrors(ctx.inputs, canEdit);
      layout.markErrors();
      const errors = problems(data, state.draft).errors;
      for (const p of pools) layout.setError(`pool-${p.section}`, errors.some(e => e.key.startsWith(`pool:${p.section}:`)));
      layout.setError('clients', errors.some(e => e.key.startsWith('host:')));
      layout.setError('boot', errors.some(e => e.key.startsWith('boot6:')));
    };
    shown = { layout, ctx };
    if (addedFromDrawer) queueMicrotask(() => { ctx.touched(); ctx.sync(); });

    const page = [
      summary(data),
      ...editor.notes(data),
      data.daemonRunning === false ? note('bad', data.server === 'dnsmasq'
        ? 'odhcpd is not running, so DHCPv6 and router advertisements are not served (DHCPv4 comes from dnsmasq). The configuration can still be edited.'
        : 'odhcpd is not running, so there are no leases and no clients are being served. The configuration can still be edited.') : null,
      data.leasesUnreadable ? note('bad', 'dnsmasq serves DHCPv4, but its lease file could not be read, so the DHCPv4 leases are not shown.') : null,
      h('div', { className: 'dhcp-form' }, layout.build()),
    ];
    ctx.sync();
    return page.filter(Boolean);
  },
};
