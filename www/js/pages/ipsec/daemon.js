// The daemon status card and the explanation of the security score: the two sections of the page that are about strongSwan as a whole rather than one connection.

import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, cardHead, datagrid } from '../../core/ui.js';
import { alg, levelBar } from './parts.js';

// Plugin name -> what it does, shown as a tooltip on the loaded-plugin badges.
const PLUGIN_ROLE = {
  charon: 'IKE daemon core', vici: 'management interface (swanctl)',
  'kernel-netlink': 'kernel IPsec (XFRM) interface', 'socket-default': 'UDP sockets',
  aes: 'AES cipher', gcm: 'AES-GCM AEAD', sha1: 'SHA-1', sha2: 'SHA-2 family', hmac: 'HMAC', xcbc: 'AES-XCBC',
  kdf: 'key derivation', openssl: 'OpenSSL crypto backend', gmp: 'big-number DH backend',
  random: 'random source', nonce: 'nonce generator',
};

// The security-score model as [category, maximum points, rule]; the maxima sum to 100 and must match the
// weights in rpcd/ucode/flab.ipsec.uc.
const SCORE_MODEL = [
  ['IKE encryption', 20, '256-bit AEAD ciphers (AES-256-GCM, ChaCha20-Poly1305) score highest; 128-bit AEAD, CBC modes, short ICVs and legacy ciphers score lower.'],
  ['IKE PRF / integrity', 10, 'SHA-2 (384/512) best for post-quantum security margin; SHA-256 scores slightly lower; SHA-1 and MD5 are weak.'],
  ['IKE key exchange', 20, 'Post-quantum ML-KEM (and ML-KEM hybrids) score highest; purely classical groups (P-521/P-384, Curve448/25519, MODP-3072+) are capped at fair; MODP-2048 and below are weak.'],
  ['Authentication', 10, 'Certificates 10, EAP 8, pre-shared key 6 (key entropy is invisible to the router).'],
  ['ESP encryption', 20, 'Same scale as IKE encryption, applied to the negotiated child SA cipher.'],
  ['Perfect forward secrecy', 15, 'A child-SA key exchange group scaled like the IKE key exchange (ML-KEM highest, classical-only capped at fair); none scores 0.'],
  ['Rekeying & liveness', 5, 'Dead-peer detection (2), child lifetime ≤ 8 h (2), IKE lifetime ≤ 24 h or reauthentication (1).'],
];

// charon status: version, uptime, IKE SA counts, worker-thread usage and loaded plugins. When charon is
// not running the backend reports `running: false` and only a message is shown: an error when connections are
// configured (they should be up), a plain note when none are (the init script then does not start charon).
export function daemonCard(daemon) {
  const head = (subtitle, tone = 'primary') => cardHead({ iconName: 'cpu', tone, title: 'strongSwan daemon', subtitle });
  if (!daemon.running) {
    return h('div', { className: 'card' },
      head(daemon.configured === false ? 'Not running, nothing to run' : 'Not running', daemon.configured === false ? 'secondary' : 'danger'),
      daemon.configured === false
        ? h('div', { className: 'card-body text-secondary' }, t('strongSwan is not running because no connection is configured (/etc/config/swanctl is empty). Add a connection there and start the ipsec service.'))
        : h('div', { className: 'card-body text-danger' }, t('charon is not running or its VICI socket is unreachable.')));
  }
  const w = daemon.workers;
  const active = Object.entries(w.active ?? {}).map(([k, v]) => `${k} ${v}`).join(' · ');

  return h('div', { className: 'card' },
    head(t('Running · version {version}', { version: daemon.version ?? '?' }), 'success'),
    h('div', { className: 'card-body vstack gap-4' },
      datagrid([
        ['Status', badge('running', 'success')],
        ['Version', `strongSwan ${daemon.version ?? '?'}`],
        ['Daemon uptime', `${daemon.uptime ?? '–'} (${t('since {time}', { time: daemon.since ?? '–' })})`],
        ['IKE SAs', t('{total} total · {half} half-open', { total: daemon.ike_sas.total, half: daemon.ike_sas.half_open })],
        ['Worker threads', h('div', {}, levelBar(w.total - w.idle, w.total, 'good', t('Worker threads in use')),
          h('div', { className: 'text-secondary small mt-1' }, t('{idle} idle of {total} · active: {active}', { idle: w.idle, total: w.total, active })))],
        ['Scheduled jobs', String(daemon.scheduled ?? '–')],
      ]),
      h('div', {}, h('div', { className: 'subheader mb-2' }, t('Loaded plugins')),
        h('div', { className: 'badge-list' }, daemon.plugins.map(p => alg(p, 'info', PLUGIN_ROLE[p] ? t(PLUGIN_ROLE[p]) : ''))))));
}

// How the security score and grade are computed (static text, SCORE_MODEL), as a table.
export function scoringCard() {
  return h('div', { className: 'card' },
    cardHead({ iconName: 'shield-check', title: 'How the security score is calculated', subtitle: 'Each connection gets up to 100 points from the algorithms it negotiated' }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table score-model' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Part')), h('th', { className: 'text-end' }, t('Points')), h('th', {}, t('What scores')))),
      h('tbody', {}, SCORE_MODEL.map(([name, max, text]) => h('tr', {}, h('td', { className: 'text-nowrap fw-medium' }, t(name)), h('td', { className: 'text-end' }, String(max)), h('td', { className: 'text-secondary' }, t(text))))))),
    h('div', { className: 'card-footer text-secondary' }, t('Grades: A+ ≥ 95, A ≥ 85, B ≥ 70, C ≥ 50, otherwise D. The negotiated algorithms are rated; weaker algorithms that the configuration also offers are listed as warnings.')));
}
