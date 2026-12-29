// DOM building blocks the side panels (panels.js) and the wizard (wizard.js) share: a numbered section, the topics of a panel (each under a heading), the
// advanced options block, the list of devices to pick from, the protocol cards, the facts list and the link to another page. They only build nodes from the items
// panelmodel.js computes. Tabler only: the device list is Tabler's select group, the protocol cards are small Tabler cards, the facts are a datagrid; the `np-` classes
// stay as hooks for the tests.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, tr } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { PROTO_CARDS } from './panelmodel.js';

// A section of a panel: an optional number, a title, a plain-words lead and the body.
export function section(num, title, lead, ...body) {
  return h('section', { className: 'np-sec vstack gap-2' },
    h('h3', { className: 'np-h h4 mb-0 d-flex align-items-center gap-2' }, num ? h('span', { className: 'avatar avatar-xs rounded-circle bg-primary-lt flex-shrink-0' }, String(num)) : null, h('span', {}, tr(title))),
    lead ? h('p', { className: 'text-secondary small mb-0' }, tr(lead)) : null, ...body);
}

// What a kind of device item is called, for its badge.
const KIND_LABEL = { bridge: 'bridge device', port: 'network device', vlan: 'VLAN device', alias: 'another interface', conduit: 'CPU link', device: 'device', unknown: 'not found' };

// A list of choices, one radio each (Tabler's select group): `items` are { value, title, kind, what, usedBy, up?, warn? } (panelmodel.deviceItems), `value` the
// chosen one, `name` the radio group's name and `onPick(value)` is called on a change. `none` adds a first choice without a device ({ value: '', title, what }).
export function optionList({ name, items, value, disabled, onPick, none }) {
  const all = none ? [{ kind: 'none', usedBy: [], ...none }, ...items] : items;
  const list = h('div', { className: 'form-selectgroup form-selectgroup-boxes d-flex flex-column flex-nowrap overflow-y-auto p-1', style: 'max-height: 26rem', role: 'radiogroup' }, all.map(item => {
    const on = item.value === value;
    const input = h('input', { className: 'form-selectgroup-input', type: 'radio', name, value: item.value, checked: on, disabled, onchange: () => onPick(item.value) });
    return h('label', { className: `np-opt form-selectgroup-item flex-shrink-0${on ? ' on' : ''}${disabled ? ' off' : ''}` }, input,
      h('div', { className: 'form-selectgroup-label d-flex align-items-start gap-3 p-2' },
        h('span', { className: 'form-selectgroup-check flex-shrink-0 mt-1' }),
        h('div', { className: 'vstack gap-1 text-break' },
          h('div', { className: 'd-flex flex-wrap align-items-center gap-1 column-gap-2' }, h('strong', { className: 'font-monospace' }, item.title),
            item.kind && item.kind !== 'none' ? badge(KIND_LABEL[item.kind] ?? item.kind, item.kind === 'unknown' ? 'warning' : '') : null,
            item.up != null ? h('span', { className: `status-dot ${item.up ? 'status-green' : 'status-secondary'}`, title: item.up ? t('up') : t('down') }) : null),
          item.what ? h('div', { className: 'text-secondary small' }, tr(item.what)) : null,
          item.kind === 'none' || !item.usedBy.length ? null : h('div', { className: 'text-secondary small' }, t('Used by: {list}', { list: item.usedBy.join(', ') })),
          item.warn ? h('div', { className: 'text-warning small' }, tr(item.warn)) : null)));
  }));
  // The list scrolls when it is long: bring the chosen device into view once it is laid out.
  requestAnimationFrame(() => { const on = list.querySelector('.np-opt.on'); if (on) list.scrollTop = Math.max(0, on.offsetTop - list.offsetTop - 8); });
  return list;
}

// The protocol cards: one button per protocol with what it is for and what it asks for. `current` is the chosen protocol; `onPick(id)` is called on a
// click; `dropped(id)` (optional) gives the labels of the options a switch to that protocol drops.
export function protoCards({ current, disabled, onPick, dropped, cols }) {
  return choiceGrid(PROTO_CARDS.map(c => {
    const on = c.id === current;
    const drops = !on && dropped ? dropped(c.id) : [];
    const button = choiceButton(on, disabled, () => { if (!on) onPick(c.id); },
      h('div', { className: 'd-flex flex-wrap align-items-center gap-1 column-gap-2' }, h('strong', {}, tr(c.title)), on ? badge('selected', 'info') : null),
      h('div', { className: 'text-secondary small' }, tr(c.blurb)),
      h('div', { className: 'small' }, h('span', { className: 'text-secondary' }, t('Asks for: ')), tr(c.asks)),
      drops.length ? h('div', { className: 'text-warning small' }, t('Switching drops: {list}.', { list: drops.join(', ') })) : null);
    button.dataset.proto = c.id;
    return button;
  }), t('Protocol'), cols);
}

