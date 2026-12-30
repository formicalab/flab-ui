// Client 360° side drawer: correlates identity, DHCP leases, Wi-Fi link, nlbwmon usage, live conntrack flows,
// and Toolbox quick actions for any host (by MAC, IP, or name) across modules. All backend queries use optional()
// so missing modules are skipped gracefully.
import { h } from './dom.js';
import { t } from './i18n.js';
import { icon } from './icons.js';
import { can, optional, ubus } from './ubus.js';
import { uci } from './uci.js';
import { openDrawer } from './drawer.js';
import { actionDialog } from './action.js';
import { copyValue } from './clipboard.js';
import { fmtBytes, fmtDur, fmtLinkSpeed, fmtNum, fmtSpan } from './format.js';
import { badge, button, datagrid, datagridItem, linkButton, muted, ratingBadge, ratingSum, replyText, SECURITY_KIND, SIGNAL_KIND, wifiRates, wifiSecurityDetails, wifiStandardName } from './ui.js';
import { openWifiGuide } from './wifiguide.js';
import { installed, openTool } from '../pages/index.js';

// A MAC address in the form used to compare them (lower case), or null.
const normMac = m => (m ? String(m).trim().toLowerCase() : null);
// Locally administered MACs (bit 1 of the first octet set) indicate Wi-Fi privacy / randomized addresses.
export const isRandomizedMac = m => Boolean(m && /^[0-9a-f]{2}:/.test(m) && (parseInt(m.slice(0, 2), 16) & 2) !== 0);
// One titled block of the drawer.
const part = (title, body) => h('div', {}, h('div', { className: 'subheader mb-2' }, t(title)), body);
// Disconnects or moves a Wi-Fi client (`method` of flab.wifi); resolves to the outcome to show, then calls `onDone`.
async function actOnClient(method, args, done, onDone) {
  const r = await ubus('flab.wifi', method, args);
  onDone?.();
  return r?.ok === false ? { kind: 'bad', text: replyText(r, t('The router refused.')) } : { kind: 'ok', text: done };
}
// The facts of a block as a datagrid; items are [label, value, note] and null ones are skipped.
const grid = items => datagrid(items.filter(Boolean).map(([k, v, n]) => datagridItem(t(k), v, { note: n })), { width: '11rem', padding: '0.85rem' });

// The radio, network and client entry of `mac` in the flab.wifi clients reply, or null.
function findWifi(wifi, mac) {
  if (!wifi?.radios || !mac) return null;
  for (const r of wifi.radios) {
    for (const i of r.interfaces ?? []) {
      for (const c of i.clients ?? []) {
        if (normMac(c.mac) === mac) return { radio: r, iface: i, client: c };
      }
    }
  }
  return null;
}

// The flab.network wired client entry of `mac`, or null.
function findWired(wired, mac) {
  if (!wired?.clients || !mac) return null;
  return wired.clients.find(w => normMac(w.mac) === mac) ?? null;
}

// Collect DHCPv4 and DHCPv6 leases matching `mac` or any address in `ipSet`.
// Handles both current odhcpd (`interface.<name>.leases`) and legacy (`device.<dev>.leases`) ubus replies.
export function findLeases(v4, v6, mac, ipSet) {
  const res4 = [], res6 = [];
  for (const [iface, d] of Object.entries(v4?.interface ?? v4?.device ?? {})) {
    for (const l of d.leases ?? []) {
      if ((mac && normMac(l.mac) === mac) || (l.address && ipSet.has(l.address))) res4.push({ iface, ...l });
    }
  }
  for (const [iface, d] of Object.entries(v6?.interface ?? v6?.device ?? {})) {
    for (const l of d.leases ?? []) {
      const addrs = (l['ipv6-addr'] ?? []).map(a => a.address).filter(Boolean);
      if ((mac && normMac(l.mac) === mac) || addrs.some(a => ipSet.has(a))) res6.push({ iface, ...l, addrs });
    }
  }
  return { res4, res6 };
}

