// What would raise a connection's security score. The points themselves come from flab.ipsec; this only says which parts
// are short of their maximum, what would fill them, and the score and grade that alone would give. DOM-free.

const gradeOf = score => (score >= 95 ? 'A+' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D');

// The changes, each with the rating parts it fills.
const CHANGES = [
  ['pq', ['ike_ke', 'esp_pfs']],
  ['auth', ['ike_auth']],
  ['cipher', ['ike_enc', 'esp_enc']],
  ['hash', ['ike_prf']],
  ['hygiene', ['hygiene']],
];

// Turning PFS on with a classical group earns 3/4 of its points; post-quantum earns all.
const CLASSICAL = 0.75;

// The changes that would raise `rating`, biggest gain first: [{ id, gain, score, grade }].
export function improvements(rating) {
  const part = key => rating.parts.find(p => p.key === key);
  const total = rating.parts.reduce((n, p) => n + p.score, 0);
  const short = key => { const p = part(key); return p ? Math.max(0, p.max - p.score) : 0; };
  const pfs = part('esp_pfs');
  const gains = CHANGES.map(([id, keys]) => [id, keys.reduce((n, k) => n + short(k), 0)]);
  if (pfs && pfs.score === 0) gains.push(['pfs', pfs.max * CLASSICAL]);
  return gains.filter(([, gain]) => gain > 0.01)
    .map(([id, gain]) => {
      const score = Math.min(100, Math.floor(total + gain + 0.5));
      return { id, gain: Math.round(gain * 10) / 10, score, grade: gradeOf(score) };
    })
    .sort((a, b) => b.gain - a.gain);
}
