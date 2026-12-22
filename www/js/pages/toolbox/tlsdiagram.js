// The drawn views of a TLS certificate check: the chain as a diagram (each certificate a card, joined by "signed by"
// arrows, with a plain card where the server did not send an issuer) and an expiry timeline (every certificate's validity
// on one date axis with a marker for today). Both are built from parseTls's result (diagmodel.js) and say nothing the
// certificate cards below them do not, but show it at a glance.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { day } from './parts.js';

// Milliseconds in a day.
const DAY = 86400000;

// The common name of a subject or issuer line ("CN = example.com", "C = US, O = Let's Encrypt, CN = R3" or "/CN=example.com"),
// otherwise the whole text.
const cn = text => (String(text ?? '').match(/CN\s*=\s*([^,/]+)/)?.[1] ?? String(text ?? '')).trim();

// The state of a certificate's dates: 'bad' when expired, 'warn' within 14 days of the end, 'soon' within 60 days, else 'ok'.
function dateState(c, now) {
  if (c.notAfter == null) return 'ok';
  if (c.notAfter < now) return 'bad';
  if (c.notBefore != null && c.notBefore > now) return 'bad';
  const left = (c.notAfter - now) / DAY;
  return left <= 14 ? 'warn' : left <= 60 ? 'soon' : 'ok';
}

// The words under a certificate's name: how long it is still valid, or since when it has not been.
function validity(c, now) {
  if (c.notAfter == null) return t('validity unknown');
  if (c.notBefore != null && c.notBefore > now) return t('not valid until {date}', { date: day(c.notBefore) });
  if (c.notAfter < now) return t('expired {n} days ago', { n: Math.floor((now - c.notAfter) / DAY) });
  return t('{n} days left', { n: Math.floor((c.notAfter - now) / DAY) });
}

// The colour of the status strip of a certificate's box, by the state of its dates (the same states the expiry timeline's bars use).
const STRIP = { ok: 'bg-success', soon: 'bg-warning', warn: 'bg-danger', bad: 'bg-danger' };
const BAR = { ok: 'bg-success text-success-fg', soon: 'bg-warning text-warning-fg', warn: 'bg-warning text-warning-fg', bad: 'bg-danger text-danger-fg' };

// One certificate as a box of the diagram.
function node(c, now) {
  const state = dateState(c, now);
  return h('div', { className: `rt-cd-node card card-sm ${c.n === 0 ? 'leaf' : ''} ${state}` },
    h('div', { className: `card-status-start ${STRIP[state]}` }),
    h('div', { className: 'card-body py-2 vstack gap-1' },
      h('div', { className: 'd-flex align-items-center flex-wrap gap-2 text-break' }, badge(c.role, c.n === 0 ? 'info' : ''), h('strong', {}, cn(c.subject))),
      h('div', { className: 'small text-break' }, c.selfSigned ? t('signs itself') : t('issued by {issuer}', { issuer: cn(c.issuer) }), ' · ', validity(c, now)),
      h('div', { className: 'small text-secondary text-break' }, [c.key, c.sigalg ? t('signed with {alg}', { alg: c.sigalg }) : null].filter(Boolean).join(' · '))));
}

// The arrow between two boxes: the certificate above is signed by the one below.
const arrow = () => h('div', { className: 'd-flex align-items-center justify-content-center gap-1 py-1 text-secondary small' }, icon('arrow-down'), h('span', {}, t('signed by')));

// A plain box for an issuer the server did not send. `trusted` says the router's CA store knows it (the usual case for a
// root, which servers leave out), otherwise it is a missing link.
const missing = (issuer, trusted) => h('div', { className: `rt-cd-node missing card card-sm bg-transparent ${trusted ? 'trusted' : 'warn border-warning'}` },
  h('div', { className: 'card-body py-2 vstack gap-1' },
    h('div', { className: 'd-flex align-items-center flex-wrap gap-2 text-break' }, badge(trusted ? t('Root, not sent') : t('Not sent'), trusted ? '' : 'warning'), h('strong', {}, cn(issuer))),
    h('div', { className: 'small text-secondary text-break' }, trusted ? t('The router knows this authority, so the server does not need to send it.') : t('The server did not send this certificate, so a client may not be able to build the chain.'))));

// The chain as a diagram, top to bottom: the server's certificate, then each issuer. A gap in the chain (a certificate that
// the next one did not issue) and an end that does not reach a root are drawn as boxes with no status strip. `tls` is parseTls's result.
export function chainDiagram(tls, now = Date.now()) {
  if (!tls.chain.length) return null;
  const parts = [];
  tls.chain.forEach((c, i) => {
    parts.push(node(c, now));
    if (tls.gaps.includes(i)) parts.push(arrow(), missing(c.issuer, false));
    else if (i + 1 < tls.chain.length) parts.push(arrow());
  });
  const last = tls.chain.at(-1);
  if (!last.selfSigned && !tls.gaps.includes(tls.chain.length - 1)) parts.push(arrow(), missing(last.issuer, tls.verify?.code === 0));
  return h('div', { className: 'rt-cdiagram d-flex flex-column' }, parts);
}

// The expiry timeline: a row for each certificate with a bar from the day it became valid to the day it ends, on one date
// axis that also holds today (a vertical marker). The bar's color follows the state of the dates (dateState).
export function expiryTimeline(tls, now = Date.now()) {
  const certs = tls.chain.filter(c => c.notBefore != null && c.notAfter != null);
  if (!certs.length) return null;
  const lo0 = Math.min(now, ...certs.map(c => c.notBefore)), hi0 = Math.max(now, ...certs.map(c => c.notAfter));
  const pad = Math.max(DAY, (hi0 - lo0) * 0.03);
  const lo = lo0 - pad, hi = hi0 + pad;
  // The position of a time on the timeline, in percent.
  const pos = ms => ((ms - lo) / (hi - lo)) * 100;
  // A row of the timeline: the label column and the track column.
  const line = (label, track, cls = '') => h('div', { className: `${cls} row g-2 align-items-center` }, h('div', { className: 'col-sm-3 small d-flex flex-column text-truncate' }, label), h('div', { className: 'col-sm-9' }, track));
  const rows = certs.map(c => line([h('strong', { className: 'text-truncate', title: c.subject }, cn(c.subject)), h('span', { className: 'text-secondary' }, c.role)],
    h('div', { className: 'progress position-relative', style: 'height: 1.7rem' },
      h('div', { className: `rt-tl-bar progress-bar ${BAR[dateState(c, now)]} ${dateState(c, now)}`, style: `margin-left:${pos(c.notBefore).toFixed(2)}%;width:${(pos(c.notAfter) - pos(c.notBefore)).toFixed(2)}%;min-width:4px`, title: t('{from} to {to}', { from: day(c.notBefore), to: day(c.notAfter) }) },
        h('span', { className: 'px-2 fs-6' }, validity(c, now))),
      h('div', { className: 'rt-tl-now position-absolute top-0 bottom-0 bg-primary', style: `left:${pos(now).toFixed(2)}%;width:2px` })), 'rt-tl-row'));
  // The word "today" is left out where it would sit on top of an end date (which is then today itself).
  const todayAt = pos(now);
  return h('div', { className: 'rt-timeline vstack gap-2' },
    line(null, h('div', { className: 'position-relative d-flex justify-content-between font-monospace small text-secondary' }, h('span', {}, day(lo0)),
      todayAt > 12 && todayAt < 88 ? h('span', { className: 'position-absolute translate-middle-x text-primary fw-semibold', style: `left:${todayAt.toFixed(2)}%` }, t('today')) : null, h('span', {}, day(hi0)))),
    rows);
}
