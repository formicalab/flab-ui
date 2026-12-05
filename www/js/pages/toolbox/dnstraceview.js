// The DNS trace's page: the path a lookup takes from the root servers down to the server that answers, drawn as a Tabler timeline
// with one card per query (who was asked, how long it took, the referral or the answer, the DNSSEC records that came with
// it), a bar that shows where the time went, and what the router's own resolver says at the end. The meaning of the output
// comes from dnstracemodel.js; the view is repainted every time new output arrives, so a trace that is still running shows
// the steps so far and a spinner on the marker of the one being asked.
import { copyButton } from '../../core/clipboard.js';
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { alert, badge, mono, spinner } from '../../core/ui.js';
import { fmtMs } from './diagmodel.js';
import { dnsTraceReport, parseDnsTrace, stepVerdict, zoneLabel } from './dnstracemodel.js';
import { cardHead, day, fold, working } from './parts.js';

// The visual kind of a step (its colour class and the Tabler tint of its marker and timing segment): referral, answer, alias, negative,
// failure or running.
const KIND_CLASS = { referral: 'ref', answer: 'ans', cname: 'alias', nxdomain: 'neg', nodata: 'neg', refused: 'bad', servfail: 'bad', timeout: 'bad', error: 'bad', running: 'run' };
const TINT = { ref: 'bg-info-lt', ans: 'bg-success-lt', alias: 'bg-warning-lt', neg: 'bg-warning-lt', bad: 'bg-danger-lt', run: 'bg-info-lt' };

// A line of a step's card.
const line = (...kids) => h('div', { className: 'small' }, ...kids);

// The records of an answer as a small table: type, time to live and data.
function recordsTable(records) {
  return h('table', { className: 'table table-sm table-borderless table-vcenter w-auto mb-0 small' }, h('tbody', {}, records.map(r => h('tr', {},
    h('td', {}, badge(r.type, '')), h('td', { className: 'text-secondary font-monospace' }, `${r.ttl} s`), h('td', { className: 'font-monospace text-break' }, r.data)))));
}

// The name servers of a referral as badges (a tick marks one whose address came with the referral), the first few shown and
// the rest behind a fold.
function nameServers(list, key) {
  // The badge of one name server, marked when its address came from a glue record in the referral.
  const chipOf = ns => h('span', { className: `badge badge-outline font-monospace rt-ns${ns.glue.length ? ' glued' : ''}`, title: ns.glue.length ? `${ns.name} (address in the referral: ${ns.glue.join(', ')})` : `${ns.name} (no address in the referral)` }, ns.name.replace(/\.$/, ''), ns.glue.length ? h('span', { className: 'text-success ms-1' }, '✓') : null);
  const head = list.slice(0, 6), rest = list.slice(6);
  return h('div', { className: 'vstack gap-2' }, h('div', { className: 'badge-list' }, head.map(chipOf)),
    rest.length ? fold(`tb-ns-${key}`, `+${rest.length} more`, h('div', { className: 'badge-list' }, rest.map(chipOf)), { cls: 'rt-nsmore' }) : null);
}

// A line about DNSSEC: an icon and the words, in the colour of how good the news is.
const security = (kind, name, text) => h('div', { className: `rt-sec ${kind} d-flex align-items-start gap-2 small ${kind === 'ok' ? 'text-success' : 'text-secondary'}` }, icon(name, 16, 'flex-shrink-0'), text);

// What a referral says about DNSSEC: a signed delegation (a DS record for the zone below), or an unsigned one.
function delegationSecurity(step) {
  if (step.signedDelegation) {
    const d = step.ds[0];
    return security('ok', 'shield-check', `Signed delegation: DS record for ${zoneLabel(step.delegatedTo)} (key tag ${d.tag}, ${d.algorithm}, ${d.digest}).`);
  }
  return security('none', 'shield-lock', `Unsigned delegation: no DS record for ${zoneLabel(step.delegatedTo)}, so the chain of trust ends here.`);
}

// What a final answer says about DNSSEC: the signatures that came with it.
function answerSecurity(step) {
  if (!step.signed) return security('none', 'shield-lock', 'The answer is not signed.');
  const s = step.signatures[0];
  return security('ok', 'shield-check', s ? `Signed by ${s.signer.replace(/\.$/, '')} (key tag ${s.tag}, ${s.algorithm}), valid until ${day(s.expires)}.` : 'The negative answer is signed.');
}

