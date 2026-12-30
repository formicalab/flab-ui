# Changelog

## 0.2.38 - 2026-12-30

### Wi-Fi 7 Multi-Link (MLO)

- **Wi-Fi radios:**
  - A multi-link (MLO) network is one row with a badge for each radio, listed under all of them.
  - Its **Status** tab shows each link's channel, width, BSSID and clients. A client on several links is counted once.
- **Editing MLO networks:**
  - Access points have a **Multi-link (MLO)** switch and a choice of radios.
  - **Add network** has a **Multi-link (MLO) access point** entry on routers with two Wi-Fi 7 radios of one chip.
  - Setups that cannot work are refused: a single radio, a mode older than Wi-Fi 7, or no suitable encryption.
- **Connected devices:** an MLO client is listed once, with every radio it uses. **Move to** is not offered for it, since the device chooses its own links.
- **Interfaces and Overview:** an MLO network is drawn in each of its radios on the board, is counted once, and its traffic is counted on the Overview.
- **Fixes:**
  - The default SAE password derivation was described as hunting-and-pecking; OpenWrt chooses it for each band.

After upgrading, reload the page.

## 0.2.37 - 2026-12-30

### A Clearer Overview, and Routers on 5G

- **Overview:** a new home network map in the style of the Routing page, showing:
  - **The Internet:** live download and upload, addresses, delegated prefix, gateway and DNS.
  - **Other connections**, **local networks** with Wi-Fi, and **VPN tunnels**, built from whatever interfaces the router has.
  - Live rates appear as placeholders until measured, so the page shows about a second sooner.
- **Cellular modems:**
  - The Internet card shows the operator, technology (such as 5G · LTE) and signal, with ModemManager or netifd's QMI protocol.
  - Behind carrier-grade or other NAT, it shows the public address the Internet sees, looked up by the router from cloudflare.com.
  - The Traffic page counts the modem's network device, and *Devices and Interfaces* no longer lists the modem as a missing device.
- **Traffic:**
  - Back returns to the view you came from in the connection details.
  - Destinations show their reverse DNS names.
- **Fixes:**
  - The Overview shows the number of Wi-Fi devices on routers without WED.
  - OpenVPN, Tailscale, GRE and other tunnels are listed as tunnels, not as local networks.

After upgrading, sign out and in again to see the modem details and public address.

## 0.2.36 - 2026-12-29

### Wi-Fi Details at a Glance, and Port Actions in One Place

- **Connected devices:** each Wi-Fi client shows its Wi-Fi generation and standard (such as *Wi-Fi 7 (802.11be)*), channel, link rates, authentication, cipher, SAE group and protected management frames, and a sortable security score.
- **Wi-Fi guide:** a new dialog explains the Wi-Fi generations, the security terms and how the score is computed. The device drawer shows each score as the sum of its parts.
- **Ethernet ports:**
  - A port's side panel holds its actions: **Acknowledge** clears its warnings, **Cable test** (now in the panel) and the new **Restart port**.
  - The link column shows tags for pause frames and EEE when they are on, including forced pause frames.
  - The EEE checkbox is disabled on ports whose driver does not support it.
- **Fixes:**
  - Wi-Fi 7 clients were shown as Wi-Fi 6 with the wrong security score.
  - Wi-Fi traffic arrows were swapped: ↓ now means towards the device.
  - The band badges of the connected devices have their colors.
  - A bad frame counted as two errors.
  - Unticked checkboxes no longer look disabled.

After upgrading, sign out and in again to see **Restart port**.

## 0.2.35 - 2026-12-29

### One Home Network Section, and a Leaner Codebase

- **Overview:** the home network map is now the first section, *Home network*, with the Internet and IPv6 delegation details under it. The map is smaller and also shows the uplink (name, protocol, uptime) and the delegated IPv6 prefix.
- **Fixes:** typing `@` or `$` in the firewall's custom nftables files no longer freezes the page.
- **Under the hood:**
  - Each module's manifest now sets its place in the menu and describes its package; the OpenWrt `Makefile` is generated from the manifests.
  - Duplicate code is merged (dialogs, row buttons, highlighters, helpers), and the shell is split into smaller modules.
  - The test runner runs four suites at a time (a full run takes about 8 minutes) and shows progress.

## 0.2.34 - 2026-12-29

### A Home Network Map, Safer Saves, and the Same Behaviour on Every Page

- **Overview:** a live map of the home network (Internet with its IPv4 and IPv6 addresses, the router, Ethernet, Wi-Fi and VPN tunnels) with moving dots for the traffic, a one-line health verdict, and the *System* card above the map.
- **Ethernet ports:** the front panel is drawn, lit by link and speed; a jack opens the port's settings.
- **Safer changes:**
  - **BGP:** `bird.conf` is written only when you confirm; until then the router runs a copy, so a reboot brings back the old file.
  - **Squid:** if the transparent port does not come up, the previous `squid.conf` is put back.
  - Every change that can cut your access (firewall, interfaces, VLANs, routes, Wi-Fi) asks the same confirmation.
- **Same behaviour everywhere:**
  - A save's rollback countdown and result show in the bell on any page.
  - Restart, stop, disconnect and power actions ask, show progress and report the result in one place.
  - A refresh keeps the focused field, the scroll position and open menus, and side panels ask before discarding what you typed.
  - A paused page says so when you come back to it, and unsaved edits stay in the bell.
- **Lighter on the router:** network status, Wi-Fi status and settings, and certificates answer several times faster.
- **Fixes:** checkboxes in the interface panels are no longer cut off; a settings restore waits for the router and reloads; a new stop icon for services; no sideways scrolling on a phone.

After upgrading, sign out and in again so the Overview may read the traffic counters.

## 0.2.33 - 2026-12-29

### A New Squid Page, and Configuration Files You Can Edit

- **Squid:** rebuilt around what an operator decides. A live diagram shows who can use the proxy, its ports and the access rules in order; sections for *Status*, *Access* (networks, blocked sites, ports, protections, custom rules and a tester), *Clients* (with names, requests and denials), *Settings* (port, name, cache, transparent HTTP, access log) and *Advanced*.
- **Editors:** configuration files share one editor with colors and line numbers that checks the syntax when you pause typing. Edits join the bell, with *View changes* and *Discard edits*, and the router refuses to overwrite a file that changed since you opened it.
  - `squid.conf`, `rc.local` and the raw crontab are editable.
  - **BGP:** `bird.conf` is editable and applied with BIRD's timeout: it is kept only once the sessions that were up are back.
  - **DNS:** a *Files* section edits Unbound's own files and restarts Unbound, putting the previous files back if it does not start.
  - **Firewall:** a *Custom nftables files* section shows `/etc/nftables.d` and checks it.
- **Stylesheet:** trimmed, using Tabler's classes where they do the job.

## 0.2.32 - 2026-12-28

### The GL-BE14000, and Traffic Figures That Count Offloaded Traffic

flab-ui is now developed on a GL-BE14000 (two switches, SFP, one Wi-Fi 7 chip with three radios, a fan). Hardware is detected, so other boards, including the GL-MT6000, behave as before.

- **Traffic:** hardware offload forwards most traffic past the CPU, so VLAN, PPPoE and Wi-Fi interfaces counted only a small part of it. The WAN is now measured on the port under its VLAN, and with WED the Wi-Fi rows, *All interfaces* and the Radios page's networks are measured from the connected clients.
- **Wi-Fi radios:** on a chip that shares one phy between several radios, each radio shows only its own channels, survey, scan results, standards and antennas.
- **Temperatures:** fans have their own gauge (speed and level), and a running fan no longer counts as throttling. Idle MediaTek radios are no longer shown as *Hot*.
- **Overview and header:** load averages for 1, 5 and 15 minutes, as `uptime` shows them; the busy share is in the *CPU usage* card.
- **Spanning tree:** STP run by `ustpd` is shown as on, without claiming a root bridge or port roles.
- **Ethernet ports and devices:** each switch port names the right PHY (none for an SFP cage), and a device learned in several VLANs is listed once.
- **Metrics:** fan speed has its unit.

## 0.2.31 - 2026-12-26

### Firewall: Everything Happens Inside the Router

- The traffic map is drawn inside the outline of the router and its firewall, since every path between zones is checked there, and the centre box is **Router itself**, traffic to or from the router.
- While the verdict matrix is scrolled into view, the map stays at the top, smaller, so pointing at a cell shows its packet without scrolling back (on windows of at least 992×700).

## 0.2.30 - 2026-12-26

### Firewall: Watch a Packet Take Its Path

- **Test a packet** and the **verdict matrix:** point at either and a dot travels that path in the traffic map with its verdict: `ACCEPT` arrives, `REJECT` is refused at the destination, `DROP` stops short. A matrix cell that rules override is starred, like the map's labels.
- **Fixes:** two opposite arrows pushed to the same side, for instance after moving a zone, no longer hide each other, and lines go back to their own width after a highlight.

## 0.2.29 - 2026-12-26

### An IPsec Page That Says Where Your Tunnels Lead

- **Overview:** a verdict in words, a map from the router over each tunnel to the networks behind it, *What if a tunnel fails?* (cut off, moved to a BGP standby path, or one path fewer; nothing is changed on the router), a timeline of the coming key renewals, and the connection table.
- **Follow a packet:** type an address and see the path it takes through the VPN, or that it does not use it.
- **Compare tunnels:** settings side by side, with the ones that differ highlighted.
- **Security:** where each tunnel loses points and what would raise its grade.
- **Tunnel pages and configuration:** a summary in words, Phase 1 and Phase 2 side by side, and each connection with its proposals, tunnels, authentication and secret together. All previous information and actions remain.
- **Fixes:** a hybrid post-quantum key exchange (`ake1`…`ake7`) is no longer scored as classical, and whether strongSwan should be running is read from `/etc/config/ipsec`, not `/etc/config/swanctl`.

The networks, *Follow a packet* and standby paths need the Routing module; without it the page shows the tunnels alone.

## 0.2.28 - 2026-12-26

### A Routing Page You Can Follow

- **Routes:** the sections follow how the kernel decides. *Where does a packet go?* shows a map of the router's exits with moving packets, and a lookup draws the packet's path and walks the policy rules, saying why each was skipped and why a route won. Then the rules in plain words, one section per routing table, what each interface contributes, the static routes and every route. Tables, rules, interfaces and routes are links, and Back returns.
- **BGP:** *How routes flow* draws what the neighbors send, down to the kernel, and what the router announces back. *Who carries what* shows which peer carries each prefix and simulates failed sessions without touching the router. Sessions are compared side by side and each has a tunnel diagram, timers and its configuration. Learned routes are listed by prefix.
- **BIRD configuration:** syntax highlighting, names that lead to their definition or session, an outline, *Hide comments*, and the line of a failed check is marked.
- **Fixes:** peer names in the BGP topology are no longer cut; `main` no longer disappears from the explanation of where static routes fit; netifd's IPv6 guard and interface-table rules are no longer shown as added by "unknown"; "Show this table" works.
- **Backend:** `flab.routing status` also reports IPv4 and IPv6 forwarding, the reverse path filter and the multipath hash policy.

## 0.2.27 - 2026-12-26

### One Traffic Animation, Clearer Icons

- **Diagrams:** every live link now shows traffic the same way, as round packet dots moving along the line, in both directions on two-way links (tunnels, BGP sessions, calls). The BGP topology's marching dashes and Asterisk's sliding progress bar are replaced, the IPsec control channel now shows its traffic too, and nothing moves when the system asks for reduced motion.
- **Icons:** reviewed against Tabler Icons. Ethernet ports, DNS, Dynamic DNS, WireGuard, Cloudflare Tunnel, Squid, UPS, Services, Metrics, Traffic, Overview, the Network menu, undo, sign-in, cron, backup and calls in progress have icons of their own that say what they are; the copy button and the `▸▾✓` text marks use Tabler icons.

