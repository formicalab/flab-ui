// The result views of the Toolbox's richer tools: the connectivity check, the DNS comparison, the certificate check and
// Wake-on-LAN. Each takes the job (its text so far, whether it still runs) and returns the nodes to paint; the
// meaning of the text comes from diagmodel.js. The views are repainted every time new output arrives, so a view
// must show a partial result sensibly (a step still running, a server not asked yet).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { copyButton } from '../../core/clipboard.js';
import { alert, badge, button, datagrid, mono, muted, spinner } from '../../core/ui.js';
import { PUBLIC_RESOLVERS, checkReport, compareReport, fmtMs, hostOf, isPqSig, kexKind, parseCheck, parseCompare, parseTls, sameGroup, sameTlsVersion, tlsReport } from './diagmodel.js';
import { LEVEL_ICON, LEVEL_TEXT, banner, cardHead, day, findingList, fold, tableFrame, timeBar, working } from './parts.js';
import { chainDiagram, expiryTimeline } from './tlsdiagram.js';

// The icon and text colour of a check step's state.
const STATE_ICON = { ok: ['check-circle', 'text-success'], warn: ['exclamation-triangle', 'text-warning'], bad: ['x-circle', 'text-danger'], skip: ['info-circle', 'text-secondary'], pending: ['hourglass-split', 'text-secondary'] };

// The Tabler alert variant of a verdict level.
const VERDICT = { ok: 'success', warn: 'warning', bad: 'danger' };

// One figure of a summary row (the ping's sent, received and loss; an iperf3 test's rate): a large value under a small label, colored by
// `kind` ('ok', 'warn' or 'bad'); `big` is false for a value that is words (a protocol, a cipher).
export const stat = (label, value, kind = '', big = true) => h('div', { className: `rt-stat col ${kind}`.trim() },
  h('div', { className: 'card card-sm h-100' },
    kind ? h('div', { className: `card-status-start bg-${{ ok: 'success', warn: 'warning', bad: 'danger' }[kind] ?? 'secondary'}` }) : null,
    h('div', { className: 'card-body py-2 px-3' },
      h('div', { className: 'l subheader' }, label),
      h('div', { className: `v ${big ? 'h3 mb-0' : 'rt-small text-break fw-medium'} ${LEVEL_TEXT[kind] ?? ''}`.trim() }, value))));

// A row of figures (see stat): Tabler's small cards, two to a row on a narrow screen and four on a wide one.
export const statGrid = stats => h('div', { className: 'rt-stats row g-2 row-cols-2 row-cols-md-4' }, stats);

//#region Connectivity check

// One step of the check: its state icon, the title and what was found.
function stepRow(s) {
  const [name, color] = STATE_ICON[s.state] ?? [];
  const tone = { ok: 'success', warn: 'warning', bad: 'danger' }[s.state];
  const mark = s.state === 'running' ? h('span', { className: 'avatar avatar-sm rounded-circle bg-primary-lt' }, spinner('Diagnostic step running', 'rt-step-icon'))
    : h('span', { className: `avatar avatar-sm rounded-circle ${tone ?`bg-${tone}-lt ` : 'bg-secondary-lt '}rt-step-icon ${color}` }, icon(name, 18));
  return h('div', { className: `rt-step ${s.state} list-group-item` },
    h('div', { className: 'row g-3 flex-nowrap align-items-center' },
      h('div', { className: 'col-auto' }, mark),
      h('div', { className: 'col' },
        h('div', { className: `rt-step-title ${s.state === 'pending' ? 'text-secondary' : 'fw-medium'}` }, s.title),
        h('div', { className: 'text-secondary small text-break' }, s.text || (s.state === 'pending' ? 'Waiting…' : s.state === 'running' ? 'Running…' : '')))));
}

