# Pages

Pages are grouped in the horizontal menu bar (`www/js/pages/index.js`): **Overview** · **Network** (Ethernet ports,
Wi-Fi radios, Devices and Interfaces, DHCP, DNS, Routing, Traffic) · **Security** (Firewall, VPN: IPsec, VPN: WireGuard) ·
**Apps** (Asterisk, UPS, Cloudflare Tunnel, Squid proxy, when installed) · **System** (System settings, Services, Metrics, Toolbox, Logs); Sign out sits in the user menu of the top bar.
Dynamic DNS (`#ddns`) is a view inside DNS (`#dns`), and Connected devices is a view inside Devices and Interfaces (`#interfaces`).
The network pages run from the physical layer up; DHCP and DNS, the services the clients of those networks use, come next; Devices and Interfaces recaps how they fit together, followed by routing
(the kernel's routes, static-route editing and BGP), the optional telephony page (Asterisk), traffic (where the bandwidth goes), the procd services, the toolbox
(diagnostic tools) and the logs.

- [Overview](overview.md)
- [Ethernet ports](network.md)
- [Wi-Fi radios](radios.md) (with the access points, client networks and mesh points on them)
- [IPsec VPN](ipsec.md)
- [WireGuard](wireguard.md)
- [Firewall](firewall.md)
- [DHCP](dhcp.md)
- [DNS](dns.md)
- [Dynamic DNS](ddns.md)
- [Devices and Interfaces](interfaces.md) (with the [Connected devices](connected.md) view)
- [Routing](routing.md)
- [Asterisk](asterisk.md) (optional; read only apart from reload and in-memory PJSIP Logger)
- [UPS](ups.md) (optional; Network UPS Tools power and battery monitoring)
- [Cloudflare Tunnel](cloudflared.md) (optional; `cloudflared` tunnel status, logs, and write-only token config)
- [Squid proxy](squid.md) (optional; Squid proxy status, rules, UCI settings, and validated `squid.conf` editor)
- [Traffic](traffic.md) (including PPE/WED hardware offload)
- [System settings](settings.md) (includes Certificates/ACME, Web server `uhttpd`, Remote access/SSH, and Backup & restore)
- [Services](services.md)
- [Metrics](metrics.md) (optional; historical `collectd` RRD telemetry charts)
- [Toolbox](toolbox.md)
- [Logs](logs.md)

The Routes view includes the `route` and `route6` editor, policy rules and a combined route list; the BGP tab is read-only. Service
actions, diagnostics and cable tests are on-demand operations, not configuration changes protected by UCI rollback.
