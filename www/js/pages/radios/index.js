// The Wi-Fi radios page (route #radios): the radios as hardware and the wireless networks on them, to read and to change. Top to bottom: stat cards (radios up, clients, mesh
// peers, issues, the busiest channel), a banner with what needs attention and Tabler's settings layout (core/sections.js): the table of every access point, client network and
// mesh point (table.js) and one section per radio (section.js: the key figures, the channel utilization, the allowed channels, its networks and its hardware) are listed on the left
// and the one picked is shown on the right. A network (its row or cogwheel) and a radio (the Settings button of its card) open their settings in the side panel
// (core/drawer.js): the radio's channel picker and options, or the network's options in tabs, with what the interface is doing now in its Status tab (the forms are wifi/editors.js).
// The objects edited here are the ones the Devices and Interfaces board shows; the connected clients are on its Connected devices tab. Data comes from the flab.radio plugin:
// `status` for the radios, `config` for the editable wireless configuration (which leaves out every secret), and from flab.mesh for the peers, paths and parameters of the
// mesh points; counters (airtime, bytes) are turned into rates here, so what is shown follows channel changes, DFS events and interfaces coming and going. The draft and Save
// are the editor of wifi/editor.js: the pending edits are in the bell of the top row.
import { ubus, optional } from '../../core/ubus.js';
import { pauseControl } from '../../core/controls.js';
import { note } from '../../core/forms.js';
import { healthBanner, muted, statCard, statCards } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { createSections } from '../../core/sections.js';
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { focusedInput, restoreFocus } from '../../core/focus.js';
import { editor, hooks } from '../wifi/editor.js';
import { ifacePanel, radioForm, revealTab, MODE_BADGE } from '../wifi/editors.js';
import { editable } from '../wifi/channels.js';
import { channelPicker } from '../wifi/picker.js';
import { addIface, problems, readWifi } from '../wifi/model.js';
import { airtime, bandOf, findings, hardwareText, channelStrip, recordRadios, regulatoryNote } from './parts.js';
import { establishedPeers, findings as meshFindings, recordMesh } from './mesh.js';
import { radioBlurb, radioCard } from './section.js';
import { networkRows, networksTable } from './table.js';
import { liveOf } from './networks.js';
import { bindPower, settle, stopPower } from './power.js';

// The paused flag and the section on show live at module level so they survive the redraw on every poll. `panel` is what the side panel shows: a radio (`kind` 'radio', `id` its
// name) or a network (`kind` 'net', `id` its form id), with the drawer's handle.
const state = { paused: false };
const ui = { section: null };
const panel = { kind: null, id: null, handle: null };

// The page's redraw, handed over by view(), and the sections of the page on screen (for the review's Show buttons).
let rerender = () => {};
let layout = null;

// Stat cards, the totals no single section shows: radios up, clients on the access points, the mesh peers (when the router has a mesh point), the issues and the busiest channel.
function summary(radios, mesh, issues, clients) {
  const up = radios.filter(r => r.up).length;
  const busiest = radios.map(r => ({ r, busy: airtime(r).busyNow })).filter(x => x.busy != null).sort((a, b) => b.busy - a.busy)[0];
  const nodes = mesh?.nodes ?? [];
  const peers = nodes.flatMap(n => n.peers ?? []);
  const { established, weakest } = establishedPeers(peers);
  const worst = issues.some(f => f.level === 'bad') ? 'danger' : issues.length ? 'warning' : 'success';
  const affected = new Set(issues.map(f => f.radio)).size;
  return statCards(
    statCard('Radios up', `${up} / ${radios.length}`, radios.map(bandOf).join(' · '), { iconName: 'wifi', tone: up < radios.length ? 'warning' : 'success', valueClass: up < radios.length ? 'text-warning' : '' }),
    statCard('Clients', String(clients), 'on access points', { iconName: 'people' }),
    nodes.length ? statCard('Mesh peers', `${established} / ${peers.length}`, weakest != null ? t('weakest link {n} dBm', { n: weakest }) : 'no established link', { iconName: 'diagram-3', tone: established ? 'success' : 'warning' }) : null,
    statCard('Issues', String(issues.length), issues.length ? tn('across {n} radio', 'across {n} radios', affected) : 'nothing to report', { iconName: issues.length ? 'exclamation-triangle' : 'check-circle', tone: worst, valueClass: issues.length ? `text-${worst}` : '' }),
    statCard('Busiest channel', busiest ? `${Math.round(busiest.busy)} %` : '–', busiest ? t('{radio} · channel {channel}', { radio: busiest.r.name, channel: busiest.r.live?.channel ?? '?' }) : 'measuring…', { iconName: 'activity', tone: busiest?.busy >= 70 ? 'warning' : 'primary' }));
}

// The radios with their interfaces split into the access points and client networks (`interfaces`, which the key figures count) and the mesh points (`mesh`).
const withMesh = hw => (hw?.radios ?? []).map(r => ({ ...r, interfaces: r.interfaces.filter(i => i.mode !== 'mesh'), mesh: r.interfaces.filter(i => i.mode === 'mesh') }));

