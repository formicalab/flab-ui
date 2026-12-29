// Reusable presentational components; every page composes its UI from these building blocks. Markup follows Tabler's documented components
// (the links are given where a component is not obvious). Groups: badge/alert/dismissAlert/muted/mono/spinner (inline), card/cardHead/statCard/statCards/emptyState/healthBanner
// (cards and summaries), table/sortHead, datagrid/datagridItem/extraOptions (labelled facts), button/closeButton/linkButton, trend/ring (Tabler sparklines),
// accordion/accordionItem (a foldable part). Strings passed to these are translated (tr); unknown keys pass through unchanged.

import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { can } from './ubus.js';
import { fmtRate } from './format.js';

// Translates a string; nodes and other values are returned unchanged.
export const tr = v => (typeof v === 'string' ? t(v) : v);

// The text of a failed plugin reply: a sentence with values arrives as `key` and `vars` beside the English `error`; `fallback` covers a reply without one.
export const replyText = (reply, fallback) => (reply?.key ? t(reply.key, reply.vars) : reply?.error ? t(reply.error) : fallback);

// Soft pill. kind: '' | success | warning | danger | info. Tabler's "light" badge variants give the tint in both color schemes.
const BADGE = { success: 'bg-success-lt', warning: 'bg-warning-lt', danger: 'bg-danger-lt', info: 'bg-info-lt' };
// `text` may be a string (translated) or nodes; `title` is a translation key.
export const badge = (text, kind = '', title = '') => h('span', { className: `badge ${BADGE[kind] ?? 'bg-secondary-lt'}`, title: title ? t(title) : '' }, tr(text));

// Subtle pill shown in the header of editable sections that save through the pending-changes bell with UCI rollback.
// Hidden automatically for read-only logins (cannot write UCI) so it never implies an unavailable action.
export const rollbackBadge = (timeoutS = 30, { editable = true } = {}) => {
  if (!editable || !can('uci', 'set')) return null;
  const s = typeof timeoutS === 'function' ? timeoutS() : timeoutS;
  return h('span', {
    className: 'badge badge-outline fl-rollback d-inline-flex align-items-center gap-1 fw-normal text-nowrap',
    title: t('Changes are staged in the pending-changes bell and applied with a {s} s automatic rollback timer if the router cannot be reached afterwards.', { s }),
  }, icon('shield-check', 14), t('Rollback · {s} s', { s }));
};

// A Tabler alert, marked up as in the docs (https://docs.tabler.io/ui/components/alert): the icon, then a heading (optional) and the
// description. `kind` is success, info, warning or danger; `actions` (optional) are buttons under the text; `props` sets other properties
// (an id, a role); `className` adds utilities (the page's columns already space the alerts, so there is no bottom margin by default).
export const alert = (kind, iconName, heading, description, actions, { className = 'mb-0', ...props } = {}) =>
  h('div', { className: `alert alert-${kind} ${className}`, role: 'alert', ...props },
    h('div', { className: 'alert-icon' }, icon(iconName, 24, 'alert-icon')),
    h('div', {},
      heading ? h('h3', { className: 'alert-heading' }, tr(heading)) : null,
      h('div', { className: 'alert-description' }, tr(description)),
      actions ? h('div', { className: 'btn-list mt-2' }, actions) : null));

// Dimmed inline text for placeholders such as "none" or "not available".
export const muted = text => h('span', { className: 'text-secondary' }, tr(text));

// Monospace inline text for addresses, keys, names and other identifiers.
export const mono = text => h('span', { className: 'font-monospace' }, text);

// Bootstrap loading indicator with a screen-reader label. Visible status text, when present, is supplied by a sibling.
export const spinner = (text = 'Loading…', extra = '') => h('span', { className: `spinner-border spinner-border-sm ${extra}`.trim(), role: 'status' },
  h('span', { className: 'visually-hidden' }, tr(text)));

// Badge kind for the 0-100 security grades (A+ … D) shown for Wi-Fi clients and IPsec connections.
export const GRADE_KIND = { 'A+': 'success', A: 'success', B: 'info', C: 'warning', D: 'danger' };

// Badge color of a wireless security label; shared so connected-device views do not depend on the radio UI module.
export const SECURITY_KIND = s => /WPA3|OWE/.test(s) ? 'success' : /WPA2/.test(s) ? 'warning' : /Open|WEP|^WPA-/.test(s) ? 'danger' : '';

