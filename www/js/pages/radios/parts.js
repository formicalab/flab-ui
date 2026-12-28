// The display parts of a wireless radio, shared by the Wi-Fi radios page (radios/index.js, radios/section.js) and the networks of a radio
// (radios/networks.js): the rate tracker behind the channel utilization, the findings about a radio, the key figures (with the configured value
// only where it differs), the utilization block and the channel strip. Data comes from the flab.radio plugin;
// counters (airtime, bytes) are turned into rates here, so what is shown follows channel changes, DFS events and interfaces coming and going. Tabler components
// only: card header, datagrid, badges, progress bars and the sparkline.
import { h } from '../../core/dom.js';
import { badge, datagrid, datagridItem, trend, muted } from '../../core/ui.js';
import { t } from '../../core/i18n.js';
import { createTracker, latest } from '../../core/rates.js';
import { stationTotals } from '../../core/stations.js';
import { runningBlock } from '../wifi/channels.js';

// Module-level so rate history survives the redraw on every poll (keys: airtime per radio and channel, byte counters per interface).
export const tracker = createTracker();
// Running totals of the stations' counters, for the interfaces whose own counters miss offloaded traffic (WED).
const stationSums = new Map();

// Band code from the radio plugin -> label.
const BAND = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };
// Band label of a radio, derived from the live frequency (MHz) when the band code is unknown.
export const bandOf = r => BAND[r.band] ?? (r.live?.freq ? `${(r.live.freq / 1000).toFixed(1)} GHz` : '–');

// The frequency is part of the key: airtime counters restart when the radio changes channel.
const airKey = r => `air:${r.name}:${r.survey?.freq}`;

// Feeds one poll into the tracker and drops series of radios or interfaces that disappeared.
export function recordRadios(hw) {
  const seen = new Set();
  const radios = hw?.radios ?? [];
  const stations = Object.fromEntries(radios.flatMap(r => r.interfaces).filter(i => i.ifname && i.stations).map(i => [i.ifname, i.stations]));
  const totals = stationTotals(stationSums, stations);
  for (const r of radios) {
    if (r.survey?.active != null) {
      seen.add(airKey(r));
      tracker.record(airKey(r), { active: r.survey.active, busy: r.survey.busy, rx: r.survey.rx, tx: r.survey.tx });
    }
    for (const i of r.interfaces) {
      if (!i.ifname) continue;
      seen.add(`if:${i.ifname}`);
      tracker.record(`if:${i.ifname}`, totals[i.ifname] ?? { rx: i.rx_bytes, tx: i.tx_bytes });
    }
  }
  tracker.keep(seen);
}

// Share of the channel's airtime that was busy / spent receiving / transmitting, from the survey counters.
export const airtime = r => {
  const k = airKey(r);
  const busy = tracker.ratios(k, 'busy', 'active'), rx = tracker.ratios(k, 'rx', 'active'), tx = tracker.ratios(k, 'tx', 'active');
  return { busy, busyNow: latest(busy), rxNow: latest(rx), txNow: latest(tx) };
};

// The state of a radio as [text, badge kind].
export const stateOf = r => (!r.enabled ? ['disabled', ''] : r.retry_failed ? ['failed', 'danger'] : r.pending ? ['starting', 'warning'] : r.up ? ['up', 'success'] : ['down', 'danger']);

// Things that look wrong on a radio, as { level, text }: state problems, a channel differing from the configured one (radar avoidance), noise above
// -80 dBm, channel busy >= 70 %, non-enabled BSSs (DFS), open networks and a country that differs from the active regulatory domain `reg`.
export function findings(r, reg) {
  const out = [];
  const cfgCh = /^[0-9]+$/.test(r.config.channel ?? '') ? +r.config.channel : null;
  const air = airtime(r);

  if (!r.enabled) out.push({ level: 'info', text: t('Radio is disabled in the configuration.') });
  else if (r.retry_failed) out.push({ level: 'bad', text: t('Radio setup failed and netifd keeps retrying.') });
  else if (r.pending) out.push({ level: 'warn', text: t('Radio is still being configured.') });
  else if (!r.up) out.push({ level: 'bad', text: t('Radio is enabled but not running.') });

  if (cfgCh != null && r.live?.channel != null && cfgCh !== r.live.channel) out.push({ level: 'warn', text: t('Running on channel {channel} but configured for {configured} (radar avoidance or a fallback).', { channel: r.live.channel, configured: cfgCh }) });
  if (r.survey?.noise != null && r.survey.noise > -80) out.push({ level: 'warn', text: t('High noise floor: {noise} dBm.', { noise: r.survey.noise }) });
  if (air.busyNow != null && air.busyNow >= 70) out.push({ level: 'warn', text: t('Channel is {pct} % busy.', { pct: Math.round(air.busyNow) }) });
  for (const i of r.interfaces) {
    const name = i.ssid ?? i.ifname;
    if (i.up && i.bss_status && i.bss_status !== 'ENABLED') {
      out.push({ level: 'info', text: i.bss_status === 'DFS'
        ? t('{name} is DFS (radar channel availability check: clients cannot connect yet).', { name })
        : t('{name} is {status}.', { name, status: i.bss_status }) });
    }
    if (i.enabled && i.security === 'Open/None' && i.mode === 'ap') out.push({ level: 'warn', text: t('{name} is an open network.', { name }) });
  }
  if (reg && r.config.country && r.config.country !== reg.country) out.push({ level: 'info', text: t('Configured country {country} differs from the active regulatory domain {active}.', { country: r.config.country, active: reg.country }) });
  return out;
}

