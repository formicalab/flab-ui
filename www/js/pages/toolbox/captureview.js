// The packet capture's view: the figures and findings, the protocols and busiest conversations, a table of the packets as
// they arrive, and the download of the capture file. The meaning of the output comes from capturemodel.js; the view is
// repainted every time new output arrives, so the table fills in while the capture runs.
import { h } from '../../core/dom.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { fmtBytes } from '../../core/format.js';
import { saveFile } from '../../core/download.js';
import { badge, button, cardHead, mono, muted } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { stat, statGrid } from './diagviews.js';
import { captureNotes, parseCapture } from './capturemodel.js';
import { banner, findingList } from './parts.js';

// The packets drawn in the table. The plugin sends the first 1000 packet lines (CAPTURE_SHOWN) and the figures above count
// all of them; the table stops earlier to keep the redraw every half second cheap.
const MAX_ROWS = 500;

// The color of a protocol's badge: connections and reliable transport in blue, datagrams and names in green, diagnostics in
// amber, anything unusual neutral.
const TONE = { TCP: 'info', UDP: 'success', DNS: 'success', mDNS: 'success', ICMP: 'warning', ICMPv6: 'warning', ARP: 'warning' };

// An endpoint of a packet: the address, with its port after a colon in muted type.
const endpoint = (addr, port) => (addr == null ? muted('–') : [mono(addr), port == null ? null : h('span', { className: 'text-secondary font-monospace' }, `:${port}`)]);

// A time in seconds since the first packet, as "0.000123".
const seconds = v => v.toFixed(6);

// A number as two digits, for the file name.
const pad = n => String(n).padStart(2, '0');

// The name of the capture file offered for download: the interface and the start time.
const fileName = job => {
  const at = new Date(job.t0);
  const iface = (job.cap?.iface ?? 'any').replace(/[^\w.-]/g, '_');
  return `capture-${iface}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}.pcap`;
};

// Fetches the capture file in pieces (the plugin returns it as base64, a few hundred kilobytes at a time) and hands it to the
// browser as a download. The button shows the progress and the outcome.
async function download(job, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  const parts = [];
  let from = 0;
  try {
    for (;;) {
      const r = await ubus('flab.diag', 'download', { id: job.id, from });
      if (!r.ok) throw new Error(t(r.error));
      if (r.length) parts.push(Uint8Array.from(atob(r.data), c => c.charCodeAt(0)));
      from += r.length;
      btn.textContent = t('Downloading… {pct}%', { pct: r.size ? Math.min(100, Math.round(from / r.size * 100)) : 100 });
      if (r.done || !r.length) break;
    }
    saveFile(fileName(job), parts, 'application/vnd.tcpdump.pcap');
    btn.textContent = t('Downloaded');
  } catch (e) {
    btn.textContent = e instanceof AuthError ? t('Session expired') : t('Failed: {message}', { message: e.message });
  }
  setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 2500);
}

// The download button: always shown on a finished capture, disabled (with the reason) for a session that does not hold the
// permission, which a session opened before the plugin offered `download` does not.
function downloadButton(job) {
  const props = can('flab.diag', 'download') ? {} : { disabled: true, title: t('This login does not hold the download permission. Sign out and in again.') };
  return button(t('Download .pcap'), 'download', e => download(job, e.currentTarget), 'btn-primary', props);
}