// Badge color of a Wi-Fi client's signal in dBm: -50 and above strong, -70 and above usable, below that weak.
export const SIGNAL_KIND = s => s == null ? '' : s >= -50 ? 'success' : s >= -70 ? 'warning' : 'danger';

// The name and the badge color of a wireless band as netifd and the plugins give it ('2g', '5g', ...).
export const BAND_LABEL = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };
export const BAND_COLOR = { '2g': 'orange', '5g': 'azure', '6g': 'purple', '60g': 'indigo' };

// The Wi-Fi Alliance name of an 802.11 standard: "Wi-Fi 6" (Wi-Fi 6E in the 6 GHz band), or null for the legacy ones.
const GENERATION = { '802.11n': 'Wi-Fi 4', '802.11ac': 'Wi-Fi 5', '802.11ax': 'Wi-Fi 6', '802.11be': 'Wi-Fi 7' };
export const wifiGeneration = (standard, band) => (standard === '802.11ax' && band === '6g' ? 'Wi-Fi 6E' : GENERATION[standard] ?? null);
// Both names, "Wi-Fi 7 (802.11be)"; a legacy standard keeps its own name, null stays null.
export const wifiStandardName = (standard, band) => (wifiGeneration(standard, band) ? `${wifiGeneration(standard, band)} (${standard})` : standard ?? null);

// The link rates of a flab.wifi client, towards it (↓) and from it (↑), or null.
export const wifiRates = c => (c.tx == null && c.rx == null ? null : `↓ ${fmtRate(c.tx)} ↑ ${fmtRate(c.rx)} Mbit/s`);

// What a flab.wifi client negotiated, in one line: authentication (AKM), cipher, SAE group and protected management frames.
export const wifiSecurityDetails = c => [c.akm, c.cipher, c.sae_group != null ? t('SAE group {n}', { n: c.sae_group }) : null,
  c.pmf == null ? null : c.pmf ? 'PMF' : t('no PMF')].filter(Boolean).join(' · ');

// The security score of a flab.wifi client (`rating`) as a badge: grade and points, with * when a value had to be assumed.
export const ratingBadge = r => badge(`${r.grade} · ${r.score}${r.partial ? '*' : ''}`, GRADE_KIND[r.grade],
  t('Security score: A+ from 95, A from 85, B from 70, C from 50, else D. A * means a value the access point did not report was taken as average.'));

// The four parts of a client's score as a sum, "48 + 25 + 10* + 10"; * marks an assumed value. Null without them.
export const ratingSum = r => (r.points ? ['akm', 'cipher', 'group', 'pmf'].map(k => `${r.points[k]}${r.assumed?.includes(k) ? '*' : ''}`).join(' + ') : null);

// A card with an optional header row and a body (any node or list of nodes); `extra` adds CSS classes. Use cardHead() for the usual header.
export const card = (header, body, extra = '') => h('div', { className: `card ${extra}` },
  header ? h('div', { className: 'card-header' }, h('h3', { className: 'card-title d-flex align-items-center gap-2' }, tr(header))) : null, body);

// The header of a card the way Tabler's cards do it: an avatar with an icon in the colour of `tone`, the title with an optional subtitle
// beneath, and `end` (a badge, buttons, a tab group) at the right.
export const cardHead = ({ iconName, tone = 'primary', title, subtitle = null, end = null }) => h('div', { className: 'card-header' },
  h('span', { className: `avatar avatar-sm bg-${tone}-lt text-${tone} me-3 flex-shrink-0` }, icon(iconName, 20)),
  h('div', { className: 'flex-fill min-w-0' }, h('h3', { className: 'card-title text-break' }, tr(title)), subtitle ? h('div', { className: 'card-subtitle text-break' }, tr(subtitle)) : null),
  end ? h('div', { className: 'card-actions d-flex align-items-center flex-wrap gap-2' }, end) : null);

