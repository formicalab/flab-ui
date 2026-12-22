// The Reload buttons in the page header, after the tab strip: Asterisk re-reads its configuration (flab.asterisk reload) after a confirmation. They are
// the only thing on this page that changes the PBX, and they run three fixed commands; calls in progress are not dropped.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { can, ubus } from '../../core/ubus.js';
import { button, mono, muted, spinner } from '../../core/ui.js';
import { openDialog } from '../../core/modal.js';
import { t } from '../../core/i18n.js';

// what -> the button, the command, and what the user is told before confirming.
const RELOADS = {
  core: { label: 'All', command: 'core reload', text: 'Asterisk re-reads all its configuration files: the dialplan, PJSIP, the logger and every module that supports a reload. Calls in progress go on.' },
  dialplan: { label: 'Dialplan', command: 'dialplan reload', text: 'Asterisk re-reads extensions.conf. Calls in progress keep the dialplan they started with; new calls use the new one.' },
  pjsip: { label: 'PJSIP', command: 'module reload res_pjsip.so', text: 'Asterisk re-reads pjsip.conf: endpoints, transports and registrations are rebuilt, so a registration with a provider is renewed.' },
};

// Asks, runs the reload, shows what Asterisk answered and then reads the page again.
function confirmReload(what, reload) {
  const r = RELOADS[what];
  const dialog = openDialog({
    title: what === 'core' ? t('Reload the whole configuration') : t('Reload {what}', { what: t(r.label) }),
    body: h('div', {}, h('p', {}, t(r.text)), h('p', { className: 'mb-0 small text-secondary' }, t('It runs'), ' ', mono(`asterisk -rx "${r.command}"`), '.')),
    footer: [],
  });
  const close = button('Close', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const run = button('Reload', 'arrow-clockwise', async () => {
    dialog.setBody(h('div', {}, spinner(t('Running {cmd}…', { cmd: r.command }))));
    dialog.setFooter(close);
    let reply;
    try {
      reply = await ubus('flab.asterisk', 'reload', { what });
    } catch (e) {
      reply = { ok: false, error: e.message };
    }
    dialog.setBody(reply.ok
      ? h('div', {}, h('p', { className: 'text-success mb-1' }, t('Done: Asterisk reloaded.')), reply.output ? h('pre', { className: 'small mb-0' }, reply.output) : muted('Asterisk returned no output.'))
      : h('div', { className: 'text-danger' }, reply.error ? t(reply.error) : t('The reload failed.')));
    reload();
  }, 'btn-primary');
  dialog.setFooter([button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary'), run]);
}

// The control for the command bar, or null when the login may not call `reload`. update(data) greys the buttons when Asterisk is not running.
export function reloadControl(reload) {
  if (!can('flab.asterisk', 'reload')) return null;
  const buttons = Object.entries(RELOADS).map(([what, r]) => h('button', { type: 'button', className: 'btn btn-outline-secondary', title: `${r.command}: ${t(r.text)}`, onclick: () => confirmReload(what, reload) }, t(r.label)));
  const node = h('div', { className: 'cmd-reload cmd-left d-flex align-items-center gap-2 ms-2' }, h('span', { className: 'text-secondary d-inline-flex align-items-center gap-1' }, icon('arrow-clockwise', 16), t('Reload:')), h('div', { className: 'btn-group', role: 'group', ariaLabel: t('Reload Asterisk') }, buttons));
  return {
    node,
    update: data => { for (const b of buttons) b.disabled = data?.s?.state !== 'running'; },
  };
}