// The capture result. `job.cap` is the request ({ iface, seconds, packets, snaplen, filter }).
export function captureBody(job) {
  const c = parseCapture(job.text);
  const notes = captureNotes(c, job.cap);
  if (c.error && !c.packets.length && !job.running) return banner(t('The capture failed: {error}.', { error: c.error }));
  const seen = c.packets.length + c.more;
  const rows = c.packets.slice(0, MAX_ROWS).map(p => h('tr', { className: /^Flags \[R/.test(p.info) ? 'rt-rst table-danger' : '' },
    h('td', { className: 'text-end text-nowrap font-monospace' }, seconds(p.rel)),
    h('td', {}, badge(p.proto, TONE[p.proto] ?? '')),
    h('td', {}, endpoint(p.src, p.sport)),
    h('td', {}, endpoint(p.dst, p.dport)),
    h('td', { className: 'text-end text-nowrap' }, p.len == null ? muted('–') : String(p.len)),
    h('td', { className: 'font-monospace small', title: p.info }, p.iface ? [muted(`${p.iface} ${p.dir} `), p.info] : p.info)));
  const total = c.protocols.reduce((sum, [, n]) => sum + n, 0) || 1;
  const protocols = c.protocols.length ? h('div', { className: 'col-lg-6' }, h('div', { className: 'rt-cap-protos card card-sm h-100' },
    cardHead({ iconName: 'ethernet', title: t('Protocols'), subtitle: t('in the first {n} packets', { n: c.packets.length }) }),
    h('div', { className: 'card-body vstack gap-2' }, c.protocols.map(([name, n]) => h('div', { className: 'row g-2 align-items-center' },
      h('div', { className: 'col-4 col-xl-3' }, badge(name, TONE[name] ?? '')),
      h('div', { className: 'col' }, h('div', { className: 'progress progress-sm', title: t('{n} of {total}', { n, total }) }, h('div', { className: 'progress-bar', style: `width:${Math.max(2, n / total * 100).toFixed(1)}%` }))),
      h('div', { className: 'col-auto font-monospace small' }, String(n))))))) : null;
  const talkers = c.conversations.length ? h('div', { className: 'col-lg-6' }, h('div', { className: 'rt-cap-talkers card card-sm h-100' },
    cardHead({ iconName: 'arrow-left-right', title: t('Busiest conversations') }),
    h('div', { className: 'list-group list-group-flush' }, c.conversations.map(pair => h('div', { className: 'list-group-item small' }, mono(pair.a), h('span', { className: 'text-secondary' }, ' ↔ '), mono(pair.b), h('span', { className: 'text-secondary' }, ` · ${tn('{n} packet', '{n} packets', pair.packets)}${pair.bytes ? ` · ${fmtBytes(pair.bytes)}` : ''}`)))))) : null;
  const canDownload = !job.running && c.captured > 0 && job.id;
  const footer = [
    canDownload ? muted(can('flab.diag', 'download') ? t('Open it in Wireshark. The router keeps it for ten minutes, and only the newest capture.') : t('This session was opened before the download permission existed: sign out and in again to enable it.')) : null,
    c.packets.length > MAX_ROWS ? muted(t('Showing the first {max} of {total} packets in the table.', { max: MAX_ROWS, total: c.packets.length })) : null].filter(Boolean);
  return h('div', { className: 'vstack gap-3' },
    statGrid([
      stat(c.done ? t('Packets captured') : t('Packets so far'), String(c.captured ?? seen)),
      c.done && c.received != null ? stat(t('Matched the filter'), String(c.received)) : null,
      c.done ? stat(t('Dropped by the kernel'), String(c.dropped ?? 0), c.dropped > 0 ? 'warn' : 'ok') : null,
      c.tcp ? stat(t('New connections (SYN)'), String(c.syn)) : null,
      c.tcp ? stat(t('Resets (RST)'), String(c.rst), c.rst > 0 && c.rst / c.tcp >= 0.1 ? 'warn' : '') : null,
      c.packets.length > 1 ? stat(t('Span'), `${c.span.toFixed(c.span < 10 ? 2 : 1)} s`) : null]),
    findingList(notes),
    protocols || talkers ? h('div', { className: 'row g-3' }, protocols, talkers) : null,
    h('div', { className: 'card card-sm overflow-hidden' },
      cardHead({ iconName: 'list-ul', title: t('Packets'), subtitle: job.running ? t('arriving as they are captured') : t('{n} seen', { n: seen }), end: canDownload ? h('div', { className: 'rt-actions rt-mtr-actions' }, downloadButton(job)) : null }),
      h('div', { className: 'table-responsive overflow-auto', style: 'max-height: 32rem' }, h('table', { className: 'table table-sm table-vcenter table-hover card-table text-nowrap rt-trace rt-captable' },
        h('thead', { className: 'sticky-top' }, h('tr', {}, [t('Time (s)'), t('Protocol'), t('Source'), t('Destination'), t('Length'), t('Info')].map((label, i) => h('th', { className: i === 0 || i === 4 ? 'text-end' : '' }, label)))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 6, className: 'text-secondary' }, job.running ? t('Waiting for the first packet…') : t('No packets')))))),
      footer.length ? h('div', { className: 'card-footer vstack gap-1' }, footer) : null));
}
