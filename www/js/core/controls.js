// Reusable command-bar controls: searchControl, selectControl, pauseControl, tabsControl and toggleControl. Each factory returns DOM nodes and keeps its value in a
// plain state object owned by the page, so values survive auto-refresh redraws. The shell sorts them into the page header by their
// class (`cmd-pause`, `cmd-view`: see core/app.js). The Refresh button is the shell's own.

import { h } from './dom.js';
import { icon } from './icons.js';
import { button } from './ui.js';
import { t } from './i18n.js';
import { pushEntry } from './backnav.js';

// Text filter bound to state[key]; calls onchange after every edit. Tabler's input with an icon (https://docs.tabler.io/ui/forms/elements).
export function searchControl(state, key, onchange, placeholder = 'Filter…') {
  const ph = t(placeholder);
  const input = h('input', {
    className: 'form-control', type: 'search', placeholder: ph, value: state[key],
    oninput: e => { state[key] = e.target.value; onchange(); },
  });
  input.setAttribute('aria-label', ph);
  return h('div', { className: 'input-icon search' }, input, h('span', { className: 'input-icon-addon' }, icon('search', 20)));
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

// Pause/resume toggle bound to state.paused.
export function pauseControl(state) {
  // The button re-labels itself in place, so no page redraw is needed; `flab:pause` lets the shell dim the interval badge.
  const btn = button(t('Pause'), 'pause-fill', () => {
    state.paused = !state.paused;
    btn.replaceChildren(icon(state.paused ? 'play-fill' : 'pause-fill'), state.paused ? t('Resume') : t('Pause'));
    btn.dispatchEvent?.(new CustomEvent('flab:pause', { bubbles: true }));
  }, 'btn-outline-secondary', { title: t('Pause or resume auto-refresh (p)') });
  btn.classList.add('cmd-pause');
  return btn;
}

// The views of a page, as a drop-down bound to state[key] (the same control as the filters beside it, so every page that has several views
// offers them the same way); options are [value, label] pairs, and a null entry leaves a separator line between two groups of views.
// A choice calls onchange(value). Returns { node, setOptions(options), go(value) } so a page can offer only the views that make sense
// (the selection falls back to the first one when its own disappears; the control is hidden below two views). The shell puts the first one
// beside the page title (class `cmd-view`), where it stays from view to view.
export function tabsControl(state, key, onchange) {
  let options = [];
  const node = h('select', {
    className: 'form-select w-auto cmd-view', ariaLabel: 'View', title: 'View',
    onchange: e => choose(e.target.value),
  });
  const choose = (value, { record = true } = {}) => {
    if (state[key] === value) return;
    const prev = state[key];
    const prevHash = typeof location !== 'undefined' ? location.hash : null;
    const prevY = typeof window !== 'undefined' ? window.scrollY : 0;
    state[key] = value;
    onchange(value);
    // If switching views did not change the URL hash (unlike DNS), record a backnav entry so Back restores the previous view.
    if (record && typeof history !== 'undefined' && typeof location !== 'undefined' && location.hash === prevHash) {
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
    node.hidden = options.filter(Boolean).length < 2;
    node.replaceChildren(...options.map(option => (option ? h('option', { value: option[0] }, t(option[1])) : h('hr'))));
    node.value = state[key];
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
      if (state[key] !== value) { choose(value); draw(); }
      return true;
    },
  };
}

// Two-state toggle bound to state[key]; the label shows the mode a click switches to.
export function toggleControl(state, key, [offLabel, onLabel], onchange) {
  // The button re-labels itself in place, so no page redraw is needed beyond what onchange does.
  const btn = button(state[key] ? onLabel : offLabel, null, () => {
    state[key] = !state[key];
    btn.textContent = state[key] ? onLabel : offLabel;
    onchange();
  });
  return btn;
}