## 0.2.26 - 2026-12-26

### Tabler 1.8.6 and Tabler Icons 3.62.0

- Updated the vendored Tabler CSS, JavaScript and theme script to 1.8.6, including fixes to form controls, navigation, avatars and modal/offcanvas behavior.
- Regenerated the 70-icon sprite from Tabler Icons 3.62.0.

## 0.2.25 - 2026-12-24

### Backend Hardening

- Working files (backups, diagnostic jobs, service jobs, worker slots, lookup cache, Squid check file) moved from `/tmp` to `/var/run`, where only root can create entries, so a compromised local service can no longer set those folders up first.
- A backup id is accepted only when the whole value matches, so a second line can no longer reach a shell command.
- The sign-in page's failed-attempt report, which anyone can call, no longer keeps password, reboot and other system changes waiting.

## 0.2.24 - 2026-12-23

### Backend: Request Queue, Service Jobs, Shared Secret Rules

- A request that finds every backend worker in use now waits for one (up to 6 s) instead of being refused, which showed as an error when two tabs loaded at once.
- Starting, stopping or restarting a slow service is no longer cut off after 20 s: the script runs as a job (up to 180 s) and the Services page waits for its result.
- What counts as a secret is defined once (`flab.redact`); `Authorization: Bearer <token>` in Cloudflare Tunnel logs now hides the token too.
- Methods that change the router are declared `write: true` where they are defined.
- `flab.system` is split: backup and restore moved to `flab.backup`, certificates and ACME to `flab.certs`. Sign out and in again after upgrading.

## 0.2.23 - 2026-12-22

### Complete Italian Translation, Tabler 1.8.3, Code Review & Documentation Cleanup

- **Italian (`it-IT`):** every page, drawer, dialog, tooltip and validation message is now translated, including the findings and warnings the router plugins return; dates and thousands separators follow the chosen language.
- **Tabler 1.8.3** (from 1.8.2) and Tabler Icons 3.59.0: better table-header contrast and sticky headers, visible focus rings and dimmed disabled choices; removed the local workarounds they replace.
- **UI consistency:** Routing and BGP cards use the same header as the rest of the app, Logs switches its views with tabs, the Services outcome is dismissed with ×, and a custom menu `group` in a module manifest is no longer dropped.
- **Fixed:**
  - IPsec, Cloudflare Tunnel and web-server settings showed validation errors blank or as `[object Object]`.
  - Wi-Fi neighbor scan errors were not shown; the spectrum drew your own 80/160 MHz channel around the primary channel.
  - A failed Wi-Fi disconnect or move, and a `squid.conf` saved but not reloaded, were reported as success.
  - Saving could truncate a `squid.conf` larger than 64 KiB; some Wi-Fi hosts with several MAC addresses had no name; the "no DNS tool" diagnostic error was empty.
  - Asterisk "Clear filters" left the recent-calls search and kind filter in place; "Skip to main content" opened Overview.
  - Asterisk log warnings were shown an hour off on a router without time-zone files, where Asterisk logs in GMT.
- **Cleanup:** removed dead code, unused reply fields and duplicated helpers, commented the code, condensed `docs/` to match the code, and rewrote the README (the install steps now list all the module packages to download).

## 0.2.22 - 2026-12-14

### Compact Copyable Values, Sortable Logs & Unified Sortable Table Headers

- **Compact `copyValue()` & DHCP IPv6 formatting (`css/app.css`, `core/clipboard.js`, `pages/dhcp/clients.js`):**
  - Removed Tabler's `32×32px` `.btn` minimum box from `.fl-copy` so copyable addresses keep tight line height across all pages.
  - Added an optional `suffix` argument to `copyValue()` so `IA_NA` and `IA_PD` tags sit cleanly beside DHCPv6 addresses/prefixes with the hover copy button trailing at the end (no phantom gap when unhovered).
- **Sortable `Time` column on System & Cloudflare Tunnel logs (`pages/logs/index.js`, `pages/cloudflared/index.js`, `www/i18n/it-IT.json`):**
  - Added clickable `Time` column sorting (`asc` oldest-first / `desc` newest-first) on **System → Logs** (adapting auto-follow scrolling, **Newest** jump direction/arrow, subtitle, and download order) and **Apps → Cloudflare Tunnel → Recent logs**.
- **Unified sortable table headers (`core/ui.js`, `docs/frontend.md`, all 9 sortable lists):**
  - Added shared `sortHead()` in `core/ui.js` using Tabler's `.table-sort` (double chevron `↕` when unsorted, single directional chevron `.asc`/`.desc` + `aria-sort` when active) and migrated every sortable table — including `pages/routing/parts.js` (Routing tables and BGP learned routes), Connected devices, Traffic usage, DHCP clients, Services, WireGuard peers, IPsec overview, System logs, and Cloudflare Tunnel logs.

## 0.2.21 - 2026-12-14

### Tabler 1.8.2, Badge & Status System Overhaul, Reliable Back Navigation, Unified Pending Changes & Full Italian (`it-IT`) Coverage

- **Tabler upgrade (`www/vendor/`, `core/dom.js`, `docs/frontend.md`):**
  - Upgraded vendored Tabler from `1.7.5` to `1.8.2` (WCAG color-contrast improvements, native `<dialog>` animations, `.table-responsive` mobile overflow fix, larger dropdown chevrons, and `tabler-theme.js` fix) and adopted `tabler.dispose(root)` in `disposeWidgets()`.
- **Badge & status indicator overhaul (`css/app.css`, `core/ui.js`, all pages):**
  - Raised `.small` to `13px` (matching `docs/frontend.md`), prevented `.small .badge` from shrinking below `12px`, raised form legends/hints to `14px`, improved `.badge-outline` contrast, made monospace/data badges selectable (`user-select: text`), and added hover/focus cues on interactive badges.
  - Made `rollbackBadge()` visually subtle (`fl-rollback` outline), automatically hidden for read-only logins (`!can('uci', 'set')`), dynamically resolved on System settings (`30 s` / `45 s`), and removed per-card repetition on DHCP pools and DDNS services.
  - Fixed badge bugs and semantic mismatches across pages: dynamic `timeoutS` function interpolation in `core/editpage.js` / `core/forms.js`; calm `bg-primary` bell badge for valid edits (blinking red only on validation errors); DNS zone legend colors/empty-state visibility and unified `new`=`info` draft badges; verdict-colored firewall hit-rate dots; `SECURITY_KIND` on Wi-Fi radios; Overview CPU 10 s sample window and neutral `"No cooling devices"` badge; IPsec overview summary badge; iperf `"finished"` verification; neutral PPE hardware-bound flow counts; decluttered DHCP client state badges and BGP/Radio/Bridge headers; and adopted `copyValue()` for IPs/CIDRs/prefixes across Connected devices, DHCP, DNS, IPsec, WireGuard, BGP, Cloudflared, Squid, and Logs.
- **Reliable Back navigation & zero inline Save buttons (`core/backnav.js`, `core/app.js`, `pages/squid/*`):**
  - Tracked `flDepth` in `history.state` so returning to a visited page skips orphaned in-page entries in a single Back press, added `stepBack()` for safe in-page Back buttons, replaced initial empty-hash `location.hash` assignment with `history.replaceState`, and unified `layout.jump()` on Overview and IPsec.
  - Wired `/etc/squid/squid.conf` into `pages/squid/model.js` and `createEditor`'s `saveExtra` (also fixing `problems()` `text` keys), removing the last inline Save button so every configuration change goes through the pending-changes bell.
