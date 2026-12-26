// Tabler's settings layout for a page with several sections: the sections are listed on the left (an avatar, the name and a line of what each
// holds; below the lg breakpoint the list is one wrapping row above the panel, without the group headings) and the one picked is shown on the right as a card. Every panel is in the page, so the controls of
// a hidden one can still be checked and marked; only the one on show is visible. Picking a section redraws nothing.
//
//   const layout = createSections({ prefix: 'set', label: 'Settings sections', items, current, onPick });
//   layout.panel(id, header, body)    the card of a section: `header` is a card header (cardHead), `body` its content
//   layout.panelOf(id, ...nodes)      a section made of cards built elsewhere, one under the other, with no card around them
//   layout.build()                    the list and the panels as one row to put in the page
//   layout.show(id)                   puts a section on show (a Show button of the review uses it)
//   layout.markErrors()               puts a red dot on the sections that hold a control marked `is-invalid`
//   layout.setError(id, on)           puts or removes the red dot of one section (for an error the page knows without a control to find)
// `items` are { id, title, iconName, blurb, group? }: a `group` names a heading above the first item of its run. `prefix` names the hooks: the
// list entries are `<prefix>-tab` with the id `<prefix>-tab-<id>`, the cards `<prefix>-panel` with `<prefix>-panel-<id>`, the dots
// `<prefix>-nav-error`. `footer` is a node under the list, for a button that adds a section. `current` is the id on show when the page is built and `onPick(id)` tells the page which one the user picked, so the
// choice survives the redraw of the poll. `layout.panels` holds the panel elements by id, for a page that decorates or scrolls to them.
import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { pushEntry } from './backnav.js';

// Latest mounted `show(id)` per section prefix, so a backnav restore still hits the live DOM after auto-refresh redraws.
const latest = new Map();

// The height of the sticky header at the top of the window (navbar, pinned blocks, review banner), in px.
export function stickyBottom() {
  return [...document.querySelectorAll('.fl-pin, .navbar, .fl-banner')].reduce((max, node) => {
    const style = getComputedStyle(node);
    if (style.position !== 'sticky' && style.position !== 'fixed') return max;
    const r = node.getBoundingClientRect();
    return r.height > 0 && r.top <= 1 ? Math.max(max, r.bottom) : max;
  }, 0);
}

// Builds the layout for one view (see above).
export function createSections({ prefix, label, items, current, onPick = () => {}, footer = null }) {
  let on = items.some(i => i.id === current) ? current : items[0].id;
  const tabs = {};
  const panels = {};
  let rightPane = null;

  // The icon of a list entry, filled for the section on show.
  const avatarCls = active => `avatar avatar-sm flex-shrink-0 ${active ? 'bg-primary text-primary-fg' : 'bg-primary-lt'}`;
  const avatar = (active, iconName) => h('span', { className: avatarCls(active) }, icon(iconName, 18));

  // Puts section `id` on show (no history entry; see jump).
  const show = id => {
    if (!tabs[id]) return;
    on = id;
    onPick(id);
    for (const [key, el] of Object.entries(tabs)) {
      const active = key === id;
      el.classList.toggle('active', active);
      el.ariaSelected = String(active);
      el.firstElementChild.className = avatarCls(active);
    }
    for (const [key, el] of Object.entries(panels)) el.hidden = key !== id;
  };
  latest.set(prefix, show);

  // Scrolls the active panel (or the right-hand pane if the panel loads lazily) into view when its top is hidden above the sticky header or below the fold.
  const reveal = id => {
    const el = panels[id] ?? rightPane;
    if (!el || typeof window === 'undefined') return;
    requestAnimationFrame(() => {
      const top = stickyBottom();
      const rect = el.getBoundingClientRect();
      if (rect.top < top || rect.top > window.innerHeight - 40)
        window.scrollBy({ top: rect.top - top - 16, behavior: 'smooth' });
    });
  };

  // Switches to section `id` and records a browser history entry (plus scroll position) so Back returns here.
  const jump = id => {
    if (!tabs[id] || id === on) return;
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      const prev = on;
      const prevY = typeof window !== 'undefined' ? window.scrollY : 0;
      pushEntry(() => {
        latest.get(prefix)?.(prev);
        if (typeof window !== 'undefined') requestAnimationFrame(() => window.scrollTo({ top: prevY, behavior: 'instant' }));
      });
    }
    show(id);
    reveal(id);
  };

  // The list entry of one section; `item.raw` keeps a title that is data (a file or context name) from being translated.
  const tab = item => {
    const el = h('button', {
      type: 'button', role: 'tab', ariaSelected: String(item.id === on), id: `${prefix}-tab-${item.id}`,
      className: `${prefix}-tab list-group-item list-group-item-action d-flex align-items-center gap-3 flex-fill flex-lg-grow-0${item.id === on ? ' active' : ''}`,
      onclick: () => jump(item.id),
    }, avatar(item.id === on, item.iconName),
    h('span', { className: 'd-flex flex-column text-start min-w-0' }, h('span', { className: 'fw-medium' }, !item.raw && typeof item.title === 'string' ? t(item.title) : item.title), item.blurb ? h('span', { className: 'small text-secondary text-truncate d-none d-xl-block' }, typeof item.blurb === 'string' ? t(item.blurb) : item.blurb) : null),
    h('span', { className: `${prefix}-nav-error status-dot status-red ms-auto flex-shrink-0`, hidden: true, title: t('A value in this section must be fixed') }));
    tabs[item.id] = el;
    return el;
  };

  return {
    panel(id, header, body) {
      return panels[id] = h('section', { className: `${prefix}-panel card`, id: `${prefix}-panel-${id}`, hidden: id !== on }, header, h('div', { className: 'card-body' }, body));
    },
    // A section whose content is built as cards of their own (a table card, several cards one under the other): they are the panel, with no card around them.
    panelOf(id, ...nodes) {
      return panels[id] = h('section', { className: `${prefix}-panel vstack gap-3`, id: `${prefix}-panel-${id}`, hidden: id !== on }, ...nodes.flat(Infinity).filter(n => n != null && n !== false));
    },
    build() {
      const list = [];
      let group = null;
      for (const item of items) {
        if (item.group && item.group !== group) list.push(h('div', { className: 'list-group-header d-none d-lg-block' }, t(item.group)));
        group = item.group ?? null;
        list.push(tab(item));
      }
      rightPane = h('div', { className: 'col-lg-8 col-xl-9' }, items.map(i => panels[i.id]).filter(Boolean));
      return h('div', { className: 'row g-3' },
        h('div', { className: 'col-lg-4 col-xl-3' }, h('div', { className: 'card fl-sections-nav' }, h('div', { className: 'list-group list-group-flush flex-row flex-wrap flex-lg-column', role: 'tablist', ariaLabel: t(label) }, list), footer ? h('div', { className: 'card-footer' }, footer) : null)),
        rightPane);
    },
    show,
    jump,
    panels,
    setError(id, on) {
      const dot = tabs[id]?.querySelector(`.${prefix}-nav-error`);
      if (dot) dot.hidden = !on;
    },
    markErrors() {
      for (const [id, el] of Object.entries(tabs)) el.querySelector(`.${prefix}-nav-error`).hidden = !panels[id]?.querySelector('.is-invalid');
    },
  };
}
