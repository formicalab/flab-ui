# IPsec VPN (route `#ipsec`)
The page shows what the strongSwan tunnels do and whether they work, offers confirmed tunnel control actions (`flab.ipsec action`: rekey IKE, rekey Child SA, initiate, terminate), and edits `/etc/config/ipsec` (`strongswan-swanctl` schema, rollback-protected `Rollback · 30 s` via the top-bar pending-changes bell, with write-only PSK secrets). Refreshed every 10 s, from `flab.ipsec`. With the Routing module installed it also reads `flab.routing` (the networks routed into each tunnel, and next-hop lookups) and `flab.bgp` (BGP sessions over the tunnels and standby paths). From the top:

- **Stat cards**: tunnels established (n of all, and how many destinations they lead to), live throughput (all tunnels, measured in the browser
  from the `xfrmN` interface counters, with the totals since the interfaces came up) and the weakest security grade (and which connection).
- **Health banner**: what needs attention (a stopped daemon, a connection with no IKE SA, a connection that is not in the loaded configuration,
  anti-replay failures the kernel counted), or an all-clear.
- **Sections** (Tabler's settings layout, `core/sections.js`; the parts are listed at the left, the picked one is shown at the right):
  - *Overview* (shown first): a verdict in words (every network reachable over two tunnels, or what a down tunnel affects); a map from this
    router over each tunnel to the destinations behind them, with live rates and moving packet dots; **What if a tunnel fails?** (switches
    tunnels off in the picture only and says which networks are cut off, move to a BGP standby path or lose one of several paths); each
    destination's networks; a timeline of the coming key renewals (IKE and child SA rekeys, hard expiry); and the filterable, sortable table
    with one row per IKE SA (state, remote gateway, tunnels and where they lead, live rate, next rekey, grade). A click on a row, a tunnel on
    the map or a name shows that connection's section and takes a browser-history entry, so Back returns.
  - *Follow a packet* (needs the Routing module): type an address and the kernel's route lookup is drawn end to end (this router, the `xfrmN`
    interface, encryption, the Internet, the remote gateway), or the page says the address does not use the VPN.
  - *Compare tunnels* (two or more connections): the settings side by side; one that most tunnels do not have is highlighted.
  - *Security*: each connection's score as a bar with a segment per part, the points lost, and **How to raise the grade** (each change on its
    own, the points it adds and the grade it gives, computed in the browser from the rating parts); the scoring rules are folded below.
  - One section per connection (*Tunnels*): a header card with the state, grade, warnings, a summary in words and the two-layer
    router-to-gateway diagram (Phase 1 control channel vs. Phase 2 data tunnel with moving packet dots, sparklines, the networks routed into
    the tunnel, BGP cross-links, interface and SA counters), then Phase 1 and each Phase 2 child SA side by side with their algorithms and
    score bars. SPIs, the kernel XFRM cipher, ESN and replay window, offload and `if_id` are folded under *Protocol details* and *Kernel
    details* (opened by itself when the kernel counted replay failures).
  - *Configuration* (Setup): each connection with its references resolved (proposals, child tunnels, authentication, matching secret, shared
    objects marked), then the editor's tables for every object (Connections, Child tunnels, Crypto proposals, Authentication rounds,
    write-only Pre-shared secrets and Globals) with dropdown pickers, recommended option hints, cross-reference validation and
    `flab.ipsec config` read-back (never `uci get ipsec`).
  - *strongSwan daemon* (Setup): version, uptime, IKE SA counts, worker threads and loaded plugins. When charon is not running it is a red
    error if `/etc/config/ipsec` has a connection and the service is enabled, else a plain note; the plugin reports this as
    `daemon.configured`.
  The section on show, the what-if, the open folds and the followed address survive the refresh of the poll.

- Destinations are grouped from the routing table: tunnels carrying (mostly) the same networks form one, and a tunnel that carries nothing
  (down) joins the group whose tunnels share its pre-shared key. A BGP path for a network over a tunnel that does not carry it now makes that
  tunnel a standby for it.
- Key exchanges are rated by their strongest part: a hybrid exchange (`ake1`…`ake7`, e.g. ECP-384 plus ML-KEM) counts as post-quantum.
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
