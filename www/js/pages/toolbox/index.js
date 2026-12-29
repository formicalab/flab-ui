// Toolbox page (route #toolbox): diagnostic tools that run on the router and stream their output.
//
// The tools, in the order the page offers them (see diag.js): a connectivity check, ping, traceroute / MTR (traceroute with the network of
// each hop, or mtr), DNS (a lookup of one server, or of several to compare, or a trace from the root servers), a TLS certificate
// check, a packet capture, an iperf3 server and Wake-on-LAN. They run through flab.diag (rpcd/ucode/flab.diag.uc) as
// detached jobs that the page reads every half second.
// The form and the job live in the page state below, so they survive the page's own redraws and leaving the page.
import { pauseControl } from '../../core/controls.js';
import { diagView, loadDiag, newDiag, pauseDiag } from './diag.js';

// The page's state: the pause flag and the tool form and job (diag.js).
const state = {
  paused: false,
  diag: newDiag(),
  // Redraws from the cached data; set by the page on every view.
  rerender: () => {},
};

// Opens the Toolbox with `tool`, `host` and optional form fields filled in, starting the job immediately unless
// `options.autorun === false` (used by Routing, DHCP, Connected devices, WireGuard, IPsec, DNS/DDNS and Asterisk).
export function openTool(tool, host = '', options = {}) {
  const { autorun = true, ...fields } = options ?? {};
  const d = state.diag;
  Object.assign(d.form, { tool, host: host ?? '', wolOther: false, ...fields });
  if (d.saved) delete d.saved[tool === 'mtr' ? 'traceroute' : tool === 'trace' ? 'dns' : tool];
  d.job = null;
  d.formError = null;
  d.autorun = Boolean(autorun);
  location.hash = '#toolbox';
}

// A deep link from another page (pages/index.js openTool).
export const receive = ({ tool, host, options }) => openTool(tool, host, options);

// Page object registered in pages/index.js (contract documented there).
export default {
  // The tools the router has hardly ever change; the page only needs to read them again now and then.
  interval: 60000,
  // A redraw would take the focus away from the form being typed in.
  isPaused: () => state.paused || Boolean(document.activeElement?.closest?.('.rt-diag')),
  controls: () => ({ nodes: [pauseControl(state)] }),
  teardown: () => pauseDiag(state),

  load: loadDiag,

  view(data, rerender) {
    state.rerender = rerender;
    return diagView(data, state);
  },
};
