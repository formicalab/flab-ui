# Cloudflare Tunnel (route `#cloudflared`, optional module `flab-ui-mod-cloudflared`)

Monitors and configures OpenWrt's `cloudflared` tunnel daemon (`Apps → Cloudflare Tunnel`), refreshed every 10 s.

- **Security:** `/etc/config/cloudflared` holds the tunnel token and `service list` contains `--token` on the command line. `flab.cloudflared.uc` never returns the token or raw command line to the browser, and `flab-cloudflared.json` grants staged UCI writes + `uci changes` without `uci get`.
- **Status & edge:** 3-tier bidirectional animated SVG tunnel diagram (`Local services` ↔ `cloudflared` ↔ `Cloudflare Edge PoPs`), service state, version, PID, RSS memory, parsed remotely managed ingress routes (`Updated to new configuration`), HA edge PoP connections, and connectivity precheck results.
- **Configuration:** rollback-protected (`Rollback · 30 s`) editing of `enabled`, write-only `token`, `protocol` (`auto`/`quic`/`http2`), `loglevel`, `logfile`, `metrics`, `region`, `edge_ip_version`, `retries`, `grace_period`, and config/cert paths.
- **Recent logs:** last 30 sanitized structured log entries from the configured log file (strictly restricted to `/var/log/` or `/tmp/` via `realpath`).