// Opens the panel of a radio or a network, or closes it when it is the open one.
function toggle(kind, id) {
  if (panel.kind === kind && panel.id === id) closePanel(); else openPanel(kind, id);
}

// Opens the panel of a radio or a network (nothing happens when it is open already).
function openPanel(kind, id) {
  if (panel.kind === kind && panel.id === id) return;
  panel.kind = kind;
  panel.id = id;
  rerender();
}

// Forgets what the panel shows, then closes it (forgetting first, so that its onClose does not redraw again).
function forgetPanel() {
  const handle = panel.handle;
  panel.kind = panel.id = panel.handle = null;
  handle?.close();
}

// Closes the panel and redraws, so its card or row is unmarked.
function closePanel() {
  forgetPanel();
  rerender();
}

// What the panel shows now, as { title, subtitle, body, footer }, or null when what it showed is gone (a removed or discarded network, a radio whose settings are not available).
function panelContent(radios, rows, edit, ctx, reg) {
  if (panel.kind === 'radio') {
    const r = radios.find(x => x.name === panel.id);
    if (!r || !edit.wifi.editable) return null;
    const channels = h('div', {}, edit.canEdit && editable(r) ? channelPicker(r, edit) : channelStrip(r), regulatoryNote(reg));
    return { title: `${r.name} · ${bandOf(r)}`, subtitle: hardwareText(r), body: radioForm(r.name, edit, channels), footer: [] };
  }
  const row = rows.find(x => x.id === panel.id);
  if (!row) return null;
  const live = liveOf(row.i, ctx, () => edit.redraw());
  const bands = row.radios.map(name => radios.find(x => x.name === name)).filter(Boolean).map(bandOf);
  const subtitle = [t(MODE_BADGE[row.mode] ?? row.mode), row.mlo ? 'MLO' : null, row.radios.join(' + '), bands.join(' + ') || null].filter(Boolean).join(' · ');
  if (!edit.wifi.editable) return { title: row.title, subtitle, body: live?.body ?? muted('Nothing is known about this network.'), footer: [] };
  return { title: row.title, subtitle, ...ifacePanel(row.i, edit, live) };
}

// Shows the open radio or network in the side panel: opens it, or rebuilds the content of the open one keeping the focus. What vanished closes it.
function syncPanel(radios, rows, edit, ctx, reg) {
  const content = panel.kind ? panelContent(radios, rows, edit, ctx, reg) : null;
  if (!content) {
    forgetPanel();
    return;
  }
  const before = panel.handle?.isOpen() ? focusedInput(panel.handle, edit.inputs) : null;
  if (panel.handle?.isOpen()) {
    panel.handle.setTitle(content.title, content.subtitle);
    panel.handle.setBody(content.body);
    panel.handle.setFooter(content.footer);
  } else {
    const handle = openDrawer({
      title: content.title, subtitle: content.subtitle, icon: icon(panel.kind === 'radio' ? 'broadcast' : 'wifi', 20), body: content.body, footer: content.footer,
      // Closing by any way (the button, Escape, a route change) forgets what was open and unmarks its card or row.
      onClose: () => { if (panel.handle === handle) { panel.kind = panel.id = panel.handle = null; rerender(); } },
    });
    panel.handle = handle;
  }
  if (before) restoreFocus(before, edit.inputs);
}

// The findings of the mesh points of a radio.
const radioMeshFindings = (r, ctx) => r.mesh.flatMap(m => (ctx.mesh.has(m.section) ? meshFindings(ctx.mesh.get(m.section)) : []));

