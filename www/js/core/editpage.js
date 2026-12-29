// The part configuration editors share: the draft of the form and the data
// it was made from, whether there are unsaved edits, the review banner, saving (stage, apply with the rollback
// countdown, read back, confirm), discarding edits or leftovers staged in the session, and the notes about a
// read-only login and about leftovers. The page keeps what is specific to it: its schema, its model, its controls.
//
// createEditor(spec) returns the editor; spec is
//   config      the uci config being edited, a list of them (a page that also writes a section of another config), or a
//               function that returns either (null: nothing to edit)
//   readBack    (cfg) => data       reads a fresh `uci get` reply into the page's data shape, for the check after a save
//   readAfter   optional async () => data    reads the data for that check some other way (a page that must not
//               load the whole config, for example because it holds secrets, reads just the sections it edits; a page
//               with several configs must give it, since readBack only sees the first)
//   model       { draftFrom(data), changesOf(base, draft), isDirty(base, draft), problems(base, draft), plan(base, draft) }
//   verify      (base, draft, after) => void    throws when the data read back does not hold what was saved
//   saveExtra   optional async (base, draft) => string|void    saves what uci does not hold (a text file), after the uci change was confirmed;
//               a returned string is shown as a warning instead of the success message
//   extraFirst  optional (base, draft) => boolean    true runs saveExtra before the uci change (which depends on what it writes);
//               a warning it returns then stops the save
//   afterSave   optional (base, draft) => boolean    true when the page took over the refresh (otherwise it reloads)
//   timeoutS    optional seconds of the rollback countdown for this page's changes (default: core/uci.js APPLY_TIMEOUT_S)
//   settleMs    optional milliseconds to wait after the apply before verifying (default: core/uci.js SETTLE_MS)
//   risks       optional (base, draft) => [text]    what can cut the admin's connection; a non-empty list is confirmed first, the same way on every page
//   jump        optional (key) => void    takes the user to what a change or an error of the review is about (the `key` of its entry); the review then has a Show button for it
import { AuthError, can } from './ubus.js';
import { button } from './ui.js';
import { h } from './dom.js';
import { openDialog } from './modal.js';
import { note, reviewBanner } from './forms.js';
import { stageOps } from './ops.js';
import { APPLY_TIMEOUT_S, applyChange, uci } from './uci.js';
import { t, tn } from './i18n.js';

// True while any editor is saving or discarding. Shared by all editors of the page, because the session has one staging area: two saves at once
// would apply each other's edits.
let editorBusy = false;

// The one question before a save that could cut the connection: resolves to whether to go on.
const confirmRisks = (risks, seconds) => new Promise(resolve => {
  let go = false;
  const apply = button(t('Apply the change'), 'check2', () => { go = true; dialog.close(); }, 'btn-primary');
  const dialog = openDialog({
    title: t('This change can cut your connection'),
    subtitle: tn('{n} risk', '{n} risks', risks.length),
    staticBackdrop: true,
    body: h('div', { className: 'vstack gap-3' },
      h('ul', { className: 'mb-0 ps-3' }, risks.map(r => h('li', { className: 'mb-2' }, r))),
      h('p', { className: 'text-secondary small mb-0' }, t('The router applies the change and this page checks that it can still reach it. If it cannot, or if you close the page, the router puts the previous configuration back by itself after {seconds} seconds. Keep a second way to reach the router while you do this.', { seconds }))),
    footer: [button(t('Cancel'), 'x-lg', () => dialog.close()), apply],
    onClose: () => resolve(go),
  });
});

