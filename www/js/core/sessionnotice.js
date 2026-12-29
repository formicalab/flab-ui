// The session notice: a fixed bar outside the page (so a redraw of the page does not touch it). A session that is only close to its idle limit
// offers "Stay signed in", which makes a cheap call; one that nears its maximum age cannot be extended, so the user is told to finish.
import { h } from './dom.js';
import { button } from './ui.js';
import { AuthError, sessionNotice, sessionStatus, ubus } from './ubus.js';
import { t } from './i18n.js';

// check() shows or hides the notice, and calls onMaxAge() for a session past its maximum age; onExpired() is called when staying signed in
// finds the session gone. hide() removes the notice.
export function createSessionNotice({ onExpired, onMaxAge }) {
  let notice = null;
  const hide = () => { notice?.remove(); notice = null; };
  const show = info => {
    const text = info.kind === 'age'
      ? t('This session reaches its maximum age in {seconds} s. Finish your work; you will have to sign in again.', { seconds: info.seconds })
      : t('You will be signed out in {seconds} s because of inactivity.', { seconds: info.seconds });
    if (!notice) {
      notice = h('div', { className: 'alert alert-warning position-fixed bottom-0 start-50 translate-middle-x z-3 mb-3 d-flex align-items-center gap-3 session-notice', style: 'max-width: calc(100vw - 2rem)', role: 'alert' });
      document.body.append(notice);
    }
    notice.replaceChildren(h('span', {}, text), info.kind === 'idle' ? button('Stay signed in', null, stayAlive, 'btn-warning') : null);
  };
  const check = () => {
    const status = sessionStatus();
    if (status?.ageLeftS === 0) { hide(); onMaxAge(); return; }
    const info = sessionNotice(status);
    if (info) show(info); else hide();
  };
  // Any call restarts rpcd's idle countdown.
  async function stayAlive() {
    try {
      await ubus('system', 'board');
    } catch (e) {
      if (e instanceof AuthError) return onExpired();
    }
    check();
  }
  return { check, hide };
}
