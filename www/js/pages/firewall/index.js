// Firewall page (route #firewall): the zones and what may flow between them, the traffic rules and port forwards, each with the live hit counters
// nftables keeps, and the editor of /etc/config/firewall (firewall4) behind them. The live state comes from
// `nft -j list ruleset` through the flab.firewall plugin and is rediscovered on every poll; the configuration is read with rpcd's `uci` object (it
// holds no secrets), so every section is known by its own name.
//
// The layout is Tabler's settings layout (core/sections.js) under the stat cards and the findings: who can reach whom (the zone matrix), the zones, the
// traffic rules, the port forwards and the global settings are listed on the left and the one picked is the panel on the right.
//
// Editing: a zone, a traffic rule or a port forward is added or edited in the side panel (itemdrawer.js; the zone's panel also holds its forwardings),
// opened by a click on its row or its cogwheel; rules and port forwards are enabled,
// disabled, moved and removed in their tables, and the global defaults are edited in their panel (a click on a matrix cell only inspects the path). All of it goes
// into a draft (the cards show the draft laid over the live state, see view.js) that the review in the bell saves: stage, apply with the rollback countdown,
// read the config back and check that nftables still has the ruleset loaded, confirm. The model is in edit.js (draft), validate.js, plan.js and
// view.js; this file wires them to the cards. A login that may not read or write the config, or a reply of the plugin that does not match the config,
// gets the read-only page.
import { statCard, statCards, emptyState, healthBanner, button, cardHead } from '../../core/ui.js';
import { h, sleep } from '../../core/dom.js';
import { can, optional, ubus } from '../../core/ubus.js';
import { pauseControl } from '../../core/controls.js';
import { fmtNum } from '../../core/format.js';
import { createEditor } from '../../core/editpage.js';
import { createSections } from '../../core/sections.js';
import { openDialog } from '../../core/modal.js';
import { note } from '../../core/forms.js';
import { uci } from '../../core/uci.js';
import { t, tn } from '../../core/i18n.js';
import { matrixCard } from './matrix.js';
import { openPathDrawer } from './pathdrawer.js';
import { zonesCard } from './zones.js';
import { rulesCard, redirectsCard, clearRuleFilter } from './rules.js';
import { defaultPoliciesCard, defaultsBody, defaultsHead } from './defaults.js';
import { customBody } from './custom.js';
import { openItemDrawer } from './itemdrawer.js';
import { findings, recordFirewall, packetsPerSec, fmtPps, wanZones } from './util.js';
import { CONFIG, adminNetworks, commitItem, draftFrom, findItem, moveItem, readFirewall, removeItem, removeZone, restoreItem, restoreZone, setForwardLinks, toggleForwarding, zoneName, live } from './edit.js';
import { lockoutWarnings, problems } from './validate.js';
import { changesOf, checkApplied, isDirty, notLoaded, plan } from './plan.js';
import { consistent, effectiveView } from './view.js';

// What has to survive the redraw on every poll besides the draft: the paused flag.
const state = { paused: false };

// The section on show, the focused zone in the diagram, the side panel that is open and the row it belongs to (`<kind>:<id>`).
const ui = { section: null, focusZone: null, drawer: null, active: null };
let shown = null;

// The section of the page that lists each kind of draft item.
const SECTION_OF = { zones: 'zones', forwardings: 'matrix', rules: 'rules', redirects: 'redirects' };

// Where the administrator is reaching the router from, to recognize the interface whose zone must not lose access: the host name of the address
// the page was opened with, and the port of the web interface.
const adminContext = data => ({
  host: location.hostname,
  port: Number(location.port) || (location.protocol === 'https:' ? 443 : 80),
  admin: adminNetworks(data, location.hostname),
});

// How long to wait for the firewall to load the new configuration after an apply, and how often to look.
const LOAD_WAIT_S = 12;

// Reads the config and the live state again after an apply, waiting while nftables still has the previous ruleset (the firewall reloads a moment
// after the configuration is committed).
async function readAfter() {
  const { base } = editor.state;
  let after = null;
  for (let attempt = 0; attempt < LOAD_WAIT_S; attempt++) {
    const [status, cfg] = await Promise.all([ubus('flab.firewall', 'status'), uci.get(CONFIG)]);
    after = readFirewall(status, cfg);
    if (!notLoaded(base, after)) break;
    await sleep(1000);
  }
  return after;
}

