#!/usr/bin/ucode
//
// rpcd ucode plugin that downloads a configuration backup of the router and restores an uploaded one (System settings):
//   ubus call flab.backup create
//   ubus call flab.backup download '{"id":"...","from":0}'
//   ubus call flab.backup begin '{"size":1234}'
//   ubus call flab.backup upload '{"id":"...","from":0,"total":1234,"data":"<base64>"}'
//   ubus call flab.backup inspect '{"id":"..."}'
//   ubus call flab.backup restore '{"id":"..."}'
//   ubus call flab.backup cancel '{"id":"..."}'
//
// A backup is a `sysupgrade -b` archive. It travels in base64 chunks because a ubus message is limited. An uploaded
// archive is checked with `gzip` and `tar` before `sysupgrade -r` restores it. Only fixed commands run, on paths built
// from validated ids. The write group of these methods is root-equivalent: a restore replaces system files.

'use strict';
import { deferred } from 'flab.worker';
import { command_result, invalid, whole } from 'flab.util';

import { mkdir, open, readfile, writefile, lsdir, stat, chmod } from 'fs';

// Configuration backups live in per-id directories below BACKUP_ROOT (tmpfs). They hold every secret of the router, so the
// directories are private to root. /var/run, unlike /tmp, lets only root create entries, so no local service can set a
// folder up first. BACKUP_CHUNK is the bytes of a download piece and the size the page uploads in (bytes),
// BACKUP_MAX the largest restore archive (bytes), BACKUP_FILES the most entries an archive may list, BACKUP_KEEP_SECONDS how long
// a backup directory may sit untouched before the next backup request removes it.
const BACKUP_ROOT = '/var/run/flab-backup';
const BACKUP_ID = /^[0-9a-f]{12}$/;
const BACKUP_CHUNK = 32768;
const BACKUP_MAX = 16 * 1024 * 1024;
const BACKUP_FILES = 5000;
const BACKUP_KEEP_SECONDS = 900;
// The most backup directories kept; creating one beyond it removes the oldest.
const BACKUP_DIRS = 4;
// A restore extracts the archive as root, so inspect_backup accepts only regular files and directories below the top-level directories
// sysupgrade keeps (/lib/upgrade/keep.d and /etc/sysupgrade.conf name files there). The files listed in BACKUP_SENSITIVE_* are accepted,
// but the review shows them because they run as root (or hold the credentials): the user has to confirm they come from a trusted backup.
const BACKUP_TOP = /^(etc|root|usr|lib|bin|sbin|www|opt|srv|home)([/]|$)/;
const BACKUP_SENSITIVE_FILES = [
	'etc/shadow', 'etc/passwd', 'etc/rc.local', 'etc/inittab', 'etc/profile', 'etc/shinit', 'etc/sysupgrade.conf', 'etc/sudoers',
];
const BACKUP_SENSITIVE_DIRS = [
	'etc/dropbear', 'etc/crontabs', 'etc/init.d', 'etc/rc.d', 'etc/hotplug.d', 'etc/uci-defaults', 'etc/profile.d', 'etc/sudoers.d',
	'etc/modules.d', 'etc/modules-boot.d', 'etc/udhcpc.user.d', 'etc/odhcp6c.user.d', 'usr', 'lib', 'bin', 'sbin', 'www/cgi-bin',
];
// Turns `tar -tv` lines ("<mode> <owner> <size> <date> <time> <name>") into "<type letter> <name>"; other lines (tar's warnings) stay as they are.
const BACKUP_LISTING_SED = "'/^.[-rwxsStT]\\{9\\} /s/^\\(.\\)[^ ]* *[^ ]* *[^ ]* *[^ ]* *[^ ]* /\\1 /'";

// True when a regular file of the archive (path without a leading "./") runs as root or holds a credential, see BACKUP_SENSITIVE_*.
function sensitive_path(path) {
	if (index(BACKUP_SENSITIVE_FILES, path) >= 0 || match(path, /^root[/][.]/))
		return true;
	for (let dir in BACKUP_SENSITIVE_DIRS)
		if (path == dir || index(path, dir + '/') == 0)
			return true;
	return false;
}

// `id` when it is a well-formed backup id, else null. The match must cover the whole string: `^...$` alone accepts a
// second line, which would reach a shell command.
function backup_id(id) {
	return whole(id, BACKUP_ID) ? id : null;
}

// The directory of backup `id`, or null for an invalid id.
function backup_dir(id) {
	let valid = backup_id(id);
	return valid ? `${BACKUP_ROOT}/${valid}` : null;
}

