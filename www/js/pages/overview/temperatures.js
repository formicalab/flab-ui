// Hardware temperature presentation: friendly names, health levels and the sensor grid.

import { h } from '../../core/dom.js';
import { badge, cardHead, ring } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';

// Health thresholds in °C. A sensor is also "hot" once it reaches its own throttle or critical limit.
const WARM = 75;
const HOT = 90;

// Friendly { title, sub } for a sensor. The name patterns are the ones the hwmon/thermal drivers of the routers
// tested so far report (MediaTek and Qualcomm Wi-Fi radios, the SoC thermal zone, MDIO Ethernet PHYs); other
// sensors fall back to their own label or name.
export function sensorLabel(s) {
  const name = s.name ?? '';
  let m = name.match(/^mt79\d+_phy(\d+)$/);
  if (m) return { title: t('Wi-Fi radio phy{n}', { n: m[1] }), sub: t('MediaTek {chip} radio', { chip: name.split('_')[0].toUpperCase() }) };
  if (/^ath\d+k_hwmon$/.test(name)) return { title: t('Wi-Fi radio (Qualcomm)'), sub: [s.driver, s.id?.split('/')[0]].filter(Boolean).join(' · ') };
  if (/^cpu[-_]thermal$/.test(name)) return { title: t('CPU (SoC)'), sub: t('SoC thermal zone') };
  m = name.match(/^mdio_bus:(\w+)$/);
  if (m) return { title: t('Ethernet PHY {name}', { name: m[1] }), sub: s.driver ? s.driver.replace(/\s*PHY$/, '') : 'MDIO PHY' };
  return { title: s.label || name || s.id, sub: s.driver ?? s.kind };
}

// The sensors that report a temperature (a sensor without a reading has nothing to show).
export const readable = sensors => (sensors ?? []).filter(s => s.temp != null);

// 'weak' (hot) at 90 °C, at the sensor's throttle limit or within 5 °C of its critical limit; 'fair' (warm)
// from 75 °C; otherwise 'good'.
export function sensorLevel(s) {
  if (s.temp >= HOT) return 'weak';
  if (s.throttle != null && s.temp >= s.throttle) return 'weak';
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

// The limits a sensor reports as one line, e.g. "throttle 80 °C · critical 110 °C".
function limitsText(s) {
  const parts = [];
  if (s.throttle != null) parts.push(t('throttle {temp} °C', { temp: s.throttle }));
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

// The Temperatures card from a flab.sensors status reply: the sensor grid plus a footer with throttling
// state (a cooling device with cur > 0 is active), the CPU zone's trip points and the cooling devices.
export function temperatureCard(data) {
  const zoneTrips = data.sensors.find(s => s.kind === 'zone' && s.trips?.length);
  const throttled = data.cooling.filter(c => c.cur > 0);
  const sensors = readable(data.sensors);

  const footer = h('div', { className: 'card-footer d-flex flex-wrap align-items-center gap-2 text-secondary' },
    throttled.length
      ? badge(t('Throttling: {list}', { list: throttled.map(c => `${c.type} ${c.cur}/${c.max}`).join(', ') }), 'warning')
      : badge(data.cooling.length ? t('No thermal throttling') : t('No cooling devices'), data.cooling.length ? 'success' : ''),
    zoneTrips ? h('span', {}, t('CPU trip points: {trips} · policy {policy}', { trips: [...zoneTrips.trips].sort((a, b) => a.temp - b.temp).map(tr => `${tr.type} ${tr.temp} °C`).join(' · '), policy: zoneTrips.policy ?? '–' })) : null,
    data.cooling.length ? h('span', {}, t('Cooling devices: {list} · passive only, no fan reported', { list: data.cooling.map(c => `${c.type} (${c.cur}/${c.max})`).join(', ') })) : null);

  return h('div', { className: 'card' },
    cardHead({ iconName: 'thermometer-half', title: t('Temperatures'), subtitle: tn('{n} sensor; the ring fills towards each sensor\'s limit', '{n} sensors; the ring fills towards each sensor\'s limit', sensors.length) }),
    h('div', { className: 'card-body d-flex flex-wrap gap-4' }, sensors.length ? sensors.map(sensorTile) : h('span', { className: 'text-secondary' }, t('No sensor reports a temperature.'))),
    footer);
}

// The figure of the Temperature stat card: the hottest sensor, how it is named and whether the router throttles, or null when no sensor reports a reading.
export function temperatureSummary(data) {
  const top = hottest(data.sensors);
  if (!top) return null;
  const lvl = sensorLevel(top);
  const throttled = (data.cooling ?? []).some(c => c.cur > 0);
  return { text: fmtTemp(top.temp), tone: levelColor[lvl], note: `${sensorLabel(top).title} · ${throttled ? t('throttling') : levelText(lvl)}` };
}
