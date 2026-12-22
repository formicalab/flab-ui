// The result views of the Toolbox's richer tools: the connectivity check, the DNS comparison, the certificate check and
// Wake-on-LAN. Each takes the job (its text so far, whether it still runs) and returns the nodes to paint; the
// meaning of the text comes from diagmodel.js. The views are repainted every time new output arrives, so a view
// must show a partial result sensibly (a step still running, a server not asked yet).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { copyButton } from '../../core/clipboard.js';
import { alert, badge, button, cardHead, datagrid, mono, muted, spinner } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { PUBLIC_RESOLVERS, checkReport, compareReport, durationLabel, fmtMs, hostOf, isPqSig, kexKind, parseCheck, parseCompare, parseTls, sameGroup, sameTlsVersion, tlsReport } from './diagmodel.js';
import { LEVEL_ICON, LEVEL_TEXT, banner, day, findingList, fold, tableFrame, timeBar, working } from './parts.js';
import { chainDiagram, expiryTimeline } from './tlsdiagram.js';
import { appLocale } from '../../core/format.js';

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
  const mark = s.state === 'running' ? h('span', { className: 'avatar avatar-sm rounded-circle bg-primary-lt' }, spinner(t('Diagnostic step running'), 'rt-step-icon'))
    : h('span', { className: `avatar avatar-sm rounded-circle ${tone ?`bg-${tone}-lt ` : 'bg-secondary-lt '}rt-step-icon ${color}` }, icon(name, 18));
  return h('div', { className: `rt-step ${s.state} list-group-item` },
    h('div', { className: 'row g-3 flex-nowrap align-items-center' },
      h('div', { className: 'col-auto' }, mark),
      h('div', { className: 'col' },
        h('div', { className: `rt-step-title ${s.state === 'pending' ? 'text-secondary' : 'fw-medium'}` }, s.title),
        h('div', { className: 'text-secondary small text-break' }, s.text || (s.state === 'pending' ? t('Waiting…') : s.state === 'running' ? t('Running…') : '')))));
}

// The connectivity check: the verdict first (once there is one), then the steps with their findings.
export function checkBody(job) {
  const c = parseCheck(job.text, job.running, { name: job.host, port: job.port, source: job.source });
  const v = c.verdict;
  return h('div', { className: 'vstack gap-3' },
    v ? alert(VERDICT[v.level], LEVEL_ICON[v.level], v.text, v.notes.map(n => h('div', {}, n)), null, { className: `mb-0 rt-verdict ${v.level}` }) : null,
    h('div', { className: 'card card-sm overflow-hidden' }, h('div', { className: 'list-group list-group-flush' }, c.steps.map(stepRow))),
    !job.running && c.steps.some(s => s.state !== 'pending')
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(checkReport({ host: job.host, port: job.port, source: job.source, command: job.command, when: new Date(job.t0).toLocaleString(appLocale()), check: c }), t('Copy report')))
      : null);
}

//#endregion

//#region DNS comparison

// A name for a server of the comparison: "Router's resolver", or the address with who runs it.
function serverLabel(server, upstream) {
  if (server === 'router') return [h('strong', {}, t('The router\'s resolver')), muted(t('what the clients on this network use'))];
  const named = PUBLIC_RESOLVERS.find(([a]) => a === server);
  const note = named ? named[1] : upstream.includes(server) ? t('upstream of the router') : null;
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
  if (server === 'router') return t('The router\'s resolver');
  const named = PUBLIC_RESOLVERS.find(([a]) => a === server);
  return named ? `${named[1]} · ${server}` : upstream.includes(server) ? t('{server} · upstream', { server }) : server;
}