// Creates the editor for one page; see the description of `spec` above.
export function createEditor(spec) {
  const { model } = spec;
  // The configs being edited, as a list: `spec.config` is a name, a list, or a function for a page whose config depends on
  // what it found (the DNS page edits /etc/config/unbound or /etc/config/dhcp, whichever resolver the router uses);
  // null means there is nothing to edit.
  const configNames = () => [].concat((typeof spec.config === 'function' ? spec.config() : spec.config) ?? []);
  let stagedHereConfigs = [];
  // What the form holds (`draft`) and the data it was made from (`base`), kept here so they survive the redraw on
  // every poll. `message` is the outcome of the last save or discard ({ kind: ok | bad | info, text }).
  const state = { base: null, draft: null, busy: false, message: null };
  // The page's redraw and reload callbacks, set when the shell builds the page, and the review banner, created
  // with the page's controls.
  let redraw = () => {};
  let reloadPage = () => {};
  let bar = null;

  // Whether the form has edits that are not saved yet.
  const dirty = () => Boolean(state.base && state.draft && model.isDirty(state.base, state.draft));

  // Acquire before opening a confirmation dialog, including across different page editors.
  async function exclusive(action) {
    if (editorBusy) return;
    editorBusy = state.busy = true;
    try { return await action(); }
    // The review is drawn again here: a page whose form is closed (the Ethernet ports page without its panel open) draws it only while it edits.
    finally { editorBusy = state.busy = false; redraw(); if (bar) renderBar(can('uci', 'set')); }
  }

  const resolveTimeout = () => (typeof spec.timeoutS === 'function' ? spec.timeoutS() : spec.timeoutS) ?? APPLY_TIMEOUT_S;

  // Updates the review banner from the draft.
  const renderBar = canEdit => {
    const ready = state.base && state.draft;
    const found = ready ? model.problems(state.base, state.draft) : { errors: [], warnings: [] };
    bar.render({
      changes: ready ? model.changesOf(state.base, state.draft) : [],
      errors: found.errors, warnings: found.warnings, message: state.message,
      busy: state.busy, canEdit: canEdit && !editorBusy, dirty: dirty(),
      seconds: resolveTimeout(),
      dismiss: () => { state.message = null; renderBar(canEdit); },
      jump: spec.jump,
    });
  };

  // Discards this page's staged configurations only, leaving other editors' changes untouched.
  async function discardStaged() {
    return exclusive(async () => {
      redraw();
      try {
        for (const config of (stagedHereConfigs.length ? stagedHereConfigs : configNames())) await uci.revert(config);
        state.message = { kind: 'ok', text: t("This page's staged changes were discarded; other configurations were left untouched.") };
      } catch (e) {
        if (e instanceof AuthError) return location.reload();
        state.message = { kind: 'bad', text: t('Staged changes could not all be discarded; check them before saving again. {message}', { message: e.message }) };
      }
      await reloadPage();
    });
  }

  // Forgets the edits and shows what the router has.
  async function discardEdits() {
    return exclusive(async () => {
      state.draft = null;
      state.message = null;
      redraw();
      await reloadPage();
    });
  }

  // Saves the form: stage, apply with the rollback countdown, read the config back to prove it was stored, then
  // confirm. Failures keep the edits in the form; recovery is best-effort if the router cannot be reached.
  async function save() {
    return exclusive(async () => {
      const { base, draft } = state;
      const announce = detail => globalThis.document?.dispatchEvent?.(new CustomEvent('flab:apply', { detail: { id: state, ...detail } }));
      let announced = false;
      redraw();
      try {
        const risks = spec.risks?.(base, draft) ?? [];
        if (risks.length && !(await confirmRisks(risks, resolveTimeout()))) return;
        const configs = configNames();
        const ops = model.plan(base, draft);
        // Shown in the bell, whatever page is open, until it ends.
        announce({ until: ops.length ? Date.now() + resolveTimeout() * 1000 : null });
        announced = true;
        state.message = { kind: 'info', text: t('Applying the change…') };
        redraw();
        const extraFirst = Boolean(spec.saveExtra && spec.extraFirst?.(base, draft));
        let warning = null;
        if (extraFirst) {
          warning = await spec.saveExtra(base, draft);
          if (warning) throw new Error(warning);
        }
        if (ops.length) {
          await applyChange(uci, configs,
            ed => stageOps(ed, ops),
            async () => spec.verify(base, draft, spec.readAfter ? await spec.readAfter() : spec.readBack(await uci.get(configs[0]))),
            { timeoutS: typeof spec.timeoutS === 'function' ? spec.timeoutS() : spec.timeoutS, settleMs: spec.settleMs });
        }
        if (!extraFirst && spec.saveExtra) warning = await spec.saveExtra(base, draft);
        state.message = warning
          ? { kind: 'warn', text: warning }
          : { kind: 'ok', text: t('Saved: the router applied the change and it was confirmed.') };
        state.draft = null;
      } catch (e) {
        // An expired session needs a new sign-in: reloading lets the shell show the sign-in screen.
        if (e instanceof AuthError) return location.reload();
        state.message = { kind: 'bad', text: e.message };
      }
      if (announced) announce({ done: true, result: state.message });
      if (!spec.afterSave?.(base, draft)) await reloadPage();
    });
  }

  return {
    state,
    dirty,
    renderBar,

    // Creates the review banner and remembers the shell's reload callback; call it from the page's `controls()`
    // and put the returned node among the command-bar controls.
    attach(reload) {
      reloadPage = reload;
      bar = reviewBanner({ onSave: save, onDiscard: discardEdits, seconds: resolveTimeout });
      // The bell tells editors apart by this, and counts a draft kept from an earlier visit at once.
      bar.node.editorKey = state;
      if (state.base && state.draft) renderBar(can('uci', 'set'));
      return bar.node;
    },

    // Starts a view: unsaved edits survive a refresh, otherwise the form restarts from what the router has. Returns
    // whether the controls may be used (the login may write and no save is running).
    begin(data, rerender) {
      redraw = rerender;
      if (!state.draft || (!state.busy && !dirty())) {
        state.base = data;
        state.draft = spec.model.draftFrom(data);
      }
      return can('uci', 'set') && !editorBusy;
    },

    // The page's own redraw, for controls that change the shape of the form (a list row added or removed).
    redraw: () => redraw(),

    // Adds how many changes are already staged in this session to the loaded data (applying would commit those too).
    async withStaged(data) {
      const configs = configNames();
      const changes = configs.length && can('uci', 'set') ? await uci.changes() : {};
      data.staged = Object.values(changes).reduce((n, list) => n + list.length, 0);
      stagedHereConfigs = configs.filter(name => (changes[name]?.length ?? 0) > 0);
      data.stagedHere = stagedHereConfigs.reduce((n, name) => n + changes[name].length, 0);
      return data;
    },

    // For the page's `isPaused`: no polling over unsaved edits, a save in progress or a focused control of the form.
    paused: selector => editorBusy || dirty() || Boolean(document.activeElement?.closest?.(selector)),

    // The notes above the form: a read-only login, and changes already staged in this session.
    notes: data => [
      can('uci', 'set') ? null : note('warn', t('This login is not allowed to change the configuration, so the settings are shown read-only.')),
      data.staged ? note('warn', t('{n} change(s) are already staged in this session; saving would apply them too and is blocked. Only this page\'s staged changes can be discarded here; resolve other configurations in their own editor.', { n: data.staged }),
        data.stagedHere ? button(t("Discard this page's staged changes"), 'x-lg', discardStaged) : null) : null,
    ],

    // Called after every edit to a control: forgets the outcome of the last save (it no longer describes the form),
    // then runs the page's own `sync`.
    touched: ctx => () => { state.message = null; ctx.sync(); },

    // Marks the controls that hold an error (`inputs` maps a control name to its element, or to the elements of a
    // list), calls `reveal(element)` for each so the page can unhide it, and refreshes the banner.
    markErrors(inputs, canEdit, reveal) {
      for (const el of Object.values(inputs).flat()) el?.classList.remove('is-invalid');
      for (const e of model.problems(state.base, state.draft).errors) {
        for (const key of [e.key, e.also]) {
          const el = key && inputs[key];
          const bad = Array.isArray(el) ? el[e.index] : el;
          bad?.classList.add('is-invalid');
          if (bad) reveal?.(bad);
        }
      }
      renderBar(canEdit);
    },
  };
}
