// The channel picker of a radio's settings panel: the channels the regulatory domain allows as clickable tiles (Tabler buttons, one colour per state: see paint()). Hovering
// (or focusing) a tile previews the block of channels the radio would occupy at the width of its mode, in blue, or in red
// when the block does not fit; clicking selects the channel, and the Auto button hands the choice to the radio. Nothing
// is saved here: the choice goes into the page's draft and the review banner takes it from there. The state classes of the tiles (`cur`, `span`,
// `pv`...) are hooks as much as styles: the Tabler button variant of each state is chosen next to them.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { t } from '../../core/i18n.js';
import { runningBlock, spanOf, widthOf } from './channels.js';

// "5170–5330 MHz" for a span.
const mhz = s => `${s.lo}–${s.hi} MHz`;

// What a block is, in words: "channels 36–64 (5170–5330 MHz)" for a run of channels, and for a 40 MHz block on
// 2.4 GHz "channel 4 with channel 8 above it (2417–2457 MHz), covering channels 4–8". Channels that only stick out
// of the block are counted: " and partly overlapping 4 more".
function describeSpan(s, channel) {
  const covered = [...s.channels, ...s.inside].sort((a, b) => a - b);
  const range = covered.length > 1 ? t('channels {from}–{to}', { from: covered[0], to: covered.at(-1) }) : t('channel {n}', { n: covered[0] });
  let text = `${range} (${mhz(s)})`;
  if (s.secondary) {
    const vars = { channel, other: s.channels.find(c => c !== channel), span: mhz(s), range };
    text = s.secondary === 'above' ? t('channel {channel} with channel {other} above it ({span}), covering {range}', vars) : t('channel {channel} with channel {other} below it ({span}), covering {range}', vars);
  }
  if (s.overlap.length) text += t(' and partly overlapping {n} more', { n: s.overlap.length });
  return text;
}

// The Tabler button classes of a tile in the states `state` (the strongest state wins): your choice and a preview are filled, the running channel is blue and
// its block outlined, what a preview covers or touches is outlined in the info colour, and what the radio cannot use is dimmed.
const VARIANTS = [['pv-bad', 'btn-danger'], ['pv', 'btn-info'], ['sel', 'btn-success'], ['pend', 'btn-outline-success'], ['cur', 'btn-primary'],
  ['in', 'btn-outline-info'], ['ov', 'btn-ghost-info'], ['span', 'btn-outline-primary'], ['span-in', 'btn-ghost-primary']];
// The button classes for a tile in the given states: the variant of the strongest state plus the modifiers.
function variant(state) {
  const base = VARIANTS.find(([s]) => state.includes(s))?.[1] ?? 'btn-outline-secondary';
  return [base, state.includes('cfg') ? 'border-primary border-2' : '', state.includes('pv-main') ? 'fw-bold' : '',
    state.includes('off') ? 'opacity-50 text-decoration-line-through' : '', state.includes('nofit') ? 'opacity-50 cursor-not-allowed' : ''].filter(Boolean).join(' ');
}