// The host's nlbwmon rows of the current period summed up (it may have several addresses), or null.
function findUsage(usage, mac, ipSet) {
  const rows = usage?.rows ?? [];
  const mine = rows.filter(r => (mac && normMac(r.mac) === mac) || (r.ip && ipSet.has(r.ip)));
  if (!mine.length) return null;
  return mine.reduce((a, r) => ({
    rx: a.rx + (r.rx_bytes ?? 0),
    tx: a.tx + (r.tx_bytes ?? 0),
    conns: a.conns + (r.connections ?? 0),
    ips: [...new Set([...a.ips, ...(r.ip ? [r.ip] : [])])],
    name: a.name ?? r.name ?? null,
    mac: a.mac ?? normMac(r.mac),
  }), { rx: 0, tx: 0, conns: 0, ips: [], name: null, mac: null });
}

// Badges for a conntrack entry's state and its offload and unreplied flags.
function connBadges(e) {
  const out = [];
  if (e.state) out.push(badge(e.state, e.state === 'ESTABLISHED' ? 'success' : ''));
  const f = e.flags ?? [];
  if (f.includes('HW_OFFLOAD')) out.push(badge(t('HW offload'), 'success'));
  else if (f.includes('OFFLOAD')) out.push(badge(t('SW offload'), 'info'));
  if (f.includes('UNREPLIED')) out.push(badge('UNREPLIED', 'warning'));
  return out;
}

// The other radios that offer the same network name, to which a client can be steered.
function wifiTargets(radios, radio, iface) {
  if (!radios || !iface?.ssid) return [];
  const out = [];
  // A multi-link (MLO) client chooses its links itself, and an MLO network is not a steering target.
  if (iface.mlo) return out;
  for (const r of radios) {
    if (r.name === radio.name) continue;
    const match = (r.interfaces ?? []).find(i => i.ssid === iface.ssid && i.ifname && !i.mlo);
    if (match) out.push({ radio: r.name, band: r.band ?? r.name, ifname: match.ifname });
  }
  return out;
}

// Asks before disconnecting a Wi-Fi client, optionally keeping it off for a while.
function confirmWifiDisconnect(iface, client, mac, onDone) {
  const who = client.hostname || mac;
  const ban = h('select', { className: 'form-select' },
    [['', 'Let it reconnect at once'], ['60', 'Keep it off for 1 minute'], ['300', 'Keep it off for 5 minutes'], ['3600', 'Keep it off for 1 hour']].map(([v, label]) => h('option', { value: v }, t(label))));
  actionDialog({
    title: t('Disconnect {who}?', { who }),
    body: h('div', { className: 'vstack gap-3' },
      h('p', { className: 'mb-0' }, t('{who} ({mac}) will be disconnected from {net}.', { who, mac, net: iface.ssid || iface.ifname })),
      h('div', {}, h('label', { className: 'form-label' }, t('Reconnect')), ban)),
    confirm: 'Disconnect', icon: 'user-x', danger: true,
    run: () => actOnClient('disconnect', { ifname: iface.ifname, mac, ...(ban.value ? { ban: +ban.value } : {}) }, t('{who} was disconnected.', { who }), onDone),
  });
}

// Asks before steering a Wi-Fi client to another radio (802.11v), optionally forcing it off if it does not move.
function confirmWifiMove(iface, client, mac, target, onDone) {
  const who = client.hostname || mac;
  const force = h('select', { className: 'form-select' },
    [['', 'Only ask: the device decides'], ['10', 'Ask, and send it away after 10 seconds if it has not moved'], ['30', 'Ask, and send it away after 30 seconds if it has not moved']].map(([v, label]) => h('option', { value: v }, t(label))));
  actionDialog({
    title: t('Move {who} to {band}?', { who, band: target.band }),
    body: h('div', { className: 'vstack gap-3' },
      h('p', { className: 'mb-0' }, t('{who} ({mac}) is asked to move from {from} to {to} ({radio}, {band}) using 802.11v BSS transition.', { who, mac, from: iface.ifname, to: target.ifname, radio: target.radio, band: target.band })),
      h('div', {}, h('label', { className: 'form-label' }, t('If it does not move')), force)),
    confirm: 'Ask to move', icon: 'arrows-exchange',
    run: () => actOnClient('steer', { ifname: iface.ifname, target: target.ifname, mac, ...(force.value ? { force: +force.value } : {}) }, t('{who} was asked to move to {band}.', { who, band: target.band }), onDone),
  });
}

