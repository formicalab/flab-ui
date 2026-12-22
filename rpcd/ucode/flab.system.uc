#!/usr/bin/ucode
//
// rpcd ucode plugin with system facts the standard ubus objects lack:
//   ubus call flab.system cpu    CPU statistics as JSON
//   ubus call flab.system build  identifier and file list of the installed web files (browser cache refresh)
//   ubus call flab.system modules installed optional frontend module manifests
//   ubus call flab.system storage disks, flash and mounted filesystems (the Overview page)
//   ubus call flab.system backup_create
//   ubus call flab.system backup_begin '{"size":1234}'
//   ubus call flab.system backup_upload '{"id":"...","from":0,"data":"<base64>"}'
//   ubus call flab.system backup_inspect '{"id":"..."}'
//   ubus call flab.system backup_restore '{"id":"..."}'
//   ubus call flab.system ntp_sync
//   ubus call flab.system access   who is signed in to the web UI, and the recent web and SSH sign-ins and failures (the Logs page)
//   ubus call flab.system signin '{"user":"root"}'         the sign-in page reports a successful sign-in, which is written to the system log
//   ubus call flab.system signin_failed '{"user":"root"}'  the sign-in page reports a refused one (callable without a session; rate limited)
//
// Returns the kernel's cumulative CPU time counters (/proc/stat), the load average and the task counts.
// Utilization is a rate, so it is derived from the difference between two successive calls (the UI does
// this); the counters are not converted here, which keeps the call instantaneous and rpcd unblocked.
// `cpu` reads procfs only; `build` only lists and stats the files under /www/flab. `storage` reads sysfs, `df`, /proc/mounts and
// the kernel log (for the NAND chip).
// Backup methods additionally use fixed `sysupgrade`, `gzip`, and `tar` commands on validated temporary paths.

'use strict';
import { deferred } from 'flab.worker';
import { as_list, command_result, one_line, uci_all } from 'flab.util';

import { mkdir, open, popen, readfile, writefile, lsdir, stat, chmod, readlink, realpath, rename, unlink } from 'fs';
import { openlog, syslog, LOG_PID, LOG_AUTHPRIV, LOG_NOTICE, LOG_WARNING } from 'log';

// Order of the columns on a "cpu" line in /proc/stat (guest times are already part of user/nice).
const FIELDS = ['user', 'nice', 'system', 'idle', 'iowait', 'irq', 'softirq', 'steal'];

// Parses the text of /proc/stat into { cpus: [{ id, user, nice, ... }], procs_blocked }. The "cpu" line is the
// all-core total; "cpuN" lines are the individual cores. Values are cumulative jiffies (USER_HZ ticks), left
// unconverted; missing columns on old kernels count as 0.
function parse_stat(text) {
	let out = { cpus: [], procs_blocked: null };

	for (let line in split(text ?? '', '\n')) {
		let m = match(line, /^(cpu[0-9]*)[ ]+(.*)$/);
		if (m) {
			// Counters follow the id in the order given by FIELDS.
			let tok = split(trim(m[2]), /[ ]+/);
			let cpu = { id: m[1] };
			for (let i = 0; i < length(FIELDS); i++)
				cpu[FIELDS[i]] = +(tok[i] ?? 0);
			push(out.cpus, cpu);
			continue;
		}

		m = match(line, /^procs_blocked ([0-9]+)/);
		if (m)
			out.procs_blocked = +m[1];
	}
	return out;
}

// Builds the flab.system cpu reply from /proc/stat, /proc/loadavg and /proc/uptime. `cores` counts the
// per-core "cpuN" entries (the aggregate "cpu" entry is excluded); fields are null when a file is unreadable.
function collect() {
	let parsed = parse_stat(readfile('/proc/stat'));

	// "0.01 0.03 0.05 2/210 16460": three averages, runnable/total tasks, last pid.
	let la = match(readfile('/proc/loadavg') ?? '', /^([0-9.]+) ([0-9.]+) ([0-9.]+) ([0-9]+)\/([0-9]+)/);
	let up = match(readfile('/proc/uptime') ?? '', /^([0-9.]+)/);

	return {
		generated: time(),
		// Router uptime lets the UI detect gaps between samples (e.g. after a pause) without its own clock.
		uptime: up ? +up[1] : null,
		cores: length(filter(parsed.cpus, (c) => c.id != 'cpu')),
		cpus: parsed.cpus,
		procs_blocked: parsed.procs_blocked,
		load: la ? [+la[1], +la[2], +la[3]] : null,
		runnable: la ? +la[4] : null,
		tasks: la ? +la[5] : null,
	};
}

// Directory served by uhttpd at /flab/ (see the package Makefile).
const WEB_ROOT = '/www/flab';

// Lists every file below `dir` as { path, sig }, where `path` is relative to the web root and `sig` combines the
// size and both timestamps. uhttpd sends no Cache-Control and package files carry a reproducible-build mtime,
// so browsers keep serving old files for a very long time; the status change time (ctime) is set whenever a file
// is written or replaced, which makes `sig` change on every install even when the size and mtime do not.
function list_files(dir, prefix, out) {
	for (let name in sort(lsdir(dir) ?? [])) {
		let path = dir + '/' + name, st = stat(path);
		if (!st)
			continue;
		if (st.type == 'directory')
			list_files(path, prefix + name + '/', out);
		else if (st.type == 'file')
			push(out, { path: prefix + name, sig: `${st.size}:${st.mtime}:${st.ctime}` });
	}
	return out;
}

// 32-bit FNV-1a hash of a string, as 8 hex digits. Only detects change; it is not a security measure.
function fingerprint(text) {
	let h = 2166136261;
	for (let i = 0; i < length(text); i++)
		h = ((h ^ ord(text, i)) * 16777619) % 4294967296;
	return sprintf('%08x', h);
}

// Builds the flab.system build reply: the identifier of the installed web files and the list of those files.
// The browser compares `id` with the one it stored, and re-downloads `files` when it differs (core/freshness.js).
function build() {
	let files = list_files(WEB_ROOT, '', []);
	return {
		id: fingerprint(join('\n', map(files, (f) => `${f.path}:${f.sig}`))),
		files: map(files, (f) => f.path),
	};
}