// The connectivity check: the verdict first (once there is one), then the steps with their findings.
export function checkBody(job) {
  const c = parseCheck(job.text, job.running, { name: job.host, port: job.port, source: job.source });
  const v = c.verdict;
  return h('div', { className: 'vstack gap-3' },
    v ? alert(VERDICT[v.level], LEVEL_ICON[v.level], v.text, v.notes.map(n => h('div', {}, n)), null, { className: `mb-0 rt-verdict ${v.level}` }) : null,
    h('div', { className: 'card card-sm overflow-hidden' }, h('div', { className: 'list-group list-group-flush' }, c.steps.map(stepRow))),
    !job.running && c.steps.some(s => s.state !== 'pending')
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(checkReport({ host: job.host, port: job.port, source: job.source, command: job.command, when: new Date(job.t0).toLocaleString(), check: c }), 'Copy report'))
      : null);
}

//#endregion

//#region DNS comparison

// A name for a server of the comparison: "Router's resolver", or the address with who runs it.
function serverLabel(server, upstream) {
  if (server === 'router') return [h('strong', {}, 'The router\'s resolver'), muted('what the clients on this network use')];
  const named = PUBLIC_RESOLVERS.find(([a]) => a === server);
  const note = named ? named[1] : upstream.includes(server) ? 'upstream of the router' : null;
  return [mono(server), note ? muted(note) : null];
}

// The words and badge color of one server's result.
const REPLY = {
  ok: ['success', 'Answers'], empty: ['warning', 'No answer'], nxdomain: ['danger', 'NXDOMAIN'], servfail: ['danger', 'SERVFAIL'],
  refused: ['danger', 'Refused'], timeout: ['danger', 'No reply'],
};

// The words for a server in the response-time chart: the name of a public resolver with its address, "the router's
// resolver", or the address.
function chartLabel(server, upstream) {
  if (server === 'router') return 'The router\'s resolver';
  const named = PUBLIC_RESOLVERS.find(([a]) => a === server);
  return named ? `${named[1]} · ${server}` : upstream.includes(server) ? `${server} · upstream` : server;
}

// A horizontal bar for each server, fastest first, as long as the time the server took, with the fastest marked and the
// slower ones in step with the slowest. Servers that gave no answer are listed last without a bar. Null with fewer than two
// timed servers, where a comparison of times says nothing.
function responseChart(rows, fastest, upstream) {
  const timed = rows.filter(r => r.ms != null);
  if (timed.length < 2) return null;
  const max = Math.max(...timed.map(r => r.ms));
  const sorted = [...rows].sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
  return h('div', { className: 'rt-hchart vstack gap-2 col-lg-8', role: 'img', 'aria-label': 'Response time of each server' }, sorted.map(r => {
    const tone = r.server === fastest ? ' best bg-success' : r.verdict && r.verdict !== 'ok' ? ' bad bg-danger' : '';
    return h('div', { className: 'rt-hrow row g-2 align-items-center' },
      h('div', { className: 'col-md-4 small text-truncate', title: r.server }, chartLabel(r.server, upstream)),
      h('div', { className: 'col-md-8 d-flex align-items-center gap-2' }, r.ms == null
        ? h('span', { className: 'text-secondary' }, r.running ? 'asking…' : 'no reply')
        : [h('div', { className: 'progress flex-fill' }, h('div', { className: `rt-hbar progress-bar${tone}`, style: `width:${Math.max(2, r.ms / max * 100).toFixed(1)}%` })),
          h('span', { className: 'rt-hval font-monospace small text-secondary text-nowrap' }, fmtMs(r.ms))]));
  }));
}

