// The path tools' views: the live mtr table (loss, delay and a trend for every hop, with plain-language findings) and the
// line that names the network of a traceroute hop. The meaning of the output comes from pathmodel.js; the views are repainted
// every time new output arrives, so the table fills in and the figures move while mtr runs.
import { copyButton } from '../../core/clipboard.js';
import { h } from '../../core/dom.js';
import { badge, mono, muted, trend } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { fmtMs } from './diagmodel.js';
import { asName, asPath, lossKind, mtrReport, networkNotes, networkSegments, parseAsn, parseMtr, pathNotes } from './pathmodel.js';
import { banner, findingList, tableFrame } from './parts.js';
import { appLocale } from '../../core/format.js';

// The cell of a hop's loss: the percentage with a small bar, in the color of its kind. A silent hop shows "no reply" and a
// rate-limited one says why its loss is not a fault.
function lossCell(hop, hops) {
  const kind = lossKind(hop, hops);
  if (hop.lossPct == null) return muted('–');
  if (kind === 'silent') return h('span', { className: 'text-secondary', title: t('This router does not answer probes addressed to itself, but the hops after it do, so the path works') }, t('no reply'));
  const [tone, text, bar] = { danger: ['bad', 'text-danger fw-bold', 'bg-danger'], warning: ['warn', 'text-warning', 'bg-warning'], limited: ['limited', 'text-secondary', 'bg-secondary'] }[kind] ?? ['', '', 'bg-secondary'];
  return h('span', { className: `rt-loss ${tone} ${text} d-inline-flex align-items-center gap-2 font-monospace`, title: kind === 'limited' ? t('This router limits how fast it answers; the later hops lose less, so the path itself is fine') : '' },
    `${hop.lossPct}%`, h('span', { className: 'progress progress-sm', style: 'width: 3rem' }, h('span', { className: `progress-bar ${bar}`, style: `width:${Math.min(100, hop.lossPct)}%` })));
}

// A number of milliseconds, or a dash.
const ms = v => (v == null ? muted('–') : fmtMs(v));

// The cell of a hop's router: its name over its address (and the network, with AS lookups), or "no reply".
function routerCell(hop, asn) {
  if (!hop.addr) return muted(t('no reply'));
  const more = hop.addrs.length > 1 ? muted(` +${hop.addrs.length - 1}`) : null;
  return h('div', { className: 'vstack gap-1' }, h('div', { className: 'd-flex flex-column align-items-start' },
    hop.name ? [h('span', { className: 'rt-rname fw-bold', title: hop.name }, hop.name), h('span', { className: 'rt-raddr text-secondary font-monospace' }, hop.addr, more)] : h('span', {}, mono(hop.addr), more),
    asn ? asnLine(asn, hop.addr) : null));
}

// The mtr result: the findings, the networks the path crosses, then a row per hop with its loss, last, average, best and
// worst delay and a trend chart. Without any hop yet it says it is waiting for the first. With AS lookups the network of each
// router shows under its address, the route strip groups the hops by network with the delay each adds, the findings place
// delay and loss in a network, and a finished run can be copied as a plain-text report.
export function mtrBody(job) {
  const m = parseMtr(job.text, job.running);
  if (m.error && !m.hops.length) return banner(t('mtr failed: {error}', { error: m.error }));
  const asn = job.asn ? parseAsn(job.text) : null;
  const segments = asn?.any ? networkSegments(m.hops, asn) : [];
  const netNotes = networkNotes(segments, m.hops, job.running);
  // A delay jump placed in a network replaces the one that only names two hops.
  const notes = [...pathNotes(m.hops, job.running).filter(n => !(n.kind === 'jump' && netNotes.some(x => x.kind === 'jump'))), ...netNotes];
  const dest = m.hops.at(-1);
  const rows = m.hops.map(hop => h('tr', { className: hop === dest && m.reached ? 'rt-hit table-success' : '' },
    h('td', { className: 'text-end font-monospace' }, String(hop.n)),
    h('td', {}, routerCell(hop, asn)),
    h('td', {}, lossCell(hop, m.hops)),
    h('td', { className: 'text-end' }, String(hop.sent)),
    h('td', { className: 'text-end' }, ms(hop.last)), h('td', { className: 'text-end' }, ms(hop.avg)), h('td', { className: 'text-end' }, ms(hop.best)), h('td', { className: 'text-end' }, ms(hop.worst)),
    h('td', { className: 'text-end' }, ms(hop.stdev)),
    h('td', {}, hop.history.length > 2 ? h('div', { style: 'width: 7rem' }, trend(hop.history, { label: t('Delay of hop {n}', { n: hop.n }), height: '1.5rem' })) : null)));
  return h('div', { className: 'vstack gap-3' },
    findingList(notes),
    routeStrip(segments, asn?.pending),
    tableFrame(h('table', { className: 'table table-vcenter table-hover card-table mb-0 text-nowrap rt-trace rt-mtrtable' },
      h('thead', {}, h('tr', {}, [t('Hop'), t('Router'), t('Loss'), t('Sent'), t('Last'), t('Average'), t('Best'), t('Worst'), t('Spread'), t('Delay over time')].map((c, i) => h('th', { className: [0, 3, 4, 5, 6, 7, 8].includes(i) ? 'text-end' : '' }, c)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 10, className: 'text-secondary' }, job.running ? t('Waiting for the first hop…') : t('No hops')))))),
    !job.running && m.hops.length ? h('div', { className: 'rt-actions rt-mtr-actions btn-list' }, copyButton(mtrReport({ host: job.host, command: job.command, when: new Date(job.t0).toLocaleString(appLocale()), hops: m.hops, asn, segments, notes }), t('Copy report'))) : null);
}

