// Shared description of the restore-archive test of flab.system (backup_inspect / backup_restore): the crafted archives and what
// the plugin must answer for each. Used by backup-mkfx.mjs (writes the archives) and backup-assert.mjs (checks the answers).
// An entry is { name, type, data?, link? }: type is a tar typeflag ('0' file, '5' directory, '2' symlink, '1' hard link, '3' character
// device, '4' block device, '6' fifo).

const file = (name, data = 'x\n') => ({ name, type: '0', data });
const dir = name => ({ name, type: '5' });
const system = file('etc/config/system', "config system\n\toption hostname 'lab'\n");

// `expect` is { ok: true, sensitive } (the files the review must name) or { ok: false, error } (a pattern for the refusal).
export const ARCHIVES = [
  { id: 'ordinary', entries: [dir('etc/'), dir('etc/config/'), system, file('etc/config/network'), file('etc/config/my file'), file('root/notes.txt')],
    expect: { ok: true, sensitive: [] } },
  { id: 'dot-slash', entries: [dir('./'), dir('./etc/'), file('./etc/config/system')], expect: { ok: true, sensitive: [] } },
  { id: 'shadow', entries: [system, file('etc/shadow'), file('etc/dropbear/authorized_keys'), file('usr/share/acl/x.json'), file('etc/config/dhcp')],
    expect: { ok: true, sensitive: ['etc/shadow', 'etc/dropbear/authorized_keys', 'usr/share/acl/x.json'] } },
  { id: 'sensitive-all', entries: [system, file('etc/passwd'), file('etc/rc.local'), file('etc/crontabs/root'), file('etc/init.d/evil'),
    file('etc/hotplug.d/iface/90-x'), file('etc/uci-defaults/99-x'), file('etc/sysupgrade.conf'), file('lib/x.so'), file('bin/x'), file('sbin/x'),
    file('usr/bin/x'), file('./etc/./shadow'), file('root/.ssh/authorized_keys'), file('www/cgi-bin/x'),
    // Not sensitive: other files of etc/, a directory entry, a name that only starts like a sensitive one.
    file('etc/group'), file('www/index.html'), dir('etc/rc.d/'), file('etc/sysupgrade.conf.d/x'), file('root/notes.txt')],
  expect: { ok: true, sensitive: ['etc/passwd', 'etc/rc.local', 'etc/crontabs/root', 'etc/init.d/evil', 'etc/hotplug.d/iface/90-x', 'etc/uci-defaults/99-x',
    'etc/sysupgrade.conf', 'lib/x.so', 'bin/x', 'sbin/x', 'usr/bin/x', './etc/./shadow', 'root/.ssh/authorized_keys', 'www/cgi-bin/x'] } },
  // The most entries a listing may hold and still fit the output limit of a command.
  { id: 'many', entries: [system, ...Array.from({ length: 4500 }, (_, i) => file(`etc/config/file-${String(i).padStart(5, '0')}-with-a-longer-name`, ''))],
    expect: { ok: true, sensitive: [] } },
  { id: 'too-many', entries: [system, ...Array.from({ length: 5001 }, (_, i) => file(`etc/config/f${i}`, ''))], expect: { ok: false, error: /too many files/ } },
  { id: 'symlink-root', entries: [system, { name: 'a', type: '2', link: '/' }, file('a/etc/shadow')], expect: { ok: false, error: /link, device/ } },
  { id: 'symlink-in-etc', entries: [system, { name: 'etc/config/x', type: '2', link: '/etc/shadow' }], expect: { ok: false, error: /link, device/ } },
  { id: 'symlink-newline', entries: [system, { name: 'etc/x\n- etc/y', type: '2', link: '/' }], expect: { ok: false, error: /link, device/ } },
  { id: 'hardlink', entries: [system, { name: 'etc/shadow', type: '1', link: 'etc/config/system' }], expect: { ok: false, error: /link, device/ } },
  { id: 'chardev', entries: [system, { name: 'etc/null', type: '3' }], expect: { ok: false, error: /link, device/ } },
  { id: 'blockdev', entries: [system, { name: 'etc/disk', type: '4' }], expect: { ok: false, error: /link, device/ } },
  { id: 'fifo', entries: [system, { name: 'etc/pipe', type: '6' }], expect: { ok: false, error: /link, device/ } },
  // BusyBox prints a hard link as a regular file with " -> target", so a regular file with that in its name is refused too.
  { id: 'arrow-name', entries: [system, file('etc/config/a -> b')], expect: { ok: false, error: /link, device/ } },
  { id: 'absolute', entries: [system, file('/etc/shadow')], expect: { ok: false, error: /unsafe file path/ } },
  { id: 'dotdot', entries: [system, file('../etc/shadow')], expect: { ok: false, error: /unsafe file path/ } },
  { id: 'dotdot-inside', entries: [system, file('etc/config/../../root/x')], expect: { ok: false, error: /unsafe file path/ } },
  { id: 'outside', entries: [system, file('tmp/x')], expect: { ok: false, error: /outside the directories/ } },
  { id: 'outside-var', entries: [system, file('./var/run/x')], expect: { ok: false, error: /outside the directories/ } },
  { id: 'no-system', entries: [file('etc/config/network')], expect: { ok: false, error: /does not contain \/etc\/config\/system/ } },
  { id: 'not-gzip', raw: 'this is not a compressed archive\n', expect: { ok: false, error: /not a valid compressed/ } },
];
