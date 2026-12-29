// The Reload buttons in the page header, after the tab strip: Asterisk re-reads its configuration (flab.asterisk reload) after a confirmation. They are
// the only thing on this page that changes the PBX, and they run three fixed commands; calls in progress are not dropped.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { can, ubus } from '../../core/ubus.js';
import { mono } from '../../core/ui.js';
import { actionDialog } from '../../core/action.js';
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
  actionDialog({
    title: what === 'core' ? t('Reload the whole configuration') : t('Reload {what}', { what: t(r.label) }),
    body: h('div', {}, h('p', {}, t(r.text)), h('p', { className: 'mb-0 small text-secondary' }, t('It runs'), ' ', mono(`asterisk -rx "${r.command}"`), '.')),
    confirm: 'Reload',
    icon: 'arrow-clockwise',
    run: async () => {
      const reply = await ubus('flab.asterisk', 'reload', { what });
      return reply.ok
        ? { kind: 'ok', text: t('Done: Asterisk reloaded.'), output: reply.output }
        : { kind: 'bad', text: reply.error ? t(reply.error) : t('The reload failed.') };
    },
    onDone: () => reload(),
  });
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
