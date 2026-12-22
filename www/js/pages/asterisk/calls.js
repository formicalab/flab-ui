// The recent calls, from the CDR file cdr_csv writes (reply of `flab.asterisk calls`), newest first (the calls in progress are in activecalls.js; both are sections of the Overview):
// start, end, direction, who called whom, how it ended and for how long. The direction needs to know which endpoints are trunks, so the PJSIP reply is read too.
import { h } from '../../core/dom.js';
import { badge, button, emptyState, mono, muted } from '../../core/ui.js';
import { fmtSpan } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { directionOf, filterCalls, groupCalls, partiesOf, resultOf, stamp, summarize, trunkNames } from './callsmodel.js';
import { acard, dataTable, directionTag } from './parts.js';
import { rerender, state } from './state.js';

// A number with, under it, the name and the endpoint that carried the call.
const party = (number, name, via) => h('div', {}, h('div', { className: 'font-monospace' }, number), name || via ? h('div', { className: 'text-secondary small' }, [name, via].filter(Boolean).join(' · ')) : null);

// Why nothing is listed, and what to do about it.
function nothingToShow(c) {
  if (!c.installed) return emptyState('Asterisk is not installed on this router.');
  if (!c.csv) {
    return emptyState('No call history: Asterisk has no CDR backend. Install the asterisk-cdr-csv package (it provides cdr_csv.so), set unanswered=yes in cdr.conf to keep missed calls, and reload Asterisk.');
  }
  return emptyState('No call has been logged yet. The history is kept in RAM, so it starts empty after every reboot.');
}

// The recent calls card, or why there is none.
export function historyView(c, pjsip) {
  const all = groupCalls(c.entries);
  if (!all.length) return [nothingToShow(c)];
  const trunks = trunkNames(pjsip);
  const shown = filterCalls(all, trunks, state.ckind, state.cq);
  const s = summarize(shown);
  const rows = shown.map(call => {
    const p = partiesOf(call);
    const dir = directionOf(call, trunks);
    const [word, kind] = resultOf(call.disposition);
    return h('tr', { title: call.legs > 1 ? t('{n} CDR lines make this call', { n: call.legs }) : '' },
      h('td', { className: 'text-nowrap' }, stamp(call.start)),
      h('td', { className: 'text-nowrap' }, call.end != null ? stamp(call.end, call.start) : muted('–')),
      h('td', { className: 'text-nowrap' }, dir ? directionTag(dir) : muted('–')),
      h('td', {}, party(p.from, p.fromName, p.fromVia)),
      h('td', {}, party(p.to, '', p.toVia)),
      h('td', {}, badge(word, kind, call.disposition)),
      h('td', { className: 'text-nowrap num' }, call.duration != null ? fmtSpan(call.duration) : '–'),
      h('td', { className: 'text-nowrap num' }, call.duration != null ? fmtSpan(Math.max(0, call.duration - (call.billsec ?? 0))) : '–'),
      h('td', { className: 'text-nowrap num' }, call.billsec ? fmtSpan(call.billsec) : muted('–')));
  });
  // Resets the filter and the command-bar controls that show it.
  const clearFilters = () => {
    state.cq = '';
    state.ckind = 'all';
    const search = document.querySelector('.ast-calls-search');
    if (search) { search.querySelector('input').value = ''; search.classList.remove('has-value'); }
    const kind = document.querySelector('.ast-calls-kind');
    if (kind) kind.value = 'all';
    rerender();
  };
  const note = h('div', { className: 'card-body border-bottom text-secondary vstack gap-1' },
    h('div', {}, [
      tn('{n} call', '{n} calls', s.calls),
      t('{n} answered', { n: s.answered }),
      t('{n} missed', { n: s.missed }),
      t('{n} failed', { n: s.failed }),
      t('{dur} talking', { dur: fmtSpan(s.talk) }),
    ].join(' · ')),
    h('div', {}, t('The history is the file'), ' ', mono(c.file), ` (${tn('{n} line read', '{n} lines read', c.entries.length)}${c.truncated ? t(', the oldest ones left out') : ''}). `,
      t('It lives in RAM: it is emptied by a reboot and trimmed to the last 5000 lines every night.')));
  return [
    acard('clock-history', 'Recent calls', [note,
      // "Start" and "Ringing" are column headings here, not the button and the state, so they have keys of their own.
      dataTable([t('Start{column}', { column: '' }), 'End', 'Direction', 'From', 'To', 'Result', 'Duration', t('Ringing{column}', { column: '' }), 'Talking'],
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 9, className: 'text-secondary py-3' },
          h('span', { className: 'd-inline-flex flex-wrap align-items-center gap-2' }, t('No call matches the filter.'), button('Clear filters', 'x-lg', clearFilters))))), 'table-hover')], { subtitle: t('{shown} of {total} calls', { shown: shown.length, total: all.length }) }),
  ];
}