// Removes expired backup directories, and the oldest ones while more than BACKUP_DIRS exist.
function clean_backups() {
	let current = sort(map(filter(lsdir(BACKUP_ROOT) ?? [], backup_id), (id) => ({
		id,
		mtime: stat(`${BACKUP_ROOT}/${id}`)?.mtime ?? 0,
	})), (a, b) => a.mtime - b.mtime);
	while (length(current) > BACKUP_DIRS || (length(current) > 0 && time() - current[0].mtime > BACKUP_KEEP_SECONDS)) {
		let old = shift(current);
		command_result(`rm -rf ${BACKUP_ROOT}/${old.id}`);
	}
}

// Creates a private directory with a random id; { id, dir } with dir null when none could be created.
function new_backup_dir() {
	mkdir(BACKUP_ROOT, 0700);
	chmod(BACKUP_ROOT, 0700);
	let id = '', dir = null;
	for (let i = 0; i < 5 && dir == null; i++) {
		id = hexenc(readfile('/dev/urandom', 6) ?? '');
		dir = backup_id(id) && mkdir(`${BACKUP_ROOT}/${id}`, 0700) ? `${BACKUP_ROOT}/${id}` : null;
	}
	clean_backups();
	return { id, dir };
}

// The `create` method: writes a `sysupgrade -b` archive into a new private directory; { ok, id, size, name }.
function backup_create() {
	let job = new_backup_dir();
	if (job.dir == null)
		return { ok: false, error: 'Could not create a temporary backup file.' };
	let archive = `${job.dir}/backup.tar.gz`;
	let result = command_result(`sysupgrade -b ${archive}`, { timeout: 20 });
	let st = stat(archive);
	if (!result.ok || st == null || st.size == 0)
		return { ok: false, error: result.output || 'The router could not create a configuration backup.' };
	let host = trim(readfile('/proc/sys/kernel/hostname') ?? 'openwrt');
	host = match(host, /^[A-Za-z0-9._-]+$/) ? host : 'openwrt';
	return { ok: true, id: job.id, size: st.size, name: `flab-backup-${host}-${time()}.tar.gz` };
}

// The `download` method: one base64 chunk of the archive of { id } from byte { from }.
function backup_download(request) {
	let dir = backup_dir(request?.args?.id), archive = dir ? `${dir}/backup.tar.gz` : null;
	let st = archive ? stat(archive) : null;
	if (st == null)
		return { ok: false, error: 'This backup is no longer on the router. Create it again.' };
	let from = +request?.args?.from;
	if (!(from >= 0) || from > 1000000000)
		from = 0;
	let data = '', file = from < st.size ? open(archive, 'r') : null;
	if (file != null) {
		file.seek(from);
		data = file.read(BACKUP_CHUNK) ?? '';
		file.close();
	}
	return { ok: true, from, size: st.size, length: length(data), data: b64enc(data), done: from + length(data) >= st.size };
}

// The `begin` method: reserves an upload of { size } bytes; { ok, id }.
function backup_begin(request) {
	let size = +request?.args?.size;
	if (!(size > 0) || size > BACKUP_MAX)
		return invalid('The backup must be between 1 byte and {max} bytes.', { max: BACKUP_MAX });
	let job = new_backup_dir();
	if (job.dir == null)
		return { ok: false, error: 'Could not reserve temporary upload storage.' };
	let file = open(`${job.dir}/restore.tar.gz`, 'w');
	if (file == null)
		return { ok: false, error: 'Could not create the temporary upload file.' };
	file.close();
	writefile(`${job.dir}/size`, '' + size);
	return { ok: true, id: job.id };
}

// The `upload` method: appends one chunk at offset { from }, which must be the size received so far; returns
// the new offset.
function backup_upload(request) {
	let args = request?.args ?? {}, dir = backup_dir(args.id);
	let st = dir ? stat(`${dir}/restore.tar.gz`) : null, from = +args.from, total = +args.total;
	let expected = dir ? +(readfile(`${dir}/size`) ?? 0) : 0;
	let encoded = type(args.data) == 'string' ? args.data : '';
	let data = b64dec(encoded);
	if (st == null || total != expected || !(from >= 0) || from != st.size || !(total >= from) || total > BACKUP_MAX ||
		length(encoded) > 4 * BACKUP_CHUNK || data == null || length(data) == 0 || from + length(data) > total)
		return { ok: false, error: 'The upload chunk is invalid or out of sequence.' };
	let file = open(`${dir}/restore.tar.gz`, 'a');
	if (file == null || file.write(data) != length(data)) {
		file?.close();
		return { ok: false, error: 'The router could not write the uploaded backup.' };
	}
	file.close();
	return { ok: true, from: from + length(data) };
}

