// Health findings, BIRD protocol list, daemon details and memory use. Tabler's cards, tables, badges and progress bars.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { badge, cardHead, datagrid, muted } from '../../../core/ui.js';
import { appLocale, fmtBytes, fmtNum, fmtSpan } from '../../../core/format.js';
import { bar, badgeButton } from '../parts.js';
import { peerLabel } from './util.js';
import { reviewConfig, configOf, findBlock } from './configmodel.js';
import { localRoutesTable } from './announced.js';
import { flowView } from './flow.js';
import { showFilterSource } from './config.js';
import { rich } from '../parts.js';
import { t, tn } from '../../../core/i18n.js';

// A protocol with this many routes of its own or fewer shows them open at first (the page remembers what the user hides).
const LOCAL_OPEN_MAX = 8;

// Icon per finding level (the levels produced by flab.bgp.uc: good, info, warn, bad) and its Tabler text color.
const LEVEL_ICON = { good: 'check-circle', info: 'info-circle', warn: 'exclamation-triangle', bad: 'x-circle' };
const LEVEL_TEXT = { good: 'text-success', info: 'text-info', warn: 'text-warning', bad: 'text-danger' };

// How many prefixes use each peer as an installed (active) next hop: shows how traffic is spread.
function nextHopShare(data) {
  const total = new Set(data.paths.map(p => p.prefix)).size;
  if (!total) return null;
  const installed = new Map();
  for (const r of data.paths) if (r.in_kernel) installed.set(r.peer, (installed.get(r.peer) ?? 0) + 1);
  return h('div', { className: 'share card-body border-top vstack gap-2' },
    h('div', { className: 'subheader' }, t('Active next hops per peer')),
    data.peers.map(p => {
      const active = installed.get(p.name) ?? 0;
      return h('div', { className: 'row g-2 align-items-center' },
        h('div', { className: 'col-12 col-sm-4' }, peerLabel(data, p.name)),
        h('div', { className: 'col-8 col-sm-5' }, bar(active, total, active ? 'success' : 'danger', t('{name}: prefixes with an installed next hop', { name: p.name }))),
        h('div', { className: 'col-4 col-sm-3 text-end small text-secondary', title: t('Prefixes for which this peer is an installed next hop') }, `${active} / ${total}`));
    }),
    h('div', { className: 'text-secondary small' }, t('Prefixes whose traffic can leave through each peer (equal-cost multipath).')));
}

// Health card: the backend's findings list (data.findings, computed server-side) and the review of the configuration file
// (configmodel.js) under a verdict badge that summarizes the worst level, followed by the next-hop distribution.
export function healthCard(data) {
  const f = [...data.findings, ...reviewConfig(data)];
  const bad = f.filter(x => x.level === 'bad').length, warn = f.filter(x => x.level === 'warn').length;
  const verdict = bad ? badge(tn('{n} problem', '{n} problems', bad), 'danger') : warn ? badge(tn('{n} warning', '{n} warnings', warn), 'warning') : badge(t('Healthy'), 'success');
  return h('div', { className: 'card h-100' },
    cardHead({ iconName: 'activity', title: t('Health'), end: verdict }),
    h('div', { className: 'card-body' },
      h('ul', { className: 'findings list-unstyled vstack gap-2 mb-0' }, f.length
        ? f.map(x => h('li', { className: `${x.level} d-flex align-items-start gap-2` }, h('span', { className: `${LEVEL_TEXT[x.level] ?? 'text-info'} flex-shrink-0 d-inline-flex pt-1` }, icon(LEVEL_ICON[x.level] ?? 'info-circle', 17)), h('span', {}, x.key ? t(x.key, x.vars) : t(x.text))))
        : h('li', { className: 'info text-secondary' }, t('No findings.')))),
    nextHopShare(data));
}

// "N in · N out · N best" for a channel's route counters, or a dash when BIRD reports none.
function routesText(ch) {
  const r = ch?.routes;
  return r && Object.keys(r).length ? t('{imported} in · {exported} out · {preferred} best', { imported: r.imported ?? 0, exported: r.exported ?? 0, preferred: r.preferred ?? 0 }) : '–';
}

