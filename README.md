# flab-ui

A lightweight web administration UI for OpenWrt: a static single-page app served by `uhttpd` that talks to the router
through the standard `ubus` JSON-RPC endpoint and `rpcd` ucode plugins. No build step, no framework and no external CDN
(Tabler, which includes Bootstrap, is bundled).

Developed and tested on a GL.iNet GL-BE14000 running an OpenWrt snapshot; earlier releases were developed on a
GL-MT6000. Ports, bridges, radios, tunnels, zones and peers are discovered at run time, so other boards are shown as
they are, but they are untested.

## Pages

| Page | What it does |
|---|---|
| Overview | WAN connectivity, IPv6 delegated prefixes, uptime, load averages, CPU usage, memory, temperatures, fans and storage. |
| Ethernet ports | Link, negotiation, traffic, errors, optical modules and cable test; port device settings (MTU, MAC address, speed, flow control). |
| Wi-Fi radios | State, channel utilization and neighbor scan; radio settings; the access points, client networks and 802.11s mesh points on each radio, with their clients and peers; edit them. |
| Devices and Interfaces | The network as a board, from cable to interface, with bridges; edit it. Also the bridge/switch VLAN tables (editable) and the connected devices with a per-client view. |
| DHCP | odhcpd and dnsmasq leases joined to static leases, prefixes, network boot and pools; edit them. |
| DNS | Resolver status, options and zones; ddns-scripts services, status and logs. |
| Routing | Kernel routes, rules and next-hop lookup; static routes (editable); BGP when BIRD is installed (configuration editable; peer actions). |
| Traffic | Bandwidth, connections, MediaTek PPE/WED hardware offload and nlbwmon usage and settings. |
| Firewall | Zones, rules and port forwards with live nftables counters, a path inspector and packet simulator; edit them. |
| VPN: IPsec | Whether the tunnels work and where they lead (map, what-if, follow a packet), security grades and how to raise them; rekey/initiate/terminate; configuration editor. |
| VPN: WireGuard | Interfaces and peers; edit them, with client configuration and QR code. |
| Asterisk | PBX status, registrations, endpoints, calls, dialplan browser, number tester and configuration (secrets hidden); read only apart from reloads and an in-memory PJSIP logger. |
| UPS | Network UPS Tools (NUT) power and battery telemetry, with Overview battery alerts. |
| Cloudflare Tunnel | `cloudflared` status, edge connections, connectivity precheck, sanitized logs and write-only configuration. |
| Squid proxy | Who may use it, blocked sites and protections as plain controls, a “would this be allowed?” check, clients by name, transparent mode, and a `squid.conf` editor validated with `squid -k parse`. |
| System settings | General, time and NTP, logging, kernel, ACME certificates, web server, SSH access and root password, scheduled tasks, backup, restore and reboot. |
| Services | List, start, stop, restart, enable and disable services. |
| Metrics | Historical `collectd` RRD charts from 1 hour to 30 days. |
| Toolbox | Connectivity check, ping, traceroute, MTR, DNS, TLS, packet capture with pcap download, iperf3 server and Wake-on-LAN. |
| Logs | System log, kernel log and recent sign-ins. |

Each page reads from the program it manages (`swanctl`, `birdc`, `asterisk`, `wg`, `nft`, `iw`, `nlbw`,
`unbound-control` and so on). These are optional: install the ones for the pages you use. Page behavior is described in
[docs/pages](docs/pages/README.md).

The frontend needs a current Chrome, Edge, Firefox or Safari (native ES modules, BigInt, `structuredClone` and
`<dialog>`). Browser tests use Edge; other browsers and boards have not been certified.

## Install

flab-ui is a set of architecture-independent apk packages that depend only on `rpcd`, `ucode` and `uhttpd` with their
`ubus` modules (the [full list](docs/package.md)). It is not in an OpenWrt feed yet. It targets apk-based OpenWrt (a
snapshot, or a release built with apk); to build it yourself, see [Package](docs/package.md#building-the-package).

Download the `flab-ui*.apk` files and `flab-ui-<version>-r1.apk.sha256` from the
[latest release](https://github.com/formicalab/flab-ui/releases/latest), copy them to the router, verify and install. The
packages are unsigned, so apk needs `--allow-untrusted`:

```sh
scp -O flab-ui*-<version>-r1.apk flab-ui-<version>-r1.apk.sha256 root@<router>:/tmp/
ssh root@<router> 'cd /tmp && sha256sum -c flab-ui-<version>-r1.apk.sha256 && apk add --allow-untrusted ./flab-ui-*.apk'
```

For a smaller installation, install `flab-ui-base` and only the `flab-ui-mod-*` apks you want instead of the `flab-ui`
metapackage; the UI discovers the installed modules. `flab-ui-i18n-it` adds the Italian interface. With a partial set,
`sha256sum` reports the files you did not copy as missing.

The router must already serve `/www` and `/ubus` through uhttpd. Configure HTTPS, its certificate and an HTTP-to-HTTPS
redirect before signing in; flab-ui does not configure TLS or firewall access. Manage it from a trusted LAN or VPN, not
an exposed WAN port, and keep untrusted devices off every network that can reach it: the sign-in has no
password-guessing lockout. Installing restarts `rpcd`; then open `https://<router>/flab/` and sign in as `root`. Do not
install or remove the packages during a configuration apply.

To remove the complete installation, including selective module installs (a plain `apk del flab-ui` leaves the other
packages installed):

```powershell
pwsh -File tools/package.ps1 -Action Remove -Router root@192.168.1.1
```

## Safety

- **No login of its own.** The UI signs in with the router's `root` login through rpcd. The package adds rpcd ACL
  fragments for its own calls but no login, so it grants nothing that root doesn't already have. The session lives in
  `sessionStorage`, expires after 15 minutes without RPC activity (an open, polling page keeps it alive) and after at
  most 8 hours. Sign out explicitly on a shared browser.
- **Changes use rpcd's rollback.** Editing pages show a review list, stage changes, apply with a rollback timer
  (normally 30 seconds; 90 for Devices and Interfaces and Ethernet ports), read the configuration back and confirm. Saves are refused while
  other changes are staged in the session. This does not prove that the internet or every service still works, so keep
  another way in for network changes; see the [limitations](docs/architecture.md#configuration-change-limitations).
- **Stored credentials are filtered.** Plugins omit recognized secret options and logs redact secret-looking text. This
  is not a guarantee for custom options or free text. Secrets you type, and WireGuard keys generated in the browser,
  exist there and are sent to the router when saved.

Details are in the [security model](docs/architecture.md#security-model).

## Development

- [docs/](docs/README.md) covers the architecture, frontend and backend, every page, packaging, testing and coding
  conventions; [CHANGELOG.md](CHANGELOG.md) records each release.
- `tools/package.ps1` (PowerShell 7) deploys, syncs, checks and releases. `-Action Sync` copies `www/` to a router in
  seconds (`-Backend` also copies `rpcd/` and restarts `rpcd`); the other actions are described in
  [Package script](docs/package.md#package-script). Packages are built in GitHub Actions, so no local OpenWrt SDK is
  needed.
- Tests live in `tests/` and need Node.js, PowerShell 7 and, for most suites, ssh access to a test router. They do not
  change the router's configuration; `-Browser` also drives Edge. See [Testing](docs/testing.md).

## License

MIT, see [LICENSE](LICENSE). The bundled Tabler 1.8.6 (CSS and JavaScript, which include Bootstrap), Tabler Icons 3.62.0
and qrcode-generator 2.0.4 are also MIT licensed; the [distributed notices](www/LICENSE) are installed with the web files.