// The DNS comparison: a chart of the response times, then a row per server with what it answered and how fast, and whether
// they agree.
export function compareBody(job, status) {
  const c = parseCompare(job.text, job.total);
  const upstream = status?.upstream ?? [];
  const max = Math.max(1, ...c.rows.map(r => r.ms ?? 0));
  const first = c.rows.find(r => r.verdict === 'ok');
  const rows = c.rows.map(r => {
    const differs = first && r.verdict === 'ok' && r.data.join('|') !== first.data.join('|');
    return h('tr', { className: r.verdict && r.verdict !== 'ok' ? 'rt-down table-danger' : '' },
      h('td', {}, h('div', { className: 'd-flex flex-column' }, serverLabel(r.server, upstream))),
      h('td', {}, r.running ? working('Asking…') : badge(REPLY[r.verdict][1], REPLY[r.verdict][0]),
        r.ad ? h('span', { className: 'ms-2' }, badge('DNSSEC', 'info', 'The resolver validated the answer with DNSSEC (the AD flag)')) : null),
      h('td', { className: differs ? 'rt-differs table-warning' : '' }, r.answers.length ? h('div', { className: 'd-flex flex-column' }, r.answers.map(a => h('div', {}, mono(a.data), a.type && a.type !== 'A' ? muted(` ${a.type}`) : null))) : muted('–')),
      h('td', { className: 'text-end text-nowrap' }, r.ms == null ? muted('–') : timeBar(fmtMs(r.ms), r.ms, max)),
      h('td', {}, r.server === c.fastest ? badge('fastest', 'success') : null));
  });
  const summary = !c.done ? null
    : c.agree === true ? banner('Every server that answered gave the same addresses.', 'ok')
    : c.agree === false ? banner('The servers gave different answers. That is normal for names behind a CDN, which hands each resolver the addresses nearest to it; for a name that should be fixed, it can mean a stale cache or a tampered resolver.', 'warn')
    : null;
  return h('div', { className: 'vstack gap-3' },
    responseChart(c.rows, c.fastest, upstream),
    tableFrame(h('table', { className: 'table table-vcenter table-hover card-table mb-0 rt-compare' },
      h('thead', {}, h('tr', {}, ['Server', 'Result', 'Answers', 'Time', ''].map((t, i) => h('th', { className: i === 3 ? 'text-end' : '' }, t)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, className: 'text-secondary' }, 'Waiting for the first answer…'))))),
    summary,
    !job.running && c.rows.length
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(compareReport({ host: job.host, type: job.dnsType, proto: job.proto, command: job.command, when: new Date(job.t0).toLocaleString(), cmp: c }), 'Copy report'))
      : null);
}

//#endregion

//#region Wake-on-LAN

// The Wake-on-LAN result: that the magic packet went out (and how), what that does and does not prove, and a button to
// ping the host once it has had a moment. `openPing(ip)` fills the ping form in and runs it.
export function wolBody(job, status, openPing) {
  const r = job.wake;
  if (!r?.ok) return banner(job.error ?? 'The magic packet could not be sent.');
  const host = hostOf(status?.hosts, r.mac);
  const who = host?.name ? `${host.name} (${r.mac})` : r.mac;
  const how = r.method === 'etherwake' ? 'an Ethernet frame (etherwake)' : 'a UDP broadcast to port 9 (socat)';
  const ping = host?.ip ? button(`Ping ${host.ip}`, 'activity', () => openPing(host.ip)) : null;
  return h('div', { className: 'rt-wolbody vstack gap-3' },
    alert('success', 'check-circle', `Magic packet sent to ${who}.`, h('div', {}, `It left the router on ${r.iface} as ${how}. That is all the router can tell: a host that is off does not answer, so whether it woke up has to be checked.`), null, { className: 'mb-0 rt-verdict ok' }),
    h('div', { className: 'card card-sm' },
      h('div', { className: 'card-body' }, datagrid([['Host', host?.name ?? muted('not in the router\'s lists')], ['MAC address', mono(r.mac)], ['Address', host?.ip ? mono(host.ip) : null], ['Sent from', r.iface], ['Method', r.method === 'etherwake' ? 'Ethernet frame (etherwake)' : 'UDP broadcast to port 9 (socat)']])),
      h('div', { className: 'card-footer rt-actions d-flex align-items-center flex-wrap gap-2' }, ping, host?.ip ? muted('Waking takes a few seconds; the first pings may get no reply.') : muted('The router does not know this host\'s address, so it cannot ping it for you.'))));
}

