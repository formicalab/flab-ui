# Testing

No suite changes the router's configuration or starts, stops or restarts a service. Writes are answered by a mock, and blocked (failing the test)
whenever a browser test talks to the real router.

## Running

```powershell
node tests/run-pure.mjs                                    # pure tests and syntax checks, no router
pwsh -File tests/<suite>/run.ps1 [-Browser]                # one suite
pwsh -File tests/run-all.ps1 [-Suites dhcp,routing] [-Browser] [-ThrottleLimit 4] [-SkipPure]
```

Suites take `-Router` and `-Url` (except `netpanels`, which needs no router). Some keep their work folder with `-KeepWork` (`bgp`, `routing`,
`toolbox`, `traffic`; `-Keep` for `asterisk`), and `dhcp -Browser -MockOnly` serves `www/` locally (`tests/local-server.mjs`) and needs no router.
`run-all.ps1` runs the pure tests once, warms the Playwright cache, creates one shared rpcd session for `-Browser`, runs the suites four at a
time (longest first, from the times of the last browser run), prints each result as it comes with the time left, runs a suite that failed again
on its own, and prints a timing summary. A full browser run takes about 8 minutes (about 23 one at a time). The `-Url` must be the name in the
router's certificate, not its address.

`-Browser` drives Edge through `playwright-core` (cached once in `%LOCALAPPDATA%\flab-ui-playwright`) against the installed UI
(`tools/package.ps1 -Action Deploy` or `-Action Sync -Backend`; `netpanels` and `dhcp -MockOnly` need none). `tests/TestSession.ps1` creates a
temporary rpcd session over ssh, grants what the ACL fragments grant and destroys it afterwards, so no password is needed. Suites remove their local
temporary folders and `/tmp/flab-*-test` folders on the router. Do not run two suites of the same name at once on one router, and do not run
`tools/package.ps1` while a browser suite is running.

A browser script opens Edge with `launchBrowser()` (`tests/pw-helpers.mjs`), which keeps runs short without changing what is checked:
- the page's apply-and-verify sleeps of 500 ms or more take a tenth of the time (polls, request deadlines and UI timers keep theirs);
- `page.waitForTimeout()` of 500 ms or more ends once the page has been idle for 450 ms. Use `page.realWait()` where a check is that something
  does **not** happen for that long, or `launchBrowser({ idle: false })` for a whole script (the Toolbox does).

## What these tests do not establish

- Mocked writes do not test real netifd or firewall reload timing, connectivity, or rollback after a lost browser connection. Check those
  deliberately on a real router with alternate management access.
- Temporary sessions use grants from the checkout's ACL JSON, not the installed fragments. A package that omitted an ACL can still pass; verify
  package contents and a normal login on a fresh image separately.
- Fixtures and `ucode -c` do not establish compatibility with every board, ucode version or optional daemon. The hardware baseline is one GL-BE14000
  (the network suite was first written on a GL-MT6000 and takes every board fact from the capture); browser automation uses Edge.
- `.github/workflows/ci.yml` runs `node tests/run-pure.mjs`, BusyBox `shellcheck`, `tools/check-openwrt-feed.mjs` and OpenWrt's
  `check_formalities.sh` on every push and pull request, without compiling APKs. `.github/workflows/release.yml` (used by `Cut` and
  `Release [-DryRun]`) builds the APKs with the OpenWrt 25.12.6 SDK and runs OpenWrt's `Dockerfile.feeds` / `test_entrypoint.sh` per-package checks
  before publishing. The router and browser suites run only locally, so run them before cutting a release.

## Suites