// A horizontal bar for each server, fastest first, as long as the time the server took, with the fastest marked and the
// slower ones in step with the slowest. Servers that gave no answer are listed last without a bar. Null with fewer than two
// timed servers, where a comparison of times says nothing.
function responseChart(rows, fastest, upstream) {
  const timed = rows.filter(r => r.ms != null);
  if (timed.length < 2) return null;
  const max = Math.max(...timed.map(r => r.ms));
  const sorted = [...rows].sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
  return h('div', { className: 'rt-hchart vstack gap-2 col-lg-8', role: 'img', 'aria-label': t('Response time of each server') }, sorted.map(r => {
    const tone = r.server === fastest ? ' best bg-success' : r.verdict && r.verdict !== 'ok' ? ' bad bg-danger' : '';
    return h('div', { className: 'rt-hrow row g-2 align-items-center' },
      h('div', { className: 'col-md-4 small text-truncate', title: r.server }, chartLabel(r.server, upstream)),
      h('div', { className: 'col-md-8 d-flex align-items-center gap-2' }, r.ms == null
        ? h('span', { className: 'text-secondary' }, r.running ? t('asking…') : t('no reply'))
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
      h('td', {}, r.running ? working(t('Asking…')) : badge(REPLY[r.verdict][1], REPLY[r.verdict][0]),
        r.ad ? h('span', { className: 'ms-2' }, badge('DNSSEC', 'info', t('The resolver validated the answer with DNSSEC (the AD flag)'))) : null),
      h('td', { className: differs ? 'rt-differs table-warning' : '' }, r.answers.length ? h('div', { className: 'd-flex flex-column' }, r.answers.map(a => h('div', {}, mono(a.data), a.type && a.type !== 'A' ? muted(` ${a.type}`) : null))) : muted('–')),
      h('td', { className: 'text-end text-nowrap' }, r.ms == null ? muted('–') : timeBar(fmtMs(r.ms), r.ms, max)),
      h('td', {}, r.server === c.fastest ? badge(t('fastest'), 'success') : null));
  });
  const summary = !c.done ? null
    : c.agree === true ? banner(t('Every server that answered gave the same addresses.'), 'ok')
    : c.agree === false ? banner(t('The servers gave different answers. That is normal for names behind a CDN, which hands each resolver the addresses nearest to it; for a name that should be fixed, it can mean a stale cache or a tampered resolver.'), 'warn')
    : null;
  return h('div', { className: 'vstack gap-3' },
    responseChart(c.rows, c.fastest, upstream),
    tableFrame(h('table', { className: 'table table-vcenter table-hover card-table mb-0 rt-compare' },
      h('thead', {}, h('tr', {}, [t('Server'), t('Result'), t('Answers'), durationLabel(), ''].map((label, i) => h('th', { className: i === 3 ? 'text-end' : '' }, label)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, className: 'text-secondary' }, t('Waiting for the first answer…')))))),
    summary,
    !job.running && c.rows.length
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(compareReport({ host: job.host, type: job.dnsType, proto: job.proto, command: job.command, when: new Date(job.t0).toLocaleString(appLocale()), cmp: c }), t('Copy report')))
      : null);
}

//#endregion

//#region Wake-on-LAN

// The Wake-on-LAN result: that the magic packet went out (and how), what that does and does not prove, and a button to
// ping the host once it has had a moment. `openPing(ip)` fills the ping form in and runs it.
export function wolBody(job, status, openPing) {
  const r = job.wake;
  if (!r?.ok) return banner(job.error ?? t('The magic packet could not be sent.'));
  const host = hostOf(status?.hosts, r.mac);
  const who = host?.name ? `${host.name} (${r.mac})` : r.mac;
  const how = r.method === 'etherwake' ? t('an Ethernet frame (etherwake)') : t('a UDP broadcast to port 9 (socat)');
  const ping = host?.ip ? button(t('Ping {ip}', { ip: host.ip }), 'activity', () => openPing(host.ip)) : null;
  return h('div', { className: 'rt-wolbody vstack gap-3' },
    alert('success', 'check-circle', t('Magic packet sent to {who}.', { who }), h('div', {}, t('It left the router on {iface} as {how}. That is all the router can tell: a host that is off does not answer, so whether it woke up has to be checked.', { iface: r.iface, how })), null, { className: 'mb-0 rt-verdict ok' }),
    h('div', { className: 'card card-sm' },
      h('div', { className: 'card-body' }, datagrid([[t('Host'), host?.name ?? muted(t('not in the router\'s lists'))], [t('MAC address'), mono(r.mac)], [t('Address'), host?.ip ? mono(host.ip) : null], [t('Sent from'), r.iface], [t('Method'), r.method === 'etherwake' ? t('Ethernet frame (etherwake)') : t('UDP broadcast to port 9 (socat)')]])),
      h('div', { className: 'card-footer rt-actions d-flex align-items-center flex-wrap gap-2' }, ping, host?.ip ? muted(t('Waking takes a few seconds; the first pings may get no reply.')) : muted(t('The router does not know this host\'s address, so it cannot ping it for you.')))));
}

//#endregion

//#region Certificate check