- **Shell ergonomics, usability & accessibility (`core/app.js`, `core/controls.js`, `core/drawer.js`, `core/sections.js`, `www/index.html`):**
  - Added cross-route unsaved-draft tracking in the pending-changes bell (with **Open** jump links), auto-closing of the bell dropdown on Save/Discard/Show, instant form reset on Discard, and a `beforeunload` guard while edits are pending.
  - Unpinned `.fl-summary` stat cards out of `.fl-pin` for more vertical room, made the left `createSections()` sidebar sticky on `lg+`, added visible desktop `.nav-segmented` view tabs for 2–4 plain views (with `<select>` fallback), preserved last-good data on transient background poll errors with a **Retry** banner, added **Paused**/**Stale** cues on the timestamp, surfaced theme and auto-refresh controls in the mobile user menu, unified all search inputs onto `searchControl()` with `/` shortcut hints, added a `?` keyboard-shortcuts modal, dynamic `document.title`, inline SVG router favicon, drawer focus restoration, `.num` tabular figures, consistent `table-hover` and `btn-ghost-danger` row-remove buttons, `table-sort` on DHCP/Services/WireGuard/IPsec, and **Clear filters** buttons on filtered empty states.
- **Full Italian (`it-IT`) localization (`www/i18n/it-IT.json`, `core/drawer.js`, `core/modal.js`, page helpers):**
  - Added automatic translation to `openDrawer()`, `openDialog()`, and page helper modules (`interfaces/panelparts.js`, `routing/parts.js`, `toolbox/parts.js`, `traffic/parts.js`), wrapped remaining raw table headers/toolbars/legends, and added ~500 Italian translations across all modules and schemas.

## 0.2.20 - 2026-12-13

### Scheduled Tasks (cron), Maintenance (Reboot & Root Password), Editable IPsec & Cloudflare Tunnel / Squid Modules

- **Scheduled tasks (cron) & local startup (`flab.system`, `pages/settings/{tasks.js,cron-model.js,extras-model.js,schema.js}`, `core/editpage.js`):**
  - Added `flab.system` `tasks`, `cron_save` (server-side 5-field / `@special` validation, atomic writes, automatic `cron` reload), and `startup_save` (`/etc/rc.local`).
  - Added **Scheduled tasks (cron)** section to **System settings** with human-readable schedule descriptions (including ranges, lists, weekday ranges, and explicit day-OR-weekday gotcha warning), preset-assisted Add/Edit side drawer with field & symbol legend, raw crontab view, and `/etc/rc.local` editor.
  - Moved `Cron log level` (`system.cronloglevel`) into **Scheduled tasks (cron)** and renamed **Kernel, cron and memory** to **Kernel and memory**.
  - Added optional `saveExtra()` hook to `core/editpage.js` so `/etc/crontabs/root`, `/etc/rc.local`, and `cronloglevel` all flow through the unified top-bar pending-changes bell with no inline Save buttons.
- **System maintenance — Confirmed Reboot & Root Password (`flab.system`, `pages/settings/{access.js,backup.js}`):**
  - Added `flab.system password_set` (pipes credentials via `popen('/bin/passwd root')` stdin — never in `argv` or logs) with a **Change root password** dialog under **Remote access**.
  - Added `flab.system reboot` (2 s delayed detached reboot) with a confirmed **Reboot router** card under **Backup & restore** and automatic reconnect polling until the router returns.
- **Editable IPsec (`strongswan-swanctl`) & unified bidirectional topology (`flab.ipsec`, `rpcd/acl.d/flab-ipsec.json`, `pages/ipsec/{model.js,editor.js,diagram.js,overview.js,index.js}`):**
  - Added non-secret `flab.ipsec config` and write-only staged UCI editing on `/etc/config/ipsec` (no `uci get ipsec`; `'ipsec'` enforced in `security.test.mjs` `secretConfigs`).
  - Added **Configuration** section (`Rollback · 30 s`) with dropdown + chip pickers for proposals/tunnels/auth rounds, algorithm dropdowns with recommended/optimal labels, cross-reference validation, explanatory field hints, and write-only pre-shared secrets.
  - Merged the IPsec topology SVG and connections table into a single unified card, added bidirectional arrows and animated traffic dots in both directions across the overview and per-connection diagrams, and prefixed live-status sidebar groups with **Current status:**.
- **Optional Cloudflare Tunnel module (`flab-ui-mod-cloudflared`, route `#cloudflared` under Apps):**
  - Added `rpcd/ucode/flab.cloudflared.uc`, write-only `rpcd/acl.d/flab-cloudflared.json` (`'cloudflared'` enforced in `secretConfigs`, never exposing `--token` from `service list`), `www/modules/cloudflared.json`, and `pages/cloudflared/{index.js,model.js,diagram.js}`.
  - Displays a 3-tier bidirectional animated SVG tunnel diagram (`Local services` ↔ `cloudflared` ↔ `Cloudflare Edge PoPs`), remotely managed ingress routes, HA edge PoP connections, connectivity precheck results, sanitized structured logs, and rollback-protected `/etc/config/cloudflared` editing.
- **Optional Squid proxy module (`flab-ui-mod-squid`, route `#squid` under Apps):**
  - Added `rpcd/ucode/flab.squid.uc`, `rpcd/acl.d/flab-squid.json`, `www/modules/squid.json`, and `pages/squid/{index.js,model.js}`.
  - Shows live service status/RSS, active TCP proxy clients, parsed `http_access` / `acl` rules, rollback-protected `/etc/config/squid` editing, and a `squid -k parse`-validated `/etc/squid/squid.conf` editor.
- **Localization, docs & tests (`www/i18n/it-IT.json`, `docs/*`, `tests/*`):**
  - Added complete Italian (`it-IT`) translations and unit tests for cron, IPsec, cloudflared, and squid models.

## 0.2.19 - 2026-12-13

### UPS & Metrics Modules, Hardware Offload/WED, Unified System Settings (ACME, uhttpd, SSH) & Rollback Badges

- **Optional UPS module (`flab-ui-mod-ups`, route `#ups` under Apps):**
  - Added `rpcd/ucode/flab.ups.uc` (`status`, `command`), `rpcd/acl.d/flab-ups.json`, `www/modules/ups.json`, and `pages/ups/index.js` for Network UPS Tools (NUT) standalone, netserver, and remote netclient monitoring (`upsc -l`, `upsc <target>`, `upsc -c`, `upscmd -l`).
  - Displays online/battery/alarm posture, charge, runtime, load, input/output voltage, frequency, float power factor, outlets, connected NUT clients, raw variables, Overview battery/hardware alerts, and confirmed safe-only `upscmd` actions (`beeper.*`, `test.battery.*`) while hard-blocking power-cutting commands.
- **Optional Metrics module (`flab-ui-mod-metrics`, route `#metrics` under System):**
  - Added `rpcd/ucode/flab.metrics.uc` (`list`, `series`), `rpcd/acl.d/flab-metrics.json`, `www/modules/metrics.json`, and `pages/metrics/{index.js,chart.js}` serving downsampled `collectd` RRD time-series (strictly `lsdir()`-allowlisted) rendered as interactive pure-SVG charts across `1 h` to `30 d` ranges.
- **Multi-router Hardware Offload & WED Inspector (`flab.traffic offload`, `flab.radio`, `pages/traffic/offload.js`, `pages/radios/hardware.js`):**
  - Generalized Wireless Ethernet Dispatch (WED) discovery across all `/sys/module/*/parameters/wed_enable` drivers (`mt7615e`, `mt7915e`, `mt7996e`), `/sys/kernel/debug/wed*/{txinfo,rxinfo}` hardware TX/RX counters, MediaTek `ppe*` bound flows, `fw4` software/hardware offload + `bridger` prerequisites, and `WED` badges on `#radios`.
- **IPsec ↔ BGP cross-linking (`pages/ipsec/*`, `pages/routing/bgp/*`, `pages/index.js`):**
  - Linked BGP sessions traversing IPsec tunnels bidirectionally via clickable `BGP over tunnel` badges in IPsec diagrams and `IPsec · <name>` badges in BGP peer cards.
- **Unified System settings — Certificates & ACME, Web server (`uhttpd`), and Remote access (`dropbear`):**
  - Added `flab.system` `certs`, `acme_renew`, `acme_abort`, `access_config`, and `ssh_keys_save` plus dedicated write-only `rpcd/acl.d/flab-acme.json` (no `uci get acme`, keeping DNS API credentials write-only).
  - Added **Certificates** (X.509 expiry table + Overview expiry alerts, ACME global settings, side-drawer profile editor with all 214 discovered `acme.sh` DNS API providers and per-provider variable hints, `ec384` recommendation, RSA⇄ECDSA symlink warning, and confirmed Renew/Abort), **Web server** (`/etc/config/uhttpd` instances, TLS cert picker, and self-signed defaults with 45 s rollback and self-lockout guards), and **Remote access** (Dropbear SSH + `/etc/dropbear/authorized_keys` with lockout protection).
  - Unified `system`, `acme`, `uhttpd`, and `dropbear` edits under `#settings`'s single top-bar pending-changes bell (`settings/extras-model.js`, `settings/uhttpd-model.js`) and improved `core/editpage.js` to only revert configs with staged changes and support dynamic rollback timeouts.
- **System menu ordering & consistent Rollback badges (`pages/index.js`, `core/ui.js`, all 10 editable pages):**
  - Reordered the **System** menu logically (`System settings`, `Services`, `Metrics`, `Toolbox`, `Logs`) and folded `uhttpd` into **System settings** (`#uhttpd` kept as an alias).
  - Added a compact shared `rollbackBadge()` pill (`Rollback · 30 s` / `45 s` / `90 s`) to every editable section/card header across all 10 rollback-protected pages, plus full Italian (`it-IT`) translations and unit/browser test coverage.

## 0.2.18 - 2026-12-13

### IPsec NAT-T, Initial-SA PFS, Tunnel Actions & Hardening

- **IPsec NAT-T visibility, initial-SA PFS & strongSwan 6.x (`rpcd/ucode/flab.ipsec.uc`, `pages/ipsec/diagram.js`, `connection.js`):**
  - Exposed `nat_local` and `nat_remote` alongside `nat` and `floated` on IKE SAs and made Phase 1 transport (`UDP/500 · Direct (no NAT)` vs. `UDP/4500 · NAT-T (local/remote/both sides)`), per-endpoint `Behind NAT` badges, Phase 2 encapsulation (`Native ESP · proto 50` vs. `UDP-encap` NAT-T), and overview topology map NAT-T pills explicit.
  - Credited configured PFS on initial IKEv2 `IKE_AUTH` Child SAs (`ke_configured`, labeled `(on rekey)`) when every configured `esp_proposals` entry requires PFS, avoiding false `No PFS` warnings before the first `CREATE_CHILD_SA` rekey while still warning if a rekeyed Child SA lacks `dh-group`.
  - Updated `swanctl --version` parsing to support strongSwan 6.x (`strongSwan 6.2.0 swanctl`) as well as 5.x.
- **Confirmed IPsec tunnel actions (`rpcd/ucode/flab.ipsec.uc`, `rpcd/acl.d/flab-ipsec.json`, `pages/ipsec/actions.js`, `connection.js`, `index.js`):**
  - Added write-ACL-gated `flab.ipsec action` (`rekey_ike`, `rekey_child`, `initiate`, `terminate`), serialized in `flab.worker`'s `MUTATING` list and strictly validated against `swanctl --list-conns`.
  - Added confirmed **Rekey IKE**, **Terminate**, **Rekey**, and **Initiate** action dialogs previewing the exact `swanctl` command and displaying its output.
- **Backend security & hardening (`rpcd/ucode/flab.network.uc`, `rpcd/ucode/flab.asterisk.uc`):**
  - Moved `flab.network` OUI and reverse-DNS caches into a `0700` directory (`/tmp/flab-cache/`) with atomic temp-file + `rename()` writes, added `one_line()` validation, and bounded `rdns_lookup` to 1 s per IP / 5 s per batch.
  - Redacted SIP Digest `response="..."` values on `Authorization` / `Proxy-Authorization` headers in Asterisk PJSIP Logger entries, rejected negative integer entry numbers in `pjsip_history_entry`, and enforced `one_line()` across `resolve` and `reload`.
- **Localization, docs & tests (`www/i18n/it-IT.json`, `core/clientdrawer.js`, `docs/*`, `tests/*`):**
  - Deduplicated 57 duplicate keys and pruned 37 dead keys from `www/i18n/it-IT.json`, added missing translations (including Client 360° Wi-Fi dialogs and IPsec NAT-T/actions), and enforced unique + used keys in `tests/shell/i18n.test.mjs`.
  - Aligned polling intervals, repository layout, backend method tables, and page descriptions across `README.md` and `docs/`.
  - Sped up integration and browser tests (`tests/run-all.ps1` parallel runner, shared Playwright cache, tar-over-SSH, poll hooks), fixed browser-test drift in `tests/asterisk/live.mjs` and `tests/network/live.mjs`, and added IPsec NAT-T, PFS, and action-validation tests.

## 0.2.17 - 2026-12-10

### odhcpd Interface-Keyed ubus Compatibility & Cleanup

- **odhcpd ubus lease & RA compatibility (`rpcd/lib/flab/util.uc`, `flab.wifi.uc`, `flab.network.uc`, `flab.traffic.uc`, `flab.diag.uc`, `www/js/pages/dhcp/model.js`, `www/js/core/clientdrawer.js`):**
  - Added shared `odhcpd_leases()` helper in `flab.util` and updated all backend plugins (`flab.wifi`, `flab.network`, `flab.traffic`, `flab.diag`, and `dhcpv6_by_mac`) to accept both the newer `interface.<name>.leases` shape and the legacy `device.<dev>.leases` shape from `dhcp ipv4leases` / `dhcp ipv6leases`.
  - Updated `readDhcp()` (`pages/dhcp/model.js`) and `findLeases()` (`core/clientdrawer.js`) to support both the newer `interface.<name>` format (with `device` and `leases`/`prefixes`) and the legacy `device.<dev>` / `interfaces.<dev>` formats across `ipv4leases`, `ipv6leases`, and `ipv6ra`.
- **Cleanup, tests & docs (`pages/ipsec/diagram.js`, `tests/dhcp/*`, `tests/network/clientdrawer.test.mjs`, `tests/traffic/mkfx.mjs`, `docs/pages/dhcp.md`, `docs/backend.md`):**
  - Removed unused `connRate()` helper in `pages/ipsec/diagram.js` and added unit test coverage for both odhcpd ubus shapes across DHCP, Client 360°, and Traffic fixtures.
  - Updated `docs/pages/dhcp.md` and `docs/backend.md` to document both odhcpd ubus formats and `flab.util` helpers.

## 0.2.16 - 2026-12-07

### Asterisk PJSIP Logger & Section Scroll-to-View

