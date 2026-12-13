# Squid proxy (route `#squid`, optional module `flab-ui-mod-squid`)

Monitors and configures OpenWrt's Squid HTTP proxy (`Apps → Squid proxy`), refreshed every 10 s.

- **Overview & rules:** service status, Squid version, PID, RSS memory, active TCP client connections on `http_port`, and parsed `http_access` / `acl` directives from `squid.conf`.
- **UCI settings:** rollback-protected (`Rollback · 30 s`) editor for `/etc/config/squid` (`http_port`, `http_port_options`, `visible_hostname`, `config_file`, `coredump_dir`, `mime_table`, `ssldb`, `ssldb_options`).
- **`squid.conf` editor:** validates changes with `squid -k parse` on a temporary file before atomically replacing `/etc/squid/squid.conf` and reloading Squid (`flab.squid config_save`, write ACL + `MUTATING`).
