// PJSIP Logger section of the Overview tab: live SIP packet capture via Asterisk's in-memory ring buffer (`res_pjsip_history.so`).
import { h, onActivate } from '../../core/dom.js';
import { searchControl } from '../../core/controls.js';
import { saveFile } from '../../core/download.js';
import { icon } from '../../core/icons.js';
import { can, ubus } from '../../core/ubus.js';
import { badge, button, emptyState, mono, muted, spinner } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { acard, dataTable } from './parts.js';
import { historyEntries, historyExpanded, reload, rerender, state } from './state.js';
import { appLocale } from '../../core/format.js';

// A packet's capture time, as the browser's local time.
function fmtTime(epoch) {
  if (!epoch) return '—';
  return new Date(epoch * 1000).toLocaleTimeString(appLocale());
}

// The direction of a packet: received (RX) or sent (TX).
function dirTag(dir) {
  const rx = dir === 'rx';
  return h('span', { className: `text-nowrap ${rx ? 'text-success' : 'text-azure'}` },
    icon(rx ? 'arrow-down' : 'arrow-up'), ' ', rx ? 'RX' : 'TX');
}

// Starts, stops or clears the capture on the router, then reads the page again.
async function runControl(action) {
  state.historyBusy = true;
  rerender();
  try {
    const res = await ubus('flab.asterisk', 'pjsip_history_control', { action });
    if (res?.ok) {
      state.historyOn = Boolean(res.enabled);
      if (action === 'clear') {
        historyEntries.clear();
        historyExpanded.clear();
      }
    }
  } finally {
    state.historyBusy = false;
    reload();
  }
}

// Expands or collapses one packet row; the full SIP message is fetched the first time it is opened.
async function toggleCompactEntry(e) {
  if (historyExpanded.has(e.num)) {
    historyExpanded.delete(e.num);
    rerender();
    return;
  }
  historyExpanded.add(e.num);
  rerender();
  if (!e.raw) {
    try {
      const res = await ubus('flab.asterisk', 'pjsip_history_entry', { num: e.num });
      if (res?.found) {
        historyEntries.set(e.num, { ...e, addr: res.addr, raw: res.raw });
        rerender();
      }
    } catch { /* keep expanded row; collapsing and expanding it again retries */ }
  }
}

// The packet list: one row per packet, followed by its full message when expanded.
function packetTable(filtered) {
  const rows = [];
  for (const e of filtered) {
    const open = historyExpanded.has(e.num);
    const tr = h('tr', {
      className: 'ast-row cursor-pointer', tabIndex: 0, ariaExpanded: String(open),
      title: t('Click to expand or collapse SIP packet'),
      onclick: () => toggleCompactEntry(e),
      onkeydown: onActivate(() => toggleCompactEntry(e)),
    },
      h('td', { className: 'text-secondary text-nowrap' }, icon(open ? 'chevron-down' : 'chevron-right', 14), ' ', mono(String(e.num))),
      h('td', { className: 'text-nowrap' }, muted(fmtTime(e.at))),
      h('td', { className: 'text-nowrap' }, dirTag(e.dir)),
      h('td', { className: 'text-nowrap' }, mono(e.addr)),
      h('td', { className: 'text-break' }, mono(e.message)),
    );
    rows.push(tr);
    if (open) {
      rows.push(h('tr', {},
        h('td', { colSpan: 5, className: 'bg-body-tertiary p-2' },
          e.raw
            ? h('pre', { className: 'font-monospace small text-body bg-body-secondary rounded border p-2 mb-0 overflow-auto', style: 'white-space: pre-wrap; word-break: break-word' }, e.raw)
            : spinner(t('Loading SIP packet…')))));
    }
  }
  return h('div', { className: 'ast-log overflow-auto', style: 'max-height: 36rem' },
    dataTable(['#', 'Time', 'Dir', 'Address', 'SIP Message'], h('tbody', {}, rows)));
}