// One section of a Tabler accordion (https://docs.tabler.io/ui/components/accordion): a header button that folds the body away, with the
// chevron of `.accordion-button-toggle`. `title` is a node or a list of nodes, `iconName` an optional leading icon, `body` a node or a list of
// nodes. `open` is the initial state; `onToggle(open)` lets the page remember the choice across redraws. Put the items in an `accordion()`.
export function accordionItem({ id, title, iconName = null, body, open = false, onToggle }) {
  const button = h('button', { type: 'button', className: `accordion-button${open ? '' : ' collapsed'}` },
    iconName ? h('span', { className: 'accordion-button-icon' }, icon(iconName, 24)) : null, title,
    h('span', { className: 'accordion-button-toggle' }, icon('chevron-down', 24)));
  button.setAttribute('data-bs-toggle', 'collapse');
  button.setAttribute('data-bs-target', `#${id}`);
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-controls', id);
  const panel = h('div', { id, className: `accordion-collapse collapse${open ? ' show' : ''}` }, h('div', { className: 'accordion-body' }, body));
  // The events bubble, so a section nested in this one must not be taken for it.
  panel.addEventListener('shown.bs.collapse', e => { if (e.target === panel) onToggle?.(true); });
  panel.addEventListener('hidden.bs.collapse', e => { if (e.target === panel) onToggle?.(false); });
  return h('div', { className: 'accordion-item bg-surface' }, h('h3', { className: 'accordion-header' }, button), panel);
}

// The accordion that holds the sections from accordionItem(); the chevron is at the start of the header (Tabler's `accordion-inverted`).
export const accordion = items => h('div', { className: 'accordion accordion-inverted' }, items);

// One figure as Tabler's stat card: an avatar with an icon on the left, the label above the value and a line of context beneath. `tone` is a Tabler
// color name (the avatar's tint); `valueClass` colors the value. Its `tile`, `label`, `value` and `sub` classes are hooks of the browser tests.
// (`sub` also gets a tooltip with its text, since a long one is cut off.)
export const statCard = (label, value, sub, { iconName = null, tone = 'primary', valueClass = '' } = {}) => {
  const subText = tr(sub);
  return h('div', { className: 'col' },
    h('div', { className: 'card card-sm tile' }, h('div', { className: 'card-body' }, h('div', { className: 'row align-items-center g-3 flex-nowrap' },
      iconName ? h('div', { className: 'col-auto' }, h('span', { className: `avatar bg-${tone}-lt text-${tone}` }, icon(iconName, 20))) : null,
      h('div', { className: 'col min-w-0' },
        h('div', { className: 'subheader label' }, tr(label)),
        h('div', { className: `h2 mb-0 value num ${valueClass}`.trim() }, tr(value)),
        sub ? h('div', { className: 'text-secondary small sub text-truncate', title: typeof subText === 'string' ? subText : '' }, subText) : null)))));
};

// A row of stat cards (see statCard), marked `fl-summary` so that the shell lifts it into the pinned block above the page's cards (core/app.js). One
// column each: one on a phone, two on a small screen; then all in one row up to four cards, three per row for five or six (one row of six on an extra-wide
// screen) and for more than six three per row (four on an extra-wide screen).
export const statCards = (...cards) => h('div', { className: `row row-deck row-cards fl-summary row-cols-1 row-cols-sm-2 ${cards.length > 6 ? 'row-cols-lg-3 row-cols-xxl-4' : cards.length > 4 ? 'row-cols-lg-3 row-cols-xxl-6' : `row-cols-xl-${Math.max(2, cards.length)}`}` }, cards);

// Simple table: cols are labels, rows are arrays of nodes or strings.
export const table = (cols, rows) => h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
  h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, tr(c))))),
  h('tbody', {}, rows.length
    ? rows.map(r => h('tr', {}, r.map(c => h('td', {}, c))))
    : h('tr', {}, h('td', { colSpan: cols.length, className: 'text-secondary' }, t('Nothing to show'))))));

// Sortable table column heading using Tabler's `.table-sort`: double chevron when unsorted, single directional
// chevron (`.asc` / `.desc`) when active, with `aria-sort` on the <th>. `dir` is 'asc' | 'desc' | 1 | -1 | '' | 0 | null.
export function sortHead(label, dir, onclick, { cls = '', style = '', title = 'Sort' } = {}) {
  const state = dir === 'asc' || dir === 1 ? 'asc' : dir === 'desc' || dir === -1 ? 'desc' : '';
  const th = h('th', { ...(cls ? { className: cls } : {}), ...(style ? { style } : {}) },
    h('button', { type: 'button', className: `table-sort${state ? ` ${state}` : ''}`, title: tr(title), onclick }, tr(label)));
  if (state) th.setAttribute('aria-sort', state === 'asc' ? 'ascending' : 'descending');
  return th;
}

