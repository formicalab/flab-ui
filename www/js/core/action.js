// How an action that changes what the router is doing (restart a service, cut a tunnel, disconnect a client) asks and reports,
// the same way on every page: a question, the progress and the outcome in one dialog (actionDialog), a question alone
// (confirmDialog), or, for an action that needs no question, the outcome in a corner of the window (toast). Editing the
// configuration is core/editpage.js.
//
// A result is { kind: 'ok' | 'bad' | 'info', text, output? (what the router's command printed) }.
import { h } from './dom.js';
import { alert, button, closeButton, spinner } from './ui.js';
import { openDialog } from './modal.js';
import { AuthError } from './ubus.js';
import { t } from './i18n.js';

const TONES = { ok: ['success', 'check-circle'], bad: ['danger', 'x-circle'], info: ['info', 'info-circle'] };

const outcome = (result, id, extra = null, className = '') => {
  const [kind, iconName] = TONES[result.kind] ?? TONES.info;
  return alert(kind, iconName, null, [result.text,
    result.output ? h('pre', { className: 'font-monospace small text-body bg-body-secondary rounded p-2 mt-2 mb-0 overflow-auto', style: 'max-height: 22rem' }, result.output) : null,
    extra], null, { className: `mb-0 ${className}`, id, role: 'status' });
};

// Shows `result` until it is dismissed or another page is opened; one with the same `id` replaces it.
export function toast(result, id) {
  let host = document.querySelector('.fl-toasts');
  if (!host) {
    host = h('div', { className: 'fl-toasts position-fixed bottom-0 end-0 p-3 vstack gap-2' });
    document.body.append(host);
  }
  if (id) document.getElementById(id)?.remove();
  const remove = () => { node.remove(); window.removeEventListener('hashchange', remove); };
  const node = outcome(result, id, closeButton(remove, 'Dismiss', { id: id ? `${id}-dismiss` : '' }), 'alert-dismissible shadow bg-surface');
  window.addEventListener('hashchange', remove);
  host.append(node);
}

// Asks before something happens: resolves to whether the user chose `confirm`. Every other way out (Cancel, Escape, the ×, a
// click outside unless `staticBackdrop`) is a no. `id` names the buttons (`<id>-go`, `<id>-cancel`).
export function confirmDialog({ title, subtitle, body, confirm, icon, cancel = 'Cancel', cancelIcon = 'x-lg', danger = false, staticBackdrop = true, id = 'ask' }) {
  return new Promise(resolve => {
    let answer = false;
    const dialog = openDialog({
      title, subtitle, body, staticBackdrop,
      footer: [
        button(cancel, cancelIcon, () => dialog.close(), 'btn-outline-secondary', { id: `${id}-cancel` }),
        button(confirm, icon, () => { answer = true; dialog.close(); }, danger ? 'btn-danger' : 'btn-primary', { id: `${id}-go` }),
      ],
      onClose: () => resolve(answer),
    });
  });
}

// Asks (`body`, with a `confirm` button), runs `run` (which resolves to a result) and shows the result, all in one dialog. A
// thrown error is the failure shown; an expired session goes to `onExpired`. `onDone` gets the result. `id` names the
// buttons (`<id>-go`, `<id>-cancel`, `<id>-outcome`, `<id>-close`).
export function actionDialog({ title, subtitle, body, confirm, icon, danger = false, id = 'act', run, onDone, onExpired = () => location.reload() }) {
  const cancel = button(t('Cancel'), 'x-lg', () => dialog.close(), 'btn-outline-secondary', { id: `${id}-cancel` });
  const go = button(confirm, icon, perform, danger ? 'btn-danger' : 'btn-primary', { id: `${id}-go` });
  const dialog = openDialog({ title, subtitle, body, footer: [cancel, go], staticBackdrop: true });

  async function perform() {
    go.disabled = true;
    cancel.disabled = true;
    dialog.setBody(h('p', { className: 'mb-0 d-flex align-items-center gap-2' }, spinner(t('Working')), title));
    let result;
    try { result = await run(); }
    catch (e) {
      if (e instanceof AuthError) { dialog.close(); return onExpired(); }
      result = { kind: 'bad', text: e.message };
    }
    dialog.setBody(outcome(result, `${id}-outcome`));
    dialog.setFooter(button(t('Close'), 'x-lg', () => dialog.close(), 'btn-outline-secondary', { id: `${id}-close` }));
    onDone?.(result);
  }
  return dialog;
}
