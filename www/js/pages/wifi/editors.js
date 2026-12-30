// The editors of the Wi-Fi radios page: the settings of a radio and its wireless networks (access points, client networks and mesh points), built from the
// option tables in schema.js through core/forms.js and edited in place in the page's draft (see model.js). Nothing is saved here: every edit
// goes through `edit.touched()`, which refreshes the review banner, and saving is the page's. The forms are shown in the side panel of the page (core/drawer.js), one Tabler tab per group of options.
//
// `edit` connects the editors to the page:
//   wifi       the model's data (readWifi)         draft     the form's draft
//   canEdit    whether the controls may be used     inputs    receives each control under its error key (see problems())
//   touched()  called after every edit              redraw()  redraws the page (after a change that adds or removes controls)
import { h } from '../../core/dom.js';
import { badge, button, muted, wifiStandardName, BAND_LABEL } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { fieldRow } from '../../core/forms.js';
import { ENCRYPTIONS, IFACE_FIELDS, IFACE_GROUPS, RADIO_FIELDS, RADIO_GROUPS } from './schema.js';
import { encryptionOffered, ifaceCtx, ifaceTitle, inRadioOrder, isShown, mloRadios, radioCtx, removeIface, restoreIface, setMlo } from './model.js';

//#region State and helpers

// The tab open in each form, kept across redraws: form id to tab key.
const tabState = new Map();

// The options whose value changes which other controls are shown or what a control offers, so changing one redraws the page.
const RADIO_REDRAWS = new Set(['htmode', 'disabled']);
const IFACE_REDRAWS = new Set(['encryption', 'ieee80211r', 'macfilter', 'eap_type', 'time_advertisement', 'mlo']);

// The controls in their columns of a row (a wide one, such as a text area or a list of check boxes, takes the whole row); `extra` is a node shown full width under them.
const columns = (controls, extra = null) => h('div', { className: 'row g-3' },
  controls.map(c => h('div', { className: c.classList.contains('wide') || c.classList.contains('set-check') ? 'col-12' : 'col-12 col-sm-6' }, c)), extra ? h('div', { className: 'col-12' }, extra) : null);

//#endregion

//#region Fields

// The 802.11 standard each htmode prefix stands for, for the words of the drop-down.
const STANDARD = { HT: '802.11n', VHT: '802.11ac', HE: '802.11ax', EHT: '802.11be' };

// An htmode in words: "HE80 · Wi-Fi 6 (802.11ax), 80 MHz".
function htmodeWords(mode, band) {
  const m = /^(HT|VHT|HE|EHT)(\d+)([+-]?)$/.exec(mode);
  if (m) return `${mode} · ${wifiStandardName(STANDARD[m[1]], band)}, ${m[2]} MHz${m[3] === '+' ? t(', second channel above') : m[3] === '-' ? t(', second channel below') : ''}`;
  return mode === 'NOHT' ? t('NOHT · no 802.11n or later') : mode;
}

// The field `f` of a radio with its drop-down options filled in from what the radio and the router reported: the modes the hardware
// lists (and, on 2.4 GHz, the explicit HT40+ and HT40-), the countries the driver knows. When the hardware reported nothing the
// field is a text box that the model checks.
function radioField(w, r, f) {
  if (f.dynamic === 'htmodes') {
    const modes = r.htmodes.modes;
    if (!modes.length) return { ...f, type: 'string', placeholder: 'for example HE80' };
    const options = [...modes, ...(r.band === '2g' && modes.includes('HT40') ? ['HT40+', 'HT40-'] : []), 'NOHT'];
    return { ...f, options, labels: Object.fromEntries(options.map(m => [m, htmodeWords(m, r.band)])) };
  }
  if (f.dynamic === 'countries') {
    if (!w.countries.length) return { ...f, type: 'string', placeholder: 'for example DE' };
    return { ...f, options: w.countries.map(c => c.code), labels: Object.fromEntries(w.countries.map(c => [c.code, `${c.code} · ${c.name}`])) };
  }
  return f;
}

