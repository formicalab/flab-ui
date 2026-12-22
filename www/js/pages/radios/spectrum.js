// Neighbor Wi-Fi spectrum card for a radio: on-demand `flab.radio scan`, an interactive SVG channel/frequency
// spectrum plotting neighbor APs against this radio's live channel, a cleanest-channel hint, and a neighbor table.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { ubus } from '../../core/ubus.js';
import { alert, badge, button, closeButton, mono, muted } from '../../core/ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// An SVG element with attributes (null ones skipped) and children; strings become text nodes.
const svgEl = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

// Palette for neighbor AP lobes (Tabler-aligned hues).
const PALETTE = ['#f59f00', '#ae3ec9', '#d6336c', '#2fb344', '#f76707', '#4263eb', '#12b886', '#e03131'];
const DB_MIN = -100;
const DB_MAX = -25;

// Module-level scan cache per radio name so results survive polling redraws.
const scans = new Map();

// The cached scan state of a radio, empty when it was never scanned.
function getScan(name) {
  return scans.get(name) ?? { loading: false, error: null, data: null };
}

// Scans a radio, keeping the previous results while the new scan runs, and repaints before and after.
async function runScan(radio, redraw) {
  const prev = getScan(radio);
  scans.set(radio, { loading: true, error: null, data: prev.data });
  redraw();
  try {
    const res = await ubus('flab.radio', 'scan', { radio });
    if (!res?.ok) scans.set(radio, { loading: false, error: res?.key ? t(res.key, res.vars) : t(res?.error ?? 'Scan failed.'), data: prev.data });
    else scans.set(radio, { loading: false, error: null, data: res });
  } catch (err) {
    scans.set(radio, { loading: false, error: err?.message ?? String(err), data: prev.data });
  }
  redraw();
}

// Frequency bounds (MHz) for the spectrum chart of radio `r`.
function freqBounds(r, neighbors) {
  if (r.band === '2g') return [2400, 2495];
  const chFreqs = (r.channels ?? []).filter(c => !c.disabled).map(c => c.freq);
  const apFreqs = neighbors.flatMap(n => [n.center_freq - (n.width ?? 20) / 2, n.center_freq + (n.width ?? 20) / 2]);
  const liveFreqs = r.live?.freq ? [r.live.freq - (r.live.width ?? 20) / 2, r.live.freq + (r.live.width ?? 20) / 2] : [];
  const all = [...chFreqs, ...apFreqs, ...liveFreqs].filter(Number.isFinite);
  if (!all.length) return [5170, 5835];
  return [Math.min(...all) - 15, Math.max(...all) + 15];
}

// Smooth bell-shaped SVG path centered at `cx` (px), half-width `hw` (px), rising from `yBase` to `yPeak`.
function lobePath(cx, hw, yPeak, yBase) {
  const xL = cx - hw, xR = cx + hw;
  const shoulder = hw * 0.42;
  return `M ${xL.toFixed(1)},${yBase.toFixed(1)} C ${(xL + shoulder * 0.4).toFixed(1)},${yBase.toFixed(1)} ${(cx - shoulder).toFixed(1)},${yPeak.toFixed(1)} ${cx.toFixed(1)},${yPeak.toFixed(1)} C ${(cx + shoulder).toFixed(1)},${yPeak.toFixed(1)} ${(xR - shoulder * 0.4).toFixed(1)},${yBase.toFixed(1)} ${xR.toFixed(1)},${yBase.toFixed(1)} Z`;
}

// Scores candidate 20 MHz channels in `r.channels` by overlapping neighbor signal energy; returns up to 3 cleanest channel numbers.
export function cleanestChannels(r, neighbors) {
  const candidates = (r.channels ?? []).filter(c => !c.disabled);
  if (!candidates.length || !neighbors.length) return [];
  const pool = r.band === '2g' ? candidates.filter(c => c.channel === 1 || c.channel === 6 || c.channel === 11) : candidates;
  const list = pool.length ? pool : candidates;
  const scored = list.map(c => {
    let score = 0;
    for (const n of neighbors) {
      const half = (n.width ?? 20) / 2 + 10;
      const dist = Math.abs((n.center_freq ?? n.freq) - c.freq);
      if (dist < half) {
        const weight = 1 - dist / half;
        const power = Math.max(0, (n.signal ?? -95) - DB_MIN);
        score += weight * power;
      }
    }
    return { channel: c.channel, score, dfs: c.dfs };
  }).sort((a, b) => a.score - b.score || (a.dfs ? 1 : 0) - (b.dfs ? 1 : 0) || a.channel - b.channel);
  return scored.slice(0, 3);
}

// The neighbors without this radio's own BSSs.
function externalAps(r, neighbors) {
  const own = new Set((r.interfaces ?? []).map(i => i.bssid?.toLowerCase()).filter(Boolean));
  return neighbors.filter(n => !own.has(n.bssid?.toLowerCase()));
}

