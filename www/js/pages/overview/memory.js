// The Memory card of the Overview.
import { h } from '../../core/dom.js';
import { cardHead, datagrid, datagridItem } from '../../core/ui.js';
import { fmtBytes } from '../../core/format.js';

// Memory in the style of the CPU card: one large stacked bar of what the memory holds (used, buffers, cached; the rest is free), and a legend with each part's
// amount and share. The share in use is the figure of the Memory stat card above the page.
export function memoryCard(mem, used, swap) {
  const parts = [
    ['Used', 'primary', used, 'Held by programs and the kernel, without buffers and cache'],
    ['Buffers', 'info', mem.buffered, 'Kernel buffers; reclaimed when programs need memory'],
    ['Cached', 'success', mem.cached, 'File cache; reclaimed when programs need memory'],
    ['Free', 'secondary', mem.free, 'Not used for anything'],
  ];
  const share = bytes => Math.min(100, Math.max(0, bytes / mem.total * 100));
  const stacked = h('div', { className: 'progress-stacked' }, parts.filter(p => p[0] !== 'Free').map(([label, color, bytes]) => {
    const bar = h('div', { className: 'progress progress-lg', style: `width:${share(bytes).toFixed(2)}%`, role: 'progressbar', ariaLabel: `${label} ${share(bytes).toFixed(1)}%` },
      h('div', { className: `progress-bar bg-${color}` }));
    bar.setAttribute('aria-valuenow', share(bytes).toFixed(1));
    return bar;
  }));
  const available = mem.free + mem.buffered + mem.cached;
  return h('div', { className: 'card' }, cardHead({ iconName: 'memory', title: 'Memory', subtitle: `of ${fmtBytes(mem.total)} in total` }),
    h('div', { className: 'card-body d-flex flex-column gap-3' }, stacked,
      h('div', { className: 'legend-list' }, parts.map(([label, color, bytes, tip]) =>
        h('span', { className: `legend${label === 'Free' ? '' : ` legend-${color}`}`, title: tip },
          h('span', { className: 'legend-dot' }), label,
          h('span', { className: 'legend-value' }, ` ${fmtBytes(bytes)} · ${share(bytes).toFixed(0)}% `)))),
      h('div', { className: 'mt-auto' }, h('hr', { className: 'my-3' }),
        datagrid([
          datagridItem('Available', `${fmtBytes(available)} · ${share(available).toFixed(0)}%`, { tooltip: 'Free memory plus buffers and cache, which programs can take back' }),
          swap?.total ? datagridItem('Swap', `${fmtBytes(swap.total - swap.free)} of ${fmtBytes(swap.total)}`, { tooltip: 'Swap space in use' }) : datagridItem('Swap', 'none')],
        { width: '7rem', padding: '1rem' }))));
}