// Saves the visible packets, oldest first, as a text file in the style of the Asterisk CLI.
function exportTxt(entries) {
  const ordered = [...entries].sort((a, b) => a.num - b.num);
  const text = ordered.map(e => {
    const dir = e.dir === 'rx' ? 'Received from' : 'Transmitted to';
    const stamp = e.at ? new Date(e.at * 1000).toISOString() : '';
    const head = `<--- #${e.num} ${dir} ${e.addr}${stamp ? ` at ${stamp}` : ''} --->`;
    return `${head}\n${e.raw || e.message || ''}`;
  }).join('\n\n');
  saveFile(`pjsip-log-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`, text + '\n', 'text/plain;charset=utf-8');
}

// The PJSIP Logger card: the capture state and its buttons, the direction and text filters, and the packets newest first.
export function pjsipLoggerCard(hist, running) {
  if (!running || !hist?.available) {
    return acard('list-ul', 'PJSIP Logger', emptyState('Asterisk is not running or PJSIP history is not available.'));
  }

  const canControl = can('flab.asterisk', 'pjsip_history_control');
  const entries = [...historyEntries.values()].sort((a, b) => a.num - b.num);
  const enabled = Boolean(hist.enabled);
  const busy = Boolean(state.historyBusy);

  const q = (state.hfilter ?? '').trim().toLowerCase();
  const dir = state.hdir ?? 'all';
  const filtered = [...entries].reverse().filter(e => {
    if (dir !== 'all' && e.dir !== dir) return false;
    if (!q) return true;
    return `${e.num} ${e.addr} ${e.message} ${e.raw ?? ''}`.toLowerCase().includes(q);
  });

  const controls = [
    badge(enabled ? 'Capturing' : 'Stopped', enabled ? 'success' : ''),
    button('Export', 'download', () => exportTxt(filtered), 'btn-outline-secondary', { disabled: !filtered.length, title: 'Export visible packets as a text file' }),
    canControl ? button(enabled ? 'Stop' : 'Start', enabled ? 'x-circle' : 'play-fill', () => runControl(enabled ? 'off' : 'on'), enabled ? 'btn-outline-danger' : 'btn-primary', { disabled: busy }) : null,
    canControl ? button('Clear', 'trash', () => runControl('clear'), 'btn-outline-secondary', { disabled: busy || !entries.length }) : null,
  ].filter(Boolean);

  const allExpanded = filtered.length > 0 && filtered.every(e => historyExpanded.has(e.num));
  const anyExpanded = filtered.some(e => historyExpanded.has(e.num));

  const filterBar = h('div', { className: 'card-body border-bottom py-2 d-flex flex-wrap align-items-center gap-2' },
    h('select', {
      className: 'form-select form-select-sm w-auto ast-pjsip-filter',
      ariaLabel: t('Direction'),
      onchange: e => { state.hdir = e.target.value; rerender(); },
    },
      h('option', { value: 'all', selected: dir === 'all' }, t('All directions')),
      h('option', { value: 'rx', selected: dir === 'rx' }, t('Received (RX)')),
      h('option', { value: 'tx', selected: dir === 'tx' }, t('Sent (TX)')),
    ),
    searchControl(state, 'hfilter', rerender, 'Filter by address, header or SIP message…',
      { small: true, inputCls: 'ast-pjsip-filter', style: 'flex: 1 1 14rem; max-width: 22rem' }),
    button('Expand all', 'chevron-down', () => { for (const e of filtered) historyExpanded.add(e.num); rerender(); }, 'btn-outline-secondary', { disabled: !filtered.length || allExpanded }),
    button('Collapse all', 'chevron-up', () => { for (const e of filtered) historyExpanded.delete(e.num); rerender(); }, 'btn-outline-secondary', { disabled: !anyExpanded }),
    h('span', { className: 'ms-auto small text-secondary' },
      q || dir !== 'all'
        ? t('{shown} of {total}', { shown: filtered.length, total: entries.length })
        : tn('{n} packet', '{n} packets', entries.length)),
  );

  const body = filtered.length
    ? packetTable(filtered)
    : h('div', { className: 'card-body text-secondary' },
        entries.length ? t('No packets match the current filter.')
          : enabled ? t('Listening for PJSIP packets…')
          : t('PJSIP history is stopped and empty. Click Start to capture SIP packets.'));

  return acard('list-ul', 'PJSIP Logger', [filterBar, body], {
    subtitle: t('In-memory SIP packet ring buffer (res_pjsip_history)'),
    end: h('div', { className: 'd-flex align-items-center gap-2' }, controls),
  });
}