- **Asterisk PJSIP Logger (`rpcd/ucode/flab.asterisk.uc`, `rpcd/acl.d/flab-asterisk.json`, `rpcd/lib/flab/worker.uc`, `pages/asterisk/pjsiplogger.js`, `overview.js`, `index.js`, `state.js`):**
  - Added a **PJSIP Logger** section under **Overview → Log** backed by Asterisk's in-memory `res_pjsip_history.so` ring buffer (`pjsip set history on|off|clear`, `pjsip show history`, `pjsip show history entry <num>`), avoiding RAM log file growth.
  - Added **Start** / **Stop** and **Clear** controls (gated on `flab.asterisk pjsip_history_control`), 2 s live polling while capturing, direction (`RX`/`TX`) and text filters, **Expand all** / **Collapse all** controls (collapsed by default with click-to-expand inline full SIP packet details), and **Export** to `.txt`.
  - Fixed `parse_pjsip_history_entry` to recognize `Sent to` headers for TX packets and added `pjsip_history` / `pjsip_history_entry` / `pjsip_history_control` assertions in `tests/asterisk/`.
- **Section Scroll-to-View (`core/sections.js`):**
  - Automatically scrolls the right-hand section panel into view (accounting for sticky headers) when clicking a subsection tab whose panel is off-screen, including lazy-loaded sections.
- **Documentation & Localization (`docs/pages/asterisk.md`, `www/i18n/it-IT.json`):**
  - Documented PJSIP Logger and added Italian (`it-IT`) translations.

## 0.2.15 - 2026-12-07

### Housekeeping, Unit Tests & Documentation

- **Dead code & unused import cleanup (`pages/connected/index.js`):**
  - Removed the superseded local `deviceDetail` panel, Wi-Fi disconnect/steer modal helpers, and unused imports now handled by the unified **Client 360°** drawer (`core/clientdrawer.js`).
- **Focused unit tests (`tests/network/clientdrawer.test.mjs`, `tests/wifi/spectrum.test.mjs`):**
  - Added pure unit tests for `isRandomizedMac` (Wi-Fi privacy / locally administered MAC detection) and `cleanestChannels` (2.4 GHz and 5 GHz channel scoring).
- **Documentation refresh (`docs/architecture.md`, `docs/pages/connected.md`, `docs/pages/radios.md`, `docs/pages/traffic.md`):**
  - Aligned architecture and page docs with Client 360° (on-demand OUI/rDNS lookups and caching), the merged radio Hardware block + Neighbor spectrum SVG, and `HW offload` / `SW offload` badges.

## 0.2.14 - 2026-12-07

### Client 360°, Wi-Fi Neighbor Spectrum & HW Flow Offload

- **Unified Client 360° drawer (`pages/clientdrawer.js`, `pages/index.js`, `rpcd/ucode/flab.network.uc`):**
  - Added a shared `openClientDrawer()` across **Connected devices**, **DHCP → Clients**, **Traffic → Connections**, and **Traffic → Usage**, correlating DHCPv4/v6 leases, Ethernet port/bridge/link, Wi-Fi link & security score, `nlbwmon` period usage, top active `conntrack` flows, Toolbox quick actions, Wi-Fi **Move to** / **Disconnect**, and **Make static** (staging a new static DHCP lease in the review bell).
  - Added locally administered / randomized MAC (**Private MAC**) detection, on-demand `flab.network oui` vendor lookup (cached in `/tmp/flab-oui.json`), and on-demand `flab.network rdns` reverse DNS for connection peers (cached in `/tmp/flab-rdns.json`), with a transparency note in the drawer.
  - Gated **Make static** on `dhcpAvailable()` so optional-module installs without `flab-ui-mod-dhcp` omit it cleanly.
- **Wi-Fi Neighbor Spectrum & Radio Card Layout (`pages/radios/spectrum.js`, `section.js`, `hardware.js`, `rpcd/ucode/flab.radio.uc`):**
  - Added on-demand `flab.radio scan` (`iw dev <if> scan ap-force`) and a **Scan neighbors** button in each radio's header that opens an inline SVG channel/frequency spectrum, least-crowded channel recommendations, and a neighbor AP table.
  - Merged **Hardware** details into the top of the main radio panel and removed items already shown in the card header, live figures, and channel strip.
- **Hardware Flow Offload Visibility (`rpcd/ucode/flab.traffic.uc`, `pages/traffic/model.js`, `connections.js`):**
  - Distinguished `HW offload` (`HW_OFFLOAD`) from `SW offload` (`OFFLOAD`) in connection state badges and added an **Offloaded** summary card on **Traffic → Connections**.
- **Italian (`it-IT`) localization (`www/i18n/it-IT.json`):**
  - Added translations for Client 360°, Neighbor spectrum, and offload labels.

## 0.2.13 - 2026-12-07

### Complete IPsec Italian Translation (`it-IT`)

- **Translated remaining IPsec dynamic & backend strings (`pages/ipsec/*.js`, `www/i18n/it-IT.json`):**
  - Translated sidebar connection states (`established`, `connecting`, `deleting`, `down`), backend rating notes
    (`part.note`, including the PQC / ML-KEM and PSK entropy notes), backend warnings (`w.text`), state badge tooltips,
    Toolbox button tooltips, and interface/packet labels (`via`, `pkts`).

## 0.2.12 - 2026-12-07

### IPsec Italian Translation (`it-IT`)

- **Complete `it-IT` localization for IPsec (`pages/ipsec/*.js`, `www/i18n/it-IT.json`):**
  - Wired `t()` / `tn()` across `index.js`, `daemon.js`, `overview.js`, `connection.js`, `diagram.js`, and `names.js`
    (covering the VPN topology map, Phase 1 / Phase 2 diagrams, algorithm details, DPD/close actions, PQC-aligned
    security score table, and health findings).
  - Added all corresponding Italian translations to `www/i18n/it-IT.json` (verified by `tests/shell/i18n.test.mjs`).

## 0.2.11 - 2026-12-07

### IPsec VPN Revamp & PQC-Aligned Security Scoring

- **Unified connection & topology diagrams (`pages/ipsec/diagram.js`, `connection.js`):**
  - Replaced the connection header progress bar with a two-box Phase 1 / Phase 2 diagram: **Phase 1** displays a solid
    bidirectional control-channel line, UDP/NAT-T port, and negotiated Phase 1 algorithms; **Phase 2** embeds the
    directional traffic tracks (`Router → Peer` left-to-right green, `Peer → Router` right-to-left blue, each with an
    inline moving-dot arrow and live `trend()` sparkline) alongside `Child SA (since rekey)` counters.
  - Moved the local tunnel interface details (`sa.iface`, IPv4/IPv6 addresses, MTU/zone/link, and overall interface
    counters aligned at the bottom) and remote network selectors into the endpoint nodes, removing the separate bottom
    counters card.
  - Added a hub-and-spoke **VPN topology** SVG map on **All connections** with animated links, tunnel counts, and
    click-to-open navigation.
- **Section order & clearer Phase 1 / Phase 2 algorithm details (`pages/ipsec/index.js`, `connection.js`, `names.js`):**
  - Moved **strongSwan daemon** and **Security score** first in the sidebar and defaulted to **strongSwan daemon**.
  - Merged the per-part security score bars directly into the **Phase 1 · IKE security association** and **Phase 2 · Tunnel**
    cards with algorithm-specific descriptions (`encDetail`, `hashDetail`, `keDetail`, `authDetail`), full copyable IKE
    SPIs, byte/packet rekey limits, plain-language DPD/close action descriptions, and removed redundant/static labels.
- **PQC-aligned security score (`rpcd/ucode/flab.ipsec.uc`, `pages/ipsec/daemon.js`):**
  - Updated scoring weights in line with NIST's Dec 2026 PQC statement: reserved `good` key-exchange/PFS scores for
    `ML-KEM` / hybrid PQC groups, capped purely classical strong groups at `fair` (noting *harvest-now, decrypt-later*
    risk), lowered `MODP-2048`/`ECP-224` to `weak`, and tightened `AES-128-GCM` and `SHA-256` to `fair` so 256-bit AEAD
    and `SHA-384`/`SHA-512` remain `good`.

## 0.2.10 - 2026-12-06

### Firewall Traffic Map & Packet Simulator

- **Interactive splines & persistent layout (`pages/firewall/diagram.js`):**
  - Focused-zone view now displays both outgoing and incoming inter-zone arrows with staggered Router↔Zone labels so
    opposite pills never collide, and clicking whitespace around the SVG restores **All zones** without altering layout.
  - Arrows and intra-zone self-loop rings are draggable (bend any spline through the cursor; orbit and stretch self-loop
    rings smoothly around their zone box) and persist with box positions and zoom level in `localStorage`
    (`flab-fw-diagram`, cleared by **Reset layout**). Double-clicking any bent arrow or ring snaps just that curve back
    to automatic routing.
  - Slimmed down arrow strokes across all views (`1.3–1.5 px` active, `1.0 px` / `opacity 0.5` with sparser `1.5 5` dots
    for default `REJECT`/`DROP` blocks) so live `ACCEPT` and rule-overridden paths stand out clearly.
- **Protocol-aware Packet Simulator (`pages/firewall/simulate.js`, `matrix.js`, `rules.js`, `index.js`):**
  - Placed **Test a packet** directly above the diagram and wired hover across the bar to cross-highlight the exact
    `From → To` arrow and matrix cell.
  - Added full IP protocol support (`ESP (IPsec · 50)`, `AH (IPsec · 51)`, `GRE`, `IGMP`, `SCTP`, any protocol present
    in live rules/redirects, plus **Other…**), canonical name ↔ IANA number matching, `tcpudp`, and accurate OpenWrt UCI
    `proto='icmp'` + `family='ipv6'`/`'ipv4'` matching for `ICMPv6` vs `ICMP`.
  - Matched rules and port forwards now display their `#<n>` table index as a clickable link that jumps directly to the
    exact row in **Traffic rules** or **Port forwards and NAT** (clearing any active filter and highlighting the row).

### Browser Back Navigation & Calmer Refresh Defaults

- **Consistent browser Back across all modules (`core/sections.js`, `core/controls.js`, `core/app.js`):**
  - Added `layout.jump(id)` with a live per-prefix registry and scroll restoration in `core/sections.js`, wired sidebar
    section clicks and all module `jump` handlers (`firewall`, `routing`, `bgp`, `dhcp`, `dns`, `ddns`, `wireguard`,
    `settings`) into `core/backnav.js`, recorded non-hash view switches in `tabsControl`, and preserved per-route scroll
    position in `core/app.js`.
- **Calmer polling defaults:** increased default refresh intervals to `10s` on Overview, Interfaces, Wi-Fi radios,
  Routing, WireGuard, IPsec, and Services, and `30s` on System settings.

## 0.2.9 - 2026-12-06

### Internationalization (`en-US` and `flab-ui-i18n-it`)

- **Lightweight runtime-discovered i18n (`core/i18n.js`):** English (`en-US`) is built in with zero extra fetches;
  optional language packs install `/www/flab/i18n/<locale>.json` (starting with `flab-ui-i18n-it` for `it-IT`, ~2,980
  translated entries covering the shell, login, Overview, System settings, Asterisk, Firewall, and all feature modules).
  `flab.system modules` discovers installed catalogs at runtime from `_meta.label`, and the user menu (now with a
  chevron-down visual cue) offers the language switcher whenever more than one language is installed.
- **Automated coverage test:** `tests/shell/i18n.test.mjs` verifies locale detection, interpolation, pluralization, and
  that every literal `t()`/`tn()` call in `www/js/` is translated in `www/i18n/it-IT.json`.

### Firewall visual redesign and zone-deletion fix

- **Interactive Router-in-the-Middle Traffic Map & unified Matrix:** merged the visual traffic map and Final Verdict
  Matrix under **Who can reach whom**, with automatic circular crossing minimization, draggable boxes + **Reset layout**,
  **`−` / `100%` / `+`** zoom, **Download PNG** (2× retina, CSP-compliant) and **Download SVG** (SVG 1.1 compatible
  with PowerPoint), animated packet dots along `ACCEPT` paths, soft Router glow, live hover cross-highlighting with the
  matrix, clickable **`NAT`** and refused-packets pills, and click-background to return to **All zones**.
