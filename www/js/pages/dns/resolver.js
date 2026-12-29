// DNS resolver tab: the state of the router's DNS resolver, Unbound or dnsmasq (or both), and its settings. It shows what
// the resolver is doing and how it is configured, and lets the user change the resolver's single-valued options (a yes/no
// option, a choice, a number, a name) and its zones: Unbound's `config zone` blocks (forward, stub and authoritative) or
// dnsmasq's `server` entries, added, edited and removed in a side panel. Lists of options are still read only.
//
// Top to bottom: summary cards, the findings banner, then Tabler's settings layout (core/sections.js): the sections are listed on the left and the one picked
// is the card on the right. The sections are the areas of the configuration, Zones (with the resolvers from the WAN) and Activity. Everything comes from one call, flab.dns
// status (rpcd/ucode/flab.dns.uc), every 10 s; the model (model.js, zones.js) is pure and unit-tested. Changes go through the
// editing machinery the System settings and DHCP pages use (core/editpage.js, core/uci.js): stage, apply with the rollback
// countdown, read the status back to prove the change was kept and the resolver still runs, confirm. What a change is, whether
// it is valid and which UCI operations write it are in edit.js and zones.js.
import { ubus, can, optional } from '../../core/ubus.js';
import { h, sleep } from '../../core/dom.js';
import { createEditor } from '../../core/editpage.js';
import { createSections } from '../../core/sections.js';
import { cardHead, emptyState, healthBanner, rollbackBadge, statCard, statCards } from '../../core/ui.js';
import { engineName, findings, subject, summary } from './model.js';
import { changesOf, checkApplied, draftFrom, engineRunning, isDirty, plan, problems, zonesReady } from './edit.js';
import { zonesBody } from './zonescard.js';
import { activityBody, configPanels, listeningCard } from './cards.js';
import { fileChanges, fileProblems, filesBody, filesDraft, filesEditable, saveFiles } from './files.js';
import { t } from '../../core/i18n.js';

// The view state that must survive the redraw on every poll: the zones' filter text, the section on show, which zones show all their domains, and the open side panel (`drawer`) and the zone it edits, if any.
const state = { fq: '', section: 'general', expanded: new Set(), drawer: null, editing: null };

// The page on screen (its controls and sections), for the review's Show buttons.
let shown = null;

// The icon of each summary card, in the order of summary().
const SUMMARY_ICONS = ['hdd-network', 'activity', 'lightning-charge-fill', 'clock', 'globe2', 'shield-check'];

// The config being edited (the resolver's own: unbound or dhcp), known once the status has been read.
let editing = null;

// Reads the status again after a change, giving a resolver that was running a few seconds to come back from its restart, and
// Unbound a few seconds to list the zones it was told to forward.
async function readAfter() {
  const { base, draft } = editor.state;
  const wasRunning = engineRunning(base);
  let after = await ubus('flab.dns', 'status');
  for (let i = 0; i < 8 && ((wasRunning && !engineRunning(after)) || !zonesReady(base, after, draft)); i++) {
    await sleep(1000);
    after = await ubus('flab.dns', 'status');
  }
  return after;
}

