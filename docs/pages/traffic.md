# Traffic (route `#traffic`)
Where the bandwidth goes, in up to five tabs beside the title. Connections is offered when the router has connection tracking,
Hardware offload when it has PPE or WED engines or software flow offloading is on, Usage only when it has `nlbw`, and Settings
whenever `flab.traffic` answers; `flab.traffic status` reports which features exist. Only the open tab is polled, every 3 s; the
heavier tabs reuse their last answer until it is 5 s (Hardware offload), 10 s (Connections, Settings) or 30 s (Usage) old, unless
the request changed or Refresh was pressed. View state (tab, filters, sorts, section) survives the redraws.

Each tab has stat cards and the banner on top and, where it has several parts, Tabler's settings layout (`core/sections.js`):
Connections has Connections, Busiest sources and Busiest destinations; Usage has Hosts and Protocols; Settings has one section per
option group.

## Live tab
Reads `flab.network status` and netifd's interface dump, the same calls and the same rate tracker as the Ethernet ports page
(`network/shared.js`, `network/util.js`), so a counter sampled by one page serves the other, and `flab.traffic status` for the
connection count, the offload state and the Wi-Fi station counters (optional: without the plugin the tab still works and is
the only one).
- **Interfaces** (`model.deviceRows`): every device `flab.network` reports, once each: Ethernet ports, the CPU conduit of a
  switch, bridges, their members (wired, Wi-Fi with the SSID, VLAN) and VLAN devices, and a cellular modem's network device
  (`wwan0` of a ModemManager, QMI, MBIM or NCM interface), with netifd's `network.device status` counters. They come from the
  router on every poll, with the logical interface names (`wan`, `lan`) from the interface dump. A PPPoE or tunnel device that
  `flab.network` does not list (`pppoe-wan`, `wg0`, `xfrm0`) has no row of its own; a PPPoE WAN is carried by the VLAN or port it
  runs on, which is listed.
