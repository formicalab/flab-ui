// Configuration backup and restore for the System settings page.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { saveFile } from '../../core/download.js';
import { openDialog } from '../../core/modal.js';
import { can, ubus } from '../../core/ubus.js';
import { alert, button, cardHead, dismissAlert, muted, replyText, spinner } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { appLocale } from '../../core/format.js';

// Largest archive accepted, and the size of the pieces it is uploaded in (ubus messages are limited).
const MAX_BACKUP = 16 * 1024 * 1024;
const UPLOAD_CHUNK = 32768;

// Survives redraws of the page: the running step (its progress text, '' when idle), the last outcome and the checked upload.
const state = {
  busy: '',
  message: null,
  upload: null,
  // The progress line of the card on screen, updated in place while a transfer runs.
  status: null,
};

// Whether a step is running; the Settings page does not poll meanwhile.
export const busy = () => Boolean(state.busy);

// Deletes a transfer's temporary file on the router; failing only leaves it until the router reboots.
const cancelTransfer = id => ubus('flab.backup', 'cancel', { id }).catch(() => {});

// Shows a new progress text during a transfer. The progress line is edited in place because a redraw of the whole page
// (with its long time zone list) after every 32 KiB chunk would be wasteful.
function progress(rerender, text) {
  state.busy = text;
  if (state.status?.isConnected) state.status.textContent = text;
  else rerender();
}

// Base64 of a byte array, in pieces because String.fromCharCode() has an argument limit.
function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(text);
}

// The bytes of a base64 download chunk.
function decoded(data) {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

// Shows the outcome of a step ('ok' or 'error') under the cards.
function setMessage(rerender, kind, text) {
  state.message = { kind, text };
  rerender();
}

// Creates a backup on the router, downloads it in chunks and saves it in the browser.
async function download(rerender) {
  state.busy = t('Creating backup…');
  state.message = null;
  rerender();
  let backup = null;
  try {
    backup = await ubus('flab.backup', 'create', {});
    if (!backup?.ok) throw new Error(replyText(backup, t('The router could not create the backup.')));
    const parts = [];
    let from = 0;
    let part = null;
    do {
      progress(rerender, t('Downloading backup… {done} / {total} bytes', { done: from.toLocaleString(appLocale()), total: backup.size.toLocaleString(appLocale()) }));
      part = await ubus('flab.backup', 'download', { id: backup.id, from });
      if (!part?.ok) throw new Error(replyText(part, t('The backup download failed.')));
      if (!(part.length > 0) && !part.done) throw new Error(t('The backup download stopped making progress.'));
      const bytes = decoded(part.data);
      if (bytes.length !== part.length) throw new Error(t('The router sent a damaged backup chunk.'));
      parts.push(bytes);
      from += part.length;
    } while (!part.done);
    if (from !== backup.size) throw new Error(t('The downloaded backup is incomplete.'));
    saveFile(backup.name, parts, 'application/gzip');
    await cancelTransfer(backup.id);
    setMessage(rerender, 'ok', t('Downloaded {name}. Keep it encrypted or in protected storage; it can contain passwords and private keys.', { name: backup.name }));
  } catch (err) {
    setMessage(rerender, 'error', err.message);
    if (backup?.id) await cancelTransfer(backup.id);
  } finally {
    state.busy = '';
    rerender();
  }
}

// Uploads the chosen archive in chunks and has the router check it and list its files; nothing is restored yet.
async function chooseFile(file, rerender) {
  if (!file) return;
  if (!(file.size > 0) || file.size > MAX_BACKUP) {
    setMessage(rerender, 'error', t('Choose a nonempty OpenWrt backup no larger than {size} MiB.', { size: Math.floor(MAX_BACKUP / 1024 / 1024) }));
    return;
  }
  state.busy = t('Uploading and checking backup…');
  state.message = null;
  rerender();
  if (state.upload) {
    const old = state.upload;
    state.upload = null;
    await cancelTransfer(old.id);
  }
  let begun = null;
  try {
    begun = await ubus('flab.backup', 'begin', { size: file.size });
    if (!begun?.ok) throw new Error(replyText(begun, t('The router could not start the upload.')));
    let from = 0;
    while (from < file.size) {
      progress(rerender, t('Uploading backup… {pct}%', { pct: Math.round(from / file.size * 100) }));
      const end = Math.min(from + UPLOAD_CHUNK, file.size);
      const bytes = new Uint8Array(await file.slice(from, end).arrayBuffer());
      const reply = await ubus('flab.backup', 'upload', {
        id: begun.id,
        from,
        total: file.size,
        data: base64(bytes),
      });
      if (!reply?.ok) throw new Error(replyText(reply, t('The backup upload failed.')));
      if (reply.from !== end) throw new Error(t('The router reported an unexpected upload offset.'));
      from = end;
    }
    progress(rerender, t('Validating backup…'));
    const inspected = await ubus('flab.backup', 'inspect', { id: begun.id });
    if (!inspected?.ok || !Array.isArray(inspected.files)) throw new Error(replyText(inspected, t('The backup is invalid.')));
    state.upload = { id: begun.id, name: file.name, size: file.size, files: inspected.files, sensitive: inspected.sensitive ?? [] };
    setMessage(rerender, 'ok', t('Backup checked: {name}. Review the files below before restoring.', { name: file.name }));
  } catch (err) {
    setMessage(rerender, 'error', err.message);
    if (begun?.id) await cancelTransfer(begun.id);
  } finally {
    state.busy = '';
    rerender();
  }
}

// The files of the archive that replace credentials or run as root, which the user has to name in the confirmation (the router reports them).
const SENSITIVE_SHOWN = 12;
// Lists the first SENSITIVE_SHOWN of them and says how many more there are.
const sensitiveFiles = upload => h('pre', { className: 'small mb-0 overflow-auto border rounded bg-surface-secondary p-2', style: 'max-height: 10rem' },
  upload.sensitive.slice(0, SENSITIVE_SHOWN).join('\n') + (upload.sensitive.length > SENSITIVE_SHOWN ? `\n${t('… and {n} more', { n: upload.sensitive.length - SENSITIVE_SHOWN })}` : ''));

// Waits for the router to restart and reloads the page: every 3 s it asks whether the router answers, and it reloads on the
// first answer after one that did not come (or after two minutes, should the restart go unnoticed).
function awaitRestart(title, text) {
  let secs = 0, wentDown = false;
  const statusLine = h('div', { className: 'text-secondary small' }, t('Waiting for the router to restart…'));
  openDialog({
    title,
    body: h('div', { className: 'd-flex align-items-center gap-3' },
      spinner(title),
      h('div', {}, h('div', { className: 'fw-medium' }, text), statusLine)),
    footer: [],
    staticBackdrop: true,
  });
  const timer = setInterval(async () => {
    secs += 3;
    statusLine.textContent = t('Waiting for the router to respond ({secs} s)…', { secs });
    let up = false;
    try {
      // Any answer means uhttpd is back; the JSON header matches ubus.js, for proxies that require it.
      up = (await fetch('/ubus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"list","params":[]}', signal: AbortSignal.timeout(2500) })).ok;
    } catch { /* still restarting */ }
    wentDown ||= !up;
    if (up && (wentDown || secs >= 120)) { clearInterval(timer); location.reload(); }
  }, 3000);
}