// One line per channel; the address family prefixes the numbers when a protocol has several.
function channelLines(p, text) {
  if (!p.channels.length) return muted('–');
  return h('div', {}, p.channels.map(ch => h('div', {}, p.channels.length > 1 ? h('small', { className: 'text-secondary' }, `${ch.afi} `) : null, text(ch))));
}

// What an import or export filter does, in words, for the protocol `p`: the direction's meaning, then what this filter says. A named
// filter is explained by the comment lines above it in the configuration file when there are any, otherwise by where it is defined.
// `config` is the parsed file or null. Returns { text, block } where block is the filter's block in the file (or undefined).
function filterHelp(p, dir, name, config) {
  const bgp = p.proto === 'BGP', kernel = p.proto === 'Kernel';
  const meaning = {
    in: bgp ? t('Import filter: applied to every route received from the peer before it enters the routing table.')
      : kernel ? t('Import filter: applied to the routes read from the Linux routing table before they enter BIRD\'s table.')
        : t('Import filter: applied to the routes this protocol puts into BIRD\'s table.'),
    out: bgp ? t('Export filter: decides which routes of the table are announced to the peer.')
      : kernel ? t('Export filter: decides which routes of the table are installed in the Linux routing table.')
        : t('Export filter: decides which routes of the table are handed to this protocol (it does not decide what BGP peers are sent: each peer has its own export filter).'),
  }[dir];
  if (name === 'ACCEPT') return { text: `${meaning} ${t('ACCEPT lets every route through.')}` };
  if (name === 'REJECT') return { text: `${meaning} ${t('REJECT lets no route through.')}` };
  const block = findBlock(config, 'filter', name);
  if (!block) return { text: `${meaning} ${config ? t('"{name}" is a filter of the configuration file, which does not define it.', { name }) : t('"{name}" is a filter of the configuration file (the file could not be read).', { name })}` };
  const doc = config.lines.slice(block.firstLine - 1, block.startLine - 1).map(l => l.replace(/^\s*#\s?/, '').trim()).filter(Boolean).join(' ');
  return { text: `${meaning} ${doc ? t('Its comment in the file: {comment}', { comment: doc }) : t('"{name}" is defined in the file, lines {start}–{end}; it has no comment.', { name, start: block.startLine, end: block.endLine })}`, block };
}

// What each kind of BIRD protocol is for (the names `birdc show protocols` prints), from the BIRD 3.3.3 user's guide. The legend lists the
// kinds the router runs; a kind that is not here is listed without a description.
const TYPE_HELP = {
  Kernel: 'Keeps BIRD\'s table and the Linux routing table in step: reads the routes the system has and installs BIRD\'s best routes in it.',
  Device: 'Watches the network interfaces and their addresses and tells the other protocols; it carries no routes itself.',
  Direct: 'Makes a route for each network that is directly attached to an interface.',
  Static: 'The routes written in the configuration: a route via a gateway, a blackhole, an unreachable or a prohibit route.',
  BGP: 'One session with one neighbor: exchanges routes with another router, in another AS (eBGP) or the same one (iBGP).',
  OSPF: 'Link-state routing inside a network: exchanges routes with the neighboring routers.',
  RIP: 'Simple distance-vector routing inside a network.',
  Babel: 'Distance-vector routing for networks with wired and wireless links that change.',
  BFD: 'Detects a failed link fast for the sessions of the other protocols; it carries no routes.',
  RPKI: 'Fetches the signed route origins (ROAs) that BGP routes are validated against; it carries no routes of its own.',
  Pipe: 'Connects two routing tables and passes routes between them.',
  RAdv: 'Sends IPv6 router advertisements for the prefixes of a table.',
  Aggregator: 'Merges routes into aggregates by rules (experimental in BIRD).',
  MRT: 'Dumps the routing tables to files for analysis; it carries no routes.',
  BMP: 'Streams BGP monitoring data to a collector; it carries no routes.',
  L3VPN: 'Translates routes for layer 3 VPNs over MPLS.',
  Perf: 'BIRD\'s benchmarking protocol.',
};

// A remark added to the description of a type in the legend, underlined there. A BGP session is the one protocol that must have its
// filters written out, which is why the configuration file defines filters for it.
const TYPE_NOTE = {
  BGP: 'An external BGP session must have both filters written out (RFC 8212): without them BIRD accepts no route from the peer and announces none.',
};

// Table of every BIRD protocol instance (BGP sessions, kernel, direct, ...): state, routing table, and
// per-channel route counts, preference and import/export filters. A filter chip explains itself in its tooltip, and a filter
// defined in the configuration file jumps to its source there; the legend above the table says what the types and the chips mean.
export function protocolsCard(data, state, rerender) {
  const config = configOf(data.config);
  // Badge kind for a protocol state: only "up" is healthy.
  const stateKind = s => s === 'up' ? 'success' : 'warning';
  // One filter badge (ACCEPT green, REJECT amber, named filters blue, none as a dash) with its explanation as the tooltip. A named
  // filter the file defines is a button that jumps to its source.
  const filterChip = (p, dir, name) => {
    if (!name) return muted('–');
    const { text, block } = filterHelp(p, dir, name, config);
    const kind = name === 'ACCEPT' ? 'success' : name === 'REJECT' ? 'warning' : 'info';
    if (!block) return badge(name, kind, text);
    const button = badgeButton(name, `${text} ${t('Click to see it in the configuration.')}`, () => showFilterSource(state, rerender, name, block), kind);
    button.classList.add('cfg-chip-link');
    return button;
  };
  const filterChips = (p, ch) => h('span', { className: 'badge-list' }, filterChip(p, 'in', ch.input_filter), filterChip(p, 'out', ch.output_filter));
  // The routes of the protocols that are not BGP (direct, static, ...) belong under the row of the protocol that made them. A protocol
  // with few routes starts open; the choice is kept in the page state across the redraws of the poll.
  const known = new Set(data.protocols.map(p => p.name));
  const localOf = name => data.local.filter(r => r.protocol === name);
  const orphans = data.local.filter(r => !known.has(r.protocol));
  const isOpen = (name, count) => state.protoOpen.get(name) ?? count <= LOCAL_OPEN_MAX;
  // The name cell: a button that hides or shows the protocol's routes when it has any. Every name starts at the same place: a protocol without
  // routes gets a blank where the arrow would be, so none looks like a child of the row above.
  const nameCell = (p, local) => {
    if (!local.length) return h('span', { className: 'btn border-0 p-0 text-reset text-nowrap d-inline-flex align-items-center gap-1', style: 'min-height: 0; pointer-events: none' }, h('span', { className: 'flex-shrink-0 invisible' }, icon('chevron-right', 14)), h('b', {}, p.name));
    const open = isOpen(p.name, local.length);
    const count = tn('{n} route', '{n} routes', local.length);
    return h('button', {
      type: 'button', className: 'btn btn-link border-0 p-0 text-reset text-decoration-none text-nowrap d-inline-flex align-items-center gap-1', ariaExpanded: String(open), style: 'min-height: 0', id: `bgp-proto-${p.name}`,
      title: open ? tn('Hide the {n} route of {name}', 'Hide the {n} routes of {name}', local.length, { name: p.name }) : tn('Show the {n} route of {name}', 'Show the {n} routes of {name}', local.length, { name: p.name }),
      onclick: () => { state.protoOpen.set(p.name, !open); rerender(); },
    }, icon(open ? 'chevron-down' : 'chevron-right', 14), h('b', {}, p.name), h('span', { className: 'text-secondary small fw-normal' }, ` ${count}`));
  };
  // The cell under a protocol's row that holds its routes: a tinted band across the table.
  const subRow = (...kids) => h('tr', { className: 'bgp-sub' }, h('td', { colSpan: 8, className: 'bg-surface-secondary py-2 pe-0 ps-4' }, ...kids));
  // The row of one protocol, followed by its routes when it has some and they are shown.
  const rowsOf = p => {
    const local = localOf(p.name);
    const row = h('tr', { id: `bgp-row-${p.name}` },
      h('td', {}, nameCell(p, local)),
      h('td', {}, h('span', { title: [TYPE_HELP[p.proto], TYPE_NOTE[p.proto]].filter(Boolean).map(x => t(x)).join(' ') }, p.proto)),
      h('td', { className: 'font-monospace' }, (p.table ?? [...new Set(p.channels.map(c => c.table).filter(Boolean))].join(', ')) || '–'),
      h('td', {}, badge(p.state, stateKind(p.state)), p.info ? ' ' : null, p.info ? h('small', { className: 'text-secondary' }, p.info) : null),
      h('td', {}, p.since),
      h('td', {}, channelLines(p, routesText)),
      h('td', {}, channelLines(p, ch => ch.preference ?? '–')),
      h('td', {}, channelLines(p, ch => filterChips(p, ch))));
    return local.length && isOpen(p.name, local.length) ? [row, subRow(localRoutesTable(local))] : [row];
  };
  const rows = data.protocols.flatMap(rowsOf);
  // Routes whose protocol BIRD no longer lists (it went away between two commands): kept visible rather than dropped.
  if (orphans.length) rows.push(subRow(h('div', { className: 'text-secondary small' }, t('Routes of protocols that are not listed:')), localRoutesTable(orphans)));
  // Column headings with a tooltip each: what the column means is not obvious from the name.
  const heads = [
    [t('Name'), t('The protocol instance as named in the configuration')],
    [t('Type'), t('The kind of protocol: BGP session, Kernel (the Linux routing table), Device, Direct, Static, ...')],
    [t('Table'), t('The BIRD routing table the protocol imports into and exports from')],
    [t('State'), t('up: running. For a BGP session the Info column holds the session state (Established, Active, ...)')],
    [t('Since'), t('When the protocol last changed state (BIRD prints only the date for anything older than a day)')],
    [t('Routes'), t('Routes taken from the protocol · routes handed to it · routes of the protocol that are the best for their prefix')],
    [t('Pref'), t('Route preference: when two protocols offer the same prefix, the higher number wins before any other rule (BGP 100, static 200 unless configured otherwise)')],
    [t('Filters (in · out)'), t('Import filter first, export filter second: the rules a route must pass to come in from the protocol and to go out to it')],
  ];
  // The kinds of protocol this router runs, in the order the table lists them, each with what it is for.
  const kinds = [...new Set(data.protocols.map(p => p.proto))];
  const legend = h('div', { className: 'bgp-legend card-body border-bottom small vstack gap-2' },
    h('div', {}, h('b', {}, t('Type:')), ' ', t('what each protocol on this router is for.')),
    h('dl', { className: 'bgp-types row g-2 mb-0' }, kinds.flatMap(k => [h('dt', { className: 'col-sm-2 col-xxl-1 fw-normal' }, badge(k, '')),
      h('dd', { className: 'col-sm-10 col-xxl-11 mb-0 text-secondary' }, TYPE_HELP[k] ? t(TYPE_HELP[k]) : t('No description available.'), TYPE_NOTE[k] ? [' ', h('span', { className: 'bgp-note text-decoration-underline' }, t(TYPE_NOTE[k]))] : null)])),
    h('div', {}, h('b', {}, t('Routes of a protocol:')), ' ', rich(t('a protocol that made routes of its own (Direct, Static, ...) has an arrow before its name: open it to see them, with the device each points at and whether the kernel has it. The routes learned from the BGP sessions are in {learned} below; the Routes column counts them all.'), { learned: h('b', {}, t('Learned routes')) })),
    h('div', {}, h('b', {}, t('Filters (in · out):')), ' ', rich(t('the first badge is the {import} filter of the protocol\'s channel to its routing table, the second the {export} filter; the diagram above shows where each one sits and what BIRD does when the file names none. What a BGP peer is sent is decided by that peer\'s own export filter, not by the other protocols\' badges. Hover a badge for what it does.'), { import: h('b', {}, t('import')), export: h('b', {}, t('export')) })),
    h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, badge('ACCEPT', 'success'), h('span', { className: 'text-secondary' }, t('every route passes')),
      badge('REJECT', 'warning'), h('span', { className: 'text-secondary' }, t('no route passes')),
      badge(t('name'), 'info'), h('span', { className: 'text-secondary' }, t('a filter of the configuration file: its rules accept, change or reject routes one by one (a click shows its source)')),
      muted('–'), h('span', { className: 'text-secondary' }, t('no filter on that side'))));
  return h('div', { className: 'card' },
    cardHead({ iconName: 'signpost-split', title: t('BIRD protocols'), subtitle: `${tn('{n} instance', '{n} instances', data.protocols.length)} · ${tn('{n} local route', '{n} local routes', data.local.length)}` }),
    flowView(data, state, rerender),
    legend,
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table table-hover' },
      h('thead', {}, h('tr', {}, heads.map(([c, tip]) => h('th', { title: tip }, c)))),
      h('tbody', {}, rows))));
}

