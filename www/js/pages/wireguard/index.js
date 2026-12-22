// WireGuard page (route #wireguard): every WireGuard interface and its peers, from the flab.wireguard plugin (UCI network + `wg show`),
// and the editor of the configuration behind them: interface settings, peers, keys (generated in the browser), and the "add a client"
// helper. Interfaces and peers are rediscovered on every poll, so a new one appears without a reload.
// The layout is Tabler's settings layout (core/sections.js): the interfaces are listed on the left and the one picked is the panel on the right (its card
// and the card of its peers). The options of an interface or a peer are edited in a side panel (drawers.js), opened by the cogwheel of the card or of the peer's
// row; the panel of a new client is client.js.
//
// The config is read through the plugin, which leaves out the private and pre-shared keys: the browser never receives a secret, and the key
// fields are write-only (empty keeps the stored key). Writes go through core/uci.js applyChange(): stage, apply with the rollback
// countdown, read the config back through the plugin and check that what must run runs, confirm. The review of the changes is in the bell, shared with the
// other editing pages (core/forms.js, core/editpage.js). The page redraws on every poll, so polling is suspended while there is something to lose: unsaved
// edits, a focused control, an open side panel or a save.
import { h, sleep } from '../../core/dom.js';
import { emptyState, healthBanner, button, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { optional, ubus } from '../../core/ubus.js';
import { pauseControl } from '../../core/controls.js';
import { fmtLine, fmtSpan } from '../../core/format.js';
import { t } from '../../core/i18n.js';
import { note } from '../../core/forms.js';
import { createEditor } from '../../core/editpage.js';
import { interfaceBlurb, interfaceCards, findings, recordWireguard, rateNow } from './iface.js';
import { openInterfaceDrawer, openPeerDrawer } from './drawers.js';
import { openClientDrawer } from './client.js';
import { CONFIG, addInterface, addPeer, changesOf, checkApplied, draftFrom, ifaceList, isDirty, notRunning, plan, problems, readWireguard } from './model.js';

// The paused flag, and whether a confirmation dialog is open.
const state = { paused: false, holding: false };

// What survives the redraw on every poll: the section on show (and the name of its interface, since a new interface gets another id once it is saved), the side
// panel that is open and the peer row it belongs to (`peer:<interface id>:<peer id>`).
const ui = { section: null, name: null, drawer: null, active: null };
// The page on screen (for the review's Show buttons).
let shown = null;

// How many times, one second apart, the read-back after a save waits for what must run to run: netifd takes a moment to bring a
// tunnel up after the configuration is applied.
const SETTLE_TRIES = 8;

// Reads the status through the plugin.
const readStatus = async () => readWireguard(await ubus('flab.wireguard', 'status'));

// The draft, the review in the bell, saving and discarding, shared with the other editing pages (core/editpage.js). The check after a save
// reads the config through the plugin (which is also where the page gets its data), and gives a tunnel that is still starting a few
// seconds before it counts as failed, so that a configuration that really does not start is rolled back.
const editor = createEditor({
  config: CONFIG,
  readAfter: async () => {
    let after = await readStatus();
    for (let n = 1; n < SETTLE_TRIES && notRunning(editor.state.base, editor.state.draft, after).length; n++) {
      await sleep(1000);
      after = await readStatus();
    }
    return after;
  },
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(after, draft, base),
  // The Show button of an error or a change in the review: puts the interface on show; an option opens in its side panel.
  jump: key => {
    const [kind, id, peer] = key.split(':');
    if (!shown) return;
    shown.layout.jump(sectionId(id));
    if (kind === 'peer') shown.ctx.openPeer(id, peer);
    else if (peer) shown.ctx.openInterface(id);
  },
});

// The id of the section of an interface (`item.id`: its name, or `new1`... until it is saved).
const sectionId = id => `if-${id}`;

// Stat cards over the enabled peers of all interfaces; traffic is the sum of the live rx and tx rates.
function summary(list) {
  const peers = list.flatMap(i => i.peers.filter(p => p.enabled).map(p => ({ i, p })));
  const connected = peers.filter(({ p }) => p.state === 'connected');
  const ages = peers.map(({ p }) => p.handshake_age).filter(a => a != null);
  // Total live rate over all enabled peers in one direction (rx or tx).
  const sum = dir => peers.reduce((total, { i, p }) => total + (rateNow(i, p, dir) ?? 0), 0);
  const allUp = list.every(i => i.up || !i.enabled);
  return statCards(
    statCard('Interfaces up', `${list.filter(i => i.up).length} / ${list.length}`, list.map(i => i.name).join(', ') || 'none',
      { iconName: 'key', tone: allUp ? 'success' : 'warning', valueClass: allUp ? '' : 'text-warning' }),
    statCard('Peers connected', `${connected.length} / ${peers.length}`, 'handshake within 3 minutes',
      { iconName: 'people', tone: connected.length ? 'success' : peers.length ? 'warning' : 'secondary', valueClass: !connected.length && peers.length ? 'text-warning' : '' }),
    statCard('Latest handshake', ages.length ? t('{span} ago', { span: fmtSpan(Math.min(...ages)) }) : '–', ages.length ? 'most recent peer contact' : 'no peer has connected', { iconName: 'clock-history' }),
    statCard('Traffic now', fmtLine(sum('rx') + sum('tx')), `↓ ${fmtLine(sum('rx'))}  ↑ ${fmtLine(sum('tx'))}`, { iconName: 'activity' }));
}

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  // A redraw would take the focus away from a control, or rebuild the page under an open side panel.
  isPaused: () => state.paused || state.holding || Boolean(ui.drawer?.isOpen()) || editor.paused('.wg-form'),

  // Peer counters are fed to the rate tracker before rendering; the number of changes already staged in the session is added. A router
  // without the plugin gives a page with a note.
  load: async () => {
    const raw = await optional(ubus('flab.wireguard', 'status'));
    if (!raw) return { unavailable: true };
    const data = readWireguard(raw);
    recordWireguard(data);
    return editor.withStaged(data);
  },

  controls({ reload }) {
    return { nodes: [pauseControl(state), editor.attach(reload)] };
  },

  view(data, rerender) {
    if (data.unavailable) return [note('bad', 'The WireGuard plugin (flab.wireguard) is not available on the router, so this page cannot show or change anything. Install or reinstall the flab-ui package and reload rpcd.')];
    const canEdit = editor.begin(data, rerender);
    const draft = editor.state.draft;
    const ctx = { data, draft, canEdit, active: ui.active, redraw: () => editor.redraw(), touched: () => {}, sync: () => {}, openInterface: () => {}, openPeer: () => {}, openClient: () => {},
      // Runs a confirmation: the page does not poll under the dialog, which would replace the draft the answer is about.
      hold: async ask => { state.holding = true; try { return await ask(); } finally { state.holding = false; } } };
    ctx.touched = editor.touched(ctx);
    ctx.sync = () => editor.markErrors({}, canEdit);

    const items = ifaceList(data, draft);
    const list = data.interfaces;

    // Opens a side panel and marks the peer row it is about. `make(onClose)` opens the panel.
    const rowOf = mark => (mark ? document.getElementById(`wg-${mark.replace(/[^A-Za-z0-9_-]/g, '-')}`) : null);
    const openPanel = (mark, make) => {
      ui.drawer = make(() => {
        rowOf(mark)?.classList.remove('table-active');
        ui.drawer = null;
        ui.active = null;
      });
      ui.active = mark;
      rowOf(mark)?.classList.add('table-active');
    };
    // Opens the panel of an interface (null: a new one). Accepting it changes the draft; a new interface is shown as soon as it exists.
    ctx.openInterface = id => {
      if (id != null && !items.some(i => i.id === id && i.editable && !i.removed)) return;
      openPanel(null, onClose => openInterfaceDrawer({
        data, getDraft: () => editor.state.draft, canEdit, id, onClose,
        onSave: ({ name, values }) => {
          const d = editor.state.draft;
          if (id == null) {
            const made = addInterface(data, d);
            d.added.find(a => a.id === made).name = name;
            d.interfaces[made].values = values;
            ui.section = sectionId(made);
            ui.name = name;
          } else d.interfaces[id].values = values;
          ctx.touched();
          ctx.redraw();
        },
      }));
    };
    // Opens the panel of a peer of an interface (peer null: a new one, starting from `seed`).
    ctx.openPeer = (ifId, peer, seed) => {
      const item = items.find(i => i.id === ifId);
      if (!item?.editable || item.removed) return;
      openPanel(peer == null ? null : `peer:${ifId}:${peer}`, onClose => openPeerDrawer({
        data, getDraft: () => editor.state.draft, canEdit, ifId, peerId: peer, seed, onClose,
        onSave: values => {
          const d = editor.state.draft;
          if (peer == null) addPeer(d, ifId, values); else d.interfaces[ifId].peers[peer] = values;
          ctx.touched();
          ctx.redraw();
        },
      }));
    };
    // Opens the panel that sets up a client of an interface.
    ctx.openClient = item => openPanel(null, onClose => openClientDrawer(ctx, item, onClose));

    const add = button('Add WireGuard interface', 'plus-lg', () => ctx.openInterface(null), 'btn-outline-primary w-100', { disabled: !canEdit });
    const intro = 'A new interface gets a key made in this browser. Add its address and port, then peers, and save; put the interface in a firewall zone on the Firewall page afterwards.';

    let body;
    if (!items.length) {
      shown = null;
      body = emptyState('No WireGuard interface is configured. Add one, or add a network interface with protocol "wireguard".', button('Add WireGuard interface', 'plus-lg', () => ctx.openInterface(null), 'btn-primary', { disabled: !canEdit }));
    } else {
      const sections = items.map(item => ({
        id: sectionId(item.id), title: item.name.trim() || 'New interface', iconName: item.removed ? 'trash' : 'key', blurb: interfaceBlurb(item), group: 'Interfaces',
      }));
      // A new interface that was saved has a new id: its section is found by its name.
      const current = sections.some(s => s.id === ui.section) ? ui.section : sections.find(s => s.title === ui.name)?.id;
      const layout = createSections({
        prefix: 'wg', label: 'WireGuard interfaces', items: sections, current,
        onPick: id => { ui.section = id; ui.name = sections.find(s => s.id === id)?.title ?? null; },
        footer: h('div', { className: 'vstack gap-2' }, add, h('span', { className: 'text-secondary small' }, t(intro))),
      });
      for (const item of items) layout.panelOf(sectionId(item.id), interfaceCards(ctx, item));
      // Called after every edit: marks the interfaces that hold an error (their controls are in the side panel, so the draft is searched) and refreshes the banner.
      ctx.sync = () => {
        editor.markErrors({}, canEdit);
        const errors = problems(data, editor.state.draft).errors;
        for (const item of items) layout.setError(sectionId(item.id), errors.some(e => e.key.startsWith(`if:${item.id}:`) || e.key.startsWith(`peer:${item.id}:`)));
      };
      shown = { layout, ctx };
      body = layout.build();
    }

    const page = [
      list.length ? summary(list) : null,
      ...editor.notes(data),
      data.protoInstalled ? null : note('bad', 'The WireGuard protocol handler of netifd (the wireguard-tools package) is not installed on the router, so WireGuard interfaces cannot start. Install it (apk add wireguard-tools) before adding one.'),
      list.length ? healthBanner(list.flatMap(findings), 'All WireGuard interfaces and peers are healthy.') : null,
      h('div', { className: 'wg-form' }, body),
    ];
    ctx.sync();
    return page.filter(Boolean);
  },
};
