# flab-ui

A lightweight web administration UI for OpenWrt. It is a static single-page app served by `uhttpd` that talks to the
router through the standard `ubus` JSON-RPC endpoint and `rpcd` ucode plugins. There is no frontend build step or
runtime framework, and Tabler (which includes Bootstrap) is bundled, so the interface assets need no external CDN.

Developed and tested on a GL.iNet GL-MT6000 running an OpenWrt snapshot. Ports, bridges, radios, tunnels, zones and
peers are discovered at run time, so other boards are shown as they are, but they are untested.

## Pages

| Page | What it does |
|---|---|
| Overview | WAN connectivity, IPv6 delegated prefixes, uptime, CPU, load, memory and temperatures. |
| Ethernet ports | The Ethernet ports as hardware: link, negotiation, traffic, errors, optical modules, cable test; change a port's device settings (MTU, MAC address, speed, flow control); the bridge VLAN tables, which can be edited. |
| Wi-Fi radios | The radios as hardware, with what runs on them: state, live figures, channel utilization; change the channel, the width, the country, the power and the other radio options; the access points, client networks and 802.11s mesh points on each radio (clients, peers, paths), and edit them. |
| VPN: IPsec | strongSwan connections, tunnels, traffic, security score, and confirmed rekey/initiate/terminate actions. |
| VPN: WireGuard | Interfaces and peers; edit them. |
| Firewall | Zones, rules and port forwards with live nftables counters; edit them. |
| DHCP | odhcpd and dnsmasq leases joined to static leases in one client list, prefixes, network boot and pools; edit them. |
| DNS | Resolver status, options and zones in one tab; ddns-scripts services, status and logs in another tab. |
| Devices and Interfaces | The network as a board, from cable to interface, with bridges; edit it. Additional views show bridge/switch VLANs and connected Wi-Fi and Ethernet devices (with Client 360°). The ports and the radios open their own pages. |
| Routing | Kernel routes and rules; edit the static routes; BGP when BIRD is installed. |
| Asterisk | The Asterisk PBX when it is installed (read only apart from three reload buttons and an in-memory PJSIP Logger): daemon status, PJSIP registrations, endpoints and contacts, the calls in progress with their codecs, the recent calls, the loaded dialplan as a browser, a routing map and a number tester, and the configuration files with secrets hidden. |
| UPS | Network UPS Tools (NUT) power and battery telemetry (`flab-ui-mod-ups`): online/battery state, charge, runtime, load, voltage, outlets, raw NUT variables, and Overview battery alerts. |
| Cloudflare Tunnel | `cloudflared` tunnel status, edge PoP connections, connectivity precheck, sanitized logs, and write-only UCI config (`flab-ui-mod-cloudflared`). |
| Squid proxy | Squid HTTP proxy status, active clients, ACL/`http_access` posture, rollback-safe UCI settings, and `squid -k parse`-validated `squid.conf` editor (`flab-ui-mod-squid`). |
| Traffic | Bandwidth, connections, MediaTek PPE/WED hardware offload inspector, and nlbwmon usage; edit the nlbwmon settings. |
| System settings | `/etc/config/system` (general, time zone and NTP, logging, kernel and cron), editable ACME TLS certificates (`ec384` recommended) and renewal, rollback-safe Web server (`/etc/config/uhttpd`) settings and self-signed defaults, Dropbear SSH settings and authorized keys, and configuration backup download and restore. |
| Services | List, start, stop, restart, enable and disable services. |
| Metrics | Historical `collectd` RRD telemetry charts (`flab-ui-mod-metrics`): CPU, load, memory, temperatures, interfaces, Wi-Fi, and UPS trends over 1 h to 30 d. |
| Toolbox | Ping, traceroute, MTR, DNS, TLS checks, a packet capture with pcap download, an iperf3 server and Wake-on-LAN. |
| Logs | System and kernel log. |

Each page reads from the program it manages (`swanctl`, `birdc`, `asterisk`, `wg`, `nft`, `iw`, `nlbw`, `unbound-control` and so
on). These are optional: install the ones for the pages you use.

Use a current Chrome, Edge, Firefox or Safari: the frontend needs native ES modules, BigInt, `structuredClone` and
`<dialog>`. Browser suites use Edge; other browsers and boards have not been certified.

## Install

