// "Security": where each tunnel wins and loses points, what would raise its grade, and how the score is worked out. The
// points come from flab.ipsec; score.js says which changes would fill the missing ones.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, cardHead, linkButton, muted, GRADE_KIND } from '../../core/ui.js';
import { connTitle } from './names.js';
import { improvements } from './score.js';
import { fold } from './parts.js';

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

const ADVICE = {
  pq: 'Add post-quantum ML-KEM to the key exchange of both phases (hybrid). The remote gateway must support it.',
  auth: 'Use certificates instead of the pre-shared key.',
  cipher: 'Use a 256-bit AEAD cipher (AES-256-GCM or ChaCha20-Poly1305).',
  hash: 'Use SHA-384 or SHA-512 for the PRF and integrity.',
  hygiene: 'Turn on dead peer detection and keep key lifetimes short.',
  pfs: 'Turn on perfect forward secrecy for the child SA.',
};

const BAR = { good: 'bg-success', fair: 'bg-warning', weak: 'bg-danger' };
// Points are shown with at most one decimal.
const round = n => Math.round(n * 10) / 10;

// The parts of one rating as segments as wide as their maximum, filled by the points earned.
const scoreBar = rating => h('div', { className: 'ipsec-scorebar', role: 'img', ariaLabel: t('Security score {score}/100', { score: rating.score }) },
  rating.parts.map(p => h('div', { className: 'ipsec-seg', style: `flex-basis:${p.max}%`, title: `${t(p.label)}: ${t('{score}/{max} pts', { score: round(p.score), max: p.max })}` },
    h('div', { className: BAR[p.level] ?? 'bg-primary', style: `width:${p.max ? p.score / p.max * 100 : 0}%` }))));

// A score bar, grade and lost points for each connection, with the key to the numbered parts.
function scoresCard(data) {
  return h('div', { className: 'card ipsec-scores' },
    cardHead({ iconName: 'shield-check', title: t('Where each tunnel wins and loses points'), subtitle: t('Seven parts, 100 points; hover a part for its name') }),
    h('div', { className: 'card-body vstack gap-3' },
      data.connections.map(c => h('div', { className: 'ipsec-scorerow d-flex flex-wrap align-items-center gap-3' },
        h('div', { className: 'ipsec-scorename' }, linkButton(connTitle(c), () => data.open(c), { title: t('Show everything about {name}', { name: connTitle(c) }) }, 'fw-bold')),
        h('div', { className: 'flex-fill' }, scoreBar(c.rating)),
        h('span', { className: `badge fs-4 bg-${GRADE_KIND[c.rating.grade] ?? 'secondary'}-lt` }, c.rating.grade, h('span', { className: 'fw-normal ms-1' }, `${c.rating.score}/100`)),
        h('div', { className: 'ipsec-lost small text-secondary w-100' }, lostText(c.rating)))),
      h('div', { className: 'small text-secondary d-flex flex-wrap gap-3 pt-2 border-top' },
        SCORE_MODEL.map(([name, max], i) => h('span', {}, h('b', {}, `${i + 1}.`), ' ', `${t(name)} (${max})`)))));
}

// "Missing: IKE key exchange 5 pts, Authentication 4 pts."
const lostText = rating => {
  const short = rating.parts.filter(p => p.max - p.score > 0.01).map(p => `${t(p.label)} −${round(p.max - p.score)}`);
  return short.length ? t('Points lost: {list}', { list: short.join(', ') }) : t('No points lost.');
};

// The advice grouped by change across the connections (orphans left out), with the largest gain in points and the lowest score reached.
function raiseCard(data) {
  const changes = new Map();
  for (const c of data.connections) {
    if (c.orphan) continue;
    for (const change of improvements(c.rating)) {
      if (!changes.has(change.id)) changes.set(change.id, []);
      changes.get(change.id).push({ conn: c, ...change });
    }
  }
  // The largest gain a change brings to any of its connections, as shown; the changes are listed by it.
  const gainOf = hits => Math.max(...hits.map(x => x.gain));
  const list = [...changes].sort((a, b) => gainOf(b[1]) - gainOf(a[1]));
  const item = ([id, hits]) => {
    const gain = gainOf(hits);
    const worst = hits.reduce((a, x) => (x.score < a.score ? x : a));
    return h('li', { className: 'list-group-item d-flex flex-wrap align-items-center gap-3 ipsec-advice' },
      badge(t('+{n} pts', { n: gain }), 'success'),
      h('div', { className: 'flex-fill' }, h('div', { className: 'fw-medium' }, t(ADVICE[id])),
        h('div', { className: 'small text-secondary' }, t('{names}: this alone brings them to at least {grade} ({score}).', { names: hits.map(x => connTitle(x.conn)).join(', '), grade: worst.grade, score: worst.score }))));
  };
  return h('div', { className: 'card ipsec-raise' },
    cardHead({ iconName: 'arrow-up', title: t('How to raise the grade'), subtitle: t('Each change on its own; both ends must be configured alike') }),
    list.length ? h('ul', { className: 'list-group list-group-flush' }, list.map(item))
      : h('div', { className: 'card-body' }, muted(t('Every connection has the highest score.'))));
}

// The scoring rules and grade thresholds, folded away; `state` remembers whether the fold is open.
function modelCard(state) {
  return h('div', { className: 'card' }, h('div', { className: 'card-body' },
    fold(state, 'score-model', t('How the score is calculated'), h('div', { className: 'mt-3' },
      h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter score-model' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Part')), h('th', { className: 'text-end' }, t('Points')), h('th', {}, t('What scores')))),
        h('tbody', {}, SCORE_MODEL.map(([name, max, text]) => h('tr', {}, h('td', { className: 'text-nowrap fw-medium' }, t(name)), h('td', { className: 'text-end' }, String(max)), h('td', { className: 'text-secondary' }, t(text))))))),
      h('p', { className: 'text-secondary mb-0' }, t('Grades: A+ ≥ 95, A ≥ 85, B ≥ 70, C ≥ 50, otherwise D. The negotiated algorithms are rated; weaker algorithms that the configuration also offers are listed as warnings.'))), '')));
}

// The content of the Security view; without connections only the model card (the other entries are null).
export function securityCards(data, state) {
  return [data.connections.length ? scoresCard(data) : null, data.connections.length ? raiseCard(data) : null, modelCard(state)];
}
