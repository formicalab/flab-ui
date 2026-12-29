// The bell of the top row: the configuration changes that are waiting. Its badge counts the unsaved edits (primary when valid, blinking red when one
// has an error), and the menu holds them with the buttons to discard or save them (the editors' review, core/forms.js reviewBanner); an amber dot
// alone says changes are staged in the session but not applied. It also follows a save in progress, so that its countdown and outcome are seen on
// any page. createBell() returns the menu item and what the shell tells it.
import { h, withAttrs } from './dom.js';
import { icon } from './icons.js';
import { alert, button, spinner } from './ui.js';
import { t, tn } from './i18n.js';

const APPLY_TONES = { ok: ['success', 'check-circle'], warn: ['warning', 'exclamation-triangle'], bad: ['danger', 'x-circle'] };

export function createBell() {
  const dot = h('span', { className: 'badge bg-primary text-primary-fg position-absolute', hidden: true });
  const pendingText = h('div', { className: 'text-secondary' }, t('Nothing is pending.'));
  const draftHost = h('div', { className: 'vstack gap-3' });
  const otherDraftsHost = h('div', { className: 'vstack gap-2', hidden: true });
  // A save in progress, and its outcome when it ended while another page was open.
  const applyHost = h('div', { hidden: true });
  const link = withAttrs(h('a', { className: 'nav-link px-0 position-relative', href: '#', role: 'button' }, icon('bell', 24), dot),
    { 'data-bs-toggle': 'dropdown', 'data-bs-auto-close': 'outside', 'aria-label': t('Show pending changes'), 'aria-expanded': 'false' });
  const menu = h('div', { className: 'dropdown-menu dropdown-menu-arrow dropdown-menu-end dropdown-menu-card', style: 'width: min(28rem, calc(100vw - 1.5rem))' },
    h('div', { className: 'card' },
      h('div', { className: 'card-header' }, h('h2', { className: 'card-title' }, t('Configuration changes'))),
      h('div', { className: 'card-body vstack gap-3', style: 'max-height: 70vh; overflow-y: auto' }, applyHost, draftHost, otherDraftsHost, pendingText)));
  // Closes the drop-down (after Save, Discard, a Show or Open button), also when Tabler's script made no instance for it.
  const close = () => {
    const inst = globalThis.tabler?.Dropdown?.getInstance?.(link);
    if (inst) { inst.hide(); return; }
    link.classList.remove('show');
    link.setAttribute('aria-expanded', 'false');
    menu.classList.remove('show');
  };
  draftHost.addEventListener?.('flab:bell-close', close);
  const node = h('div', { className: 'nav-item dropdown' }, link, menu);

  // The unsaved edits of the open page, unsaved drafts remembered from other visited pages (one per editor, which pages
  // may share), changes staged in the session, and a save in progress or the outcome of one that ended while another page was
  // open ({ id, routeId, label, until, result }).
  const state = { staged: 0, editors: [], routeId: null, routeLabel: '', drafts: new Map(), apply: null };
  let applyTimer = null;
  const applySeconds = () => Math.max(0, Math.ceil((state.apply.until - Date.now()) / 1000));
  const openButton = routeId => button('Open', 'arrow-right', () => { close(); location.hash = `#${routeId}`; }, 'btn-outline-secondary btn-sm');

  const paintApply = () => {
    const a = state.apply;
    applyHost.hidden = !a;
    if (!a) return applyHost.replaceChildren();
    if (!a.result) {
      return applyHost.replaceChildren(h('div', { className: 'd-flex align-items-start gap-2' }, spinner(), h('div', {},
        h('div', { className: 'fw-semibold' }, t('Applying the changes of {page}…', { page: a.label })),
        a.until ? h('div', { className: 'text-secondary small' }, t('Unless confirmed, the router puts the previous settings back in about {seconds} s.', { seconds: applySeconds() })) : null)));
    }
    const [kind, iconName] = APPLY_TONES[a.result.kind] ?? APPLY_TONES.bad;
    applyHost.replaceChildren(alert(kind, iconName, a.label, a.result.text, [
      openButton(a.routeId),
      button('Dismiss', 'x-lg', () => { state.apply = null; paint(); }, 'btn-ghost-secondary btn-sm')]));
  };

  // Redraws the badge and the list of drafts from the state.
  const paint = () => {
    const curCount = state.editors.reduce((n, e) => n + e.pendingState.count, 0);
    const curInvalid = state.editors.some(e => e.pendingState.invalid);
    const current = new Set(state.editors.map(e => e.editorKey));
    for (const e of state.editors) {
      const { count, invalid } = e.pendingState;
      if (count > 0) state.drafts.set(e.editorKey, { id: state.routeId, label: state.routeLabel, count, invalid });
      else state.drafts.delete(e.editorKey);
    }
    const byPage = new Map();
    for (const [key, d] of state.drafts) {
      // A save in progress is not an unsaved draft.
      if (current.has(key) || (state.apply && !state.apply.result && key === state.apply.id)) continue;
      const seen = byPage.get(d.id);
      byPage.set(d.id, seen ? { ...d, count: seen.count + d.count, invalid: seen.invalid || d.invalid } : d);
    }
    const others = [...byPage.values()];
    const count = curCount + others.reduce((n, d) => n + d.count, 0);
    const invalid = curInvalid || others.some(d => d.invalid);
    dot.hidden = !count && !state.staged;
    dot.textContent = count ? String(count) : '';
    const tone = invalid ? 'bg-red text-red-fg badge-blink' : count ? 'bg-primary text-primary-fg' : 'bg-warning text-warning-fg';
    dot.className = `badge ${tone} position-absolute`;
    // Staged changes alone are a dot, unsaved edits a number.
    dot.setAttribute('style', `top: .1rem; right: -.35rem; font-size: .65rem; ${count ? 'min-width: 1.1rem; padding: .1rem .3rem' : 'min-width: .55rem; height: .55rem; padding: 0'}`);
    link.setAttribute('aria-label', count
      ? (invalid ? t('Show pending changes: {n} unsaved, with errors', { n: count }) : t('Show pending changes: {n} unsaved', { n: count }))
      : t('Show pending changes'));
    otherDraftsHost.hidden = !others.length;
    otherDraftsHost.replaceChildren(...(others.length ? [
      curCount ? h('hr', { className: 'my-1' }) : null,
      h('div', { className: 'subheader mb-0' }, t('Unsaved drafts on other pages')),
      ...others.map(d => h('div', { className: 'd-flex align-items-center justify-content-between gap-2' },
        h('div', { className: 'small' }, h('strong', {}, d.label), ' · ', tn('{n} unsaved change', '{n} unsaved changes', d.count),
          d.invalid ? h('span', { className: 'text-danger ms-1' }, t('(with errors)')) : null),
        openButton(d.id))),
    ].filter(Boolean) : []));
    pendingText.hidden = (Boolean(count) || Boolean(state.apply)) && !state.staged;
    pendingText.textContent = state.staged
      ? tn('{n} staged change in this session, not applied yet.', '{n} staged changes in this session, not applied yet.', state.staged)
      : t('Nothing is pending.');
    // A save shows on the badge too: the seconds left while it runs, then whether it worked.
    paintApply();
    const a = state.apply;
    if (!a) return;
    dot.hidden = false;
    const failed = a.result && a.result.kind !== 'ok';
    dot.textContent = !a.result ? (a.until ? String(applySeconds()) : '…') : failed ? '!' : '✓';
    dot.className = `badge ${!a.result ? 'bg-azure text-azure-fg' : failed ? 'bg-red text-red-fg' : 'bg-success text-success-fg'} position-absolute`;
    dot.setAttribute('style', 'top: .1rem; right: -.35rem; font-size: .65rem; min-width: 1.1rem; padding: .1rem .3rem');
  };

  return {
    node,
    // Unsaved edits on any visited page, for the warning before the tab is closed.
    hasUnsaved: () => state.editors.some(e => e.pendingState.count > 0) || state.drafts.size > 0,
    // The route the page's drafts are attributed to.
    setRoute: (id, label) => {
      state.routeId = id;
      state.routeLabel = label;
      // The page shows its own outcome.
      if (state.apply?.result && state.apply.routeId === id) state.apply = null;
    },
    // A save started (`until`: when the router would revert it, or null) or ended (`result`), from core/editpage.js.
    onApply: ({ id, until, result, done }) => {
      if (!done) {
        state.apply = { id, routeId: state.routeId, label: state.routeLabel, until, result: null };
        clearInterval(applyTimer);
        applyTimer = setInterval(paint, 1000);
      } else {
        if (state.apply?.id !== id) return;
        clearInterval(applyTimer);
        // Saved: the draft kept from that page is gone.
        if (result?.kind === 'ok') state.drafts.delete(id);
        state.apply = result && state.apply.routeId !== state.routeId ? { ...state.apply, result } : null;
      }
      paint();
    },
    // Forgets the drafts and saves remembered from other pages (on sign-out and session expiry).
    clearDrafts: () => { clearInterval(applyTimer); state.drafts.clear(); state.apply = null; },
    setStaged: count => { state.staged = count; paint(); },
    // The editors of the open page (their review banners): their pending edits go into the bell, and the bell follows them.
    setEditors: (nodes, { preserve = false } = {}) => {
      for (const e of state.editors) e.removeEventListener('flab:pending', paint);
      state.editors = nodes;
      for (const e of nodes) e.addEventListener('flab:pending', paint);
      draftHost.replaceChildren(...nodes.map(e => e.pendingBox));
      if (!preserve) paint();
    },
  };
}
