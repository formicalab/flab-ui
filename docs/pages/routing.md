# Routing (route `#routing`)
The kernel's routing state with static-route editing, and BGP: **Routes** and **BGP** tabs beside the title (BGP shows only when `birdc` is
installed, which `flab.routing status` reports as `bird`). Only the open tab is polled (every 10 s), and each tab has its own filters in
the command bar.

## Routes tab
Reads `flab.routing status` (and `network.interface dump` for the logical interface names such as `wan` next to
`pppoe-wan`). Three stat cards (the IPv4 and IPv6 default routes, with "+ N more" when several exist, and the static
routes) and the banner sit on top, then Tabler's settings layout (`core/sections.js`, prefix `rt`), whose sections
follow how the kernel decides:

| Group | Section | What it shows |
|-------|---------|---------------|
| Ask | Where does a packet go? | the next-hop lookup and the traffic map |
| Decide | Rules | how the kernel picks a route, the rules of each family, the kernel settings |
| Tables | one per routing table | what the table is for, who uses it, its routes |
| Sources | Interfaces, Static routes | where the routes come from, and the static-route editor |
| Everything | All routes | every route in one sortable, filterable list |

**Links.** Table names, rule numbers, interface names, BIRD routes and static routes are links. They switch to the
section (or the BGP tab, or open the static-route drawer), scroll to and flash the target, and the browser's **Back**
returns to where you were (`core/backnav.js`). Back from "All routes" also restores its filters.

- **Banner:** a missing IPv4 default route (warning), a missing IPv6 one (note), a default route that drops
  everything, routes with a next hop that is `dead` or `linkdown`, a truncated list, or `ip` not available.
- **Next-hop lookup:** a destination, an optional source address and an optional arrival interface (policy rules can
  depend on both) go in; "Try" buttons take addresses from the router's own exits. The kernel's answer comes out: the
  verdict (forwarded, local, broadcast, multicast or anycast, dropped by a blackhole, unreachable or prohibit route,
  no route, or only a source-specific route: "fill in From"), a **path** drawn with packet dots (sender, table and rule,
  exit interface, next hop, destination), a **walk through the rules** and the details (next hop, interface, source
  address, matched route from `ip route get ... fibmatch`, table, "Chosen by", equal-cost paths, Ping and Traceroute,
  the raw `ip` text). The walk is worked out in the browser from the listed rules and routes (`trace` in
  `routing/model.js`): each rule read says whether its conditions matched, its table was empty or had no covering
  route, a route was suppressed or `throw`, and at the winner which routes covered the address and why one won
  (longest prefix, then metric). The kernel stays authoritative: when the walk does not reach the route the kernel
  reported, the page says so. The lookup is part of the poll, so a failover shows up by itself; polling pauses while a
  form field has focus.
- **Traffic map** (`routing/map.js`): the main table's destinations grouped by exit (the set of devices its next hops
  use): the internet (holds a default route), remote networks, VPN tunnels, local networks and what is dropped, with
  packet dots from this router to each exit (none to a dead or drop exit). A tunnel's own route joins its load-shared
  exit. Point-to-point peer host routes and the per-interface link-local/multicast entries are left out. A click on a
  destination looks it up; a click on an exit's name shows the interface. Dots are not drawn when the system asks for
  reduced motion.
- **Rules:** first a plain card, "How the kernel picks a route" (rule priority, table and longest-prefix order, the
  metric, and the cases that end a lookup or continue: blackhole, unreachable, prohibit, `throw`,
  `suppress_prefixlength`). Then every rule of each family in the order the kernel checks it, in words and as `ip rule`
  writes it, with the number of routes in its table (a rule to an empty table is faded) and who added it. The kernel
  does not record that, so the page infers it and says why in the tooltip: the three kernel rules (0, 32766, 32767), a
  rule configured in `/etc/config/network` (same family and priority), strongSwan's default (priority 220, table 220;
  noted as a possible leftover when charon is not running), netifd's IPv6 rules (the delegated-prefix guards at
  5000 to 5003, the reject rule at 4200000000) and its interface-table rules (10000, 20000, 90000 and up). Anything
  else is "unknown". Last, the kernel settings that affect routing: IPv4 and IPv6 forwarding, the reverse-path filter and
  how equal-cost paths are shared.