// Interactive SVG spectrum chart of neighbor APs + this radio's live channel.
function spectrumSvg(r, neighbors) {
  const W = 760, H = 220;
  const pad = { top: 20, right: 18, bottom: 34, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const yBase = pad.top + plotH;

  const external = externalAps(r, neighbors);
  const [fMin, fMax] = freqBounds(r, external);
  const xOf = f => pad.left + ((f - fMin) / (fMax - fMin || 1)) * plotW;
  const yOf = db => {
    const clamped = Math.max(DB_MIN, Math.min(DB_MAX, db ?? DB_MIN));
    return pad.top + ((DB_MAX - clamped) / (DB_MAX - DB_MIN)) * plotH;
  };

  const grid = [];
  for (const db of [-40, -60, -80]) {
    const y = yOf(db);
    grid.push(
      svgEl('line', { x1: pad.left, y1: y, x2: W - pad.right, y2: y, stroke: 'var(--tblr-border-color, #dee2e6)', 'stroke-dasharray': '3 3', 'stroke-width': 1 }),
      svgEl('text', { x: pad.left - 6, y: y + 3, 'text-anchor': 'end', fill: 'var(--tblr-secondary, #6c757d)', 'font-size': 10 }, `${db}`)
    );
  }
  grid.push(svgEl('text', { x: 10, y: pad.top + 8, fill: 'var(--tblr-secondary, #6c757d)', 'font-size': 9 }, 'dBm'));

  // Channel ticks on X-axis.
  const ticks = [];
  const chs = (r.channels ?? []).filter(c => !c.disabled && c.freq >= fMin && c.freq <= fMax);
  const step = chs.length > 18 ? Math.ceil(chs.length / 12) : 1;
  for (let i = 0; i < chs.length; i += step) {
    const c = chs[i];
    const x = xOf(c.freq);
    const primary2g = r.band === '2g' && (c.channel === 1 || c.channel === 6 || c.channel === 11);
    ticks.push(
      svgEl('line', { x1: x, y1: yBase, x2: x, y2: yBase + 4, stroke: 'var(--tblr-border-color, #adb5bd)' }),
      svgEl('text', { x, y: yBase + 16, 'text-anchor': 'middle', fill: primary2g ? 'var(--tblr-body-color, #212529)' : 'var(--tblr-secondary, #6c757d)', 'font-weight': primary2g ? '600' : '400', 'font-size': 10 }, String(c.channel))
    );
  }
  ticks.push(svgEl('text', { x: pad.left + plotW / 2, y: H - 4, 'text-anchor': 'middle', fill: 'var(--tblr-secondary, #6c757d)', 'font-size': 10 }, t('Channel')));

  // Neighbor AP lobes (draw weakest first so strongest sit on top).
  const lobes = [];
  const sortedAsc = [...external].sort((a, b) => (a.signal ?? -100) - (b.signal ?? -100));
  sortedAsc.forEach((n, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    const cx = xOf(n.center_freq ?? n.freq);
    const hw = Math.max(8, (xOf((n.center_freq ?? n.freq) + (n.width ?? 20) / 2) - xOf((n.center_freq ?? n.freq) - (n.width ?? 20) / 2)) / 2);
    const yPeak = yOf(n.signal);
    const name = n.ssid || t('(hidden)');
    const path = svgEl('path', {
      d: lobePath(cx, hw, yPeak, yBase),
      fill: color, 'fill-opacity': '0.16', stroke: color, 'stroke-width': '1.6',
    }, svgEl('title', {}, `${name} · ${n.bssid}\n${t('Ch {channel} ({width} MHz) · {signal} dBm · {security}', { channel: n.channel ?? '?', width: n.width, signal: n.signal, security: securityText(n.security) })}`));
    lobes.push(path);
  });

  // Label the 6 strongest external APs directly above their peaks.
  const labels = external.slice(0, 6).map(n => {
    const cx = xOf(n.center_freq ?? n.freq);
    const yPeak = yOf(n.signal);
    const text = (n.ssid || n.bssid.slice(-5)).slice(0, 14);
    return svgEl('text', { x: cx, y: Math.max(12, yPeak - 4), 'text-anchor': 'middle', fill: 'var(--tblr-body-color, #212529)', 'font-size': 10, 'font-weight': '500' }, text);
  });

  // Highlight this radio's own live channel + width.
  const own = [];
  if (r.live?.freq) {
    const w = r.live.width ?? 20;
    const cf = r.live.center ?? r.live.freq;
    const xL = xOf(cf - w / 2), xR = xOf(cf + w / 2);
    const yOwn = pad.top + 6;
    own.push(
      svgEl('rect', { x: xL, y: yOwn, width: Math.max(6, xR - xL), height: yBase - yOwn, fill: '#0ca678', 'fill-opacity': '0.12', stroke: '#0ca678', 'stroke-width': '1.8', 'stroke-dasharray': '5 3', rx: 3 },
        svgEl('title', {}, t('This radio ({name}): ch {channel} · {width} MHz', { name: r.name, channel: r.live.channel, width: w }))),
      svgEl('text', { x: (xL + xR) / 2, y: yOwn + 13, 'text-anchor': 'middle', fill: '#0ca678', 'font-size': 10, 'font-weight': '600' },
        t('This radio · ch {channel} ({width} MHz)', { channel: r.live.channel, width: w }))
    );
  }

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'w-100', style: 'max-height: 240px; display: block;' },
    svgEl('line', { x1: pad.left, y1: yBase, x2: W - pad.right, y2: yBase, stroke: 'var(--tblr-border-color, #adb5bd)' }),
    ...grid, ...ticks, ...lobes, ...own, ...labels);

  return h('div', { className: 'border rounded p-2 bg-surface-secondary' }, svg);
}