| Suite | Covers |
|---|---|
| `asterisk` | `flab.asterisk` parsers, findings, redaction, refused requests; the page and its dialplan matcher against Asterisk's own answer |
| `bgp` | `flab.bgp` parser, findings, redacted configuration file, check and peer actions with every refused request; the BGP tab |
| `ddns` | Dynamic DNS model; `flab.ddns` (fixtures and read only on the router); the page and its whole editing and action flow |
| `dhcp` | DHCP model; the page against the router's data, then editing against a mock router |
| `dns` | DNS model and zones; `flab.dns` on captured and synthetic routers; the page, including zone editing |
| `fwedit` | Firewall editing model, `flab.firewall`, the page and its whole editing flow (also runs the network firewall and `uci` tests) |
| `ifedit` | Devices and Interfaces editors and Ethernet port settings; `flab.network config` |
| `ipsec` | `flab.ipsec`, the page, throughput history |
| `netboard` | Board model and drawer; the board against the router's data at several widths and both themes |
| `netpanels` | Interface panels and New network wizard models; with `-Browser` against a stateful mock (no router) |
| `network` | `flab.network`, `flab.radio`, `flab.mesh`, `flab.wireguard`, `flab.firewall`, `flab.logs`, `flab.sensors`; Ethernet ports, board, radios, WireGuard, Firewall and Logs pages; navigation; shared helpers |
| `nlbwedit` | nlbwmon settings model, `flab.traffic nlbwmon_paths`, the Settings tab |
| `routeedit` | Static-route model and editor |
| `routing` | Routing model, `flab.routing`, the Routes tab, lookup and BGP tab |
| `services` | Services model, `flab.services`, the page and its actions |
| `settings` | System settings model and tables, `flab.backup` archive checks, the page |
| `toolbox` | Toolbox models and parsers, real diagnostic jobs of `flab.diag`, the page |
| `traffic` | Traffic model, `flab.traffic` on captured and synthetic routers, Live, Connections and Usage tabs |
| `vlanedit` | VLAN editor model and the VLANs view |
| `wgedit` | WireGuard model (keys, QR), `flab.wireguard`, the page |
| `wifi` | Wi-Fi channel model and picker |
| `wifiedit` | Wi-Fi editing model, `flab.radio config` / `status`, radio and network editors |

Run directly, outside `run-all.ps1`:
- `pwsh -File tests/tooling/release.test.ps1` (local release dispatch contract), `tests/tooling/submit.test.ps1`
  (`PrepareSubmit`, on throwaway repositories) and `tests/tooling/remove.test.ps1` (package removal);
- `node tests/execution/run.mjs [root@router]`: a disposable chroot with a private ubus, testing deferred workers, timer responsiveness, error
  statuses, deadlines, saturation and queuing, output limits, the `flab.redact` table and that `safe_ifname()` / `one_line()` refuse line breaks.

## Pure tests

`run-pure.mjs` runs every `tests/**/*.test.mjs` (including the models of Cloudflare Tunnel, Squid, the web server settings and the metrics
formatting, which have no `run.ps1`), checks the syntax of the JavaScript in `www/`, `tests/` and `tools/` and of the JSON files, and covers:
- the package artifact contract and the backend security contract (`tests/tooling/artifacts.test.mjs`, `security.test.mjs`: every plugin is
  deferred, every `write` method of an ACL fragment is declared `write: true` in its plugin, no fragment grants `uci get` with a read scope on a config that
  holds secrets);
- the import graph, dead code and icons (`imports.test.mjs`, `unused.test.mjs`) and the OpenWrt feed rules (`feed.test.mjs`);
- the application shell (`tests/shell/`): lazy loading and Content Security Policy, module manifests and the page registry, back navigation,
  command-bar controls, keyboard helpers, browser-cache refresh, session handling and the translation catalog.

## Common mechanism of the plugin suites

The plugins run **on the router** against saved fixtures (`FLAB_FIXTURES`, with `ucode -L` so the uploaded libraries win), so nothing is executed
(except in `toolbox`, see below).

1. **Capture**: a plugin runs once with `FLAB_RECORD`, saving its own inputs (ubus, UCI, sysfs, command output). Keys and passwords are blanked,
   scenario builders plant canary secrets so the assertions prove they are never forwarded, and they abort if a capture still holds a real key.
2. **Scenarios** (`mkfx.mjs`): the capture with targeted edits, plus synthetic routers.
3. **Backend** run and assertions (`harness.uc`, `assert.mjs`; some suites list calls in `cases.mjs`). Refused requests get a fixture that would
   report success if their command ran, so a refused call that ran anyway shows up as `ok`.
4. **Browser** (`live.mjs`): the page first shows the real router read only, then drives the scenarios or a stateful mock of rpcd's `uci` object,
   checking validation, review, save order, read-back, rollback, staged leftovers, missing permissions or plugins, the dark theme and session expiry.

