// A side panel (drawer) on the right edge of the page, built the way Bootstrap documents offcanvas
// (https://getbootstrap.com/docs/5.3/components/offcanvas/): an `.offcanvas.offcanvas-end` with `.offcanvas-header`, `.offcanvas-body` and, below
// the body, a footer that stays in view. Unlike a modal dialog it does not dim the page or trap the focus: the page stays usable and visible
// beside it (the page decides what to highlight there). Bootstrap's JavaScript is not used (it is not vendored). One drawer is open at a time;
// opening another one closes the first. It closes with its close button, with Escape (unless a dialog is open above it) and when the page
// route changes, because a drawer belongs to the page that opened it. It takes an entry of the browser's history (core/backnav.js): the Back button closes it
// instead of leaving the page. It starts below what the shell pins as the page's navigation (the top row and the menu, or the top row alone where the menu
// is not pinned), so the Refresh button, the bell and the menu stay usable; the title, stat cards and content beside it make room for it on a wide screen.
// The styles are in css/app.css.
//
// openDrawer({ title, subtitle?, icon?, body, footer?, onClose? }) returns { el, isOpen, setTitle, setBody, setFooter, close }:
//   title, subtitle  strings; setTitle(title, subtitle) replaces both
//   icon             an icon node shown before the title
//   body             a node (setBody replaces it and keeps the scroll position)
//   footer           a node or a list of nodes, always visible below the body (setFooter replaces them; empty hides the footer)
//   onClose          called once, however the drawer was closed (button, Escape, close(), a route change, another drawer replacing it)
//   guard            true for a form kept in the panel until its button: × and Escape then ask before discarding what was typed
import { h, disposeWidgets } from './dom.js';
import { dropEntry, pushEntry, retargetEntry } from './backnav.js';
import { closeButton, tr } from './ui.js';
import { confirmDialog } from './action.js';
import { t } from './i18n.js';

// How many drawers were opened, to give each title a unique id for aria-labelledby.
let opened = 0;
// The drawer that is open now, as { handle, teardown, entry, opener } (entry: its history entry; opener: what to focus on close), or null.
let current = null;

// Whether a key press should close the drawer: Escape, not already handled by a control (a menu or a dialog that took it), not part of
// an input method's composition, and no modal dialog open above the page.
export function closesOnKey({ key, defaultPrevented = false, isComposing = false }, dialogOpen = false) {
  return key === 'Escape' && !defaultPrevented && !isComposing && !dialogOpen;
}

// Normalizes a footer argument (a node, a list of nodes or nothing) to a flat list of nodes.
export const footerNodes = footer => [footer ?? []].flat(Infinity).filter(n => n != null && n !== false);

// The distance from the top of the window to the bottom of the navigation the shell keeps in sight there: the menu under the top row where the block sticks, else the top row.
function pinnedBottom() {
  const pin = document.querySelector('.fl-pin');
  const sticky = pin && getComputedStyle(pin).position === 'sticky';
  const anchor = sticky ? document.querySelector('.fl-menu') : document.querySelector('header.navbar');
  return Math.max(0, Math.round(anchor?.getBoundingClientRect().bottom ?? 0));
}

// Keeps the drawer below the pinned block while it is open: the block changes height with the window and with the page (a banner appears, the stat cards wrap).
// Returns what stops it.
function followPinned(el) {
  const place = () => el.style.setProperty('--fl-drawer-top', `${pinnedBottom()}px`);
  place();
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  for (const node of document.querySelectorAll('.fl-pin, .fl-menu, header.navbar')) watch?.observe(node);
  // Where the top row is not pinned it scrolls away, and the drawer rises with it.
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, { passive: true });
  return () => { watch?.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place); };
}