- **Rigorous `fw4` verdict semantics & inline editing:** replaced synthetic `BLOCKED` with real `fw4` verdicts
  (`ACCEPT`, `REJECT`, `DROP` — never translated), added `(def)` and dotted lines for global `defaults.*` fallbacks,
  moved **Default policies** above the diagram with color-coded segmented buttons, added an inline focused-zone policies
  & forwardings editor, a read-only **Path Inspector** drawer showing Step 1 (matching rules) + Step 2 (governing
  policy), a 1-row client-side **Test a packet** simulator, zone-filter + search on **Traffic rules**, color-coded
  `Default (VERDICT)` badges and inline direction sublabels on **Zones**, and changed Firewall's refresh cadence to 10 s.
- **Fixed zone deletion rollback (`rpcd/ucode/flab.firewall.uc`):** `loaded_zones` now checks for rules inside
  `input_<zone>` rather than chain existence alone, ignoring empty ghost chains left behind by `fw4 reload`'s
  `flush table inet fw4` after a zone is deleted.
- **Shell polish:** disabling **Pause** when auto-refresh is set to **Off** (keeping the `Off ▾` dropdown full contrast),
  fixing `alert-dismissible` `×` placement on save outcome banners (`core/forms.js`), and protecting raw user-defined
  section titles (`raw: true` in `core/sections.js`) so Asterisk contexts like `unavailable` are never translated.

## 0.2.8 - 2026-12-06

### Shell and navigation

- **Auto-refresh interval dropdown and override:** added a separate `cmd-interval` dropdown beside **Pause** in the top
  header showing the active page's polling cadence and offering browser-local overrides (`Default`, `3s`, `5s`, `10s`,
  `30s`, `1m`, `Manual only`) persisted in `localStorage` via `core/prefs.js`; the badge dims with a strikethrough when
  polling is paused or off, and **Refresh** spins its icon while a manual reload is in flight.
- **Consistent Pause button and top-bar order:** added `pauseControl` to **Overview** and **Toolbox** so every page has
  **Pause**, reordered the top bar to `Refresh`, `Pause`, interval so auto-refresh controls sit together, and added
  keyboard shortcuts (`r` to refresh, `p` to pause/resume, `/` to focus the page filter).
- **CSS and laptop layout:** trimmed `www/css/app.css` to non-replaceable rules using Tabler utilities and raised the
  sticky `.fl-pin` height threshold to `900px` so laptops get more scrollable content area.

### Overview, Asterisk and copy ergonomics

- **WAN interface uptime and stat-card alignment:** **Overview → Internet connectivity** now shows `netifd` interface
  uptime (`up <duration>`) for IPv4 and IPv6; Overview stat cards now match the sidebar section order (`Uptime`,
  `Internet`, `CPU load`, `Memory`, `Temperature`, `Free storage`), highlight the active section, and use consistent
  green healthy tones across thresholded metrics.
- **Inline one-click copy (`copyValue`):** added hover-revealed copy buttons (always visible on touch devices) for WAN
  addresses, DNS servers and IPv6 prefixes on **Overview**, keys/addresses/endpoints on **WireGuard**, MACs/IPs/prefixes
  on **Connected devices**, and Remote IDs/traffic selectors/SPIs on **IPsec**.
- **Asterisk polling cadence:** **Calls in progress** now polls every `3s` while other polled Asterisk views use `10s`
  (**Configuration files** remains unpolled), with immediate timer rescheduling when switching views.

## 0.2.7 - 2026-12-05

### Toolbox and diagnostics

- **TLS ClientHello negotiation, ALPN and post-quantum (PQ) presets:** the **TLS certificate** check now captures the
  router's actual `ClientHello` via `openssl s_client -trace` (when supported) and renders a **Handshake negotiation**
  card comparing offered TLS versions, key-exchange curves/KEMs (with initial `key_share` and `HelloRetryRequest`
  indicators), cipher suites, signature algorithms and ALPN protocols against what the server picked; added **ALPN** and
  **Key exchange** preset selectors (including post-quantum ML-KEM + classical, post-quantum only and classical only) and
  recognised musl/OpenSSL `BIO_lookup_ex: Name does not resolve` failures clearly.
- **Faster AS lookups, per-interface checks, encrypted DNS and capture safeguards:** **Traceroute** and **MTR** now run
  Team Cymru origin, RIPE `whois` and AS-name lookups in parallel waves; **Connectivity check** accepts an optional source
  interface or tunnel (`From`); **DNS** auto-switches `A`/`AAAA` to `PTR` when an IP address is entered and offers TCP and
  encrypted DNS (`+tls`, `+quic`, `+https` when `kdig` supports them); **Packet capture** adds a known-device IP/MAC picker
  and bounds `/tmp` tmpfs usage so at least 8 MiB remains free; and **Connectivity check**, **TLS certificate**, **DNS
  comparison** and **DNS trace** now offer plain-text **Copy report** summaries.
- **Cross-page Toolbox links:** extended `openTool()` with option overrides and added contextual **Ping**, **Traceroute**,
  **Capture**, **Lookup** and **Check tunnel** actions across **Connected devices**, **WireGuard**, **IPsec**, **DNS /
  Dynamic DNS** and **Asterisk**.

### Packaging and CI

- **Complete subpackage dependencies and APK manifest verification:** added missing `+flab-ui-mod-network` and
  `+rpcd-mod-file` `DEPENDS` on `flab-ui-mod-wireless`, `flab-ui-mod-dhcp` and `flab-ui-mod-routing`, enforced cross-page
  ES imports and rpcd ACL `ubus` object reachability in `tools/check-openwrt-feed.mjs` (plus `--subset` for phased upstream
  submissions), verified installed rootfs files against `tools/artifact-manifest.json` in `release.yml`, and guarded post-install
  `ubus` reloads inside unbooted containers.

## 0.2.6 - 2026-12-05

### Packaging and CI

- **Streamlined two-workflow CI and release pipeline:** `.github/workflows/ci.yml` (`ubuntu-slim`, ~25 s) runs pure tests,
  BusyBox `ShellCheck`, `tools/check-openwrt-feed.mjs` and OpenWrt's `check_formalities.sh` on every push and pull request
  without SDK compilation; `.github/workflows/release.yml` runs a single `build` → `publish` pipeline (~2 min) using the
  cached prebuilt OpenWrt 25.12.6 SDK and OpenWrt's `Dockerfile.feeds` / `test_entrypoint.sh` isolated per-package runtime
  checks before tagging and publishing.

## 0.2.5 - 2026-12-05

### Packaging and CI

- **Package dependencies and release sync:** added `+ucode-mod-log` to `flab-ui-base`'s `DEPENDS` (needed by `flab.system` on
  minimal OpenWrt snapshot rootfs images without preinstalled syslog ucode bindings), enforced native `ucode-mod-*` import
  coverage in `tools/check-openwrt-feed.mjs`, and fetched the newly published tag in `tools/package.ps1` before running the
  post-release consistency check.

## 0.2.4 - 2026-12-05

### User interface

- **Accessibility and cleanup:** text-scaling overrides in `css/app.css` now use `rem` rather than fixed pixel sizes,
  drawer and modal cleanup cancels pending animation timers on early teardown, `disposeWidgets` releases `ResizeObserver`
  instances attached to sparklines, and navigating away from **Routing** or **Toolbox** clears pending timers and active
  diagnostic polling immediately.
- **Session storage:** an unreadable or blocked `sessionStorage` falls back cleanly instead of throwing during startup or
  sign-out, and sign-in hides any previous error alert before submitting a new attempt.
- **Services and shared helpers:** **Services** remembers the chosen view when re-rendering and exposes one action handler,
  and shared IPv4/IPv6 formatting helpers live in `core/` and `dhcp/model.js` without duplicate copies across pages.

### Backend

- **Security hardening:** `flab.ddns` resolves `realpath()` and verifies regular-file `lstat()` before reading or deleting
  a service log (refusing symlinks and paths outside `/var/log`, `/var/run` and `/tmp`); `jobs.uc` and `diag-jobs.uc`
  record `/proc/<pid>/stat` start ticks and verify them before signaling a PID or treating it as running; `util.uc`
  redacts bearer tokens, URL userinfo credentials and additional secret key names in log lines; and read-only
  `backup_download` / `backup_inspect` calls no longer take the per-object mutation lock.
- **Radio, mesh and OpenWrt 25.12 compatibility:** `flab.radio`, `flab.wifi` and `flab.mesh` combine sysfs and `iw`
  station/path queries per interface instead of spawning separate shell processes per file or per call, and `flab.exec`
  restores the trailing semicolon on `export function stem()` required by OpenWrt 25.12's `ucode`.

### Packaging and CI

- **CI-only builds, no WSL:** removed local SDK/WSL build scripts (`-Action Build`, `tools/stage-source.sh`) and wired
  `tools/package.ps1 -Action Deploy` directly to verified CI release artifacts.
- **Modernized GitHub Actions and OpenWrt feed validation:** added `.github/workflows/ci.yml` (`ubuntu-slim`) and
  `.github/workflows/openwrt-feed.yml` (ShellCheck, `tools/check-openwrt-feed.mjs`, upstream `check_formalities.sh`,
  `openwrt/gh-action-sdk@v11` against `x86_64-master` and `Dockerfile.feeds` runtime checks), and split
  `.github/workflows/release.yml` into `build` and `publish` jobs with SDK caching and SHA-256 verification,
  deterministic `.tar.xz` source archives, `openwrt/rootfs` container smoke tests (`tools/package-test.sh`), SLSA build
  provenance attestations and OpenWrt-compliant maintainer commit metadata.

## 0.2.3 - 2026-12-04

### User interface

- **Toolbox, TLS certificate:** a server name (SNI) now also works with an IP address as the host. The certificate is checked against the server name when
  one is given, so a server reached by its address (a Home Assistant at `192.168.1.3` with a certificate for `*.example.com`) no longer fails with "IP address
  mismatch". An address is no longer accepted as the server name; leave it empty to check an address against the certificate's IP names. The hint of the
  field and the finding for a certificate that does not cover the address say to enter the server name.

## 0.2.2 - 2026-12-04

### User interface

- **Toolbox, TLS certificate:** the check says whether the session is protected against a quantum computer (NIST FIPS 203, 204 and 205). A new
  **Post-quantum** figure and findings tell hybrid or pure ML-KEM key exchange (`X25519MLKEM768`), the pre-standard Kyber draft, a classical key exchange
  the server chose although the router offered ML-KEM, and TLS 1.2 or older, which cannot use it. A router whose OpenSSL is older than 3.5 cannot offer
  ML-KEM, so the result is only a note then. Certificate and handshake signatures are noted as classical unless they use ML-DSA or SLH-DSA. These
  findings never change the connectivity check's verdict. The key exchange is now also shown for servers that print it as `Peer Temp Key`.

## 0.2.1 - 2026-12-02

### User interface

- **Wi-Fi radios:** the radios are listed before the wireless networks, and the first radio is on show when the page opens.

## 0.2.0 - 2026-12-02

### User interface

- **Rebuilt on Tabler:** every page is built from Tabler's own components and utility classes (Tabler 1.7.5, vendored in `www/vendor`). The Fluent/Bootstrap
  layer and the per-page stylesheets are gone: `css/app.css` is the only stylesheet of the app, with the few rules Tabler has no class for.
