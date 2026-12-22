// Hardware offload tab of the Traffic page: fw4 software/hardware flow offloading, MediaTek WED engines
// (/sys/kernel/debug/wed*), bridger L2 offload status, PPE bound flow tables (/sys/kernel/debug/ppe*/bind),
// and conntrack hardware vs. software vs. CPU-processed breakdown. Works across MediaTek and non-MediaTek boards.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { badge, cardHead, datagrid, emptyState, healthBanner, linkButton, mono, muted, statCard, statCards } from '../../core/ui.js';
import { fmtBytes, fmtNum } from '../../core/format.js';
import { openClientDrawer } from '../../core/clientdrawer.js';

// A share of a whole as a whole percentage ("0%" when the whole is empty).
const pct = (part, total) => (total > 0 ? `${Math.round((part / total) * 100)}%` : '0%');

// One endpoint of a flow: "ip:port" as a link to Client 360°, with the host name under it.
function epNode(ip, port, names) {
  if (!ip) return muted('–');
  const label = port != null ? `${ip}:${port}` : ip;
  const host = names?.[ip];
  return h('div', {},
    linkButton(label, () => openClientDrawer({ ip, name: host }), 'font-monospace small p-0 text-start'),
    host ? h('div', { className: 'text-secondary small' }, host) : null);
}