// Opens the drawer (see the header for the shape) and returns its handle.
export function openDrawer({ title, subtitle, icon, body, footer, onClose, guard = false } = {}) {
  // A drawer that replaces another takes over its history entry and the opener element to return focus to on close.
  const inherited = current?.entry ?? null;
  const opener = current?.opener ?? (typeof document !== 'undefined' ? document.activeElement : null);
  current?.teardown({ keepEntry: true });
  const titleId = `fl-drawer-title-${++opened}`;
  const titleNode = h('h2', { className: 'offcanvas-title fs-5 fw-semibold fl-drawer-title', id: titleId }, tr(title ?? ''));
  const subNode = h('div', { className: 'text-secondary small fl-drawer-sub' }, tr(subtitle ?? ''));
  const bodyBox = h('div', { className: 'offcanvas-body overflow-x-hidden text-break fl-drawer-body' }, body);
  const footBox = h('div', { className: 'd-flex flex-wrap align-items-center gap-2 px-4 py-2 border-top bg-surface fl-drawer-foot' }, footerNodes(footer));
  // A guarded panel (one that keeps what is typed to itself until its button is pressed) asks before the × or Escape throws
  // it away; the footer's buttons are explicit choices.
  let touched = false;
  if (guard) for (const type of ['input', 'change']) bodyBox.addEventListener(type, () => { touched = true; });
  const dismiss = async () => {
    if (!touched) return handle.close();
    const discard = await confirmDialog({
      title: t('Discard what you typed?'),
      body: h('p', { className: 'mb-0' }, t('What was typed or made in this panel is lost when it closes.')),
      cancel: 'Keep editing',
      cancelIcon: null,
      confirm: 'Discard',
      icon: 'x-lg',
      danger: true,
      staticBackdrop: false,
    });
    if (discard) handle.close();
  };
  const closeBtn = closeButton(dismiss, 'Close', { title: t('Close (Esc)') });
  icon?.classList.add('flex-shrink-0', 'mt-1', 'text-primary');
  const el = h('aside', { className: 'offcanvas offcanvas-end fl-drawer', tabIndex: -1 },
    h('div', { className: 'offcanvas-header align-items-start gap-2 border-bottom fl-drawer-head' }, icon ?? null, h('div', { className: 'flex-fill min-w-0 text-break fl-drawer-titles' }, titleNode, subNode), closeBtn),
    bodyBox, footBox);
  el.setAttribute('aria-labelledby', titleId);
  el.setAttribute('role', 'complementary');
  // d-flex would override the hidden attribute, so the footer is shown and hidden with d-none.
  const showFoot = on => { footBox.classList.toggle('d-none', !on); footBox.classList.toggle('d-flex', on); };
  subNode.hidden = !subtitle;
  showFoot(footBox.childNodes.length > 0);

  let alive = true;
  // Escape closes the drawer, unless something above it (a dialog, a menu) is dealing with the key.
  // preventDefault: the same key press would otherwise also cancel the question it opens.
  const onKey = e => { if (closesOnKey(e, Boolean(document.querySelector('dialog[open]')))) { e.preventDefault(); dismiss(); } };
  // The route changed: the drawer belongs to the page that opened it.
  const onRoute = () => teardown({ fromRoute: true });
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', onRoute);
  // Removes the drawer from the page, restores focus to the element that opened it, and calls onClose once.
  // keepEntry: another drawer takes over the history entry; fromHistory: the Back button already removed it; fromRoute: route changed.
  const teardown = opts => {
    if (!alive) return;
    alive = false;
    if (!opts?.keepEntry && !opts?.fromHistory) dropEntry(entry);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', onRoute);
    document.body.classList.remove('fl-drawer-open');
    unfollow();
    disposeWidgets(el);
    el.remove();
    if (current?.handle === handle) current = null;
    if (!opts?.keepEntry && !opts?.fromRoute && opener?.isConnected && typeof opener.focus === 'function') {
      opener.focus({ preventScroll: true });
    }
    onClose?.();
  };

  const handle = {
    el,
    isOpen: () => alive,
    setTitle(next, sub) {
      titleNode.textContent = tr(next ?? '');
      subNode.textContent = tr(sub ?? '');
      subNode.hidden = !sub;
    },
    // Replaces the body; the scroll position stays where it was.
    setBody(node) {
      const top = bodyBox.scrollTop;
      disposeWidgets(bodyBox);
      bodyBox.replaceChildren(node);
      bodyBox.scrollTop = top;
    },
    setFooter(nodes) {
      const list = footerNodes(nodes);
      footBox.replaceChildren(...list);
      showFoot(list.length > 0);
    },
    close: teardown,
  };
  const entry = inherited ?? pushEntry(() => teardown({ fromHistory: true }));
  if (inherited) retargetEntry(entry, () => teardown({ fromHistory: true }));
  current = { handle, teardown, entry, opener };
  // Inside the pinned block of the shell, so that it stacks with the top row: above the title and stat cards, below the menus (the bell's) that drop over it.
  (document.querySelector('.fl-pin') ?? document.body).append(el);
  const unfollow = followPinned(el);
  document.body.classList.add('fl-drawer-open');
  // The slide-in runs when the class is added after the first layout.
  requestAnimationFrame(() => el.classList.add('show'));
  return handle;
}