- **One layout for every page:** stat cards on top, then Tabler's settings layout (the sections listed at the left, the one picked at the right), views as a
  drop-down beside the page title, no folds, and text of at least 13 px. Editing happens in a side panel opened by the cogwheel of an item; the pending
  edits, with Discard edits and Save and apply, are in the bell of the top row, which counts them. One Refresh button, in the top row, serves every page.
- **Back button:** the browser's Back closes a side panel, or undoes a move inside the page (a context, a file or a section reached from a link).
- **Sign-in page:** a centered Tabler card with the logo.
- **Devices and Interfaces:** five stat cards in one row, a tools row, the VLAN tables as sections, a Connected devices view with a details panel, and the
  New network wizard as a side panel. Wi-Fi radios have a section for the wireless networks and one per radio (key figures, channel utilization, allowed
  channels, networks, hardware).
- **Overview:** stat cards for the Internet, CPU, memory, storage, temperature and uptime, and sections for the system, the Internet connection with its
  delegated prefixes, CPU and memory, temperatures and storage (health, activity, partitions, mount points).
- **Asterisk:** the PJSIP view is part of the Overview (transports, registrations, signalling, endpoints, AORs, contacts, calls); the Dialplan holds a
  routing map, a number tester and every extension in tables with a filter that understands numbers; the Configuration view has a jump menu.

### Security

- **Settings backup restore:** an uploaded archive is listed before it is restored. Symlinks, hard links, devices and other special entries, absolute or
  `..` paths and directories outside the usual system ones are refused, and the files that would replace credentials or programs that run as root
  (`etc/shadow`, `etc/dropbear`, `rc.local`, `init.d`, ...) are named in the review and in the confirmation.
- **Network secrets:** the Routing, VLAN and DHCP access groups no longer let a session read the whole network configuration (PPPoE and 3G passwords, SIM
  PINs, WireGuard keys). Those pages read the sections they need through `flab.network config`, which leaves the secrets out. A session that holds
  every access group still can; see docs/backend.md.
- **Dynamic DNS:** the log and run directories read from the configuration must be under `/var/log`, `/var/run` or `/tmp`. The access group is documented as
  able to run commands as root through the update script options.
- **Asterisk configuration view:** secrets are hidden also in commented-out lines, UCI `option` lines and the mailbox PINs of voicemail.conf.
- **Smaller:** the nlbwmon path check no longer reveals where a link leads; secret entries in the Wi-Fi `hostapd_options` and `supplicant_options` lists
  are hidden, and the editor refuses to save a list that still holds a hidden entry.

### Code

- One datagrid, one set of note and drawer helpers and one `extraOptions` in `core/ui.js` and `core/forms.js` replace about fifteen page-local copies;
  unused helpers, markers, icons and files were removed; the Asterisk "Jump to a section" menu works again.
- New tests: every import must exist, no import or export may be unused, the access groups may not combine `uci get` with a secret-bearing config, and the
  restore archive checks run against crafted archives on the router.
- Package: the module packages install the one stylesheet instead of the per-page ones.

## 0.1.26 - 2026-11-26

### System settings

- **The page renders again:** since 0.1.20 it showed only "openCards is not defined" instead of its cards. The set that remembers which cards
  are open was removed by mistake and is back.

### User interface

- **Keyboard:** rows, cards and card headers that act as buttons (Asterisk endpoints and calls, routing tables, traffic hosts, the firewall
  matrix, the BGP flow diagram, interface cards) open with Enter or Space, and only when the element itself has focus, so Enter on a button
  inside a clickable row no longer also opens the row. One helper (`onEnter`, `onActivate`) replaces twelve hand-written handlers.
- **Consistency:** the System settings cards, the backup review and the Toolbox "About" blocks use the shared fold; dialogs, drawers and
  alerts share one close button; font sizes and weights follow the documented type scale (a few `.85rem`, `.7rem`, `.95rem` and 700-weight
  texts moved by up to one pixel); the endpoint parameters panel shows a spinner while it loads; the DHCP lease editor's Done button uses
  the confirm icon.
- **Interfaces:** IPv6 subnets in messages are written with the longest run of zeros compressed (`fd92:cdf9:fb3f:100::/64`).

### Code

- One CIDR, netmask and address-formatting implementation (`core/ip.js`) serves the Interfaces, WireGuard and Routing pages; the process
  age used by the DNS and Asterisk plugins is one function in `flab.util`.

## 0.1.25 - 2026-11-26

### Asterisk

- **Uptime and last reload after a boot:** a router without a battery clock starts with a stale time that NTP steps a few minutes later, and
  Asterisk (which counts from the wall clock) then reported hours of uptime right after a restart. Both values are now capped by the age of the
  Asterisk process, read from `/proc`, which a clock change does not move.
- **Overview finding for a missing call history:** when `cdr show status` lists no `csv` backend, the Overview warns that `asterisk-cdr-csv`
  is not installed (the Calls tab stays empty without it).

## 0.1.24 - 2026-11-25

### DNS

- **Rate limit shown correctly:** Unbound's per-client limit is half of the `rate_limit` option (OpenWrt writes `ratelimit: N` and
  `ip-ratelimit: N/2`, and only for N from 11 to 99999). The findings, the Security summary and the option's hint now say so; a
  `rate_limit` of 300 showed "300 per second and client" while clients were limited at 150.

### Sign-in and sessions

- **Session warning:** a minute before the router ends an idle session, a notice offers "Stay signed in". `login()` can also set an absolute
  maximum session age (off by default), after which the shell signs out.
- **Sign out** repeats a failed `session.destroy` once; when the router still cannot be reached, the sign-in screen says that the session
  ends by itself after the idle time.

### Asterisk

- **Calls tab: calls in progress** (new card above the history; new backend method `flab.asterisk active`, added to the `flab-asterisk` read ACL):
  - a **diagram of the media path** of each call: the caller's endpoint, the codec in use and quality of each side, the bridge (technology, channels, age),
    the called endpoint with the number dialed, and a transcoding mark where Asterisk converts. The far end's address is the contact of its endpoint, then the
    addresses that identify it;
  - a **direction** badge (incoming, outgoing, internal), **tiles** (calls, transcoding, worst loss, worst jitter, calls on hold) and a header badge when the dialplan's
    automatic hangup (`TIMEOUT(absolute)`) is within a minute;
  - one row per channel, caller first: caller's name and number, number dialed, state, what it is doing, the codecs our endpoint allows, the codec in use (with the
    negotiated ones under it when they say more) and a transcoding badge (amber between the two sides of a call; blue for Asterisk's own audio: a menu, an announcement,
    music on hold), the RTP quality (coloured by loss, jitter and round trip, loss counted from the packets, a jitter trend line over the last polls), start time and duration;
  - an **on hold** badge when the endpoint reports On Hold (music on hold is why a channel then writes `slin`);
  - a **side panel** per channel with everything known: ids, parties, far end, codecs, streams, RTP of both directions, bridge, timing. Channel variables are never read.
- **Calls tab: clock times** in the history: start, end and the whole duration of each call instead of "21 h ago".- **Calls tab: the called number of an incoming call** is shown in the To column. The CDR's `dst` is the last extension reached (`s`), so it
  never held the number dialed. The dialplan now stores it in the CDR account code as `did:<number>`; the backend passes on only that form (as
  `did`), and the text filter searches it. Calls logged before the dialplan change show no number.

## 0.1.23 - 2026-11-24

### Asterisk

- **Calls tab** (new, next to Overview): the recent calls from the CDR file that `cdr_csv.so` writes (`/var/log/asterisk/cdr-csv/Master.csv`),
  newest first: when, direction (incoming, outgoing or internal, from the trunk endpoints), who called whom and through which endpoint, the
  result (answered, missed, failed), ringing and talking time, a filter by kind and text and a summary line. The legs of one call are shown
  as one. The history lives in RAM (lost at a reboot, trimmed nightly); `lastdata` and the user field never leave the router. New backend
  method `flab.asterisk calls` (read ACL).
- **Reload buttons** at the right of the tab strip: All (`core reload`), Dialplan (`dialplan reload`) and PJSIP (`module reload res_pjsip.so`),
  each after a confirmation. New backend method `flab.asterisk reload` (write ACL, serialized by the worker) that runs only those three
  commands. A Dialplan or PJSIP reload leaves a time marker, so the "file changed after the last load" banner clears (Asterisk's `Last reload`
  moves only on a full reload).
- **Summary tiles on every tab**: the same six daemon tiles stay pinned above the tabs. The tab strip puts Overview and Calls first and, after a
  small gap, PJSIP, Dialplan and **Configuration files** (renamed from Configuration; `tabsControl()` accepts a `null` option as a gap).
- **Dialplan**: a global variable in a `Dial` endpoint (`PJSIP/${ARG1}@${OUTBOUND_TRUNK}`) is resolved, so the routing map, the steps and the
  number tester name the real trunk; the extension chips and the number tester follow `Gosub`/`Goto` into subroutines (`sub-trunk`) and say which
  one dials. The description of the `s` extension no longer claims it needs a call without a dialed number.
- **Log**: the line Asterisk always writes on musl, "There are no local system nameservers configured", is marked *harmless* and no longer raises
  the "errors in the last 24 hours" finding.
- **Redaction**: an empty literal or a comparison with another variable (`$["${PIN}" = "${REMOTE_ACCESS_PIN}"]`) is left alone.
- **Tests**: the scenarios no longer depend on when the real router last reloaded; a synthetic call history, a `nocdr` scenario, a Calls model
  test and browser checks for the new tab, the gap and the Reload dialog.

## 0.1.22 - 2026-11-23

### Routing

- **BGP tab**: tolerates channels without a table and data without peers instead of failing, and the tests exercise such routers.

### Asterisk (new optional module, `flab-ui-mod-asterisk`)

A read-only page for the Asterisk PBX (built for Asterisk 23, the version in the OpenWrt telephony feed), **Telephony: Asterisk** in
the navigation. It reads Asterisk through its CLI and changes nothing: no reload, no originate, no edit.

- **Overview**: is the daemon up (and why not: disabled, stopped, not answering, not installed), version, uptime, memory, call
  counters, what is exposed (AMI, HTTP), CDR and logging, the loaded modules, a banner of what needs attention (a registration that is
  not `Registered`, an unavailable endpoint, a file changed after the last reload, recent errors), and the log's recent warnings and errors.
- **PJSIP**: one card per outbound registration, a signalling diagram, the endpoints (trunk or phone, state, calls, context,
  codecs, contacts, identify addresses) with a side panel and every parameter on demand, contacts with their round-trip history,
  transports and active channels.
- **Dialplan** (the loaded one, not the file): a **browser** (contexts, extensions explained in words, steps with their application,
  where each can go next and the source line), a **routing map** (endpoints → contexts → dialed endpoints, with the live state and the
  wiring problems it finds), and a **number tester** that follows Asterisk's search (own extensions in Asterisk's order, then includes)
  and asks Asterisk itself (`dialplan show <number>@<context>`) whether the two agree.
- **Configuration**: the files of `/etc/asterisk` and `/etc/config/asterisk`, with a jump to a section and to the line a dialplan step
  came from, and a mark on a file changed after the last reload.
- PINs, passwords and secrets are hidden by the backend before anything reaches the browser: configuration values named
  `password`, `secret`, `md5_cred`, `pin` and the like, `Authenticate()` and `DISA()` arguments, `Set(<secret name>=…)`, a literal compared
  with a secret-named variable, secret-named global variables and PJSIP parameters. This is best effort (a secret under an innocent
  name cannot be recognized); line numbers stay valid.