// BIRD daemon facts; `started` and `reconfigured` are epoch seconds shown in the browser's locale.
export function daemonCard(data) {
  const d = data.daemon;
  return h('div', { className: 'card h-100' }, cardHead({ iconName: 'cpu', title: t('BIRD daemon') }), h('div', { className: 'card-body' }, datagrid([
    [t('Status'), badge(d.state ?? t('unknown'), d.state === 'up and running' ? 'success' : 'warning')],
    [t('Version'), `BIRD ${d.version ?? '?'}`],
    [t('Router ID'), h('span', { className: 'font-monospace' }, d.router_id ?? '–')],
    [t('Hostname'), d.hostname ?? '–'],
    [t('Uptime'), d.uptime ? fmtSpan(d.uptime) : '–'],
    [t('Started'), d.started ? new Date(d.started * 1000).toLocaleString(appLocale()) : '–'],
    [t('Last reconfiguration'), d.reconfigured ? new Date(d.reconfigured * 1000).toLocaleString(appLocale()) : '–'],
    [t('Routing table'), t('{routes} routes for {prefixes} prefixes', { routes: fmtNum(d.routes), prefixes: fmtNum(d.prefixes) })],
  ])));
}

// A bar width in percent of `max`, clamped to 0..100 so that a malformed number never reaches the style attribute as text.
const barPercent = (value, max) => Math.min(100, Math.max(0, Number(value) / max * 100)) || 0;

