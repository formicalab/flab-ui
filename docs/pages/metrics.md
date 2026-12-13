# Metrics (route `#metrics`, optional `flab-ui-mod-metrics`)

Historical `collectd` RRD telemetry charts, refreshed every 30 s from `flab.metrics`.

- **Backend (`rpcd/ucode/flab.metrics.uc`):** discovers collectd hosts and metric groups dynamically from `/tmp/rrd` (or `luci_statistics` `DataDir`, restricted via `realpath` to `/tmp`, `/var`, or `/mnt`). Every host, plugin, and `.rrd` file is strictly allowlisted against `lsdir()` before invoking `rrdtool fetch`. Samples are downsampled to at most 140 buckets per chart so replies stay compact.
- **Frontend (`www/js/pages/metrics/`):** Tabler settings layout grouped into **System** (Load, Memory, CPU cores, Temperatures), **Network** (Interfaces, Wi-Fi), **Power** (UPS), and **Other**, with a time-range selector (`1h`, `6h`, `24h`, `7d`, `30d`). Only the active section is fetched on each poll. Pure-SVG responsive charts (`chart.js`) use Tabler CSS variables (light/dark native) with hover crosshair readouts and Min/Avg/Max/Last summary tables.
