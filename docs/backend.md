# Backend (rpcd plugins)

rpcd loads every `*.uc` file in `/usr/share/rpcd/ucode/`; each plugin returns an object
mapping ubus object names to methods:

```ucode
return {
  'flab.example': {
    status: { call: function(request) { return { ... }; } },
  },
};
```

## Plugins

Each plugin is `rpcd/ucode/flab.<name>.uc` and serves the object `flab.<name>`. Behavior that matters to a page is described in its
[page document](pages/README.md).

| Plugin | Methods | Sources |
|---|---|---|
| `wifi` | `clients`; `disconnect` (`ifname`, `mac`, optional `ban`), `steer` (`ifname`, `target`, `mac`, optional `force`) | uci wireless/network/dhcp; ubus `network.wireless`, `dhcp`, `hostapd.<if>`; `hostapd_cli`, `iw station dump`, ARP and IPv6 neighbors |
| `radio` | `status`; `config`; `scan` (`radio`); `wps` (`ifname`, `action`), `power` (`radio`, `action`) | uci wireless and network; ubus `network.wireless`, `hostapd.<if>`; `iw` (dev, phy, survey, scan, reg), `iwinfo`, sysfs, `hostapd -v<feature>`. `config` returns every wireless option except secrets, which are only reported as set |
| `mesh` | `status` | uci wireless (`mode mesh`), ubus `network.wireless`; `iw` station, mpath, mpp and mesh_param dumps; sysfs counters |
| `wireguard` | `status` | uci network (secret options only reported as set), firewall, uhttpd and dropbear (administration ports); single-field `wg show` forms, which never print keys; sysfs; netifd's protocol handler file; `/proc/net/tcp{,6}` (established sessions to the web and SSH ports) |
| `firewall` | `status`; `custom`; `custom_check` (`fw4 check`, loads nothing) | uci firewall and network, ubus `network.interface dump`; `nft -j list ruleset`; `/etc/nftables.d/*.nft`; conntrack count and limit |
| `network` | `status`; `clients`; `config`; `oui` (`mac`); `rdns` (`ips`); `cable_test` (`port`, write) | netifd, sysfs, bridge forwarding tables, `ethtool`, MDIO and device tree, `/etc/board.json`, `swconfig`, `bridge vlan show`, uci network/firewall/dhcp, `logread`. `config` returns the editable network config without secrets (see [Secrets](#secrets)). `clients` are MACs learned per bridge port. `oui` and `rdns` are on-demand lookups (`uclient-fetch`, `nslookup`), cached in `/var/run/flab-cache` (mode 0700) |
| `diag` | `status`, `start` (`tool`, `host`, options), `read`, `download`, `stop`, `wake` | `ping`, `traceroute`, `mtr`, `tcpdump`, `iperf3`, `kdig`/`dig`/`drill`/`nslookup`, `openssl`; jobs run detached under `/var/run/flab-diag/<id>/`; `etherwake` or `socat` for Wake-on-LAN. Every argument is validated (see [Toolbox](pages/toolbox.md)) |
| `ipsec` | `status`; `config`; `action` (`action`, `target`, write) | `swanctl --raw` (via `flab.vici`), `ip -s xfrm state`, netifd, uci; `config` returns `/etc/config/ipsec` with secrets only as `secret_set`; `action` runs one fixed rekey, initiate or terminate command for a loaded connection |
| `asterisk` | `status`; `pjsip`; `endpoint`; `dialplan`; `resolve`; `config`; `calls`; `active`; `pjsip_history`, `pjsip_history_entry`; `pjsip_history_control`, `reload` (write) | `asterisk -rx`, the CDR CSV file, `messages.log` tail and `/etc/asterisk/*.conf`. Secret-looking values are redacted; see [Asterisk](pages/asterisk.md) |
| `bgp` | `status`; `config`; `check`; `draft_check` (`content`), `config_save` (`content`, `base`), `config_confirm`, `config_rollback`, `action` (write) | `birdc`, `ip route show proto bird`, `/etc/bird.conf` (`password` and `secret` values replaced by placeholders). `config_save` checks and applies a copy with `birdc configure timeout`, and `config_confirm` writes the file; `action` runs one fixed `restart`, `enable`, `disable`, `reload bgp in` or `out` on a BGP protocol BIRD lists |
| `routing` | `status`, `lookup` (`dst`, `src`, `iif`) | `ip route` and `ip rule` (all tables), `rt_tables`, uci network `rule`/`rule6`; `lookup` runs `ip route get` on validated addresses |
| `traffic` | `status`; `connections`; `offload`; `usage_periods`; `usage`; `nlbwmon_paths` | procfs conntrack, PPE/WED debugfs, uci firewall, ubus `network.wireless` and `hostapd.<if>` (station counters with WED), `nlbw`, lease, host and neighbor files; see [Traffic](pages/traffic.md#the-plugin) |
| `dns` | `status`; `files`; `files_check` (`unbound-checkconf` on a copy in `/var/run`); `save_status`; `draft_check` and `file_save` (`files`, write) | procd, `unbound-control`, generated Unbound config, the user's files in `/etc/unbound`, `ubus dnsmasq metrics`, uci unbound and dhcp, `netstat`; `file_save` restarts Unbound and restores the files if it does not start; see [DNS](pages/dns.md#the-plugin) |
| `sensors` | `status` | sysfs thermal zones and cooling devices, hwmon temperatures and fans |
| `system` | `cpu`; `build`; `modules`; `storage`; `modem`; `public_address` (`wan`); `access_config`; `ssh_keys_save`; `tasks`; `cron_save`; `startup_check` (`content`; `sh -n`, saves nothing), `startup_save`; `password_set`; `reboot`; `ntp_sync`; `access`; `signin`, `signin_failed` | procfs, block and flash data, `/www/flab` file list, dropbear and uhttpd settings, root crontab and `rc.local`, the system log. The saves of a file take `base`, the text the editor started from, and refuse when the file changed since. `modem` asks `mmcli` (ModemManager) or `uqmi` (netifd's `qmi` protocol) for the operator, technology and signal, never identifiers; `public_address` asks `cloudflare.com/cdn-cgi/trace` and caches the answer for ten minutes |
| `backup` | `create`, `download`, `begin`, `upload`, `inspect`, `restore`, `cancel` | `sysupgrade`, `gzip`, `tar`. Backup files live under `/var/run/flab-backup` (root only, expiring); see [System settings](pages/settings.md) |
| `certs` | `status`; `renew`, `abort` (write) | public certificate fields (`openssl x509`), uci uhttpd and acme (credential names only), `/etc/init.d/acme` |
| `ddns` | `status`; `log` (`section`); `control` (`section`, `check`/`force`, write) | uci ddns and network, procd, the updater's run files and logs, provider files; passwords and tokens never returned; see [Dynamic DNS](pages/ddns.md) |
| `logs` | `read` (`lines`, `source`) | `logread -l`, `dmesg -r`; secret-looking values redacted. Output over the 256 KiB command cap is read again with fewer lines (the reply's `limit` says how many) |
| `services` | `list`; `control` (`name`, `action`, write); `result` (`name`) | `/etc/init.d`, `/etc/rc.d`, `netstat -lntup`; scripts run as jobs under `/var/run/flab-services`; see [Services](pages/services.md) |
| `ups` | `status`; `command` (`target`, `cmd`, write) | `upsc`, `upscmd`, NUT UCI topology; only allowlisted beeper and battery-test commands on local units |
| `cloudflared` | `status` | `cloudflared --version`, procd, non-secret UCI fields (`token_set` only), sanitized JSON logs under `/var/log` or `/tmp` |
| `squid` | `status`; `config_check` (`content`; saves nothing), `config_save` (`content`, write), `restart` (write) | `squid -v`, procd, `netstat`, `ip neigh`, DHCP hosts and leases, Squid's cache manager, `network.interface`, uci squid and firewall, `squid.conf` and the running copy; `config_save` checks with `squid -k parse` before replacing the file and reloading |
| `metrics` | `list`; `series` (`host`, `plugin`, `range`) | collectd RRD files under `/tmp`, `/var` or `/mnt`, `rrdtool fetch`, names allowlisted against `lsdir()` |

## ACL fragments

Each plugin has a fragment `rpcd/acl.d/flab-<name>.json` listing its read and write methods; `flab-base.json` grants the shared calls (`system board`
and `info`, `flab.system build`/`modules`/`storage`/`modem`/`public_address`, `network.interface dump`, `service list`, `session`). Pages that edit through rpcd's own
`uci` object also need the `uci` methods (`get`/`changes` under read; `set`, `add`, `delete`, `revert`, `apply`, `confirm`, `rollback` under write) on
their configs only:

| Fragment | Configs | Notes |
|---|---|---|
| `flab-settings.json` | `system`, `dropbear`, `uhttpd` | also the settings methods of `flab.system`. The write group is root-equivalent |
| `flab-backup.json` | — | `flab.backup`. **Restoring a backup can replace system files, so the write group is root-equivalent** |
| `flab-certs.json` | — | `flab.certs` |
| `flab-acme.json` | `acme` | no `get`; read through `flab.certs status` |
| `flab-dhcp.json` | `dhcp`; `network` (write only, for the DUID) | also `dhcp` leases, `/tmp/*.leases`, `flab.network config` |
| `flab-dns.json` | `unbound`, `dhcp` | also `flab.dns` `draft_check` and `file_save` (the user's Unbound files) |
| `flab-bgp.json` | — | `flab.bgp`. Writing `bird.conf` (which can `include` any file) is root-equivalent |
| `flab-firewall.json` | `firewall` | with `order` |
| `flab-traffic.json` | `nlbwmon` | |
| `flab-vlan.json`, `flab-routing.json`, `flab-network.json`, `flab-wireguard.json` | `network` | no `get`; read through the plugin (`order` for VLAN) |
| `flab-radio.json` | `wireless` | no `get`; read through `flab.radio config` |
| `flab-ddns.json` | `ddns` | no `get`. **Its write group can make the router run commands as root** (`ip_script`, `update_script`): administrators only |
| `flab-ipsec.json` | `ipsec` | no `get` |
| `flab-cloudflared.json`, `flab-squid.json` | `cloudflared`, `squid` | no `get` |

## Secrets

A config that holds secrets (`wireless`, `network`, `ddns`, `ipsec`, `cloudflared`, `acme`, NUT) is not read by the browser with `uci get`: its
plugin omits recognized secret options and reports only whether they are set, and the read-back after a save goes through the same plugin. Password
and key fields are write-only: empty keeps the stored value, a typed one replaces it, and the review shows "new value (hidden)". The other configs
(`system`, `dhcp`, `unbound`, `firewall`, `nlbwmon`, `dropbear`, `uhttpd`) are not intended to hold credentials, but custom options in them are not
filtered. Secret-name filtering and log redaction are heuristics, not a guarantee for arbitrary option names or free text.

**Limit: rpcd merges the groups of a session.** It cannot tie the `uci get` method grant to one config scope. A login that holds every fragment (root
does) therefore has `uci get` from the fragments of `system`, `dhcp`, `unbound`, `firewall` and `nlbwmon`, plus the read scope on `network`,
`wireless`, `ddns` and others that their fragments carry for `uci changes`, so it can still call `uci get network`. A test
(`tests/tooling/security.test.mjs`) only checks each fragment alone.

## Shared modules

`rpcd/lib/flab/`, imported as `flab.<name>`:

- **`util`**: `run(cmd)`, `command_result(cmd, options)`, `ubus_call()`, `uci_all(config)`, `sysfs()` / `sysfs_raw()`, `process_age(pid)`,
  `proc_rss_kb(pid)`, `procd_instance(conn, name)`, `installed_commands(names)`, `fixture()`, `fixture_time()`, `record_file()`, the validators
  `one_line()`, `whole()` and `safe_ifname()`, `normalize_mac()`, `odhcpd_leases()`, `dhcpv6_by_mac()`, `num()`, `key_of()`, `as_list()`,
  `iw_channel_info()`, `station_bytes()` (per-client byte counters of a hostapd reply), `security_label()`, `invalid()` (a refused request with a translatable sentence), `cache_read()` / `cache_write()` (root-only `/var/run/flab-cache`, off while testing) and `MONTHS`. They are also the test seam: with `FLAB_FIXTURES=<dir>` set (never inside rpcd) commands, ubus, UCI and
  sysfs reads come from files in that folder, and with `FLAB_RECORD=<dir>` the real reads are saved there, keys blanked.
- **`exec`**: `command_result()` runs one command through `sh -c` under `timeout` (20 s at most, 256 KiB output, within the request budget started by
  `begin_budget()`) and returns `{ ok, code, output, truncated, timed_out }`; also `quote()` (one single-quoted shell word) and `stem()`.
- **`redact`**: what counts as a secret. `secret_option(name, config)` for UCI option names (a common rule plus what `wireless`, `network`,
  `wireguard` or a recorded fixture adds), `secret_word(name)` for Asterisk names, `redact_text()` and `redact_tokens()` for free text. Its table of
  cases is `tests/execution/redact.uc`.
- **`jobs`**: `launch_job()` builds the script that runs a long command in the background with bounded output, for the Toolbox.
- **`diag-jobs`, `diag-validation`**: job IDs, bounded reads, retention and stop checks; argument validators and command-line quoting for `flab.diag`.
- **`worker`**: `deferred()` wraps every method so it runs in a worker task, and serializes the methods declared `write: true` (see [Backend rules](#backend-rules)).
- **`vici`**: parses `swanctl --raw` output into nested objects. Values may contain spaces (`class=pre-shared key`). `events()` returns every event
  (several IKE SAs can share a name), `query()` merges by name and is only safe where names are unique, `reply()` is for request/reply commands.

## Backend rules

- **Whitelist fields.** Build the response explicitly; never pass a raw dump through (`flab.ipsec` copies only names, sizes and counters from
  `ip xfrm state`; `flab.wifi` never copies Wi-Fi keys). Plugins that return an editable config return every option except secrets, which they only
  report as set.
- **Redact free text.** `flab.logs` replaces values after `password`, `psk`, `secret`, `token`, `key` and similar names with `<redacted>`, because
  daemons sometimes log them. New rules for secrets go into `flab.redact`, not into a plugin.
- **Never call a ubus object served by rpcd itself** (any `flab.*`, `session`, `file`): plugins run in-process, so the call would block rpcd's own
  event loop. `netifd`, `hostapd.*`, `dhcp` and `network.*` are fine.
- **Shell safety.** Validate everything interpolated into a command line, path or UCI name; never quote an unvalidated value into a shell string. A
  `^...$` pattern in ucode matches the first line of a multi-line string, so `1.1.1.1\nid` passes `/^[0-9.]+$/`: test `one_line()` first, or use
  `whole()`; `safe_ifname()` validates interface names.
- **Speed.** Collect once per call and cache in local variables. Answers that are slow to get and change rarely are kept between calls with
  `cache_read()` / `cache_write()` of `flab.util`, keyed by what they depend on: port facts in `flab.network` (ifindex, carrier changes), `iw`,
  `iwinfo` and `hostapd` capabilities in `flab.radio` (the wireless config, at most a minute), certificates and DNS API scripts in `flab.certs`
  (file times). Pages poll every 2 to 60 s; `flab.logs` returns at most 2000 lines per source (500 by
  default).
- **Blocking and errors.** Handlers run in deferred `uloop.task` workers, so rpcd stays free for requests and rollback timers. Workers have a 24 s
  deadline, a 1 MiB reply limit and a 1 MiB command-output budget per request. At most four run per plugin module and eight across all of them; a
  further request waits up to 6 s for one (the wait counts against its deadline) and is then refused as busy. A method that changes the router is
  declared with `write: true`: one runs per object at a time, and a second is refused. One that anyone may call (`flab.system signin_failed`) adds
  `alone: true` and has that limit to itself, so it cannot keep the administrator's writes out. Use `command_result()` where success matters; `run()` is only for optional probes.
- **Working files** go below `/var/run/flab-*`, never `/tmp`: any local service can create a folder in `/tmp` before root does, while only root
  can create entries in `/var/run`.
- **Worker state.** A worker is a fork snapshot: module-level caches live only for the request and are not merged back into rpcd.
- **ucode specifics.** Arrays have no methods (`push(arr, x)`, not `arr.push`). Functions are not hoisted: define a helper before its caller.
  Redeclaring a `let` makes rpcd silently skip the plugin. Regular expressions are POSIX ERE (no `(?:`, no lazy quantifiers; use `[[:space:]]`).
  Use `100000.0` for float division. `ucode -c <plugin>.uc` checks syntax (not modules with `export`). Exported function declarations end with a
  semicolon. `0 == ''` is true, so `num()` turns the integer 0 of a ubus reply into null: use it for strings only.