// The field `f` of a wireless network with the encryption choices this router's hostapd can do, and the placeholder of a secret
// saying whether one is stored. A mesh point is encrypted with SAE or not at all, and its hints say what is special about a mesh.
function ifaceField(w, i, v, f) {
  if (f.dynamic === 'encryptions') {
    if (i.mode === 'mesh') {
      const offered = ENCRYPTIONS.filter(e => e.value === 'sae' || (e.value === v.encryption && e.value !== 'none'));
      return { ...f, options: offered.map(e => e.value), labels: Object.fromEntries(offered.map(e => [e.value, e.label])),
        hint: 'WPA3-Personal (SAE) encrypts the mesh and keeps out any node that does not know the password; it needs a wpad with mesh support (wpad-mesh-* or the full wpad). An open mesh lets any device that uses the same Mesh ID and channel join it.' };
    }
    const offered = ENCRYPTIONS.filter(e => e.value !== 'none' && (encryptionOffered(w, e.value) || e.value === v.encryption));
    return { ...f, options: offered.map(e => e.value), labels: Object.fromEntries(offered.map(e => [e.value, e.label])) };
  }
  if (i.mode === 'mesh' && f.key === 'network') return { ...f, hint: 'The network interfaces (usually a bridge) the mesh point is bridged into, so the mesh carries their traffic. Spanning tree does not see a mesh: a second path between the same nodes, such as a cable, loops.' };
  if (f.secret) return { ...f, placeholder: i.secrets[f.key] ? 'stored; leave empty to keep it' : 'not set' };
  return f;
}

// Connects the control of one field to the draft values, under the error key `id`. `write` stores a new value when it is more than
// an assignment.
function control(edit, f, id, values, off, redraws, write = v => { values[f.key] = v; }) {
  return fieldRow(f, {
    id,
    get: () => values[f.key],
    set: v => { write(v); if (redraws.has(f.key)) queueMicrotask(() => edit.redraw()); },
    disabled: !edit.canEdit || off,
    touched: edit.touched,
    redraw: edit.redraw,
    register: (el, index) => { if (index == null) edit.inputs[id] = el; else (edit.inputs[id] ??= [])[index] = el; },
  });
}

// The check boxes that choose which network interfaces a wireless network is attached to (a list field the generic controls do not
// cover). A network the config names that does not exist stays listed, marked, so it is not dropped by accident.
function networkControl(edit, f, id, values, off) {
  const list = values.network;
  const known = edit.wifi.networks;
  const names = [...known, ...list.filter(n => !known.includes(n))];
  const boxes = names.map(n => {
    const box = h('input', { className: 'form-check-input float-none m-0', type: 'checkbox', checked: list.includes(n), disabled: !edit.canEdit || off,
      onchange: e => {
        const at = list.indexOf(n);
        if (e.target.checked && at < 0) list.push(n);
        else if (!e.target.checked && at >= 0) list.splice(at, 1);
        edit.touched();
      } });
    return h('label', { className: 'form-check wf-net d-flex align-items-center gap-2 m-0 p-0' }, box, h('span', {}, n, known.includes(n) ? null : badge('not in the network config', 'warning')));
  });
  // The list sits in a box like a control, which turns red when the draft has an error on it.
  const row = h('div', { className: 'wf-nets form-control h-auto d-flex flex-wrap gap-2 gap-md-3' }, boxes.length ? boxes : muted('The router has no network interfaces.'));
  edit.inputs[id] = row;
  return h('div', { className: 'set-field wide' }, h('label', { className: 'form-label' }, t(f.label)), row, f.hint ? h('div', { className: 'text-secondary small set-hint' }, t(f.hint)) : null);
}

