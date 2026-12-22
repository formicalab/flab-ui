// Small view parts the Toolbox's views share: the message lines under a form or a result, the icon of a finding's level, the
// "working" spinner line, a date, the bar of a time and the Tabler accordion that folds a part away. Kept here so that every view
// words and draws them the same way.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError } from '../../core/ubus.js';
import { accordion, accordionItem, alert, spinner } from '../../core/ui.js';
import { t } from '../../core/i18n.js';

// Translates a string; nodes pass through.
const tr = v => (typeof v === 'string' ? t(v) : v);

// Puts nodes (or text) in the {name} places of a translated sentence, so its word order can change with the language.
export const rich = (text, parts) => text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? parts[part] ?? `{${part}}` : part));

// The Tabler alert variant, the icon and the extra hook class of each kind of message line (`rt-error` is the base class: it is the
// one the page's tests know).
const BANNER = { error: ['danger', 'x-circle', ''], warn: ['warning', 'exclamation-triangle', ' warn'], ok: ['success', 'check-circle', ' ok'] };

// A message line with its icon: `kind` is 'error' (red), 'warn' (amber) or 'ok' (green).
export const banner = (text, kind = 'error') => alert(BANNER[kind][0], BANNER[kind][1], null, text, null, { className: `mb-0 rt-error${BANNER[kind][2]}` });

// The icon of a finding or verdict level: 'ok', 'warn', 'bad' or 'info' (a note that is neither good nor bad).
export const LEVEL_ICON = { ok: 'check-circle', warn: 'exclamation-triangle', bad: 'x-circle', info: 'info-circle' };

// The text colour of each level.
export const LEVEL_TEXT = { ok: 'text-success', warn: 'text-warning', bad: 'text-danger', info: 'text-secondary' };

// The icon of a level, in the colour of the level.
function levelIcon(level) {
  const el = icon(LEVEL_ICON[level]);
  el.classList.add(LEVEL_TEXT[level], 'flex-shrink-0');
  return el;
}

// A list of findings ({ level, text }) as the check lines of a result, or null when there are none.
export const findingList = list => (list.length ? h('div', { className: 'rt-findings vstack gap-1' }, list.map(n => h('div', { className: `rt-finding ${n.level} d-flex align-items-start gap-2` }, levelIcon(n.level), h('span', {}, tr(n.text))))) : null);

// A spinner with `text`, for a part of a result that is still being worked on.
export const working = text => h('span', { className: 'rt-running d-inline-flex align-items-center gap-2 text-secondary' }, spinner(text), tr(text));

// The words of a failed ubus call: the plugin's own message, or a hint when the session has ended.
export const failure = e => (e instanceof AuthError ? t('The session has expired. Sign in again.') : e.message);

// A date (milliseconds) as "2026-12-25", or a dash.
export const day = ms => (ms == null ? '–' : new Date(ms).toISOString().slice(0, 10));

// A time with a small bar next to it, as long as the time is compared with the largest one `max` (never narrower than 3%).
export const timeBar = (text, ms, max) => h('span', { className: 'd-inline-flex align-items-center justify-content-end gap-2' }, text,
  h('span', { className: 'rt-bar progress progress-sm', style: 'width: 7rem' }, h('span', { className: 'progress-bar', style: `width:${Math.max(3, ms / max * 100).toFixed(0)}%` })));

// A table in a card of its own, scrolling sideways when it is wider than the screen (Tabler's card-table inside a small card): the frame every result table uses.
export const tableFrame = table => h('div', { className: 'card card-sm overflow-hidden' }, h('div', { className: 'table-responsive' }, table));

// Which folds are open, by id: the views are rebuilt every time output arrives, so the choice is kept here.
const folds = new Map();

// A one-section Tabler accordion that folds `body` away under `title`. `cls` adds hook classes. The open state is remembered under `id`
// (shared by the redraws), or by the caller through `open` and `onToggle`.
export function fold(id, title, body, { cls = '', iconName = null, open, onToggle } = {}) {
  const el = accordion([accordionItem({
    id, title: tr(title), iconName, body, open: open ?? folds.get(id) ?? false,
    onToggle: on => { folds.set(id, on); onToggle?.(on); },
  })]);
  if (cls) el.classList.add(...cls.split(' '));
  return el;
}