- **WAN**: the interfaces that are up and have a default route (IPv4 or IPv6); a router without one falls back to an interface
  named `wan`. The row that carries it is the L3 device when it is listed, else the device it runs on (`pppoe-wan` runs on
  `eth1.1036`); links that share a device are listed once. Its figures come from the physical port under it (`eth1`) when it
  is a VLAN device: with hardware offload, forwarded traffic bypasses the CPU and the VLAN device counts only a small part of
  it, the port all of it (with the port's other VLANs, which the card says). Both rows are marked WAN and sort first.
- **Table**: link state and speed (an unplugged port is neutral gray, not red), download and upload in line units
  (Mbit/s), a sparkline of both directions (60 samples), the share of the link speed the busier direction uses, and the
  counters since boot. A bridge, a VLAN device and the CPU conduit repeat what the ports under them carry, so they are
  dimmed and left out of the totals. A long list draws its first 40 rows with a "Show all" button. With hardware offload
  or WED (`offload_hw`), a note says that VLAN and bridge rows miss offloaded traffic.
- **Wi-Fi with WED**: WED hands frames to the radio past the Wi-Fi interfaces, which then count little of it. `status`
  returns each client's byte counters from hostapd (`stations`), and those Wi-Fi rows' rates are the sum of what the
  stations moved between polls (`model.stationTotals`; a station that joins or reconnects adds nothing that poll);
  "since boot" becomes the bytes of the connected clients. Without WED, and for a mesh interface (no hostapd), the
  interface counters are used.
- **Stat cards**: WAN throughput (and which device carries it), all interfaces (ports, Wi-Fi and other members that count; routed
  traffic is counted on both sides, and the card says so), the busiest interface, the connection count against the limit
  (amber from 80%, red from 95%) and what the WAN device moved since boot.
- **Banner**: the connection table nearly full, and nlbwmon installed but not running.

## Connections tab
The connection tracking table (`flab.traffic connections`).
- **Stat cards**: connections against the limit, TCP/UDP/ICMP counts, established, offloaded (total in the flowtable with HW/SW breakdown), unanswered (never got a reply), translated by
  NAT, and the busiest source.
- **Banner**: the table close to its limit; an analysis that did not cover the whole table (see below); a host that holds
  100 or more connections and at least 40% of the analyzed table, or 3000 of them; unanswered connections (50 or more and a
  quarter of the table, or 20 or more from one host); packet and byte counters switched off (`nf_conntrack_acct=0`).
- **Busiest sources and destinations** (two sections): the ten hosts with the most connections and the ten with the most traffic, by original
  source and destination address, with the host name where the router knows one and the number of unanswered connections. Addresses
  the router has no name for are looked up in reverse DNS (`flab.network rdns`, batches of 5, cached on the router; each address once per visit): the destinations while
  their list is on show, both ends of the table's first 100 rows while the table is. A click on a host filters the table to it and shows the table section; Back returns to
  the list, without the filter. The filter itself matches the router's names, not the reverse-DNS ones.
- **Table**: one row per tracked connection: family and protocol (ICMP types are named), the original endpoints, source → destination, each with its name (the router's or
  reverse DNS) over its address and port (IPv6 in brackets and compressed), the **translated** tuple when NAT changed it, the
  state badges, the remaining life and the packets and bytes of both directions (↑ the original direction, ↓ the replies). SNAT is
  the masquerade of the LAN behind the WAN address (the source becomes the WAN address and port) and DNAT a port forward
  (the destination becomes the inside host and port); the badge's tooltip says so. A TCP row shows its state, a UDP flow without
  a state word shows `assured` or `replied`, a flow nobody answered has `UNREPLIED` and a tinted row, and a flow in the flow
  table shows `HW offload` (hardware flowtable) or `SW offload` (software flowtable) with no countdown (the kernel prints no timeout for it). A legend above the table explains these. Clicking the laptop icon on any host in Busiest sources/destinations (or any host row in Usage) opens the unified **Client 360°** drawer (`core/clientdrawer.js`).
- **Controls** (command bar): filter text (host, name, address, port, protocol, state, flag; every word must match; typing waits
  for a pause before it asks again), a protocol selector filled from what the table holds, All traffic / Internet traffic /
  Internal only, the order (most traffic, most packets, longest timeout) and how many rows to fetch (300, 1000, 2000). The page
  draws the first 100 fetched rows and a "Show all" button for the rest. "Internal" means that all four addresses of the entry
  (both directions) are private, loopback, link-local, unique-local, multicast or shared (CGNAT) addresses; "Internet" is everything else.
  A filter the plugin would refuse is not sent: the page shows why.

## Hardware offload tab
The state of packet offload (`flab.traffic offload`):
- **Stat cards**: WED (enabled, disabled or unsupported), flows bound in the PPE, and the share of tracked connections that are
  hardware offloaded, software offloaded or processed by the CPU.
- **Offload engines**: firewall4 flow offloading (off, software, software and hardware), bridger, and the WED frame counters. A
  banner warns when WED is on but neither hardware offloading nor bridger is active.
- **PPE hardware-bound flows** (MediaTek): original and translated endpoints, packets and bytes, the 200 heaviest, filtered by IP,
  port or VLAN. A click on an address opens the **Client 360°** drawer. Tunnels, local connections and short-lived flows stay on
  the CPU by design.

## Usage tab
nlbwmon's counters per host (`flab.traffic usage_periods` and `usage`); the tab exists only when `nlbw` is installed.
- **Note** above the stat cards, one box: first the accounting period the numbers belong to (its dates, how many days it has run and,
  for the running period, when it ends and the counters start again from zero; a stored period shows both dates and that it is
  finished), then what the numbers are: what nlbwmon has counted since the period started, download is what a host
  received and upload what it sent, nlbwmon must be running (nothing is recorded while it is stopped) and only the networks it
  lists as `local_network` are counted. The period is worked out from `database_interval` in `/etc/config/nlbwmon` (a day of the
  month, negative from the end, or `YYYY-MM-DD/NN` for every NN days) and the router's date, because nlbwmon itself does not say
  when the running period began (it is listed by `nlbw -c list` only once committed to disk).
- **Period selector**: the running period with its start date (`nlbw` without `-t`; it is not listed a second time as a stored
  one, whose copy is only as new as the last commit) and the older stored periods `nlbw -c list` prints, newest first.
- **Stat cards**: the period total (with the average per day over the days the period has run), download, upload, the top host (name and
  share), the number of hosts and connections. The totals come from the plugin and cover every row, also those left out of the reply.
- **Hosts** (a section): one row per device: the IPv4 and IPv6 rows nlbwmon keeps for one MAC (it is asked for the group `mac,ip`) are
  summed, so a device with an IPv6 privacy address is still one row. Traffic with the all-zero MAC has no device behind it, so
  each of its addresses stays one host. The row shows the name (from DHCP and hosts data, else the address), the MAC, every
  address, download, upload, total, a share bar and the connections; the columns sort and the filter in the command bar
  matches name, MAC or address. A long list draws its first 50 rows with a "Show all" button. A device whose counters cannot be right
  (in a direction with at least 100000 packets, fewer than 28 bytes per packet on average, less than the smallest IP packet) is marked
  "counters look wrong".
- **Protocols** (a section): the same period grouped by `layer7`: nlbwmon's application name (HTTPS, QUIC, DNS, ...), else the transport and
  port ("TCP 8443"), else "Other IP"; the twelve largest and the rest summed.
- **Banner**: nlbwmon installed but not running (the tab then shows only the note and no periods), a period with nothing counted,
  an error from `nlbw`, counters that cannot be right (a warning that says how bad, that totals are inflated and names a known cause,
  flow offloading, which on the main router fed nlbwmon about one byte per packet and inflated a month to tens of terabytes), rows
  left out by the plugin's cap.

## Settings tab
The accounting settings of nlbwmon, editable through UCI (`/etc/config/nlbwmon`, the one `nlbwmon` section; the config holds no
secrets, so the page reads it with rpcd's own `uci get`). Every option of the init script has a control, the default as a
placeholder when it is not set, and a hint taken from nlbwmon's README, its source and the init script. A login without write
permission sees the same page read-only, with a note. The tab is `settings.js` (sections and saving), `settings-schema.js` (the option
table) and `settings-model.js` (pure: draft, validation, effects, the UCI plan, the check after a save).
- **Stat cards**: nlbwmon (running or stopped, its process, and whether it runs with the saved settings: the command line procd reports
  is compared with what the saved options mean), the accounting period now (day N of M, its dates, when the next starts), the
  periods held against the number to keep, and the database (RAM, flash, external or read-only, where it really is and when it was
  last written).
- **What is counted**: `local_network`, a list. An entry is a network name (the init script resolves it to the network's subnets) or
  an address with a prefix or mask (IPv4 or IPv6); a name with a dot or colon is an address to nlbwmon. An invalid entry would stop
  nlbwmon from starting, so it is an error; a name the router does not have is a warning; an empty list warns that nothing is
  counted. The effect line shows the subnets the running daemon counts and the router's network names.
- **Accounting periods and history**: `database_interval` (a day of the month, negative from the end, or `YYYY-MM-DD/N` for every N
  days; the effect line shows the running period for the draft) and `database_generations` (0 to 1000, 0 keeps every period; the
  effect line and a warning name the stored periods that the next start of nlbwmon would delete, worked out the way nlbwmon does:
  every period that began this many periods back or earlier). Changing the interval warns that the stored periods keep the dates they
  were cut at (and that switching between a day of the month and N days may make them unreadable as periods); a start day of 29 to
  31 warns that the shorter months are not documented.
- **Database storage**: `database_directory`, `commit_interval`, `database_compress`. The directory is validated (absolute, at most
  126 characters because nlbwmon refuses longer, letters, digits and `. _ + @ : = , / -` only, no `..`, not `/`, `/proc`, `/sys`,
  `/rom` or `/dev`). The router then says what it is (`flab.traffic nlbwmon_paths`): whether the path goes through a link (`/var` is `/tmp`),
  the filesystem and whether it is RAM, the router's flash, external storage or read-only, whether it exists (nlbwmon creates it),
  and the database files in it. A path typed but not saved is asked about after a pause in typing, once per path. A directory that is
  a file, below a file or on a read-only filesystem is an error. Changing the directory warns that nothing is moved: the stored
  periods stay in the old directory and the running period starts from zero in the new one. The commit interval (units `w d h m s`,
  at most 24 days, because nlbwmon multiplies by 1000 into 32 bits) warns when it is under an hour and the directory is not in RAM,
  with the number of writes a day.
- **Polling, memory and protocols**: `refresh_interval` (at least 1 s; a very short or long one warns), `database_limit` (0 for no
  limit; the effect line gives the RAM it can use at roughly 100 bytes an entry and its share of the router's memory, and a very low,
  missing or huge limit warns), `database_prealloc` (warns that it does nothing without a limit), `netlink_buffer_size` (bytes, at
  least 32768, a `K` or `M` suffix is accepted and written in bytes, a buffer under 128 KiB warns) and `protocol_database` (the file
  must exist and be readable; the router is asked, and a missing, unreadable or non-regular file is an error because nlbwmon does not
  start without it).
- **Review and saving**: the shared review banner lists every change from what to what and every error and warning; Save is off
  while anything is invalid. Only what changed is written, an emptied option is deleted rather than set to an empty string, and a
  missing `nlbwmon` section is created. Saving uses `applyChange()`: stage, apply with the 30 s rollback countdown (the apply reloads
  nlbwmon, which writes its counts to disk first and deletes the periods beyond the number to keep when it starts), read the config
  back and compare it, then (when nlbwmon ran before the change) wait until procd shows nlbwmon running with a command line that
  matches the saved options and the same process in two looks 1.5 s apart (up to eight looks). A config that is not kept, a daemon
  that stopped, one that kept the old command line and one that keeps restarting each roll the change back and name the reason. When
  nlbwmon was not running before, only the config is checked.
- **States**: no nlbwmon (no config and no `nlbw`) is a note, not an error and not a form; a config that cannot be read although
  `nlbw` exists is an error note; a missing plugin removes the tab (the page falls back to Live); changes already staged in this
  session are shown with a "Discard them" button; the page does not poll over unsaved edits, a focused control or a save, and an
  unsaved edit survives a change of tab. The Settings tab also uses `service list`, `network.interface dump` and `system info`, which `flab-base.json` grants.

## The plugin
`flab.traffic` only reads the router. Its ACL fragment (`rpcd/acl.d/flab-traffic.json`) grants its six methods and `uci get` and
`changes` on `nlbwmon` under `read`, and the `uci` write methods on `nlbwmon` under `write`. Live throughput is not here: it is the
counters `flab.network` already reads.
- `status`: `conntrack`, `count`, `max`, `acct`, `nlbw`, `nlbwmon_running`, `offload`, `offload_hw`, `stations`
  (`{ ifname: { mac: [rx_bytes, tx_bytes] } }` with WED, else null).
- `connections` (`q`, `limit`, `sort`, `proto`, `scope`): streams `/proc/net/nf_conntrack`, analyzing at most 20000 lines and
  stopping after 3 s so a huge table does not hold up rpcd. `total`, `parsed`, `truncated` and `matched` say what was covered,
  `entries` are the first `limit` sorted matches, `names` the addresses they mention, `aggregates` the counts per protocol and
  state and the busiest sources and destinations over everything analyzed. An entry has `family`, `proto`, `state`, `timeout`
  (null when offloaded), `flags`, the original `src`, `dst`, `sport`, `dport` (`icmp` for ICMP), `nat` (only when translated) and
  `bytes` / `packets` as [original, reply] (absent without counters). Names come from DHCP leases and hosts, `/etc/ethers` and the
  neighbor tables, never from reverse DNS.
- `offload`: PPE and WED state, firewall4 offload settings, bridger, the conntrack offload counts and up to 200 bound PPE flows.
- `usage_periods`: `present`, `running`, the stored periods `nlbw -c list` printed (newest first), `current` and `today`.
- `usage` (`period`, `group`): `period` is `current` or a listed date; `group` one of `fam`, `mac`, `ip`, `mac,ip`, `layer7`,
  `ip,layer7`, `mac,layer7`. Replies with `columns`, `rows` (largest first, at most 3000, with `total_rows` and `truncated`),
  `totals`, `names` and `window`, or `{ ok: false, error }`.
- `nlbwmon_paths` (`dir`, `protocols`): what the paths in nlbwmon's settings are: existence, mount, filesystem and `kind`
  (`volatile`, `readonly`, `flash`, `storage`, `unknown`), the database files, and whether the protocol file is readable. A link's
  target is not returned. Only `stat`, `lsdir`, `realpath`, `open` and `/proc/mounts` are used, never a shell.
- **Validation**: every argument is checked before anything is built; a refused request returns `{ ok: false, error }`. `q`: at
  most 64 of letters, digits and `. : - _ /` and space; `limit` 1 to 2000 (default 300); `sort` `bytes`, `packets` or `timeout`;
  `scope` `all`, `internet` or `internal`. The programs the plugin runs are fixed strings, except the `nlbw -c json` command,
  whose group comes from the allow-list and whose period from nlbw's own list; a test reads the source and fails otherwise.
