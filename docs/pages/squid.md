# Squid proxy (route `#squid`, optional module `flab-ui-mod-squid`)

Monitors and configures OpenWrt's Squid HTTP proxy (`Apps → Squid proxy`), refreshed every 10 s.

- **Overview & rules:** service status, Squid version, PID, RSS memory, active TCP client connections on `http_port`, and parsed `http_access` / `acl` directives from `squid.conf`.
- **UCI settings:** rollback-protected (`Rollback · 30 s`) editor for `/etc/config/squid` (`http_port`, `http_port_options`, `visible_hostname`, `config_file`, `coredump_dir`, `mime_table`, `ssldb`, `ssldb_options`), read through `flab.squid status`.
- **`squid.conf` editor:** the edit is queued in the pending-changes bell; saving validates it with `squid -k parse` on a temporary file, then atomically replaces `/etc/squid/squid.conf` and reloads Squid (`flab.squid config_save`, write ACL + `MUTATING`; files over 64 KB cannot be saved, and a failed reload is reported as a warning).