// The check boxes of the radios a multi-link (MLO) network spans: the Wi-Fi 7 radios of one chip can be picked. A client network
// only shows them.
function radiosControl(edit, i, id, v, off) {
  const possible = mloRadios(edit.wifi);
  const boxes = edit.wifi.radios.map(r => {
    const on = v.radios.includes(r.name);
    const box = h('input', { className: 'form-check-input float-none m-0', type: 'checkbox', checked: on, disabled: !edit.canEdit || off || i.mode !== 'ap' || (!on && !possible.includes(r.name)),
      onchange: e => {
        v.radios = inRadioOrder(edit.wifi, e.target.checked ? [...v.radios, r.name] : v.radios.filter(n => n !== r.name));
        edit.touched();
        edit.redraw();
      } });
    return h('label', { className: 'form-check wf-radio d-flex align-items-center gap-2 m-0 p-0' }, box, h('span', {}, `${r.name} · ${BAND_LABEL[r.band] ?? r.band ?? '?'}`));
  });
  const row = h('div', { className: 'wf-radios form-control h-auto d-flex flex-wrap gap-2 gap-md-3' }, boxes);
  edit.inputs[id] = row;
  return h('div', { className: 'set-field wide' }, h('label', { className: 'form-label' }, t('Radios')), row,
    h('div', { className: 'text-secondary small set-hint' }, t('The links of the network. 5 and 6 GHz carry the most; adding 2.4 GHz mainly adds range.')));
}

// The pane of one group of options: its legend and the controls; `extra` is a node shown full width under the controls.
const groupPane = (g, controls, extra) => h('div', { className: 'vstack gap-3' }, h('p', { className: 'text-secondary mb-0' }, t(g.legend)), columns(controls, extra));

// Tabs (Tabler nav-tabs) over panes [{ key, title, node }], the open one remembered under `id` so a redraw keeps it. A pane that holds a control with an error is opened
// by revealTab().
function tabbed(id, panes) {
  const links = new Map(), nodes = new Map();
  let current = panes.some(p => p.key === tabState.get(id)) ? tabState.get(id) : panes[0].key;
  const show = key => {
    current = key;
    tabState.set(id, key);
    for (const [k, link] of links) { link.classList.toggle('active', k === key); link.setAttribute('aria-selected', String(k === key)); nodes.get(k).hidden = k !== key; }
  };
  const nav = h('ul', { className: 'nav nav-tabs', role: 'tablist' }, panes.map(p => {
    const link = h('button', { type: 'button', className: 'nav-link', role: 'tab', onclick: () => show(p.key) }, t(p.title));
    links.set(p.key, link);
    return h('li', { className: 'nav-item', role: 'presentation' }, link);
  }));
  const body = panes.map(p => {
    const pane = h('div', { className: 'wf-pane pt-3', role: 'tabpanel' }, p.node);
    pane.reveal = () => show(p.key);
    nodes.set(p.key, pane);
    return pane;
  });
  show(current);
  return h('div', { className: 'wf-tabs' }, nav, body);
}

// Makes sure the control `el` can be seen: opens the tab that holds it. Passed to the editor's markErrors for a control that has an error.
export const revealTab = el => { for (let p = el.closest('.wf-pane'); p; p = p.parentElement?.closest('.wf-pane')) p.reveal?.(); };

//#endregion

//#region Radio settings

// The names of the tabs of a radio's groups.
const RADIO_TABS = { general: 'Channel', rates: 'Rates', advanced: 'Advanced' };

// The settings form of the radio of `name`, in tabs: the Channel tab holds whether the radio is on, its mode and width, country and power, and under them the channel
// (`channels` is the node the page built: the picker the draft is edited through, or a plain strip when the login may not write; the mode decides which channels fit),
// then the rates and the advanced options, one tab each, and under the tabs what the file identifies the radio by.
export function radioForm(name, edit, channels) {
  const w = edit.wifi;
  const r = w.radios.find(x => x.name === name);
  const d = edit.draft.radios[name];
  const ctx = radioCtx(r);
  const panes = RADIO_GROUPS.map(g => {
    const fields = RADIO_FIELDS.filter(f => f.group === g.id && isShown(f, d, ctx));
    return fields.length ? { key: g.id, title: RADIO_TABS[g.id] ?? g.title, node: groupPane(g, fields.map(f => control(edit, radioField(w, r, f), `${name}:${f.key}`, d, false, RADIO_REDRAWS)), g.id === 'general' ? channels : null) } : null;
  }).filter(Boolean);
  return h('div', { className: 'vstack gap-3 wf-panel' }, tabbed(`radio:${name}`, panes), identity(r));
}