- Backend: `flab.asterisk` (`status`, `pjsip`, `endpoint`, `dialplan`, `resolve`, `config`; all read only) and its ACL fragment, package
  `flab-ui-mod-asterisk`. Tests: `tests/asterisk` (pure models, the backend against a real capture and twelve scenarios, and the page in a browser).
- Not included: call history (the PBX needs a CDR backend for it), and AMI or ARI as a data source (both are off on a stock install).

## 0.1.21 - 2026-11-21

### Routing: BGP

- **BIRD configuration** card: a read-only view of `/etc/bird.conf` (the text after `password` and `secret` is redacted),
  a *Check* button that runs `birdc configure check` (it applies nothing), a closeable result, a review of the file
  (for example, external BGP sessions without filters), filter sources one click away, and each peer's own lines of the file.
- **Peer actions**: restart, enable, disable, and reload in or out, for BGP protocols only, with a confirmation.
- **Route choice**: a click on a prefix opens a drawer that explains why BIRD preferred one path over the others.
- **BIRD protocols** opens with a **flow diagram** that follows the BIRD 3.3.3 guide: one lane per protocol, the routing
  table on the right, and a spline for each import and export, as thick as the number of routes. Each spline carries its
  filter (the filter's name, `accept all`, `reject all`, or `default` when the file has no such line, with BIRD's own
  default explained in a tooltip); a blocked edge is a short stub that ends in a ✕. BGP sessions that are alike share one
  lane, which opens on a click. A click on a route count lists those routes in a drawer. Unnamed protocols are matched by the
  name BIRD gives them (`kernel1`, `static1`).
- A legend explains the protocol types and the filters; local routes (Direct, Static) fold under their protocol row;
  the announced-routes table shows what each peer is sent now, and why the counters differ.
- The tooltip of a Direct import says that its routes are the next hops that the multihop BGP sessions resolve.
- Backend: `flab.bgp` has `config`, `check` and `action` methods, and returns the routes that the table hands to each
  non-BGP protocol (`protocols[].exported`, up to 2000).

## 0.1.20 - 2026-11-21

### Interface

- On every page the command bar's topmost line holds the title at the left and, grouped at the right, the Pause and
  Refresh buttons followed by the "Updated" timestamp. Summary tiles, tabs and filters follow on the lines below.
- Pause was added to DHCP, DNS and Dynamic DNS (one Pause for both tabs), Services and System settings, so every page
  that polls has Pause and Refresh (Overview and Toolbox have neither).

### Page order

- DHCP shows the advertised IPv6 prefixes (Router advertisements) before the leases.
- IPsec shows the strongSwan daemon card right below the tiles, before the score explanation and the connections.
- The Routing BGP tab shows the BIRD daemon, memory and protocols cards right below the tiles, before the topology.

## 0.1.19 - 2026-11-20

### Toolbox

- The tools are grouped (reachability, names and certificates, traffic, Wake-on-LAN) in a Bootstrap button group, and the
  page opens on the connectivity check. DNS lookup and DNS trace are one **DNS** tab with a Method selector, and
  traceroute and MTR are one **Traceroute / MTR** tab; the method selector is hidden when the router has only one of
  them.
- Every tool has a collapsed "About this tool" help, the host box suggests recent hosts and the clients the router
  knows, each tool keeps its form and last result when you switch tabs, and the form labels line up. The page has no
  Refresh button any more, since it has nothing to refresh.
- Ping and Traceroute buttons in the Routing lookup and Ping and Wake buttons on DHCP clients open the Toolbox, and are
  offered only when the optional Toolbox package is installed.

### Interface

- When Refresh is the only control it sits at the bottom right of the summary tiles; with tabs, filters or Pause it stays
  in that button row.

## 0.1.18 - 2026-11-20

### DHCP

- The page is rebuilt around one client list: the DHCPv4 and DHCPv6 leases a client holds are joined to its static
  lease in one row, with a single filter (text, interface, type), **Make static** for dynamic clients and an editor
  with every `host` option under each static lease. "Reservations" are now called static leases.
- Settings (daemon, pools, network boot) come before the client list and the advertised prefixes, and the icons of the
  page were made consistent. Corrected the defaults shown for the log level (4) and the router lifetime (1800).

### Interface

- Bootstrap 5.3.9 and native components throughout: alerts, progress bars, spinners, input groups, button groups and
  responsive tables replace custom CSS. The summary tiles of every page stay on top of the command bar, expanders use
  one chevron icon, and typing in a filter no longer loses focus when the page redraws.

## 0.1.17 - 2026-11-20

### DHCP

- DHCPv6 lease rows now distinguish address associations (IA_NA) from delegated prefixes (IA_PD), identify clients by
  matching link-layer DUID or DHCPv4 identity, and show how many `/64` networks fit in each delegated prefix.
- The DHCPv6 summary reports how many active clients hold an IA_PD lease, and the lease filter searches the new
  client identity and association details.

## 0.1.16 - 2026-11-19

### Security

- Configuration backups are created in directories only root can read, and the 15-minute expiry of old backups now
  actually runs. Proxy passwords in Dynamic DNS status are masked completely, and interface and BGP peer names that
  start with `-` are refused. Log redaction covers quoted and JSON values.
- The WireGuard add-a-device dialog closes when you leave the page and refuses a DNS value that could add lines to the
  generated client configuration. The wizard forgets its PPPoE password after Finish.
- Percentages from the router are clamped before they reach style attributes, a manifest can only load
  `./<folder>/index.js`, and a route such as `#constructor` is no longer resolved through inherited object properties.
- The release workflow no longer keeps the packages token in the checkout during the SDK download and build, and its
  actions are pinned to commit SHAs. `tools/package.ps1` refuses a router argument that is an ssh option, and
  `Sync -Backend` no longer carries directory permissions to the router.

### Fixes and speed

- Toolbox: a redraw during a read no longer starts a second poll that duplicates output; malformed trace, iperf and
  ping data no longer stall the page. The TLS and connectivity checks accept IPv6 literals.
- The kernel log is read again with fewer lines instead of failing when it is large. WireGuard administration
  sessions are read correctly on big-endian boards. The Traffic connections call reads the conntrack table in chunks
  and never holds a huge one in memory.
- Routing: the BGP learned-routes table draws 400 paths until "Show all", and the sorted tables are cached while you
  type a filter. Settings backups redraw one status line instead of the page and check the size of the download.
- Dead code, stale comments and old-page wording are removed from the sources and the documentation.

## 0.1.15 - 2026-11-19

### Overview

- Raw NAND flash (UBI) is now understood, as found on repeaters and many routers: the Storage card shows the chip
  (vendor, model, cell type), the most-worn block's erase count, bad blocks against UBI's spare reserve, ECC
  activity and the UBI volumes, with a spare-block health badge. Mounts on UBI volumes name their hardware instead of
  "Loop device" or "Block storage".
- A router behind another router (static private address, for example a repeater or access point in a mesh) is shown
  as "Upstream router" with its default route, a "static" badge instead of "received", and no empty IPv6 delegation
  half. "Provider" wording is only used where a prefix really is delegated.

## 0.1.14 - 2026-11-19

### Overview

- Storage: rename the disk badge from "healthy" to "wear normal" (it reflects only the eMMC's own wear and
  spare-block registers, with a tooltip saying so), and report the more worn area correctly when a device exposes
  only one life-time register.

## 0.1.13 - 2026-11-19

### Overview

- Fix the Storage "Written since boot" figure: discards that the overlay's loop device sends to the eMMC (for example
  the overlay format) are no longer counted as data written. The call reports them separately as `discarded` and the
  tile's tooltip says so.
- Drop the redundant Network card header and stack Internet connectivity and IPv6 delegation below 1800 px so long
  IPv6 addresses never overflow.
- Say plainly when there is no Internet, no IPv6, no delegated prefix or a prefix delegated to no LAN. A refused or
  failed interface call now reads "Unknown / data is unavailable" instead of "Offline"; a router behind a modem or
  CGNAT (private WAN address) is shown as connected; a WAN route without an address is flagged "no address".

### Sign-in

- Center the host name pill against the title in the compact sign-in header.

## 0.1.12 - 2026-11-19

### Overview

- Replace the sparse tile-only Overview with a hero card (identity, uptime, load, memory, free storage, CPU temperature), one
  Network card (WAN connectivity with IPv4/IPv6 addresses, gateways and DNS, plus the delegated IPv6 prefix and
  per-interface assignments) and a full-width Storage card listing every mount point with its backing hardware
  (e.g. eMMC model and partition), filesystem, device and usage. Redundant tiles and the system table are gone.
- Add the `flab.system storage` call (base ACL) behind the Storage card. It also reports the physical disks (eMMC,
  NVMe, SATA/USB): vendor, model, firmware, wear estimate, traffic since boot and partitions.

### Configuration backup

- Add configuration backup download, archive upload validation and explicit restore-and-reboot to System settings.
  Backups use `sysupgrade`, transfer in bounded chunks and remain only in temporary router storage. A full archive
  restore is explicitly warned as not having automatic rollback.
- Add one-click NTP resynchronization by restarting `sysntpd` with its configured servers.

## 0.1.10 - 2026-11-18

### Connected devices

- Add learned Ethernet clients to Devices and Interfaces using the bridge forwarding database, correlated with DHCP,
  ARP/NDP and static reservation names. Each entry reports the Ethernet port it was learned through without assuming
  that the device is directly attached.
- Replace the client list with port/AP topology cards and curved dependency lines, with matching styling for Ethernet
  ports and Wi-Fi access points.
- Merge Wi-Fi networks into one Wi-Fi devices pane, show security and a colored RSSI meter beside each client, and keep
  expanded client details open across automatic refreshes.

### Interface

- Reorder the DHCP page to show daemon settings, pool settings, reservations and network boot before current leases.
- Improve connected-device spacing, borders and mobile layout; keep the Wi-Fi legend visible in a lightly tinted panel.

## 0.1.9 - 2026-11-18

### Packaging

- Split the installation into the required `flab-ui-base` package, eleven independently installable feature
  packages and a `flab-ui` full-install metapackage.
- Discover installed feature manifests at run time and register only the pages and rpcd backends provided by
  installed modules. The base package is usable on its own.
- Make package installation and removal restart rpcd reliably, while preserving shared assets and dependencies
  without cross-package file conflicts.
- Build, install, verify and publish the complete APK set, including installed-file checksums and package smoke
  tests for plugin/ACL pairs.

### Reliability

- Retry feature-module discovery after a transient rpcd failure instead of leaving the page base-only for the
  remainder of the browser session.
- Bound diagnostic workers process-wide, separate diagnostic validation and job lifecycle code, and improve package
  artifact and release recovery validation.

## 0.1.8 - 2026-11-17

### Interface

