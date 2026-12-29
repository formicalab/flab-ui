// Restarting a port of the Ethernet ports view: the flab.network `port_restart` method takes it down and up again, which restarts its PHY and negotiates the link anew.
// Everything on the port is cut off meanwhile, so it only runs from a button, after a confirmation that says so.
import { h } from '../../core/dom.js';
import { can, ubus } from '../../core/ubus.js';
import { actionDialog } from '../../core/action.js';
import { button, replyText } from '../../core/ui.js';
import { hooks } from './cable.js';
import { t } from '../../core/i18n.js';

// Whether port `p` can be restarted: a netdev that is up, not the internal link to a switch, and a login that may.
export const canRestart = p => can('flab.network', 'port_restart') && p.up && p.role !== 'conduit' && p.type !== 'swconfig';

const confirm = p => actionDialog({
  title: t('Restart {port}?', { port: p.name }),
  body: h('p', { className: 'mb-0' }, t('The port is switched off for a few seconds and on again, and its link is negotiated anew. Everything that uses it is interrupted; if your connection to the router comes through {port}, this page stops answering until the link is back.', { port: p.name })),
  confirm: 'Restart port',
  icon: 'arrow-clockwise',
  run: async () => {
    const r = await ubus('flab.network', 'port_restart', { port: p.name });
    return r?.ok ? { kind: 'ok', text: t('{port} was restarted.', { port: p.name }) } : { kind: 'bad', text: replyText(r, t('The router refused.')) };
  },
  onDone: () => hooks.rerender(),
});

// The button that restarts port `p`, or null when it cannot be.
export const restartButton = p => (canRestart(p) ? button(t('Restart port'), 'arrow-clockwise', () => confirm(p), 'btn-outline-secondary restart-btn') : null);
