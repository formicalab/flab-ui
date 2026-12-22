// The read-only panels of the drawer that the board builds itself: a firewall zone (policies in words, networks, services, links to the Firewall
// and DHCP pages) and the live summary of any other item (an interface, a device or a port) when the page cannot edit, or when the item is not
// part of the configuration (an interface netifd runs that /etc/config/network does not name). Every panel is { title, subtitle, body, footer }.
import { h } from '../../core/dom.js';
import { badge, mono, muted } from '../../core/ui.js';
import { note } from '../../core/forms.js';
import { fmtDur } from '../../core/format.js';
import { bridgeLive } from './bridgelive.js';
import { stateBadge } from './controls.js';
import { poolText } from './panelmodel.js';
import { infoList } from './panelparts.js';
import { t } from '../../core/i18n.js';

// What a firewall policy means in words.
const POLICY = { ACCEPT: 'accepted', REJECT: 'rejected, with an error reply', DROP: 'dropped silently' };

// A link button to another page.
const pageLink = (href, label) => h('a', { href, className: 'btn btn-sm btn-outline-secondary' }, label);

// A list of values as monospace lines, or "none".
const lines = list => (list.length ? h('div', {}, list.map(v => h('div', { className: 'font-monospace' }, v))) : muted(t('none')));

// The body of a panel: its blocks in a column.
const panelBody = (...blocks) => h('div', { className: 'vstack gap-3' }, ...blocks.filter(Boolean));

// The panel of a firewall zone. Zones and services are edited on the Firewall and DHCP pages.
export function zonePanel(item) {
  const z = item.zone;
  const nets = item.networks.map(n => {
    const d = item.services[n];
    const parts = d ? [
      d.v4 && d.v4 !== 'disabled' ? `DHCPv4 ${d.v4}${poolText(d) ? ` (${poolText(d)}${d.leasetime ? `, ${t('lease {time}', { time: d.leasetime })}` : ''})` : ''}` : null,
      d.v6 && d.v6 !== 'disabled' ? `DHCPv6 ${d.v6}` : null,
      d.ra && d.ra !== 'disabled' ? t('router advertisements {mode}', { mode: d.ra }) : null,
    ].filter(Boolean) : [];
    return h('div', {}, mono(n), parts.length ? muted(` · ${parts.join(' · ')}`) : null);
  });
  const rows = z ? [
    [t('Traffic to the router'), t(POLICY[z.input] ?? z.input)],
    [t('Traffic from the router'), t(POLICY[z.output] ?? z.output)],
    [t('Traffic between its networks'), t(POLICY[z.forward] ?? z.forward)],
    [t('Address translation'), z.masq ? t('NAT (masquerading): the zone\'s traffic leaves with the router\'s address') : t('none')],
    [t('May forward to'), z.forwards?.length ? z.forwards.join(', ') : t('no other zone')],
  ] : [];
  return {
    title: item.name,
    subtitle: z ? t('Firewall zone') : t('Interfaces without a firewall zone'),
    body: panelBody(
      infoList([...rows, [t('Networks'), nets.length ? h('div', {}, nets) : muted(t('none'))]]),
      h('p', { className: 'text-secondary small mb-0' }, z ? t('A firewall zone groups interfaces and gives them one set of rules. Zones, forwardings and rules are edited on the Firewall page; the DHCP server and router advertisements of an interface on the DHCP page.')
        : t('Interfaces that are in no zone are not covered by any zone rules. Put them in a zone on the Firewall page.'))),
    footer: [pageLink('#firewall', t('Firewall page')), pageLink('#dhcp', t('DHCP page'))],
  };
}

// The live summary of an item the page does not edit: what netifd and the kernel report about it now.
export function livePanel(item, data) {
  if (item.kind === 'interface') {
    return {
      title: item.name, subtitle: t('Interface · {proto}', { proto: item.protoText }),
      body: panelBody(
        item.noProto ? note('warn', t('This interface has no protocol: netifd ignores all its settings and its device stays down.')) : null,
        infoList([
          [t('State'), stateBadge(item.running ? item : null)],
          item.up && item.uptime != null ? [t('Uptime'), fmtDur(item.uptime)] : null,
          [t('Protocol'), item.protoText],
          [t('Device'), item.deviceText ?? t('none')],
          item.protoDevice ? [t('Protocol device'), `${item.protoDevice.name}${item.protoDevice.label ? ` · ${item.protoDevice.label}` : ''}${item.protoDevice.shared ? ` ${t('(shared)')}` : ''}`] : null,
          [t('IPv4 addresses'), lines(item.v4)], [t('IPv6 addresses'), lines(item.v6)],
          item.gateway ? [t('Gateway'), mono(item.gateway)] : null,
          [t('DNS servers'), lines(item.dns)],
          item.routes.length ? [t('Other routes'), lines(item.routes)] : null,
          item.prefixes.length ? [t('IPv6 prefixes'), lines(item.prefixes)] : null,
        ]),
        item.editable === false && item.section ? h('p', { className: 'text-secondary small mb-0' }, t('This page does not edit the protocol of this interface; its options are in /etc/config/network.')) : null),
      footer: item.proto === 'wireguard' ? [pageLink('#wireguard', t('WireGuard page'))] : item.proto === 'xfrm' ? [pageLink('#ipsec', t('IPsec page'))] : [],
    };
  }
  // A device: its type and relations, and for a bridge the live bridge information.
  const live = item.type === 'bridge' ? bridgeLive(data.net, data.mesh, item.name) : null;
  return {
    title: item.name || t('Device'), subtitle: item.type === 'bridge' ? t('Bridge device') : item.type === 'vlan' ? t('VLAN device') : t('Network device'),
    body: panelBody(
      infoList([
        [t('State'), item.up === true ? badge(t('up'), 'success') : item.up === false ? badge(t('down'), 'danger') : muted(t('not present'))],
        item.type === 'vlan' ? ['VLAN', t('{vid} on {parent}', { vid: item.vid || '?', parent: item.parent || '?' })] : null,
        item.type === 'bridge' ? [t('Ports'), item.members.length ? item.members.join(', ') : t('none')] : null,
        item.type === 'unknown' ? [t('Note'), t('The router has no description of this device: an interface names it, but it is no port, bridge or VLAN device the router reports.')] : null,
      ]),
      live),
    footer: [],
  };
}
