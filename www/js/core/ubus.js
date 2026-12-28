// ubus JSON-RPC transport over uhttpd's /ubus endpoint, plus session handling.
//
// Exports: ubus() (the one call every page makes), optional() and can() (for features a login or an install may lack), the error classes
// AuthError, AccessError and UnavailableError, and the session functions login, logout, clearSession, hasSession, sessionUser, sessionStatus,
// sessionNotice and reportSignin (the sign-in screen and the shell use those).
//
// Session state lives in sessionStorage, scoped to this tab (browser session restoration may preserve it). The ACLs
// granted at login are cached next to the session id; `can()` answers "may this login call that method?"
// without a round trip, so a page can disable controls the login is not allowed to use.

import { t } from './i18n.js';

const NULL_SID = '00000000000000000000000000000000';   // the anonymous session rpcd gives to unauthenticated calls
// Idle time after which rpcd ends a session (every call restarts the countdown).
export const SESSION_TIMEOUT_S = 900;
// Longest a session lasts from sign-in, however active it is: the shell signs out then and ends the session on the router. It is enforced by this page, so it
// bounds a browser left signed in; it cannot cut off a token that was copied (rpcd only has the idle timeout).
export const SESSION_MAX_AGE_S = 8 * 3600;
// How long before an end of the session the shell warns the user.
export const SESSION_WARNING_S = 60;

// Request deadlines. Every call has one, covering the response body and not only the headers, so a router that stops answering never leaves
// a page waiting. The short one is for native objects, and leaves time for verification and confirmation inside the 30 s (90 s for
// network changes) rollback window of uci.js.
export const REQUEST_TIMEOUT_MS = 5000;
// Flab workers have a 24s deadline; allow their result to arrive before rpcd's own 30s request timeout.
export const PLUGIN_REQUEST_TIMEOUT_MS = 27000;

let sid = globalThis.sessionStorage?.getItem('sid') ?? null;
// The cached ACLs; unreadable stored data counts as none (the next sign-in stores them again).
let acls = (() => {
  try { return JSON.parse(globalThis.sessionStorage?.getItem('acls') ?? '{}') ?? {}; } catch { return {}; }
})();

// Timing and identity of the session, kept next to the id: the signed-in user name, the idle timeout asked of rpcd,
// an optional absolute maximum age enforced here, when the session started and when the router last answered it (milliseconds since the epoch).
// Unreadable or missing data for a stored session counts as a session that was active just now, keeping SESSION_MAX_AGE_S enforced.
let meta = (() => {
  if (!sid) return null;
  try {
    const m = JSON.parse(globalThis.sessionStorage?.getItem('sessionMeta') ?? 'null');
    if (m && Number.isFinite(m.timeoutS) && (m.maxAgeS === null || Number.isFinite(m.maxAgeS)) && Number.isFinite(m.startedAt) && Number.isFinite(m.lastAt)) return m;
  } catch { /* fall through */ }
  const now = Date.now();
  return { user: null, timeoutS: SESSION_TIMEOUT_S, maxAgeS: SESSION_MAX_AGE_S, startedAt: now, lastAt: now };
})();
// Keeps the session's user and timing across a reload of the page.
const saveMeta = () => globalThis.sessionStorage?.setItem('sessionMeta', JSON.stringify(meta));

// Raised when the session is gone (expired or destroyed); the shell answers by showing the sign-in screen, so pages let it propagate.
export class AuthError extends Error {}

// An RPC target exists only when its ACL/object/method is installed. Optional page data may omit only this
// class of failure (see optional()); timeouts, transport errors and backend failures must remain visible.
export class UnavailableError extends Error {}

// The session is alive, but its ACL does not permit the requested call.
export class AccessError extends Error {}

// Whether a session id is stored; says nothing about whether the router still accepts it.
export const hasSession = () => Boolean(sid);

// The user name recorded at sign-in, or null when unknown or signed out.
export const sessionUser = () => (sid ? meta?.user ?? null : null);

// `code` is the JSON-RPC error code or the ubus status that showed the target is missing.
const unavailable = (message, code) => {
  const error = new UnavailableError(message);
  error.code = code;
  return error;
};