// The security of a neighbor; "Open" is kept apart from the catalog's verb "Open".
const securityText = s => (s && s !== 'Open' ? s : t('Open{network}', { network: '' }));

// Neighbor table below the spectrum SVG.
function neighborTable(r, neighbors) {
  const external = externalAps(r, neighbors);
  if (!external.length) return muted(t('No neighboring access points were heard.'));
  return h('div', { className: 'table-responsive' },
    h('table', { className: 'table table-sm table-vcenter mb-0' },
      h('thead', {}, h('tr', {}, ['SSID', 'BSSID', 'Channel', 'Width', 'Signal', 'Security'].map(c => h('th', {}, t(c))))),
      h('tbody', {}, external.slice(0, 25).map(n => {
        const sigKind = n.signal >= -55 ? 'danger' : n.signal >= -72 ? 'warning' : 'secondary';
        return h('tr', {},
          h('td', {}, n.ssid ? h('strong', {}, n.ssid) : muted(t('(hidden)'))),
          h('td', {}, mono(n.bssid)),
          h('td', {}, n.channel != null ? String(n.channel) : '–'),
          h('td', {}, `${n.width ?? 20} MHz`),
          h('td', {}, badge(`${n.signal} dBm`, sigKind)),
          h('td', {}, badge(securityText(n.security), n.security === 'Open' ? 'warning' : '')));
      }))));
}

// Button for the radio card header (next to Settings).
export function scanButton(r, redraw) {
  const st = getScan(r.name);
  const open = Boolean(st.data || st.loading || st.error);
  return button(t(st.loading ? 'Scanning…' : st.data ? 'Rescan' : 'Scan neighbors'), 'search', () => runScan(r.name, redraw), open ? 'btn-primary' : 'btn-outline-secondary', { disabled: !r.up || st.loading, title: t('Scan neighboring access points on this band') });
}

// The Neighbor spectrum card for radio `r`, shown only while scanning, on error, or once scan results exist.
export function spectrumSection(r, redraw) {
  const st = getScan(r.name);
  if (!st.loading && !st.error && !st.data) return null;
  const neighbors = st.data?.neighbors ?? [];
  const best = st.data ? cleanestChannels(r, neighbors) : [];
  const dismiss = closeButton(() => { scans.delete(r.name); redraw(); }, 'Close spectrum');

  const bodyKids = [];
  if (st.error) bodyKids.push(alert('warning', 'exclamation-triangle', null, st.error));
  if (st.loading && !st.data) {
    bodyKids.push(muted(t('Scanning neighboring access points…')));
  } else if (st.data) {
    if (best.length) {
      bodyKids.push(h('div', { className: 'd-flex flex-wrap align-items-center gap-2 small' },
        h('span', { className: 'text-secondary' }, t('Least crowded channels:')),
        best.map(c => badge(t('ch {channel}', { channel: c.channel }) + (c.dfs ? ' (DFS)' : ''), c.score === 0 ? 'success' : 'info'))));
    }
    bodyKids.push(spectrumSvg(r, neighbors), neighborTable(r, neighbors));
  }

  return h('div', { className: 'border-top pt-3 vstack gap-3', id: `radio-spectrum-${r.name}` },
    h('div', { className: 'd-flex flex-wrap align-items-center justify-content-between gap-2' },
      h('div', {},
        h('div', { className: 'subheader mb-0' }, t('Neighbor spectrum')),
        h('div', { className: 'text-secondary small' }, st.data ? tn('{n} AP heard on {ifname}', '{n} APs heard on {ifname}', neighbors.length, { ifname: st.data.ifname }) : t('Scanning…'))),
      dismiss),
    ...bodyKids);
}
