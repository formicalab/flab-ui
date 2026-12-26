// The zone matrix card: who may talk to whom by default (green), what only works through rules (amber) and what
// is closed. Rows are the source, columns the destination; the router itself is both a source and a destination.
// A click on a cell opens the path inspector (pathdrawer.js); with editing on, the zone's own panel holds the forwarding switches, which leave the
// forwarding's other options as they are. A Tabler bordered table whose cells are tinted with the light background colors, and a Tabler legend under
// the header.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, cardHead, mono, rollbackBadge } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { buildMatrix, isFromDefault, ROUTER } from './model.js';
import { trafficMap } from './diagram.js';
import { pinnedMap } from './pin.js';
import { simulatePacket, protoHasPort, normalizeProto } from './simulate.js';
import { endLabel, verdictPicker, VERDICT_BADGE } from './parts.js';

// Persistent state for the 1-row "Test a packet" simulator so values survive 10 s polls.
const simState = { src: 'wan', dest: ROUTER, proto: 'tcp', customProto: '', port: '443' };

const BASE_PROTOS = [
  { value: 'tcp', label: 'TCP' },
  { value: 'udp', label: 'UDP' },
  { value: 'icmp', label: 'ICMP' },
  { value: 'icmpv6', label: 'ICMPv6' },
  { value: 'esp', label: 'ESP (IPsec · 50)' },
  { value: 'ah', label: 'AH (IPsec · 51)' },
  { value: 'gre', label: 'GRE (47)' },
  { value: 'igmp', label: 'IGMP (2)' },
  { value: 'sctp', label: 'SCTP (132)' },
];

// A matrix row or column heading: the router with its icon; a zone name that opens its settings when editing is on.
const endHeading = (end, zoneByName, ctx) => {
  if (end === ROUTER) return h('span', { className: 'd-inline-flex align-items-center gap-1' }, icon('router', 15, 'icon-inline text-primary'), t('Router'));
  const z = zoneByName?.get(end);
  if (ctx?.canEdit && ctx.edit && z?.id != null) {
    return h('button', {
      type: 'button',
      className: 'btn btn-link p-0 fw-bold text-body text-decoration-none',
      style: 'font-size: inherit',
      title: t('Open zone "{zone}" settings', { zone: end }),
      onclick: () => ctx.edit('zones', z.id),
    }, end);
  }
  return end;
};

// The Tabler classes that tint a cell by its state.
const STATE_CLASS = { open: 'bg-success-lt text-success-emphasis', partial: 'bg-warning-lt text-warning-emphasis', closed: 'bg-danger-lt text-danger-emphasis' };

