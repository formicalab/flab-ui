// Sign-in screen: Tabler's sign-in page (https://preview.tabler.io/sign-in.html) as a centered card, with only Tabler's classes.

import { h, byId } from './dom.js';
import { icon } from './icons.js';
import { login, reportSignin } from './ubus.js';
import { alert } from './ui.js';
import { t } from './i18n.js';

// The sign-in screen: builds the card, signs in on submit and calls `onSuccess`; a failed attempt
// shows the screen again with `message` (also used for "Session expired"); `name` is the user name to keep in the box, so a wrong password can be retyped at once.
export function showLogin(onSuccess, message, name = '') {
  const user = h('input', { className: 'form-control', id: 'signin-user', name: 'username', value: name, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, placeholder: t('User name'), required: true });
  const pass = h('input', { className: 'form-control', id: 'signin-password', name: 'password', type: 'password', autocomplete: 'new-password', placeholder: t('Password'), required: true });
  // Browsers ignore autocomplete=off on a password field, so it says new-password (nothing saved to fill in); the data attributes are the opt-outs of the common password managers.
  for (const input of [user, pass]) for (const a of ['data-lpignore', 'data-1p-ignore', 'data-bwignore', 'data-form-type']) input.setAttribute(a, a === 'data-form-type' ? 'other' : 'true');

  // Shows or hides the password, like the toggle of Tabler's own sign-in page. A button, and not a submit button, so the form has exactly one.
  const reveal = h('button', { type: 'button', className: 'link-secondary input-group-link border-0 bg-transparent p-0', title: t('Show password') }, icon('eye', 20));
  reveal.setAttribute('aria-label', t('Show password'));
  reveal.setAttribute('aria-pressed', 'false');
  reveal.onclick = () => {
    const show = pass.type === 'password';
    pass.type = show ? 'text' : 'password';
    reveal.replaceChildren(icon(show ? 'eye-slash' : 'eye', 20));
    reveal.title = show ? t('Hide password') : t('Show password');
    reveal.setAttribute('aria-label', reveal.title);
    reveal.setAttribute('aria-pressed', String(show));
    pass.focus();
  };

  const submit = h('button', { type: 'submit', className: 'btn btn-primary w-100' }, icon('lock', 18), t('Sign in'));
  const addon = name => h('span', { className: 'input-group-text justify-content-center px-3' }, icon(name, 20));
  const form = h('form', { className: 'login-form', noValidate: true, autocomplete: 'off' },
    message ? alert('danger', 'exclamation-triangle', null, message, null, { className: 'mb-3 login-error' }) : null,
    h('div', { className: 'mb-3' }, h('label', { className: 'form-label', htmlFor: 'signin-user' }, t('User name')),
      h('div', { className: 'input-group input-group-flat' }, addon('person'), user)),
    h('div', { className: 'mb-2' },
      h('label', { className: 'form-label', htmlFor: 'signin-password' }, t('Password')),
      h('div', { className: 'input-group input-group-flat' }, addon('key'), pass, h('span', { className: 'input-group-text justify-content-center px-3' }, reveal))),
    h('div', { className: 'form-footer' }, submit));
  form.onsubmit = async ev => {
    ev.preventDefault();
    submit.disabled = true;
    try {
      await login(user.value, pass.value);
      reportSignin(user.value, true);
      onSuccess();
    } catch (e) {
      if (e.denied) reportSignin(user.value, false);
      // A refused login is a ubus "permission denied"; anything else (router unreachable, no session storage) is reported as it is.
      showLogin(onSuccess, e.denied || !e.message ? t('Sign-in failed. Check the user name and password.') : e.message, user.value);
    }
  };

  byId('app').replaceChildren(h('main', { className: 'page page-center min-vh-100 bg-primary-lt', id: 'content' },
    h('div', { className: 'container container-tight py-4' },
      h('div', { className: 'card card-md shadow-lg' },
        h('div', { className: 'card-status-top bg-primary' }),
        h('div', { className: 'card-stamp' }, h('div', { className: 'card-stamp-icon bg-primary' }, icon('router', 48))),
        h('div', { className: 'card-body' },
          h('div', { className: 'd-flex flex-column align-items-center gap-3 mb-4' },
            h('span', { className: 'avatar avatar-xl rounded-circle bg-primary text-primary-fg' }, icon('router', 40)),
            h('span', { className: 'badge bg-primary-lt d-inline-flex align-items-center gap-1' }, icon('hdd-stack', 14), location.hostname || 'OpenWrt')),
          form),
        h('div', { className: 'card-footer text-center text-secondary d-flex align-items-center justify-content-center gap-2' },
          icon('shield-check', 16), t('Your session ends when you close this tab.'))))));
  (name ? pass : user).focus();
}