- **A table section** (main, local, default, 220 and any table that holds a route or is named by a rule or in
  `rt_tables`): what it is for, the rules that use it, where its routes come from (a bar by origin: connected, static
  route, interface, BIRD, DHCP, router advertisement, this router, other) and its routes in match order (most specific
  first, the default route last), IPv4 then IPv6. The IPv6 link-local and multicast entries every interface repeats
  are folded into one line.
- **Interfaces:** a card per logical interface: connected, delegated and assigned prefixes, its default route (or
  "turned off" for `defaultroute 0`), table, metric, static routes and the routes that leave through it by origin; then
  the programs that add routes and rules (netifd, BIRD, strongSwan). Two interfaces on one device (`wan`, `wan6`) keep
  the routes of their own address families.
- **Static routes:** the IPv4 and IPv6 tables described below, with a card explaining where static routes fit. A table
  view's "configured static" badge opens the same drawer.
- **All routes:** every table (or the one selected in the command bar) for the selected family, filtered by text (any
  destination, next hop, device, logical interface, protocol, ...), sortable. A route shows its type, every next hop
  with its weight and interface, protocol, metric, preferred source address, table and details (scope, expiry,
  `pref`, MTU, `onlink`, `linkdown`, `dead`). Routes with a dead or link-down next hop are tinted; configured static
  routes that are disabled, missing or unverified are faded and labeled. A long list draws its first 400 rows with a
  "Show all" button. The command-bar filters also apply to the table sections.