// The route strip: one card per network the path crosses, from the router to the destination, with the hops inside it, the
// delay it adds and a bar of its share of the whole delay. A card turns amber when loss starts inside it; hops that never
// answer between two networks are a plain card of their own. Null until a hop has network data. `pending` says lookups
// are still running.
function routeStrip(segments, pending) {
  if (!segments.some(s => !s.gap)) return null;
  const total = Math.max(1, ...segments.map(s => s.endMs ?? 0));
  const range = s => (s.first === s.last ? t('hop {n}', { n: s.first }) : t('hops {first}–{last}', { first: s.first, last: s.last }));
  const cards = segments.flatMap((s, i) => {
    const arrow = i ? [h('span', { className: 'align-self-center text-secondary' }, '→')] : [];
    if (s.gap) return [...arrow, h('div', { className: 'rt-route-card gap card card-sm bg-transparent', title: t('These routers never answer, so their network is unknown') },
      h('div', { className: 'card-body py-2 px-3 d-flex flex-column justify-content-center' }, h('span', { className: 'text-secondary' }, t('no reply')), h('span', { className: 'small font-monospace text-secondary' }, range(s))))];
    const tip = [s.prefix, s.registry, s.short, s.hops.map(x => x.addr).filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    return [...arrow, h('div', { className: `rt-route-card card card-sm ${s.loss ? 'lossy' : ''}`.trim(), title: tip },
      h('div', { className: `card-status-start ${s.loss ? 'bg-warning' : 'bg-primary'}` }),
      h('div', { className: 'card-body py-2 px-3 vstack gap-1' },
        h('div', { className: 'text-break' }, s.unannounced ? muted(t('not announced')) : badge(`AS${s.asn}`, 'info'), ' ', h('strong', {}, s.unannounced ? s.netname : s.org ?? s.short ?? ''), s.country ? h('span', { className: 'text-secondary' }, ` · ${s.country}`) : null),
        h('div', { className: 'small font-monospace text-secondary' }, range(s), s.addMs >= 0.05 ? ` · +${fmtMs(s.addMs)}` : '', s.loss ? h('span', { className: 'text-warning fw-bold' }, ` · ${t('{pct}% loss', { pct: s.loss.pct })}`) : null),
        s.addMs >= 0.05 ? h('div', { className: 'progress progress-sm' }, h('div', { className: 'progress-bar', style: `width:${Math.max(3, s.addMs / total * 100).toFixed(0)}%` })) : null))];
  });
  return h('div', { className: 'rt-route d-flex align-items-stretch flex-wrap gap-2' }, cards, pending ? muted(t('looking up…')) : null);
}

// The line under a traceroute hop's address that names its network: the AS number with the organization and country; for
// an address no AS announces, the network name the registry lists it under ("not announced · VODAFONE-IT · IT"), or
// "no AS data" when even that is unknown. `asn` is parseAsn's result. Null for an address that was not looked up.
export function asnLine(asn, addr) {
  const e = asn?.byAddr.get(addr);
  if (!e) return asn?.pending ? h('span', { className: 'rt-asn d-block small text-secondary' }, t('looking up…')) : null;
  if (!e.asn && e.net) return h('span', { className: 'rt-asn d-block small text-secondary', title: t('No AS announces this address. The registry lists {range} as {netname}.', { range: e.net.range ?? t('its range'), netname: `${e.net.netname}${e.net.descr ? ` (${e.net.descr})` : ''}` }) }, `${t('not announced')} · `, h('strong', {}, e.net.netname), e.net.country ? ` · ${e.net.country}` : '');
  if (!e.asn) return h('span', { className: 'rt-asn d-block small text-secondary' }, t('no AS data'));
  const { org, short } = asName(e.name);
  return h('span', { className: 'rt-asn d-block small', title: [e.prefix, e.registry, short].filter(Boolean).join(' · ') }, badge(`AS${e.asn}`, 'info'), ' ', org ?? short ?? '', e.country ? h('span', { className: 'text-secondary' }, ` · ${e.country}`) : null);
}

// The networks the traceroute crossed, as a chain of badges from the first to the last: "AS30722 Fastweb → AS13335 Cloudflare".
// Null until at least one hop has AS data.
export function asPathView(hops, asn) {
  const path = asPath(hops, asn);
  if (!path.length) return null;
  const parts = [];
  path.forEach((p, i) => {
    if (i) parts.push(h('span', { className: 'text-secondary' }, '→'));
    parts.push(h('span', { title: p.country ?? '' }, badge(`AS${p.asn}`, 'info'), ' ', p.name ?? ''));
  });
  return h('div', { className: 'rt-aspath d-flex align-items-center flex-wrap gap-2' }, h('span', { className: 'text-secondary' }, tn('Crosses {n} network:', 'Crosses {n} networks:', path.length)), parts);
}