// BIRD memory by pool: stacked bars of effective (used) bytes plus allocator overhead, all scaled to the
// largest pool so they are comparable; the "Total" row has no bar, only the text.
export function memoryCard(data) {
  const rows = data.memory.filter(m => m.overhead != null);
  const max = Math.max(1, ...rows.filter(m => m.name !== 'Total').map(m => m.effective + m.overhead));
  const total = data.memory.find(m => m.name === 'Total');
  return h('div', { className: 'card h-100' },
    cardHead({ iconName: 'cpu', title: t('BIRD memory'), subtitle: total ? t('{size} in use', { size: fmtBytes(total.effective) }) : null }),
    h('div', { className: 'card-body' }, h('div', { className: 'vstack gap-2' }, rows.map(m => h('div', { className: `membar row g-2 align-items-center${m.name === 'Total' ? ' fw-semibold border-top pt-2' : ''}` },
      h('div', { className: 'col-6 col-sm-3' }, m.name),
      h('div', { className: 'col-12 col-sm-5 order-3 order-sm-2', title: t('{used} used · {overhead} overhead', { used: fmtBytes(m.effective), overhead: fmtBytes(m.overhead) }) },
        m.name === 'Total' ? null : h('div', { className: 'progress progress-sm', role: 'progressbar', ariaLabel: t('{name}: used memory and allocator overhead', { name: m.name }) },
          h('div', { className: 'progress-bar bg-primary', style: `width:${barPercent(m.effective, max)}%` }), h('div', { className: 'progress-bar bg-primary opacity-50', style: `width:${barPercent(m.overhead, max)}%` }))),
      h('div', { className: 'col-6 col-sm-4 order-2 order-sm-3 text-end small text-secondary' }, `${fmtBytes(m.effective)} + ${fmtBytes(m.overhead)}`)))),
    h('div', { className: 'text-secondary small mt-2' }, t('Bars show used memory plus allocator overhead.'))));
}