Static routes are applied when Save and apply commits the network configuration; netifd installs enabled routes while
their interface is up. They have no special precedence over connected, DHCP or BGP routes: a static route is an entry in a
table (its Table option, else its interface's `ip4table`/`ip6table`, else `main`) and is reached only through the rules that
consult that table, so a lower-numbered rule with a matching route wins even over a more specific static route, and a route
in a table no rule consults is never used. Within a table the longest prefix wins, then the lower metric. A default route is
a `/0` fallback, not an override for more specific routes.

`flab.routing` parses the text of `ip` (`ip-full` or `ip-tiny`): routes keep their table, type, prefix (normalized),
protocol, scope, metric, preferred source, expiry, MTU, flags and next hops; rules keep their selectors in order and the
action. At most 4000 routes per family are returned (`truncated`). `lookup` accepts only valid addresses and an interface
name. The plugin is read-only: the static-route editor writes through rpcd's `uci` object, and the ACL fragment
`rpcd/acl.d/flab-routing.json` grants `status` and `lookup` plus `uci` on `network`.

## Static-route editor
The `route` (IPv4) and `route6` (IPv6) sections of `/etc/config/network`, as one editable table per family, with what the
kernel holds of each. Files: `routing/static.js` (the view and the editor wiring), `routing/static-model.js` (pure: reading,
draft, review list, validation, risks, UCI operations, check after a save, kernel state). The editor reads the sections through
`flab.network config` (`sections.route` and `sections.route6`: the plugin leaves out the passwords and keys of the network config, and the ACL does not grant `uci get`;
it reads the committed config, so edits staged earlier in the session are not in it), plus
`flab.routing status` and `network.interface dump` for the kernel's routes and the interfaces' subnets.
- **Stat card:** one "Static routes" card with the other cards: the number configured, and underneath how many are
  installed in the kernel, not installed and disabled (the value turns amber when some enabled route is not installed).
- **Tables:** one read-only row per route with Target (and what narrows it as small tags: `from` a source, MTU,
  on-link), Gateway, Interface, Metric, Table, Type, a "Consulted by" column (the table the route lands in, after netifd's
  inheritance, and the policy rules of its family that look that table up; "no rule" when none does, because then the route is never used)
  and a state badge (installed, not installed, disabled, new, edited, to be removed). Target is a prefix
  (`10.0.0.0/8`); an address alone is one host. An older IPv4 route with a separate `netmask` option is shown as one
  prefix and is rewritten only if its target is edited. `valid` and `proto` are kept untouched. A new route is added
  with "Add IPv4 route" / "Add IPv6 route"; Remove marks a saved route for removal (Undo takes it
  back).
- **Side drawer** (`routing/routedrawer.js`, like the DNS zones and the DDNS services): the **cogwheel** ("Route settings") of a row opens the
  route's options (Enabled, Target, Interface, Gateway, Type, Metric, Table, From, MTU, On-link) in a drawer, on a copy; the row is highlighted.
  The problems of that route (the validation below) appear in the form after the first edit and block Accept; warnings are always shown.
  Accept hands the change to the pending-changes review in the bell, Escape or Close throws it away. A new route needs a target. The
  bell's Show buttons open the drawer of the route concerned. Polling pauses while the drawer is open. The one confirmation that stays a modal is
  the one about a default route.
- **Validation** (errors block Save): target, gateway and source must be addresses of the row's family, the metric
  0 to 4294967295, the MTU 68 to 65535 for IPv4 or 1280 to 65535 for IPv6, the table a number or a name from `rt_tables`, the type a known one, the interface
  one the router has. **Warnings** (Save stays possible): a gateway outside the subnets of its interface (and that is not
  the peer address of its point-to-point link, as on PPPoE) without
  on-link, and two routes that are the same to the kernel.
- **Saving** uses the same review banner and safety net as the other editing pages: stage, `uci apply` with the
  rollback countdown, read the sections back, compare and verify changed enabled routes on running interfaces against
  the kernel before confirming. netifd is given a short bounded settling period. Routes on down interfaces may be saved
  for later; untouched pre-existing missing routes do not block unrelated changes. Adding, removing, disabling or changing a **default route** (a zero prefix in the
  main table, blackhole defaults included) first shows a confirmation that says what it does to the way out.
- Polling pauses while the drawer is open, there are unsaved edits or a save is running.
- Out of scope: policy rules (`rule`, `rule6`, shown in the Rules section) and routes learned by a daemon, DHCP or the kernel.
- **Matching:** installed status compares family, effective table, destination, route type/protocol, source prefix, metric,
  gateway and outgoing device. Empty metrics/tables inherit the interface defaults; IPv6 metric zero is normalized to
  the kernel's 1024 default. Disabled state is known even if the kernel reply is unavailable.
- **Limits:** installation does not prove that the gateway answers or that internet access works. Keep alternate access when
  editing a default route; see [configuration-change limitations](../architecture.md#configuration-change-limitations).

## BGP tab
Status of BIRD 3 (`flab.bgp`), plus its configuration file, read only. Four stat cards on top (sessions established,
prefixes learned and paths, prefixes announced, kernel sync with the multipath share), then Tabler's settings layout
(`core/sections.js`, prefix `bgp`). When BIRD is not running the page shows that and the Configuration section.

| Group | Section | What it shows |
|-------|---------|---------------|
| Overview | How routes flow | a health line, both directions of the routes through the router, the findings |
| Failover | Who carries what | each prefix against each peer, the what-if, what each failure would do, next hops per peer |
| Sessions | All sessions, one per peer | the topology and the sessions side by side; each session in detail |
| Routes | Learned routes, Announced routes | what came in and what goes out |
| BIRD | Protocols, Configuration, Daemon | the protocol instances, `/etc/bird.conf`, the daemon and its memory |

Peers, filters, prefixes, IPsec tunnels and the kernel's routes are links, and **Back** returns to where you were.

- **How routes flow** (`bgp/story.js`): *learned* (neighbors → sessions → import filter → BIRD table → Linux kernel)
  and *announced* (the export filter back to the neighbors), with packet dots moving the way the routes do and each
  stage a link: the failover matrix, the sessions, the filter in the configuration, the routes, the protocols, table
  `main` of the Routes tab. A banner above gives the health in one line.
- **Who carries what** (`bgp/failover.js`): one row per prefix, one column per peer: ● in use (installed in the
  kernel), ○ standing by (with the AS path length), – not offered. A cell or a prefix explains BIRD's choice. The
  switches in the column headings simulate failures: BIRD's selection rules (`bgp/routemodel.js`, applied by
  `bgp/simulate.js`) run again without those peers, and each prefix says whether it stays, keeps fewer paths, moves
  or becomes unreachable through BGP. **Nothing is sent to the router**, and what the neighbors would advertise after a
  real failure is not known. Below, a list gives the outcome of each single failure and of losing every peer that
  offers a prefix (with a Simulate button), then how many prefixes each peer is an installed next hop for.
- **All sessions** (`bgp/sessions.js`): the topology (this router, one node per peer, one per neighbor AS, with packet
  dots while a session is up) and a side-by-side table; a value that most sessions do not have is highlighted.
- **One section per peer** (`bgp/peer.js`): the session drawn end to end (this router, the tunnel with its IPsec link,
  the neighbor), the hold, keepalive and send-hold timers as rings with the routes received, announced and best; the
  session facts (a session that is down shows its last error and the next connect attempt); the capabilities of both
  sides (the ones only one side offers are named and dimmed, which is normal); one routing block per channel with the
  BIRD route-change statistics; and the peer's own block of the configuration, highlighted, with buttons that open the
  protocol block, template and filters in the Configuration section. The header holds the **actions** (below).
- **Learned routes** (`bgp/routes.js`): **By prefix**, one row per prefix with each peer's path as a pill (best, ECMP,
  backup), what BIRD decided ("2 in use · 2 standing by (longer AS path)") and the best AS path; a row opens to all
  its columns. **Every path** is one sortable table: status, peer, next hop, interface, AS path chips (prepending
  collapses to `65520 ×2`), origin, local pref, MED and communities (the last two only when some path has them) and
  since. The filter, peer selector and "Best paths only" apply to both; at most 400 rows are drawn until **Show all**.
  **A click on a prefix opens a drawer that explains BIRD's choice**: one card per route (BGP paths and routes of other
  protocols such as a static blackhole) with the values BIRD compares and, for each one not chosen, the rule it lost
  on, or why it is installed next to the best path (it ties on every rule except the router ID, which BIRD ignores for
  multipath). The rules are BIRD's, in order: route preference, local preference, AS path length, origin, MED (only
  between paths of the same neighboring AS), eBGP over iBGP, router ID. The distance to the boundary router is not
  reported by BIRD, so it is not shown.