// Checks an uploaded archive without extracting it (complete, valid gzip, only regular files and directories in the
// expected places, holds etc/config/system); { ok, files, sensitive } or { ok: false, error }.
function inspect_backup(id) {
	let dir = backup_dir(id), archive = dir ? `${dir}/restore.tar.gz` : null;
	let st = archive ? stat(archive) : null;
	if (st == null || st.size == 0)
		return { ok: false, error: 'The uploaded backup is missing.' };
	let expected = +(readfile(`${dir}/size`) ?? 0);
	if (expected != st.size)
		return { ok: false, error: 'The uploaded backup is incomplete. Upload it again.' };
	let tested = command_result(`gzip -t ${archive}`, { timeout: 10 });
	if (!tested.ok)
		return { ok: false, error: 'The file is not a valid compressed OpenWrt configuration backup.' };
	// The verbose listing tells the entry type, which `tar -tzf` does not. sed keeps the type letter and the name so that
	// BACKUP_FILES entries fit the output limit; a tar failure prints a marker line (the pipe hides its exit status).
	let listed = command_result(`{ tar -tvzf ${archive} 2>&1 || echo flab-tar-failed; } | sed ${BACKUP_LISTING_SED}`,
		{ timeout: 10, max_output: 262144 });
	if (!listed.ok)
		return { ok: false, error: 'The backup contents could not be read.' };
	let lines = filter(split(replace(listed.output ?? '', /\r/g, ''), '\n'), (line) => line != '');
	if (length(lines) > BACKUP_FILES)
		return { ok: false, error: 'The backup contains too many files.' };
	let files = [], sensitive = [], config = false;
	for (let line in lines) {
		// BusyBox tar strips a leading "/" or "../" from a name and says so on stderr instead of listing it as it is.
		if (match(line, /^tar: removing leading/i))
			return { ok: false, error: 'The backup contains an unsafe file path.' };
		let entry = match(line, /^(.) (.*)$/);
		if (entry == null)
			return { ok: false, error: 'The backup contents could not be read.' };
		let kind = entry[1], name = entry[2];
		if (match(name, /(^[/]|(^|[/])[.][.]([/]|$))/))
			return { ok: false, error: 'The backup contains an unsafe file path.' };
		// BusyBox lists a hard link as a regular file with " -> target" after its name.
		if ((kind != '-' && kind != 'd') || index(name, ' -> ') >= 0)
			return invalid('The backup contains a link, device or other special file ({name}); restore it by hand if you trust it.', { name: substr(name, 0, 80) });
		let path = join('/', filter(split(name, '/'), (part) => part != '' && part != '.'));
		if (path == '')
			continue;
		if (!match(path, BACKUP_TOP))
			return invalid('The backup contains a file outside the directories a configuration backup uses ({name}).', { name: substr(name, 0, 80) });
		push(files, name);
		if (kind == '-') {
			config ||= path == 'etc/config/system';
			if (sensitive_path(path))
				push(sensitive, name);
		}
	}
	if (!config)
		return { ok: false, error: 'The backup does not contain /etc/config/system.' };
	return { ok: true, files, sensitive };
}

// The `inspect` method.
function backup_inspect(request) {
	return inspect_backup(request?.args?.id);
}

// The `restore` method: inspects the upload again, then schedules `sysupgrade -r` and a reboot.
function backup_restore(request) {
	let id = backup_id(request?.args?.id), checked = id ? inspect_backup(id) : null;
	if (!checked?.ok)
		return checked ?? { ok: false, error: 'Choose a valid backup first.' };
	let archive = `${BACKUP_ROOT}/${id}/restore.tar.gz`;
	let launched = command_result(
		`(sleep 2; sysupgrade -r ${archive} && reboot) >/dev/null 2>&1 &`,
		{ timeout: 5 }
	);
	if (!launched.ok)
		return { ok: false, error: 'Could not schedule the configuration restore.' };
	return { ok: true, reboot: true };
}

// The `cancel` method: removes the directory of { id }.
function backup_cancel(request) {
	let id = backup_id(request?.args?.id);
	if (id == null)
		return { ok: false, error: 'The backup id is invalid.' };
	command_result(`rm -rf ${BACKUP_ROOT}/${id}`);
	return { ok: true };
}

// rpcd registration: ubus object flab.backup.
return deferred({
	'flab.backup': {
		// Configuration backup download, and upload, check and restore.
		create: { write: true, call: backup_create },
		download: { args: { id: '', from: 0 }, call: backup_download },
		begin: { args: { size: 0 }, write: true, call: backup_begin },
		upload: { args: { id: '', from: 0, total: 0, data: '' }, write: true, call: backup_upload },
		inspect: { args: { id: '' }, call: backup_inspect },
		restore: { args: { id: '' }, write: true, call: backup_restore },
		cancel: { args: { id: '' }, write: true, call: backup_cancel },
	},
});