// Asks before a save that could cut the administrator off: lists the risks and resolves to true only when the user insists.
function confirmRisks(risks) {
  return new Promise(resolve => {
    let answer = false;
    const apply = button('Apply anyway', 'check2', () => { answer = true; shown.close(); }, 'btn-primary');
    const shown = openDialog({
      title: t('This change may cut you off'),
      subtitle: t('Review the warnings before the router applies it'),
      body: h('div', {}, h('p', {}, t('The change you are about to save may stop this page from reaching the router:')),
        h('ul', {}, risks.map(r => h('li', {}, r))),
        h('p', { className: 'text-secondary' }, t('If this page cannot confirm the change within 30 seconds the router puts the previous configuration back by itself. Cancel to go on editing.'))),
      footer: [button('Cancel', 'x-lg', () => shown.close()), apply],
      staticBackdrop: true,
      onClose: () => resolve(answer),
    });
  });
}

// The draft, the review in the bell, saving and discarding, shared with the other editing pages (core/editpage.js). The check after a save reads the
// config and the live state again (readAfter), and a change that could cut the administrator off is confirmed first.
const editor = createEditor({
  config: CONFIG,
  readAfter,
  model: { draftFrom, changesOf, isDirty, problems: (data, draft) => problems(data, draft, adminContext(data)), plan },
  verify: (base, draft, after) => checkApplied(base, draft, after),
  confirmSave: async (base, draft) => {
    const risks = lockoutWarnings(base, draft, adminContext(base));
    return risks.length ? confirmRisks(risks) : true;
  },
  // The Show button of an error or a change in the review: puts the section on show; an option of an item opens in its side panel. A key is
  // `<list>:<id>[:<option>]` (a new item's id is `new:N`), `<list>:order`, or `defaults:<option>`.
  jump: key => {
    const parts = key.split(':');
    const kind = parts[0];
    if (kind === 'defaults') {
      shown?.layout.jump(['input', 'output', 'forward'].includes(parts[1]) ? 'matrix' : 'defaults');
      shown?.ctx.inputs[key]?.focus?.();
      return;
    }
    shown?.layout.jump(SECTION_OF[kind] ?? 'matrix');
    const id = parts[1] === 'new' ? `new:${parts[2]}` : parts[1];
    const field = parts.slice(parts[1] === 'new' ? 3 : 2).join(':');
    if (field && id !== 'order' && ['zones', 'rules', 'redirects'].includes(kind) && shown?.ctx.canEdit) shown.ctx.edit(kind, id);
  },
});

// Flow-offloading mode from the firewall defaults: software flowtable, or hardware when it is also enabled.
const offloadLabel = fw => !fw.defaults.flow_offloading ? t('Off') : fw.defaults.flow_offloading_hw ? t('Hardware') : t('Software');

// Summary cards. "Turned away from outside" sums the packets that the reject/drop chains of Internet-facing
// zones (those with NAT) refused from the zone; conntrack turns amber above 80 % of the table limit.
function summary(fw) {
  const rules = fw.rules, on = rules.filter(r => r.enabled);
  const wan = wanZones(fw);
  const blocked = wan.reduce((sum, z) => sum + (z.blocked_from?.packets ?? 0), 0);
  const pps = wan.reduce((sum, z) => sum + (packetsPerSec(`zone/${z.name}/from`) ?? 0), 0);
  const { count, max } = fw.conntrack;
  const crowded = max && count / max > 0.8;
  return statCards(
    statCard('Zones', fw.zones.length, fw.zones.map(z => z.name).join(', ') || t('none'), { iconName: 'shield-check' }),
    statCard('Traffic rules', `${on.length} / ${rules.length}`, on.length === rules.length ? t('all enabled') : t('{n} disabled', { n: rules.length - on.length }), { iconName: 'list-ul' }),
    statCard('Port forwards', fw.redirects.filter(r => r.enabled).length, fw.redirects.length ? t('configured') : t('none configured'), { iconName: 'arrow-left-right' }),
    statCard('Turned away from outside', fmtNum(blocked), wan.length ? (fmtPps(pps) ?? t('packets rejected from the Internet')) : t('no zone faces the Internet'), { iconName: 'shield-lock' }),
    statCard('Connections', count != null ? fmtNum(count) : '–', max ? t('{pct} % of {max} tracked', { pct: Math.round(count / max * 100), max: fmtNum(max) }) : '', { iconName: 'activity', tone: crowded ? 'warning' : 'primary', valueClass: crowded ? 'text-warning' : '' }),
    statCard('Flow offloading', offloadLabel(fw), fw.flowtable ? tn('{n} device', '{n} devices', fw.flowtable.devices.length) : t('no flowtable loaded'), { iconName: 'speedometer2', tone: fw.defaults.flow_offloading ? 'success' : 'primary', valueClass: fw.defaults.flow_offloading ? 'text-success' : '' }));
}