const editor = createEditor({
  config: () => editing,
  readAfter,
  // The uci options and zones (edit.js) and the user's Unbound files (files.js) share one draft and one review.
  model: {
    draftFrom: data => ({ ...draftFrom(data), files: filesDraft(data) }),
    changesOf: (data, draft) => [...changesOf(data, draft), ...fileChanges(data, draft)],
    isDirty: (data, draft) => isDirty(data, draft) || fileChanges(data, draft).length > 0,
    problems: (data, draft) => {
      const options = problems(data, draft), files = fileProblems(data, draft);
      return { errors: [...options.errors, ...files.errors], warnings: [...options.warnings, ...files.warnings] };
    },
    plan,
  },
  verify: (base, draft, after) => checkApplied(base, after, draft),
  saveExtra: saveFiles,
  // The Show button of an error or a change in the review: puts the section that holds the control on show (an error of a zone is in Zones).
  jump: key => {
    const el = [shown?.inputs[key]].flat()[0];
    const id = el?.closest('.dns-panel')?.id.replace('dns-panel-', '') ?? 'zones';
    shown?.layout.jump(id);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
});

// The resolver tab of the combined DNS page. dns/index.js owns the route, label, icon, refresh period and stylesheets, and
// calls load(), controls(), view() and isPaused() of this object (the page contract is documented in pages/index.js).
export default {
  // A redraw would take the focus away from the filter box or the zone's side panel, or throw away unsaved edits.
  isPaused: () => state.drawer != null || editor.paused('.dns-field, .dns-areas'),

  async load() {
    const data = await ubus('flab.dns', 'status');
    editing = data.config_section?.config ?? null;
    if (data.configured === 'unbound' && can('flab.dns', 'files')) data.files = (await optional(ubus('flab.dns', 'files')))?.files;
    return editor.withStaged(data);
  },

  controls: ({ reload }) => ({ nodes: [editor.attach(reload)] }),

  // The nodes of the page for one reply; `rerender` redraws from the cached reply (used by the editor).
  view(data, rerender) {
    const e = subject(data);
    const canEdit = editor.begin(data, rerender) && Boolean(data.config_section);
    const ctx = { canEdit, inputs: {} };
    const edit = { canEdit, draft: editor.state.draft, inputs: ctx.inputs, touched: editor.touched(ctx), redraw: () => editor.redraw() };
    // What the Zones panel needs: the data the draft was made from and the draft as they are when it asks (a refresh can replace
    // them), and a call that updates the review banner and redraws after a zone was added, changed or removed.
    const zonesEdit = { canEdit, getBase: () => editor.state.base, getDraft: () => editor.state.draft, changed: () => { edit.touched(); editor.redraw(); } };
    const okText = data.engine ? t('{name} is running and answering queries on port 53.', { name: engineName(data.engine) }) : t('Nothing to report.');
    const top = [
      ...editor.notes(data).filter(Boolean),
      statCards(...summary(data).map((card, i) => statCard(card.label, card.value, card.sub, {
        iconName: SUMMARY_ICONS[i] ?? 'info-circle', valueClass: card.cls,
        tone: card.cls === 'text-danger' ? 'danger' : card.cls === 'text-warning' ? 'warning' : 'primary',
      }))),
      healthBanner(findings(data), okText),
    ];
    // Without a resolver there is nothing to configure and no counters: only where the router listens.
    if (!e) return [...top, listeningCard(data), emptyState('No resolver is installed, so there are no counters to show.')];

    const areas = configPanels(data, edit);
    const zones = zonesBody(data, state, zonesEdit);
    const activity = activityBody(data);
    const items = [
      ...areas.map(a => ({ id: a.id, title: a.title, iconName: a.iconName, blurb: a.blurb, group: 'Settings' })),
      { id: 'zones', title: 'Zones', iconName: 'list-ul', blurb: zones.sub, group: 'Forwarding' },
      { id: 'activity', title: 'Activity', iconName: 'activity', blurb: activity.sub, group: 'Statistics' },
      ...(data.files ? [{ id: 'files', title: 'Files', iconName: 'journal-text', blurb: 'Your own Unbound files', group: 'Advanced' }] : []),
    ];
    const layout = createSections({ prefix: 'dns', label: 'DNS resolver sections', items, current: state.section, onPick: id => { state.section = id; } });
    for (const a of areas) layout.panel(a.id, cardHead({ iconName: a.iconName, title: a.title, subtitle: a.subtitle, end: [rollbackBadge(30), a.end] }), a.body);
    layout.panel('zones', cardHead({ iconName: 'list-ul', title: 'Zones', subtitle: zones.sub, end: rollbackBadge(30) }), zones.body);
    layout.panel('activity', cardHead({ iconName: 'activity', title: 'Activity', subtitle: activity.sub }), activity.body);
    if (data.files) {
      const filesEdit = filesEditable() ? {
        draft: editor.state.draft.files ?? {},
        saved: Object.fromEntries((editor.state.base.files ?? []).map(f => [f.name, f.text])),
        busy: editor.state.busy, inputs: ctx.inputs, touched: edit.touched, checked: () => ctx.sync(),
      } : null;
      layout.panel('files', cardHead({ iconName: 'journal-text', title: 'Files', subtitle: 'Your own Unbound files' }), filesBody(data.files, filesEdit));
    }
    ctx.sync = () => { editor.markErrors(ctx.inputs, canEdit); layout.markErrors(); };
    shown = { layout, inputs: ctx.inputs };
    const nodes = [...top, h('div', { className: 'dns-areas' }, layout.build())];
    ctx.sync();
    return nodes;
  },
};
