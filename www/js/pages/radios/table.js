// The wireless networks table of the Wi-Fi radios page: one row for every access point, client network and mesh point of every radio, to read at a glance (the
// name with its mode, the radio, how it is protected, whether it runs, who is connected and the traffic) and to open in the side panel with its Settings button. The rows come from
// the draft when the configuration is available (so an edit shows at once, a network added in the form is a row, a removed one is marked) and from the live status
// otherwise. An Add menu in the header adds a network on a radio.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, muted, rollbackBadge, SECURITY_KIND } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { latest } from '../../core/rates.js';
import { fmtLine } from '../../core/format.js';
import { MODE_BADGE } from '../wifi/editors.js';
import { encryptionLabel } from '../wifi/schema.js';
import { ifaceList, ifaceTitle, liveViews, mloRadios } from '../wifi/model.js';
import { bandColor, bandOf, tracker } from './parts.js';
import { liveOf } from './networks.js';
import { wpsControls } from './wps.js';

// The rows of the table, as [{ id, i, radio, radios, mlo, title, mode, security, open, state: [text, kind] }]: `radios` are the radios of the network (several for a
// multi-link one, `radio` the first). `i` is the entry the panel and `liveOf` take. With the
// configuration (`edit.wifi.editable`) they are the networks of the draft; without it the interfaces of the live status.
export function networkRows(hw, edit, mesh) {
  const order = new Map((hw?.radios ?? []).map((r, n) => [r.name, n]));
  let rows;
  if (edit?.wifi?.editable) {
    rows = ifaceList(edit.wifi, edit.draft).map(i => {
      const v = edit.draft.ifaces[i.id];
      const state = i.isNew ? ['new', 'info'] : i.removed ? ['to be removed', 'danger'] : v.disabled ? ['disabled', ''] : i.live ? (i.live.up ? ['running', 'success'] : ['not running', 'danger']) : ['unknown', ''];
      return { id: i.id, i, radio: v.radios[0] ?? i.device, radios: v.radios, mlo: Boolean(v.mlo), title: ifaceTitle(i, v), mode: i.mode, security: encryptionLabel(v.encryption || 'none'), open: !v.encryption || v.encryption === 'none', state };
    });
  } else {
    const views = liveViews(hw?.radios);
    rows = (hw?.radios ?? []).flatMap(r => (r.interfaces ?? []).map(iface => {
      // A multi-link network is one row, on the first of its radios.
      if (iface.mlo && iface.mlo.radios[0] !== r.name) return null;
      const live = iface.mlo ? views.get(iface.section) : iface;
      const i = { ...live, id: live.section ?? live.ifname, section: live.section, device: r.name, isNew: false, removed: false, live };
      const title = live.mode === 'mesh' ? mesh?.nodes?.find(n => n.section === live.section)?.mesh_id ?? live.section : live.ssid ?? live.section;
      return { id: i.id, i, radio: r.name, radios: live.mlo?.radios ?? [r.name], mlo: Boolean(live.mlo), title, mode: live.mode, security: live.security ?? 'unknown', open: live.security === 'Open/None',
        state: !live.enabled ? ['disabled', ''] : live.up ? ['running', 'success'] : ['not running', 'danger'] };
    })).filter(Boolean);
  }
  return rows.sort((a, b) => (order.get(a.radio) ?? 99) - (order.get(b.radio) ?? 99));
}

// The traffic of a running network now: the rates of its interface, from the page's rate tracker.
function trafficCell(row) {
  const ifname = row.i.live?.ifname;
  if (!ifname || !row.i.live?.up) return muted('–');
  const rx = latest(tracker.rates(`if:${ifname}`, 'rx')), tx = latest(tracker.rates(`if:${ifname}`, 'tx'));
  return h('span', { className: 'text-nowrap' }, icon('arrow-down', 12), fmtLine(rx), ' ', icon('arrow-up', 12), fmtLine(tx));
}