// The "valid until" badge of a certificate: red when expired, amber when close, otherwise green.
function expiryBadge(c) {
  if (c.daysLeft == null) return null;
  if (c.daysLeft < 0) return badge(t('expired {n} days ago', { n: -c.daysLeft }), 'danger');
  return badge(t('{n} days left', { n: c.daysLeft }), c.daysLeft <= 14 ? 'warning' : 'success');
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
      [t('Issued by'), c.selfSigned ? t('itself (self-signed)') : c.issuer],
      [t('Key'), [c.key, c.sigalg ? ` · ${t('signed with {alg}', { alg: c.sigalg })}` : ''].join('')],
      [t('Valid'), t('{from} to {to}', { from: day(c.notBefore), to: day(c.notAfter) })],
      [t('Certificate authority'), c.ca == null ? null : c.ca ? t('yes') : t('no')],
      [t('Names'), c.sans.length ? h('span', { className: 'badge-list' }, c.sans.map(s => h('span', { className: 'badge badge-outline font-monospace' }, s.replace(/^DNS:/, '')))) : null, true],
      [t('Serial'), c.serial ? mono(c.serial) : null, true],
      ['SHA-256', c.sha256 ? h('span', { className: 'font-monospace' }, c.sha256) : null, true]], 'rt-cert-body')),
    c.pem ? h('div', { className: 'card-footer' }, fold(`tb-pem-${c.n}`, 'PEM', [h('div', { className: 'mb-2' }, copyButton(c.pem, t('Copy PEM'))), h('pre', { className: 'mb-0' }, c.pem)], { cls: 'rt-raw' })) : null);
}
// What the chain lacks, drawn where it lacks it: after a certificate that the next one did not issue (a gap), and at the
// end when the last certificate has no issuer in the chain and is not a root. A lone certificate gets the stronger text.
function missingNote(c, kind, count) {
  const issuer = c.issuer;
  const text = kind === 'gap' ? [t('Gap.'), t('This certificate was issued by {issuer}, but the server did not send that certificate next.', { issuer })]
    : count === 1 ? [t('Issuer not sent.'), t('The server sent no certificate for {issuer}.', { issuer })]
      : [t('End of the chain.'), t('The server did not send the issuer of this certificate, {issuer}. Servers usually leave out the root; a missing intermediate would show as a failed verification.', { issuer })];
  return alert('warning', 'exclamation-triangle', null, [h('strong', {}, `${text[0]} `), text[1]], null, { className: 'mb-0 rt-chain-missing' });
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
  const tags = [pq ? t('post-quantum (PQ)') : null, keyShare ? t('key share') : null, picked ? t('picked') : null].filter(Boolean);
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
  const label = () => t('+{n} more offered', { n: rest.length });
  const toggle = h('button', {
    type: 'button', className: 'btn btn-sm btn-ghost-secondary py-0 px-2 small',
    onclick: () => {
      const open = more.classList.toggle('d-none') === false;
      toggle.textContent = open ? t('Show fewer') : label();
    },
  }, label());
  return h('div', { className: 'd-flex flex-wrap align-items-center gap-1' }, h('span', { className: 'badge-list' }, primary), more, toggle);
}