//#endregion

//#region Certificate check

// The "valid until" badge of a certificate: red when expired, amber when close, otherwise green.
function expiryBadge(c) {
  if (c.daysLeft == null) return null;
  if (c.daysLeft < 0) return badge(`expired ${-c.daysLeft} days ago`, 'danger');
  return badge(`${c.daysLeft} days left`, c.daysLeft <= 14 ? 'warning' : 'success');
}

// The Tabler colour of a certificate's dates: red when expired, amber when close, otherwise green.
const dateTone = c => (c.daysLeft == null ? 'secondary' : c.daysLeft < 0 ? 'danger' : c.daysLeft <= 14 ? 'warning' : 'success');

// One certificate of the chain, as a card: who it is for (with the role and the "valid until" badge in the header), a datagrid of who
// issued it, its key, its dates, its names and fingerprint, and the PEM text to copy under the footer's fold.
function certCard(c) {
  const tone = dateTone(c);
  return h('div', { className: `rt-cert card card-sm ${c.n === 0 ? 'leaf' : ''}`.trim() },
    h('div', { className: `card-status-start bg-${tone}` }),
    cardHead({ iconName: c.n === 0 ? 'shield-check' : 'key', tone, title: h('span', {}, c.subject), subtitle: h('span', {}, badge(c.role, c.n === 0 ? 'info' : '')), end: expiryBadge(c) }),
    h('div', { className: 'card-body' }, datagrid([
      ['Issued by', c.selfSigned ? 'itself (self-signed)' : c.issuer],
      ['Key', [c.key, c.sigalg ? ` · signed with ${c.sigalg}` : ''].join('')],
      ['Valid', `${day(c.notBefore)} to ${day(c.notAfter)}`],
      ['Certificate authority', c.ca == null ? null : c.ca ? 'yes' : 'no'],
      ['Names', c.sans.length ? h('span', { className: 'badge-list' }, c.sans.map(s => h('span', { className: 'badge badge-outline font-monospace' }, s.replace(/^DNS:/, '')))) : null, true],
      ['Serial', c.serial ? mono(c.serial) : null, true],
      ['SHA-256', c.sha256 ? h('span', { className: 'font-monospace' }, c.sha256) : null, true]], 'rt-cert-body')),
    c.pem ? h('div', { className: 'card-footer' }, fold(`tb-pem-${c.n}`, 'PEM', [h('div', { className: 'mb-2' }, copyButton(c.pem, 'Copy PEM')), h('pre', { className: 'mb-0' }, c.pem)], { cls: 'rt-raw' })) : null);
}
// What the chain lacks, drawn where it lacks it: after a certificate that the next one did not issue (a gap), and at the
// end when the last certificate has no issuer in the chain and is not a root. A lone certificate gets the stronger text.
function missingNote(c, kind, count) {
  const text = kind === 'gap' ? ['Gap. ', `This certificate was issued by ${c.issuer}, but the server did not send that certificate next.`]
    : count === 1 ? ['Issuer not sent. ', `The server sent no certificate for ${c.issuer}.`]
      : ['End of the chain. ', `The server did not send the issuer of this certificate, ${c.issuer}. Servers usually leave out the root; a missing intermediate would show as a failed verification.`];
  return alert('warning', 'exclamation-triangle', null, [h('strong', {}, text[0]), text[1]], null, { className: 'mb-0 rt-chain-missing' });
}

// The "Post-quantum" figure of a certificate check, by the session's pqState: its words and the colour.
const PQ_STAT = {
  hybrid: ['Yes (hybrid ML-KEM)', 'ok'], pure: ['Yes (ML-KEM)', 'ok'], draft: ['Draft Kyber only', 'warn'],
  legacy: ['No (TLS 1.2 or older)', 'warn'], no: ['No', 'warn'], 'not-offered': ['Not offered', ''],
  untested: ['Not tested', ''], unknown: ['Unknown', ''],
};

