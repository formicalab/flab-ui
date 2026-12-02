// Dynamic DNS page (route #ddns): the ddns-scripts client that keeps a DNS name pointing at the router's changing public address.
// It shows what each service is doing right now (the address the router has, the one the provider has registered, when the last
// update was sent and the next check, and a verdict in words), lets you restart a service's updater or force an update, shows
// its log, and edits the config behind it: every option of each service (services can be added and removed) and the global
// settings (the option tables are in schema.js, taken from the OpenWrt documentation; validation, the change list and the UCI
// operations in model.js). The layout is Tabler's settings layout (core/sections.js): the services and the global settings are listed on the left and the one picked is
// the panel on the right; a service's options are edited in a side panel (servicedrawer.js), as the zones of the DNS resolver are.
//
// The config is read through the flab.ddns plugin, which leaves out the password or token: the browser never receives a secret,
// and the password field is write-only (empty keeps the stored value). Writes go through core/uci.js applyChange(): stage, apply
// with the rollback countdown, read the config back through the plugin, confirm. The controls and the review banner are shared
// with the other editing pages (core/forms.js, core/editpage.js). The page redraws on every poll, so polling is suspended while
// there is something to lose: unsaved edits, a focused control or a save.
import { h } from '../../core/dom.js';
import { optional, ubus } from '../../core/ubus.js';
import { button, statCard, statCards } from '../../core/ui.js';
import { createSections } from '../../core/sections.js';
import { note } from '../../core/forms.js';
import { createEditor } from '../../core/editpage.js';
import { fetchLog, globalBody, globalHead, openLogs, serviceBody, serviceHead, stateWords } from './cards.js';
import { openServiceDrawer } from './servicedrawer.js';
import { CONFIG, addService, ago, changesOf, checkApplied, draftFrom, isDirty, plan, problems, readDdns, serviceList, summarize } from './model.js';

// The draft, the review banner, saving and discarding, shared with the other editing pages (core/editpage.js). The check after
// a save reads the config through the plugin, which is also where the page gets its data.
const editor = createEditor({
  config: CONFIG,
  readAfter: async () => readDdns(await ubus('flab.ddns', 'status')),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(after, draft),
  // The Show button of an error or a change in the review: puts the section on show; a service's option opens in its side panel.
  jump: key => {
    const m = /^svc:([^:]+):/.exec(key);
    if (m) { shown?.layout.show(`svc-${m[1]}`); shown?.ctx.openSettings(m[1]); return; }
    shown?.layout.show('global');
    shown?.ctx.inputs[key]?.focus?.();
  },
});
const { state } = editor;

// What survives the redraw on every poll: the section on show, the side panel that is open, and the page on screen (for the review's Show buttons).
const ui = { section: null, drawer: null };
let shown = null;

// The shell's redraw and reload functions, handed over by controls().
const shell = { rerender: () => {}, reload: () => {} };

// Reads the status, the logs that are open, and how many changes are already staged in this session (applying would commit
// those too). A router without the plugin gives an empty page with a note.
async function load() {
  const status = await optional(ubus('flab.ddns', 'status'));
  if (!status) return { unavailable: true, ...readDdns(null), staged: 0 };
  const data = readDdns(status);
  await Promise.all(openLogs().map(name => optional(fetchLog(name))));
  return editor.withStaged(data);
}

//#region Pieces of the page

// The summary cards: whether the updater runs, how many services are up to date, and when the last update and the next check are.
function summary(data) {
  const s = summarize(data, data.generated);
  // "1 service" or "N services".
  const noun = n => `${n} service${n === 1 ? '' : 's'}`;
  return statCards(
    statCard('Updater', data.running ? 'Running' : 'Stopped', `${s.running} of ${noun(s.enabled)} enabled running · ${data.atBoot ? 'starts at boot' : 'does not start at boot'}`,
      { iconName: 'activity', tone: !data.running && s.enabled ? 'danger' : 'success', valueClass: !data.running && s.enabled ? 'text-danger' : '' }),
    statCard('Up to date', s.enabled ? `${s.upToDate} of ${s.enabled}` : '–', s.enabled ? (s.problems ? `${noun(s.problems)} with a problem` : 'the name points at the router') : 'no service is enabled',
      { iconName: 'check-circle', tone: s.problems ? 'danger' : 'success', valueClass: s.problems ? 'text-danger' : '' }),
    statCard('Last update', s.lastUpdate ? ago(s.lastUpdate, data.generated) : 'none', s.lastUpdateName ? `sent for ${s.lastUpdateName}` : 'no update sent since the updater started', { iconName: 'upload' }),
    statCard('Next check', s.nextCheck ? ago(s.nextCheck, data.generated) : '–', s.enabled ? `${noun(data.services.length)} configured` : `${noun(data.services.length)} configured, none enabled`, { iconName: 'clock' }));
}
//#endregion