- **One look for every fold.** Native folds (setting groups, "show more", legends, raw output) are built by `disclosure()` in `core/fold.js` with one arrow, the same as a folded card; the per-page summary and arrow styles are gone. The DNS cards use the shared fold code too.
- **WireGuard: Add client shows a QR code.** The dialog is wider (fewer wrapped hints) and, after the keys are made, shows the client's configuration as a QR code that the WireGuard app of a phone scans, beside the text with Copy and Download. The code is drawn in the browser with the vendored qrcode-generator (MIT, loaded only when needed); nothing is sent anywhere. Terminology is now **client** (a phone or laptop, made here with its keys) and **peer** (the generic WireGuard word; *Add site-to-site peer* connects the router of another network and starts with routes for its networks on), with *client*, *site-to-site* and *all traffic* as the role badges in the table, explained by a legend above it.
- Checkboxes, radios and switches had the pale card stroke as their border, so an unchecked, enabled box looked disabled. They now have the same stronger border as the text inputs and the brand color when checked, in both themes; a disabled one is the only faded one.
- Buttons are built by `button()` (now takes `title`, `disabled` and `ariaLabel`); the icon vocabulary (remove, add, save, revert, error, warning and so on) is applied on every page and documented in `docs/frontend.md`. The Toolbox error and finding banners share one helper.
- Fixes: WireGuard reported "the protocol handler is not installed" on current OpenWrt, where netifd's handler is `wireguard.uc` (not `wireguard.sh`); both are recognized now. The WireGuard peer form suggests site-to-site values (a name such as "Branch office", a branch endpoint, a network behind the other router). A failed sign-in for a reason other than the credentials says why; the DDNS Log and Refresh buttons return to the sign-in screen when the session expired; the Routing lookup fold keeps its state across refreshes; the Ethernet ports cable-test button disappears for a port that cannot run it; the Overview temperature labels no longer assume one board.

### Backend

- **Security:** ucode regular expressions with `^...$` match the first line of a string that holds a newline, so a value such as `"1.1.1.1\nid"` passed validation and reached a shell command in `flab.routing lookup`, and an interface name could do the same through `safe_ifname()`. Both now refuse line breaks (`one_line()` in `flab.util`), as do the other plugins that take an interface name; regression cases are in the routing, toolbox, services, DDNS, network and execution suites.
- **Smaller:** `flab.traffic usage` answers "no data" for malformed `nlbw` output; `flab.firewall` reports a timeout or an oversized reply as such; `flab.diag status` probes each command once; the network plugin reads its UCI configuration once per request; `flab.logs` no longer fails when the log is larger than the output cap of one command, it reads fewer lines and says how many.

### Code and documentation

- Removed unused code, styles and exports, the duplicated `reveal`, `sleep` and legend helpers and the `pages/services.js` re-export; added file headers and contract comments; updated the docs to match.

## 0.1.7 - 2026-11-17

### Pages

- **Two hardware pages: Ethernet ports and Wi-Fi radios.** They read and change the hardware and what runs on it, and everything about it is configured there, not in drawers.
  **Ethernet ports** (`#network`) is the Ports table of the old Ethernet page (link with its negotiation, hardware, traffic graph, errors, bridge and VLAN devices, cable
  test, the editable VLAN tables) with a collapsible **Port settings** section under every port: the port's device settings (MTU, MAC address, link speed, flow control and
  the rest) open under its row, and a port without a device section can get one. **Wi-Fi radios** (`#radios`) has a card per radio with its live figures, channel
  utilization, its **radio settings** (which start with the channel picker) and its **wireless networks**; the radio settings cover every `wifi-device` option of the OpenWrt wireless
  documentation (the channels of automatic selection, the basic and supported rates, the HT capabilities, the antennas, the HT coexistence flag, the narrow channel width and extra
  hostapd options). The networks on a radio are the access points, the client networks and the **802.11s mesh points**: each is a block with what it is doing now (clients,
  BSSID and traffic; for a mesh point the peers, paths and the mesh parameters in force, the old Mesh page) above its settings, and the buttons **Add access point**,
  **Add client network** and **Add mesh point** create them. A mesh point has the options the wireless configuration can hold (Mesh ID, networks, SAE, password, multicast rate),
  its mesh parameters are shown read only because only `iw` or mesh11sd can set them, and the checks warn that spanning tree does not see a mesh (the OpenWrt 802.11s page).
  **The Wi-Fi and Mesh pages are gone**: `#wifi` and `#mesh` open the Wi-Fi radios page, and the chips of the Devices and Interfaces board link to it. The radios and
  their networks share one draft and one Save. The channel picker is part of the Radio group of the radio settings (under the mode), and an access point whose WPS push button is enabled has a **WPS** button on its summary line that opens the button for two minutes after a confirmation (the new `flab.radio wps` method; sign in again to get the permission). The two hardware pages are built alike: summary tiles with totals only, the live state of each device, and one settings fold per
  device that is the only place a configured value is shown and edited (the same fold control). A radio card no longer has a Configuration block or a Clients figure (the
  configured channel, width and power are in the key figures, the clients in each network), the Ethernet table has one Link column that includes the negotiation and one Bridge and VLANs
  column, and the Switch and Link changes tiles are gone because the switch line and the rows say the same.- **Devices and Interfaces** has the tabs **Board** and **Connected devices**. A click on a port or a radio card opens the hardware page instead of a drawer, and the
  Device menu no longer offers port settings. The ports' hardware is shown in one line on a port card; a radio is a container card of its Wi-Fi and mesh interfaces.
  Interface cards no longer show an uptime (the interface drawer still does). The lanes have wider gaps. A page's refresh period may now be a function.
- **A Connected devices tab** lists the connected Wi-Fi clients per network, moved from the Wi-Fi page (with a filter and a radio selector in the command bar of the tab).
### Toolbox

- New **Packet capture** tool (needs `tcpdump`): records the packets of an interface (or all) and lists them as they arrive, with
  figures (captured, matched, dropped, new connections, resets), findings, the protocols and busiest conversations. The filter
  has a protocol, an address and a port, and an **advanced filter** for any tcpdump expression (checked against a safe
  alphabet and passed after `--`). It stops at its duration or packet count, or on Stop. **Download .pcap** saves the whole
  capture for Wireshark (`flab.diag download`, in pieces; the new permission means a session opened before the update has to sign
  in again). Only one capture runs at a time and the file lives in memory.
- The **connectivity check** takes a **port** for its last step: 443 is the TLS handshake as before; another port is a
  connection that is judged as TLS when the service speaks it, as a plain TCP service that works when it does not, and as a
  failure when it refuses or stays silent.

- MTR does what Traceroute does: the form gains TCP SYN probes with a port (for a firewall that only passes web traffic), a
  packet size, a source (an address or an interface), host names and the **Networks (AS)** lookup. Each router shows its AS
  number, organization and country.
- MTR shows the route as a strip of networks: one card per AS with the hops inside it, the delay it adds and its share of the
  whole delay; loss starting inside a network turns its card amber. The findings place a delay jump at the handoff between two
  networks or inside one, name the network that adds most of the delay, and say in which network loss that reaches the
  destination starts (and whether that is the ISP's side, the middle or the destination's own).
- **Copy report** on a finished MTR run copies it as plain text (table with networks, networks crossed, findings) for a support
  ticket.
- The Toolbox opens on MTR when the router has `mtr`, and Traceroute offers a "Use MTR" button that keeps the host. Ping and
  Traceroute stay as they are: they need nothing installed, and Traceroute still lists every router of a load-balanced hop.

## 0.1.6 - 2026-11-15

### Ethernet

- Rename the "Wired network" page to "Ethernet" (the route stays `#network`).
- Replace the wiring diagram (SoC, MACs, switch chip, PHYs and connectors) and the port tiles with the port table alone.
  How those parts are connected differs from board to board and cannot be drawn correctly for all of them, and the tiles
  repeated what the table says. Each row now has a jack icon tinted by link state, the LAN/WAN role, the SFP tag and the
  MAC, and a graph of the recent traffic next to the live rates. Link changes sit under the speed in the Link column and
  the learned-MAC count under the bridge state. One line per switch above the table keeps what the diagram said about it:
  user ports, CPU ports, the CPU link's capacity and use, and how oversubscribed it is. The Hardware column gives each
  switch port's number.
- Add a **Settings** button to every front-panel port on the Ethernet page. It opens that port in the drawer of Devices and
  Interfaces, with the same editing panel as a click on the port's card there. The editing itself stays on the board.
- Remove the "All ports look healthy." banner from the Ethernet page. It only looked at changes since the page was opened,
  so it appeared next to a port with thousands of old errors. The findings banner now shows only when there is something
  to report (a downshifted link, flaps, new errors, an optical alarm or a busy CPU link).

### Reliability

- Stop a slow refresh from rebuilding a form the user has started to use. The refresh of an open page took one to two
  seconds on a real router, and its reply was applied even if the user had clicked into a form meanwhile, which rebuilt
  the form, took the focus away and could disturb a save in progress. A reply to a timer refresh is now dropped when the
  page has become paused; explicit reloads (a save, Refresh) are still applied.

## 0.1.5 - 2026-11-15

### Routing

- Show the policy rules, the static-route editor and the routing tables in lookup order (full-width rules card, then the
  static routes, then the tables overview, then the final list). "How the kernel picks a route" is now a foldable card
  (folded at first) that also explains where static routes fit and how the metric breaks ties: static routes are not a
  stage before or after the rules; each is an entry in a table (its Table option, else its interface's table) and is
  reached only through the rules that consult that table.
- Merge the four static-route tiles into one tile with the other tiles at the top: the number configured, and how many are
  installed, not installed and disabled.
- Fix a false "gateway is not inside a subnet of <interface>" warning in the static-route editor on point-to-point links such
  as PPPoE, where the gateway is the peer address of a /32 link.
- Add a "Consulted by" column to the static-route editor: the table each route lands in and the policy rules that look
  it up, with a "no rule" warning for a table nothing consults.

### Upgrades

- Make the browser pick up a new version by itself. uhttpd sends no `Cache-Control` and the package files have an
  old modification time, so browsers kept showing the previous pages (for example the removed "Static routes" tab)
  until a hard reload. The router now reports an identifier and the list of its web files (`flab.system build`), and
  the page downloads them again and restarts when the identifier changed. After upgrading from 0.1.4 or earlier,
  reload once with Ctrl+F5.

### Development

- Add `tools/package.ps1 -Action Sync` to copy the pages (and with `-Backend`, the rpcd files) to a router without
  building an apk, and `-Action Check` to verify that the Makefile, tag, hash, changelog, GitHub release and installed
  apk agree.
- Give working-tree apks a release number made of the build time, so they cannot be mistaken for the published `-r1`;
  `Deploy` now verifies that the router reports the version it built, installs normal file permissions and removes
  leftover web files before installing.

## 0.1.4 - 2026-11-15

### Routing

- Put static-route editing, policy rules and the final route list together on the Routes view.
- Include configured static routes in the final list, without duplicating installed entries; clearly label disabled,
  uninstalled and unverified configuration.
- Explain when netifd installs static routes and how policy rules, longest-prefix matching and metrics select between
  static, connected, DHCP and routing-daemon routes.
- Match installed routes by interface, gateway, metric, source prefix, destination, type and effective table.
- Verify changed enabled routes on running interfaces before confirming an apply; allow dormant routes to be saved.

### Reliability

- Reject pre-existing staged UCI changes across the entire session before saving.
- Bound browser requests and report uncertain apply/confirmation outcomes and failed cleanup explicitly.
- Prevent overlapping saves and confirmation dialogs.
- Move slow plugin work off rpcd's main event loop and bound command execution and output.
- Cap diagnostic job output and retained browser output, with explicit limit reporting.
- Load page modules on demand instead of downloading every page at startup.
- Recover local package Git state when release publication fails before the feed push.
- Allow release-specific changelog notes alongside the installation and checksum information.

### Packaging and testing

- Declare `ucode-mod-uloop` and include the bundled Bootstrap license notices in package metadata and installed files.
- Add local regression tests for worker concurrency, streaming limits, configuration recovery, lazy loading and
  SDK source isolation. Build and validate locally with the OpenWrt SDK in WSL; no repository CI workflow is included.
- Refresh the README files, developer documentation and comments to describe the actual behavior and limitations.
