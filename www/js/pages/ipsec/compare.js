// "Compare tunnels": the connections side by side, one column each. A setting that is not what most of them have is
// highlighted, so a mismatched tunnel stands out. Identities and addresses differ by nature and are not compared.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { badge, cardHead, linkButton, mono, muted, GRADE_KIND } from '../../core/ui.js';
import { fmtBps, fmtSpan } from '../../core/format.js';
import { authName, connTitle, encName, hashName, kexName, stateKind } from './names.js';
import { rateOf } from './rates.js';

// Cell helpers: perChild and perSa join the distinct values `fn` gives for a connection's children or child SAs ('' when there is none, shown as a
// dash); span is seconds in words or null; authOf takes the remote side's method, else the local one.
const uniq = list => [...new Set(list.filter(x => x != null && x !== ''))];
const perChild = (c, fn) => uniq(c.children.map(fn)).join(', ');
const perSa = (c, fn) => uniq(c.children.flatMap(ch => ch.sas.map(fn))).join(', ');
const span = s => (s ? fmtSpan(s) : null);
const authOf = c => (c.config.remote_auth[0] ?? c.config.local_auth[0])?.auth;

// The rows as [label, text of a connection, compared, cell (default: the text)].
function rows(data) {
  return [
    ['State', c => c.state, true, c => badge(c.state, stateKind(c.state))],
    ['Remote gateway', c => c.ike?.remote_host ?? c.config.remote_addrs.join(', '), false],
    ['Remote ID', c => c.ike?.remote_id ?? c.config.remote_auth[0]?.id, false],
    ['Tunnel interface', c => perSa(c, sa => sa.iface?.name), false],
    ['XFRM if_id', c => perSa(c, sa => sa.if_id), false],
    ['Networks routed into it', c => (data.routes ? String(data.prefixes.filter(p => p.carriers.includes(c.key)).length) : null), false],
    ['IKE version', c => c.version, true],
    ['IKE encryption', c => (c.ike ? encName(c.ike.encr, c.ike.keysize) : null), true],
    ['IKE PRF', c => (c.ike ? hashName(c.ike.prf) : null), true],
    ['IKE key exchange', c => (c.ike ? kexName(c.ike.ke, c.ike.ake) : null), true],
    ['Authentication', c => authName(authOf(c)), true],
    ['ESP encryption', c => perSa(c, sa => encName(sa.encr, sa.keysize)), true],
    ['Forward secrecy (PFS)', c => perSa(c, sa => kexName(sa.ke ?? sa.ke_configured, sa.ke ? sa.ake : sa.ake_configured)), true],
    ['IKE key lifetime', c => span(c.config.rekey_time), true],
    ['Data key lifetime', c => perChild(c, ch => span(ch.rekey_time)), true],
    ['Liveness (DPD)', c => (c.config.dpd_delay ? t('probe every {s}s', { s: c.config.dpd_delay }) : t('disabled')), true],
    ['On DPD failure', c => perChild(c, ch => ch.dpd_action), true],
    ['On close', c => perChild(c, ch => ch.close_action), true],
    ['Traffic selectors', c => perChild(c, ch => `${ch.local_ts.join(', ')} ⇄ ${ch.remote_ts.join(', ')}`), true],
    ['NAT traversal', c => (c.ike ? (c.ike.nat ? 'NAT-T' : c.ike.floated ? 'UDP/4500' : t('none')) : null), true],
    ['Encapsulation', c => perSa(c, sa => (sa.encap ? t('UDP encapsulation (NAT-T)') : t('Native ESP (IP protocol 50)'))), true],
    ['Crypto offload', c => perSa(c, sa => sa.kernel?.inbound?.offload ?? t('Software')), true],
    ['MTU', c => perSa(c, sa => sa.iface?.mtu), true],
    ['Firewall zone', c => perSa(c, sa => sa.iface?.zone), true],
    ['Leaves through', c => perSa(c, sa => sa.iface?.tunlink), true],
    ['Security grade', c => `${c.rating.grade} · ${c.rating.score}`, true, c => badge(`${c.rating.grade} · ${c.rating.score}`, GRADE_KIND[c.rating.grade] ?? 'secondary')],
    ['Live rate', c => { const r = rateOf(c); return r ? `↓ ${fmtBps(r.rx)} ↑ ${fmtBps(r.tx)}` : null; }, false],
  ];
}

// The most frequent value.
const commonest = values => [...values].sort((a, b) => values.filter(v => v === b).length - values.filter(v => v === a).length)[0];

// The connections side by side, one column each: a compared setting that differs from the commonest value is highlighted and named above the table.
export function compareCard(data) {
  const conns = data.connections;
  // Settings of a connection that is down are unknown, not different.
  const table = rows(data).map(([label, value, compared, cell]) => {
    const values = conns.map(c => value(c) || null);
    const known = values.filter(v => v != null);
    const common = compared && known.length ? commonest(known) : null;
    const differs = values.map(v => compared && v != null && v !== common);
    return { label, values, differs, cell };
  });
  const odd = table.filter(r => r.differs.some(Boolean));
  return h('div', { className: 'card ipsec-compare' },
    cardHead({ iconName: 'arrows-exchange', title: t('Tunnels side by side'), subtitle: t('Highlighted: a setting that most tunnels do not have') }),
    h('div', { className: 'card-body py-2' },
      odd.length
        ? h('span', { className: 'text-warning' }, tn('{n} setting differs: {list}', '{n} settings differ: {list}', odd.length, { list: odd.map(r => t(r.label)).join(', ') }))
        : h('span', { className: 'text-success' }, t('All tunnels are set up alike.'))),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
      h('thead', {}, h('tr', {}, h('th', {}), conns.map(c => h('th', {}, h('span', { className: 'd-inline-flex align-items-center gap-2 text-nowrap' },
        h('span', { className: `status-dot status-${c.state === 'ESTABLISHED' ? 'green' : 'red'}` }),
        linkButton(connTitle(c), () => data.open(c), { title: t('Show everything about {name}', { name: connTitle(c) }) }, 'fw-bold')))))),
      h('tbody', {}, table.map(({ label, values, differs, cell }) => h('tr', {},
        h('th', { scope: 'row', className: 'text-secondary fw-normal text-nowrap' }, t(label)),
        conns.map((c, i) => h('td', { className: differs[i] ? 'bg-warning-lt ipsec-differs' : '' }, values[i] == null ? muted('–') : cell ? cell(c) : mono(values[i]))))))))); 
}