// Asks before restoring the checked upload, naming the sensitive files it replaces, then restores and reboots.
function confirmRestore(rerender) {
  const upload = state.upload;
  if (!upload) return;
  let answered = false;
  const dlg = openDialog({
    title: t('Restore configuration backup?'),
    subtitle: upload.name,
    staticBackdrop: true,
    body: [
      h('p', {}, t('This replaces the router configuration with the selected OpenWrt backup and then reboots the router.')),
      upload.sensitive.length ? [
        h('p', { className: 'text-danger fw-semibold' }, tn('This backup replaces {n} system file that holds passwords and keys or runs as root:', 'This backup replaces {n} system files that hold passwords and keys or run as root:', upload.sensitive.length)),
        sensitiveFiles(upload),
        h('p', { className: 'mt-2' }, t('Restore it only if you made this backup or trust whoever did. Anyone who can change these files can take over the router.')),
      ] : null,
      h('p', {}, t('Keep a working backup and another way to reach the router. A full configuration restore has no automatic rollback if networking or credentials become unusable.')),
    ],
    footer: [
      button('Cancel', 'x-lg', () => dlg.close()),
      button('Restore and reboot', 'arrow-counterclockwise', async () => {
        if (answered) return;
        answered = true;
        state.busy = t('Restoring configuration…');
        dlg.close();
        rerender();
        try {
          const reply = await ubus('flab.backup', 'restore', { id: upload.id });
          if (!reply?.ok) throw new Error(replyText(reply, t('The restore was not scheduled.')));
          state.upload = null;
          state.busy = '';
          rerender();
          awaitRestart(t('Restoring and rebooting…'), t('Configuration restore accepted. The router restores the backup and reboots. If the backup changes the router\'s address, open the new one.'));
        } catch (err) {
          state.busy = '';
          setMessage(rerender, 'error', err.message);
        }
      }, 'btn-danger'),
    ],
  });
}

// The archive that was checked: its name and size, the system files it replaces (when any), and the files it holds (a scrolling list, not folded away), for the user to read before restoring.
function review(upload) {
  return h('div', { className: 'vstack gap-2' },
    h('div', { className: 'fw-semibold text-break' }, t('{name} · {files} files · {size} bytes', { name: upload.name, files: upload.files.length, size: upload.size.toLocaleString(appLocale()) })),
    upload.sensitive.length ? alert('danger', 'shield-exclamation', null, [
      tn('This backup replaces {n} system file that holds passwords and keys or runs as root. Restore it only if you trust where it came from.', 'This backup replaces {n} system files that hold passwords and keys or run as root. Restore it only if you trust where it came from.', upload.sensitive.length),
      sensitiveFiles(upload),
    ]) : null,
    h('pre', { className: 'small mb-0 overflow-auto border rounded bg-surface-secondary p-2', style: 'max-height: 14rem' }, upload.files.join('\n')));
}

