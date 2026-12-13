// Configuration backup and restore for the System settings page.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { saveFile } from '../../core/download.js';
import { openDialog } from '../../core/modal.js';
import { can, ubus } from '../../core/ubus.js';
import { alert, button, cardHead, closeButton, muted, spinner } from '../../core/ui.js';

const MAX_BACKUP = 16 * 1024 * 1024;
const UPLOAD_CHUNK = 32768;

const state = {
  busy: '',
  message: null,
  upload: null,
  // The progress line of the card on screen, updated in place while a transfer runs.
  status: null,
};

export const busy = () => Boolean(state.busy);

// Shows a new progress text during a transfer. The progress line is edited in place because a redraw of the whole page
// (with its long time zone list) after every 32 KiB chunk would be wasteful.
function progress(rerender, text) {
  state.busy = text;
  if (state.status?.isConnected) state.status.textContent = text;
  else rerender();
}

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(text);
}

function decoded(data) {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function setMessage(rerender, kind, text) {
  state.message = { kind, text };
  rerender();
}

async function download(rerender) {
  state.busy = 'Creating backup…';
  state.message = null;
  rerender();
  let backup = null;
  try {
    backup = await ubus('flab.system', 'backup_create', {});
    if (!backup?.ok) throw new Error(backup?.error || 'The router could not create the backup.');
    const parts = [];
    let from = 0;
    let part = null;
    do {
      progress(rerender, `Downloading backup… ${from.toLocaleString()} / ${backup.size.toLocaleString()} bytes`);
      part = await ubus('flab.system', 'backup_download', { id: backup.id, from });
      if (!part?.ok) throw new Error(part?.error || 'The backup download failed.');
      if (!(part.length > 0) && !part.done) throw new Error('The backup download stopped making progress.');
      const bytes = decoded(part.data);
      if (bytes.length !== part.length) throw new Error('The router sent a damaged backup chunk.');
      parts.push(bytes);
      from += part.length;
    } while (!part.done);
    if (from !== backup.size) throw new Error('The downloaded backup is incomplete.');
    saveFile(backup.name, parts, 'application/gzip');
    await ubus('flab.system', 'backup_cancel', { id: backup.id }).catch(() => {});
    setMessage(rerender, 'ok', `Downloaded ${backup.name}. Keep it encrypted or in protected storage; it can contain passwords and private keys.`);
  } catch (err) {
    setMessage(rerender, 'error', err.message);
    if (backup?.id) await ubus('flab.system', 'backup_cancel', { id: backup.id }).catch(() => {});
  } finally {
    state.busy = '';
    rerender();
  }
}

async function chooseFile(file, rerender) {
  if (!file) return;
  if (!(file.size > 0) || file.size > MAX_BACKUP) {
    setMessage(rerender, 'error', `Choose a nonempty OpenWrt backup no larger than ${Math.floor(MAX_BACKUP / 1024 / 1024)} MiB.`);
    return;
  }
  state.busy = 'Uploading and checking backup…';
  state.message = null;
  rerender();
  if (state.upload) {
    const old = state.upload;
    state.upload = null;
    await ubus('flab.system', 'backup_cancel', { id: old.id }).catch(() => {});
  }
  let begun = null;
  try {
    begun = await ubus('flab.system', 'backup_begin', { size: file.size });
    if (!begun?.ok) throw new Error(begun?.error || 'The router could not start the upload.');
    let from = 0;
    while (from < file.size) {
      progress(rerender, `Uploading backup… ${Math.round(from / file.size * 100)}%`);
      const end = Math.min(from + UPLOAD_CHUNK, file.size);
      const bytes = new Uint8Array(await file.slice(from, end).arrayBuffer());
      const reply = await ubus('flab.system', 'backup_upload', {
        id: begun.id,
        from,
        total: file.size,
        data: base64(bytes),
      });
      if (!reply?.ok) throw new Error(reply?.error || 'The backup upload failed.');
      if (reply.from !== end) throw new Error('The router reported an unexpected upload offset.');
      from = end;
    }
    progress(rerender, 'Validating backup…');
    const inspected = await ubus('flab.system', 'backup_inspect', { id: begun.id });
    if (!inspected?.ok || !Array.isArray(inspected.files)) throw new Error(inspected?.error || 'The backup is invalid.');
    state.upload = { id: begun.id, name: file.name, size: file.size, files: inspected.files, sensitive: inspected.sensitive ?? [] };
    setMessage(rerender, 'ok', `Backup checked: ${file.name}. Review the files below before restoring.`);
  } catch (err) {
    setMessage(rerender, 'error', err.message);
    if (begun?.id) await ubus('flab.system', 'backup_cancel', { id: begun.id }).catch(() => {});
  } finally {
    state.busy = '';
    rerender();
  }
}

// The files of the archive that replace credentials or run as root, which the user has to name in the confirmation (the router reports them).
const SENSITIVE_SHOWN = 12;
const sensitiveFiles = upload => h('pre', { className: 'small mb-0 overflow-auto border rounded bg-surface-secondary p-2', style: 'max-height: 10rem' },
  upload.sensitive.slice(0, SENSITIVE_SHOWN).join('\n') + (upload.sensitive.length > SENSITIVE_SHOWN ? `\n… and ${upload.sensitive.length - SENSITIVE_SHOWN} more` : ''));

function confirmRestore(rerender) {
  const upload = state.upload;
  if (!upload) return;
  let answered = false;
  let dlg;
  const close = () => dlg.close();
  dlg = openDialog({
    title: 'Restore configuration backup?',
    subtitle: upload.name,
    staticBackdrop: true,
    body: [
      h('p', {}, 'This replaces the router configuration with the selected OpenWrt backup and then reboots the router.'),
      upload.sensitive.length ? [
        h('p', { className: 'text-danger fw-semibold' }, `This backup replaces ${upload.sensitive.length} system ${upload.sensitive.length === 1 ? 'file' : 'files'} that hold passwords and keys or run as root:`),
        sensitiveFiles(upload),
        h('p', { className: 'mt-2' }, 'Restore it only if you made this backup or trust whoever did. Anyone who can change these files can take over the router.'),
      ] : null,
      h('p', {}, 'Keep a working backup and another way to reach the router. A full configuration restore has no automatic rollback if networking or credentials become unusable.'),
    ],
    footer: [
      button('Cancel', 'x-lg', close),
      button('Restore and reboot', 'arrow-counterclockwise', async () => {
        if (answered) return;
        answered = true;
        state.busy = 'Restoring configuration…';
        dlg.close();
        rerender();
        try {
          const reply = await ubus('flab.system', 'backup_restore', { id: upload.id });
          if (!reply?.ok) throw new Error(reply?.error || 'The restore was not scheduled.');
          state.upload = null;
          setMessage(rerender, 'ok', 'Configuration restore accepted. The router will restore the backup and reboot now; this page may disconnect.');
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
    h('div', { className: 'fw-semibold text-break' }, `${upload.name} · ${upload.files.length} files · ${upload.size.toLocaleString()} bytes`),
    upload.sensitive.length ? alert('danger', 'shield-exclamation', null, [
      `This backup replaces ${upload.sensitive.length} system ${upload.sensitive.length === 1 ? 'file' : 'files'} that hold passwords and keys or run as root. Restore it only if you trust where it came from.`,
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
  const allowed = can('flab.system', 'backup_create') && can('flab.system', 'backup_restore');
  const off = Boolean(state.busy) || !allowed;
  const restore = h('div', { className: 'vstack gap-3' },
    h('div', {}, h('label', { className: `btn btn-sm btn-outline-secondary${off ? ' disabled' : ''}` },
      icon('upload'), ' Choose backup to restore',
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
            await ubus('flab.system', 'backup_cancel', { id: state.upload.id });
            state.upload = null;
            rerender();
          } catch (err) {
            setMessage(rerender, 'error', err.message);
          }
        }, 'btn-outline-secondary', { disabled: Boolean(state.busy) }),
        button('Restore and reboot…', 'arrow-counterclockwise', () => confirmRestore(rerender), 'btn-danger', { disabled: Boolean(state.busy) })),
    ] : null);
  const canReboot = can('flab.system', 'reboot');
  const confirmReboot = () => {
    const cancel = button('Cancel', 'x-lg', () => dlg.close(), 'btn-outline-secondary');
    const go = button('Reboot now', 'power', async () => {
      dlg.close();
      state.busy = 'Requesting router reboot…';
      rerender();
      try {
        const r = await ubus('flab.system', 'reboot', {});
        if (!r?.ok) throw new Error(r?.error || 'Could not request reboot.');
        let secs = 0;
        const statusLine = h('div', { className: 'text-secondary small' }, 'Waiting for the router to restart…');
        openDialog({
          title: 'Rebooting router…',
          body: h('div', { className: 'd-flex align-items-center gap-3' },
            spinner('Rebooting router'),
            h('div', {},
              h('div', { className: 'fw-medium' }, 'The router is restarting.'),
              statusLine)),
          footer: [],
          staticBackdrop: true,
        });
        const timer = setInterval(async () => {
          secs += 3;
          statusLine.textContent = `Waiting for the router to respond (${secs} s)…`;
          if (secs < 12) return;
          try {
            const res = await fetch('/ubus', { method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"list","params":[]}' });
            if (res.ok) { clearInterval(timer); location.reload(); }
          } catch { /* still rebooting */ }
        }, 3000);
      } catch (err) {
        state.busy = '';
        setMessage(rerender, 'error', err.message);
      }
    }, 'btn-danger');
    const dlg = openDialog({
      title: 'Reboot router?',
      body: h('p', { className: 'mb-0' }, 'Reboots the router immediately. Active network, Wi-Fi, VPN and phone connections will drop for about 30–60 seconds; this page will reconnect automatically once the router is back.'),
      footer: [cancel, go],
      staticBackdrop: true,
    });
  };

  return h('div', { className: 'vstack gap-3' },
    alert('warning', 'shield-exclamation', null, 'Backups contain /etc configuration, installed-package selections and other files saved by OpenWrt. The unencrypted archive can contain passwords and private keys.'),
    h('div', { className: 'row g-3' },
      half('download', 'primary', 'Back up', 'Download the router\'s configuration as one archive, to keep or to restore later.',
        h('div', {}, button(state.busy ? 'Working…' : 'Create backup', 'download', () => download(rerender), 'btn-primary', { disabled: off }))),
      half('upload', 'warning', 'Restore', 'Choose an OpenWrt backup; it is checked and listed here before anything changes.', restore)),
    canReboot ? h('div', { className: 'card border' },
      cardHead({ iconName: 'power', tone: 'danger', title: 'Reboot router', subtitle: 'Restart OpenWrt cleanly and wait automatically for the router to come back online.',
        end: button('Reboot router…', 'power', confirmReboot, 'btn-outline-danger', { disabled: Boolean(state.busy) }) })) : null,
    state.busy ? h('div', { className: 'd-flex align-items-center gap-2 text-primary', role: 'status', ariaLive: 'polite' },
      spinner('Transferring configuration backup'),
      state.status = h('span', {}, state.busy)) : null,
    !allowed ? muted('This login needs the backup permissions added to its rpcd ACL. Sign out and in again after upgrading flab-ui.') : null,
    state.message ? h('div', {
      className: `alert alert-${state.message.kind === 'error' ? 'danger' : 'success'} alert-dismissible mb-0`,
      role: 'alert',
    }, state.message.text,
    closeButton(() => { state.message = null; rerender(); }, 'Dismiss')) : null);
}