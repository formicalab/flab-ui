// The WPS push button of an access point on the Wi-Fi radios page. An access point that has `wps_pushbutton` set (WPA2-Personal only) gets a WPS button in its row of the
// networks table: it asks hostapd (the flab.radio `wps` method) to accept the WPS button of a device for two minutes, during which a device in range
// joins without the password, so it starts only after a confirmation that says so. While it is open the network's summary badges say for how long and the button cancels it.
import { h } from '../../core/dom.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { actionDialog, toast } from '../../core/action.js';
import { badge, button, replyText } from '../../core/ui.js';
import { t } from '../../core/i18n.js';

// How long hostapd keeps the push button open after it was started.
const WINDOW_MS = 120000;

// The button state of each access point by interface name: { until } while it is open. Module-level so it survives the redraw on every poll.
const open = new Map();

// Whether the access point `i` (an interface of the flab.radio status) has a push button to offer: a running access point with the option set, to a login that may use it.
const hasWps = i => i?.mode === 'ap' && i.up && i.ifname && i.features?.wps && can('flab.radio', 'wps');

// Asks hostapd to open or close the WPS push button of `i`; resolves to the outcome, keeping it for the row. `redraw`
// repaints the page.
async function send(i, action, redraw) {
  const r = await ubus('flab.radio', 'wps', { ifname: i.ifname, action });
  if (r?.ok) { if (action === 'start') open.set(i.ifname, { until: Date.now() + WINDOW_MS }); else open.delete(i.ifname); }
  redraw();
  return r?.ok
    ? { kind: 'ok', text: action === 'start' ? t('The WPS push button of {name} is open for two minutes.', { name: i.ssid ?? i.ifname }) : t('The WPS push button is closed.') }
    : { kind: 'bad', text: replyText(r, t('The router refused.')) };
}

// The confirmation before the button is opened: what it lets in.
function confirm(i, redraw) {
  actionDialog({
    title: t('WPS push button on {name}', { name: i.ssid ?? i.ifname }),
    body: h('div', {},
      h('p', {}, t('The access point accepts the WPS button of a device for two minutes. Press the WPS button of the device within that time and it joins {network} without the password.', { network: i.ssid ?? t('the network') })),
      h('p', { className: 'text-secondary' }, t('Any device in range that presses its WPS button during these two minutes joins, so open it only when you are ready to connect the device.'))),
    confirm: 'Open the WPS button', icon: 'key',
    run: () => send(i, 'start', redraw),
  });
}

// Closes an open button, reporting in a corner.
function cancel(i, redraw) {
  send(i, 'cancel', redraw).then(o => toast(o, 'wps-outcome'), e => (e instanceof AuthError ? location.reload() : toast({ kind: 'bad', text: e.message }, 'wps-outcome')));
}

// The remaining time of an open button as "1:52", or null when it is closed (or ran out).
function remaining(ifname) {
  const s = open.get(ifname);
  if (!s?.until) return null;
  const left = Math.round((s.until - Date.now()) / 1000);
  if (left <= 0) { open.delete(ifname); return null; }
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

// The controls of the access point `i`: the button (it starts the WPS button, or cancels it while it is open) for its table row, and the badge (the
// time left) for its summary. The button is null, and the badges empty, when `i` has no push button.
export function wpsControls(i, redraw) {
  if (!hasWps(i)) return { button: null, badges: [] };
  const left = remaining(i.ifname);
  const b = button(left ? 'Cancel WPS' : 'WPS', 'key', () => (left ? cancel(i, redraw) : confirm(i, redraw)), 'btn-outline-secondary wps-btn',
    { title: left ? 'Close the WPS push button' : 'Open the WPS push button for two minutes so a device can join by pressing its WPS button' });
  return { button: b, badges: left ? [badge(t('WPS open {time}', { time: left }), 'info', 'A device that presses its WPS button now joins without the password')] : [] };
}