The `settings`, `dhcp`, `vlanedit`, `routeedit`, `netboard` and `netpanels` suites have no plugin run of their own: they test models and the page
against the router read only or a mock (`dhcp`, `vlanedit` and `routeedit` read the network config through `flab.network config` and fail on any
`uci get` of it).

## Suite notes

- **Asterisk**: reload commands are answered from fixtures and never run. Scenarios cover every way Asterisk can be down (stopped, disabled, not
  installed, not answering), a rejected registration, calls in progress (built from the documented concise format, since the lab PBX had no call),
  missing PJSIP or CDR, changed files, log errors, many endpoints and planted secrets.
- **BGP**: scenarios `base`, `down`, `dual` (IPv6 and ECMP) and `announce`; the browser adds peers removed, added and eight of them. The browser
  answers every `action` itself, so no session is restarted.
- **Routing**: `real`, `rich` (every route and rule syntax, a planted key) and `noip`; 14 lookup cases including injections in each argument. The
  browser answers the lookup's Ping and Traceroute with a mock.
- **IPsec**: captures `swanctl --raw` output and `ip -s xfrm state` (key material redacted). Scenarios `base`, `down`, `rekey`, `multi`, `orphan`,
  `ipv6`, `daemondown`, `unconfigured`; `rates.test.mjs` covers the throughput history.
- **Network**: scenarios are prefixed by area (`n-` network, `r-` radios, `m-` mesh, `w-` WireGuard, `f-` firewall, `l-` logs, `s-` sensors), including
  a board with other ports and no DSA, a swconfig board, optical modules and over-long logs. Port, switch and radio names come from the capture; what
  a board lacks (kernel or user-space STP, a phy with several radios, fans) is synthesized, so it is tested on every router. The router needs five
  twisted-pair LAN switch ports, a 2.4 and a 5 GHz radio and a mesh. `cable-harness.uc` makes the cable-test and scan calls from fixtures only, so no
  link ever drops; `flab.sensors` reads sysfs directly and runs as a copy pointed at fake trees.
- **Toolbox**: `samples.mjs`, `samples-tools.mjs` and `fixtures/` hold real tool output shared by the unit and browser tests. `flab.diag` is tested
  for real: jobs against loopback (ping, traceroute, DNS, mtr, iperf3, capture, Wake-on-LAN), a DNS trace from the root servers, the router's own
  certificate, a connectivity check, stop, offsets, the three-job cap, CRLF source, job-id traversal, and every line of `refusals.txt` and
  `wake-refusals.txt` with a canary file. The browser uses a scripted job engine.
- **Traffic**: scenarios include a 60000-entry table, no conntrack, no accounting, no nlbw and inflated counters, checked against an independent
  JavaScript reference; `FLAB_TRAFFIC_TODAY` pins the date. The Settings tab belongs to `nlbwedit`, whose fixtures describe a fake filesystem (RAM,
  flash, USB, read-only, blocked paths).
- **DNS**: `real` plus synthetic `unbound` variants (with and without extended statistics or `unbound-control`, many zones), `dnsmasq`, `both`,
  `stopped` and `none`; `assert.mjs` also checks that every `run()` call takes a fixed string. The browser mocks `flab.diag`.
- **Settings**: `flab.backup` `inspect` and refused `restore` calls run on the router against crafted archives (links, device, fifo, `..` paths,
  files outside the backup directories, one replacing `etc/shadow`); nothing is restored.
- **Services**: every `control` call is answered by a fixture or mock; `list` is also run for real.
- **DDNS, WireGuard, Wi-Fi editing, Network editors**: each also runs its plugin once for real (read only) and counts how often a stored secret
  appears in the reply (only the count leaves the router; it must be zero).
- **Network board and panels**: the browser checks layout at 1920, 1280 and 900 px (panels also 480 px) in both themes; `netpanels` opens
  `harness.html` (the real panels and drawer against a mock), with screenshots in `FLAB_SHOTS`.
- **VLAN editor**: the swconfig flow runs against a mock only; the test router has no swconfig switch.