// One offered algorithm chip in the Handshake negotiation card: green when picked by the server, info-tinted when post-quantum.
function offerChip(label, { picked = false, pq = false, keyShare = false, title = '' } = {}) {
  const cls = picked ? 'bg-success text-success-fg fw-semibold' : pq ? 'bg-info-lt text-info' : 'badge-outline text-body';
  const tags = [pq ? 'post-quantum (PQ)' : null, keyShare ? 'key share' : null, picked ? 'picked' : null].filter(Boolean);
  const tip = [title, tags.length ? `(${tags.join(' · ')})` : ''].filter(Boolean).join(' ');
  return h('span', { className: `badge font-monospace d-inline-flex align-items-center gap-1 ${cls}`, title: tip || undefined },
    picked ? icon('check-circle', 14) : null,
    label,
    keyShare && !picked ? h('span', { className: 'text-secondary fw-normal', style: 'font-size: 0.7rem' }, 'KS') : null);
}

// Expandable chip list when ClientHello carries dozens of legacy items: shows `primary` items inline and folds `rest` behind `+N more`.
function offerList(primary, rest) {
  if (!rest.length) return h('div', { className: 'badge-list' }, primary);
  const more = h('span', { className: 'badge-list d-none' }, rest);
  const toggle = h('button', {
    type: 'button', className: 'btn btn-sm btn-ghost-secondary py-0 px-2 small',
    onclick: () => {
      const open = more.classList.toggle('d-none') === false;
      toggle.textContent = open ? 'Show fewer' : `+${rest.length} more offered`;
    },
  }, `+${rest.length} more offered`);
  return h('div', { className: 'd-flex flex-wrap align-items-center gap-1' }, h('span', { className: 'badge-list' }, primary), more, toggle);
}

// Card comparing what the router's ClientHello offered (in preference order) against what the server picked, pqc.ninja style.
function handshakeCard(t) {
  const o = t.offered;
  if (!o) return null;
  const pickedCipherIana = o.pickedCipher ?? t.cipher;
  const rows = [];

  if (o.versions.length) {
    rows.push(['TLS version', h('div', { className: 'badge-list' },
      o.versions.map(v => offerChip(v, { picked: sameTlsVersion(v, t.protocol) })))]);
  }

  if (o.groups.length) {
    const shares = new Set(o.keyShares.map(x => x.toLowerCase()));
    const chips = o.groups.map((g, idx) => offerChip(g, {
      picked: sameGroup(g, t.group),
      pq: kexKind(g) !== 'classical',
      keyShare: shares.has(g.toLowerCase()),
      title: `Preference #${idx + 1}`,
    }));
    rows.push(['Key exchange (curves / KEMs)', h('div', { className: 'vstack gap-1' },
      h('div', { className: 'badge-list' }, chips),
      h('div', { className: 'text-secondary small' },
        o.keyShares.length ? `Initial key share${o.keyShares.length === 1 ? '' : 's'}: ${o.keyShares.join(', ')}` : 'No TLS 1.3 key_share sent',
        t.helloRetry ? [' · ', badge('HelloRetryRequest', 'warning', 'The server picked a group without an initial key share, requiring an extra round trip')] : null))]);
  }

  if (o.ciphers.length) {
    const isPick = c => c === pickedCipherIana || c === t.cipher;
    const isTls13 = c => /^TLS_(AES|CHACHA20)_/.test(c);
    const keep = o.ciphers.map((c, idx) => ({ c, idx, picked: isPick(c), primary: isTls13(c) || isPick(c) || idx < 4 }));
    const toChip = x => offerChip(x.c, { picked: x.picked, title: `Preference #${x.idx + 1}` });
    const note = t.cipher && o.pickedCipher && t.cipher !== o.pickedCipher ? h('div', { className: 'text-secondary small' }, `OpenSSL name of picked suite: ${t.cipher}`) : null;
    rows.push([`Cipher suites (${o.ciphers.length})`, h('div', { className: 'vstack gap-1' },
      offerList(keep.filter(x => x.primary).map(toChip), keep.filter(x => !x.primary).map(toChip)),
      note)]);
  }

  if (o.sigalgs.length) {
    const keep = o.sigalgs.map((s, idx) => ({ s, idx, picked: s === t.sigtype, pq: isPqSig(s), primary: isPqSig(s) || s === t.sigtype || idx < 6 }));
    const toChip = x => offerChip(x.s, { picked: x.picked, pq: x.pq, title: `Preference #${x.idx + 1}` });
    rows.push([`Signature algorithms (${o.sigalgs.length})`, offerList(keep.filter(x => x.primary).map(toChip), keep.filter(x => !x.primary).map(toChip))]);
  }

  if (o.alpn.length || t.alpn) {
    rows.push(['ALPN', o.alpn.length
      ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
        h('div', { className: 'badge-list' }, o.alpn.map(a => offerChip(a, { picked: a === t.alpn }))),
        !t.alpn ? muted('server negotiated no ALPN') : null)
      : mono(t.alpn)]);
  }

  if (!rows.length) return null;
  return h('div', { className: 'rt-handshake card' },
    cardHead({
      iconName: 'arrows-exchange', title: 'Handshake negotiation',
      subtitle: 'What the router offered in ClientHello (in preference order) and what the server picked',
    }),
    h('div', { className: 'card-body' },
      h('div', { className: 'vstack gap-3' }, rows.map(([label, content]) => h('div', { className: 'row g-2 align-items-baseline' },
        h('div', { className: 'col-md-3 text-secondary small fw-medium' }, label),
        h('div', { className: 'col-md-9' }, content))))));
}

