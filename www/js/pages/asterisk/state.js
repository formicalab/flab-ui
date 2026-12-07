// View state of the Asterisk page, kept here so every module can read it and so it survives the redraw on every poll. Also the
// one way to move between tabs: go(tab, patch) opens a tab with some state set (a context to show, a configuration line to jump to).
import { pushEntry } from '../../core/backnav.js';

export const state = {
  tab: 'overview', paused: false,
  // The section on show in each part of the page (see parts.sectioned): overview, browse (the Dialplan) and config, by key.
  sec: {},
  // Overview, Endpoints section: filter text, role filter ('all' | 'trunk' | 'phone').
  q: '', role: 'all',
  // Overview, Recent calls section: filter text and kind ('all' | 'in' | 'out' | 'internal' | 'missed').
  cq: '', ckind: 'all',
  // Dialplan: the selected context (or '@map', '@all', '@globals', '@tester', see dialplan.js), the extension to open and highlight and the step of it,
  // the extension filter text (refocus: the box takes the focus back after the redraw a keystroke causes), the context selected on the routing map,
  // and the number tester (where it dials from, the digits, the answers). `back` is set when an extension was opened from the All extensions list: Back returns to the list.
  back: null, ctx: null, ext: null, hl: null, dq: '', refocus: false, mapSel: null,
  test: { from: '', digits: '', local: undefined, server: null, asking: false },
  // Configuration files: the file shown, the line to jump to, the file filter.
  file: null, line: null, lineScrolled: false, hideEmpty: true,
  // Overview, PJSIP Logger section: whether capture is active, in-flight control state, and filters.
  historyOn: false, historyBusy: false, hfilter: '', hdir: 'all',
};

// Cached PJSIP history entries (num -> { num, at, dir, addr, message, raw }), updated incrementally across polls.
export const historyEntries = new Map();

// Packet numbers expanded inline in Compact view.
export const historyExpanded = new Set();

// Round-trip history of the contacts, filled on every PJSIP poll (see pjsipmodel.recordRtt).
export const rtt = new Map();

// Jitter history (ms) of the channels of the calls in progress, filled on every poll while the Overview shows the calls (see callsmodel.recordActive).
export const qos = new Map();

// The page's own operations, bound by index.js once the command bar exists.
const nav = { go: () => {}, rerender: () => {}, reload: () => {}, restore: () => {} };
export const bind = api => Object.assign(nav, api);
export const go = (tab, patch = {}) => nav.go(tab, patch);
export const rerender = () => nav.rerender();
export const reload = () => nav.reload();

// Runs apply, which moves to another tab or context (a link, a jump), and gives the move an entry of the browser's history, so Back returns to the view the user left.
export function visit(apply) {
  const before = { tab: state.tab, ctx: state.ctx, ext: state.ext, hl: state.hl, file: state.file, line: state.line, back: state.back, sec: { ...state.sec } };
  pushEntry(() => { Object.assign(state, before, { sec: { ...before.sec } }); nav.restore(); });
  apply();
}
