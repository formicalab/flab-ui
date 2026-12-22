// The Storage section of the Overview: the physical disks (health, activity, how they are divided) and what is mounted where.
import { h } from '../../core/dom.js';
import { badge, cardHead, datagrid, datagridItem } from '../../core/ui.js';
import { fmtBytes } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import { chip, progress } from './parts.js';

// Colors of the partition map, in order: a partition keeps its color in the bar and in the legend.
const PART_COLORS = ['blue', 'azure', 'indigo', 'purple', 'pink', 'orange', 'teal', 'green'];

// What a disk says about its own health: { badge: [text, kind], plain: a sentence, tip }. eMMC reports a wear estimate (JEDEC life-time and pre-EOL
// registers); raw NAND (UBI) has no wear gauge, so its health is the bad blocks against the spare reserve and the uncorrectable ECC errors.
function diskHealth(d) {
  const worn = d.wear?.worst, nand = d.nand;
  if (nand) {
    const exhausted = nand.reserved > 0 && nand.bad >= nand.reserved;
    const low = nand.reserved > 0 && nand.bad * 4 >= nand.reserved * 3;
    const [text, kind] = nand.failures > 0 ? [t('ECC failures'), 'danger'] : exhausted ? [t('no spare blocks left'), 'danger'] : low ? [t('few spare blocks left'), 'warning'] : nand.bad != null ? [t('spare blocks ok'), 'success'] : ['', ''];
    return { badge: text ? [text, kind] : null, tip: t('Bad blocks against UBI\'s spare reserve, and uncorrectable ECC errors. Raw NAND has no wear gauge; the erase count shows its most-worn block.') };
  }
  const tip = t('The device\'s own wear estimate (JEDEC life-time and pre-EOL registers). It does not detect bad blocks, read errors or data corruption.');
  if (d.eol && d.eol !== 'normal') return { badge: [t('end of life: {eol}', { eol: d.eol }), 'danger'], tip, plain: t('The disk reports its end-of-life state as "{eol}": plan a replacement.', { eol: d.eol }) };
  if (worn?.to != null && worn.to >= 80) return { badge: [t('wearing out'), 'warning'], tip, plain: t('The disk reports {from}–{to}% of its rated writes used: keep a backup and plan a replacement.', { from: worn.from, to: worn.to }) };
  if (worn || d.eol) return { badge: [t('wear normal'), 'success'], tip, plain: worn?.to == null ? t('The disk reports its wear as normal.') : t('The disk reports it has used {from}–{to}% of its rated life, which is normal.', { from: worn.from, to: worn.to }) };
  return { badge: null, tip, plain: t('This disk does not report wear information.') };
}

// A titled column of a disk panel.
const diskColumn = (title, ...body) => h('div', { className: 'col-md' }, h('div', { className: 'subheader mb-2' }, title), ...body);

// The "Health" column: how worn the disk is (a bar and a sentence), or for raw NAND its spare blocks and ECC counters.
function healthColumn(d, health) {
  const worn = d.wear?.worst, nand = d.nand;
  if (nand) {
    const spare = nand.reserved > 0 ? Math.min(100, nand.bad / nand.reserved * 100) : 0;
    return diskColumn(t('Health'), h('div', { className: 'vstack gap-2' },
      nand.bad != null ? [progress(t('Spare blocks used'), spare, spare >= 75 ? 'bg-danger' : spare >= 50 ? 'bg-warning' : 'bg-success', 'progress'),
        h('div', { className: 'small' }, `${tn('{n} bad block', '{n} bad blocks', nand.bad)}${nand.reserved != null ? ` ${t('of {n} spare', { n: nand.reserved })}` : ''}`)] : null,
      h('div', { className: 'text-secondary small' }, t('ECC: {corrected} corrected · {failed} failed', { corrected: nand.corrected, failed: nand.failures })),
      nand.maxErase != null ? h('div', { className: 'text-secondary small' }, t('Most-worn block: {n} erase cycles', { n: nand.maxErase })) : null));
  }
  const level = d.eol && d.eol !== 'normal' ? 'bg-danger' : worn?.to != null && worn.to >= 80 ? 'bg-warning' : 'bg-success';
  return diskColumn(t('Health'), h('div', { className: 'vstack gap-2' },
    worn ? [progress(t('Life used'), worn.to ?? 100, level, 'progress'), h('div', { className: 'small' }, h('b', {}, worn.to == null ? t('over 100%') : `${worn.from}–${worn.to}%`), ' ', t('of its rated life used'))] : null,
    h('div', { className: 'text-secondary small' }, health.plain)));
}

