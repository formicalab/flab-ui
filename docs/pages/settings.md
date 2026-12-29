# System settings (route `#settings`)
Changes the router: it shows and edits `/etc/config/system` (General, Time zone and NTP, System log, Kernel and memory), plus **Certificates** (TLS certificates and ACME automation via `/etc/config/acme`), **Web server** (`/etc/config/uhttpd` instances and self-signed fallback defaults), **Remote access** (Dropbear SSH, `/etc/dropbear/authorized_keys`, and root password change), **Scheduled tasks (cron)** (`/etc/crontabs/root`, `system.cronloglevel`, and `/etc/rc.local`), and **Backup & restore** (archive backup/restore and confirmed router reboot with automatic reconnect polling). All UCI and cron/startup edits share the page's unified top-bar pending-changes bell (45 s rollback timer when `uhttpd` is modified, 30 s for other UCI configs). The layout is Tabler's settings page: the sections are listed on the left (an avatar and a line of what each holds; on a narrow screen the list sits above) and the one picked is shown on the right, a card with its explanation on top. A red dot in the list marks a section that holds a value to be fixed, and the Show button of an error or a change in the bell opens the section it is about. The page is the first entry of the System menu (with Logs last) and refreshes every 30 s (the Pause and Refresh buttons are the page's). It
reads through rpcd's `uci` object (`uci get system` and `uhttpd`), `system info` (the clock), `service list` (what
`ntpd` and `uhttpd` run with), `network.interface dump`, the `flab.system` methods `access_config` and `tasks` and
`flab.certs status`; the ACL fragments `rpcd/acl.d/flab-settings.json`, `flab-acme.json`, `flab-certs.json` and `flab-backup.json` also grant the writes. The crontab and
`/etc/rc.local` are files, saved through `flab.system cron_save` and `startup_save` after the UCI changes are confirmed.
Both use the shared editor ([Files as text](../frontend.md#files-as-text)): the crontab is checked in the browser,
`rc.local` with `sh -n` (`flab.system startup_check`), which `startup_save` runs again before writing.
- **Stat cards**: the hostname and description, the router's clock with its UTC offset, the time zone and its POSIX
  rule, and the NTP client (on or off, whether `ntpd` runs, and the servers it uses).
- **The options are data.** `settings/schema.js` lists every field (key, section, card, type, label, hint,
  default, check, bounds); the controls, validation, change list and UCI operations are generated from it by
  `index.js` and `model.js`, so supporting another option is one entry. Options in the file that the table does
  not know are left untouched.
- **General**: `hostname`, `description`, `notes`, `ttylogin`, `urandom_seed`; the fields flow in as many
  columns as fit.
- **Time zone and NTP**: one pane with three columns side by side. *Time zone*: pick an IANA zone. Saving writes
  **both** `zonename` (the name) and `timezone` (its POSIX rule, which is what the system applies, including
  daylight saving time). The router has no zoneinfo files, so `pages/settings/zones.js` carries the table (about
  420 zones, from the IANA database); regenerate it with `python tools/gen-zones.py` (needs `pip install tzdata`;
  `--check` tells whether it is current). "Custom POSIX rule" edits the rule alone and drops `zonename`; a router
  whose zone name is not in the table (a hand-written rule) is shown that way and left alone unless the zone is
  touched. *NTP client* (`timeserver` section): `enabled`, `use_dhcp`, the ordered `server` list,
  `dhcp_interface`, and what `ntpd` is running with. *NTP server for the network*: `enable_server`, `interface`.
  NTP on with no way to find a server is only a warning. A missing `timeserver` section is created, named `ntp`.
  The client column appears first and includes **Sync now**, which restarts `sysntpd` so it starts a new
  synchronization attempt with the saved sources.
- **System log**: `log_size`, `log_buffer_size`, `log_type`, `log_file`, `log_remote`, `log_ip`, `log_port`,
  `log_proto`, `log_hostname`, `log_prefix`, `log_trailer_null`.
- **Kernel and memory**: `buffersize`, `conloglevel`, `zram_comp_algo`, `zram_size_mb` (`cronloglevel` lives in **Scheduled tasks (cron)**).
- **Controls**: checkboxes show the value, or OpenWrt's default when the option is absent. An empty text control
  shows "default: ..." or an example in gray italics, never a value-looking placeholder. Numbers, hosts, IP
  addresses, paths, interface names, enums and the time zone rule are validated; a bad entry is marked, explained
  and blocks saving. An emptied option is deleted from the file instead of being stored empty.
- **Configuration backup and restore**: Download runs `sysupgrade -b` and streams the gzip archive to the browser
  in bounded base64 chunks and checks each chunk and the total against the reported size. The archive can contain passwords and private keys and is not encrypted by flab-ui.
  Restore accepts a backup up to 16 MiB, uploads it in chunks, verifies gzip integrity and the tar member list
  (`tar -tvzf`, so the entry types are known), requires `/etc/config/system`, and shows the complete member list for review.
  The router refuses an archive with an entry that is not a regular file or a directory (a symbolic or hard link, a device, a fifo:
  `a -> /` followed by `a/etc/shadow` would write outside the file's place), an absolute or `..` path (BusyBox `tar` strips them
  and says so, which counts), a name with ` -> ` in it (BusyBox lists a hard link that way), more than 5000 entries, and a file outside
  `etc/`, `root/`, `usr/`, `lib/`, `bin/`, `sbin/`, `www/`, `opt/`, `srv/` and `home/`, the top-level directories a
  `sysupgrade -b` backup keeps. Those it cannot judge it accepts, but the `flab.backup inspect` reply lists in `sensitive` the regular files
  that hold credentials or run as root: `etc/shadow`, `etc/passwd`, `etc/dropbear/*`, `etc/rc.local`, `etc/inittab`, `etc/profile`,
  `etc/shinit`, `etc/sudoers`, `etc/sysupgrade.conf`, `etc/crontabs/*`, `etc/init.d/*`, `etc/rc.d/*`, `etc/hotplug.d/*`, `etc/uci-defaults/*`,
  `etc/profile.d/*`, `etc/modules.d/*`, `etc/modules-boot.d/*`, `etc/udhcpc.user.d/*`, `etc/odhcp6c.user.d/*`, `usr/*`, `lib/*`,
  `bin/*`, `sbin/*`, `www/cgi-bin/*` and the dotfiles of `root/`. The review shows them in a warning and the confirmation names
  them. The files of `etc/config/` are not on that list (a firewall include or a ddns script option can name a program), so the
  page cannot tell a harmless configuration from one that runs a command.
  **The settings write group includes restoring a backup, which can replace system files, so it is root-equivalent and should only
  be given to administrators.**
  A separate confirmation explains that restore runs `sysupgrade -r` and reboots, with no automatic rollback; after it, as after
  a reboot, the page waits for the router and reloads. Backup
  work files live only under `/var/run/flab-backup`, and successful download/cancel actions remove them.
- **Review of the changes**: the pending changes (what changes from what to what, with Discard edits and Save and apply; flow in
  [Configuration changes](../architecture.md#configuration-changes)) are in the bell of the top row, which shows how many there are. The errors and
  warnings of the form and the outcome of the last save are in a sticky slot of the page header, so they stay in sight however far the form is
  scrolled; the slot is hidden while there is nothing to report, and the outcome is dismissable and disappears with the next edit. A renamed router
  shows its new hostname in the navigation header right away. Changes already staged in the session (for example from an attempt that was rolled
  back) are shown with a "Discard them" button. The page does not poll over unsaved edits, a focused control or a save in progress.