// Reads optional module manifests and installed i18n language packs. Invalid files are ignored rather than
// taking down the base UI; the browser independently validates every field before creating a route or locale.
function modules() {
	let root = `${WEB_ROOT}/modules`, out = [];
	for (let name in sort(lsdir(root) ?? [])) {
		let m = match(name, /^([a-z0-9-]+)\.json$/);
		let raw = m ? readfile(`${root}/${name}`) : null;
		if (raw == null)
			continue;
		try {
			let value = json(raw);
			if (type(value) == 'object' && type(value.entries) == 'array')
				push(out, value);
		} catch (e) {
			continue;
		}
	}
	let i18n_root = `${WEB_ROOT}/i18n`, languages = [];
	for (let name in sort(lsdir(i18n_root) ?? [])) {
		let m = match(name, /^([A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*)\.json$/);
		let raw = m ? readfile(`${i18n_root}/${name}`) : null;
		if (raw == null)
			continue;
		try {
			let value = json(raw);
			if (type(value) != 'object')
				continue;
			let meta = type(value._meta) == 'object' ? value._meta : null;
			let label = meta && type(meta.label) == 'string' && length(meta.label) ? meta.label : m[1];
			push(languages, { id: m[1], label });
		} catch (e) {
			continue;
		}
	}
	return { modules: out, languages };
}

// The `ntp_sync` method: restarts sysntpd, which asks the configured servers for the time at once.
function ntp_sync() {
	let result = command_result('/etc/init.d/sysntpd restart', { timeout: 15 });
	if (!result.ok)
		return { ok: false, error: trim(result.output) || 'The NTP service could not be restarted.' };
	return { ok: true };
}

// JEDEC manufacturer ids seen on eMMC parts.
const MMC_VENDORS = { '0x000015': 'Samsung', '0x000011': 'Toshiba / Kioxia', '0x000013': 'Micron', '0x00000d': 'Micron',
	'0x000045': 'SanDisk', '0x000090': 'SK Hynix', '0x000070': 'Kingston', '0x0000fe': 'Micron', '0x000088': 'Foresee' };

// Manufacturer ids of SD cards (8 bit, assigned by the SD Association); an id that is not listed gives no vendor rather than a number.
const SD_VENDORS = { '0x000003': 'SanDisk', '0x00001b': 'Samsung', '0x00001d': 'ADATA', '0x000027': 'Phison', '0x000028': 'Lexar',
	'0x000031': 'Silicon Power', '0x000041': 'Kingston', '0x000074': 'Transcend', '0x000076': 'Patriot' };

// What kind of storage a block device is: the MMC controller says eMMC or SD card, otherwise the name says NVMe, a removable device is USB, the rest SATA / SCSI.
function diskKind(item) {
	if (item.kind == 'MMC')
		return 'eMMC';
	if (item.kind == 'SD')
		return 'SD card';
	if (match(item.name ?? '', /^nvme/))
		return 'NVMe';
	return item.removable ? 'USB / removable' : 'SATA / SCSI';
}

// Reads one sysfs attribute of a block device's controller, trimmed; '' when absent.
function attribute(name, file) {
	return trim(readfile(`/sys/class/block/${name}/${file}`) ?? '');
}

// The wear band of an eMMC life-time estimate: 0x01 means 0-10 % of the life used, 0x0b more than 100 %.
function wearBand(value) {
	if (!match(value ?? '', /^0x[0-9a-f]+$/))
		return null;
	let band = hex(value);
	return band >= 1 && band <= 11 ? { from: (band - 1) * 10, to: band > 10 ? null : band * 10 } : null;
}

// Physical disks (eMMC, NVMe, SATA/USB) with the identity, wear, traffic and partition table of each. Everything
// is optional: a field is omitted when the kernel does not expose it for that device.
function disks(block) {
	let list = [];
	for (let name in sort(keys(block))) {
		if (!match(name, /^(mmcblk[0-9]+|nvme[0-9]+n[0-9]+|sd[a-z]+)$/) || !(block[name].size > 0))
			continue;
		let disk = { name, kind: diskKind(block[name]),
			model: block[name].model, size: block[name].size, readonly: attribute(name, 'ro') == '1',
			rotational: attribute(name, 'queue/rotational') == '1' };
		let dev = 'device/';
		// MMC and SD cards give a manufacturer id; SCSI, SATA and USB devices give the vendor as text ("ATA" only says the bus, so it is no vendor).
		let manfid = lc(attribute(name, dev + 'manfid'));
		if (manfid) {
			let known = (block[name].kind == 'SD' ? SD_VENDORS : MMC_VENDORS)[manfid];
			if (known)
				disk.vendor = known;
		}
		else if (block[name].vendor != '' && lc(block[name].vendor) != 'ata')
			disk.vendor = block[name].vendor;
		let files = { date: 'date', firmware: 'fwrev', revision: 'rev', erase: 'preferred_erase_size' };
		for (let key, file in files)
			if (attribute(name, dev + file) != '')
				disk[key] = attribute(name, dev + file);
		let life = split(attribute(name, dev + 'life_time'), ' ');
		if (length(life) == 2) {
			disk.wear = { slc: wearBand(life[0]), mlc: wearBand(life[1]) };
			// The more worn of the two areas; many devices report only one of them (the other reads 0x00).
			for (let band in [disk.wear.slc, disk.wear.mlc])
				if (band && (!disk.wear.worst || (band.to ?? 101) > (disk.wear.worst.to ?? 101)))
					disk.wear.worst = band;
		}
		let eol = attribute(name, dev + 'pre_eol_info');
		if (eol != '')
			disk.eol = { '0x01': 'normal', '0x02': 'warning', '0x03': 'urgent' }[eol] ?? eol;
		let counters = split(trim(attribute(name, 'stat')), /[ ]+/);
		if (length(counters) >= 7) {
			disk.read = +counters[2] * 512;
			disk.written = +counters[6] * 512;
			// A loop device on this disk (the f2fs overlay) turns its discards into zero-fill writes that the disk
			// counts as written data. They are not data written by the system, so they are reported separately.
			let discarded = 0;
			for (let loop, item in block) {
				let backing = replace(item.backing ?? '', /^\//, '');
				if (match(loop, /^loop[0-9]+$/) && index(backing, name) == 0 && match(substr(backing, length(name)), /^(p?[0-9]+)?$/)) {
					let loopStat = split(trim(attribute(loop, 'stat')), /[ ]+/);
					if (length(loopStat) >= 14)
						discarded += +loopStat[13] * 512;
				}
			}
			if (discarded > 0) {
				disk.discarded = discarded < disk.written ? discarded : disk.written;
				disk.written -= disk.discarded;
			}
		}
		disk.partitions = [];
		for (let part in sort(keys(block)))
			if (index(part, name) == 0 && part != name && match(substr(part, length(name)), /^p?[0-9]+$/)) {
				let uevent = readfile(`/sys/class/block/${part}/uevent`) ?? '';
				let label = match(uevent, /PARTNAME=([^\n]*)/);
				push(disk.partitions, { name: part, label: label ? label[1] : '', size: block[part].size });
			}
		push(list, disk);
	}
	return list;
}

// The NAND chip as the kernel logged it at boot ("nand: Macronix MX30LF1G18AC", "nand: 128 MiB, SLC, ...").
// The boot log can have rotated out, so every field is optional.
function nandChip() {
	let chip = {};
	let result = command_result("dmesg 2>/dev/null | grep -E 'nand: ' | head -6", { timeout: 3, max_output: 8192 });
	for (let line in split(result.output ?? '', '\n')) {
		line = trim(line);
		let geometry = match(line, /nand: ([0-9]+) MiB, ([A-Za-z]+), erase size: ([0-9]+) KiB, page size: ([0-9]+)/);
		let name = match(line, /nand: ([A-Z][A-Za-z]+ [A-Z0-9][A-Za-z0-9._-]*)$/);
		if (geometry)
			chip = { ...chip, size: +geometry[1] * 1048576, cell: geometry[2], erase: +geometry[3] * 1024, page: +geometry[4] };
		else if (name)
			chip.model = name[1];
	}
	return chip;
}

// The non-negative integer in a sysfs file, or null.
function numberAt(path) {
	let value = trim(readfile(path) ?? '');
	return match(value, /^[0-9]+$/) ? +value : null;
}

// Raw NAND flash managed by UBI (many routers and repeaters): chip identity, wear from UBI's erase counters, the
// bad-block count against UBI's spare reserve, ECC activity and the UBI volumes in place of partitions.
function nandDisks(chip) {
	let list = [];
	for (let ubi in sort(lsdir('/sys/class/ubi') ?? [])) {
		if (!match(ubi, /^ubi[0-9]+$/))
			continue;
		let base = `/sys/class/ubi/${ubi}`;
		let total = 0, corrected = 0, failures = 0;
		for (let mtd in (lsdir('/sys/class/mtd') ?? []))
			if (match(mtd, /^mtd[0-9]+$/) && trim(readfile(`/sys/class/mtd/${mtd}/type`) ?? '') == 'nand') {
				total += numberAt(`/sys/class/mtd/${mtd}/size`) ?? 0;
				corrected += numberAt(`/sys/class/mtd/${mtd}/corrected_bits`) ?? 0;
				failures += numberAt(`/sys/class/mtd/${mtd}/ecc_failures`) ?? 0;
			}
		let disk = { name: ubi, kind: 'NAND flash', model: chip.model ?? 'NAND flash', size: chip.size ?? total,
			cell: chip.cell, erase: numberAt(`${base}/eraseblock_size`), page: chip.page,
			nand: { maxErase: numberAt(`${base}/max_ec`), bad: numberAt(`${base}/bad_peb_count`),
				reserved: numberAt(`${base}/reserved_for_bad`), blocks: numberAt(`${base}/total_eraseblocks`), corrected, failures },
			partitions: [] };
		for (let entry in sort(lsdir('/sys/class/ubi') ?? []))
			if (index(entry, ubi + '_') == 0 && match(entry, /^ubi[0-9]+_[0-9]+$/))
				push(disk.partitions, { name: entry, label: trim(readfile(`/sys/class/ubi/${entry}/name`) ?? ''),
					size: numberAt(`/sys/class/ubi/${entry}/data_bytes`) ?? 0 });
		push(list, disk);
	}
	return list;
}

// The UBI volume behind a block device name such as ubi0_3 (the volume itself) or ubiblock0_1 (read-only squashfs on it).
function ubiVolume(name, chip) {
	let found = match(name, /^(ubi|ubiblock)([0-9]+)_([0-9]+)$/);
	if (!found)
		return null;
	let volume = `ubi${found[2]}_${found[3]}`;
	return { kind: 'NAND flash', model: chip.model ?? 'NAND flash', partition: trim(readfile(`/sys/class/ubi/${volume}/name`) ?? '') || volume,
		volumeSize: numberAt(`/sys/class/ubi/${volume}/data_bytes`) };
}

// The SPI NOR chip as the kernel logged it at boot ("spi-nor spi0.0: gd25q128 (16384 Kbytes)"); every field is optional.
function norChip() {
	let chip = {};
	let result = command_result("dmesg 2>/dev/null | grep -E 'spi-nor|m25p80' | head -4", { timeout: 3, max_output: 8192 });
	for (let line in split(result.output ?? '', '\n')) {
		let found = match(line, /(spi-nor|m25p80) [A-Za-z0-9.-]+: ([A-Za-z0-9_-]+) \(([0-9]+) Kbytes\)/);
		if (found)
			chip = { model: found[2], size: +found[3] * 1024 };
	}
	return chip;
}

// The partitions of NOR flash (older routers boot from a SPI chip split into mtd partitions); NAND is shown through UBI instead.
function norDisks(chip) {
	let partitions = [];
	for (let mtd in sort(lsdir('/sys/class/mtd') ?? []))
		if (match(mtd, /^mtd[0-9]+$/) && trim(readfile(`/sys/class/mtd/${mtd}/type`) ?? '') == 'nor')
			push(partitions, { name: mtd, label: trim(readfile(`/sys/class/mtd/${mtd}/name`) ?? ''), size: numberAt(`/sys/class/mtd/${mtd}/size`) ?? 0 });
	if (!length(partitions))
		return [];
	return [{ name: 'mtd', kind: 'NOR flash', model: chip.model ?? 'SPI NOR flash', size: chip.size ?? 0, partitions }];
}

// The mtd partition behind /dev/mtdblockN or "mtd:name" (the jffs2 overlay): its flash kind, chip and the partition's own name.
function mtdHardware(number, chip) {
	let type = trim(readfile(`/sys/class/mtd/mtd${number}/type`) ?? '');
	return { kind: type == 'nor' ? 'NOR flash' : type == 'nand' ? 'NAND flash' : 'Flash', model: type == 'nor' ? (chip.model ?? 'SPI NOR flash') : 'flash chip',
		partition: `mtd${number}`, volumeSize: numberAt(`/sys/class/mtd/mtd${number}/size`) };
}

// The `storage` method: the mounted filesystems (df, /proc/mounts), each with the hardware it sits on, and the disks
// and flash chips of the router.
function storage() {
	let mounts = [];
	let result = command_result("df -kP 2>/dev/null | awk 'NR > 1 { print $1 \"\\t\" $2 \"\\t\" $3 \"\\t\" $4 \"\\t\" $5 \"\\t\" $6 }'",
		{ timeout: 5, max_output: 65536 });
	if (!result.ok)
		return { ok: false, filesystems: [] };

	let byMount = {};
	for (let line in split(trim(result.output ?? ''), '\n')) {
		let fields = split(line, '\t');
		if (length(fields) < 6)
			continue;
		let mount = fields[5];
		byMount[mount] = {
			device: fields[0], mount,
			total: +fields[1] * 1024, used: +fields[2] * 1024, available: +fields[3] * 1024,
			percent: +(replace(fields[4], '%', '')) || 0,
		};
	}
	for (let line in split(readfile('/proc/mounts') ?? '', '\n')) {
		let fields = split(line, /[ ]+/);
		if (length(fields) < 4 || !byMount[fields[1]])
			continue;
		byMount[fields[1]].fstype = fields[2];
		byMount[fields[1]].readonly = index(split(fields[3], ','), 'ro') >= 0;
	}
	// The device (major:minor) each mount point sits on, from mountinfo: /dev/root has no node to look up, but its numbers say which partition it is.
	for (let line in split(readfile('/proc/self/mountinfo') ?? '', '\n')) {
		let fields = split(line, ' ');
		if (length(fields) > 4 && byMount[fields[4]] && match(fields[2], /^[0-9]+:[0-9]+$/))
			byMount[fields[4]].majmin = fields[2];
	}
	let block = {};
	for (let name in (lsdir('/sys/class/block') ?? [])) {
		let model = trim(readfile(`/sys/class/block/${name}/device/name`) ?? '') || trim(readfile(`/sys/class/block/${name}/device/model`) ?? '');
		let vendor = trim(readfile(`/sys/class/block/${name}/device/vendor`) ?? '');
		let kind = trim(readfile(`/sys/class/block/${name}/device/type`) ?? '');
		let backing = trim(readfile(`/sys/class/block/${name}/loop/backing_file`) ?? '');
		let removable = trim(readfile(`/sys/class/block/${name}/removable`) ?? '') == '1';
		let size = +(trim(readfile(`/sys/class/block/${name}/size`) ?? '0')) * 512;
		block[name] = { name, model, vendor, kind, backing, removable, size };
	}
	let chip = length(lsdir('/sys/class/ubi') ?? []) ? nandChip() : {};
	let nor = norChip();
	// The first eMMC, for a root device whose partition could not be resolved.
	let emmc = null;
	for (let name in sort(keys(block)))
		if (!emmc && match(name, /^mmcblk[0-9]+$/) && block[name].kind == 'MMC')
			emmc = block[name];
	// A partition (or whole disk) by its kernel name, as hardware: the disk's kind and model, and the partition's own name when it is one.
	let blockHardware = (name) => {
		let parent = replace(name, /p?[0-9]+$/, '');
		let disk = block[parent] ?? block[name];
		let hardware = { kind: diskKind(disk ?? { name }), model: disk?.model || parent, volumeSize: block[name]?.size };
		if (block[parent] && parent != name)
			hardware.partition = name;
		return hardware;
	};
	let backingHardware = (device, majmin) => {
		let ubi = ubiVolume(replace(device, /^\/dev\//, ''), chip);
		if (ubi)
			return ubi;
		let mtd = match(device, /^\/dev\/mtdblock([0-9]+)$/);
		if (mtd)
			return mtdHardware(mtd[1], nor);
		if (device == '/dev/root') {
			// The partition the root device is: /sys/dev/block/<major:minor> links to .../mmcblk0/mmcblk0p7 (or .../sda2, .../mtdblock5).
			let link = majmin ? readlink(`/sys/dev/block/${majmin}`) : null;
			let part = link ? replace(link, /^.*\//, '') : '';
			if (match(part, /^(mmcblk[0-9]+p[0-9]+|nvme[0-9]+n[0-9]+p[0-9]+|sd[a-z]+[0-9]+)$/)) {
				let root = blockHardware(part);
				if (root.kind == 'eMMC')
					root.kind = 'eMMC firmware';
				return root;
			}
			let rootMtd = match(part, /^mtdblock([0-9]+)$/);
			if (rootMtd)
				return mtdHardware(rootMtd[1], nor);
			if (!emmc)
				for (let name in sort(keys(block)))
					if (match(name, /^ubiblock[0-9]+_[0-9]+$/))
						return ubiVolume(name, chip);
			return { kind: emmc ? 'eMMC firmware' : 'Firmware storage', model: emmc?.model ?? 'root device' };
		}
		if (match(device, /^\/dev\/loop/)) {
			let name = replace(device, /^\/dev\//, '');
			let backing = block[name]?.backing ?? '';
			// The f2fs overlay is a loop device on a partition ("/mmcblk0p7", "/sda3", "/nvme0n1p4"): the partition is the hardware.
			if (match(backing, /^\/?(mmcblk|nvme|sd)/))
				return blockHardware(replace(backing, /^\//, ''));
			return backing ? { kind: 'Loop', model: backing } : { kind: 'Loop device', model: name };
		}
		let name = replace(device, /^\/dev\//, '');
		if (match(name, /^(mmcblk|nvme|sd)/))
			return blockHardware(name);
		return { kind: 'Block storage', model: device };
	};
	for (let mount, item in byMount)
		if (mount != '/dev' && mount != '/tmp/.ujail' && !match(mount, /^\/sys|^\/proc|^\/dev\//)) {
			let hardware = null;
			if (item.fstype == 'tmpfs')
				hardware = { kind: 'Volatile RAM', model: 'System memory' };
			else if (item.fstype == 'overlay')
				hardware = backingHardware(byMount['/overlay']?.device ?? '/dev/loop0');
			else
				hardware = backingHardware(item.device, item.majmin);
			item.deviceSize = hardware.volumeSize
				?? (item.fstype == 'overlay' ? emmc?.size ?? block.loop0?.size ?? 0
				: item.device == '/dev/root' ? emmc?.size ?? 0
				: block[replace(item.device, /^\/dev\//, '')]?.size ?? 0);
			delete hardware.volumeSize;
			delete item.majmin;
			item.hardware = hardware;
			push(mounts, item);
		}
	return { ok: true, disks: [...disks(block), ...nandDisks(chip), ...norDisks(nor)], filesystems: sort(mounts, (a, b) => {
		let ar = a.mount == '/' ? 0 : a.mount == '/overlay' ? 1 : a.mount == '/tmp' ? 2 : 3;
		let br = b.mount == '/' ? 0 : b.mount == '/overlay' ? 1 : b.mount == '/tmp' ? 2 : 3;
		return ar - br || (a.mount == b.mount ? 0 : a.mount < b.mount ? -1 : 1);
	}) };
}

// Configuration backups live in per-id directories below BACKUP_ROOT (tmpfs). They hold every secret of the router, so the
// directories are private to root. BACKUP_CHUNK is the bytes of a download piece and the size the page uploads in (bytes),
// BACKUP_MAX the largest restore archive (bytes), BACKUP_FILES the most entries an archive may list, BACKUP_KEEP_SECONDS how long
// a backup directory may sit untouched before the next backup request removes it.
const BACKUP_ROOT = '/tmp/flab-backup';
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

// `id` when it is a well-formed backup id, else null.
function backup_id(id) {
	return type(id) == 'string' && match(id, BACKUP_ID) ? id : null;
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

// The `backup_create` method: writes a `sysupgrade -b` archive into a new private directory; { ok, id, size, name }.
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

// The `backup_download` method: one base64 chunk of the archive of { id } from byte { from }.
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

// A failed reply whose sentence holds values: the English `error`, plus the template and the values the page translates it from.
function invalid(key, vars) {
	let error = key;
	for (let name, value in vars)
		error = replace(error, `{${name}}`, `${value}`);
	return { ok: false, error, key, vars };
}

// The `backup_begin` method: reserves an upload of { size } bytes; { ok, id }.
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

// The `backup_upload` method: appends one chunk at offset { from }, which must be the size received so far; returns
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

// The `backup_inspect` method.
function backup_inspect(request) {
	return inspect_backup(request?.args?.id);
}

// The `backup_restore` method: inspects the upload again, then schedules `sysupgrade -r` and a reboot.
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

// The `backup_cancel` method: removes the directory of { id }.
function backup_cancel(request) {
	let id = backup_id(request?.args?.id);
	if (id == null)
		return { ok: false, error: 'The backup id is invalid.' };
	command_result(`rm -rf ${BACKUP_ROOT}/${id}`);
	return { ok: true };
}

//#region Access

const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const NULL_SESSION = /^0+$/;
const SSH_EVENTS = 20;
const SSH_LINES = 400;
const SSH_SOURCES = 5;
const DAY = 86400;

// The web sessions rpcd holds now, without their ids (an id is the credential): who signed in and how long the session lasts without activity.
// `ubus -S` prints one compact JSON object per session. The anonymous session every client has is left out.
function web_sessions() {
	let r = command_result('ubus -S call session list 2>/dev/null', { timeout: 5 });
	let out = [];
	for (let line in split(r.output ?? '', '\n')) {
		line = trim(line);
		if (line == '')
			continue;
		let s = json(line);
		if (type(s) != 'object' || match(s.ubus_rpc_session ?? '', NULL_SESSION))
			continue;
		push(out, { user: s.data?.username ?? null, expires_in: s.expires ?? null });
	}
	return sort(out, (a, b) => (b.expires_in ?? 0) - (a.expires_in ?? 0));
}

// The time of a logread line (`match` of the timestamp part of the line, in logread's format) as seconds since the epoch.
function log_time(m) {
	return timelocal({ year: +m[6], mon: MONTHS[m[1]] ?? 1, mday: +m[2], hour: +m[3], min: +m[4], sec: +m[5], isdst: -1 });
}

// One dropbear sign-in line of the system log as an event, or null when it is neither a success nor a failure.
// { t, ok, user, method, from } (`user` is null when the attempt named none the log shows; `from` is the address without the port).
function parse_ssh(line) {
	let m = match(line, /^[A-Za-z]{3} ([A-Za-z]{3}) +([0-9]+) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4}) [a-z0-9]+\.[a-z]+ dropbear\[[0-9]+\]: (.*)$/);
	if (!m)
		return null;
	let t = log_time(m);
	let text = m[7];
	let host = (from) => replace(from, /:[0-9]+$/, '');
	let a = match(text, /^(Pubkey|Password) auth succeeded for '([^']*)'.* from ([^ ]+)$/);
	if (a)
		return { t, ok: true, user: a[2], method: lc(a[1]), from: host(a[3]) };
	a = match(text, /^Bad password attempt for '([^']*)' from ([^ ]+)$/);
	if (a)
		return { t, ok: false, user: a[1], method: 'password', from: host(a[2]) };
	a = match(text, /^Login attempt for nonexistent user( \('([^']*)'\))? from ([^ ]+)$/);
	if (a)
		return { t, ok: false, user: a[2], method: 'password', from: host(a[3]), unknown_user: true };
	return null;
}

// The recent SSH sign-ins (newest first) and failures the log holds: the last events, how many failures there are in the log and in the last 24 hours, and the
// addresses that failed most. The log is logd's ring buffer, so it only goes back as far as that buffer does (`since` is the time of the oldest event it holds).
function ssh_access() {
	let r = command_result(`logread -e dropbear 2>/dev/null | grep -E "auth succeeded|Bad password attempt|nonexistent user" | tail -n ${SSH_LINES}`, { timeout: 10 });
	let events = [], failed = 0, failed_24h = 0, sources = {};
	let now = time();
	for (let line in split(r.output ?? '', '\n')) {
		let e = parse_ssh(line);
		if (!e)
			continue;
		push(events, e);
		if (e.ok)
			continue;
		failed++;
		if (now - e.t < DAY)
			failed_24h++;
		let s = (sources[e.from] ??= { from: e.from, count: 0, last: 0 });
		s.count++;
		s.last = max(s.last, e.t);
	}
	let top = sort(values(sources), (a, b) => b.count - a.count || b.last - a.last);
	return {
		events: slice(reverse(events), 0, SSH_EVENTS),
		failed, failed_24h,
		sources: slice(top, 0, SSH_SOURCES),
		since: length(events) ? events[0].t : null,
	};
}

// The sign-in page's own reports (see signin() and signin_failed()) as events: { t, ok, user, method: 'web page', from: null }.
function parse_web(line) {
	let m = match(line, /^[A-Za-z]{3} ([A-Za-z]{3}) +([0-9]+) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4}) [a-z0-9]+\.[a-z]+ flab-ui\[[0-9]+\]: web sign-in( failed)?: user=([^ ]+)/);
	if (!m)
		return null;
	return { t: log_time(m), ok: !m[7], user: m[8] == 'invalid' ? null : m[8], method: 'web page', from: null };
}

// The web sign-ins the page reported and the log still holds, newest first, with the failure counts. Neither rpcd nor uhttpd logs a sign-in, so these come only from
// the page: they have no address, and someone who calls /ubus without the page is not in them.
function web_access() {
	let r = command_result('logread -e flab-ui 2>/dev/null | grep "web sign-in" | tail -n 200', { timeout: 10 });
	let events = [], failed = 0, failed_24h = 0, now = time();
	for (let line in split(r.output ?? '', '\n')) {
		let e = parse_web(line);
		if (!e)
			continue;
		push(events, e);
		if (e.ok)
			continue;
		failed++;
		if (now - e.t < DAY)
			failed_24h++;
	}
	return { events: slice(reverse(events), 0, SSH_EVENTS), failed, failed_24h };
}

// Who has access to the router now and lately: the open web sessions, the sign-ins the page reported and the SSH ones.
function access() {
	return { sessions: web_sessions(), web: web_access(), ssh: ssh_access(), now: time() };
}

//#region Sign-in reports

const SIGNIN_NAME = /^[A-Za-z0-9._@-]{1,32}$/;
const SIGNIN_RATE_FILE = '/tmp/flab-signin-failed';
const SIGNIN_FAILED_PER_MINUTE = 10;

// A user name as the log shows it: only plain characters, at most 32 of them; anything else is "invalid", so a caller cannot put its own text in the log.
function signin_name(request) {
	let name = request?.args?.user;
	return type(name) == 'string' && match(name, SIGNIN_NAME) ? name : 'invalid';
}

// Writes a line to the system log under the "flab-ui" tag (authpriv).
function note(priority, text) {
	openlog('flab-ui', LOG_PID, LOG_AUTHPRIV);
	syslog(priority, text);
}

// The page reports that `user` signed in (the call has the new session, so only a signed-in browser can make it).
function signin(request) {
	note(LOG_NOTICE, `web sign-in: user=${signin_name(request)} (reported by the sign-in page)`);
	return { ok: true };
}

// The page reports a refused sign-in. Anyone can make this call, so it writes at most SIGNIN_FAILED_PER_MINUTE lines a minute (one more line says the rest were left out)
// and never anything but the name above.
function signin_failed(request) {
	let minute = int(time() / 60);
	let seen = split(trim(readfile(SIGNIN_RATE_FILE) ?? ''), ' ');
	let count = int(seen[0]) == minute ? int(seen[1]) : 0;
	writefile(SIGNIN_RATE_FILE, `${minute} ${count + 1}`);
	if (count > SIGNIN_FAILED_PER_MINUTE)
		return { ok: false, limited: true };
	if (count == SIGNIN_FAILED_PER_MINUTE) {
		note(LOG_WARNING, 'web sign-in failed: user=invalid (further reports this minute are not logged)');
		return { ok: false, limited: true };
	}
	note(LOG_WARNING, `web sign-in failed: user=${signin_name(request)} (reported by the sign-in page)`);
	return { ok: true };
}

//#endregion

//#endregion

//#region Certificates & ACME

const CERT_PATH_RE = /^\/[A-Za-z0-9_.\/-]{1,240}$/;

// Civil date (year, month 1..12, day 1..31) -> days since Unix epoch (Howard Hinnant algorithm); avoids timezone drift.
function civil_days(y, m, d) {
	y -= m <= 2 ? 1 : 0;
	let era = int(y / 400);
	let yoe = y - era * 400;
	let doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
	let doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}

// Parses OpenSSL GMT timestamp ("Jan 22 21:02:03 2027 GMT") into UTC epoch seconds, or null.
function parse_x509_time(text) {
	let m = match(trim(text ?? ''), /^([A-Z][a-z]{2})[ ]+([0-9]{1,2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4})/);
	if (!m || !MONTHS[m[1]])
		return null;
	let days = civil_days(+m[6], MONTHS[m[1]], +m[2]);
	return days * 86400 + (+m[3]) * 3600 + (+m[4]) * 60 + (+m[5]);
}

// Reads public metadata of one X.509 certificate via `openssl x509`; never reads private key files.
function inspect_cert(path, used_by) {
	if (!one_line(path) || !match(path, CERT_PATH_RE) || index(path, '..') >= 0 || match(path, /\.key$/i))
		return null;
	let st = stat(path);
	if (!st || st.type != 'file')
		return null;
	let r = command_result(`openssl x509 -in '${path}' -noout -subject -issuer -dates -ext subjectAltName -text 2>/dev/null`, { timeout: 6, max_output: 65536 });
	if (!r.ok || !r.output)
		return null;
	let text = r.output;
	let subj = match(text, /subject=([^\n]+)/)?.[1] ?? '';
	let iss = match(text, /issuer=([^\n]+)/)?.[1] ?? '';
	let nb = match(text, /notBefore=([^\n]+)/)?.[1] ?? '';
	let na = match(text, /notAfter=([^\n]+)/)?.[1] ?? '';
	let nb_t = parse_x509_time(nb), na_t = parse_x509_time(na);
	let now = time();
	let days_left = na_t != null ? int((na_t - now) / 86400) : null;
	let sans = [];
	let san_block = match(text, /X509v3 Subject Alternative Name:[^\n]*\n[ \t]*([^\n]+)/);
	if (san_block) {
		for (let item in split(san_block[1], ',')) {
			let v = trim(replace(trim(item), /^(DNS|IP Address):/, ''));
			if (v != '' && index(sans, v) < 0)
				push(sans, v);
		}
	}
	let pk_alg = match(text, /Public Key Algorithm: ([^\n]+)/)?.[1] ?? '';
	let pk_bits = match(text, /Public-Key: \(([0-9]+) bit\)/)?.[1];
	let asn1 = match(text, /ASN1 OID: ([^\n]+)/)?.[1];
	let key_info = match(pk_alg, /ecPublicKey/i)
		? `EC ${asn1 ?? (pk_bits ? pk_bits + '-bit' : '')}`
		: match(pk_alg, /rsa/i)
			? `RSA ${pk_bits ? pk_bits + '-bit' : ''}`
			: trim(pk_alg);
	let cn = match(subj, /CN ?= ?([^,/\n]+)/)?.[1] ?? trim(subj);
	let issuer_cn = match(iss, /O ?= ?([^,/\n]+)/)?.[1] ?? match(iss, /CN ?= ?([^,/\n]+)/)?.[1] ?? trim(iss);
	return {
		path,
		cn: trim(cn),
		subject: trim(subj),
		issuer: trim(issuer_cn),
		self_signed: trim(subj) != '' && trim(subj) == trim(iss),
		not_before: nb_t,
		not_after: na_t,
		days_left,
		expired: na_t != null && na_t <= now,
		sans,
		key_info: trim(key_info),
		used_by,
	};
}

// The display name and option variable names of an acme.sh DNS API script, from the `*_info` text at its head:
// { id, name, options }.
function read_dns_provider(path, id) {
	let fd = open(path, 'r');
	if (!fd) return { id, name: id, options: [] };
	let head = fd.read(900) ?? '';
	fd.close();
	let name = id;
	let options = [];
	let in_info = false;
	let in_opts = false;
	for (let line in split(head, '\n')) {
		if (!in_info) {
			let m = match(line, /_info=['"](.*)$/);
			if (m) {
				in_info = true;
				let first = trim(replace(m[1], /['"]$/, ''));
				if (length(first)) name = first;
				if (match(m[1], /['"]$/)) break;
			}
			continue;
		}
		if (match(line, /^['"][ \t]*$/)) break;
		if (match(line, /^Options(Alt)?:/)) { in_opts = true; continue; }
		if (match(line, /^[A-Za-z]+:/)) { in_opts = false; continue; }
		if (in_opts) {
			let om = match(line, /^[ \t]+([A-Za-z0-9_]+)/);
			if (om && length(options) < 10 && index(options, om[1]) < 0)
				push(options, om[1]);
		}
	}
	return { id, name, options };
}

// The `certs` method: TLS certificates from uhttpd, /etc/ssl/acme and /etc/acme, the cert/key pairs uhttpd can use and
// the acme configuration (credential variable names only, never their values).
function certs() {
	let by_real = {};
	let add = (path, label) => {
		if (!one_line(path) || !match(path, CERT_PATH_RE) || index(path, '..') >= 0 || match(path, /\.(key|csr|conf)$/i))
			return;
		let real = realpath(path) ?? path;
		let entry = (by_real[real] ??= { path, used_by: [] });
		if (label && index(entry.used_by, label) < 0)
			push(entry.used_by, label);
	};

	let uh = uci_all('uhttpd');
	for (let name, s in uh) {
		if (s['.type'] == 'uhttpd' && s.cert)
			add(s.cert, `uhttpd (${name})`);
	}

	for (let f in sort(lsdir('/etc/ssl/acme') ?? [])) {
		if (match(f, /\.fullchain\.crt$/) || (match(f, /\.crt$/) && !match(f, /\.(ca|chain)\.crt$/)))
			add(`/etc/ssl/acme/${f}`, 'ACME');
	}

	let acme_uci = uci_all('acme');
	let acme_certs = [];
	let account_email = null;
	let global_section = null;
	let acme_debug = false;
	for (let name, s in acme_uci) {
		if (s['.type'] == 'acme' && !global_section) {
			global_section = name;
			account_email = s.account_email ?? null;
			acme_debug = s.debug == '1';
		}
		if (s['.type'] == 'cert') {
			let domains = as_list(s.domains);
			// Expose only credential variable names (before '='), never secret values.
			let cred_names = [];
			for (let line in as_list(s.credentials)) {
				let eq = index(line, '=');
				let k = eq > 0 ? trim(substr(line, 0, eq)) : '';
				if (k != '' && index(cred_names, k) < 0) push(cred_names, k);
			}
			let kt = s.key_type;
			if (!kt && s.keylength)
				kt = index(s.keylength, 'ec-') == 0 ? replace(s.keylength, /^ec-/, 'ec') : `rsa${s.keylength}`;
			let legacy_options = [];
			if (s.keylength != null) push(legacy_options, 'keylength');
			if (s.use_staging != null) push(legacy_options, 'use_staging');
			push(acme_certs, {
				name,
				enabled: s.enabled != '0',
				staging: s.staging == '1' || s.use_staging == '1',
				domains,
				key_type: kt ?? 'ec256',
				validation_method: s.validation_method ?? (s.dns ? 'dns' : 'webroot'),
				dns: s.dns ?? null,
				days: s.days ?? null,
				calias: s.calias ?? null,
				dalias: s.dalias ?? null,
				acme_server: s.acme_server ?? null,
				dns_wait: s.dns_wait ?? null,
				listen_port: s.listen_port ?? null,
				credential_names: cred_names,
				legacy_options,
			});
			if (s.enabled != '0' && length(domains)) {
				let main = domains[0];
				for (let p in [`/etc/acme/${main}_ecc/fullchain.cer`, `/etc/acme/${main}/fullchain.cer`])
					if (stat(p)) add(p, `acme (${name})`);
			}
		}
	}

	let dns_providers = [];
	for (let f in sort(lsdir('/usr/lib/acme/client/dnsapi') ?? [])) {
		let m = match(f, /^(dns_[A-Za-z0-9_-]+)\.sh$/);
		if (m) push(dns_providers, read_dns_provider(`/usr/lib/acme/client/dnsapi/${f}`, m[1]));
	}
	dns_providers = sort(dns_providers, (a, b) => {
		let la = lc(a.name), lb = lc(b.name);
		return la < lb ? -1 : la > lb ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	});

	// Discover usable cert/key pairs for the uhttpd TLS picker (never reading key contents).
	let cert_pairs = [];
	for (let f in sort(lsdir('/etc/ssl/acme') ?? [])) {
		let m = match(f, /^(.+)\.fullchain\.crt$/);
		if (!m) continue;
		let cp = `/etc/ssl/acme/${f}`;
		let kp = `/etc/ssl/acme/${m[1]}.key`;
		if (stat(kp))
			push(cert_pairs, { label: `ACME · ${m[1]}`, cert: cp, key: kp });
	}
	if (stat('/etc/uhttpd.crt') && stat('/etc/uhttpd.key'))
		push(cert_pairs, { label: 'uhttpd default (/etc/uhttpd.crt)', cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key' });

	let list = [];
	let by_cert = {};
	for (let real, meta in by_real) {
		let info = inspect_cert(meta.path, meta.used_by);
		if (!info) continue;
		// Deduplicate identical cert copies (e.g. .crt, .fullchain.crt, fullchain.cer) by subject + expiry.
		let key = `${info.subject}|${info.not_after ?? ''}`;
		if (by_cert[key]) {
			for (let u in info.used_by)
				if (index(by_cert[key].used_by, u) < 0)
					push(by_cert[key].used_by, u);
		} else {
			by_cert[key] = info;
			push(list, info);
		}
	}
	list = sort(list, (a, b) => (a.days_left ?? 99999) - (b.days_left ?? 99999));

	return {
		generated: time(),
		openssl: trim(command_result('command -v openssl 2>/dev/null', { timeout: 3 }).output ?? '') != '',
		acme: {
			installed: stat('/etc/init.d/acme') != null,
			global_section,
			account_email,
			debug: acme_debug,
			dns_providers,
			configs: sort(acme_certs, (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
		},
		cert_pairs,
		certs: list,
	};
}

// The `acme_renew` method: runs `/etc/init.d/acme renew`.
function acme_renew() {
	if (!stat('/etc/init.d/acme'))
		return { ok: false, output: '', error: 'ACME service is not installed.' };
	let r = command_result('/etc/init.d/acme renew 2>&1', { timeout: 15 });
	return { ok: r.ok, output: trim(r.output ?? ''), error: r.ok ? null : (trim(r.output ?? '') || 'ACME renewal failed.') };
}

// The `acme_abort` method: stops a renewal in progress.
function acme_abort() {
	if (!stat('/etc/init.d/acme'))
		return { ok: false, output: '', error: 'ACME service is not installed.' };
	let r = command_result('/etc/init.d/acme abort 2>&1', { timeout: 10 });
	return { ok: r.ok, output: trim(r.output ?? ''), error: r.ok ? null : (trim(r.output ?? '') || 'ACME abort failed.') };
}

//#endregion

//#region Remote access (Dropbear, authorized_keys, uhttpd posture)

const AUTH_KEYS_PATH = '/etc/dropbear/authorized_keys';
const SSH_KEY_RE = /^(ssh-ed25519|sk-ssh-ed25519@openssh\.com|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ecdsa-sha2-nistp256@openssh\.com|ssh-rsa|ssh-mldsa44-ed25519) ([A-Za-z0-9+\/=]+)( (.*))?$/;

// How strong an SSH key type is: good, fair or weak.
function key_strength(ktype) {
	if (ktype == 'ssh-mldsa44-ed25519' || match(ktype, /^sk-/) || ktype == 'ecdsa-sha2-nistp384' || ktype == 'ecdsa-sha2-nistp521')
		return 'good';
	if (ktype == 'ssh-ed25519' || ktype == 'ecdsa-sha2-nistp256' || ktype == 'ssh-rsa')
		return 'fair';
	return 'weak';
}

// The keys of dropbear's authorized_keys as [{ index, type, key, comment, strength, raw }].
function parse_authorized_keys() {
	let raw = readfile(AUTH_KEYS_PATH, 65536) ?? '';
	let out = [];
	let idx = 0;
	for (let line in split(raw, '\n')) {
		let t = trim(line);
		if (t == '' || substr(t, 0, 1) == '#')
			continue;
		let m = match(t, /^([A-Za-z0-9@._-]+)[ \t]+([A-Za-z0-9+\/=]+)([ \t]+(.*))?$/);
		if (!m) {
			push(out, { index: idx++, type: 'other', key: substr(t, 0, 24), comment: '', strength: 'weak', raw: t });
			continue;
		}
		push(out, {
			index: idx++,
			type: m[1],
			key: m[2],
			comment: trim(m[4] ?? ''),
			strength: key_strength(m[1]),
			raw: t,
		});
	}
	return out;
}

// The `access_config` method: dropbear and uhttpd settings that matter for remote access, and the authorized keys.
function access_config() {
	let db_all = uci_all('dropbear');
	let dropbear = [];
	for (let name, s in db_all) {
		if (s['.type'] != 'dropbear')
			continue;
		push(dropbear, {
			section: name,
			port: s.Port ?? '22',
			interface: s.Interface ?? '',
			password_auth: s.PasswordAuth != 'off' && s.PasswordAuth != '0',
			root_password_auth: s.RootPasswordAuth != 'off' && s.RootPasswordAuth != '0',
		});
	}
	let uh_all = uci_all('uhttpd');
	let uhttpd = [];
	for (let name, s in uh_all) {
		if (s['.type'] != 'uhttpd')
			continue;
		push(uhttpd, {
			section: name,
			listen_http: as_list(s.listen_http),
			listen_https: as_list(s.listen_https),
			redirect_https: s.redirect_https == '1',
			rfc1918_filter: s.rfc1918_filter == '1',
			cert: s.cert ?? null,
		});
	}
	return {
		generated: time(),
		dropbear,
		uhttpd,
		authorized_keys: parse_authorized_keys(),
	};
}

// The `ssh_keys_save` method: validates { keys } and atomically replaces authorized_keys; { ok, count }.
function ssh_keys_save(request) {
	let raw_keys = request?.args?.keys;
	if (type(raw_keys) != 'array')
		return { ok: false, error: 'keys must be an array of SSH public key lines.' };
	if (length(raw_keys) > 100)
		return { ok: false, error: 'At most 100 SSH keys are allowed.' };
	let clean = [];
	for (let i = 0; i < length(raw_keys); i++) {
		let line = raw_keys[i];
		if (!one_line(line))
			return invalid('Key #{n} must be a single line.', { n: i + 1 });
		line = trim(line);
		if (line == '')
			continue;
		let km = match(line, SSH_KEY_RE);
		if (length(line) > 4096 || !km || length(km[2]) < 32 || length(km[2]) > 2048)
			return invalid('Key #{n} is not a supported OpenSSH public key.', { n: i + 1 });
		if (match(line, /[[:cntrl:]]/))
			return invalid('Key #{n} contains invalid control characters.', { n: i + 1 });
		push(clean, line);
	}
	let body = length(clean) ? join('\n', clean) + '\n' : '';
	let tmp = `${AUTH_KEYS_PATH}.flab.tmp`;
	if (!writefile(tmp, body))
		return { ok: false, error: 'Could not write temporary authorized_keys file.' };
	chmod(tmp, 0600);
	if (!rename(tmp, AUTH_KEYS_PATH)) {
		unlink(tmp);
		return { ok: false, error: 'Could not replace authorized_keys.' };
	}
	return { ok: true, count: length(clean) };
}

//#endregion

//#region Scheduled tasks (cron), Startup (/etc/rc.local), Password & Reboot

const CRONTAB_PATH = '/etc/crontabs/root';
const RCLOCAL_PATH = '/etc/rc.local';
const CRON_FIELD_RE = /^(\*|[0-9]+(-[0-9]+)?)(\/[1-9][0-9]*)?(,(\*|[0-9]+(-[0-9]+)?)(\/[1-9][0-9]*)?)*$/;
const CRON_SPECIAL_RE = /^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$/;

// Whether a crontab line has a valid schedule (five fields or an @keyword) followed by a command.
function valid_cron_line(line) {
	let parts = split(line, /[ \t]+/);
	if (length(parts) >= 2 && match(parts[0], CRON_SPECIAL_RE))
		return true;
	if (length(parts) < 6)
		return false;
	for (let i = 0; i < 5; i++)
		if (!match(parts[i], CRON_FIELD_RE))
			return false;
	return true;
}

// The `tasks` method: root's crontab, /etc/rc.local and whether crond runs.
function tasks() {
	let cron_running = trim(command_result('pidof crond 2>/dev/null', { timeout: 3 }).output ?? '') != '';
	return {
		generated: time(),
		cron_running,
		crontab: readfile(CRONTAB_PATH, 65536) ?? '',
		rc_local: readfile(RCLOCAL_PATH, 65536) ?? '',
	};
}

// The `cron_save` method: validates and atomically replaces root's crontab, then reloads cron.
function cron_save(request) {
	let content = request?.args?.content;
	if (type(content) != 'string')
		return { ok: false, error: 'content must be a string.' };
	if (length(content) > 32768)
		return { ok: false, error: 'Crontab exceeds 32 KiB limit.' };
	if (index(content, '\0') >= 0)
		return { ok: false, error: 'Crontab contains invalid NUL bytes.' };
	let norm = replace(content, /\r\n/g, '\n');
	norm = replace(norm, /\r/g, '\n');
	let lines = split(norm, '\n');
	for (let i = 0; i < length(lines); i++) {
		let t = trim(lines[i]);
		if (t == '' || substr(t, 0, 1) == '#')
			continue;
		if (!valid_cron_line(t))
			return invalid('Invalid cron expression on line {n}.', { n: i + 1 });
	}
	if (length(norm) > 0 && substr(norm, length(norm) - 1, 1) != '\n')
		norm += '\n';
	mkdir('/etc/crontabs', 0755);
	let tmp = `${CRONTAB_PATH}.flab.tmp`;
	if (!writefile(tmp, norm))
		return { ok: false, error: 'Could not write temporary crontab file.' };
	chmod(tmp, 0600);
	if (!rename(tmp, CRONTAB_PATH)) {
		unlink(tmp);
		return { ok: false, error: 'Could not replace crontab.' };
	}
	if (stat('/etc/init.d/cron')) {
		let r = command_result('/etc/init.d/cron reload 2>&1 || /etc/init.d/cron restart 2>&1', { timeout: 10 });
		if (!r.ok)
			return { ok: true, warning: trim(r.output ?? '') || 'Saved crontab, but cron reload returned an error.' };
	}
	return { ok: true };
}

// The `startup_save` method: atomically replaces /etc/rc.local.
function startup_save(request) {
	let content = request?.args?.content;
	if (type(content) != 'string')
		return { ok: false, error: 'content must be a string.' };
	if (length(content) > 32768)
		return { ok: false, error: 'Startup script exceeds 32 KiB limit.' };
	if (index(content, '\0') >= 0)
		return { ok: false, error: 'Startup script contains invalid NUL bytes.' };
	let norm = replace(content, /\r\n/g, '\n');
	norm = replace(norm, /\r/g, '\n');
	if (length(norm) > 0 && substr(norm, length(norm) - 1, 1) != '\n')
		norm += '\n';
	let tmp = `${RCLOCAL_PATH}.flab.tmp`;
	if (!writefile(tmp, norm))
		return { ok: false, error: 'Could not write temporary /etc/rc.local file.' };
	chmod(tmp, 0755);
	if (!rename(tmp, RCLOCAL_PATH)) {
		unlink(tmp);
		return { ok: false, error: 'Could not replace /etc/rc.local.' };
	}
	return { ok: true };
}

// The `password_set` method: sets the root password through /bin/passwd's standard input.
function password_set(request) {
	let pw = request?.args?.password;
	if (type(pw) != 'string')
		return { ok: false, error: 'password must be a string.' };
	if (length(pw) < 8 || length(pw) > 128)
		return { ok: false, error: 'Password must be between 8 and 128 characters.' };
	if (match(pw, /[[:cntrl:]]/))
		return { ok: false, error: 'Password cannot contain control or newline characters.' };
	let p = popen('/bin/passwd root >/dev/null 2>&1', 'w');
	if (!p)
		return { ok: false, error: 'Could not start /bin/passwd.' };
	p.write(`${pw}\n${pw}\n`);
	let rc = p.close();
	if (rc != 0)
		return { ok: false, error: 'passwd failed to update the root password.' };
	note(LOG_NOTICE, 'root password changed via flab-ui');
	return { ok: true };
}

// The `reboot` method: reboots two seconds later, so the reply leaves first.
function do_reboot() {
	note(LOG_NOTICE, 'router reboot requested via flab-ui');
	command_result('(sleep 2 && reboot) >/dev/null 2>&1 </dev/null &', { timeout: 5 });
	return { ok: true };
}

//#endregion

// rpcd registration: ubus object flab.system.
return deferred({
	'flab.system': {
		// CPU counters and load.
		cpu: { call: collect },
		// Identifier and list of the installed web files.
		build: { call: build },
		// Optional module manifests and language packs.
		modules: { call: modules },
		// TLS certificates and the acme configuration.
		certs: { call: certs },
		acme_renew: { call: acme_renew },
		acme_abort: { call: acme_abort },
		// Remote-access settings and authorized SSH keys.
		access_config: { call: access_config },
		ssh_keys_save: { args: { keys: [] }, call: ssh_keys_save },
		// Crontab and rc.local.
		tasks: { call: tasks },
		cron_save: { args: { content: '' }, call: cron_save },
		startup_save: { args: { content: '' }, call: startup_save },
		password_set: { args: { password: '' }, call: password_set },
		reboot: { call: do_reboot },
		// Restart the NTP client.
		ntp_sync: { call: ntp_sync },
		// Disks, flash and mounted filesystems.
		storage: { call: storage },
		// Web sessions and recent web and SSH sign-ins.
		access: { call: access },
		// Sign-in reports written to the system log.
		signin: { args: { user: '' }, call: signin },
		signin_failed: { args: { user: '' }, call: signin_failed },
		// Configuration backup download, and upload, check and restore.
		backup_create: { call: backup_create },
		backup_download: { args: { id: '', from: 0 }, call: backup_download },
		backup_begin: { args: { size: 0 }, call: backup_begin },
		backup_upload: { args: { id: '', from: 0, total: 0, data: '' }, call: backup_upload },
		backup_inspect: { args: { id: '' }, call: backup_inspect },
		backup_restore: { args: { id: '' }, call: backup_restore },
		backup_cancel: { args: { id: '' }, call: backup_cancel },
	},
});