// The nodes of the Hardware offload tab from the flab.traffic offload reply: stat cards, the engines, and the bound PPE
// flows filtered by `state.oq`.
export function offloadView(data, state) {
  const o = data?.offload;
  if (!o || !o.available) {
    return [emptyState(t('Hardware packet offload (PPE / WED) is not available on this board.'))];
  }
  const ct = o.conntrack ?? { total: 0, hw_offload: 0, sw_offload: 0, cpu: 0 };
  const ppeBound = (o.ppes ?? []).reduce((n, p) => n + (p.bound ?? 0), 0);
  const ppeTotal = (o.ppes ?? []).reduce((n, p) => n + (p.total ?? 0), 0);
  const wed = o.wed ?? { supported: false, enabled: false, drivers: [], driver: null };
  const fw4 = o.fw4 ?? { sw: false, hw: false };
  const bridger = o.bridger ?? { installed: false, running: false };
  const weds = o.weds ?? [];

  const wedSub = wed.drivers?.length
    ? wed.drivers.map(d => `${d.name}=${d.enabled ? 'Y' : 'N'}`).join(', ')
    : wed.driver ? t('driver {driver}', { driver: wed.driver }) : t('Wireless Ethernet Dispatch');

  const cards = statCards(...[
    (wed.supported || weds.length > 0) ? statCard('WED', wed.enabled ? t('Enabled') : wed.supported ? t('Disabled') : t('Not supported'),
      wedSub,
      { iconName: 'cpu', tone: wed.enabled ? 'success' : wed.supported ? 'warning' : 'secondary', valueClass: wed.enabled ? 'text-success' : wed.supported ? 'text-warning' : '' }) : null,
    o.ppes?.length ? statCard('PPE bound flows', fmtNum(ppeBound),
      t('{total} table entries across {n} PPE', { total: fmtNum(ppeTotal), n: o.ppes.length }),
      { iconName: 'activity', tone: ppeBound > 0 ? 'success' : 'secondary' }) : null,
    statCard('HW offloaded', fmtNum(ct.hw_offload),
      t('{pct} of {total} conntrack flows', { pct: pct(ct.hw_offload, ct.total), total: fmtNum(ct.total) }),
      { iconName: 'shield-check', tone: ct.hw_offload > 0 ? 'success' : 'secondary' }),
    statCard('SW offloaded', fmtNum(ct.sw_offload),
      t('{pct} of {total} conntrack flows', { pct: pct(ct.sw_offload, ct.total), total: fmtNum(ct.total) }),
      { iconName: 'arrows-exchange', tone: 'info' }),
    statCard('CPU-processed', fmtNum(ct.cpu),
      t('{pct} of {total} conntrack flows', { pct: pct(ct.cpu, ct.total), total: fmtNum(ct.total) }),
      { iconName: 'speedometer2' }),
  ].filter(Boolean));

  const warnings = [];
  if (wed.enabled && !fw4.hw && !bridger.running) {
    warnings.push({ level: 'warn', text: t('WED is enabled in the Wi-Fi driver, but neither fw4 hardware flow offloading nor bridger is active, so wireless flows will not be offloaded to the PPE.') });
  }
  const banner = warnings.length ? healthBanner(warnings) : null;

  const fw4Badge = fw4.hw ? badge(t('Software + Hardware'), 'success')
    : fw4.sw ? badge(t('Software only'), 'info')
      : badge(t('Disabled'), 'warning');
  const bridgerBadge = bridger.running ? badge(t('Running'), 'success')
    : bridger.installed ? badge(t('Installed (stopped)'), 'warning')
      : muted(t('Not installed (only needed for bridged / dumb-AP Wi-Fi offload)'));

  const engineCard = h('div', { className: 'card' },
    cardHead({ iconName: 'shield-check', title: 'Offload engines & prerequisites', subtitle: t('Firewall4 flow offloading, bridger, and WED hardware counters') }),
    h('div', { className: 'card-body vstack gap-3' },
      datagrid([
        ['fw4 flow offloading', fw4Badge],
        ['Bridger (L2 offload)', bridgerBadge],
        ...(weds.map(w => [
          w.name.toUpperCase(),
          h('div', { className: 'd-flex flex-wrap gap-2 align-items-center' },
            badge(t('TX {n} frames', { n: fmtNum(w.tx_frames ?? 0) }), 'info'),
            badge(t('RX {n} frames', { n: fmtNum(w.rx_frames ?? 0) }), 'success')),
        ])),
      ])));

  let tableCard = null;
  if (o.ppes?.length) {
    const q = (state.oq ?? '').trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const names = o.names ?? {};
    const flows = (o.flows ?? []).filter(f => {
      if (!terms.length) return true;
      const hay = [f.ppe, f.id, f.family, f.orig_src, f.orig_sport, f.orig_dst, f.orig_dport, f.new_src, f.new_dst, f.vlan, names[f.orig_src], names[f.orig_dst]].join(' ').toLowerCase();
      return terms.every(w => hay.includes(w));
    });

    const rows = flows.map(f => {
      const nat = f.orig_src !== f.new_src || f.orig_sport !== f.new_sport || f.orig_dst !== f.new_dst || f.orig_dport !== f.new_dport;
      return h('tr', {},
        h('td', {}, mono(f.ppe), h('div', { className: 'text-secondary small font-monospace' }, f.id)),
        h('td', {}, badge(f.family, 'info'), f.vlan ? [' ', badge(`VLAN ${f.vlan}`, '')] : null),
        h('td', {}, h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, epNode(f.orig_src, f.orig_sport, names), h('span', { className: 'text-secondary' }, '→'), epNode(f.orig_dst, f.orig_dport, names))),
        h('td', {}, nat ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, epNode(f.new_src, f.new_sport, names), h('span', { className: 'text-secondary' }, '→'), epNode(f.new_dst, f.new_dport, names)) : muted(t('direct (no NAT)'))),
        h('td', { className: 'text-end num' }, fmtNum(f.packets)),
        h('td', { className: 'text-end num fw-semibold' }, fmtBytes(f.bytes)));
    });

    tableCard = h('div', { className: 'card' },
      cardHead({
        iconName: 'cpu',
        title: 'PPE hardware-bound flows',
        subtitle: tn('{n} flow bound in hardware', '{n} flows bound in hardware', flows.length),
        end: o.ppes.map(p => h('span', { className: 'badge badge-outline font-monospace' }, `${p.name}: ${fmtNum(p.bound)} / ${fmtNum(p.total)}`)),
      }),
      h('div', { className: 'card-body border-bottom text-secondary' },
        t('Flows listed here bypass the CPU via MediaTek PPE/WED hardware offload. IPsec/WireGuard tunnels, local router connections, and short-lived flows stay on the CPU by design.')),
      flows.length
        ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
          h('thead', {}, h('tr', {},
            h('th', {}, t('PPE')),
            h('th', {}, t('Family')),
            h('th', {}, t('Original flow')),
            h('th', {}, t('Translated (NAT)')),
            h('th', { className: 'text-end' }, t('Packets')),
            h('th', { className: 'text-end' }, t('Traffic')))),
          h('tbody', {}, rows)))
        : h('div', { className: 'card-body text-secondary' }, t(o.flows?.length ? 'No bound flow matches the filter.' : 'No flow is currently bound in PPE hardware.')),
      h('div', { className: 'card-footer text-secondary small' },
        t('Showing up to 200 heaviest bound flows sorted by bytes. Click any IP address to open Client 360°.')));
  }

  return [cards, banner, engineCard, tableCard].filter(Boolean);
}
