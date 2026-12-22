// The sign-ins view of the Logs page: stat cards with the numbers that matter, the web sessions open now, and the recent sign-ins and failures, from `flab.system access`.
// The web sign-ins are the ones the sign-in page reported to the system log (neither rpcd nor uhttpd logs a sign-in), so they carry no address and a client that calls
// /ubus without the page is not in them; the SSH ones are dropbear's own lines of the system log. Tabler only.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, cardHead, muted, statCard, statCards } from '../../core/ui.js';
import { copyValue } from '../../core/clipboard.js';
import { t } from '../../core/i18n.js';
import { appLocale } from '../../core/format.js';

const EVENTS_SHOWN = 30;

// A length of time in the largest sensible unit: "40 s", "14 min", "3 h", "2 days".
const span = s => (s < 60 ? `${Math.max(0, Math.round(s))} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : t('{n} days', { n: Math.round(s / 86400) }));
const agoText = (at, now) => (now - at < 5 ? t('just now') : t('{dur} ago', { dur: span(now - at) }));

// The clock time of an event, with the date when it is not from today.
function clock(at) {
  const d = new Date(at * 1000);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(appLocale()) : d.toLocaleString(appLocale());
}

// The sign-ins of both kinds, newest first, with each run of the same sign-in (same result, user, how and address) as one row with its count: a script that signs in
// again and again is one line, not the whole table.
function grouped(events) {
  const out = [];
  for (const e of [...events].sort((a, b) => b.t - a.t)) {
    const last = out.at(-1);
    if (last && last.ok === e.ok && last.user === e.user && last.via === e.via && last.method === e.method && last.from === e.from) last.count++;
    else out.push({ ...e, count: 1 });
  }
  return out;
}

// The four stat cards: who is in, the failures of the last 24 hours by way in, and the last successful sign-in.
function summary({ sessions, web, ssh, now }, events) {
  const users = [...new Set(sessions.map(s => s.user ?? t('unknown user')))];
  const last = events.find(e => e.ok);
  const failures = (label, iconName, n) => statCard(label, n ?? 0, 'in the last 24 hours', { iconName, tone: n ? 'danger' : 'success', valueClass: n ? 'text-danger' : 'text-success' });
  return statCards(
    statCard('Signed in now', sessions.length, users.length ? users.join(', ') : 'no web session is open', { iconName: 'person' }),
    failures('Failed web sign-ins', 'globe2', web?.failed_24h),
    failures('Failed SSH sign-ins', 'key', ssh?.failed_24h),
    statCard('Last sign-in', last ? agoText(last.t, now) : '–', last ? `${last.user ?? t('unknown')} · ${last.via === 'ssh' ? `SSH (${last.method})` : t('web page')}` : 'none in the log', { iconName: 'clock' }));
}

// The sessions of the web UI as a list: who, and for how long the session lasts without activity.
function sessionCard(sessions) {
  return h('div', { className: 'card h-100' }, cardHead({ iconName: 'person', title: 'Web sessions', subtitle: t('{n} open', { n: sessions.length }) }),
    sessions.length
      ? h('div', { className: 'list-group list-group-flush' }, sessions.map(s =>
        h('div', { className: 'list-group-item d-flex align-items-center gap-2' },
          h('span', { className: 'status-dot status-green flex-shrink-0' }), h('strong', {}, s.user ?? t('unknown user')),
          h('span', { className: 'ms-auto text-secondary small text-nowrap', title: t('Time left before the session ends if nothing is done') }, s.expires_in != null ? t('{dur} left idle', { dur: span(s.expires_in) }) : ''))))
      : h('div', { className: 'card-body text-secondary' }, t('No web session is open.')));
}

// What the way in looks like: the web page or SSH with its method.
const through = e => h('span', { className: 'd-inline-flex align-items-center gap-1 text-nowrap' },
  icon(e.via === 'ssh' ? 'key' : 'globe2', 14, 'text-secondary'), e.via === 'ssh' ? `SSH · ${e.method}` : t('Web page'));

// One sign-in as a table row.
const eventRow = (e, now) => h('tr', {},
  h('td', { className: 'text-nowrap', title: new Date(e.t * 1000).toLocaleString(appLocale()) }, agoText(e.t, now), h('div', { className: 'text-secondary small' }, clock(e.t))),
  h('td', {}, e.ok ? badge('signed in', 'success') : badge('failed', 'danger')),
  h('td', {}, e.user ?? muted(e.unknown_user ? 'unknown user' : e.via === 'web' ? 'not a valid name' : '–')),
  h('td', {}, through(e)),
  h('td', { title: e.from ? '' : t('The web page cannot see its own address') }, e.from ? copyValue(e.from) : muted('–'),
    e.count > 1 ? h('span', { className: 'badge bg-secondary-lt ms-2', title: t('The same sign-in this many times in a row') }, `×${e.count}`) : null));

// The history: the failing SSH addresses over the table.
function historyCard(events, ssh, now) {
  const failing = ssh?.sources?.length
    ? h('div', { className: 'card-body border-bottom d-flex flex-wrap align-items-center gap-3 small' }, h('span', { className: 'text-secondary' }, t('SSH addresses that failed most:')),
      ssh.sources.map(s => h('span', { className: 'd-inline-flex align-items-center gap-1', title: t('last {when}', { when: new Date(s.last * 1000).toLocaleString(appLocale()) }) },
        copyValue(s.from), badge(`×${s.count}`, 'danger'))))
    : null;
  return h('div', { className: 'card overflow-hidden h-100' }, cardHead({ iconName: 'journal-text', title: 'Recent sign-ins and failures', subtitle: t('the newest {shown} of {total}', { shown: Math.min(events.length, EVENTS_SHOWN), total: events.length }) }),
    h('div', {}, failing,
      events.length
        ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter card-table' },
          h('thead', {}, h('tr', {}, [['When', '11rem'], ['Result', '7rem'], ['User', ''], ['Through', '11rem'], ['From', '']].map(([lbl, w]) => h('th', { style: w ? `width: ${w}` : '' }, t(lbl))))),
          h('tbody', {}, events.slice(0, EVENTS_SHOWN).map(e => eventRow(e, now)))))
        : h('div', { className: 'card-body text-secondary' }, t('The system log holds no sign-in.'))));
}

// The view. `access` is the reply of flab.system access.
export function accessView(access) {
  const { sessions, web, ssh, now } = access;
  const events = grouped([...(web?.events ?? []).map(e => ({ ...e, via: 'web' })), ...(ssh?.events ?? []).map(e => ({ ...e, via: 'ssh' }))]);
  return [
    summary(access, events),
    h('div', { className: 'row g-3' },
      h('div', { className: 'col-12 col-xl-3' }, sessionCard(sessions)),
      h('div', { className: 'col-12 col-xl-9' }, historyCard(events, ssh, now))),
    h('p', { className: 'text-secondary small mb-0 d-flex gap-2' }, icon('info-circle', 14, 'flex-shrink-0 mt-1'),
      h('span', {}, t('The sign-in page reports its own sign-ins and refusals to the router\'s log (rpcd and uhttpd record none), so those lines have no address, and anyone who calls the router\'s /ubus without the page is not in them. '),
        t('The SSH lines are the SSH server\'s own. The log is a ring buffer in memory: it goes back only as far as the buffer does and is empty after a reboot.'))),
  ];
}
