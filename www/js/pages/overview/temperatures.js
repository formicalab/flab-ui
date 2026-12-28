// Hardware temperature presentation: friendly names, health levels and the sensor grid.

import { h } from '../../core/dom.js';
import { badge, cardHead, ring } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';

// Health thresholds in °C. A sensor is also "hot" while its driver is throttling or once it is near its critical limit.
const WARM = 75;
const HOT = 90;

// Friendly { title, sub } for a sensor. The name patterns are the ones the hwmon/thermal drivers of the routers
// tested so far report (MediaTek and Qualcomm Wi-Fi radios, the SoC thermal zone, MDIO Ethernet PHYs); other
// sensors fall back to their own label or name.
export function sensorLabel(s) {
  const name = s.name ?? '';
  // One sensor per radio; a chip with several radios on one phy (Wi-Fi 7) names them phy0.0, phy0.1, ...
  let m = name.match(/^mt79\d+_phy(\d+(?:\.\d+)?)$/);
  if (m) return { title: t('Wi-Fi radio phy{n}', { n: m[1] }), sub: t('MediaTek {chip} radio', { chip: name.split('_')[0].toUpperCase() }) };
  if (/^ath\d+k_hwmon$/.test(name)) return { title: t('Wi-Fi radio (Qualcomm)'), sub: [s.driver, s.id?.split('/')[0]].filter(Boolean).join(' · ') };
  if (/^cpu[-_]thermal$/.test(name)) return { title: t('CPU (SoC)'), sub: t('SoC thermal zone') };
  m = name.match(/^mdio_bus:(\w+)$/);
  if (m) return { title: t('Ethernet PHY {name}', { name: m[1] }), sub: s.driver ? s.driver.replace(/\s*PHY$/, '') : 'MDIO PHY' };
  return { title: s.label || name || s.id, sub: s.driver ?? s.kind };
}

// The sensors that report a temperature (a sensor without a reading has nothing to show).
export const readable = sensors => (sensors ?? []).filter(s => s.temp != null);

// 'weak' (hot) at 90 °C, while the sensor's driver throttles or within 5 °C of its critical limit; 'fair' (warm)
// from 75 °C; otherwise 'good'.
export function sensorLevel(s) {
  if (s.temp >= HOT) return 'weak';
  if (s.throttling) return 'weak';
  if (s.crit != null && s.temp >= s.crit - 5) return 'weak';
  return s.temp >= WARM ? 'fair' : 'good';
}

// Word for a temperature level.
const levelText = lvl => t({ good: 'Normal', fair: 'Warm', weak: 'Hot' }[lvl]);
// Tabler color (for text-* and bg-* classes) for a temperature level.
const levelColor = { good: 'success', fair: 'warning', weak: 'danger' };
// The sensor with the highest temperature, or null when none reports one.
export const hottest = sensors => readable(sensors).reduce((a, s) => (!a || s.temp > a.temp ? s : a), null);
// Temperature in °C with one decimal, "–" without a reading.
export const fmtTemp = t => t == null ? '–' : `${t.toFixed(1)} °C`;

// The limits a sensor reports as one line, e.g. "max 120 °C · critical 110 °C".
function limitsText(s) {
  const parts = [];
  if (s.max != null) parts.push(t('max {temp} °C', { temp: s.max }));
  if (s.crit != null) parts.push(t('critical {temp} °C', { temp: s.crit }));
  return parts.join(' · ') || t('no limits reported');
}

// One sensor as a compact tile: a small ring with the temperature in the middle (filled to the sensor's limit, in the color of its level) and its name and what it
// is beside it. The tiles share the row and wrap, so five sensors fit on one line of a wide screen. The limits are in the tooltip.
function sensorTile(s) {
  const lvl = sensorLevel(s);
  const label = sensorLabel(s);
  const limit = s.crit ?? s.max ?? 125;
  return h('div', { className: 'd-flex align-items-center gap-3', style: 'flex: 1 1 13rem; min-width: 0', title: limitsText(s) },
    h('span', { className: 'flex-shrink-0' }, ring(s.temp / limit * 100, { label: `${Math.round(s.temp)}°`, cls: `text-${levelColor[lvl]}`, size: 64, stroke: 5, title: t('{title}: {temp} of {limit} °C', { title: label.title, temp: fmtTemp(s.temp), limit }) })),
    h('div', { style: 'min-width: 0' }, h('div', { className: 'fw-medium text-truncate' }, label.title), h('div', { className: 'text-secondary small text-truncate' }, label.sub)));
}

// The cooling devices that are limiting the hardware right now; a running fan is not throttling.
export const throttling = cooling => (cooling ?? []).filter(c => c.cur > 0 && !c.fan);

