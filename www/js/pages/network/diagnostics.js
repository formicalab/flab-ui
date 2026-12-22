// "Why does this port show errors?": the breakdown behind a port's error and drop totals. Shown under the
// port in the details table when the user presses the Details button. Three sources, all from the backend:
// the non-zero kernel counters, the driver's own error counters (ethtool -S) and recent kernel log lines
// that mention the port. Counters are cumulative since boot, so what changed since the page was opened is
// called out separately. Tabler's grid, small table and `subheader`; the `diag*` classes are hooks for the tests.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { fmtNum } from '../../core/format.js';
import { newErrors, errorsOf, dropsOf } from './util.js';
import { IN_VIEW } from './parts.js';
import { t, tn } from '../../core/i18n.js';

// [label, explanation] per kernel net_device_stats counter that can appear in the backend's `counters`.
// Counters not listed here are shown under their raw name without a hint.
const KERNEL = {
  rx_errors: ['Receive errors', 'Frames the receiver rejected. This is the total; the specific causes below (if any) add up to part of it.'],
  rx_crc_errors: ['CRC errors', 'Frames with a bad checksum: usually a faulty cable or connector, interference, or a duplex/speed mismatch.'],
  rx_frame_errors: ['Frame alignment errors', 'Misaligned frames, typically a cabling or duplex problem.'],
  rx_length_errors: ['Length errors', 'Frames shorter or longer than allowed.'],
  rx_over_errors: ['Receive overruns', 'The receiver was overrun: frames arrived faster than they could be stored.'],
  rx_fifo_errors: ['Receive FIFO errors', 'The hardware receive buffer overflowed.'],
  rx_missed_errors: ['Missed frames', 'Frames missed because no receive buffer was available.'],
  rx_dropped: ['Receive drops', 'Frames the kernel or driver discarded after reception (no buffer, filtered, unknown protocol).'],
  tx_errors: ['Transmit errors', 'Frames that could not be sent.'],
  tx_dropped: ['Transmit drops', 'Frames dropped before transmission (queue full, device or link down at that moment).'],
  tx_aborted_errors: ['Aborted transmissions', 'Transmissions aborted, for example after too many collisions.'],
  tx_carrier_errors: ['Carrier lost while sending', 'The link dropped during transmission.'],
  tx_fifo_errors: ['Transmit FIFO errors', 'The hardware transmit buffer underran.'],
  tx_heartbeat_errors: ['Heartbeat errors', 'Missing signal-quality heartbeat (legacy hardware).'],
  tx_window_errors: ['Late collisions', 'Collisions after the normal window: usually a duplex mismatch.'],
  collisions: ['Collisions', 'Frames that collided (half-duplex links only).'],
};

// Driver (ethtool -S) counter names vary per driver, so they are explained by keyword; the first match wins,
// which is why the specific patterns come before the generic /err|fail|bad|invalid/.
const DRIVER = [
  [/checksum/i, 'The hardware checksum check flagged the frame as corrupt. Often a bad cable, connector or interference on the link, or a misbehaving peer.'],
  [/crc/i, 'Bad frame checksum: a faulty cable or connector.'],
  [/drop|discard/i, 'The driver or hardware discarded frames.'],
  [/fifo|overrun|underrun/i, 'A hardware buffer overflowed or ran empty.'],
  [/timeout/i, 'A transmit timeout occurred: the driver had to reset the queue.'],
  [/err|fail|bad|invalid/i, 'A driver-reported error condition.'],
];

// Explanation for a driver counter name, or '' when no keyword matches.
const explainDriver = name => DRIVER.find(([re]) => re.test(name))?.[1] ?? '';

// A titled table of [raw name, label, value, hint] rows, or null when there are none.
function counterTable(title, entries) {
  if (!entries.length) return null;
  return h('div', { className: 'col-xl-6' }, h('div', { className: 'subheader mb-2' }, title),
    h('table', { className: 'table table-sm table-vcenter mb-0' }, h('tbody', {}, entries.map(([name, label, value, hint]) => h('tr', {},
      h('td', {}, h('div', { className: 'fw-semibold' }, t(label)), name !== label ? h('div', { className: 'text-secondary small font-monospace' }, name) : null),
      h('td', { className: 'fw-semibold text-nowrap' }, fmtNum(value)),
      h('td', { className: 'text-secondary small' }, hint ? t(hint) : ''))))));
}

// The breakdown block for port `p` (its backend `diagnostics`): counters largest first, and how many
// errors are new since the page was opened.
export function diagnosticsPanel(p) {
  const d = p.diagnostics;
  const kernel = Object.entries(d.counters ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, KERNEL[k]?.[0] ?? k, v, KERNEL[k]?.[1] ?? '']);
  const driver = Object.entries(d.driver ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, k, v, explainDriver(k)]);
  const fresh = newErrors(p);
  const log = d.log ?? [];

  return h('div', { className: 'diag vstack gap-3 p-3 text-wrap', style: IN_VIEW },
    h('div', { className: 'd-flex align-items-center gap-2' }, icon('info-circle'),
      h('span', {}, `${t('{name}: {errors}, {drops} since the router booted.', { name: p.name, errors: tn('{n} error', '{n} errors', errorsOf(p), { n: fmtNum(errorsOf(p)) }), drops: tn('{n} drop', '{n} drops', dropsOf(p), { n: fmtNum(dropsOf(p)) }) })} `,
        fresh ? h('b', { className: 'text-danger' }, t('{n} new since this page was opened.', { n: fresh })) : h('span', { className: 'text-secondary' }, t('None new since this page was opened: these are historical counts.')))),
    h('div', { className: 'row g-3' },
      counterTable(t('Kernel counters'), kernel),
      counterTable(t('Driver counters (ethtool -S)'), driver)),
    kernel.length === 1 && !driver.length ? h('div', { className: 'text-secondary small' }, t('The kernel reports only this total for the port, and the driver exposes no error counters, so the cause cannot be broken down further.')) : null,
    h('div', {}, h('div', { className: 'subheader mb-2' }, t('Recent system log lines mentioning this port')),
      log.length ? h('pre', { className: 'font-monospace text-body border rounded p-2 mb-0 overflow-auto bg-surface', style: 'max-height: 12rem; white-space: pre-wrap' }, log.join('\n')) : h('div', { className: 'text-secondary small' }, t('Nothing in the system log mentions {name} (the log only keeps recent messages).', { name: p.name }))));
}
