// Per-peer actions of the BGP tab: ask the peer for its routes again, announce ours again, restart the session, disable or enable the
// protocol. Each goes through flab.bgp action, which runs one fixed birdc command on one BGP protocol; every one asks first, and says
// what it will do to the session.

import { h } from '../../../core/dom.js';
import { icon } from '../../../core/icons.js';
import { can, ubus } from '../../../core/ubus.js';
import { mono, replyText } from '../../../core/ui.js';
import { actionDialog } from '../../../core/action.js';
import { t } from '../../../core/i18n.js';

// What the actions are called, their icon, whether they interrupt the session (they get a red button), what they do in words and what
// the peer's session needs for them to work.
const ACTIONS = {
  refresh_in: {
    label: 'Refresh in', icon: 'arrow-down', title: 'Ask the peer to send its routes again', danger: false, needs: 'established',
    text: ['BIRD asks the peer to send all its routes again (BGP route refresh) and applies the import filter to them afresh.', 'The session stays up and traffic is not interrupted.'],
  },
  refresh_out: {
    label: 'Refresh out', icon: 'arrow-up', title: 'Announce the routes to the peer again', danger: false, needs: 'established',
    text: ['BIRD announces to the peer again every route that its export filter allows.', 'The session stays up and traffic is not interrupted.'],
  },
  restart: {
    label: 'Restart', icon: 'arrow-clockwise', title: 'Close and reopen the session', danger: true, needs: 'enabled',
    text: ['BIRD closes the BGP session and opens it again. The routes learned from this peer are withdrawn until the session is Established again, and traffic that used them moves to the other paths (graceful restart may keep forwarding for a while).'],
  },
  disable: {
    label: 'Disable', icon: 'toggle-off', title: 'Shut the session down until it is enabled again', danger: true, needs: 'enabled',
    text: ['BIRD shuts the session down and keeps it down. Its routes are withdrawn and nothing is announced to the peer.', 'It stays disabled until you enable it again or BIRD restarts.'],
  },
  enable: {
    label: 'Enable', icon: 'toggle-on', title: 'Start the session again', danger: false, needs: 'disabled',
    text: ['BIRD starts the session again; it becomes Established when the peer answers.'],
  },
};

// Whether the protocol was disabled with `disable`: BIRD lists it as down and its session has no state.
const isDisabled = p => p.protocol_state === 'down';

// Asks, runs the action, shows BIRD's answer in the same dialog and refreshes the page behind it. `state` is the page state
// (its `reload` polls again).
function openActionDialog(p, action, state) {
  const a = ACTIONS[action];
  const body = h('div', {}, a.text.map(line => h('p', {}, t(line))),
    h('p', { className: 'text-secondary small' }, t('Peer'), ' ', mono(p.name), p.neighbor ? [' · ', mono(p.neighbor)] : null, p.neighbor_as != null ? ` · AS ${p.neighbor_as}` : ''));
  actionDialog({
    title: t('{action} {name}?', { action: t(a.label), name: p.name }), subtitle: p.description, body,
    confirm: t(a.label), icon: a.icon, danger: a.danger, id: 'bgp-act',
    // A session that ended meanwhile goes back to the sign-in screen through the refresh.
    onExpired: () => state.reload(),
    run: async () => {
      const reply = await ubus('flab.bgp', 'action', { name: p.name, action });
      return reply?.ok === true
        ? { kind: 'ok', text: t('{action}: done.', { action: t(a.label) }), output: reply.output }
        : { kind: 'bad', text: `${t('{action} failed.', { action: t(a.label) })} ${replyText(reply, t('No answer from the router.'))}`, output: reply?.output };
    },
    onDone: result => {
      state.reload();
      // A session needs a moment to close or open; poll again once more when it has.
      if (result.kind === 'ok' && (action === 'restart' || action === 'enable' || action === 'disable')) setTimeout(() => state.reload(), 2000);
    },
  });
}

// The button group in a peer card's header, or null when the login may not run actions. A refresh needs an Established session; a
// disabled protocol offers only Enable.
export function peerActions(p, state) {
  if (!can('flab.bgp', 'action')) return null;
  const disabled = isDisabled(p);
  const established = p.state === 'Established';
  const offered = Object.entries(ACTIONS).filter(([, a]) => a.needs === 'disabled' ? disabled : !disabled);
  return h('div', { className: 'btn-group btn-group-sm', role: 'group', ariaLabel: t('Actions for {name}', { name: p.name }) },
    offered.map(([key, a]) => h('button', {
      type: 'button', className: 'btn btn-outline-secondary', id: `bgp-${p.name}-${key}`,
      title: a.needs === 'established' && !established ? t('{title} (the session is not Established)', { title: t(a.title) }) : t(a.title),
      disabled: a.needs === 'established' && !established,
      onclick: () => openActionDialog(p, key, state),
    }, icon(a.icon, 14), ' ', t(a.label))));
}
