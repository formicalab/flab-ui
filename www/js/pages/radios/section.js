// The section of one radio on the Wi-Fi radios page: a card with what the radio is doing now (its findings, the key figures, the channel utilization, the channels it may
// use and the networks it carries) and a card with the radio as hardware. The radio's settings are edited in the side panel (core/drawer.js), opened by the Settings button
// in the card's header; a network of the list opens its own panel. Tinted in the color of the band (parts.js bandColor).
import { h } from '../../core/dom.js';
import { badge, button, cardHead, healthBanner, muted, rollbackBadge, SECURITY_KIND } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { airtimeBlock, bandColor, bandOf, channelStrip, hero, regulatoryNote, stateOf } from './parts.js';
import { hardwareInfo, hardwareSummary } from './hardware.js';
import { scanButton, spectrumSection } from './spectrum.js';
import { doingText, powerError, powerMenu } from './power.js';
import { MODE_BADGE } from '../wifi/editors.js';
import { clientsLink } from '../connected/index.js';

// The badge of the number of findings of a radio, in the color of the worst one; the tooltip lists them.
function problemBadge(list) {
  const issues = list.filter(f => f.level !== 'info');
  if (!issues.length) return null;
  return badge(`${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}`, issues.some(f => f.level === 'bad') ? 'danger' : 'warning', issues.map(f => f.text).join('\n'));
}

// The words under a radio's name in the list of sections: the channel, the width and the networks it carries.
export function radioBlurb(r, info) {
  const live = r.live ?? {};
  return [live.channel != null ? `channel ${live.channel}` : 'not running', live.width ? `${live.width} MHz` : null, `${info.networks} network${info.networks === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
}

// The header of the radio's card: its name and chip, its band and state, the power menu and the Settings button (a cogwheel; absent when the router cannot report the configuration).
function radioHead(r, info, canConfigure, selected, actions) {
  const doing = doingText(r.name);
  const state = doing ? [doing, 'warning'] : stateOf(r);
  const settings = canConfigure
    ? button('Settings', 'gear', () => actions.open(r.name), selected ? 'btn-primary rd-set-btn' : 'btn-outline-secondary rd-set-btn', { title: `Every setting of ${r.name}`, ariaExpanded: String(selected) })
    : null;
  return cardHead({
    iconName: 'broadcast', tone: bandColor(r) ?? 'secondary', title: r.name,
    subtitle: [bandOf(r), hardwareSummary(r) || r.phy].filter(Boolean).join(' · '),
    end: [canConfigure ? rollbackBadge(30) : null, badge(state[0], state[1]), powerError(r.name), problemBadge(info.findings), powerMenu(r, info, actions.redraw), scanButton(r, actions.redraw), settings],
  });
}

// One network of the list under the figures: the name and mode, how it is protected, whether it runs and who is connected; the row and the cogwheel open its panel.
function networkItem(row, radio, actions, selected) {
  const clients = row.i.live?.up && row.mode === 'ap' ? row.i.live.clients ?? 0 : null;
  const gear = button('', 'gear', () => actions.open(row.id), 'btn-icon btn-ghost-secondary net-set-btn', { title: `Settings of ${row.title}`, ariaLabel: `Settings of ${row.title}`, ariaExpanded: String(selected) });
  return h('div', { className: `list-group-item d-flex flex-wrap align-items-center gap-2 rd-net${selected ? ' active' : ''}`, id: `rd-net-${row.id}`, style: 'cursor: pointer',
    onclick: e => { if (!e.target.closest('button, a')) actions.open(row.id); } },
  h('div', { className: `flex-fill min-width-0${row.i.removed ? ' opacity-50 text-decoration-line-through' : ''}` }, h('strong', { className: 'text-break' }, row.title),
    h('div', { className: 'text-secondary small' }, MODE_BADGE[row.mode] ?? row.mode)),
  badge(row.security, row.open ? 'danger' : SECURITY_KIND(row.security)), badge(row.state[0], row.state[1]),
  clients != null ? clientsLink(radio.name, row.i.live.ifname, `${clients} client${clients === 1 ? '' : 's'}`, 'badge bg-secondary-lt text-decoration-none text-nowrap', `Show the devices connected to ${row.title} in Devices and Interfaces`) : null,
  gear);
}

// The cards of the radio `r` (an entry of the page's radios): `info` is { findings, networks, clients }, `rows` the networks of every radio (table.js), `selected` marks the radio whose
// panel is open and `selectedNet` the network whose panel is open. `actions` is { open(radioName), openNet(id), redraw() }. `canConfigure` is whether the settings can be edited.
export function radioCards(r, info, rows, reg, { canConfigure, selected, selectedNet, actions }) {
  const mine = rows.filter(x => x.radio === r.name);
  const findings = info.findings.length ? healthBanner(info.findings) : null;
  const status = h('div', { className: `card rd-card rd-radio${selected ? ' border-primary' : ''}`, id: `radio-card-${r.name}` },
    radioHead(r, info, canConfigure, selected, actions),
    h('div', { className: 'card-body vstack gap-4' },
      findings,
      h('div', { id: `radio-hardware-${r.name}` },
        h('div', { className: 'subheader mb-2' }, t('Hardware')),
        hardwareInfo(r)),
      h('div', { className: 'row g-4 border-top pt-3' }, h('div', { className: 'col-lg-7' }, hero(r)), h('div', { className: 'col-lg-5' }, airtimeBlock(r))),
      r.channels?.length ? h('div', {}, channelStrip(r), regulatoryNote(reg)) : null,
      spectrumSection(r, actions.redraw)),
    h('div', { className: 'card-header border-top' }, h('h3', { className: 'card-title' }, t('Networks on this radio')),
      h('div', { className: 'card-actions text-secondary' }, `${info.networks} network${info.networks === 1 ? '' : 's'} · ${info.clients} client${info.clients === 1 ? '' : 's'}`)),
    mine.length
      ? h('div', { className: 'list-group list-group-flush' }, mine.map(row => networkItem(row, r, actions, row.id === selectedNet)))
      : h('div', { className: 'card-body' }, muted('No access point, client network or mesh point runs on this radio. Add one in Wireless networks.')));
  return [status];
}
