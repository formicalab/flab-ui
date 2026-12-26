# IPsec VPN (route `#ipsec`)
The page shows the strongSwan state, offers confirmed tunnel control actions (`flab.ipsec action`: rekey IKE, rekey Child SA, initiate, terminate), and edits `/etc/config/ipsec` (`strongswan-swanctl` schema, rollback-protected `Rollback · 30 s` via the top-bar pending-changes bell, with write-only PSK secrets). Refreshed every 10 s, from `flab.ipsec`. From the top:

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
  - *Configuration* (Daemon): rollback-protected editor for `/etc/config/ipsec` (Connections, Child tunnels, Crypto proposals, Authentication rounds, write-only Pre-shared secrets, and Globals) with dropdown pickers, recommended algorithm/option hints, cross-reference validation, and `flab.ipsec config` read-back (never using `uci get ipsec`).
  - *All connections* (Current status: Overview): a single unified card combining the hub-and-spoke VPN topology SVG map (with bidirectional arrows, bidirectional moving-dot animation on established links, and NAT-T/UDP-4500 pills when NAT traversal is active; clicking a peer or link opens its section) above the filterable table with one row per IKE SA (name, state, remote gateway, tunnels, live rate, next rekey and security grade). A click on a row (or its arrow) shows the connection's section and takes a browser-history entry, so Back returns to the previous section.
  - One section per connection (Current status: Connections): a header card with the state, the grade, warnings, and a two-layer router-to-gateway diagram (Phase 1 IKE SA control plane vs. Phase 2 Child SA data tunnel with moving packet dots on the established lines, live throughput sparklines, BGP cross-link badges, interface and SA counters); the *Phase 1 · IKE security association* card (control channel, NAT traversal, and Phase 1 algorithms with inline score bars); and, for each tunnel, a *Phase 2 · Tunnel* card (data-plane ESP/XFRM tunnel, Phase 2 algorithms with inline score bars, kernel XFRM state, encapsulation, and lifetimes).
  The section on show survives the refresh of the poll. Nothing is folded.

- IKE may float to UDP/4500 while ESP stays native (no UDP encapsulation); these are reported separately. The connection
  diagram explicitly labels Phase 1 transport (`UDP/500 · Direct (no NAT)` vs. `UDP/4500 · NAT-T` with local/remote NAT
  markers on endpoints) and Phase 2 encapsulation (`Native ESP · proto 50` vs. `UDP-encap` NAT-T).
- In IKEv2 (RFC 7296), the initial child SA created during `IKE_AUTH` has no separate Diffie-Hellman exchange, so
  strongSwan omits `dh-group` until the first `CREATE_CHILD_SA` rekey. When every configured `esp_proposals` entry
  requires PFS and the installed child SA is still the initial `IKE_AUTH` SA, it is rated using the configured PFS group
  and labeled `(on rekey)` instead of raising a false `No PFS` warning.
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