// One JSON-RPC `call` to ubus. Returns the method's result object; throws on a transport error, a JSON-RPC
// error (flagged `denied` for -32002, which is both "expired" and "not allowed") or a nonzero ubus status.
async function rpc(obj, method, args = {}, token = sid || NULL_SID, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(t('The router did not answer {call} within {seconds} seconds.', { call: `${obj}.${method}`, seconds: timeoutMs / 1000 })));
      controller.abort();
    }, timeoutMs);
  });
  try {
    // Include the response body in the deadline, not just receipt of the HTTP headers. Never retry a call:
    // an interrupted write may have succeeded on the router.
    return await Promise.race([deadline, (async () => {
      let res;
      try {
        res = await fetch('/ubus', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [token, obj, method, args] }),
          signal: controller.signal,
        });
      } catch {
        throw new Error(t('The router cannot be reached.'));
      }
      if (!res.ok) throw new Error(t('The router answered HTTP {status} to {call}.', { status: res.status, call: `${obj}.${method}` }));
      let j;
      try { j = await res.json(); } catch { throw new Error(t('The router sent an unreadable reply to {call}.', { call: `${obj}.${method}` })); }
      if (j?.error) {
        const message = j.error.message || t('The router rejected the ubus call.');
        // A missing object or method is an optional feature that is not installed; it is recognized by the JSON-RPC code or by the message text.
        if (j.error.code === -32601 || /not found|unknown (object|method)|method not found/i.test(message))
          throw unavailable(message, j.error.code);
        throw Object.assign(new Error(message), { denied: j.error.code === -32002 });
      }
      if (!Array.isArray(j?.result)) throw new Error(t('The router sent an unexpected reply to {call}.', { call: `${obj}.${method}` }));
      const [code, data] = j.result;
      // Any answer other than "permission denied" means rpcd accepted the session, which restarts its idle countdown.
      if (code !== 6 && sid && token === sid && meta) { meta.lastAt = Date.now(); saveMeta(); }
      if (code !== 0) {
        const detail = typeof data?.error === 'string' ? data.error : '';
        const summary = detail.length > 500 ? `${detail.slice(0, 499)}…` : detail;
        const error = `${t('{call} failed (ubus code {code})', { call: `${obj}.${method}`, code })}${summary ? `: ${summary}` : ''}`;
        // ubus 3 is METHOD_NOT_FOUND and 4 is NOT_FOUND. They represent an optional object/method that is
        // not installed, unlike NO_DATA, TIMEOUT or UNKNOWN_ERROR, which indicate a failing implementation.
        if (code === 3 || code === 4) throw unavailable(error, code);
        throw Object.assign(new Error(error), { denied: code === 6 });
      }
      return data;
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

// Calls a ubus method. Flab workers (`flab.*` objects) may need 27 s; native calls default to 5 s. A caller may set timeoutMs,
// capped at 27 s (always 5 s for uci calls: writes, apply, confirm and rollback must fit the rollback window, and a lost reply there is
// handled by uci.js, never by waiting longer). A -32002 reply means expiry or an ACL denial: rpcd answers the same for both, so
// session.access tells them apart (never retrying the original call, which may have had side effects).
export async function ubus(obj, method, args, { timeoutMs = obj.startsWith('flab.') ? PLUGIN_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('The request deadline must be a positive finite number of milliseconds.');
  const deadlineMs = Math.min(timeoutMs, obj === 'uci' ? REQUEST_TIMEOUT_MS : PLUGIN_REQUEST_TIMEOUT_MS);
  try {
    return await rpc(obj, method, args, undefined, deadlineMs);
  } catch (e) {
    if (!e.denied) throw e;
    try {
      await rpc('session', 'access', { scope: 'ubus', object: obj, function: method });
    } catch (probeError) {
      if (probeError.denied) throw new AuthError('Session expired');
      throw probeError;
    }
    throw new AccessError(t('Access denied by ACL: {call}', { call: `${obj}.${method}` }));
  }
}

// For an installed feature the page can do without: resolves to null only when an optional ACL, object or
// method is genuinely unavailable. Authentication, transport, protocol and backend failures remain visible.
export const optional = promise => promise.catch(e => {
  if (e instanceof AuthError) throw e;
  if (e instanceof AccessError || e instanceof UnavailableError) return null;
  throw e;
});

// Whether the signed-in login may call `obj.method`, from the ACLs rpcd returned at sign-in. "*" grants every
// method, and an object named "*" (root's ACL) every object.
export function can(obj, method) {
  const methods = [...(acls.ubus?.[obj] ?? []), ...(acls.ubus?.['*'] ?? [])];
  return methods.includes('*') || methods.includes(method);
}

// Signs in with the rpcd login, keeps the session id (and the granted ACLs) for this tab only. `timeoutS` is the
// idle time after which rpcd ends the session; `maxAgeS` (SESSION_MAX_AGE_S unless given; null for none) is an absolute limit that the shell enforces
// by signing out (rpcd itself would keep a session that stays active alive indefinitely).
export async function login(username, password, { timeoutS = SESSION_TIMEOUT_S, maxAgeS = SESSION_MAX_AGE_S } = {}) {
  const storage = globalThis.sessionStorage;
  if (!storage) throw new Error(t('Browser session storage is required to sign in.'));
  if (!Number.isFinite(timeoutS) || timeoutS <= 0) throw new Error('The session timeout must be a positive number of seconds.');
  if (maxAgeS !== null && (!Number.isFinite(maxAgeS) || maxAgeS <= 0)) throw new Error('The maximum session age must be a positive number of seconds.');
  const r = await rpc('session', 'login', { username, password, timeout: timeoutS }, NULL_SID);
  sid = r.ubus_rpc_session;
  acls = r.acls ?? {};
  const now = Date.now();
  meta = { user: String(username ?? '').trim() || null, timeoutS, maxAgeS, startedAt: now, lastAt: now };
  storage.setItem('sid', sid);
  storage.setItem('acls', JSON.stringify(acls));
  saveMeta();
}

// Tells the router a sign-in happened or was refused, so that its system log has it (flab.system signin and signin_failed; rpcd and uhttpd log neither). The report
// is the page's own, so it has no address and a client that talks to /ubus without this page is not in it. Never fails: the log is a courtesy, not part of signing in.
export async function reportSignin(user, ok) {
  try { await rpc('flab.system', ok ? 'signin' : 'signin_failed', { user: String(user ?? '') }, ok ? undefined : NULL_SID, 3000); } catch { /* not worth failing a sign-in for */ }
}

// Forgets the session locally (the router-side session simply times out).
export function clearSession() {
  sid = null;
  acls = {};
  meta = null;
  globalThis.sessionStorage?.removeItem('sid');
  globalThis.sessionStorage?.removeItem('acls');
  globalThis.sessionStorage?.removeItem('sessionMeta');
}

// How much of the session is left by this browser's reckoning, in whole seconds: `idleLeftS` until rpcd ends it for
// inactivity (any call restarts it) and `ageLeftS` until the maximum age (null when none is set). Null without a session.
export function sessionStatus(now = Date.now()) {
  if (!sid || !meta) return null;
  const left = (seconds, since) => Math.max(0, Math.floor(seconds - (now - since) / 1000));
  return {
    idleLeftS: left(meta.timeoutS, meta.lastAt),
    ageLeftS: meta.maxAgeS == null ? null : left(meta.maxAgeS, meta.startedAt),
  };
}

// What the user should be told about the session: null while there is time, { kind: 'age', seconds } when the maximum
// age is close or reached (no call can extend that), { kind: 'idle', seconds } when only inactivity would end it.
export function sessionNotice(status, warningS = SESSION_WARNING_S) {
  if (!status) return null;
  if (status.ageLeftS !== null && status.ageLeftS <= warningS) return { kind: 'age', seconds: status.ageLeftS };
  if (status.idleLeftS > 0 && status.idleLeftS <= warningS) return { kind: 'idle', seconds: status.idleLeftS };
  return null;
}

// Forgets the session locally right away, then destroys it on the router (repeating once if the first attempt fails;
// a "denied" reply means the session is already gone). Resolves to { destroyed, idleLeftS }: when `destroyed` is false
// the router could not be told and the session ends by itself after `idleLeftS` seconds of inactivity.
export async function logout() {
  const idleLeftS = sessionStatus()?.idleLeftS ?? 0;
  const token = sid;
  let destroyed = !token;
  clearSession();
  for (let attempt = 0; attempt < 2 && !destroyed; attempt++) {
    try {
      await rpc('session', 'destroy', {}, token);
      destroyed = true;
    } catch (e) {
      destroyed = Boolean(e.denied);
    }
  }
  return { destroyed, idleLeftS };
}