// The body of one step's card, by what the server answered.
function stepBody(step) {
  if (step.kind === 'running') return working('Waiting for the answer…');
  if (step.kind === 'referral') {
    return h('div', { className: 'vstack gap-2' },
      line(`Does not know the answer, but ${step.nameServers.length} name server${step.nameServers.length === 1 ? '' : 's'} for `, h('strong', {}, zoneLabel(step.delegatedTo)), ' do:'),
      nameServers(step.nameServers, step.n), delegationSecurity(step),
      step.lookup ? line(h('span', { className: 'text-secondary' }, step.lookup.address ? `No address for ${step.server.replace(/\.$/, '')} came with the referral, so the router's resolver was asked for it${step.lookup.ms != null ? ` (${step.lookup.ms} ms)` : ''}: ${step.lookup.address}.` : 'Its address could not be found.')) : null);
  }
  if (step.kind === 'answer' || step.kind === 'cname') {
    return h('div', { className: 'vstack gap-2' }, line(step.kind === 'cname' ? 'The name is an alias; the answer names the real one:' : step.authoritative ? 'The authoritative answer:' : 'The answer:'),
      recordsTable(step.answer), answerSecurity(step),
      step.lookup?.address ? line(h('span', { className: 'text-secondary' }, `Its address came from a lookup through the router's resolver (${step.lookup.address}).`)) : null);
  }
  if (step.kind === 'nxdomain' || step.kind === 'nodata') {
    return h('div', { className: 'vstack gap-2' }, line(step.kind === 'nxdomain' ? 'The authoritative server says this name does not exist.' : 'The name exists, but it has no record of this type.'),
      step.soa ? line(h('span', { className: 'text-secondary' }, 'Zone ', mono(step.soa.name.replace(/\.$/, '')), ', managed by ', mono(step.soa.data.split(/\s+/)[0].replace(/\.$/, '')), '.')) : null, answerSecurity(step));
  }
  const text = { refused: 'The server refused to answer.', servfail: 'The server reported a failure (SERVFAIL).', timeout: 'No reply from this server in time. The trace tried another server of the same zone.', error: 'The query failed.' }[step.kind];
  return line(text, step.problem ? h('span', { className: 'text-secondary' }, ` (${step.problem})`) : null);
}

// One step of the ladder: a numbered marker on the timeline and a card for the query.
function stepCard(step, last) {
  const [kindBadge, verdictText] = stepVerdict(step);
  const kind = KIND_CLASS[step.kind] ?? '';
  return h('li', { className: `rt-hop timeline-event ${kind}${last ? ' last' : ''}` },
    h('div', { className: `rt-hop-node timeline-event-icon fw-bold ${TINT[kind] ?? ''}${step.kind === 'running' ? ' live' : ''}` }, step.kind === 'running' ? spinner('Asking') : String(step.n)),
    h('div', { className: 'card timeline-event-card' }, h('div', { className: 'card-body vstack gap-2' },
      h('div', { className: 'd-flex align-items-center flex-wrap gap-2' },
        h('span', { className: 'rt-zone badge badge-outline font-monospace text-body', title: 'The zone this server is responsible for' }, zoneLabel(step.zone)),
        h('span', { className: 'text-break' }, 'asked ', h('strong', {}, step.server.replace(/\.$/, '')), ' ', mono(step.address)),
        step.rttMs == null ? null : h('span', { className: 'ms-auto font-monospace text-secondary', title: `answered over ${step.proto}${step.bytes ? `, ${step.bytes} bytes` : ''}` }, fmtMs(step.rttMs)),
        badge(verdictText, kindBadge)),
      stepBody(step))));
}

// The bar that shows where the time went: one segment per query, as wide as the server took to answer.
function timingBar(steps, total) {
  if (!steps.length) return null;
  return h('div', { className: 'col-xl-10' }, h('div', { className: 'd-flex gap-1' }, steps.map(s => h('div', {
    className: `rt-tseg ${KIND_CLASS[s.kind] ?? ''} ${TINT[KIND_CLASS[s.kind]] ?? ''} rounded d-flex flex-column justify-content-center overflow-hidden px-2 py-1`, style: `flex:${Math.max(s.rttMs ?? 0, total * 0.04).toFixed(1)} 1 0; min-width: 0`, title: `${s.n}. ${s.server.replace(/\.$/, '')}: ${s.rttMs == null ? 'no answer' : fmtMs(s.rttMs)}`,
  }, h('span', { className: 'small fw-bold text-truncate' }, zoneLabel(s.zone).replace(' (root)', '')), h('span', { className: 'small font-monospace' }, s.rttMs == null ? '–' : fmtMs(s.rttMs))))));
}