// One matrix cell: always shows the default policy (ACCEPT, REJECT, DROP) on the first line — with "(def)" when inherited
// from global `defaults.*` — plus any overriding rules ("except N rules") or unsaved forwarding change on the second line.
// Clicking any cell opens the unified Path Inspector drawer for that path.
function cell(c, ctx, pending, zoneByName, onHover) {
  if (!c) return h('td', { className: 'text-center text-secondary' }, '–');
  const isCrossZone = c.src !== ROUTER && c.dest !== ROUTER && c.src !== c.dest;
  const fromDef = isFromDefault(c.src, c.dest, zoneByName);
  const zName = isCrossZone ? null : (c.src === ROUTER ? c.dest : c.src);
  const zDir = isCrossZone ? null : (c.src === ROUTER ? 'Output' : c.dest === ROUTER ? 'Input' : 'Intra-zone forward');
  const sourceNote = isCrossZone
    ? t('Controlled by inter-zone forwarding (without one, uses global Forward policy)')
    : t('Controlled by zone "{zone}" {dir} policy', { zone: zName, dir: t(zDir) });
  const detail = [
    `${endLabel(c.src)} › ${endLabel(c.dest)}: ${c.policy}${fromDef ? ` (${t('global default')})` : ''}`,
    sourceNote,
    c.accepts.length ? `${t('Allowed by:')} ${c.accepts.join(', ')}` : null,
    c.blocks.length ? `${t('Blocked by:')} ${c.blocks.join(', ')}` : null,
  ].filter(Boolean);
  const changed = pending[`${c.src}>${c.dest}`];
  const exceptions = c.state === 'partial' ? c.accepts.length : c.state === 'open' ? c.blocks.length : 0;
  const sub = changed ? t({ added: 'forwarding added, not saved', removed: 'forwarding removed, not saved', edited: 'forwarding changed, not saved' }[changed])
    : exceptions ? tn('except {n} rule', 'except {n} rules', exceptions) : null;
  const clickable = Boolean(ctx?.inspectPath);
  const actionLabel = clickable ? t('Inspect or change {src} → {dest}', { src: endLabel(c.src), dest: endLabel(c.dest) }) : null;
  if (actionLabel) detail.push(`${t('Click:')} ${actionLabel}`);
  const closedCls = c.policy === 'DROP' ? 'bg-dark-lt text-body' : STATE_CLASS.closed;
  const cellCls = c.state === 'closed' ? closedCls : STATE_CLASS[c.state];
  const pathKey = `${c.src}>${c.dest}`;
  const td = h('td', { className: `fwm-cell fwm-${c.state} text-center ${cellCls}${clickable ? ' fwm-click cursor-pointer' : ''}${changed ? ' fwm-changed border border-2 border-warning' : ''}`, title: detail.join('\n') },
    h('div', { className: 'fw-bold' }, c.policy, fromDef ? h('span', { className: 'fw-normal opacity-75 ms-1' }, '(def)') : null),
    sub ? h('div', { className: 'small' }, sub) : null);
  td.setAttribute('data-fw-path', pathKey);
  if (onHover) {
    // The map sends a packet with the cell's verdict, starred like the map's own labels when rules override it.
    td.addEventListener('mouseenter', () => onHover(pathKey, c.policy, c.state === 'partial' ? `${c.policy}*` : c.policy));
    td.addEventListener('mouseleave', () => onHover(null));
  }
  if (clickable) {
    const act = () => ctx.inspectPath(c.src, c.dest);
    td.setAttribute('role', 'button');
    td.tabIndex = 0;
    td.setAttribute('aria-label', actionLabel);
    td.addEventListener('click', act);
    td.addEventListener('keydown', onActivate(act));
  }
  return td;
}

// A legend entry of the verdicts above the matrix: colored dot, bold verdict name, and muted normal-weight meaning.
const key = (color, verdict, text) => h('span', { className: `legend small${color ? ` legend-${color}` : ''}` },
  h('span', { className: 'legend-dot' }),
  h('span', { className: 'fw-semibold text-body' }, verdict),
  h('span', { className: 'fw-normal text-secondary' }, text));

// Inline editor for the focused zone's policies (Input, Output, Intra-zone forward) and inter-zone forwardings
// ("May forward to" / "May receive from"), placed directly between the Traffic map and the Matrix so every click
// updates both views live without opening a separate drawer.
function focusedZonePanel(fw, focus, ctx) {
  if (!focus) return null;
  const zone = (fw.zones ?? []).find(z => z.name === focus && z.enabled);
  if (!zone) return null;
  const others = (fw.zones ?? []).filter(z => z.enabled && z.name !== zone.name);
  const rawValues = zone.values ?? {};
  const canEdit = Boolean(ctx?.canEdit && zone.id != null);

  // One policy of the zone: Default (the global verdict `defVal`) or an explicit verdict.
  const policyControl = (field, title, hint, defVal) => h('div', { className: 'col-md-4' },
    h('label', { className: 'form-label mb-1' }, t(title)),
    verdictPicker({
      label: t(title), value: (rawValues[field] ?? '').toUpperCase(), disabled: !canEdit,
      defaultTitle: t('Use global default ({verdict})', { verdict: (defVal || 'DROP').toUpperCase() }),
      onPick: val => ctx.setZonePolicy(zone.id, field, val),
    }),
    h('div', { className: 'text-secondary small mt-1' }, t(hint)));

  // One direction of forwardings: a check box per other zone.
  const forwardChecks = (title, hint, isChecked, onToggle) => h('div', { className: 'col-md-6' },
    h('div', { className: 'form-label mb-1' }, t(title)),
    others.length
      ? h('div', { className: 'd-flex flex-wrap gap-3' }, others.map(o => {
        const checked = isChecked(o);
        return h('label', { className: 'form-check form-check-inline mb-0' },
          h('input', {
            type: 'checkbox', className: 'form-check-input', checked, disabled: !canEdit,
            onchange: () => onToggle(o),
          }),
          h('span', { className: 'form-check-label fw-medium' }, o.name));
      }))
      : h('div', { className: 'text-secondary small' }, t('No other enabled zones.')),
    h('div', { className: 'text-secondary small mt-1' }, t(hint)));

  return h('div', { className: 'card-body border-bottom vstack gap-3 fw-defaults' },
    h('div', { className: 'd-flex flex-wrap align-items-center justify-content-between gap-2' },
      h('div', {},
        h('span', { className: 'fw-semibold' }, t('Zone "{zone}" — policies & forwardings', { zone: zone.name })),
        zone.networks?.length ? h('span', { className: 'text-secondary small ms-2' }, mono(zone.networks.join(', '))) : null),
      canEdit && ctx.edit
        ? button('Open full zone settings', 'gear', () => ctx.edit('zones', zone.id), 'btn-outline-secondary')
        : null),
    h('div', { className: 'row g-3' },
      policyControl('input', 'Input policy', 'Traffic from this zone to the router itself.', fw.defaults?.input),
      policyControl('output', 'Output policy', 'Traffic from the router itself into this zone.', fw.defaults?.output),
      policyControl('forward', 'Intra-zone forward policy', 'Traffic between interfaces inside this same zone.', fw.defaults?.forward)),
    h('div', { className: 'row g-3' },
      forwardChecks('May forward to', 'Hosts in this zone may start connections to these zones.', o => zone.forwards.includes(o.name), o => ctx.toggleForwarding(zone.name, o.name)),
      forwardChecks('May receive from', 'Hosts in these zones may start connections to this zone.', o => o.forwards.includes(zone.name), o => ctx.toggleForwarding(o.name, zone.name))));
}