flab-ui is an architecture-independent apk package that depends only on `rpcd` (`rpcd-mod-ucode`, plus `rpcd-mod-file`
for the DHCP module), `ucode` (`ucode-mod-fs`, `ucode-mod-log`, `ucode-mod-ubus`, `ucode-mod-uci`, `ucode-mod-uloop`),
`uhttpd` and `uhttpd-mod-ubus`. It is not in an OpenWrt feed yet.
Download the apk (and its `.sha256`) from the [latest release](https://github.com/formicalab/flab-ui/releases/latest),
copy both to the router, verify the checksum and install it. The package is unsigned, so apk needs `--allow-untrusted`:

```sh
scp -O flab-ui*<version>-r1.apk flab-ui-<version>-r1.apk.sha256 root@<router>:/tmp/
ssh root@<router> 'cd /tmp && sha256sum -c flab-ui-<version>-r1.apk.sha256 && apk add --allow-untrusted ./flab-ui-*.apk'
```

It targets apk-based OpenWrt (a snapshot, or a release built with apk). To build it yourself, see
[Package](docs/package.md#building-the-package).

For a smaller installation, install `flab-ui-base` and only the desired
`flab-ui-mod-*` apks instead of the `flab-ui` metapackage. The UI discovers installed modules at run time.

The router must already serve `/www` and `/ubus` through uhttpd. Configure HTTPS, its certificate and an HTTP-to-HTTPS
redirect before signing in; flab-ui does not configure TLS or firewall access. Manage it from a trusted LAN or VPN,
not an exposed WAN port, and keep untrusted devices off every network that can reach it: the sign-in has no
password-guessing lockout (see [Deployment assumptions](docs/architecture.md)). The page enforces a restrictive same-origin Content Security Policy; a reverse proxy or
uhttpd header configuration should additionally send the policy and the other security headers described in the
[frontend documentation](docs/frontend.md).

Installing restarts `rpcd`, so no reboot is needed. Then open `https://<router>/flab/` and sign in as `root` with the
router's root password. Do not install or remove the package during a configuration apply. To remove the complete
modular installation, including selective module installs:

```powershell
pwsh -File tools/package.ps1 -Action Remove -Router root@192.168.1.1
```

The script removes the metapackage, base, all installed modules and flab-owned files, then verifies the result. Direct
package removal must name every installed `flab-ui-base` and `flab-ui-mod-*` package; `apk del flab-ui` alone leaves
those dependencies installed.

## Safety

- **No login of its own.** The UI signs in with the router's `root` login through rpcd. The package adds rpcd ACL
  fragments for its own calls but no login, and it changes no rpcd configuration, so it grants nothing that root doesn't
  already have. The session lives in `sessionStorage` and expires after 15 minutes without RPC activity; an open,
  polling page keeps it alive. Sign out explicitly on a shared browser.
- **Changes use rpcd's rollback.** Editing pages show a review list, stage changes and apply with a rollback timer
  (normally 30 seconds; Devices and Interfaces uses 90). They read back the configuration and confirm automatically.
  Static-route edits also verify installation on running interfaces. This does not prove that the internet or every
  affected service works. Saves reject existing staged changes anywhere in the session; ambiguous transport failures
  are reported as uncertain, not as confirmed rollback. Keep alternate access for network changes, and see the
  [limitations](docs/architecture.md#configuration-change-limitations).
- **Stored credentials are filtered.** Config plugins omit recognized secret options, and logs redact recognizable
  secret-looking text. This is not a guarantee for arbitrary custom options or free text. Secrets you type, and
  WireGuard keys generated in the browser, necessarily exist there and are sent to the router when saved.

Details are in the [security model](docs/architecture.md#security-model).

## Development

- [Changelog](CHANGELOG.md) records the changes in each new release.
- [docs/](docs/README.md) covers the architecture, the frontend and backend, the behavior of every page, how to add a
  page, the test suites and the coding conventions.
- `tools/package.ps1` (PowerShell 7) is the one script for deploying, syncing, checking and releasing the package.
  `-Action Sync` copies `www/` to a router in about a second for quick tests (`-Backend` also syncs `rpcd/` and reloads
  `rpcd`); `-Action Deploy` downloads and installs the CI-built release apks on a router and `-Action Remove` removes
  them. `-Action Check` verifies that the Makefile, the tag, the changelog, the GitHub release and the installed apk
  agree; `-Action CheckFeed` checks OpenWrt feed formalities; `-Action Release` dispatches the GitHub-hosted workflow
  that builds and smoke-tests all APKs, attests provenance, tags the source, publishes the release and updates the
  package Makefile; and `-Action Cut` runs a whole release in one command. Packages are built in GitHub Actions CI, so
  local workstations do not need WSL or an OpenWrt SDK. See [Package script](docs/package.md#package-script) and
  [Releasing](docs/package.md#releasing).
- Tests live in `tests/` and need Node.js, PowerShell 7 and, for most suites, ssh access to a test router. They use
  fixtures and mocks and do not change the router's configuration; `-Browser` also drives a browser. See
  [Testing](docs/testing.md).

## License

MIT, see [LICENSE](LICENSE). The bundled Tabler 1.7.5 (CSS and JavaScript, which include Bootstrap), Tabler Icons and qrcode-generator 2.0.4 are
also MIT licensed. The [distributed notices](www/LICENSE) cover all of them and are installed with the web files.
