# DHCP (route `#dhcp`)
Shows and edits odhcpd, the router's DHCPv6 and router advertisement (RA) server and, when it is the main server,
its DHCPv4 server too; it is configured in
`/etc/config/dhcp`. It refreshes every 10 s (the Pause and Refresh buttons are the page's) and reads through the ubus `dhcp` object (`ipv4leases`,
`ipv6leases`, `ipv6ra`), `network.interface dump` (which device belongs to which interface and its subnet),
`service list odhcpd` and `service list dnsmasq`, rpcd's `uci` object (the dhcp config) and `flab.network config` (the server DUID); it needs only the ACL fragment
`rpcd/acl.d/flab-dhcp.json`. Both current odhcpd (`interface.<name>` with `device` and `leases`/`prefixes`) and
legacy odhcpd (`device.<dev>` / `interfaces.<dev>`) ubus reply shapes are accepted and shown under their
logical interface (`lan`). The layout is stat cards and the notes on top, then Tabler's settings layout
(`core/sections.js`, prefix `dhcp`): the sections are listed on the left in three groups and the one picked is shown on the right (it stays picked
across refreshes). **Live:** the clients and the advertised prefixes. **Server:** the odhcpd daemon and the network boot entries. **Pools:** one section
per interface pool, with an *Add pool* button under the list. The daemon's few options are edited in its panel; a pool, a static lease and a boot entry are
edited in a **side panel** (`core/drawer.js`; files `dhcp/drawers.js` and `dhcp/itemdrawer.js`) that the **cogwheel** of the item opens, as on the DNS and
Dynamic DNS pages: the form works on a copy and validates as you type with the page's own rules (errors show after the first edit and block the *Add to the
changes* / *Update the changes* button, warnings always show); accepting puts the change into the pending changes in the bell, Cancel, Close or Escape
throws it away. The row of the item is highlighted while its panel is open, the review's *Show* buttons open the panel of the item concerned, and polling
pauses while a panel is open.
- **Who serves DHCPv4** is detected: odhcpd when `odhcpd.maindhcp` is on, otherwise dnsmasq when its procd service
  runs (the usual split of dnsmasq for IPv4 and an IPv6-only odhcpd). In the dnsmasq case odhcpd has no
  `ipv4leases`, so the page reads dnsmasq's lease file (the `leasefile` option of `config dnsmasq`, default
  `/tmp/dhcp.leases`, through rpcd's `file` object, which the ACL fragment limits to `/tmp/*.leases`) and parses its
  `expiry MAC address hostname client-id` lines. A lease gets its interface from the subnet it falls in, counts as
  static when a static lease has its MAC or address, and shows the time left (0 means it never expires; the time
  is counted with the browser's clock). The DHCPv4 leases stat card says "from dnsmasq"; a lease file that cannot
  be read is reported instead of being shown as no leases.
- **Stat cards**: whether odhcpd runs (and who serves DHCPv4), DHCPv4 leases (static and dynamic), DHCPv6 leases (with
  how many hold delegated prefixes), static leases (how many hold a lease now).
- **Daemon** (`config odhcpd`): main DHCPv4 server switch, log level, lease file, trigger script, hosts directory,
  and so on, and the **server DUID** (`dhcp_default_duid`), which odhcpd reads from the `globals` section of
  `/etc/config/network` (the only part of that config the page reads, through `flab.network config`, because the rest holds secrets and the ACL
  fragment does not let it `uci get` the network config; it grants only writing the `network` config for it). They are controls in the daemon's panel, whose header shows whether odhcpd runs, the main switch and the log level.
- **Pools** (`config dhcp`, one section per interface): the panel shows what the pool serves (device, subnet, DHCPv4 address range, the services and how many
  leases are on it now); its **Settings** cogwheel opens the side panel with every option, in six groups with their explanation: Services (DHCPv4, DHCPv6, RA, NDP),
  DHCPv4 pool and options, DHCPv6, Router advertisements, Neighbor discovery proxy and Other (including the
  encrypted DNS servers `dnr`, the network device `ifname` and its alias `networkid`): every option odhcpd reads,
  taken from its option tables (`src/config.c`) and its README, and nothing it no longer reads. The header shows the subnet and the
  address range the pool resolves to (start and limit are offsets in the interface's subnet). A section that holds an error carries a red dot in the list.
  - **Add pool** (under the list of sections) opens the side panel with a choice of the interfaces that have no pool and creates a `config dhcp` section named after
    the interface (with `option interface`), as a server for DHCPv4, DHCPv6 and RA with every other option at its default; only options that differ from the default are written.
    **Remove** marks a pool for removal (with Undo, and a warning that DHCP and RA stop on that
    interface); one added and not yet saved is simply dropped (*Discard*).
  - **Other options** a section holds that no table describes (options of other programs that read the same file,
    such as `dhcp_option` or `force`, and `dhcpv6_raw`) are listed read only at the bottom of the pool's panel, so
    nothing in the file is hidden.
- **Clients**: one list, one row per client, that joins the live leases to the static leases
  (`config host`) of the configuration. A row shows the name and below it the MAC address (or the DUID of a client
  known only from DHCPv6), the interface, the DHCPv4 address, the DHCPv6 addresses (IA_NA) and delegated prefixes
  (IA_PD, with how many `/64` subnets each contains), a state (*static* or *dynamic*, *no lease now* for a static lease
  that holds none, IA_NA/IA_PD badges, a warning for a hostname odhcpd could not use) and the time left. A lease
  belongs to a static lease when it has one of its MACs or its address (DHCPv4), or one of its DUIDs or a MAC that
  matches (DHCPv6); the DHCPv6 lease of a client is joined to its DHCPv4 lease through the MAC embedded in a
  link-layer DUID, a matching DHCPv4 DUID or the hostname, so a client with both is one row. Rows are sorted by
  interface and address; new static leases come first. One filter (text, interface, and type: all, static, dynamic
  or static with no lease now) sits above the list, so it is next to what it filters, and it keeps its focus while
  the list redraws.
  - **Make static** (dynamic clients) opens the side panel of a new static lease with the client's name, DHCPv4 address and MAC
    (or its DUID when no MAC is known); once accepted the client stays one row, now marked *new*.
  - **Static leases**: the cogwheel of a row opens the side panel with a labelled, explained box for every option odhcpd reads
    in a `host` section: name, IPv4 address (or `ignore`), MAC address(es), DUID(s) (`DUID` or `DUID%IAID`), IPv6
    host ID and lease time. A static lease with only a name and a MAC keeps the address dynamic. *Add static lease* opens an
    empty form that cannot be accepted until something is typed; the x button marks a saved lease for removal (with Undo) or
    drops it when it is new. New sections get their names from uci, so a saved static lease is recognized by its content.
- **Advertised prefixes** (*Router advertisements*): the IPv6 prefixes announced in router advertisements, with a
  stale one flagged.
- **Network boot (PXE)** (`config boot6`): one row each with the boot file address (`tftp://[fd11::1]/pxe.efi`)
  and the optional architecture code (7 is EFI x64; an entry without one is the default), edited in the side panel by its cogwheel. Added, removed and
  verified like the static leases. Two entries for the same architecture warn.
- **Validation**: field checks come from `core/fields.js`; on top of them an address or MAC used by two static leases
  (both rows are marked), the router's own address and a pool that starts beyond its subnet are errors. Warnings
  (they do not block Save): an address outside every served subnet, a pool longer than its subnet, DHCPv4 on an
  interface with no IPv4 address, odhcpd no longer the main DHCPv4 server, a removed pool, advertisement intervals out of
  proportion, the RA flag `none` combined with others, and `managed-config` with DHCPv6 disabled. Every
  static lease needs a MAC or a DUID and every boot entry an address. A value already invalid in the router's file is reported the same way and
  blocks Save until fixed.
- **Not offered**: the pool's `interface` (it binds the pool to its interface and is shown in the header).
- **Against the OpenWrt documentation**: the page edits what odhcpd reads (its `config.c` and the
  [odhcpd techref](https://openwrt.org/docs/techref/odhcpd)), and the defaults it shows are odhcpd's own (log level 4,
  router lifetime three times the longest advertisement interval, smallest delegated prefix `/62`). Options that the
  [DHCP and DNS configuration](https://openwrt.org/docs/guide-user/base-system/dhcp) page lists for dnsmasq only are
  not odhcpd's and have no control here: `dhcp_option`, `force`, `ignore`, `tag`, `instance` and the like in pools;
  `enable`, `dns`, `broadcast`, `match_tag` in static leases; the `dnsmasq`, `boot`, `domain`, `mac`, `vendorclass`,
  `userclass`, `ipset` and `relay` sections. They are kept untouched when present (pools list them read only).
  Options that older documentation lists for odhcpd but that current odhcpd no longer reads (`legacy`,
  `preferred_lifetime`, `ra_management`, `ra_useleasetime`, `ndproxy_static`) are not offered either.
- Saving uses the same flow and review banner as System settings (see
  [Configuration changes](../architecture.md#configuration-changes)); a change that includes the DUID stages both configs in one
  apply and the check after the save reads both back, so a change the router did not keep in either is rolled
  back. A pool or daemon change reloads odhcpd, which does not drop
  existing leases. A daemon that is not running is reported, and the configuration stays editable.
