// Small pieces the IPsec cards share: the badge of an algorithm colored by its strength and the strength bar.
// Tabler's components only: badge and progress.
import { h } from '../../core/dom.js';
import { badge } from '../../core/ui.js';
import { t } from '../../core/i18n.js';

// The rating levels of flab.ipsec (and 'info' for neutral facts) as Tabler colors; any other level is an uncolored outline badge.
const LEVEL_COLOR = { good: 'success', fair: 'warning', weak: 'danger', info: 'info' };
const PROGRESS_COLOR = { good: 'success', fair: 'warning', weak: 'danger' };

// An algorithm or value as a badge colored by `level` (good | fair | weak | info); no level gives an outline badge. `title` explains it.
export const alg = (text, level = '', title = '') => LEVEL_COLOR[level]
  ? badge(text, LEVEL_COLOR[level], title)
  : h('span', { className: 'badge badge-outline', title }, text);

// A <details> that stays as it was left across the redraws of the poll (`ui.open` is the set of open keys).
export function fold(ui, key, summary, content, cls = 'mt-2') {
  const el = h('details', { className: cls, open: ui.open.has(key) }, h('summary', { className: 'cursor-pointer text-primary small' }, summary), content);
  el.addEventListener('toggle', () => { if (el.open) ui.open.add(key); else ui.open.delete(key); });
  return el;
}

// A thin progress bar for `score` out of `max`; `level` (good | fair | weak) colors it.
export function levelBar(score, max, level, label = t('Score')) {
  const value = Math.min(100, Math.max(0, max ? score / max * 100 : 0));
  return h('div', { className: 'progress progress-sm', role: 'progressbar', ariaLabel: label, ariaValueMin: '0', ariaValueMax: '100', ariaValueNow: String(Math.round(value)) },
    h('div', { className: `progress-bar bg-${PROGRESS_COLOR[level] ?? 'primary'}`, style: `width:${value}%` }));
}

// Elapsed / remaining lifetime as a stacked progress bar: the part used up, the part until the soft limit (`rekeyIn`, where a new SA is negotiated)
// and, when there is a hard limit (`expiresIn`), the stretch between the two limits.
export function lifetime({ elapsed, rekeyIn, expiresIn }) {
  const end = expiresIn != null ? elapsed + expiresIn : elapsed + (rekeyIn ?? 0);
  // A value as a percentage of the bar's full length, clamped to 0-100.
  const pct = v => end > 0 ? Math.min(100, Math.max(0, v / end * 100)) : 0;
  const used = pct(elapsed);
  const soft = rekeyIn != null && expiresIn != null ? pct(elapsed + rekeyIn) : 100;
  const seg = (width, bar) => h('div', { className: 'progress', style: `width:${width}%` }, bar ? h('div', { className: `progress-bar ${bar}` }) : null);
  return h('div', { className: 'progress-stacked progress-sm', role: 'progressbar', ariaLabel: t('Lifetime elapsed'),
    ariaValueMin: '0', ariaValueMax: '100', ariaValueNow: String(Math.round(used)) },
  seg(used, 'bg-primary'), seg(Math.max(0, soft - used), null), soft < 100 ? seg(100 - soft, 'bg-warning-lt') : null);
}