// One row.
function row(r, radioOf, ctx, actions, selected) {
  const live = liveOf(r.i, ctx, actions.redraw);
  const settingsLabel = t('Settings of {name}', { name: r.title });
  const settings = button('', 'gear', () => actions.open(r.id), `btn-icon ${selected ? 'btn-primary' : 'btn-ghost-secondary'} net-set-btn`,
    { title: settingsLabel, ariaLabel: settingsLabel, ariaExpanded: String(selected) });
  // The WPS push button of an access point that has one (a running access point with the option set, to a login that may use it).
  const wps = r.i.removed ? null : wpsControls(r.i.live ?? r.i, actions.redraw).button;
  const dim = r.i.removed ? ' opacity-50 text-decoration-line-through' : '';
  // The whole row opens the panel (on a phone the table scrolls and the button may be out of view); a click on a button inside it does its own thing.
  return h('tr', { id: `net-row-${r.id}`, className: selected ? 'table-active' : '', style: 'cursor: pointer', onclick: e => { if (!e.target.closest('button, a')) actions.open(r.id); } },
    h('td', { className: dim },
      h('div', {}, h('strong', {}, r.title)),
      h('div', { className: 'text-secondary small' }, t(MODE_BADGE[r.mode] ?? r.mode), ' · ', h('span', { className: 'font-monospace text-nowrap' }, r.i.live?.ifname ?? (r.i.isNew ? t('not saved yet') : r.i.section ?? '')))),
    h('td', {}, h('div', { className: 'd-flex flex-wrap gap-1' }, r.radios.map(name => {
      const radio = radioOf.get(name);
      return h('span', { className: `badge bg-${(radio && bandColor(radio)) ?? 'secondary'}-lt text-nowrap` }, radio ? `${name} · ${bandOf(radio)}` : name);
    }), r.mlo ? badge('MLO', 'info', t('Multi-link: one network over several radios at once')) : null)),
    h('td', {}, badge(r.security, r.open ? 'danger' : SECURITY_KIND(r.security))),
    h('td', {}, badge(r.state[0], r.state[1])),
    h('td', {}, live?.badges?.length ? h('div', { className: 'badge-list' }, live.badges) : null, h('div', { className: 'text-secondary small' }, trafficCell(r))),
    h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' }, wps, settings)));
}

// The Add menu of the card header: for every radio, the three kinds of network it can carry, and with `mlo` a multi-link access point over several of them.
function addMenu(radios, actions, canEdit, mlo) {
  const toggle = h('button', { type: 'button', className: 'btn btn-primary btn-sm dropdown-toggle', disabled: !canEdit, title: t('Add a network to a radio') }, icon('plus-lg', 16, 'me-1'), t('Add network'));
  toggle.setAttribute('data-bs-toggle', 'dropdown');
  const items = radios.flatMap(r => [
    h('h6', { className: 'dropdown-header' }, `${r.name} · ${bandOf(r)}`),
    ...[['ap', 'Access point', 'A network that clients join'], ['sta', 'Client network', 'This router joins another network, as a repeater or an uplink does'], ['mesh', 'Mesh point', 'This router joins the 802.11s mesh of the other nodes']]
      .map(([mode, label, title]) => h('button', { type: 'button', className: 'dropdown-item', title: t(title), onclick: () => actions.add(r.name, mode) }, t(label))),
  ]);
  if (mlo) {
    items.push(h('div', { className: 'dropdown-divider' }), h('h6', { className: 'dropdown-header' }, t('Several radios')),
      h('button', { type: 'button', className: 'dropdown-item', title: t('One network over several radios at once, for Wi-Fi 7 devices'), onclick: () => actions.add(null, 'ap', true) }, t('Multi-link (MLO) access point')));
  }
  return h('div', { className: 'dropdown' }, toggle, h('div', { className: 'dropdown-menu dropdown-menu-end' }, items));
}

// The card of the table. `radios` are the radios (for the band of each row and the Add menu), `ctx` is { mesh, net } for the live part of a row, `actions` is { open(id), add(radio, mode),
// redraw() } and `selectedId` the network whose panel is open.
export function networksTable(rows, radios, edit, ctx, actions, selectedId) {
  const radioOf = new Map(radios.map(r => [r.name, r]));
  const body = rows.length
    ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
      h('thead', {}, h('tr', {}, ['Network', 'Radio', 'Security', 'State', 'Activity', ''].map(col => h('th', {}, col ? t(col) : '')))),
      h('tbody', {}, rows.map(r => row(r, radioOf, ctx, actions, r.id === selectedId)))))
    : h('div', { className: 'card-body' }, muted('No access point, client network or mesh point is configured. Use Add network to create one.'));
  return h('div', { className: 'card rd-card' },
    cardHead({ iconName: 'wifi', title: 'Wireless networks', subtitle: tn('{n} network · click a row or its cogwheel to change one', '{n} networks · click a row or its cogwheel to change one', rows.length),
      end: [edit?.wifi?.editable ? rollbackBadge(30) : null, edit?.wifi?.editable ? addMenu(radios, actions, edit.canEdit, mloRadios(edit.wifi).length > 1) : null] }),
    body);
}