// The wireless chip of a radio as a name, from what iwinfo reports ("embedded [MediaTek MT7986]" is the chip of the SoC) or, failing that, the device-tree
// compatible string of the radio; null when nothing is known.
export function chipName(r) {
  const hw = r.hardware ?? {};
  const named = /^embedded \[(.*)\]$/.exec(hw.hardware ?? '')?.[1] ?? hw.hardware;
  return named ?? (hw.compatible ? hw.compatible.replace(',', ' ') : null);
}

// The hardware of a radio in a line: the chip and the kernel driver, the bus and the PCI or USB id; empty when nothing is known.
export function hardwareText(r) {
  const hw = r.hardware ?? {};
  const name = chipName(r);
  if (!name && !hw.driver) return '';
  const where = [hw.driver ? t('driver {name}', { name: hw.driver }) : null, hw.bus, hw.pci_id ?? hw.usb_id].filter(Boolean).join(' · ');
  return [name, where].filter(Boolean).join(' · ');
}

// Tabler's gradient color of a radio's card, one per band (a disabled radio has none): the band is what tells the radios apart at a glance.
const BAND_COLOR = { '2g': 'orange', '5g': 'azure', '6g': 'purple', '60g': 'indigo' };
// null for a disabled radio; an unknown band is azure.
export const bandColor = r => (r.enabled ? BAND_COLOR[r.band] ?? 'azure' : null);

// The live figures of a radio, as [{ label, value, subs }]: channel, width, TX power, noise floor, antenna chains. What is configured is not repeated when the radio
// runs as asked: a figure says "set to ..." only where the running value differs (a radar fallback, a power the regulations cap) and "auto" where the radio chooses.
function figureList(r) {
  const live = r.live ?? {}, c = r.config ?? {};
  const allowed = r.channels?.find(ch => ch.freq === live.freq);
  const warn = text => h('span', { className: 'text-warning' }, text);
  const askedCh = c.channel === 'auto' ? 'auto' : /^[0-9]+$/.test(c.channel ?? '') ? +c.channel : null;
  const chDiffers = askedCh != null && askedCh !== 'auto' && live.channel != null && askedCh !== live.channel;
  const modeOf = m => (m ? m.replace(/^\D+/, '') : null);
  const widthDiffers = live.width && modeOf(c.htmode) && modeOf(c.htmode) !== String(live.width);
  const asked = c.txpower != null ? +c.txpower : null;
  const powerDiffers = asked != null && live.txpower != null && asked !== live.txpower;
  return [
    { label: 'Channel', value: live.channel ?? '–', subs: [live.freq ? `${live.freq} MHz` : t('not running'), askedCh === 'auto' ? t('auto (ACS)') : null, chDiffers ? warn(t('set to {value}', { value: askedCh })) : null] },
    { label: 'Width', value: live.width ? `${live.width} MHz` : '–', subs: [c.htmode, widthDiffers ? warn(t('set to {value}', { value: modeOf(c.htmode) })) : null] },
    { label: 'TX power', value: live.txpower != null ? `${live.txpower} dBm` : '–', subs: [live.txpower != null ? `${Math.round(10 ** (live.txpower / 10))} mW` : null,
      powerDiffers ? warn(t('set to {n} dBm', { n: asked })) : null, allowed?.max_power != null ? t('limit {n} dBm', { n: allowed.max_power }) : null] },
    { label: 'Noise floor', value: r.survey?.noise != null ? `${r.survey.noise} dBm` : '–', subs: [] },
    { label: 'Antennas', value: r.antennas ? `${r.antennas.tx} × ${r.antennas.rx}` : '–', subs: ['TX × RX'] },
  ];
}

