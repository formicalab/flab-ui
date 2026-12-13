# UPS (route `#ups`, optional `flab-ui-mod-ups`)

Network UPS Tools (NUT) monitoring and safe-only instant commands, refreshed every 10 s from `flab.ups`.

- **Backend (`rpcd/ucode/flab.ups.uc`):** supports standalone, netserver, and netclient (`nut_monitor`) topologies by discovering local UPS units (`upsc -l`) and configured remote targets (`/etc/config/nut_monitor`), validating every name/host/port strictly. Queries `upsc`, connected clients (`upsc -c`), and supported safe instant commands (`upscmd -l`). Never exposes `nut_server` or `nut_monitor` credentials.
- **Safe-only instant commands (`flab.ups command`, write ACL + `MUTATING`):** strictly limited to non-power-disrupting commands (`beeper.mute`, `beeper.enable`, `beeper.disable`, `test.battery.start.quick`, `test.battery.start.deep`, `test.battery.stop`) on local UPS units with server-side `nut_server` authentication. Power-cutting commands (`load.off`, `shutdown.*`, `driver.killpower`) are hard-blocked.
- **Stat cards, health banner & Overview integration:** power state, battery charge %, runtime, load (with real/apparent power W/VA and power factor), and mains voltage; active `ups.alarm`, shutdown timers, `OB`/`LB`/`OVER`/`RB` surface immediately on both `#ups` and **Overview**.
- **Per-UPS sections:** hardware, power, self-test, firmware, delays, monitoring clients, NUT service & network topology (`upsd` listeners and `upsmon` status), Main Outlet + numbered outlets table, and searchable raw NUT variables. Links directly to `#metrics` when `flab-ui-mod-metrics` is installed.