// The Dynamic DNS tab of the combined DNS page: dns/index.js owns the route, label, icon, refresh period and stylesheets, and
// calls load(), controls(), view() and isPaused() of this object (the page contract is documented in pages/index.js).
export default {
  // A redraw would take the focus away from a control, or rebuild the side panel under the user's hands.
  isPaused: () => Boolean(ui.drawer?.isOpen()) || editor.paused('.ddns-form'),

  load,

  controls({ rerender, reload }) {
    shell.rerender = rerender;
    shell.reload = reload;
    return { nodes: [editor.attach(reload)] };
  },

  view(data, rerender) {
    shell.rerender = rerender;
    if (data.unavailable) return [note('bad', 'The Dynamic DNS plugin (flab.ddns) is not available on the router, so this page cannot show or change anything. Install or reinstall the flab-ui package and reload rpcd.')];
    if (!data.installed) return [note('bad', 'ddns-scripts is not installed on the router. Install it (apk add ddns-scripts, and ddns-scripts-services or a provider package) and reload this page.')];
    const canEdit = editor.begin(data, rerender);
    const ctx = { data, draft: state.draft, canEdit, now: data.generated, inputs: {}, rerender, reload: () => shell.reload(), redraw: () => editor.redraw(), touched: () => {}, sync: () => {}, openSettings: () => {} };
    ctx.touched = editor.touched(ctx);

    const list = serviceList(data, state.draft);
    const items = [
      ...list.map(s => ({ id: `svc-${s.id}`, title: s.name || 'New service', iconName: s.removed ? 'trash' : 'cloud', blurb: stateWords(s), group: 'Services' })),
      { id: 'global', title: 'Global settings', iconName: 'gear', blurb: data.running ? 'updater running' : 'updater not running', group: 'Updater' },
    ];
    const add = button('Add service', 'plus-lg', () => ctx.openSettings(null), 'btn-outline-primary w-100', { disabled: !canEdit, title: 'Add a service' });
    const layout = createSections({
      prefix: 'ddns', label: 'Dynamic DNS sections', items, current: ui.section, onPick: id => { ui.section = id; },
      footer: h('div', { className: 'vstack gap-2' }, add, h('span', { className: 'text-secondary small' }, 'One service updates one name at one provider, for IPv4 or for IPv6. To update both families, or several names, add a service for each.')),
    });

    // Opens the side panel for a service (null: a new one). Accepting it changes the draft: the options of a service, or a service added; a new one is shown
    // as soon as it exists.
    ctx.openSettings = id => {
      ui.drawer = openServiceDrawer({
        data, getDraft: () => state.draft, id, canEdit,
        onSave: ({ name, values }) => {
          if (id == null) ui.section = `svc-${addService(data, state.draft, { name, values })}`;
          else {
            state.draft.services[id] = values;
            const added = state.draft.added.find(a => a.id === id);
            if (added) added.name = name;
          }
          ctx.touched();
          ctx.redraw();
        },
        onClose: () => { ui.drawer = null; },
      });
    };

    for (const s of list) layout.panel(`svc-${s.id}`, serviceHead(ctx, s), serviceBody(ctx, s));
    layout.panel('global', globalHead(ctx), globalBody(ctx));

    // Called after every edit: marks the controls of the global settings that hold an error, and the sections that hold one (a service's errors are found in the
    // draft, as its controls are in the side panel), and refreshes the banner.
    ctx.sync = () => {
      editor.markErrors(ctx.inputs, canEdit);
      layout.markErrors();
      const errors = problems(data, state.draft).errors;
      for (const s of list) layout.setError(`svc-${s.id}`, errors.some(e => e.key.startsWith(`svc:${s.id}:`)));
    };
    shown = { layout, ctx };

    const page = [
      summary(data),
      ...editor.notes(data),
      !data.running && data.services.some(s => !['0', 'false', 'no', 'off'].includes(String(s.values.enabled ?? '0'))) ? note('bad', 'The ddns updater is not running although a service is enabled, so no address is being updated. Start it on the Services page, or save a change here to reload it.') : null,
      h('div', { className: 'ddns-form' }, layout.build()),
    ];
    ctx.sync();
    return page.filter(Boolean);
  },
};