// The "Activity since boot" column: what was written to and read from the disk, as the figures that matter.
const activityColumn = d => d.written == null && d.read == null ? null : diskColumn(t('Since boot'), h('div', { className: 'vstack gap-2' },
  d.written != null ? h('div', { title: d.discarded ? t('Excludes {size} of discards (e.g. the overlay format) that the eMMC counts as writes', { size: fmtBytes(d.discarded) }) : t('Data written to the disk') },
    h('div', { className: 'h3 mb-0' }, fmtBytes(d.written)), h('div', { className: 'text-secondary small' }, t('written'))) : null,
  d.read != null ? h('div', {}, h('div', { className: 'h3 mb-0' }, fmtBytes(d.read)), h('div', { className: 'text-secondary small' }, t('read'))) : null));

// The partition (or UBI volume) map: one bar split in proportion to the sizes, and a legend naming each part with its size.
function partitionMap(d, onPartition = new Map()) {
  const parts = d.partitions ?? [];
  if (!parts.length) return null;
  const total = d.size || parts.reduce((n, p) => n + p.size, 0);
  const color = i => PART_COLORS[i % PART_COLORS.length];
  const bars = parts.map((p, i) => {
    const w = Math.max(0.6, Math.min(100, p.size / total * 100));
    const bar = h('div', { className: 'progress progress-lg', style: `width:${w.toFixed(2)}%`, role: 'progressbar', ariaLabel: `${p.label || p.name} ${fmtBytes(p.size)}`, title: `${p.label || p.name} · ${fmtBytes(p.size)} · ${p.name}` },
      h('div', { className: `progress-bar bg-${color(i)}` }));
    bar.setAttribute('aria-valuenow', w.toFixed(1));
    return bar;
  });
  return h('div', {},
    h('div', { className: 'subheader mb-2' }, d.nand ? t('How the flash is divided (UBI volumes)') : t('How the disk is divided (partitions)')),
    h('div', { className: 'progress-stacked mb-3' }, bars),
    // Each entry is a small column: the name with its colored dot, then the kernel device and the size under it, then the mount points it holds.
    h('div', { className: 'd-flex flex-wrap column-gap-4 row-gap-3' }, parts.map((p, i) =>
      h('div', { title: p.name },
        h('span', { className: `legend legend-${color(i)} fw-medium` }, h('span', { className: 'legend-dot' }), p.label || p.name),
        h('div', { className: 'text-secondary small ps-4' }, p.label ? [h('span', { className: 'font-monospace' }, p.name), ' · '] : null, fmtBytes(p.size)),
        onPartition.has(p.name) ? h('div', { className: 'text-secondary small ps-4' }, t('holds {mounts}', { mounts: onPartition.get(p.name).join(', ') })) : null))));
}