// The read-only identification of a radio, as the file holds it (the driver type, the phy, the MAC address, the device path and the band, which are detected
// by themselves and should not be changed), or nothing when the file holds none of them.
function identity(r) {
  const rows = ['type', 'phy', 'radio', 'macaddr', 'path', 'band'].filter(k => r.values?.[k] != null && r.values[k] !== '').map(k => `${k} ${r.values[k]}`);
  return rows.length ? h('p', { className: 'text-secondary font-monospace mb-0' }, t('Identified by: {list}. These are detected by themselves and are not edited here.', { list: rows.join(' · ') })) : null;
}

//#endregion

//#region Wireless networks

// The words of the mode badge of a network.
export const MODE_BADGE = { ap: 'access point', sta: 'client', mesh: 'mesh' };

// The names of the tabs of a network's groups.
const IFACE_TABS = { basic: 'Settings', mesh: 'Mesh', enterprise: 'Enterprise', security: 'Security', clients: 'Clients', roaming: 'Roaming' };

// The settings form of one wireless network (`i`, an entry of ifaceList) for the side panel: its groups as tabs (Settings first, then Security, Clients and the
// others that apply), a Status tab with what the interface is doing now (`live`, { badges, body }), and in the footer the button that removes it (or takes the
// removal back). Returns { body, footer }.
export function ifacePanel(i, edit, live) {
  const w = edit.wifi;
  const v = edit.draft.ifaces[i.id];
  const ctx = ifaceCtx(w, i, v);
  const off = i.removed;
  const title = ifaceTitle(i, v);
  const panes = [];
  for (const g of IFACE_GROUPS) {
    const fields = IFACE_FIELDS.filter(f => f.group === g.id && isShown(f, v, ctx));
    if (!fields.length) continue;
    const controls = fields.map(f => {
      if (f.key === 'network') return networkControl(edit, ifaceField(w, i, v, f), `if:${i.id}:network`, v, off);
      const write = f.key === 'mlo' ? on => setMlo(w, v, on, i.radios?.[0]) : undefined;
      return control(edit, ifaceField(w, i, v, f), `if:${i.id}:${f.key}`, v, off, IFACE_REDRAWS, write);
    });
    if (g.id === 'basic' && v.mlo) {
      const at = fields.findIndex(f => f.key === 'mlo');
      controls.splice(at < 0 ? controls.length : at + 1, 0, radiosControl(edit, i, `if:${i.id}:radios`, v, off));
    }
    panes.push({ key: g.id, title: IFACE_TABS[g.id] ?? g.title, node: groupPane(g, controls) });
  }
  if (live?.body && !off) panes.push({ key: 'status', title: 'Status', node: live.body });
  const mesh = i.mode === 'mesh';
  const removedText = t('"{title}" is removed when you save.', { title });
  const sectionText = i.isNew ? t('Not saved yet. It is added as the section "{name}".', { name: i.name })
    : i.anonymous ? t('The wifi-iface section "{section}" (unnamed).', { section: i.section }) : t('The wifi-iface section "{section}".', { section: i.section });
  const removeLabel = i.isNew ? (mesh ? 'Discard mesh point' : 'Discard network') : (mesh ? 'Remove mesh point' : 'Remove network');
  const footer = off
    ? [muted(removedText), button('Undo', 'arrow-counterclockwise', () => { restoreIface(edit.draft, i.id); edit.touched(); edit.redraw(); })]
    : [muted(sectionText),
      button(removeLabel, 'trash', () => { removeIface(edit.draft, i.id); edit.touched(); edit.redraw(); }, 'btn-outline-secondary',
        { disabled: !edit.canEdit, title: mesh ? t('Remove the mesh point {title}', { title }) : t('Remove the network {title}', { title }) })];
  const form = h('div', { className: 'vstack gap-3 wf-panel' }, off ? muted(removedText) : tabbed(`if:${i.id}`, panes));
  if (off) form.classList.add('opacity-50');
  return { body: form, footer };
}

//#endregion
