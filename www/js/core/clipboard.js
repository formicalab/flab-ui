// Copying text to the clipboard: full buttons (Toolbox) and subtle inline icon buttons for addresses/prefixes.
import { h } from './dom.js';
import { icon } from './icons.js';
import { button } from './ui.js';
import { t } from './i18n.js';

// A function, because every button needs a node of its own.
const copyIcon = () => icon('copy', 14, 'icon-inline');

// Copies `text` to the clipboard (the async API where the page may use it, a selected textarea otherwise). Resolves to
// whether it worked.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { value: text, style: 'position:fixed;opacity:0' });
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* no clipboard access at all */ }
    area.remove();
    return ok;
  }
}

// A button that copies `text` and says so on itself for a moment. `label` is what it normally reads.
export function copyButton(text, label = t('Copy')) {
  return button(label, null, async e => {
    const btn = e.currentTarget;
    const ok = await copyText(text);
    btn.textContent = ok ? t('Copied') : t('Copy failed');
    setTimeout(() => { btn.textContent = label; }, 1500);
  });
}

// A monospace value paired with a subtle hover-revealed copy icon (copies `value`, which defaults to `text`).
// An optional `suffix` (e.g. a small muted tag like IA_NA) sits right after the text, before the hover-only copy icon, so there is no blank gap when unhovered.
export function copyValue(text, value = text, suffix = null) {
  let reset;
  const copyTip = t('Copy {value}', { value });
  const btn = h('button', {
    type: 'button',
    className: 'btn btn-link btn-sm p-0 text-secondary fl-copy',
    title: copyTip,
    onclick: async e => {
      e.stopPropagation();
      const ok = await copyText(value);
      clearTimeout(reset);
      btn.classList.toggle('text-success', ok);
      btn.classList.toggle('text-secondary', !ok);
      btn.classList.add('is-copied');
      btn.title = ok ? t('Copied') : t('Copy failed');
      btn.replaceChildren(ok ? icon('check2', 14, 'icon-inline') : copyIcon());
      reset = setTimeout(() => {
        btn.classList.remove('text-success', 'is-copied');
        btn.classList.add('text-secondary');
        btn.title = copyTip;
        btn.replaceChildren(copyIcon());
      }, 1500);
    },
  }, copyIcon());
  btn.setAttribute('aria-label', copyTip);
  return h('span', { className: 'd-inline-flex align-items-center gap-1 fl-copy-wrap' },
    h('span', { className: 'font-monospace' }, text), suffix, btn);
}