// The sections listed on the left: what each holds, in a line.
function sectionItems(fw, withDefaults) {
  const on = fw.rules.filter(r => r.enabled).length;
  const items = [
    { id: 'zones', title: 'Zones', iconName: 'shield-check', blurb: fw.zones.map(z => z.name).join(', ') || t('none'), group: 'Zones' },
    { id: 'matrix', title: 'Who can reach whom', iconName: 'grid-3x3-gap', blurb: tn('{n} zone and the router', '{n} zones and the router', fw.zones.length), group: 'Zones' },
    { id: 'rules', title: 'Traffic rules', iconName: 'list-ul', blurb: tn('{on} of {n} rule enabled', '{on} of {n} rules enabled', fw.rules.length, { on }), group: 'Traffic' },
    { id: 'redirects', title: 'Port forwards and NAT', iconName: 'arrow-left-right', blurb: t('{n} configured', { n: fw.redirects.length }), group: 'Traffic' },
  ];
  if (withDefaults) items.push({ id: 'defaults', title: 'Global settings', iconName: 'gear', blurb: `input ${fw.defaults.input.toLowerCase()} · forward ${fw.defaults.forward.toLowerCase()}`, group: 'Settings' });
  return items;
}

// The actions of the editing controls on the draft. Each changes the draft, forgets the outcome of the last save and redraws the page.
function actionsFor(canEdit) {
  const { draft } = editor.state;
  // Redraws after a change to the draft.
  const changed = () => { editor.state.message = null; editor.redraw(); };
  // The row a side panel belongs to, to mark it while the panel is open.
  const rowOf = mark => (mark ? document.getElementById(`fw-${mark.replace(':', '-')}`) : null);
  return {
    canEdit,
    active: ui.active,
    // Opens the side panel of a zone, rule or port forward (id null: a new one).
    edit(kind, id) {
      if (id != null) {
        const item = findItem(editor.state.draft, kind, id);
        if (!item || item.removed) return;
      }
      const mark = id == null ? null : `${kind}:${id}`;
      ui.drawer = openItemDrawer({
        key: kind, id, data: editor.state.base, getDraft: () => editor.state.draft,
        onSave: (values, links) => {
          const at = commitItem(editor.state.draft, kind, id, values);
          // A zone's forwardings are edited in its panel: they follow the boxes ticked there.
          if (kind === 'zones') {
            const name = zoneName(findItem(editor.state.draft, 'zones', at));
            setForwardLinks(editor.state.draft, name, links, live(editor.state.draft.zones).map(zoneName).filter(n => n && n !== name));
          }
          ui.section = SECTION_OF[kind];
          changed();
        },
        onClose: () => {
          rowOf(mark)?.classList.remove('table-active');
          ui.drawer = null;
          ui.active = null;
        },
      });
      ui.active = mark;
      rowOf(mark)?.classList.add('table-active');
    },
    // Marks an item for removal (a zone takes the forwardings that name it along).
    remove(kind, id) { if (kind === 'zones') removeZone(draft, id); else removeItem(draft, kind, id); changed(); },
    // Takes an item back from removal.
    restore(kind, id) { if (kind === 'zones') restoreZone(draft, id); else restoreItem(draft, kind, id); changed(); },
    // Moves a rule or port forward one place up (-1) or down (1).
    move(kind, id, delta) { moveItem(draft, kind, id, delta); changed(); },
    // Enables or disables an item.
    setEnabled(kind, id, on) { findItem(draft, kind, id).values.enabled = on; changed(); },
    // Switches the forwarding from one zone to another.
    toggleForwarding(src, dest) { toggleForwarding(draft, src, dest); changed(); },
    // Sets a zone's own input / output / forward policy ('' falls back to global defaults).
    setZonePolicy(id, field, verdict) {
      const item = findItem(draft, 'zones', id);
      if (!item || item.removed) return;
      item.values[field] = verdict;
      changed();
    },
    // Opens the unified Path Inspector drawer for any src -> dest path from the diagram or matrix.
    inspectPath(src, dest) {
      ui.drawer = openPathDrawer({
        src, dest,
        getFw: () => effectiveView(editor.state.base, editor.state.draft),
        ctx: this,
        onClose: () => { ui.drawer = null; },
      });
    },
    // Switches to the rules or port-forwards section, scrolls to the matched row, and briefly highlights it.
    // layout.jump() pushes a backnav history entry so browser Back returns to the previous section (e.g. the diagram).
    jumpItem(kind, id) {
      const target = SECTION_OF[kind] ?? kind;
      if (kind === 'rules' && clearRuleFilter()) editor.redraw();
      shown?.layout.jump(target);
      requestAnimationFrame(() => {
        const row = id ? document.getElementById(`fw-${kind}-${id}`) : null;
        if (!row) return;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.add('table-primary');
        setTimeout(() => row.classList.remove('table-primary'), 2200);
      });
    },
  };
}