// The figures as a Tabler datagrid, for the card of a radio.
export function hero(r) {
  return datagrid(figureList(r).map(f => {
    const subs = f.subs.filter(Boolean);
    return datagridItem(f.label, h('div', { className: 'h2 mb-0' }, f.value), { note: subs.length ? subs.flatMap((s, i) => (i ? [' · ', s] : [s])) : null });
  }), { width: '8rem', padding: '1rem', cls: 'rd-hero' });
}

// A Tabler progress bar: `value` of `max`, coloured by `kind` (success | warning | danger).
export const bar = (value, max, kind, label) => {
  const pct = Math.min(100, Math.max(0, max ? value / max * 100 : 0));
  return h('div', { className: 'progress progress-sm', role: 'progressbar', ariaLabel: t(label), ariaValueMin: '0', ariaValueMax: '100', ariaValueNow: String(Math.round(pct)) },
    h('div', { className: `progress-bar bg-${kind}`, style: `width:${pct}%` }));
};

// Channel utilization: busy share now (the bar turns amber from 40 % and red from 70 %), this radio's own receive and transmit share, and the busy history
// as a sparkline.
export function airtimeBlock(r) {
  const a = airtime(r);
  const title = h('div', { className: 'subheader' }, t('Channel utilization'));
  if (a.busyNow == null) return h('div', { className: 'rd-air vstack gap-2' }, title, muted('measuring…'));
  return h('div', { className: 'rd-air vstack gap-2' },
    title,
    h('div', { className: 'd-flex flex-wrap align-items-baseline gap-2' },
      h('b', { className: 'h2 mb-0' }, `${a.busyNow.toFixed(1)} %`),
      h('span', { className: 'text-secondary small' }, t('busy · this radio ↓ {rx} % ↑ {tx} %', { rx: (a.rxNow ?? 0).toFixed(1), tx: (a.txNow ?? 0).toFixed(1) }))),
    bar(a.busyNow, 100, a.busyNow >= 70 ? 'danger' : a.busyNow >= 40 ? 'warning' : 'success', 'Channel busy share'),
    trend(a.busy.map(v => v ?? 0), { min: 0, max: 100, label: t('Channel busy share over time'), height: '3rem' }));
}

// The active regulatory domain as a caption under the channels (the country of the radio is a setting).
export const regulatoryNote = reg => (reg?.country ? h('div', { className: 'text-secondary small mt-2' }, `${t('Regulatory domain {country}', { country: reg.country })}${reg.dfs ? ` · ${reg.dfs}` : ''}`) : null);

// Allowed channels with the running one and the 20 MHz channels of its block highlighted; radar (DFS) channels marked.
export function channelStrip(r) {
  const live = r.live;
  if (!r.channels?.length) return null;
  const running = runningBlock(r);
  return h('div', { className: 'rd-chan vstack gap-2' },
    h('div', { className: 'subheader' }, t('Channels allowed in this regulatory domain ({n})', { n: r.channels.filter(c => !c.disabled).length })),
    h('div', { className: 'chans d-flex flex-wrap gap-1' }, r.channels.map(ch => {
      const covered = running.channels.includes(ch.channel) || running.inside.includes(ch.channel);
      const current = ch.freq === live?.freq;
      const look = current ? 'bg-primary text-primary-fg' : covered ? 'bg-info-lt' : 'badge-outline text-secondary';
      const cls = ['chn badge fs-5 px-2 ms-0', look, ch.dfs ? 'dfs border border-warning' : '', ch.disabled ? 'off text-decoration-line-through opacity-50' : '', covered ? 'span' : '', current ? 'cur' : ''].filter(Boolean).join(' ');
      const tip = [`${ch.freq} MHz`, ch.disabled ? t('disabled by regulations') : t('max {n} dBm', { n: ch.max_power }), ch.dfs ? t('DFS: radar detection required') : '', ch.no_ir ? t('no initiating radiation') : ''].filter(Boolean).join(' · ');
      return h('span', { className: cls, title: tip }, ch.channel);
    })),
    h('div', { className: 'text-secondary small' }, t('Highlighted: running channel and the span of its width · amber outline: radar (DFS) channel · struck: not allowed')));
}