// One physical disk as a card: what it is and its health in the header, then health, activity and identity side by side, then how it is divided (with the mount points each partition holds).
function diskPanel(d, onPartition) {
  const health = diskHealth(d);
  // sysfs `fwrev` of an eMMC is the hex of an 8-byte field; the trailing zero bytes ("00") are padding.
  const fw = d.firmware?.replace(/(?:00)+$/, '');
  return h('div', { className: 'card ov-disk' },
    cardHead({ iconName: 'hdd-stack', title: [d.vendor, d.model].filter(Boolean).join(' ') || d.name, subtitle: d.nand ? d.name : `/dev/${d.name}`,
      end: [badge(d.kind, 'info'), d.cell ? chip(d.cell) : null, d.rotational ? chip(t('spinning disk')) : null, d.readonly ? chip(t('read-only')) : null,
        health.badge ? h('span', { title: health.tip }, badge(...health.badge)) : null] }),
    h('div', { className: 'card-body vstack gap-4' },
      h('div', { className: 'row g-4' },
        healthColumn(d, health), activityColumn(d),
        diskColumn(t('The disk'), datagrid([
          datagridItem(t('Capacity'), d.size ? fmtBytes(d.size) : '–'),
          d.date ? datagridItem(t('Made'), d.date, { tooltip: t('Manufacturing date') }) : null,
          fw ? datagridItem(t('Firmware'), fw) : null,
          d.erase ? datagridItem(d.nand ? t('Erase block') : t('Erase unit'), fmtBytes(+d.erase), { tooltip: t('The smallest amount of flash that can be erased at once') }) : null],
        { width: '7rem', padding: '.75rem' }))),
      partitionMap(d, onPartition)));
}

// What a mount point is for, in plain words, from where it is mounted and what kind of filesystem it is.
function mountRole(fs) {
  if (fs.mount === '/rom') return t('The read-only firmware image');
  if (fs.mount === '/overlay') return t('The writable flash layer: settings and installed packages');
  if (fs.mount === '/' && fs.fstype === 'overlay') return t('System files plus your changes (settings, packages)');
  if (fs.fstype === 'tmpfs') return fs.mount === '/tmp' ? t('Temporary files, kept in RAM and cleared at reboot') : t('Kept in RAM and cleared at reboot');
  if (fs.readonly) return t('Read-only');
  return '';
}

