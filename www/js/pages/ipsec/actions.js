// Confirmed IPsec tunnel control actions (rekey IKE SA, rekey Child SA, initiate, terminate).
// Each calls `flab.ipsec action` (write-ACL-gated and serialized by flab.worker), shows the exact swanctl
// command before running, displays the output in the same dialog, and triggers a page refresh.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { alert, button, mono, spinner } from '../../core/ui.js';
import { openDialog } from '../../core/modal.js';

// The tunnel actions: button label and icon, tooltip, the swanctl command shown before running, and what it does.
const ACTIONS = {
  rekey_ike: {
    label: 'Rekey IKE', icon: 'arrow-clockwise', danger: false,
    title: 'Negotiate fresh Phase 1 (IKE SA) keys',
    cmd: target => `swanctl --rekey --ike ${target}`,
    text: ['strongSwan negotiates fresh Phase 1 (IKE SA) keys with the remote gateway. Existing tunnel traffic continues without interruption.'],
  },
  rekey_child: {
    label: 'Rekey', icon: 'arrow-clockwise', danger: false,
    title: 'Negotiate a fresh Phase 2 (Child SA) with new keys',
    cmd: target => `swanctl --rekey --child ${target}`,
    text: ['strongSwan negotiates a fresh Child SA (Phase 2) with new keys (and PFS when configured) before retiring the current SA. Traffic continues without interruption.'],
  },
  initiate: {
    label: 'Initiate', icon: 'play-fill', danger: false,
    title: 'Establish this tunnel with the remote gateway',
    cmd: target => `swanctl --initiate --child ${target} --timeout 15`,
    text: ['strongSwan initiates a new IKE/Child SA with the remote gateway.'],
  },
  terminate: {
    label: 'Terminate', icon: 'power', danger: true,
    title: 'Close this IKE SA and tear down its tunnels',
    cmd: target => `swanctl --terminate --ike ${target} --timeout 15`,
    text: ['strongSwan closes the IKE SA and tears down its Child SA tunnels. VPN traffic over this connection stops until initiated again or recovered automatically.'],
  },
};

// Confirms an action on `target` (showing the command), runs it, shows its output in the same dialog and reloads the page
// (twice after success: the SA takes a moment to change).
function openActionDialog(action, target, subtitle, onReload) {
  const a = ACTIONS[action];
  const body = h('div', {},
    a.text.map(line => h('p', {}, t(line))),
    h('p', { className: 'text-secondary small mb-0' }, t('Command:'), ' ', mono(a.cmd(target))));
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const go = button(a.label, a.icon, () => perform(), a.danger ? 'btn-danger' : 'btn-primary');
  const dialog = openDialog({ title: `${t(a.label)} ${target}?`, subtitle, body, footer: [cancel, go], staticBackdrop: true });

  async function perform() {
    go.disabled = true;
    cancel.disabled = true;
    dialog.setBody(h('p', { className: 'mb-0' }, spinner(t('Working')), ` ${t(a.label)} ${target}…`));
    let reply = null, error = null;
    try {
      reply = await ubus('flab.ipsec', 'action', { action, target });
    } catch (e) {
      if (e instanceof AuthError) { dialog.close(); onReload?.(); return; }
      error = e.message;
    }
    const ok = reply?.ok === true;
    dialog.setBody(alert(ok ? 'success' : 'danger', ok ? 'check-circle' : 'x-circle',
      ok ? t('{action}: done.', { action: t(a.label) }) : t('{action} failed.', { action: t(a.label) }),
      h('div', {},
        reply?.output ? h('pre', { className: 'font-monospace small text-body bg-body-secondary rounded p-2 mt-2 mb-0 overflow-auto', style: 'max-height: 22rem' }, reply.output) : null,
        !ok ? h('div', { className: 'mt-2' }, error ?? (reply?.error ? t(reply.error) : t('No answer from the router.'))) : null),
      null, { className: `cfg-check ${ok ? 'ok' : 'bad'} mb-0`, role: 'status' }));
    dialog.setFooter(button('Close', 'x-lg', () => dialog.close(), 'btn-outline-secondary'));
    onReload?.();
    if (ok) setTimeout(() => onReload?.(), 1500);
  }
}

// Connection-level action buttons for the header card (Rekey IKE + Terminate when up, Initiate when down).
export function ikeActions(conn, onReload) {
  if (!can('flab.ipsec', 'action') || conn.orphan) return [];
  const up = conn.state === 'ESTABLISHED';
  const firstChild = conn.children.find(c => !c.orphan);
  const sub = conn.ike ? `${conn.ike.local_host} ⇄ ${conn.ike.remote_host}` : (conn.config.remote_addrs[0] ?? '');
  if (up) {
    return [
      button(ACTIONS.rekey_ike.label, ACTIONS.rekey_ike.icon, () => openActionDialog('rekey_ike', conn.name, sub, onReload), 'btn-outline-secondary', { title: t(ACTIONS.rekey_ike.title) }),
      button(ACTIONS.terminate.label, ACTIONS.terminate.icon, () => openActionDialog('terminate', conn.name, sub, onReload), 'btn-outline-danger', { title: t(ACTIONS.terminate.title) }),
    ];
  }
  return firstChild
    ? [button(ACTIONS.initiate.label, ACTIONS.initiate.icon, () => openActionDialog('initiate', firstChild.name, sub, onReload), 'btn-outline-primary', { title: t(ACTIONS.initiate.title) })]
    : [];
}

// Per-tunnel action button for a Phase 2 card header (Rekey when installed, Initiate when down).
export function childAction(conn, child, onReload) {
  if (!can('flab.ipsec', 'action') || conn.orphan || child.orphan) return null;
  const action = child.sas.length ? 'rekey_child' : 'initiate';
  const a = ACTIONS[action];
  return button(a.label, a.icon, () => openActionDialog(action, child.name, conn.name, onReload), 'btn-outline-secondary', { title: t(a.title) });
}