// One of the two halves of the section: an avatar, what it does, and its controls.
const half = (iconName, tone, title, text, body) => h('div', { className: 'col-lg-6' }, h('div', { className: 'card card-sm h-100' }, h('div', { className: 'card-body vstack gap-3' },
  h('div', { className: 'd-flex align-items-start gap-3' }, h('span', { className: `avatar bg-${tone}-lt text-${tone} flex-shrink-0` }, icon(iconName, 20)),
    h('div', {}, h('h4', { className: 'mb-1' }, title), h('div', { className: 'text-secondary small' }, text))), body)));

// The Configuration backup & restore section: a warning about what a backup holds, then Back up and Restore side by side, the progress of a transfer and the outcome.
export function backupPanel(rerender) {
  const allowed = can('flab.backup', 'create') && can('flab.backup', 'restore');
  const off = Boolean(state.busy) || !allowed;
  const restore = h('div', { className: 'vstack gap-3' },
    h('div', {}, h('label', { className: `btn btn-sm btn-outline-secondary${off ? ' disabled' : ''}` },
      icon('upload'), ' ', t('Choose backup to restore'),
      h('input', {
        type: 'file',
        accept: '.tar.gz,.gz,application/gzip',
        className: 'visually-hidden',
        disabled: off,
        onchange: e => chooseFile(e.target.files?.[0], rerender),
      }))),
    state.upload ? [
      review(state.upload),
      h('div', { className: 'btn-list' },
        button('Discard upload', 'trash', async () => {
          try {
            await ubus('flab.backup', 'cancel', { id: state.upload.id });
            state.upload = null;
            rerender();
          } catch (err) {
            setMessage(rerender, 'error', err.message);
          }
        }, 'btn-outline-secondary', { disabled: Boolean(state.busy) }),
        button('Restore and reboot…', 'arrow-counterclockwise', () => confirmRestore(rerender), 'btn-danger', { disabled: Boolean(state.busy) })),
    ] : null);
  const canReboot = can('flab.system', 'reboot');
  // Asks first, then reboots and waits for the router.
  const confirmReboot = () => {
    const cancel = button('Cancel', 'x-lg', () => dlg.close(), 'btn-outline-secondary');
    const go = button('Reboot now', 'power', async () => {
      dlg.close();
      state.busy = t('Requesting router reboot…');
      rerender();
      try {
        const r = await ubus('flab.system', 'reboot', {});
        if (!r?.ok) throw new Error(replyText(r, t('Could not request reboot.')));
        state.busy = '';
        awaitRestart(t('Rebooting router…'), t('The router is restarting.'));
      } catch (err) {
        state.busy = '';
        setMessage(rerender, 'error', err.message);
      }
    }, 'btn-danger');
    const dlg = openDialog({
      title: t('Reboot router?'),
      body: h('p', { className: 'mb-0' }, t('Reboots the router immediately. Active network, Wi-Fi, VPN and phone connections will drop for about 30–60 seconds; this page will reconnect automatically once the router is back.')),
      footer: [cancel, go],
      staticBackdrop: true,
    });
  };

  return h('div', { className: 'vstack gap-3' },
    alert('warning', 'shield-exclamation', null, t('Backups contain /etc configuration, installed-package selections and other files saved by OpenWrt. The unencrypted archive can contain passwords and private keys.')),
    h('div', { className: 'row g-3' },
      half('download', 'primary', t('Back up'), t('Download the router\'s configuration as one archive, to keep or to restore later.'),
        h('div', {}, button(state.busy ? t('Working…') : t('Create backup'), 'download', () => download(rerender), 'btn-primary', { disabled: off }))),
      half('upload', 'warning', t('Restore'), t('Choose an OpenWrt backup; it is checked and listed here before anything changes.'), restore)),
    canReboot ? h('div', { className: 'card border' },
      cardHead({ iconName: 'power', tone: 'danger', title: t('Reboot router'), subtitle: t('Restart OpenWrt cleanly and wait automatically for the router to come back online.'),
        end: button(t('Reboot router…'), 'power', confirmReboot, 'btn-outline-danger', { disabled: Boolean(state.busy) }) })) : null,
    state.busy ? h('div', { className: 'd-flex align-items-center gap-2 text-primary', role: 'status', ariaLive: 'polite' },
      spinner(t('Transferring configuration backup')),
      state.status = h('span', {}, state.busy)) : null,
    !allowed ? muted(t('This login needs the backup permissions added to its rpcd ACL. Sign out and in again after upgrading flab-ui.')) : null,
    state.message ? dismissAlert(state.message.kind === 'error' ? 'danger' : 'success', state.message.text, () => { state.message = null; rerender(); }) : null);
}