// The kernel name of the partition a mount point's hardware sits on ("mmcblk0p7"; a loop device reports its backing file as "/mmcblk0p7").
const partitionOf = fs => (fs.hardware?.partition ?? '').replace(/^\//, '');

// Where a partition is in the disk panel's map: its label and the color it has there, so a mount point can wear the same color.
function partitionLookup(disks) {
  const found = new Map();
  for (const d of disks) (d.partitions ?? []).forEach((p, i) => {
    const entry = { name: p.name, label: p.label || p.name, color: PART_COLORS[i % PART_COLORS.length] };
    found.set(p.name, entry);
    // A UBI volume is reported by its label ("rootfs_data"), not its device name ("ubi0_1"), so a mount point finds it by that too.
    if (p.label && !found.has(p.label)) found.set(p.label, entry);
  });
  return found;
}

// What each kind of storage and each filesystem is, in plain words; the Storage card explains the ones it lists.
const KIND_TEXT = {
  'eMMC': 'the flash chip built into the router\'s board',
  'eMMC firmware': 'the part of the built-in flash chip that holds the firmware image',
  'NAND flash': 'a raw flash chip, managed by UBI',
  'NOR flash': 'a small flash chip on the board, read directly by the router (older and smaller devices)',
  'SD card': 'an SD card',
  'Flash': 'a flash chip on the board',
  'Volatile RAM': 'the router\'s memory: fast, but emptied at every reboot',
  'NVMe': 'an NVMe solid-state drive',
  'USB / removable': 'a USB stick or other removable disk',
  'USB / disk': 'a USB stick or other removable disk',
  'SATA / SCSI': 'a SATA or SCSI disk',
  'Loop': 'a file or partition presented as a disk',
  'Loop device': 'a file or partition presented as a disk',
};
// The same for filesystem types.
const FS_TEXT = {
  overlay: 'a writable layer on top of the read-only firmware: your settings and installed packages live here',
  squashfs: 'a compressed read-only filesystem, used for the firmware image',
  tmpfs: 'a filesystem in RAM: fast, and cleared at every reboot',
  f2fs: 'a filesystem designed for flash memory, used for the writable area',
  ubifs: 'the filesystem for raw NAND flash, on top of UBI',
  jffs2: 'an older flash filesystem, used for the writable area',
  ext2: 'the standard Linux filesystem',
  ext3: 'the standard Linux filesystem',
  btrfs: 'a Linux filesystem with snapshots',
  ntfs: 'the Windows NTFS filesystem',
  'ntfs3': 'the Windows NTFS filesystem',
  ext4: 'the standard Linux filesystem',
  vfat: 'the FAT filesystem of USB sticks and memory cards',
  exfat: 'the exFAT filesystem of USB sticks and memory cards',
};

// The name of a piece of hardware as it should read: its vendor (known for the disks) and model, e.g. "Samsung 8GTF4R".
const hardwareName = (hw, names) => names.get(hw.model) ?? (hw.model ? t(hw.model) : hw.model);

// The line saying what a mount point is stored on: the partition, in the color it has in the map above, and the hardware it is part of.
function backingLine(fs, names, part, spaced = true) {
  const hw = fs.hardware || {};
  if (!part && !hw.model && !hw.partition) return null;
  return h('div', { className: `text-secondary small${spaced ? ' mt-1' : ''}` },
    part ? h('span', { className: `legend legend-${part.color} me-1`, title: t('The "{label}" partition, in the map above', { label: part.label }) }, h('span', { className: 'legend-dot' }), part.label,
      part.label !== part.name ? h('span', { className: 'font-monospace ms-1' }, part.name) : null) : null,
    // A partition the disk panel does not list (another kind of device) is still named.
    !part && hw.partition ? h('span', { className: 'font-monospace me-1' }, hw.partition.replace(/^\//, '')) : null,
    hw.model ? (part || hw.partition ? t('on {hardware}', { hardware: hardwareName(hw, names) }) : hardwareName(hw, names)) : null);
}

// The usage bar of a mount point (amber from 75 %, red from 90 %, grey when read-only) and the "used of total" line under it.
function usage(fs) {
  const color = fs.readonly ? 'bg-secondary' : fs.percent >= 90 ? 'bg-danger' : fs.percent >= 75 ? 'bg-warning' : 'bg-primary';
  return {
    bar: progress(t('Storage usage for {mount}: {pct}%', { mount: fs.mount, pct: fs.percent }), fs.percent, color),
    text: `${t('{used} of {total}', { used: fmtBytes(fs.used), total: fmtBytes(fs.total) })} · ${fs.percent}%`,
  };
}

// One mount point as a table row: where it is and what it is for, what it is stored on (hardware and filesystem), how full it is and how much is free.
function mountRow(fs, names, parts) {
  const hw = fs.hardware || {};
  const { bar, text } = usage(fs);
  const part = parts.get(partitionOf(fs));
  return h('tr', { title: `${fs.device}${fs.deviceSize ? ` · ${fmtBytes(fs.deviceSize)}` : ''}` },
    h('td', {}, h('div', { className: 'fw-bold font-monospace' }, fs.mount), h('div', { className: 'text-secondary small', style: 'max-width: 18rem' }, mountRole(fs))),
    h('td', {}, h('div', { className: 'badge-list' }, hw.kind ? h('span', { title: KIND_TEXT[hw.kind] ? t(KIND_TEXT[hw.kind]) : '' }, badge(hw.kind, 'info')) : null, fs.fstype ? chip(fs.fstype, FS_TEXT[fs.fstype] ? t(FS_TEXT[fs.fstype]) : '') : null),
      backingLine(fs, names, part)),
    h('td', { style: 'min-width: 13rem' }, bar, h('div', { className: 'text-secondary small mt-1' }, text)),
    h('td', { className: 'text-end text-nowrap' }, fs.readonly ? badge(t('read-only')) : [h('div', { className: 'fw-bold' }, fmtBytes(fs.available)), h('div', { className: 'text-secondary small' }, t('free'))]));
}

// A mount point as a small block, for screens too narrow for the table: the same facts in a column.
function mountBlock(fs, names, parts) {
  const hw = fs.hardware || {};
  const { bar, text } = usage(fs);
  return h('div', { className: 'border rounded p-3 vstack gap-2', title: fs.device },
    h('div', { className: 'd-flex align-items-baseline gap-2' }, h('b', { className: 'font-monospace' }, fs.mount),
      h('span', { className: 'ms-auto' }, fs.readonly ? badge(t('read-only')) : h('span', { className: 'fw-bold' }, t('{size} free', { size: fmtBytes(fs.available) })))),
    mountRole(fs) ? h('div', { className: 'text-secondary small' }, mountRole(fs)) : null,
    h('div', { className: 'badge-list' }, hw.kind ? badge(hw.kind, 'info') : null, fs.fstype ? chip(fs.fstype) : null),
    backingLine(fs, names, parts.get(partitionOf(fs)), false),
    bar,
    h('div', { className: 'text-secondary small' }, text));
}

// The Storage section: a card for each disk (health, activity, how it is divided), then the mount points. Returns the cards.
export function storageCards(storage) {
  const mounts = storage?.filesystems ?? [];
  // The partitions in the order of their numbers (mmcblk0p2 before mmcblk0p10, ubi0_2 before ubi0_127), not the order of the names as text.
  const disks = (storage?.disks ?? []).map(d => ({ ...d, partitions: [...(d.partitions ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) }));
  // The vendor is known for the disks only; a mount point's hardware carries just the model, so it is looked up there.
  const names = new Map(disks.filter(d => d.model).map(d => [d.model, [d.vendor, d.model].filter(Boolean).join(' ')]));
  // The kinds of storage and filesystems the table uses, each explained once.
  const kinds = [...new Set(mounts.map(m => m.hardware?.kind).filter(k => KIND_TEXT[k]))];
  const systems = [...new Set(mounts.map(m => m.fstype).filter(type => FS_TEXT[type]))];
  const parts = partitionLookup(disks);
  // The mount points each partition holds, for its entry in the map.
  const onPartition = new Map();
  for (const m of mounts) { const name = partitionOf(m); if (name) onPartition.set(name, [...(onPartition.get(name) ?? []), m.mount]); }
  const terms = [...kinds.map(k => [k, KIND_TEXT[k]]), ...systems.map(type => [type, FS_TEXT[type]])];
  const mountCard = mounts.length
    ? h('div', { className: 'card' },
      cardHead({ iconName: 'list-ul', title: t('Mount points'), subtitle: tn('{n} mounted filesystem', '{n} mounted filesystems', mounts.length) }),
      h('div', { className: 'card-body vstack gap-3 d-md-none' }, mounts.map(m => mountBlock(m, names, parts))),
      h('div', { className: 'table-responsive d-none d-md-block' }, h('table', { className: 'table table-vcenter card-table' },
        h('thead', {}, h('tr', {}, [t('Mount point'), t('Stored on'), t('Used'), t('Free')].map((col, i) => h('th', { className: i === 3 ? 'text-end' : '' }, col)))),
        h('tbody', {}, mounts.map(m => mountRow(m, names, parts))))),
      terms.length ? h('div', { className: 'card-footer' }, h('div', { className: 'subheader mb-2' }, t('What these mean')),
        h('dl', { className: 'row g-2 mb-0' }, terms.flatMap(([term, text]) => {
          const translated = t(text);
          return [h('dt', { className: 'col-sm-3 col-xl-2 fw-medium' }, t(term)), h('dd', { className: 'col-sm-9 col-xl-10 mb-0 text-secondary' }, translated.charAt(0).toUpperCase() + translated.slice(1) + '.')];
        }))) : null)
    : h('div', { className: 'card' }, cardHead({ iconName: 'list-ul', title: t('Mount points') }), h('div', { className: 'card-body text-secondary' }, t('Filesystem capacity is unavailable.')));
  return [...disks.map(d => diskPanel(d, onPartition)), mountCard];
}