// One entry of Tabler's datagrid (https://docs.tabler.io/ui/components/datagrid): a small title over the content, which breaks long words so that a key
// or an address wraps instead of overflowing. `tooltip` is the title attribute, `note` a dimmed line under the content and `wide` makes the entry take
// a whole row. It is null when the content is null, undefined or empty, so a fact that is not known leaves its place out.
export const datagridItem = (title, content, { tooltip, wide, note } = {}) => (content == null || content === '' ? null
  : h('div', { className: 'datagrid-item', ...(tooltip ? { title: tr(tooltip) } : {}), ...(wide ? { style: 'grid-column: 1 / -1' } : {}) },
    h('div', { className: 'datagrid-title' }, tr(title)),
    h('div', { className: 'datagrid-content text-break' }, content, note ? h('div', { className: 'text-secondary small' }, tr(note)) : null)));

// Tabler's datagrid: titled values in as many columns as fit. `rows` are [label, content, wide] (see datagridItem) or entries already made with
// datagridItem; a null row and one without content are left out. `width` is the least width of a column (--tblr-datagrid-item-width), `padding` the
// space around the entries (--tblr-datagrid-padding) and `cls` adds classes.
export const datagrid = (rows, { width, padding, cls = '' } = {}) => {
  const style = [width && `--tblr-datagrid-item-width: ${width}`, padding && `--tblr-datagrid-padding: ${padding}`].filter(Boolean).join('; ');
  return h('div', { className: `datagrid ${cls}`.trim(), ...(style ? { style } : {}) },
    rows.map(row => (Array.isArray(row) ? datagridItem(row[0], row[1], { wide: row[2] }) : row)));
};

// The options of a section that a page has no control for, read only, as a description list under a note that names the `file`. `rows` are [key, value]
// pairs; there is nothing (null) when there are none. `cls` is the page's hook class.
export const extraOptions = (rows, file, cls = '') => (rows.length
  ? h('div', { className: `${cls} border-top pt-3`.trim() },
    h('p', { className: 'text-secondary small mb-2' }, t('Other options in this section of {file}. This page has no control for them; change them in the file.', { file })),
    h('dl', { className: 'row mb-0' }, rows.flatMap(([k, v]) => [h('dt', { className: 'col-sm-4 col-xl-3 font-monospace fw-normal' }, k), h('dd', { className: 'col-sm-8 col-xl-9 font-monospace' }, v)])))
  : null);

// Small button with an optional leading icon. `cls` picks a Bootstrap variant and may add page classes; `props` sets
// other element properties. An icon-only button needs a title or ariaLabel.
export const button = (label, iconName, onclick, cls = 'btn-outline-secondary', props = {}) => {
  const p = props.title ? { ...props, title: tr(props.title) } : props;
  return h('button', {
    type: 'button', ...p,
    className: `btn btn-sm ${cls}`,
    onclick,
  }, iconName ? icon(iconName) : null, tr(label) || null);
};

// An icon-only button for one row action (Tabler's `btn-icon`), named by its tooltip and accessible label. `props` sets
// other element properties (a `title` there replaces the tooltip, not the label).
export const iconButton = (iconName, label, onclick, { variant = 'btn-ghost-secondary', ...props } = {}) => {
  const name = tr(label);
  return h('button', { type: 'button', title: name, ariaLabel: name, ...props, className: `btn btn-icon btn-sm ${variant}`, onclick }, icon(iconName, 20));
};

// The gear button that opens a row's settings.
export const settingsButton = (label, onclick, props = {}) => iconButton('gear', label, onclick, props);

// The small x that closes a dialog or drawer or dismisses an alert. `label` names it for screen readers and as its tooltip; `props`
// sets other properties.
export const closeButton = (onclick, label = 'Close', props = {}) => {
  const lbl = tr(label);
  return h('button', { type: 'button', className: 'btn-close', ariaLabel: lbl, title: lbl, ...props, onclick });
};

// A dismissible message, such as the outcome of an action: `kind` is an alert color, `content` a string or nodes, `onDismiss` forgets it.
export const dismissAlert = (kind, content, onDismiss, role = 'alert') =>
  h('div', { className: `alert alert-${kind} alert-dismissible mb-0`, role }, tr(content), closeButton(onDismiss, 'Dismiss'));