// The certificate check: the verdicts first, then the session, the ClientHello vs picked negotiation, and the chain.
export function tlsBody(job) {
  const t = parseTls(job.text, { name: job.name, target: job.target });
  if (t.running && !t.chain.length && !t.offered) return working('Connecting…');
  const session = [['Protocol', t.protocol], ['Cipher', t.cipher], ['Key exchange', t.group], ['ALPN', t.alpn], ['Address', t.address]].filter(([, v]) => v).map(([l, v]) => stat(l, v, '', false));
  const [pqText, pqKind] = PQ_STAT[t.pq] ?? [];
  if (pqText) session.push(stat('Post-quantum', pqText, pqKind, false));
  const diagram = chainDiagram(t), timeline = expiryTimeline(t);
  return h('div', { className: 'vstack gap-3' },
    findingList(t.findings),
    session.length ? statGrid(session) : null,
    handshakeCard(t),
    t.chain.length ? h('div', { className: 'rt-chain card' },
      cardHead({ iconName: 'diagram-3', title: 'Chain and expiry', subtitle: 'Who signed whom, and when each certificate is valid' }),
      h('div', { className: 'card-body row g-4' }, diagram ? h('div', { className: 'col-lg-6' }, diagram) : null, timeline ? h('div', { className: 'col-lg-6' }, timeline) : null)) : null,
    t.chain.length ? h('div', { className: 'rt-chain vstack gap-3' },
      h('h4', { className: 'mb-0' }, `Certificate chain sent by the server (${t.chain.length})`),
      h('p', { className: 'rt-chain-note text-secondary small mb-0' }, 'The certificates exactly as the server sent them, in order. The router\'s own certificate authorities are not used to add any.'),
      t.chain.flatMap((c, i) => [certCard(c), t.gaps.includes(i) ? missingNote(c, 'gap') : null]),
      t.chain.at(-1).selfSigned || (t.chain.length > 1 && t.verify?.code !== 20 && t.verify?.code !== 21) ? null : missingNote(t.chain.at(-1), 'end', t.chain.length)) : null,
    !job.running && (t.chain.length || t.findings.length || t.error)
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(tlsReport({ host: job.host, port: job.port, sni: job.sni, command: job.command, when: new Date(job.t0).toLocaleString(), tls: t }), 'Copy report'))
      : null);
}

//#endregion
