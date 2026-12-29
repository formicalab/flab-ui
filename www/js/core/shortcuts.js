// The shell's keyboard shortcuts (not while typing or in an open dialog): `r` refreshes, `p` toggles Pause, `/` focuses the page's filter and `?`
// shows the list.
import { h } from './dom.js';
import { button } from './ui.js';
import { openDialog } from './modal.js';
import { t } from './i18n.js';

// The cheat sheet, opened by `?` or from the user menu.
export function openShortcutsDialog() {
  if (document.querySelector?.('dialog[open]')) return;
  const rows = [
    ['r', t('Refresh the current page immediately')],
    ['p', t('Pause or resume auto-refresh')],
    ['/', t('Focus the filter box on the page')],
    ['Esc', t('Close the open side panel or dialog')],
    ['?', t('Show this keyboard shortcuts list')],
  ];
  const dialog = openDialog({
    title: t('Keyboard shortcuts'),
    body: h('dl', { className: 'row g-2 mb-0' }, rows.flatMap(([key, desc]) => [
      h('dt', { className: 'col-3' }, h('kbd', {}, key)),
      h('dd', { className: 'col-9 mb-0 text-secondary' }, desc),
    ])),
    footer: button('Close', null, () => dialog.close(), 'btn-primary'),
  });
}

// Handles a keydown: `refresh()` reloads the page, `pauseButton()` is the page's Pause button (null when it has none on show).
export function onShortcut(e, { refresh, pauseButton }) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
  if (document.querySelector?.('dialog[open]')) return;
  if (e.key === 'r') {
    e.preventDefault();
    refresh();
  } else if (e.key === 'p') {
    const btn = pauseButton();
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  } else if (e.key === '/') {
    const input = [...(document.querySelectorAll?.('input[type="search"]') ?? [])]
      .find(el => !el.disabled && !el.hidden && el.offsetParent !== null);
    if (input) { e.preventDefault(); input.focus(); input.select?.(); }
  } else if (e.key === '?') {
    e.preventDefault();
    openShortcutsDialog();
  }
}
