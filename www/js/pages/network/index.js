// The Ethernet ports page (route #network): the physical ports as hardware, to read and to change: stat cards, then a drawing of the front panel and a table with a row per port (link with its negotiation,
// traffic graph, errors, bridge and VLAN devices, hardware, cable test) and, in a side panel opened by the row's cogwheel or a click on the row, the port's own settings
// (MTU, MAC address, link speed, flow control and the rest of the `device` section of /etc/config/network). The bridges, their VLAN tables and the layers built
// on the ports are on the Devices and Interfaces page. Data comes from the flab.network plugin; everything is rediscovered on every poll and counters are
// turned into rates in the browser (core/rates.js), so ports that appear, change or disappear are reflected without a reload. The port settings are edited through
// the editor the Devices and Interfaces board shares (interfaces/editor.js); its pending edits are in the bell.
import { statCard, statCards, healthBanner } from '../../core/ui.js';
import { fmtLine, fmtNum } from '../../core/format.js';
import { pauseControl } from '../../core/controls.js';
import { portsPanel, settingsFormOpen } from './ports.js';
import { hooks } from './cable.js';
import { traffic, portFindings, errorsOf, dropsOf, fmtSpeed } from './util.js';
import { editor, editContext, editNotes, loadNetworkEdit } from '../interfaces/editor.js';
import { t, tn } from '../../core/i18n.js';

// The paused flag lives at module level so it survives the redraw on every poll.
const state = { paused: false };

// Stat cards, the totals no single row shows: ports linked, live throughput, errors and drops and the link speeds. Throughput sums the external ports only: a conduit (SoC MAC
// feeding a switch) carries the same frames as the switch ports and would be counted twice. The switch is described above the table and link changes in
// each port's Link column and in the findings.
function summary(net) {
  const external = net.ports.filter(p => p.role !== 'conduit');
  const up = external.filter(p => p.carrier).length;
  let rx = 0, tx = 0;
  for (const p of external) { const rate = traffic(p.name); rx += rate.rxNow ?? 0; tx += rate.txNow ?? 0; }
  const errors = net.ports.reduce((n, p) => n + errorsOf(p), 0);
  const drops = net.ports.reduce((n, p) => n + dropsOf(p), 0);
  // The speeds the linked ports negotiated, the fastest first, with how many ports run at each (a port that reports no speed is left out).
  const linked = external.filter(p => p.carrier && p.speed > 0);
  const speeds = [...linked.reduce((m, p) => m.set(p.speed, (m.get(p.speed) ?? 0) + 1), new Map())].sort((a, b) => b[0] - a[0]);

  return statCards(
    statCard(t('Ports linked'), `${up} / ${external.length}`, t('{switch} switch · {nic} adapter', { switch: external.filter(p => p.role === 'switch').length, nic: external.filter(p => p.role === 'nic').length }),
      { iconName: 'ethernet', tone: up ? 'success' : 'danger', valueClass: up ? 'text-success' : 'text-danger' }),
    statCard(t('Live throughput'), `↓ ${fmtLine(rx)}`, t('↑ {rate} · external ports', { rate: fmtLine(tx) }), { iconName: 'speedometer2' }),
    statCard(t('Errors & drops'), fmtNum(errors), tn('{n} drop', '{n} drops', drops, { n: fmtNum(drops) }), { iconName: 'exclamation-triangle', tone: errors ? 'warning' : 'success', valueClass: errors ? 'text-warning' : 'text-success' }),
    statCard(t('Link speed'), linked.length ? fmtSpeed(Math.max(...linked.map(p => p.speed))) : '–', linked.length ? speeds.map(([s, n]) => t('{n} at {speed}', { n, speed: fmtSpeed(s) })).join(' · ') : t('no port has a link'),
      { iconName: 'arrow-left-right', tone: linked.length ? 'primary' : 'secondary' }));
}

// Page object registered in pages/index.js (contract documented there).
export default {
  // The ports' rates are counted between polls, so the page is read often.
  interval: 3000,

  // The wired data and the editable network config (optional: a login that may not read it gets the page without the settings forms).
  load: loadNetworkEdit,

  // No polling while a settings form holds unsaved input or the focus.
  isPaused: () => state.paused || editor.paused('.ne-form'),

  controls({ reload }) {
    hooks.reload = reload;
    return { nodes: [pauseControl(state), editor.attach(reload)] };
  },

  // Stat cards, the findings banner (only when there is something to report), then the port table (which redraws via `rerender`).
  view(data, rerender) {
    const findings = portFindings(data.net);
    // The editing context (and with it the validation of the whole network config and the review banner) is made only while a settings form is open or edits
    // are pending: a page that only shows the ports raises no errors about a config nobody is editing.
    const available = Boolean(data.cfg?.available);
    const ctx = available && (settingsFormOpen() || editor.dirty()) ? editContext(data, rerender) : null;
    // Names of the ports the config holds a device section for (a section without a type: it settles the device's own options).
    const withSection = new Set((data.cfg?.devices ?? []).filter(d => !d.values?.type).map(d => String(d.values?.name ?? '').trim()));
    const page = [
      summary(data.net),
      ...(ctx ? editNotes(data) : []),
      ...(findings.length ? [healthBanner(findings, '')] : []),
      ...portsPanel(data.net, rerender, { available, ctx, has: name => withSection.has(name) }),
    ];
    // The settings forms registered their controls in ctx.inputs while the table was built; the errors are marked on them now.
    ctx?.sync();
    return page;
  },
};
