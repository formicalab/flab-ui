// Number, date and duration formatting helpers.
import { parseAddress } from './ip.js';
import { getLocale, t } from './i18n.js';

// The locale for dates and thousands separators: the app's language, or the browser's own format while the app is in English.
export const appLocale = () => (getLocale() === 'en-US' ? undefined : getLocale());

// Binary size ("1.5 MiB"); whole numbers for plain bytes, one decimal above.
export const fmtBytes = n => {
  if (n == null) return '–';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

// Bytes per second, e.g. "12.3 KiB/s".
export const fmtBps = n => n == null ? '–' : `${fmtBytes(n)}/s`;

// The load averages of `system info` (1, 5 and 15 minutes, fixed point with 65536 = 1) as `uptime` shows them.
export const fmtLoad = load => load.map(l => (l / 65536).toFixed(2)).join(' · ');

// Days/hours/minutes for long spans, e.g. "4d 2h 48m".
export const fmtDur = s => {
  const d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return `${d ? `${t('{n}d', { n: d })} ` : ''}${hh}h ${m}m`;
};

// Adaptive span for lifetimes: "45s", "22m 10s", "3h 5m", "2d 4h".
export const fmtSpan = s => {
  if (s == null) return '–';
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`;
  return `${t('{n}d', { n: Math.floor(s / 86400) })} ${Math.floor(s % 86400 / 3600)}h`;
};

// Compact auto-refresh interval from milliseconds: "3s", "5s", "10s", "1m", "1m 30s".
export const fmtInterval = ms => {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
};

// Bytes per second as a line rate, the way network gear reports it ("12.3 Mbit/s").
export const fmtLine = bytesPerSec => {
  if (bytesPerSec == null) return '–';
  const bits = bytesPerSec * 8;
  if (bits >= 1e9) return `${(bits / 1e9).toFixed(2)} Gbit/s`;
  if (bits >= 1e6) return `${(bits / 1e6).toFixed(1)} Mbit/s`;
  if (bits >= 1e3) return `${(bits / 1e3).toFixed(0)} kbit/s`;
  return `${Math.round(bits)} bit/s`;
};

// A process' memory use in KiB, as the daemon status replies report it: "512 KiB" or "12.3 MiB".
export const fmtRss = kb => {
  if (kb == null) return '–';
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MiB` : `${kb} KiB`;
};

// A port's link speed in Mbit/s as "100 Mbit/s" or "2.5 Gbit/s".
export const fmtLinkSpeed = mbit => (mbit >= 1000 ? `${+(mbit / 1000).toFixed(1)} Gbit/s` : `${mbit} Mbit/s`);

// Rate value with one decimal, or none for whole numbers ("12", "12.5").
export const fmtRate = v => v == null ? '–' : Number.isInteger(v) ? String(v) : v.toFixed(1);

// `s` cut to `n` characters, the last one an ellipsis; '' for a missing value.
export const truncate = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ''));

// Integer with locale thousands separators.
export const fmtNum = n => n == null ? '–' : n.toLocaleString(appLocale());
// Dotted IPv4 string to a number for sorting; -1 (sorts first) when the address is missing or not IPv4.
export const ipNum = ip => {
  const a = ip ? parseAddress(ip) : null;
  return a?.family === 4 ? Number(a.value) : -1;
};
