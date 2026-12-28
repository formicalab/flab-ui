// Pure-SVG responsive time-series chart component for collectd RRD metrics.
// Uses Tabler theme CSS variables so light/dark mode works automatically without hard-coded colors.
import { h, svgEl } from '../../core/dom.js';
import { getLocale, t } from '../../core/i18n.js';
import { cardHead } from '../../core/ui.js';
import { appLocale, fmtBps, fmtBytes, fmtDur, fmtNum } from '../../core/format.js';

// Line colors, one per series in order.
const PALETTE = ['var(--tblr-primary)', 'var(--tblr-success)', 'var(--tblr-warning)', 'var(--tblr-danger)', 'var(--tblr-azure)', 'var(--tblr-purple)'];

// A sample with the unit of its chart, for the axis, the hover readout and the summary table.
export function fmtMetricValue(v, unit) {
  if (v == null || !Number.isFinite(v)) return '–';
  if (unit === 'bytes') return fmtBytes(v);
  if (unit === 'B/s') return fmtBps(v);
  if (unit === 'bit/s') return fmtBps(v / 8);
  if (unit === 's') return fmtDur(Math.round(v));
  if (unit === '%') return `${v.toFixed(1)}%`;
  if (unit === 'C') return `${v.toFixed(1)} °C`;
  if (unit === 'rpm') return `${Math.round(v)} rpm`;
  if (unit === 'V') return `${v.toFixed(1)} V`;
  if (unit === 'Hz') return `${v.toFixed(1)} Hz`;
  if (unit === 'W') return `${v.toFixed(0)} W`;
  if (unit === 'dBm') return `${v.toFixed(0)} dBm`;
  if (unit === 'pkt/s' || unit === 'err/s') return `${v.toFixed(1)} ${unit}`;
  if (unit === 'clients') return fmtNum(Math.round(v));
  return v >= 100 ? v.toFixed(1) : v.toFixed(2);
}