// A button that reads as a link: a jump to another place, inside a table cell or a line of text. `cls` adds classes (`font-monospace`).
export const linkButton = (label, onclick, props = {}, cls = '') =>
  h('button', { type: 'button', className: `btn btn-link btn-sm p-0 ${cls}`.trim(), ...props, onclick }, tr(label));

// A trend line with Tabler's sparkline (https://docs.tabler.io/ui/components/sparkline): the numbers go in data attributes and Tabler draws the
// SVG. It is made by hand here because the page is built after Tabler's own start-up, which only draws the sparklines already on the page.
// `min` and `max` fix the scale (percentages share one); `cls` sets the color (a text-* class); `label` is what a screen reader hears.
export function trend(values, { min, max, label, cls = 'text-primary', height = '4.5rem' } = {}) {
  // Too few points make no line; the page polls, so the line appears after a few readings.
  if (values.length < 3) return h('div', { className: 'text-secondary small' }, t('measuring…'));
  const el = h('span', { className: `sparkline ${cls}` });
  el.setAttribute('data-bs-toggle', 'sparkline');
  el.setAttribute('data-bs-values', values.map(v => v.toFixed(1)).join(','));
  el.setAttribute('data-bs-fill', 'auto');
  if (min != null) el.setAttribute('data-bs-min', String(min));
  if (max != null) el.setAttribute('data-bs-max', String(max));
  el.setAttribute('aria-label', t(label ?? 'Trend'));
  el.setAttribute('style', `--tblr-sparkline-width: 100%; --tblr-sparkline-height: ${height}`);
  globalThis.tabler?.Sparkline?.getOrCreateInstance(el);
  return el;
}

// A ring gauge with Tabler's sparkline of type circle: `value` is a share of 100 drawn as the ring, `label` is what is printed in the middle ('auto' is
// the percentage, any other text is printed as is), `cls` a text-* color, `size` the box in px. Made by hand like trend(), for the same reason.
export function ring(value, { label = 'auto', cls = 'text-primary', size = 96, stroke = 6, title = 'Gauge' } = {}) {
  const el = h('span', { className: `sparkline sparkline-lg sparkline-square ${cls}` });
  el.setAttribute('data-bs-toggle', 'sparkline');
  el.setAttribute('data-bs-type', 'circle');
  el.setAttribute('data-bs-values', String(Math.min(100, Math.max(0, Number(value) || 0)).toFixed(1)));
  el.setAttribute('data-bs-label', label);
  el.setAttribute('data-bs-width', String(size));
  el.setAttribute('data-bs-height', String(size));
  el.setAttribute('aria-label', t(title));
  el.setAttribute('style', `--tblr-sparkline-width: ${size}px; --tblr-sparkline-height: ${size}px; --tblr-sparkline-stroke-width: ${stroke}; --tblr-sparkline-label-font-size: ${Math.round(size / 4.2)}px`);
  globalThis.tabler?.Sparkline?.getOrCreateInstance(el);
  return el;
}

// A card holding Tabler's empty state (https://docs.tabler.io/ui/components/empty): a sentence and an optional next action, shown when a page has
// nothing to list.
export const emptyState = (text, action = null) =>
  h('div', { className: 'card' }, h('div', { className: 'card-body' }, h('div', { className: 'empty' },
    h('div', { className: 'empty-icon' }, icon('info-circle', 24)),
    h('p', { className: 'empty-title' }, tr(text)),
    action ? h('div', { className: 'empty-action' }, action) : null)));

// A Tabler alert listing what needs attention ({ level: 'bad' | 'warn' | 'info', text }), or a green all-clear. The `net-health` class and the
// level are kept as hooks for the browser tests.
export function healthBanner(list, okText) {
  if (!list.length) return alert('success', 'check-circle', null, tr(okText), null, { className: 'mb-0 net-health ok', role: 'status' });
  const worst = list.some(f => f.level === 'bad') ? 'bad' : list.some(f => f.level === 'warn') ? 'warn' : 'info';
  const variant = { bad: 'danger', warn: 'warning', info: 'info' }[worst];
  return alert(variant, worst === 'bad' ? 'x-circle' : worst === 'warn' ? 'exclamation-triangle' : 'info-circle', null,
    h('ul', { className: 'alert-list' }, list.map(f => h('li', { className: f.level }, tr(f.text)))), null, { className: `mb-0 net-health ${worst}` });
}