- **Announced routes:** prefix x peer matrix plus export-filter results per peer. **Announced now** is how many routes
  the peer is sent at this moment; the columns after it (considered, blocked by filter, rejected, accepted, and a bar of
  where they went) are BIRD's counters of export *updates* since the session came up, so a route that is sent again (a
  route refresh, a changed attribute, a refeed of the table) counts again and each session has its own age: they differ
  from peer to peer and are larger than the number of routes. A note under the table says so.
- **Protocols** (`bgp/system.js`, `bgp/flow.js`): a **flow diagram** following the BIRD guide ("Protocols and
  channels"): each protocol is a lane joined to a routing table (`master4`, ...) by a channel with two filters; what
  lies outside BIRD (kernel, interfaces, neighbor AS) is to the left, the table to the right.
  - Two splines per channel, **→ import** and **← export**, as thick as the number of routes written above the lane;
    **a click on a count lists those routes** in a drawer, where a prefix opens the route-choice drawer.
  - Each spline carries its filter: the name of a named one (a click shows it in the Configuration section), `accept all`,
    `reject all`, or **`default`** when the file sets no `import` or `export` (import all and export none, except for
    external BGP and L3VPN). A blocked direction is a short dashed stub ending in a gray ✕. Without a readable file
    nothing is called a default.
  - Device and BFD have no channel. Unnamed protocols are matched by BIRD's generated name (`kernel1`, `static1`).
  - Alike BGP sessions (same channels, filters, neighbor AS and template) share one lane (`azure_xfrm ×4`) that a click
    expands; a click on a single protocol's lane goes to its row in the table.

  Then a fold, **How to read this** (each protocol type the router runs, the routes of a protocol, the filter badges),
  and the table: every instance with its state, table, route counts, preference and filter chips. The routes that BIRD
  did not learn through BGP (the `direct` routes of the tunnel interfaces, the `static` blackhole aggregate, ...) are
  listed under the row of the protocol that made them, behind an arrow that hides or shows them (a protocol with eight
  routes or fewer starts open; what the user hides is remembered across polls).
- **Configuration** (`bgp/config.js`, `bgp/editor.js`; shown with the "BIRD is not running" message too, since the file
  is the first place to look): `/etc/bird.conf` in the shared editor ([Files as text](../frontend.md#files-as-text)),
  colored by `bgp/highlight.js` (a small tokenizer: a word it does not know stays plain). An **outline** lists
  protocols, templates, filters, functions and constants. The badges say the size, the modification time and whether
  **BIRD has read the file since it was last changed**. Secrets never reach the browser: the backend replaces the value
  after `password` and `secret` with a numbered `"<redacted:N>"` and puts the real one back on save.
  - A login that may save it edits it while BIRD runs (else it is read only, with a **Check** button that runs
    `birdc configure check`). A changed text is checked when typing pauses (`flab.bgp draft_check`).
  - **Save** (`config_save`) checks again and has BIRD run a copy of the new text with `birdc configure "..." timeout 90`;
    `/etc/bird.conf` stays as it was. The page waits for the sessions that were up to come back, then confirms
    (`config_confirm`, which writes the file and has BIRD read it); when some do not, it asks whether to keep the change.
    Without a confirmation, also when the page was closed or lost the router, BIRD returns to the previous configuration,
    and after a reboot it reads the unchanged file.
- **Daemon:** BIRD's version, router ID, uptime, table size and memory by pool.

Each peer keeps one color (`pc-0..5`) across the whole tab; colors are assigned on first sight and never reshuffled when
other peers come and go (more than 6 peers reuse the least-used color). The topology's connector math needs equal-height,
touching peer cells (see the comment in `routing/bgp/topology.js`).

**Peer actions** (a login that may call `flab.bgp action`; each asks first and says what it will do, then shows
BIRD's answer): *Refresh in* (`reload bgp in`: the peer sends its routes again, the import filter is applied
afresh), *Refresh out* (`reload bgp out`: announce again), both without touching the session and only while it is
Established; *Restart* and *Disable* (`restart`, `disable`), which drop the session and withdraw its routes; and
*Enable* for a protocol that was disabled (the only action it offers). A disabled protocol stays disabled until
enabled or until BIRD restarts.

**Health findings** (How routes flow): those of the backend; the review of the configuration file (the file is newer
than BIRD's last reconfiguration; a BGP protocol in the file that BIRD does not run; for the external sessions,
`import all` or `export all`, no route limit (`import limit` or `receive limit`) and no TCP authentication (`password`
or `authentication md5|ao`), each naming all the sessions it applies to, resolved through the template a protocol
inherits); and the prefixes that only some peers offer, which would have no BGP route if all of those failed.

Notes:
- **Everything is derived from live data on every poll** (10 s): peers, channels, routes, announcements
  (`show route export <peer>` per peer), findings. IPv4 and IPv6 are both handled (`master4`/`master6` tables,
  `ip -4`/`ip -6` kernel routes, prefixes sort IPv4 first, then IPv6 numerically).
- A path counts as "in kernel" when the kernel route (`proto bird`) has a next hop via one of the path's next-hop
  addresses. With `merge paths on` in the kernel protocol this gives ECMP; paths with a longer AS path are Backup.
- BIRD prints only the **date** in `Since` for anything older than a day, so session uptime cannot be shown precisely.
- BIRD's **kernel protocol re-exports the whole table every `scan time`**, so its "Export updates received" grows on every
  scan. This is normal; do not report these counters as churn.
- Findings are computed in the backend: sessions not Established, best routes missing from the kernel, prefixes learned
  from only one peer, import-filter drops, graceful-restart mismatch, peers receiving no announcement, a channel that
  is not UP although the session is Established, an Established session that imported no route, and a hold time shorter
  than three keepalive intervals.