// Compact 1-row "Test a packet" simulator bar right between the diagram and matrix: evaluates the live ruleset client-side.
// While the pointer or the keyboard focus is on the bar, `onHighlight(pathKey, verdict)` shows that exact `From -> To`
// arrow in the diagram above, with the packet sent along it, and its cell in the matrix below.
function packetSimulator(fw, ends, onHighlight, onJump) {
  if (!ends.length) return null;
  if (!ends.includes(simState.src)) simState.src = ends.find(e => e !== ROUTER) ?? ends[0];
  if (!ends.includes(simState.dest)) simState.dest = ROUTER;
  const resultHost = h('span', { className: 'd-inline-flex align-items-center flex-wrap gap-2' });

  // The name of the matched rule or port forward, linking to its row when `onJump` can show it.
  const itemLink = (kind, res) => {
    const text = res.num ? `#${res.num} ${res.name}` : res.name;
    if (!onJump || !res.id) return h('strong', { className: 'text-body' }, text);
    return h('a', {
      href: `#fw-${kind}-${res.id}`, className: 'link-primary fw-semibold',
      title: t('Jump to {item}', { item: text }),
      onclick: e => { e.preventDefault(); onJump(kind, res.id); },
    }, text);
  };

  // The protocol being tested: the picked one, or the typed one with "Other…".
  const activeProto = () => (simState.proto === '__other__' ? simState.customProto.trim() : simState.proto);
  let hovering = false, focused = false, verdict = null;
  // Shows the tested path while the bar is pointed at or has the focus.
  const syncHighlight = () => { if (onHighlight && (hovering || focused)) onHighlight(`${simState.src}>${simState.dest}`, verdict); };
  // Simulates the packet and shows the verdict and what decided it.
  const renderResult = () => {
    const proto = activeProto();
    const res = simulatePacket(fw, { src: simState.src, dest: simState.dest, proto, port: protoHasPort(proto) ? simState.port : null });
    let reasonNode;
    if (res.source === 'redirect') {
      const target = [res.destIp, res.destPort].filter(Boolean).join(':') || 'DNAT';
      reasonNode = h('span', { className: 'text-secondary small' }, t('matched port forward'), ' ', itemLink('redirects', res), ` → ${target}`);
    } else if (res.source === 'rule') {
      reasonNode = h('span', { className: 'text-secondary small' }, t('matched traffic rule'), ' ', itemLink('rules', res));
    } else if (res.source === 'forwarding') {
      reasonNode = h('span', { className: 'text-secondary small' }, t('allowed by inter-zone forwarding {name}', { name: res.name }));
    } else if (res.source === 'zone') {
      reasonNode = h('span', { className: 'text-secondary small' }, t('governed by zone "{zone}" {dir} policy', { zone: res.name, dir: res.field }));
    } else {
      reasonNode = h('span', { className: 'text-secondary small' }, t('governed by global default ({name})', { name: res.name }));
    }
    resultHost.replaceChildren(badge(res.verdict, VERDICT_BADGE[res.verdict] ?? ''), reasonNode);
    verdict = res.verdict;
    syncHighlight();
  };

  // Offer common IP protocols plus any extra protocol referenced in the live rules/redirects, and a free-form "Other…".
  const seenNorm = new Set(BASE_PROTOS.map(p => normalizeProto(p.value)));
  const extraProtos = [];
  for (const item of [...(fw.rules ?? []), ...(fw.redirects ?? [])]) {
    for (const p of item.proto ?? []) {
      const s = String(p).trim().toLowerCase();
      if (!s || s === 'all' || s === 'any' || s === 'tcpudp') continue;
      const n = normalizeProto(s);
      if (!seenNorm.has(n)) { seenNorm.add(n); extraProtos.push({ value: s, label: s.toUpperCase() }); }
    }
  }
  const protoChoices = [...BASE_PROTOS, ...extraProtos, { value: '__other__', label: t('Other…') }];

  // The free-form protocol box shows only for "Other…", the port only for protocols that have ports.
  const syncInputs = () => {
    const isOther = simState.proto === '__other__';
    customProtoInput.hidden = !isOther;
    portInput.disabled = !protoHasPort(activeProto());
  };
  // The drop-down of the source or destination end (`key` of simState).
  const endSelect = (key, title) => {
    const sel = h('select', { className: 'form-select form-select-sm w-auto', ariaLabel: t(title), title: t(title), onchange: e => { simState[key] = e.target.value; renderResult(); } },
      ends.map(e => h('option', { value: e }, endLabel(e))));
    sel.value = simState[key];
    return sel;
  };
  const protoSel = h('select', { className: 'form-select form-select-sm w-auto', ariaLabel: t('Protocol'), title: t('Protocol'), onchange: e => { simState.proto = e.target.value; syncInputs(); renderResult(); } },
    protoChoices.map(p => h('option', { value: p.value }, p.label)));
  if (!protoChoices.some(p => p.value === simState.proto)) simState.proto = 'tcp';
  protoSel.value = simState.proto;
  const customProtoInput = h('input', {
    className: 'form-control form-control-sm', style: 'width: 7rem', type: 'text',
    placeholder: t('Proto / #'), ariaLabel: t('IP protocol name or number'), value: simState.customProto,
    oninput: e => { simState.customProto = e.target.value; syncInputs(); renderResult(); },
  });
  const portInput = h('input', {
    className: 'form-control form-control-sm', style: 'width: 5.5rem', type: 'text', inputMode: 'numeric',
    placeholder: t('Port'), ariaLabel: t('Destination port'), value: simState.port,
    oninput: e => { simState.port = e.target.value.trim(); renderResult(); },
  });
  syncInputs();
  renderResult();

  const bar = h('div', { className: 'card-body border-bottom py-2 d-flex flex-wrap align-items-center gap-2 fw-defaults' },
    h('span', { className: 'subheader mb-0 me-1' }, t('Test a packet')),
    h('span', { className: 'text-secondary small' }, t('From')), endSelect('src', 'Source'),
    h('span', { className: 'text-secondary small' }, t('To')), endSelect('dest', 'Destination'),
    protoSel, customProtoInput, portInput,
    h('span', { className: 'text-secondary mx-1' }, '→'),
    resultHost);
  if (onHighlight) {
    // Ends the highlight once neither the pointer nor the focus is on the bar.
    const release = () => { if (!hovering && !focused) onHighlight(null); };
    bar.addEventListener('mouseenter', () => { hovering = true; syncHighlight(); });
    bar.addEventListener('mouseleave', () => { hovering = false; release(); });
    bar.addEventListener('focusin', () => { if (!focused) { focused = true; syncHighlight(); } });
    bar.addEventListener('focusout', e => { if (!bar.contains(e.relatedTarget)) { focused = false; release(); } });
  }
  return bar;
}

