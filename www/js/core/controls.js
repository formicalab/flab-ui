// Reusable command-bar controls: searchControl, selectControl, pauseControl, tabsControl and toggleControl. Each factory returns DOM nodes and keeps its value in a
// plain state object owned by the page, so values survive auto-refresh redraws. The shell sorts them into the page header by their
// class (`cmd-pause`, `cmd-view`: see core/app.js). The Refresh button is the shell's own.

import { h } from './dom.js';
import { icon } from './icons.js';
import { button } from './ui.js';
import { t } from './i18n.js';
import { pushEntry } from './backnav.js';

// Text filter bound to state[key]; calls onchange after every edit. Tabler's input with an icon (https://docs.tabler.io/ui/forms/elements).
export function searchControl(state, key, onchange, placeholder = 'Filter…', { cls = '', inputCls = '', small = false, ariaLabel = null, style = '' } = {}) {
  const ph = t(placeholder);
  const wrap = h('div', { className: `input-icon search${cls ? ` ${cls}` : ''}${state[key] ? ' has-value' : ''}`, ...(style ? { style } : {}) });
  const input = h('input', {
    className: `form-control${small ? ' form-control-sm' : ''}${inputCls ? ` ${inputCls}` : ''}`,
    type: 'search', placeholder: ph, value: state[key] ?? '', autocomplete: 'off', spellcheck: false,
    title: t('{ph} (press / to focus)', { ph }),
    oninput: e => { state[key] = e.target.value; wrap.classList.toggle('has-value', Boolean(state[key])); onchange(); },
  });
  input.setAttribute('aria-label', ariaLabel ? t(ariaLabel) : ph);
  const kbd = h('span', { className: 'input-icon-addon fl-kbd d-none d-md-flex' }, h('kbd', {}, '/'));
  kbd.setAttribute('aria-hidden', 'true');
  wrap.append(h('span', { className: 'input-icon-addon' }, icon('search', small ? 16 : 18)), input, kbd);
  return wrap;
}

// Drop-down bound to state[key]. Returns { node, setOptions(options) } where options are [value, label] pairs.
export function selectControl(state, key, onchange, title) {
  const select = h('select', {
    className: 'form-select w-auto', title: title ? t(title) : title,
    onchange: e => { state[key] = e.target.value; onchange(); },
  });
  return {
    node: select,
    setOptions(options) {
      select.replaceChildren(...options.map(([value, label]) => h('option', { value }, t(label))));
      if (!options.some(([value]) => value === state[key])) state[key] = options[0][0];
      select.value = state[key];
    },
  };
}

// Pause/resume toggle bound to state.paused (which outlives the button: the button starts from it).
export function pauseControl(state) {
  // The button re-labels itself in place, so no page redraw is needed; `flab:pause` lets the shell dim the interval badge.
  const label = () => (state.paused ? t('Resume') : t('Pause'));
  const glyph = () => (state.paused ? 'play-fill' : 'pause-fill');
  const btn = button(label(), glyph(), () => {
    state.paused = !state.paused;
    btn.replaceChildren(icon(glyph()), label());
    btn.dispatchEvent?.(new CustomEvent('flab:pause', { bubbles: true }));
  }, 'btn-outline-secondary', { title: t('Pause or resume auto-refresh (p)') });
  btn.classList.add('cmd-pause');
  return btn;
}

// The views of a page, bound to state[key]: offers a visible segmented control (node.viewTabs) on md+ for 2-4 plain views
// and a native <select> drop-down (node) on narrow screens or when there are 5+ / grouped views. Options are [value, label]
// pairs, and a null entry leaves a separator line between groups. Returns { node, setOptions(options), go(value) }.
export function tabsControl(state, key, onchange) {
  let options = [];
  const node = h('select', {
    className: 'form-select w-auto cmd-view', ariaLabel: t('View'), title: t('View'),
    onchange: e => choose(e.target.value),
  });
  const viewTabs = h('div', { className: 'nav nav-segmented cmd-view-tabs d-none', role: 'tablist' });
  viewTabs.setAttribute('aria-label', t('View'));
  node.viewTabs = viewTabs;
  // Switches to view `value` and redraws the choices.
  const choose = value => {
    if (state[key] === value) return;
    const prev = state[key];
    const prevHash = typeof location !== 'undefined' ? location.hash : null;
    const prevY = typeof window !== 'undefined' ? window.scrollY : 0;
    state[key] = value;
    draw();
    onchange(value);
    // If switching views did not change the URL hash (unlike DNS), record a backnav entry so Back restores the previous view.
    if (typeof history !== 'undefined' && typeof location !== 'undefined' && location.hash === prevHash) {
      pushEntry(() => {
        state[key] = prev;
        draw();
        onchange(prev);
        if (typeof window !== 'undefined') requestAnimationFrame(() => window.scrollTo({ top: prevY, behavior: 'instant' }));
      });
    }
  };
  // Rebuilds the choices from the current options and selects the current view.
  const draw = () => {
    const plain = options.filter(Boolean);
    const show = plain.length >= 2;
    const segmented = show && plain.length <= 4 && !options.includes(null);
    node.hidden = !show;
    node.className = `form-select w-auto cmd-view${segmented ? ' d-md-none' : ''}`;
    node.replaceChildren(...options.map(option => (option ? h('option', { value: option[0] }, t(option[1])) : h('hr'))));
    node.value = state[key];
    viewTabs.hidden = !segmented;
    viewTabs.className = `nav nav-segmented cmd-view-tabs${segmented ? ' d-none d-md-inline-flex' : ' d-none'}`;
    viewTabs.replaceChildren(...(segmented ? plain.map(([value, label]) => {
      const active = value === state[key];
      const btn = h('button', {
        type: 'button', role: 'tab',
        className: `nav-link${active ? ' active' : ''}`,
        onclick: () => choose(value),
      }, t(label));
      btn.setAttribute('aria-selected', String(active));
      return btn;
    }) : []));
  };
  return {
    node,
    setOptions(next) {
      options = next;
      const first = options.find(Boolean);
      if (!options.some(option => option && option[0] === state[key])) state[key] = first[0];
      draw();
    },
    // Chooses the view `value` as a choice in the list would; false when there is no such view.
    go(value) {
      if (!options.some(option => option && option[0] === value)) return false;
      if (state[key] !== value) choose(value);
      return true;
    },
  };
}

// Two-state toggle bound to state[key]; the label shows the mode a click switches to.
export function toggleControl(state, key, [offLabel, onLabel], onchange) {
  // The button re-labels itself in place, so no page redraw is needed beyond what onchange does.
  const btn = button(state[key] ? onLabel : offLabel, null, () => {
    state[key] = !state[key];
    btn.textContent = t(state[key] ? onLabel : offLabel);
    onchange();
  });
  return btn;
}