// Opens the drawer for a host known by any of MAC, address(es) or name; the sections appear when every backend has answered.
// `onChanged` runs after a disconnect or a move, so the caller can reload its list.
export function openClientDrawer({ mac = null, ip = null, ips = [], name = null, onChanged = null } = {}) {
  let nMac = normMac(mac);
  const ipSet = new Set([ip, ...ips].filter(Boolean));
  const titleText = name || ip || nMac || 'Client';
  let closed = false;

  const handle = openDrawer({
    title: titleText,
    subtitle: [nMac, ip].filter(Boolean).join(' · ') || 'Client 360°',
    icon: icon('laptop', 20),
    body: muted('Loading client details…'),
    footer: [],
    onClose: () => { closed = true; },
  });

  const query = ip || nMac || name;
  const randomizedInitial = isRandomizedMac(nMac);
  Promise.all([
    query ? optional(ubus('flab.traffic', 'connections', { q: query, limit: 20, sort: 'bytes', proto: 'all', scope: 'all' })) : null,
    optional(ubus('flab.traffic', 'usage', { period: 'current', group: 'mac,ip' })),
    nMac ? optional(ubus('flab.wifi', 'clients')) : null,
    nMac ? optional(ubus('flab.network', 'clients')) : null,
    optional(ubus('dhcp', 'ipv4leases')),
    optional(ubus('dhcp', 'ipv6leases')),
    can('uci', 'get') ? optional(uci.get('dhcp')) : null,
    nMac && !randomizedInitial ? optional(ubus('flab.network', 'oui', { mac: nMac })) : null,
  ]).then(async ([ct, usage, wifi, wired, v4, v6, dhcpCfg, oui]) => {
    if (closed || !handle?.isOpen()) return;

    const u = findUsage(usage, nMac, ipSet);
    if (!nMac && u?.mac) nMac = u.mac;
    for (const a of u?.ips ?? []) ipSet.add(a);
    if (!oui && nMac && !isRandomizedMac(nMac)) {
      oui = await optional(ubus('flab.network', 'oui', { mac: nMac }));
      if (closed || !handle?.isOpen()) return;
    }

    const leases = findLeases(v4, v6, nMac, ipSet);
    for (const l of leases.res4) if (l.address) ipSet.add(l.address);
    for (const l of leases.res6) for (const a of l.addrs) ipSet.add(a);

    const w = findWifi(wifi, nMac);
    const eth = findWired(wired, nMac);
    for (const src of [w?.client, eth]) {
      if (src?.ipv4) ipSet.add(src.ipv4);
      for (const a of src?.ipv6 ?? []) ipSet.add(a);
    }
    const prefixes = [...new Set([...(w?.client?.ipv6_prefixes ?? []), ...(eth?.ipv6_prefixes ?? [])])];

    const allIps = [...ipSet];
    const v4Ips = allIps.filter(a => !a.includes(':'));
    const v6Ips = allIps.filter(a => a.includes(':'));
    const primaryIp = v4Ips[0] ?? v6Ips[0] ?? null;
    const resolvedName = name || leases.res4[0]?.hostname || leases.res6[0]?.hostname || w?.client?.hostname || eth?.name || u?.name || (primaryIp && ct?.names?.[primaryIp]) || primaryIp || nMac || 'Client';

    const hostSections = Object.values(dhcpCfg ?? {}).filter(s => s?.['.type'] === 'host');
    const hasStatic = hostSections.some(s => {
      const macs = (Array.isArray(s.mac) ? s.mac : s.mac ? String(s.mac).trim().split(/\s+/) : []).map(normMac);
      return (nMac && macs.includes(nMac)) || (primaryIp && s.ip === primaryIp);
    });

    handle.setTitle(resolvedName, [nMac, primaryIp].filter(Boolean).join(' · ') || 'Client 360°');

    const sections = [];

    // 1. Identity & DHCP
    const leaseNote = leases.res4[0]
      ? t('DHCPv4 on {iface}', { iface: leases.res4[0].iface }) + (leases.res4[0].valid != null ? ` · ${t('{time} left', { time: fmtSpan(Math.max(0, leases.res4[0].valid)) })}` : '')
      : leases.res6[0]
        ? t('DHCPv6 on {iface}', { iface: leases.res6[0].iface })
        : null;
    const randomized = isRandomizedMac(nMac) || oui?.randomized === true;
    const macNote = randomized ? t('Wi-Fi privacy: locally administered / randomized MAC') : oui?.vendor ? t('Vendor: {vendor}', { vendor: oui.vendor }) : null;
    sections.push(part('Identity & addresses', grid([
      nMac ? ['MAC address', h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, copyValue(nMac), randomized ? badge(t('Private MAC'), 'info', t('Locally administered / randomized MAC address (Wi-Fi privacy)')) : null), macNote] : null,
      v4Ips.length ? ['IPv4', h('div', { className: 'vstack gap-1' }, v4Ips.map(a => copyValue(a))), leaseNote] : null,
      v6Ips.length ? ['IPv6', h('div', { className: 'vstack gap-1 small' }, v6Ips.map(a => copyValue(a)))] : null,
      prefixes.length ? ['Delegated prefixes', h('div', { className: 'vstack gap-1 small' }, prefixes.map(p => copyValue(p)))] : null,
    ])));

    // 2a. Wired Connection (if learned on an Ethernet port)
    if (eth) {
      sections.push(part('Ethernet connection', grid([
        ['Through port', h('span', { className: 'text-uppercase' }, eth.port), t('Learned from the bridge forwarding table')],
        ['Bridge', eth.bridge],
        ['Port link', eth.speed ? fmtLinkSpeed(eth.speed) : t('unknown'), eth.duplex ? t('{duplex} duplex', { duplex: eth.duplex }) : null],
      ])));
    }

    // 2b. Wi-Fi Link & Security (if associated)
    if (w) {
      const c = w.client;
      const rating = c.rating ? ratingBadge(c.rating) : null;
      // The parts of the score and the way to the explanation of every name and number.
      const sum = c.rating && ratingSum(c.rating);
      const guideLink = linkButton('Wi-Fi guide', () => openWifiGuide(wifi.scoring));
      sections.push(part('Wi-Fi link & security', grid([
        ['Network', w.iface.ssid || w.iface.ifname, w.client.links?.length > 1 ? `${w.client.links.join(' + ')} · MLO` : `${w.radio.name} · ch ${w.radio.channel ?? '?'}${w.radio.htmode ? ` · ${w.radio.htmode}` : ''}`],
        ['Interface', h('span', { className: 'font-monospace' }, w.iface.ifname)],
        ['Signal', c.signal != null ? badge(`${c.signal} dBm`, SIGNAL_KIND(c.signal)) : '–'],
        ['Standard & width', [wifiStandardName(c.standard, w.radio.band), c.width ? `${c.width} MHz` : null].filter(Boolean).join(' · ') || null],
        ['Bit rate', wifiRates(c)],
        ['Security', c.security ? badge(c.security, SECURITY_KIND(c.security)) : null, wifiSecurityDetails(c) || null],
        rating ? ['Security score', h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, rating, guideLink),
          sum ? t('authentication + cipher + key exchange + PMF: {sum}', { sum }) : null] : null,
        ['Connected for', c.connected != null ? fmtDur(c.connected) : null],
        c.rx_bytes != null ? ['Session traffic', `↓ ${fmtBytes(c.tx_bytes)} ↑ ${fmtBytes(c.rx_bytes)}`] : null,
      ])));
    }

    // 3. Current Period Usage (nlbwmon)
    if (u) {
      sections.push(part('Current period usage (nlbwmon)', grid([
        ['Total', h('strong', {}, fmtBytes(u.rx + u.tx))],
        ['Download', fmtBytes(u.rx)],
        ['Upload', fmtBytes(u.tx)],
        ['Connections', fmtNum(u.conns)],
      ])));
    }

    // 4. Live Connections (conntrack)
    const entries = (ct?.entries ?? []).filter(e => !allIps.length || ipSet.has(e.src) || ipSet.has(e.dst)).slice(0, 8);
    const peerOf = e => (ipSet.has(e.src) ? e.dst : e.src);
    const connTable = resolved => h('div', { className: 'table-responsive' },
      h('table', { className: 'table table-sm table-vcenter mb-0' },
        h('thead', {}, h('tr', {}, ['Proto', 'Peer', 'State', 'Size'].map(k => h('th', {}, t(k))))),
        h('tbody', {}, entries.map(e => {
          const peerIp = peerOf(e);
          const peerPort = ipSet.has(e.src) ? e.dport : e.sport;
          const peerName = resolved[peerIp];
          const size = e.bytes ? fmtBytes(e.bytes[0] + e.bytes[1]) : '–';
          return h('tr', {},
            h('td', {}, badge(e.proto.toUpperCase(), '')),
            h('td', {}, h('div', { className: 'font-monospace small' }, peerPort != null ? `${peerIp}:${peerPort}` : peerIp),
              peerName ? h('div', { className: 'text-secondary small' }, peerName) : null),
            h('td', {}, h('div', { className: 'badge-list' }, connBadges(e))),
            h('td', { className: 'text-end text-nowrap' }, size));
        }))));
    const connTitle = entries.length ? t('Top active connections ({shown})', { shown: ct.matched > entries.length ? `${entries.length} / ${fmtNum(ct.matched)}` : String(entries.length) }) : null;
    const connSlot = entries.length ? h('div', {}, h('div', { className: 'subheader mb-2' }, connTitle), connTable(ct.names ?? {})) : null;
    if (connSlot) sections.push(connSlot);

    if (sections.length) {
      sections.push(h('div', { className: 'text-secondary small border-top pt-3' },
        t('On-demand lookups: non-randomized MAC prefixes (3 bytes) are resolved via api.maclookup.app / api.macvendors.com and cached in /var/run/flab-cache/oui.json; peer hostnames are resolved via the router DNS (nslookup) and cached in /var/run/flab-cache/rdns.json.')));
    }

    handle.setBody(sections.length ? h('div', { className: 'vstack gap-4' }, ...sections) : muted(t('No additional details available for this client.')));

    const missing = [...new Set(entries.map(peerOf))].filter(p => p && !ct?.names?.[p]);
    if (missing.length) {
      optional(ubus('flab.network', 'rdns', { ips: missing })).then(r => {
        if (closed || !handle?.isOpen() || !r?.ok || !r.names) return;
        if (!Object.keys(r.names).length) return;
        connSlot.replaceChildren(connSlot.firstChild, connTable({ ...(ct?.names ?? {}), ...r.names }));
      });
    }

    const footer = [];
    if (installed('toolbox')) {
      // Opens a Toolbox tool for this host; on the Toolbox page itself the drawer must close first.
      const goTool = (tool, target, opts) => {
        if (location.hash === '#toolbox') handle.close();
        openTool(tool, target, opts);
      };
      if (primaryIp) {
        footer.push(button('Ping', 'activity', () => goTool('ping', primaryIp), 'btn-outline-secondary'));
        footer.push(button('MTR', 'signpost-split', () => goTool('mtr', primaryIp), 'btn-outline-secondary'));
      }
      if (primaryIp || nMac) {
        footer.push(button('Capture', 'broadcast', () => {
          goTool('capture', primaryIp ?? '', { autorun: false, ...(primaryIp ? {} : { capFilter: `ether host ${nMac}` }) });
        }, 'btn-outline-secondary'));
      }
      if (nMac) {
        footer.push(button('Wake on LAN', 'power', () => goTool('wol', nMac), 'btn-outline-secondary'));
      }
    }
    if (installed('dhcp') && dhcpCfg && can('uci', 'set') && !hasStatic && (leases.res4.length || (nMac && primaryIp))) {
      footer.push(button('Make static', 'pin-angle-fill', () => {
        try { sessionStorage.setItem('flab-dhcp-new-static', JSON.stringify({ mac: nMac, ip: primaryIp, name: resolvedName === primaryIp || resolvedName === nMac ? '' : resolvedName })); } catch {}
        if (location.hash === '#dhcp') {
          handle.close();
          dispatchEvent(new HashChangeEvent('hashchange'));
        } else {
          // Let hashchange close the drawer so backnav doesn't call history.back() after setting location.hash.
          location.hash = '#dhcp';
        }
      }, 'btn-outline-secondary', { title: t('Create a static DHCP lease for this client') }));
    }
    if (w?.iface?.ifname && can('flab.wifi', 'disconnect')) {
      for (const target of wifiTargets(wifi?.radios, w.radio, w.iface)) {
        footer.push(button(t('Move to {band}', { band: target.band }), 'arrows-exchange', () => { handle.close(); confirmWifiMove(w.iface, w.client, nMac, target, onChanged); }, 'btn-outline-secondary'));
      }
      footer.push(button('Disconnect', 'user-x', () => { handle.close(); confirmWifiDisconnect(w.iface, w.client, nMac, onChanged); }, 'btn-outline-danger'));
    }
    handle.setFooter(footer);
  });
}