// The picker for radio `r`. `edit` connects it to the page's draft:
//   draft       the form's draft (draft.radios[name].channel is edited in place)
//   inputs      receives the picker element under `<radio>:channel`, so an error can mark it
//   touched()   called after every choice
export function channelPicker(r, edit) {
  const live = r.live ?? {};
  const mine = edit.draft.radios[r.name];
  // The radio as it would run: the width, and on 2.4 GHz the side of a 40 MHz block, come from the mode in the draft.
  const eff = { ...r, config: { ...r.config, htmode: mine.htmode } };
  const width = widthOf(mine.htmode);
  const configured = String(r.config?.channel ?? 'auto');
  const byNo = new Map(r.channels.map(c => [c.channel, c]));
  // Whether the whole block of the radio's width fits around each channel (computed once).
  const fits = new Map(r.channels.map(c => [c.channel, !c.disabled && spanOf(eff, c.channel, width).fits]));
  const running = runningBlock(r);
  let previewed = null;

  const tiles = new Map();
  const summary = h('div', { className: 'rd-pick-sum small' });
  const autoChip = h('button', { type: 'button', className: 'btn btn-sm btn-pill rd-auto', disabled: !edit.canEdit, title: t('Let the radio choose its channel when it starts (automatic channel selection)'),
    onclick: () => choose('auto') }, icon('broadcast'), t('Auto'));

  // The sentence under the tiles: what a hovered channel would use, else what the draft changes, else a hint.
  function describe() {
    const chosen = mine.channel;
    if (previewed != null) {
      const s = spanOf(eff, previewed, width);
      const name = h('b', {}, t('Channel {n}', { n: previewed }));
      return fits.get(previewed)
        ? [name, t(' at {width} MHz would use {span}.', { width, span: describeSpan(s, previewed) })]
        : [name, byNo.get(previewed).disabled ? t(' is not allowed in this regulatory domain.') : t(' cannot carry {width} MHz: the block {span} is not entirely allowed.', { width, span: mhz(s) })];
    }
    if (chosen === 'auto') return [h('b', {}, t('Auto')), chosen === configured ? t(': the radio picks its channel when it starts.') : t(' selected: the radio will pick its channel when it starts.')];
    if (chosen !== configured) {
      const s = spanOf(eff, +chosen, width);
      return [h('b', {}, `${configured} → ${chosen}`), t(' would use {span}, {width} MHz.', { span: describeSpan(s, +chosen), width })];
    }
    return [t('Hover a channel to see the {width} MHz it would use, click to choose it.', { width })];
  }

  // Sets the classes of every tile from the draft, the running channel and the hovered one.
  function paint() {
    const chosen = mine.channel;
    const picked = chosen !== configured && /^\d+$/.test(chosen) ? spanOf(eff, +chosen, width) : null;
    const hovered = previewed != null ? spanOf(eff, previewed, width) : null;
    const shown = hovered ?? picked;
    for (const [n, el] of tiles) {
      const c = byNo.get(n);
      const state = ['chn', c.disabled ? 'off' : '', c.dfs ? 'dfs' : '', !c.disabled && !fits.get(n) ? 'nofit' : '',
        running.channels.includes(n) ? 'span' : running.inside.includes(n) ? 'span-in' : '', n === live.channel ? 'cur' : '',
        String(n) === configured && n !== live.channel ? 'cfg' : '',
        picked?.channels.includes(n) ? 'pend' : '', String(n) === chosen && chosen !== configured ? 'sel' : '',
        hovered?.channels.includes(n) ? (fits.get(previewed) ? 'pv' : 'pv-bad') : '', n === previewed ? 'pv-main' : '',
        shown?.inside.includes(n) ? 'in' : '', shown?.overlap.includes(n) ? 'ov' : ''].filter(Boolean);
      el.className = `btn px-2 py-1 d-inline-flex flex-column align-items-center lh-sm ${variant(state)} ${state.join(' ')}`;
      el.setAttribute('aria-pressed', String(String(n) === chosen));
    }
    const auto = chosen === 'auto';
    autoChip.className = `btn btn-sm btn-pill rd-auto ${auto ? 'btn-primary on' : 'btn-outline-secondary'}`;
    autoChip.setAttribute('aria-pressed', String(auto));
    summary.replaceChildren(...describe());
  }

  // Selects a channel (or `auto`) into the draft and repaints; a channel that cannot carry the width is not selectable.
  function choose(value) {
    if (value !== 'auto' && !fits.get(+value)) return;
    mine.channel = String(value) === mine.channel && String(value) !== configured ? configured : String(value);
    paint();
    edit.touched();
  }

  for (const c of r.channels) {
    const tip = [t('Channel {n} · {freq} MHz', { n: c.channel, freq: c.freq }), c.disabled ? t('not allowed in this regulatory domain') : t('up to {n} dBm', { n: c.max_power }), c.dfs ? t('DFS: radar detection required') : '', c.no_ir ? t('no initiating radiation') : ''].filter(Boolean).join(' · ');
    const el = h('button', { type: 'button', title: tip, disabled: !edit.canEdit || c.disabled,
      onclick: () => choose(c.channel),
      onmouseenter: () => { previewed = c.channel; paint(); }, onmouseleave: () => { previewed = null; paint(); },
      onfocus: () => { previewed = c.channel; paint(); }, onblur: () => { previewed = null; paint(); } },
    h('span', { className: 'n' }, c.channel), h('span', { className: 'f small opacity-75' }, c.freq),
    c.dfs ? h('span', { className: 'badge badge-notification bg-warning' }) : null);
    tiles.set(c.channel, el);
  }

  // The legend: a dot in the colour of each state.
  const key = (kind, text) => h('span', { className: 'd-inline-flex align-items-center gap-1' }, h('span', { className: `status-dot status-${kind}` }), t(text));
  const root = h('div', { className: 'rd-pick form-control h-auto vstack gap-3' },
    h('div', { className: 'rd-pick-head d-flex flex-wrap align-items-center justify-content-between gap-2' },
      h('div', { className: 'label subheader' }, t('Channel · {n} allowed · frequency in MHz', { n: r.channels.filter(c => !c.disabled).length })), autoChip),
    h('div', { className: 'chans d-flex flex-wrap gap-2' }, [...tiles.values()]),
    summary,
    h('div', { className: 'd-flex flex-wrap gap-2 gap-md-3 text-secondary small' },
      key('primary', 'running'), key('success', 'your choice'), key('info', 'preview or covered'), key('danger', 'does not fit'), key('warning', 'radar (DFS)'), key('secondary', 'not allowed')));
  edit.inputs[`${r.name}:channel`] = root;
  paint();
  return root;
}
