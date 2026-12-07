# IPsec VPN (route `#ipsec`)
The page shows the strongSwan state and changes nothing on the router. Refreshed every 5 s, from `flab.ipsec`. From the top:

- **Stat cards**: tunnels established (n of all), the weakest security grade (and which connection), live throughput (all tunnels, measured in
  the browser from the `xfrmN` interface counters), total traffic since the interfaces came up, and the soonest IKE or child SA rekey.
- **Health banner**: what needs attention (a stopped daemon, a connection with no IKE SA, a connection that is not in the loaded configuration,
  anti-replay failures the kernel counted), or an all-clear.
- **Sections** (Tabler's settings layout, `core/sections.js`; the parts are listed at the left, the picked one is shown at the right):
  - *strongSwan daemon* (Daemon, shown first): version, uptime, IKE SA counts, worker threads and loaded plugins. When charon is not running it is a red
    error if connections are configured, and a plain note when `/etc/config/swanctl` has no sections (the init script then never starts
    charon); the plugin reports this as `daemon.configured`.
  - *Security score* (Daemon): how the score is worked out (IKE encryption 20, IKE PRF/integrity 10, IKE key exchange 20, authentication 10,
    ESP encryption 20, PFS 15, rekeying and liveness 5) and the grade thresholds.
  - *All connections* (Overview): a hub-and-spoke VPN topology SVG map (with moving-dot animation on established links; clicking a peer or link opens its section) above a table with one row per IKE SA (name, state, remote gateway, tunnels, live rate, next rekey and security grade), plus a search box and a state filter. A click on a row (or its arrow) shows the connection's section and takes a browser-history entry, so Back returns to the previous section.
  - One section per connection (Connections): a header card with the state, the grade and a two-layer router-to-gateway SVG diagram (Phase 1 IKE SA control plane vs. Phase 2 Child SA data tunnel with moving-dot-over-line animation); the *Security score* card (the 0-100 breakdown and its warnings); the *Phase 1 · IKE security association* card (explaining the control channel and each Phase 1 algorithm); and, for each tunnel, a *Phase 2 · Tunnel* card (explaining the data-plane ESP/XFRM tunnel, all Phase 2 algorithms, kernel XFRM state, and lifetimes) and a *Traffic* card (live rate with a sparkline, interface counters, SA totals).
  The section on show survives the refresh of the poll. Nothing is folded.

- IKE may float to UDP/4500 while ESP stays native (no UDP encapsulation); these are reported separately.
- `xfrmN` interfaces are matched to child SAs by `if_id` (hex in VICI, decimal in uci `ifid`).
- Pre-shared-key authentication caps the authentication score at 6/10 and raises a warning, because key
  entropy cannot be observed.
- The page is rebuilt from the backend reply on every poll, so connections, rekeys and state changes show up
  without a reload. The backend lists every configured connection (DOWN when it has no SA) and every live IKE
  SA. A connection with several IKE SAs (`unique = no`) gets one section per SA (`instance` = IKE SA id, `key` =
  `name#id`). An SA whose connection is not in the loaded configuration, or a child SA whose child config is
  absent, is still shown and flagged `orphan`; its authentication and lifetime policy cannot be seen, so those
  score parts are neutral (`unknown`) instead of producing false pre-shared-key or lifetime advice. Global
  IPv6 addresses on an `xfrmN` interface are listed next to the IPv4 tunnel address; link-local ones are
  skipped.
