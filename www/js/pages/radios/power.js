// Stopping, starting and restarting a radio from the Wi-Fi radios page: a power menu in the header of the radio's card. It asks the flab.radio `power` method, which calls netifd
// (`network.wireless` down and up) on the running radio and changes no configuration, so a stopped radio comes back at the next boot or start. Stopping and restarting first ask
// for a confirmation that says what goes off the air; the card then shows the radio as stopping, starting or restarting until the status agrees (or 45 seconds pass).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { actionDialog, toast } from '../../core/action.js';
import { replyText } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';

// How long a radio may stay "in progress" without the status agreeing.
const GIVE_UP_MS = 45000;

// What is going on with each radio by name: { action, since, calling }. Module-level so it survives the redraw on every poll.
const busy = new Map();

// The page's reload function (a poll that reads the radios again), handed over by the page, and the timer that polls while something is in progress.
let reloadPage = () => {};
let timer = null;
// Sets that reload function.
export const bindPower = reload => { reloadPage = reload; };

// Whether the login may use the menu and the radio can be started: a radio that is disabled in the configuration is changed in its settings.
const hasPower = r => can('flab.radio', 'power') && r.enabled;

// The words for the state badge of a radio that is being acted on.
const DOING = { stop: 'stopping…', start: 'starting…', restart: 'restarting…' };
// The untranslated badge text of the radio called `name`, or null when nothing is in progress.
export const doingText = name => (busy.get(name)?.action ? DOING[busy.get(name).action] : null);

// Forgets the radios whose state now is the one asked for, and the ones that took too long; polls again while any is left. Called with the radios of every view.
export function settle(radios) {
  for (const [name, p] of [...busy]) {
    const r = radios.find(x => x.name === name);
    const done = !r || Date.now() - p.since > GIVE_UP_MS || (!p.calling && (p.action === 'stop' ? !r.up : r.up && !r.pending));
    if (done) busy.delete(name);
  }
  if (busy.size && !timer) {
    timer = setInterval(() => {
      for (const [name, p] of [...busy]) if (Date.now() - p.since > GIVE_UP_MS) busy.delete(name);
      if (busy.size) reloadPage(); else stopPower();
    }, 3000);
  }
  if (!busy.size) stopPower();
}

// Stops the polling (nothing is in progress any more, or the page was left).
export function stopPower() {
  clearInterval(timer);
  timer = null;
}

// Asks the plugin to do `action` on the radio, whose card shows it in progress; resolves to the outcome. `redraw` repaints the page.
async function send(r, action, redraw) {
  busy.set(r.name, { action, since: Date.now(), calling: true });
  redraw();
  let reply = null;
  try {
    reply = await ubus('flab.radio', 'power', { radio: r.name, action });
  } finally {
    if (reply?.ok) busy.set(r.name, { action, since: Date.now() });
    else busy.delete(r.name);
    reloadPage();
  }
  return reply?.ok
    ? { kind: 'ok', text: { stop: t('{name} is stopping.', { name: r.name }), start: t('{name} is starting.', { name: r.name }), restart: t('{name} is restarting.', { name: r.name }) }[action] }
    : { kind: 'bad', text: replyText(reply, t('The router refused.')) };
}

// The confirmation before a radio is stopped or restarted: what goes off the air, and that the configuration does not change.
function confirm(r, action, info, redraw) {
  const what = t('{networks} and {clients}', { networks: tn('{n} network', '{n} networks', info.networks), clients: tn('{n} client', '{n} clients', info.clients) });
  actionDialog({
    title: action === 'stop' ? t('Stop {name}?', { name: r.name }) : t('Restart {name}?', { name: r.name }),
    body: h('div', {},
      h('p', {}, action === 'stop'
        ? t('{name} stops transmitting. Its {what} go off the air: clients are disconnected until you start the radio again.', { name: r.name, what })
        : t('{name} stops and starts again, which takes about ten to twenty seconds. Its {what} are disconnected and then reconnect.', { name: r.name, what })),
      info.mlo?.length ? h('p', {}, t('The multi-link network {networks} also runs on other radios: its clients may be interrupted there too.', { networks: info.mlo.join(', ') })) : null,
      h('p', { className: 'text-secondary mb-0' }, action === 'stop'
        ? t('The configuration is not changed, so the radio also comes back at the next reboot. If you are connected to this router over Wi-Fi on this radio, you lose the connection.')
        : t('The configuration is not changed. If you are connected to this router over Wi-Fi on this radio, the connection drops for a moment.'))),
    confirm: action === 'stop' ? 'Stop the radio' : 'Restart the radio', icon: action === 'stop' ? 'power' : 'arrow-clockwise',
    run: () => send(r, action, redraw),
  });
}

// Starts a stopped radio, reporting in a corner.
function start(r, redraw) {
  send(r, 'start', redraw).then(o => toast(o, 'power-outcome'), e => (e instanceof AuthError ? location.reload() : toast({ kind: 'bad', text: e.message }, 'power-outcome')));
}

// The power menu of a radio's card: a Tabler dropdown with Restart and Stop (Start for a radio that is down). `info` is { networks, clients }; `redraw` repaints the page.
export function powerMenu(r, info, redraw) {
  if (!hasPower(r)) return null;
  const p = busy.get(r.name);
  const item = (label, iconName, action, run) => h('button', { type: 'button', className: 'dropdown-item', onclick: run ?? (() => confirm(r, action, info, redraw)) }, icon(iconName, 16, 'dropdown-item-icon me-2'), t(label));
  const items = r.up || r.pending
    ? [item('Restart', 'arrow-clockwise', 'restart'), item('Stop', 'power', 'stop')]
    : [item('Start', 'play-fill', 'start', () => start(r, redraw))];
  const toggle = h('button', { type: 'button', className: `btn btn-sm btn-icon ${p ? 'btn-outline-warning' : 'btn-outline-secondary'}`, disabled: Boolean(p), title: t('Stop, start or restart {name}', { name: r.name }), 'aria-label': t('Power menu of {name}', { name: r.name }) }, icon('power', 16));
  toggle.setAttribute('data-bs-toggle', 'dropdown');
  return h('div', { className: 'dropdown' }, toggle, h('div', { className: 'dropdown-menu dropdown-menu-end' }, items));
}