// The sections of the page for the firewall `fw`: `ctx` carries the edit actions (null: read only), `defaults` the controls of the global settings,
// `custom` the custom nftables files (undefined when they cannot be read).
function sectionsOf(fw, ctx, defaults, custom) {
  const items = sectionItems(fw, Boolean(defaults));
  if (custom) items.push({ id: 'custom', title: 'Custom nftables files', iconName: 'journal-text', blurb: tn('{n} file', '{n} files', custom.length), group: 'Advanced' });
  const layout = createSections({ prefix: 'fw', label: t('Firewall sections'), items, current: ui.section, onPick: id => { ui.section = id; } });
  layout.panelOf('matrix',
    defaults ? defaultPoliciesCard(defaults) : null,
    matrixCard(fw, ctx, { focus: ui.focusZone, onFocus: z => { ui.focusZone = z; editor.redraw(); } }));
  layout.panelOf('zones', zonesCard(fw, ctx));
  layout.panelOf('rules', rulesCard(fw, ctx));
  layout.panelOf('redirects', redirectsCard(fw, ctx));
  if (defaults) layout.panel('defaults', defaultsHead(defaults.draft), defaultsBody(defaults));
  if (custom) layout.panel('custom', cardHead({ iconName: 'journal-text', title: 'Custom nftables files', subtitle: 'firewall4 includes these files in its table' }), customBody(custom));
  return layout;
}

// The read-only page: what the plugin reports, as before editing existed (a login that may not read the config, or a reply that does not match it).
function readOnlyView(fw, custom) {
  return [
    summary(fw),
    healthBanner(findings(fw), 'The firewall is running.'),
    sectionsOf(fw, null, null, custom).build(),
  ];
}

// Page object registered in pages/index.js (contract documented there).
export default {
  interval: 10000,
  // A redraw would take the focus from a control of the global settings, or rebuild the page under an open side panel.
  isPaused: () => state.paused || Boolean(ui.drawer?.isOpen()) || editor.paused('.fw-defaults'),

  // Counters are fed to the rate tracker before rendering so hit rates are live. The config is read when the login may (null otherwise).
  load: async () => {
    const [fw, cfg, custom] = await Promise.all([ubus('flab.firewall', 'status'), can('uci', 'get') ? optional(uci.get(CONFIG)) : null,
      can('flab.firewall', 'custom') ? optional(ubus('flab.firewall', 'custom')) : null]);
    recordFirewall(fw);
    const data = await editor.withStaged(readFirewall(fw, cfg));
    data.custom = custom?.files;
    return data;
  },

  controls({ reload }) {
    return { nodes: [pauseControl(state), editor.attach(reload)] };
  },

  // When there is no firewall configuration at all, only the findings and an explanation are shown.
  view(data, rerender) {
    const status = data.status;
    if (!status.zones.length && !status.running) return [healthBanner(findings(status), ''), emptyState(t('No firewall configuration was found.'))];
    if (!data.editable || !consistent(data)) return readOnlyView(status, data.custom);

    const canEdit = editor.begin(data, rerender);
    const fw = effectiveView(data, editor.state.draft);
    const ctx = actionsFor(canEdit);
    const inputs = {};
    let layout = null;
    // Called after every edit of the global settings, and after the page is built: marks the controls that hold an error and the sections that hold
    // one (an item's errors are found in the draft, as its controls are in the side panel), and refreshes the review.
    const sync = () => {
      editor.markErrors(inputs, canEdit);
      layout.markErrors();
      const errors = problems(data, editor.state.draft, adminContext(data)).errors;
      for (const [kind, id] of Object.entries(SECTION_OF)) layout.setError(id, errors.some(e => e.key.startsWith(`${kind}:`)) || layout.panels[id].querySelector('.is-invalid') != null);
    };
    const defaults = {
      draft: editor.state.draft, canEdit, inputs,
      touched: () => { editor.state.message = null; sync(); },
      redraw: () => editor.redraw(),
    };
    layout = sectionsOf(fw, ctx, defaults, data.custom);
    shown = { layout, ctx: { ...ctx, inputs } };

    const page = [
      summary(fw),
      ...editor.notes(data),
      status.running ? null : note('warn', t('The firewall is not loaded, so changes saved here are applied to the configuration but cannot be checked against the ruleset.')),
      healthBanner(findings(fw), 'The firewall is running.'),
      layout.build(),
    ];
    sync();
    return page.filter(Boolean);
  },
};
