// How netifd's logical interfaces read: the protocol's short name, the device an interface sits on and the device its protocol creates. Shared by the Devices and
// Interfaces board and the Overview's map, so both say the same about an interface. Pure functions of netifd's `network.interface dump`.
import { t } from './i18n.js';

// Description of the device a netifd protocol creates under its interface, by protocol name.
const PROTO_DEVICE = {
  pppoe: 'PPPoE session', pppoa: 'PPPoA session', wireguard: 'WireGuard tunnel', xfrm: 'IPsec (XFRM) interface',
  gre: 'GRE tunnel', gretap: 'GRE tunnel', vti: 'VTI tunnel', vxlan: 'VXLAN', '6in4': '6in4 tunnel', '6to4': '6to4 tunnel',
  '6rd': '6rd tunnel', openvpn: 'OpenVPN tunnel', l2tp: 'L2TP session', pptp: 'PPTP session', wwan: 'modem', qmi: 'modem', modemmanager: 'modem', mbim: 'modem', ncm: 'modem', '3g': 'modem',
};

// The short name of a protocol: the ones the editor offers, then the others by what they are; an unknown protocol is shown by its id.
const PROTO_SHORT = {
  static: 'static', dhcp: 'DHCP', dhcpv6: 'DHCPv6', pppoe: 'PPPoE', none: 'unmanaged', wireguard: 'WireGuard', xfrm: 'IPsec XFRM', ppp: 'PPP', pppoa: 'PPPoA', '3g': '3G', qmi: 'QMI',
  ncm: 'NCM', mbim: 'MBIM', wwan: 'mobile', modemmanager: 'mobile', gre: 'GRE', gretap: 'GRE tap', grev6: 'GRE v6', vti: 'VTI', vxlan: 'VXLAN', '6in4': '6in4', '6to4': '6to4', '6rd': '6rd', dslite: 'DS-Lite',
  l2tp: 'L2TP', pptp: 'PPTP', relay: 'relay', hnet: 'HNCP', map: 'MAP', openvpn: 'OpenVPN', batadv: 'batman-adv', bonding: 'bonding',
};

export const protoText = proto => (PROTO_SHORT[proto] ? t(PROTO_SHORT[proto]) : (proto || t('no protocol')));

const TUNNEL_PROTOS = ['wireguard', 'xfrm', 'openvpn', 'openconnect', 'vpnc', 'sstp', 'tailscale', 'gre', 'gretap', 'grev6', 'grev6tap', 'vti', 'vtiv6', 'vxlan', 'vxlan6',
  '6in4', '6to4', '6rd'];
// Whether an interface of the dump is a tunnel: by its protocol, or, for an unmanaged one (OpenVPN, Tailscale, ZeroTier), by its device.
export const isTunnel = i => TUNNEL_PROTOS.includes(i.proto) || (i.proto === 'none' && /^(tun|tap|wg|tailscale|zt)/.test(i.device ?? i.l3_device ?? ''));

// Whether a protocol drives a cellular modem: its `device` option names the modem (a USB path or a control port), not a network device.
export const isModem = proto => ['modemmanager', 'qmi', 'mbim', 'ncm', '3g', 'wwan'].includes(proto);

// The interfaces whose protocol created a device (pppoe-wan, wg0), by that device.
const owners = ifs => new Map(ifs.filter(i => i.l3_device && i.l3_device !== i.device).map(i => [i.l3_device, i.interface]));

// The device the protocol of `live` (an entry of the dump, or null) created, or shares with the interface that created it: { name, label, shared } or null.
export function protoDeviceOf(live, proto, ifs) {
  if (live?.l3_device && live.l3_device !== live.device) return { name: live.l3_device, label: PROTO_DEVICE[proto] ? t(PROTO_DEVICE[proto]) : null, shared: false };
  const owner = owners(ifs).get(live?.l3_device);
  if (!owner) return null;
  const label = PROTO_DEVICE[ifs.find(i => i.interface === owner)?.proto];
  return { name: live.l3_device, label: label ? t(label) : null, shared: true };
}

// Where interface `name`, configured or running on `device`, connects: { kind: 'rides' (on another interface's device), 'device', 'tunlink' (runs over another
// interface) or null; over: that interface; text }. `tunlinks` is flab.network's tunnel-to-interface map.
export function placementOf(name, device, ifs, tunlinks = {}) {
  const protoOf = other => ifs.find(i => i.interface === other)?.proto;
  const onKind = over => t('on the {kind} of {name}', { kind: t(PROTO_DEVICE[protoOf(over)] ?? 'device'), name: over });
  if (device.startsWith('@')) return { kind: 'rides', over: device.slice(1), text: onKind(device.slice(1)) };
  const owner = device ? owners(ifs).get(device) : null;
  if (owner) return { kind: 'rides', over: owner, text: onKind(owner) };
  if (device) return { kind: 'device', over: null, text: t('on {device}', { device }) };
  if (tunlinks[name] && ifs.some(i => i.interface === tunlinks[name])) return { kind: 'tunlink', over: tunlinks[name], text: t('runs over {name}', { name: tunlinks[name] }) };
  if (isModem(protoOf(name))) return { kind: null, over: null, text: t('over the modem') };
  return { kind: null, over: null, text: null };
}