// The unified "Who can reach whom" card: one header + formal verdict legend, then the interactive Router-in-the-Middle
// traffic map, optional inline focused-zone policies & forwardings, and the zone matrix table underneath. `ctx` (null: read only) carries the edit actions.
export function matrixCard(fw, ctx = null, { focus = null, onFocus = () => {} } = {}) {
  const m = buildMatrix(fw);
  const pending = fw.forwardPending ?? {};
  const zoneByName = new Map((fw.zones ?? []).map(z => [z.name, z]));
  let tableEl = null;
  // Outlines the matrix cell of a "src>dest" path (null clears it), when the diagram or the simulator points at it.
  const highlightCell = pathKey => {
    if (!tableEl) return;
    for (const td of tableEl.querySelectorAll('td[data-fw-path]')) {
      const on = Boolean(pathKey && td.getAttribute('data-fw-path') === pathKey);
      td.style.outline = on ? '2px solid var(--tblr-primary)' : '';
      td.style.outlineOffset = on ? '-2px' : '';
    }
  };
  const map = trafficMap(fw, {
    focus, onFocus,
    onInspect: ctx?.inspectPath ? (s, d) => ctx.inspectPath(s, d) : null,
    onEditZone: ctx?.canEdit && ctx.edit ? id => ctx.edit('zones', id) : null,
    onHover: highlightCell,
  });
  const headStyle = 'text-transform: none; font-size: inherit';
  // A column heading of the matrix.
  const head = end => h('th', { className: 'text-center fw-bold text-body', style: headStyle }, endHeading(end, zoneByName, ctx));
  tableEl = h('table', { className: 'table table-bordered table-vcenter fwm mb-0' },
    h('thead', {}, h('tr', {}, h('th', { className: 'fw-bold text-secondary', style: headStyle }, t('from ↓  to →')), m.ends.map(head))),
    h('tbody', {}, m.rows.map(r => h('tr', {}, h('th', { className: 'fw-bold text-body' }, endHeading(r.src, zoneByName, ctx)), r.cells.map(c => cell(c, ctx, pending, zoneByName, (key, verdict, label) => map?.highlight(key, verdict, label)))))));
  const matrixHead = h('div', { className: 'card-body border-bottom py-2' },
    h('div', { className: 'subheader mb-0' }, t('Final verdict matrix')),
    h('div', { className: 'text-secondary small' }, t('Effective fw4 verdict for each path, combining specific rules, zone policies, inter-zone forwardings and global defaults.')));
  const matrixBody = h('div', { className: 'table-responsive' }, tableEl);
  const mapPane = map ? h('div', { className: 'card-body border-bottom py-2 overflow-auto', onclick: e => { if (e.target === e.currentTarget && focus) onFocus(null); } }, map.svg) : null;
  return h('div', { className: 'card' },
    cardHead({
      iconName: 'shield-check',
      title: 'Who can reach whom',
      subtitle: ctx?.inspectPath
        ? 'Click a zone to focus and edit its policies & forwardings inline, or click any arrow or cell to inspect matching rules.'
        : 'Default policy per zone pair. Click a zone to focus its traffic; hover a cell for the rules.',
      end: [ctx ? rollbackBadge(30) : null, map?.pills ?? null],
    }),
    h('div', { className: 'card-body border-bottom vstack gap-2' },
      h('div', { className: 'legend-list' },
        key('success', 'ACCEPT', t('allows packets')),
        key('danger', 'REJECT', t('refuses packets with a reply (TCP RST / ICMP unreachable)')),
        key('dark', 'DROP', t('silently discards packets with no reply')),
        key('warning', t('Amber'), t('default verdict overridden by specific rules'))),
      h('div', { className: 'text-secondary small' }, t('Lines: solid = zone policy or forwarding · dotted (def) = global defaults.* fallback · dashed (*) = overridden by specific rules.'))),
    packetSimulator(fw, m.ends, (key, verdict) => { map?.highlight(key, verdict); highlightCell(key); }, ctx?.jumpItem ? (k, id) => ctx.jumpItem(k, id) : null),
    map ? pinnedMap(mapPane, map, [matrixHead, matrixBody]) : null,
    focusedZonePanel(fw, focus, ctx),
    matrixHead,
    matrixBody);
}