// Card comparing what the router's ClientHello offered (in preference order) against what the server picked, pqc.ninja style.
function handshakeCard(tls) {
  const o = tls.offered;
  if (!o) return null;
  const pickedCipherIana = o.pickedCipher ?? tls.cipher;
  const rows = [];

  if (o.versions.length) {
    rows.push([t('TLS version'), h('div', { className: 'badge-list' },
      o.versions.map(v => offerChip(v, { picked: sameTlsVersion(v, tls.protocol) })))]);
  }

  if (o.groups.length) {
    const shares = new Set(o.keyShares.map(x => x.toLowerCase()));
    const chips = o.groups.map((g, idx) => offerChip(g, {
      picked: sameGroup(g, tls.group),
      pq: kexKind(g) !== 'classical',
      keyShare: shares.has(g.toLowerCase()),
      title: t('Preference #{n}', { n: idx + 1 }),
    }));
    rows.push([t('Key exchange (curves / KEMs)'), h('div', { className: 'vstack gap-1' },
      h('div', { className: 'badge-list' }, chips),
      h('div', { className: 'text-secondary small' },
        o.keyShares.length ? tn('Initial key share: {list}', 'Initial key shares: {list}', o.keyShares.length, { list: o.keyShares.join(', ') }) : t('No TLS 1.3 key_share sent'),
        tls.helloRetry ? [' · ', badge('HelloRetryRequest', 'warning', t('The server picked a group without an initial key share, requiring an extra round trip'))] : null))]);
  }

  if (o.ciphers.length) {
    const isPick = c => c === pickedCipherIana || c === tls.cipher;
    const isTls13 = c => /^TLS_(AES|CHACHA20)_/.test(c);
    const keep = o.ciphers.map((c, idx) => ({ c, idx, picked: isPick(c), primary: isTls13(c) || isPick(c) || idx < 4 }));
    const toChip = x => offerChip(x.c, { picked: x.picked, title: t('Preference #{n}', { n: x.idx + 1 }) });
    const note = tls.cipher && o.pickedCipher && tls.cipher !== o.pickedCipher ? h('div', { className: 'text-secondary small' }, t('OpenSSL name of picked suite: {cipher}', { cipher: tls.cipher })) : null;
    rows.push([t('Cipher suites ({n})', { n: o.ciphers.length }), h('div', { className: 'vstack gap-1' },
      offerList(keep.filter(x => x.primary).map(toChip), keep.filter(x => !x.primary).map(toChip)),
      note)]);
  }

  if (o.sigalgs.length) {
    const keep = o.sigalgs.map((s, idx) => ({ s, idx, picked: s === tls.sigtype, pq: isPqSig(s), primary: isPqSig(s) || s === tls.sigtype || idx < 6 }));
    const toChip = x => offerChip(x.s, { picked: x.picked, pq: x.pq, title: t('Preference #{n}', { n: x.idx + 1 }) });
    rows.push([t('Signature algorithms ({n})', { n: o.sigalgs.length }), offerList(keep.filter(x => x.primary).map(toChip), keep.filter(x => !x.primary).map(toChip))]);
  }

  if (o.alpn.length || tls.alpn) {
    rows.push(['ALPN', o.alpn.length
      ? h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
        h('div', { className: 'badge-list' }, o.alpn.map(a => offerChip(a, { picked: a === tls.alpn }))),
        !tls.alpn ? muted(t('server negotiated no ALPN')) : null)
      : mono(tls.alpn)]);
  }

  if (!rows.length) return null;
  return h('div', { className: 'rt-handshake card' },
    cardHead({
      iconName: 'arrows-exchange', title: t('Handshake negotiation'),
      subtitle: t('What the router offered in ClientHello (in preference order) and what the server picked'),
    }),
    h('div', { className: 'card-body' },
      h('div', { className: 'vstack gap-3' }, rows.map(([label, content]) => h('div', { className: 'row g-2 align-items-baseline' },
        h('div', { className: 'col-md-3 text-secondary small fw-medium' }, label),
        h('div', { className: 'col-md-9' }, content))))));
}

// The certificate check: the verdicts first, then the session, the ClientHello vs picked negotiation, and the chain.
export function tlsBody(job) {
  const tls = parseTls(job.text, { name: job.name, target: job.target });
  if (tls.running && !tls.chain.length && !tls.offered) return working(t('Connecting…'));
  const session = [[t('Protocol'), tls.protocol], [t('Cipher'), tls.cipher], [t('Key exchange'), tls.group], ['ALPN', tls.alpn], [t('Address'), tls.address]].filter(([, v]) => v).map(([l, v]) => stat(l, v, '', false));
  const [pqText, pqKind] = PQ_STAT[tls.pq] ?? [];
  if (pqText) session.push(stat(t('Post-quantum'), t(pqText), pqKind, false));
  const diagram = chainDiagram(tls), timeline = expiryTimeline(tls);
  return h('div', { className: 'vstack gap-3' },
    findingList(tls.findings),
    session.length ? statGrid(session) : null,
    handshakeCard(tls),
    tls.chain.length ? h('div', { className: 'rt-chain card' },
      cardHead({ iconName: 'diagram-3', title: t('Chain and expiry'), subtitle: t('Who signed whom, and when each certificate is valid') }),
      h('div', { className: 'card-body row g-4' }, diagram ? h('div', { className: 'col-lg-6' }, diagram) : null, timeline ? h('div', { className: 'col-lg-6' }, timeline) : null)) : null,
    tls.chain.length ? h('div', { className: 'rt-chain vstack gap-3' },
      h('h4', { className: 'mb-0' }, t('Certificate chain sent by the server ({n})', { n: tls.chain.length })),
      h('p', { className: 'rt-chain-note text-secondary small mb-0' }, t('The certificates exactly as the server sent them, in order. The router\'s own certificate authorities are not used to add any.')),
      tls.chain.flatMap((c, i) => [certCard(c), tls.gaps.includes(i) ? missingNote(c, 'gap') : null]),
      tls.chain.at(-1).selfSigned || (tls.chain.length > 1 && tls.verify?.code !== 20 && tls.verify?.code !== 21) ? null : missingNote(tls.chain.at(-1), 'end', tls.chain.length)) : null,
    !job.running && (tls.chain.length || tls.findings.length || tls.error)
      ? h('div', { className: 'rt-actions btn-list' }, copyButton(tlsReport({ host: job.host, port: job.port, sni: job.sni, command: job.command, when: new Date(job.t0).toLocaleString(appLocale()), tls }), t('Copy report')))
      : null);
}

//#endregion