// The Show button of the review: puts the section of a radio or a network on show and opens its panel.
hooks.jump = key => {
  const net = key.startsWith('if:');
  ui.section = net ? 'networks' : `radio-${key.split(':')[0]}`;
  layout?.show(ui.section);
  openPanel(net ? 'net' : 'radio', net ? key.split(':')[1] : key.split(':')[0]);
};

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,

  // The radio hardware, the wireless configuration and the mesh points are fetched together; all are optional, so the page says what is missing (flab.radio not
  // installed, or too old to report its configuration, which leaves the radios read only). The wired status is only asked for when a mesh point exists, for the
  // spanning-tree role of its port. Counters go to the rate trackers before rendering.
  load: async () => {
    const [hw, cfg, mesh] = await Promise.all([optional(ubus('flab.radio', 'status')), optional(ubus('flab.radio', 'config')), optional(ubus('flab.mesh', 'status'))]);
    const net = mesh?.nodes?.length ? await optional(ubus('flab.network', 'status')) : null;
    recordRadios(hw);
    if (mesh) recordMesh(mesh);
    return editor.withStaged({ hw, mesh, net, wifi: readWifi(hw, cfg, mesh) });
  },
  // No polling while a panel is open (the form would be rebuilt under the user's hands; Refresh reloads) or a control of a form holds the focus.
  isPaused: () => state.paused || panel.kind != null || editor.paused('.wf-panel'),
  teardown: stopPower,

  controls({ reload }) {
    bindPower(reload);
    return { nodes: [pauseControl(state), editor.attach(reload)] };
  },

  // Stat cards, the banner and the sections; the panel of the open radio or network is drawn last, because the forms register their controls in `edit.inputs` while they are
  // built and the errors are marked on them afterwards. The editors are read-only for a login that may not write, and absent when the plugin cannot report the configuration.
  view(data, rerender_) {
    rerender = rerender_;
    if (!data.hw?.radios?.length) return [note('info', 'The Wi-Fi plugin (flab.radio) is not available on this router, or it reports no radio.')];
    const canEdit = editor.begin(data.wifi, rerender_) && data.wifi.editable;
    const edit = { canEdit, wifi: data.wifi, draft: editor.state.draft, inputs: {}, sync: () => {}, touched: () => {}, redraw: () => editor.redraw() };
    edit.touched = editor.touched(edit);

    const radios = withMesh(data.hw);
    settle(radios);
    const ctx = { mesh: new Map((data.mesh?.nodes ?? []).map(n => [n.section, n])), net: data.net };
    const rows = networkRows(data.hw, edit, data.mesh);
    const actions = {
      redraw: () => edit.redraw(),
      open: id => toggle('net', id),
      add: (radio, mode, mlo) => { ui.section = 'networks'; panel.kind = 'net'; panel.id = addIface(data.wifi, edit.draft, radio, mode, mlo); edit.touched(); edit.redraw(); },
    };
    const radioActions = { redraw: actions.redraw, open: name => toggle('radio', name), openNet: actions.open };
    const infoOf = new Map(radios.map(r => [r.name, {
      findings: [...findings(r, data.hw.regdomain), ...radioMeshFindings(r, ctx)],
      networks: rows.filter(x => x.radios.includes(r.name)).length,
      clients: r.interfaces.reduce((n, i) => n + (i.clients ?? 0), 0),
      mlo: r.interfaces.filter(i => i.mlo && i.up).map(i => i.ssid ?? i.section),
    }]));
    const issues = radios.flatMap(r => infoOf.get(r.name).findings.filter(f => f.level !== 'info').map(f => ({ ...f, radio: r.name })));
    // A client of a multi-link network is on several radios but counted once.
    const interfaces = radios.flatMap(r => r.interfaces);
    const mloClients = new Map(interfaces.filter(i => i.mlo).map(i => [i.section, i.mlo.clients ?? 0]));
    const clients = interfaces.filter(i => !i.mlo).reduce((n, i) => n + (i.clients ?? 0), 0) + [...mloClients.values()].reduce((n, c) => n + c, 0);

    const items = [
      ...radios.map(r => ({ id: `radio-${r.name}`, title: `${r.name} · ${bandOf(r)}`, iconName: 'broadcast', blurb: radioBlurb(r, infoOf.get(r.name)), group: 'Radios' })),
      { id: 'networks', title: 'Wireless networks', iconName: 'wifi', blurb: `${tn('{n} network', '{n} networks', rows.length)} · ${tn('{n} client', '{n} clients', clients)}`, group: 'Networks' },
    ];
    layout = createSections({ prefix: 'rd', label: 'Wi-Fi sections', items, current: ui.section, onPick: id => { ui.section = id; } });
    layout.panelOf('networks', networksTable(rows, radios, edit, ctx, actions, panel.kind === 'net' ? panel.id : null));
    for (const r of radios) {
      layout.panelOf(`radio-${r.name}`, radioCard(r, infoOf.get(r.name), rows, data.hw.regdomain, {
        canConfigure: edit.wifi.editable, selected: panel.kind === 'radio' && panel.id === r.name, selectedNet: panel.kind === 'net' ? panel.id : null, actions: radioActions,
      }));
    }
    // Called after every edit: marks the controls that hold an error (in the open panel) and the sections that hold one, which are found in the draft because the controls of a
    // closed panel are not built.
    edit.sync = () => {
      editor.markErrors(edit.inputs, canEdit, revealTab);
      if (!data.wifi.editable) return;
      const errors = problems(data.wifi, edit.draft).errors;
      layout.setError('networks', errors.some(e => e.key.startsWith('if:')));
      for (const r of radios) layout.setError(`radio-${r.name}`, errors.some(e => e.key.startsWith(`${r.name}:`)));
    };

    const unreadable = !data.wifi.editable
      ? note('info', 'The Wi-Fi plugin on this router cannot report the wireless configuration (flab.radio config), so the radios and their networks cannot be changed here. Install the current flab-ui package and reload rpcd.') : null;
    const page = [
      summary(radios, data.mesh, issues, clients), ...editor.notes(data), unreadable,
      issues.length ? healthBanner(issues.map(f => ({ level: f.level, text: `${f.radio}: ${f.text}` }))) : null,
      h('div', { className: 'rd-form' }, layout.build()),
    ].filter(Boolean);
    syncPanel(radios, rows, edit, ctx, data.hw.regdomain);
    edit.sync();
    return page;
  },
};