// A choice that is a small Tabler card and a radio button (`role="radio"`, `aria-checked`): the chosen one has the primary border and tint.
export function choiceButton(on, disabled, onclick, ...kids) {
  const button = h('button', { type: 'button', className: `np-proto${on ? ' on border-primary bg-primary-lt' : ''}${disabled ? ' opacity-50' : ''} card card-sm text-start w-100 h-100`, role: 'radio', disabled, onclick },
    h('div', { className: 'card-body p-2 vstack gap-1' }, ...kids));
  button.setAttribute('aria-checked', String(on));
  return button;
}

// The choice buttons in a grid: one column on a narrow screen and, by default, two from the small breakpoint on (`cols` is the class of each cell).
export const choiceGrid = (buttons, label, cols = 'col-12 col-sm-6') => h('div', { className: 'row g-2', role: 'radiogroup', ...(label ? { ariaLabel: label } : {}) }, buttons.map(b => h('div', { className: cols }, b)));

// The controls of a form as a row of columns (a field takes the whole width of a panel; `cols` gives a field of a wider form its share). A check box
// goes inside a column of its own: were it the column, the column's padding would replace the inset that holds the box, which then sticks out.
export function fieldRows(controls, cols = 'col-12') {
  return h('div', { className: 'row g-3' }, controls.flat().map(c => {
    if (c?.classList.contains('set-check')) return h('div', { className: cols }, c);
    c?.classList.add(...cols.split(' '));
    return c;
  }));
}

// A list of "label, value" facts (a description list in Bootstrap's grid: the label beside the value, wrapping in a narrow panel): `rows` are
// [label, node-or-text] pairs (null rows are skipped).
export const infoList = rows => h('dl', { className: 'np-info row gx-0 gy-2 mb-0' },
  rows.filter(Boolean).flatMap(([k, v]) => [h('dt', { className: 'col-5 pe-2 fw-normal text-secondary text-break' }, tr(k)), h('dd', { className: 'col-7 mb-0 text-break' }, v)]));

// A link to another page of the UI.
export const pageLink = (href, text) => h('a', { href, className: 'text-break' }, tr(text));

// The facts of a topic as a small tinted card ("Running now"); nothing when there are none.
export const nowBox = rows => (rows.filter(Boolean).length
  ? h('div', { className: 'bl-now card card-sm bg-surface-secondary' }, h('div', { className: 'card-body p-2 vstack gap-1' }, h('div', { className: 'subheader' }, t('Running now')), infoList(rows)))
  : null);

// One topic of a panel, under a heading of its own (as the Firewall page's drawer does it): an icon, the name and a few badges saying how it is now, the legend in
// plain words and then the body.
export function topicItem({ iconName, title, badges = [], lead, body }) {
  return h('section', { className: 'np-topic vstack gap-3' },
    h('div', {},
      h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, iconName ? icon(iconName, 18) : null, h('strong', { className: 'np-topic-title subheader' }, tr(title)), badges.filter(Boolean)),
      lead ? h('p', { className: 'text-secondary small mb-0 mt-1' }, tr(lead)) : null),
    ...[body].flat().filter(Boolean));
}

// The topics of a panel one under the other, separated by a rule (all open: nothing folds).
export const topicFold = items => {
  const list = items.filter(Boolean);
  list.slice(1).forEach(item => item.classList.add('border-top', 'pt-3'));
  return h('div', { className: 'np-topics vstack gap-3' }, list);
};

// The advanced options of a panel as a plain block under the essential ones: a heading with how many of them hold a value, then the groups (a title, its legend and its
// fields), then `extra` (the options the page has no control for). `groups` is [{ group, fields }], `controlOf(field)` builds a control, `isSetField(field)` tells whether
// an option holds a value. Nothing when there is nothing to show.
export function advancedSection({ groups, controlOf, isSetField, extra = null, cols }) {
  if (!groups.length && !extra) return null;
  const set = groups.flatMap(g => g.fields).filter(isSetField).length;
  return h('section', { className: 'np-adv vstack gap-3' },
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, h('strong', { className: 'subheader' }, t('Advanced options')), set ? badge(t('{n} set', { n: set }), 'info', 'Advanced options that hold a value') : null),
    ...groups.map(({ group, fields }) => h('div', { className: 'vstack gap-2' },
      group ? h('h4', { className: 'mb-0' }, tr(group.title)) : null, group?.legend ? h('p', { className: 'text-secondary small mb-0' }, tr(group.legend)) : null,
      fieldRows(fields.map(controlOf), cols))),
    extra ?? null);
}