// What a fan is doing: whether it is off (neither turns nor is driven), its share of full PWM drive (null without PWM
// control) and its speed in words.
export function fanState(f) {
  return {
    off: !f.rpm && f.pwm === 0,
    percent: f.pwm == null ? null : Math.round(f.pwm / 255 * 100),
    speed: f.rpm == null ? t('speed not reported') : t('{rpm} rpm', { rpm: f.rpm }),
  };
}

// One fan as a tile like a sensor's: the ring fills with the drive level; beside it the speed and, when the router has one
// fan and one fan cooling device, the thermal level that drives it.
function fanTile(f, data) {
  const s = fanState(f);
  const coolers = data.cooling.filter(c => c.fan);
  const level = data.fans.length === 1 && coolers.length === 1 ? t('level {cur}/{max}', { cur: coolers[0].cur, max: coolers[0].max }) : null;
  const title = data.fans.length > 1 ? t('Fan {name}', { name: f.label || f.name || f.id }) : t('Fan');
  const sub = [s.speed, level].filter(Boolean).join(' · ');
  const label = s.off ? t('off') : s.percent != null ? `${s.percent}%` : String(f.rpm ?? '–');
  return h('div', { className: 'fl-fan d-flex align-items-center gap-3', style: 'flex: 1 1 13rem; min-width: 0', title: f.name ?? f.id },
    h('span', { className: 'flex-shrink-0' }, ring(s.percent ?? (s.off ? 0 : 100), { label, cls: s.off ? 'text-secondary' : 'text-primary', size: 64, stroke: 5, title: `${title}: ${sub}` })),
    h('div', { style: 'min-width: 0' }, h('div', { className: 'fw-medium text-truncate' }, title), h('div', { className: 'text-secondary small text-truncate' }, sub)));
}

// The footer text about the cooling devices; without any fan it says that cooling is passive.
function coolingText(data) {
  if (!data.cooling.length) return null;
  const list = data.cooling.map(c => `${c.type} (${c.cur}/${c.max})`).join(', ');
  return data.fans?.length || data.cooling.some(c => c.fan) ? t('Cooling devices: {list}', { list }) : t('Cooling devices: {list} · passive only, no fan reported', { list });
}

// The Temperatures card from a flab.sensors status reply: the sensor and fan grid plus a footer with throttling
// state (a cooling device other than a fan with cur > 0 is active), the CPU zone's trip points and the cooling devices.
export function temperatureCard(data) {
  const zoneTrips = data.sensors.find(s => s.kind === 'zone' && s.trips?.length);
  const throttled = throttling(data.cooling);
  const sensors = readable(data.sensors);
  const cooling = coolingText(data);
  const fans = (data.fans ?? []).map(f => fanTile(f, data));

  const footer = h('div', { className: 'card-footer d-flex flex-wrap align-items-center gap-2 text-secondary' },
    throttled.length
      ? badge(t('Throttling: {list}', { list: throttled.map(c => `${c.type} ${c.cur}/${c.max}`).join(', ') }), 'warning')
      : badge(data.cooling.length ? t('No thermal throttling') : t('No cooling devices'), data.cooling.length ? 'success' : ''),
    zoneTrips ? h('span', {}, t('CPU trip points: {trips} · policy {policy}', { trips: [...zoneTrips.trips].sort((a, b) => a.temp - b.temp).map(tr => `${tr.type} ${tr.temp} °C`).join(' · '), policy: zoneTrips.policy ?? '–' })) : null,
    cooling ? h('span', {}, cooling) : null);

  return h('div', { className: 'card' },
    cardHead({ iconName: 'thermometer-half', title: t('Temperatures'), subtitle: tn('{n} sensor; the ring fills towards each sensor\'s limit', '{n} sensors; the ring fills towards each sensor\'s limit', sensors.length) }),
    h('div', { className: 'card-body d-flex flex-wrap gap-4' }, sensors.length ? sensors.map(sensorTile) : h('span', { className: 'text-secondary' }, t('No sensor reports a temperature.')), fans),
    footer);
}

// The figure of the Temperature stat card: the hottest sensor, how it is named and whether the router throttles, or null when no sensor reports a reading.
export function temperatureSummary(data) {
  const top = hottest(data.sensors);
  if (!top) return null;
  const lvl = sensorLevel(top);
  const throttled = throttling(data.cooling).length > 0;
  return { text: fmtTemp(top.temp), tone: levelColor[lvl], note: `${sensorLabel(top).title} · ${throttled ? t('throttling') : levelText(lvl)}` };
}
