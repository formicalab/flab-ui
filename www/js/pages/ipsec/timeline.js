// When the keys of every tunnel are renewed next: one line per connection with the IKE SA's rekey, each child SA's rekey
// and its hard expiry. The first hour gets most of the width, as data keys live for under an hour.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { cardHead } from '../../core/ui.js';
import { fmtSpan } from '../../core/format.js';
import { connTitle } from './names.js';

const HOUR = 3600;
const FIRST = 62;  // % of the width given to the first hour

// The renewals of a connection as [{ s, kind: 'ike' | 'child' | 'expiry', label }].
function events(conn) {
  const name = connTitle(conn);
  const out = conn.ike?.rekey_time != null ? [{ s: conn.ike.rekey_time, kind: 'ike', label: t('{name}: new control keys (IKE) in {time}', { name, time: fmtSpan(conn.ike.rekey_time) }) }] : [];
  for (const child of conn.children) for (const sa of child.sas) {
    if (sa.rekey_time != null) out.push({ s: sa.rekey_time, kind: 'child', label: t('{name}: new data keys ({child}) in {time}', { name, child: child.name, time: fmtSpan(sa.rekey_time) }) });
    if (sa.life_time != null) out.push({ s: sa.life_time, kind: 'expiry', label: t('{name}: {child} expires in {time} if not renewed', { name, child: child.name, time: fmtSpan(sa.life_time) }) });
  }
  return out;
}

// The timeline of those renewals (layout in the file header), or null when no connection has one ahead.
export function rekeyCard(conns) {
  const rows = conns.map(c => [c, events(c)]).filter(([, list]) => list.length);
  if (!rows.length) return null;
  const all = rows.flatMap(([, list]) => list);
  const end = Math.max(4 * HOUR, ...all.map(e => e.s));
  const at = s => (s <= HOUR ? s / HOUR * FIRST : FIRST + (s - HOUR) / (end - HOUR) * (100 - FIRST));
  const ticks = [[0, t('now')], [900, '15m'], [1800, '30m'], [2700, '45m'], [HOUR, '1h'], ...(end > 2.5 * HOUR ? [[2 * HOUR, '2h']] : []), [end, fmtSpan(end)]];
  const next = all.filter(e => e.kind !== 'expiry').sort((a, b) => a.s - b.s)[0];
  const mark = (kind, left, title) => h('span', { className: `ipsec-mark ipsec-mark-${kind}`, style: `left:${left}%`, title, role: 'img', ariaLabel: title });
  const legend = (kind, label) => h('span', { className: 'd-inline-flex align-items-center gap-2' }, h('span', { className: `ipsec-mark ipsec-mark-${kind} position-static` }), label);
  const line = (label, track) => h('div', { className: 'ipsec-timeline-row d-flex align-items-center gap-3' },
    h('div', { className: 'ipsec-timeline-name small fw-medium text-truncate' }, label), track);
  return h('div', { className: 'card ipsec-timeline' },
    cardHead({ iconName: 'clock-history', title: t('Key renewals ahead'), subtitle: next ? t('Next: {what}', { what: next.label }) : t('no tunnel is up') }),
    h('div', { className: 'card-body' },
      rows.map(([c, list]) => line(connTitle(c), h('div', { className: 'ipsec-track flex-fill' }, list.map(e => mark(e.kind, at(e.s), e.label))))),
      line('', h('div', { className: 'ipsec-axis flex-fill small text-secondary' }, ticks.map(([s, label]) => h('span', { style: `left:${at(s)}%` }, label))))),
    h('div', { className: 'card-footer small text-secondary d-flex flex-wrap gap-3' },
      legend('child', t('new data keys (Phase 2)')), legend('ike', t('new control keys (Phase 1)')), legend('expiry', t('hard expiry')),
      h('span', { className: 'ms-auto' }, t('Renewals replace keys without interrupting traffic.'))));
}
