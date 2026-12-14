// Small pieces the tabs of the Traffic page share: the bar that shows a share and the footer of a table card ("Show all").
// Tabler's progress and card footer only.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { fmtPct } from './model.js';

// A share as a Tabler progress bar with its percentage; `pct` is 0-100 and `color` a `bg-*` class (the page's state colors, or primary
// for a plain share).
export const shareBar = (pct, color = 'bg-primary') => h('div', { className: 'tr-share d-flex align-items-center gap-2', style: 'min-width: 8rem' },
  h('div', { className: 'progress progress-sm flex-fill', style: 'min-width: 3.5rem', role: 'progressbar', ariaLabel: t('Share'),
    ariaValueMin: '0', ariaValueMax: '100', ariaValueNow: String(Math.round(pct)) },
  h('div', { className: `progress-bar ${color}`, style: `width: ${pct}%` })),
  h('span', { className: 'text-secondary small text-end num', style: 'min-width: 2.6rem' }, `${fmtPct(pct)}%`));

// The footer line of a table card: a sentence and, optionally, the button that lifts the limit.
export const moreFooter = (text, button = null) => h('div', { className: 'tr-more card-footer d-flex align-items-center gap-3' },
  h('span', { className: 'text-secondary' }, typeof text === 'string' ? t(text) : text), button);