// The card of the router's own resolver: its answer, whether it validated it, how fast, and whether it matches the
// authoritative one (addresses that differ are normal for names behind a CDN).
function resolverCard(r, trace) {
  const answered = trace.segments.flatMap(s => s.steps).find(s => s.kind === 'answer');
  const cached = r.ttl != null && answered?.answer?.length ? Math.max(0, Math.min(...answered.answer.map(x => x.ttl)) - r.ttl) : null;
  return h('div', { className: 'rt-resolver card' }, cardHead({ iconName: 'router', title: 'What the router\'s own resolver says', subtitle: 'The answer a client of this network would get' }),
    h('div', { className: 'card-body vstack gap-2' },
    r.running ? working('Asking…') : h('div', { className: 'vstack gap-2' },
      h('div', { className: 'd-flex align-items-center flex-wrap gap-2' },
        badge(r.rcode === 'NOERROR' ? (r.records.length ? 'Answers' : 'No data') : r.rcode ?? 'No reply', r.rcode === 'NOERROR' ? 'success' : 'danger'),
        r.rttMs == null ? null : h('span', { className: 'font-monospace text-secondary' }, fmtMs(r.rttMs)),
        r.ad ? badge('validated (DNSSEC)', 'success', 'The resolver checked the signatures of this answer (the AD flag)') : trace.dnssec.level === 'signed' ? badge('not validated', 'warning', 'The zone is signed but the resolver did not set the AD flag: DNSSEC validation may be off') : null),
      r.records.length ? recordsTable(r.records) : null,
      r.problem ? line(h('span', { className: 'text-secondary' }, r.problem)) : null,
      r.sameAnswer === true ? security('ok', 'check-circle', 'The same records as the authoritative server gave.') : null,
      r.sameAnswer === false ? security('none', 'info-circle', 'Different from what the authoritative server just gave. That is normal for names that hand out different addresses to different askers (CDNs) or when an older answer is still cached.') : null,
      cached ? line(h('span', { className: 'text-secondary' }, `Served from the resolver's cache: about ${cached} s old.`)) : null)));
}

// The summary above the ladder: the question, the outcome, the network time and the DNSSEC state of the chain.
function summary(trace, job) {
  const steps = trace.segments.flatMap(s => s.steps);
  const aliases = trace.segments.length - 1;
  const final = steps.at(-1);
  const outcome = !final ? null : final.kind === 'answer' ? badge(`Answered by ${final.server.replace(/\.$/, '')}`, 'success')
    : final.kind === 'nxdomain' ? badge('Name does not exist', 'danger') : final.kind === 'nodata' ? badge('No record of this type', 'warning')
      : ['referral', 'cname', 'running'].includes(final.kind) ? null : badge(stepVerdict(final)[1], stepVerdict(final)[0]);
  const lvl = trace.dnssec.level;
  const secure = !trace.done || !lvl ? null
    : lvl === 'signed' ? badge('DNSSEC: chain of trust intact', 'success', 'Every delegation has a DS record and the answer is signed. This tool does not check the signatures; the resolver\'s own validation is shown below.')
      : lvl === 'partial' ? badge('DNSSEC: chain not complete', 'warning', 'Some delegations or the answer are signed, but the chain has a gap') : badge('DNSSEC: not signed', '', 'This name is in an unsigned zone');
  return h('div', { className: 'vstack gap-1' },
    h('div', { className: 'd-flex align-items-center flex-wrap gap-2 fs-3' }, h('strong', {}, job.host), ' ', badge(job.dnsType ?? 'A', ''), outcome, secure),
    h('div', { className: 'text-secondary small' }, steps.length ? `${steps.length} queries${aliases ? `, ${aliases} alias${aliases === 1 ? '' : 'es'} followed` : ''}, ${fmtMs(trace.networkMs)} spent waiting for the servers` : 'Starting…'));
}

// The first card of the trace: the question and its outcome, then the bar of where the time went.
function headline(trace, job, steps) {
  const bar = timingBar(steps, trace.networkMs);
  return h('div', { className: 'card' }, h('div', { className: `card-status-top bg-${trace.done ? { answer: 'success', nxdomain: 'danger', nodata: 'warning' }[steps.at(-1)?.kind] ?? 'secondary' : 'primary'}` }),
    h('div', { className: 'card-body vstack gap-3' }, summary(trace, job), bar ? h('div', { className: 'vstack gap-1' }, h('div', { className: 'subheader' }, 'Where the time went'), bar) : null));
}

// The DNS trace result for a job of the trace tool.
export function dnsTraceBody(job) {
  const trace = parseDnsTrace(job.text, { name: job.host, type: job.dnsType ?? 'A' });
  const steps = trace.segments.flatMap(s => s.steps);
  // One timeline per name followed: an alias starts the trace over from the root, so the line is broken and a note says why.
  const ladder = [];
  for (const seg of trace.segments) {
    if (seg.aliasOf) ladder.push(alert('warning', 'signpost-split', null, ['Alias: ', mono(seg.aliasOf.replace(/\.$/, '')), ' points to ', mono(seg.name.replace(/\.$/, '')), ', so the trace starts over from the root for that name.'], null, { className: 'mb-0 rt-alias' }));
    ladder.push(h('ul', { className: 'timeline' }, seg.steps.map((s, i) => stepCard(s, i === seg.steps.length - 1 && seg === trace.segments.at(-1)))));
  }
  return h('div', { className: 'vstack gap-3' },
    headline(trace, job, steps),
    h('div', { className: 'vstack gap-3' }, ladder.length ? ladder : working('Asking a root server…')),
    trace.resolver ? resolverCard(trace.resolver, trace) : null,
    !job.running && steps.length
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(dnsTraceReport({ host: job.host, type: job.dnsType ?? 'A', command: job.command, when: new Date(job.t0).toLocaleString(), trace }), 'Copy report'))
      : null);
}