// An x axis label: the day for the week and month ranges, else the time of day.
function fmtTimeTick(epoch, range) {
  const d = new Date(epoch * 1000);
  // Month names follow the page's language; English keeps the browser's regional format.
  if (range === '7d' || range === '30d') return d.toLocaleDateString(getLocale() === 'en-US' ? undefined : getLocale(), { month: 'short', day: 'numeric' });
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

// One chart of the flab.metrics series reply as a card: the SVG with a hover crosshair, then last/average/min/max per series.
export function chartCard(chart, range) {
  const ts = chart.timestamps ?? [];
  const series = (chart.series ?? []).filter(s => s.values.some(v => v != null));
  const title = chart.key ? t(chart.key, chart.vars) : t(chart.title);
  if (!ts.length || !series.length) {
    return h('div', { className: 'card' },
      cardHead({ iconName: 'activity', title }),
      h('div', { className: 'card-body text-secondary small' }, t('No samples recorded in this time range.')));
  }

  const allVals = series.flatMap(s => s.values.filter(v => v != null));
  let minY = Math.min(...allVals);
  let maxY = Math.max(...allVals);
  if (chart.unit !== 'dBm' && minY > 0) minY = 0;
  if (maxY === minY) { maxY = minY + 1; }
  const padY = (maxY - minY) * 0.08;
  const lo = chart.unit === 'dBm' ? minY - padY : Math.max(0, minY - padY);
  const hi = maxY + padY;

  const W = 720, H = 200, ML = 64, MR = 14, MT = 12, MB = 26;
  const plotW = W - ML - MR, plotH = H - MT - MB;
  const xAt = i => ML + (ts.length > 1 ? (i / (ts.length - 1)) * plotW : plotW / 2);
  const yAt = v => MT + plotH - ((v - lo) / (hi - lo)) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    style: 'width: 100%; height: auto; display: block',
    role: 'img',
    'aria-label': title,
  });

  // Horizontal grid lines + Y-axis labels (4 steps).
  for (let g = 0; g <= 4; g++) {
    const val = lo + ((hi - lo) * g) / 4;
    const y = yAt(val);
    svg.append(
      svgEl('line', { x1: ML, x2: W - MR, y1: y.toFixed(1), y2: y.toFixed(1), style: 'stroke: var(--tblr-border-color)', 'stroke-width': 1, 'stroke-dasharray': g === 0 ? null : '3 3' }),
      svgEl('text', { x: ML - 6, y: (y + 3.5).toFixed(1), 'text-anchor': 'end', 'font-size': 10, style: 'fill: var(--tblr-secondary-color)' }, fmtMetricValue(val, chart.unit)));
  }

  // X-axis time ticks (5 evenly spaced).
  const tickCount = Math.min(5, ts.length);
  for (let k = 0; k < tickCount; k++) {
    const idx = tickCount === 1 ? 0 : Math.round((k / (tickCount - 1)) * (ts.length - 1));
    const x = xAt(idx);
    svg.append(svgEl('text', { x: x.toFixed(1), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === tickCount - 1 ? 'end' : 'middle', 'font-size': 10, style: 'fill: var(--tblr-secondary-color)' }, fmtTimeTick(ts[idx], range)));
  }

  // Series lines (and subtle fill when single series).
  series.forEach((s, si) => {
    const color = PALETTE[si % PALETTE.length];
    let d = '';
    let openSeg = false;
    for (let i = 0; i < ts.length; i++) {
      const v = s.values[i];
      if (v == null) { openSeg = false; continue; }
      d += `${openSeg ? ' L' : 'M'}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`;
      openSeg = true;
    }
    if (!d) return;
    if (series.length === 1 && !d.includes(' M')) {
      const firstI = s.values.findIndex(v => v != null);
      let lastI = s.values.length - 1;
      while (lastI >= 0 && s.values[lastI] == null) lastI--;
      const areaD = `${d} L${xAt(lastI).toFixed(1)} ${(MT + plotH).toFixed(1)} L${xAt(firstI).toFixed(1)} ${(MT + plotH).toFixed(1)} Z`;
      svg.append(svgEl('path', { d: areaD, style: `fill: ${color}`, opacity: 0.12 }));
    }
    svg.append(svgEl('path', { d, fill: 'none', style: `stroke: ${color}`, 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  });

  // Interactive hover crosshair + readout bar.
  const cross = svgEl('line', { x1: ML, x2: ML, y1: MT, y2: MT + plotH, style: 'stroke: var(--tblr-secondary-color)', 'stroke-width': 1, 'stroke-dasharray': '2 2', visibility: 'hidden' });
  const readout = h('div', { className: 'text-secondary small', style: 'min-height: 1.25rem' }, t('Hover chart to inspect samples'));
  const overlay = svgEl('rect', { x: ML, y: MT, width: plotW, height: plotH, fill: 'transparent', style: 'cursor: crosshair' });
  overlay.addEventListener('mousemove', e => {
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const idx = Math.max(0, Math.min(ts.length - 1, Math.round(((relX - ML) / plotW) * (ts.length - 1))));
    const cx = xAt(idx).toFixed(1);
    cross.setAttribute('x1', cx);
    cross.setAttribute('x2', cx);
    cross.setAttribute('visibility', 'visible');
    const when = new Date(ts[idx] * 1000).toLocaleString(appLocale());
    const vals = series.map(s => `${s.name}: ${fmtMetricValue(s.values[idx], chart.unit)}`).join(' · ');
    readout.textContent = `${when} — ${vals}`;
  });
  overlay.addEventListener('mouseleave', () => {
    cross.setAttribute('visibility', 'hidden');
    readout.textContent = t('Hover chart to inspect samples');
  });
  svg.append(cross, overlay);

  const summaryTable = h('div', { className: 'table-responsive border-top' },
    h('table', { className: 'table table-sm table-vcenter card-table mb-0' },
      h('thead', {}, h('tr', {},
        h('th', {}, t('Series')),
        h('th', { className: 'text-end' }, t('Last')),
        h('th', { className: 'text-end' }, t('Average')),
        h('th', { className: 'text-end' }, t('Min')),
        h('th', { className: 'text-end' }, t('Max')))),
      h('tbody', {}, series.map((s, si) => h('tr', {},
        h('td', {},
          h('span', { className: 'd-inline-block rounded-circle me-2', style: `width: 8px; height: 8px; background: ${PALETTE[si % PALETTE.length]}` }),
          s.name),
        h('td', { className: 'text-end num fw-semibold' }, fmtMetricValue(s.last, chart.unit)),
        h('td', { className: 'text-end num' }, fmtMetricValue(s.avg, chart.unit)),
        h('td', { className: 'text-end num text-secondary' }, fmtMetricValue(s.min, chart.unit)),
        h('td', { className: 'text-end num text-secondary' }, fmtMetricValue(s.max, chart.unit)))))));

  return h('div', { className: 'card' },
    cardHead({ iconName: 'activity', title, end: [readout] }),
    h('div', { className: 'card-body pb-2' }, svg),
    summaryTable);
}
