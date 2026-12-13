# Devices and Interfaces (route `#interfaces`)
The network as a **board**: how it is built, from the cable up, on one screen, and the one place where the network configuration is edited. The bridges are part of it (the
`#bridges` route opens this page: `aliases` in `pages/index.js`). The page has three views, chosen with the **Board | VLANs | Connected devices** drop-down beside the page title: the board (this document), the [VLANs](#vlans-view) of the bridges and switches, and the [Connected devices](connected.md) (Wi-Fi clients and Ethernet devices). The ports and the radios are not edited here: their cards open the [Ethernet ports](network.md) and the [Wi-Fi radios](radios.md) pages, which read and change that hardware (the route `#network` is the Ethernet ports page again). The board is refreshed every 10 s. **How to read the board:** a network device (a port, a Wi-Fi interface, a bridge or a VLAN device) carries frames; an interface puts a protocol and addresses on one device; a firewall zone groups interfaces. Click an interface, a device or a zone to see and change it; a port or a radio opens the page of that hardware; hover a card to see what it is connected to. (The page itself carries only a one-line caption with this.) `boardmodel.js` is the pure model, `board.js` draws it. Data: `flab.network` (status and,
for editing, `config`), netifd's interface dump, `flab.radio` and `flab.mesh` (both optional: without them the page shows the wired layers, and a bridge shows no mesh peers).
OpenWrt builds a network in layers, and the board has one lane for each, left to right:
1. **Ports and radios** (physical): the front-panel Ethernet ports (the Ethernet icon, green with a link, speed, LAN or WAN position, a mark when the port has device settings, and its hardware, one line each: PHY, switch port or SoC MAC, optical module), and the radios, each a container card (the Wi-Fi icon, green when it is up, band, PHY, state and hardware) that holds its Wi-Fi and mesh
   interfaces as chips (SSID or mesh ID, mode; a chip links to the Wi-Fi radios page, where the interface is configured; hovering a chip or the radio highlights the radio and the chains of its interfaces). A click on a port opens the Ethernet ports page and a click on a radio the Wi-Fi radios page (no drawer). A configured wireless interface that is not running has no name
   yet, so it joins the interface named in its `network` option, shown as down. The DSA conduit and the pseudo ports of a swconfig switch are shown only when something is attached
   to them. A radio without an interface says so inside its card.
2. **Devices**: bridges (port count, STP, VLAN filtering) and VLAN devices (`eth1.1036`, VLAN ID and base device), then other `device` sections and devices an interface names that
   the router does not describe (kept, marked, never dropped). The **Device** menu adds a bridge or a VLAN device (the settings of a port are on the Ethernet ports page). A bridge or VLAN device is optional:
   an interface can sit on a port directly.
3. **Interfaces**: one card per netifd interface: name, protocol badge, state, what it sits on ("on br-lan", "on the PPPoE session of wan", "runs over wan"), its
   protocol device (`pppoe-wan`, `wg0`, `xfrm0`; "shared" when another interface owns it, as `wan6` on the PPPoE session of `wan`), addresses, gateway and DNS servers, and then, all shown (the compact density leaves them out), the non-default routes netifd installed for it (`on link` when the next hop is unspecified) and the IPv6 prefixes assigned to it or received on it. A tunnel runs over another interface
   (`tunlink`, read from UCI, e.g. IPsec XFRM interfaces over `wan`). An interface section without a protocol is flagged: netifd ignores its settings and its device stays down.
   The **Network** button opens the wizard.
4. **Zones and services** (read only): one card per firewall zone with its policies in words, NAT, the zones it may forward to, its networks and the DHCPv4 pool, DHCPv6 and
   router-advertisement mode of each (from `flab.network`: UCI firewall and dhcp); interfaces in no zone get a "No zone" card. The links go to the Firewall and DHCP pages.

A bridge hands its untagged frames to the interface bound to it, while an 802.1q VLAN device on that bridge picks out only the frames carrying its tag and gives a second, separate
interface on the same wires (a `lan` and a `lan100` on one bridge); the board shows each of them as its own chain. The lanes are ordered by the first front-panel port each chain
uses; chains with no port come last.

Curved **connectors** join the connected cards (port or Wi-Fi to bridge, bridge to VLAN device, device to interface, an interface to the interface that rides on its protocol device
or whose tunnel runs over it, interface to zone). They are drawn after layout and again whenever the board changes size. **Hovering** a card (or opening it) highlights everything
it is connected to, the cards it is built on and the cards built on it, and dims the rest; this works without the connectors too. Everything wraps (addresses break after a colon and,
last, anywhere); cards never overflow their lane or overlap. Below the extra-large breakpoint (a window under 1200 px) the lanes stack and the connectors are off (the highlighting stays).

**Tools** (`boardTools` and `boardControls` in `index.js`, `setView` in `board.js`): the **filter** box and **Problems only** sit at the right of the one-line caption over the board; the **Detailed | Compact** density is a drop-down and **Network-wide settings** a cogwheel button (icon `gear`) at the right of the command bar, both only on the board view (the cogwheel only where the router offers the editable config). A filter text (matched against everything a
card shows: names, addresses, zones, hardware) or "Problems only" (an interface or device that is down or has no protocol, a radio or wireless interface that is enabled but not up) shows the cards that match and the cards connected to them,
so a chain stays whole, hides the others (and the connectors that touch them) and says so when nothing matches; Compact leaves out the hardware lines, the routes and prefixes of an interface, the protocol devices, the networks of a zone and the live line. The choices
survive the redraw of every poll; the page does not poll while the filter box has the focus. **Live line**: a port, a bridge or VLAN device and an interface whose device the router counts shows its rate in each direction with a small trend
(Tabler's sparkline) and a mark for the link changes (`+2 flaps`) and errors seen since the page was opened (the rate tracker of `network/util.js`, shared with the Ethernet ports page; nothing until two samples exist).

Cards that exist only in the form carry a **new** badge (dashed border), cards the form removes **to be removed**; the board follows the form as it is edited (a typed name, a chosen
device, a ticked port moves the cards and connectors at once). **Stat cards**, five in one row: interfaces up (of all configured), ports linked (of the Ethernet ports shown), devices (bridges, VLAN devices and protocol devices, with the three counts), tunnels, and Wi-Fi (radios up, wireless interfaces). The findings
banner lists down or pending interfaces, wireless interfaces no interface uses (an unattached wireless interface), interfaces without a protocol and the bridge findings (a blocked
alternate STP port, a topology change, a down bridge, STP off with several linked ports).

**The drawer** (`core/drawer.js`, styled in `css/app.css`: Bootstrap's offcanvas markup without its JavaScript). A click (or Enter) on an interface, device or zone card opens it in a
side panel on the right, and so does the button at the end of the card's header (the gear, titled "Settings of <name>", where the login can edit; the info icon, "Details of <name>", for a zone and for a read-only login): about 34 rem wide, full height, a sticky header and footer, a scrolling body, closed by Escape, its close button or leaving the page. It is not modal: on wide
screens the page makes room for it, the board stays visible and the chain of the open card stays highlighted; clicking another card shows that card in the same drawer. The editing
panels come from `panels.js` (an interface, a device, the network-wide settings); a zone, and any item when the login or router cannot edit, gets a read-only summary of what the router
reports (`livepanel.js`). The open card survives the redraw of every poll and of every edit (the panel is rebuilt from the draft and keeps its scroll position and the focused control); it
closes by itself when its card is gone (saved away, discarded). The page does not poll while a panel for an editable item is open, over unsaved edits, while a wizard is open or during a save.

**Bridge panel** (`bridgepanel.js`, `bridgeBody(ctx, …)`, from the `flab.network` status and the optional `flab.mesh` status; shown for a bridge the router runs, also one the
configuration does not know, and for a bridge that is only in the form). Under a row of badges (up or down, STP root or not, VLAN filtering, topology change) and the live rate, the bridge is
a column of **topics**, each under a heading of its own (an icon, the name and a legend, as the Firewall page's drawer does it), holding what the bridge is doing and the options that configure it, together: **Ports**, **Spanning tree**, **VLANs and MAC table**,
**Multicast** and **Addressing and packets** (`bridgeTopics()` in `panelmodel.js` sorts every option of the schema into one of them, exactly once; one no topic names goes with the last).
The heading of a topic says in a badge or two how it is now (`5 ports`, `6 of 8 linked`, `root`, `IGMP snooping off`, `MTU 1500`); the body has a line in plain words, a **Running now**
card with the facts the router reports, a **Configuration** block with the options that matter and, under them, a plain **Advanced options** block (how many hold a value) with the rest. Nothing is folded. The ports picker (`controls.js` `portsPicker`) shows under each port its live line: STP state and role, cost,
learned MACs, rate and link flaps; the members that join through a Wi-Fi network (Wi-Fi interfaces, mesh points, with SSID or mesh ID and number of peers) are listed under it, read only, with a link to
the Wi-Fi radios page. The Spanning tree topic draws the position in the tree (`stpDiagram`): the same shape on both sides of a mesh link: a bridge
that is not the root draws the root bridge (its ID), the link (root port, path cost) with the mesh peer on it, and itself; the root draws itself, the link (port, path cost) with the mesh peers
that reach it, and "downstream bridge, reached over the mesh". The root cannot show the downstream bridge's ID because only that bridge knows it (the kernel reports the root ID and root port
on a non-root bridge only). Learned MACs per port come from the kernel's binary forwarding table (`/sys/class/net/<bridge>/brforward`, 16 bytes per entry; the port number is the low byte at
offset 6 plus the high byte at offset 12), because the `bridge` utility is not installed. A bridge with no device section shows the same topics without controls, above them the **Add settings** button.
`bridgeLive(net, mesh, name)` (`bridgelive.js`) builds the same live facts as one read-only block for the summary of a login that cannot edit.

**Editing** (`editor.js`, `panels.js`, `panelmodel.js`, `panelparts.js`, `controls.js`, `wizard.js`, `wizardmodel.js`, `schema.js`, `model.js`, `checks.js`): the page edits `/etc/config/network` through `flab.network config` and rpcd's `uci`. Every panel
edits the one shared draft; the review banner in the command bar lists the changes and Save applies them together.

**Words.** The panels use the OpenWrt documentation's words: a *network device* (a NIC or a switch port) and a *bridge device* carry frames; an *interface*
(a "logical network") holds the IP configuration and sits on one device; a *firewall zone* groups interfaces. A `device` section is optional when the layer 2
and layer 3 device is the same one, so a port with no device section is normal and an interface may sit on a port directly.

**Interface panel** (`interfacePanel`; click an interface). Header: the name and `Interface · <protocol>`. Below it, for an interface netifd runs: its
state, the device it runs on now (and the device its protocol creates, `pppoe-wan`), addresses, prefixes, gateway and DNS, as a **Running now** card (and, for the management network, a warning:
`managementNote` in `model.js`). The rest is a column of topics under headings (`topicItem`, `topicFold` in `panelparts.js`), each with badges saying how it is now: the device, the protocol, the addresses, the zone and the
services. Topics:
1. **Connects through**: the device chooser, one radio per device the router (or the form) has: bridges, ports, VLAN devices, the CPU link, and `@interface`
   aliases (borrow another interface's device), each with one line saying what it is, which interfaces already use it, and a warning for a port that is a bridge member.
   "No device" is a choice too. A device the config names but the router lacks stays selectable as "not found".
2. **Protocol**: protocol cards (Static address, DHCP client, DHCPv6 client, PPPoE, Unmanaged) with what each is for and what it asks for. The current one is
   selected; every other card says what a switch to it drops (`Switching drops: IPv4 addresses, IPv4 netmask`); after the switch the panel says what saving removes
   from the file, so a stale static address is never requested by a DHCP client. An interface with no protocol gets a warning (netifd ignores it and its device stays down);
   protocol `none` is described as "device up without IP configuration".
3. **Settings**: only the protocol's essential options (static: addresses, gateway, DNS servers; DHCP: use the provider's DNS and default route; DHCPv6: request
   address and prefix; PPPoE: username and the write-only password; none: nothing), then a plain **Advanced options** block (`advancedSection()` in `panelparts.js`, no fold) holding every other option of the protocol in groups (its heading says how many hold a value), and the options the page has no control for, read only. The groups are Interface (device, boot, disabled, IPv6, MTU, MAC address, force link),
   IPv4 address (addresses with prefix or netmask, gateway, broadcast), IPv6 address and prefixes (static address and gateway, `ip6assign`, `ip6hint`, `ip6class`, `ip6ifaceid`, `delegate`),
   PPPoE login (access concentrator, service, AC MAC, Host-Uniq, keepalive, inactivity timeout, extra pppd options), DHCP client options (broadcast flag, host name, client id, vendor class,
   options to send and request, classless routes, release), DHCPv6 client options (address and prefix request, client id, request options, release, forced prefix, SLAAC, source filter),
   DNS and default route (servers, search domains, metric) and routing tables; every option has a hint from the OpenWrt documentation (`schema.js`; `panelmodel.js` only marks which options are essential).
4. **Used by**: the firewall zone (with its policy) and the DHCP/RA services of the interface, links to the Firewall, DHCP and Routing pages, and the interfaces that
   borrow its device or run over it. Footer: **Remove interface** (**Discard interface** for one that is not saved), with a note naming the interfaces that borrow
   its device (the model refuses the save until they are rebound or removed). A removed interface shows "removed when you save" and Undo. The loopback interface
   cannot be removed.

Interfaces whose protocol this page does not edit (WireGuard, IPsec, modems, tunnels) get a read-only panel: the protocol in words, its state, the options as they are
in the file (secrets as "hidden (a secret)"), a button to the owning page (WireGuard, IPsec) and the "Used by" section; they cannot be removed here.

**Device panel** (`devicePanel`; the argument is a section of the draft or a device name):
- **Bridge device**: the bridge panel (see above): the live facts and the options of each topic together, then what uses it (interfaces, VLAN devices on it, Wi-Fi interfaces). A new bridge is named in the panel. The ports picker is a grid of check
  boxes: every Ethernet port the router has (not the DSA conduit, and not the ports of a swconfig switch, which are not devices; their VLAN devices are), VLAN devices (also ones added in
  the same form, but not one that sits on the bridge itself), the link state, and which bridge a port is in now. A port can be in one bridge only: ticking a port that another bridge of the
  form holds moves it (the review lists both bridges). A device name can be typed to add one the grid does not list (it must exist on the router, or be a port the config already names).
  Wi-Fi interfaces are not ports here: they join through the wireless `network` option, and the panel says so. Options, by topic, with a hint each: ports ("keep the
  bridge without ports"); spanning tree (STP, priority; more: forward delay, hello time, max age); VLANs and MAC table (VLAN filtering, MAC aging); multicast (IGMP snooping, querier; more: the intervals, hash size, robustness); addressing and packets
  (MAC address, MTU; more: IPv6 MTU, transmit queue, IPv6, promiscuous mode, ARP options, IGMP/MLD version, multicast to unicast, port isolation, DAD transmits).
- **VLAN device** (802.1Q and 802.1ad): the tag section (base device chooser, VLAN ID, the type for a new one), MTU and MAC, Advanced. While the name was not typed it follows `<base>.<id>`.
- **Network device settings** (a `device` section with no type): only for a device that is no port the router reports (a port's own settings are edited on the [Ethernet ports](network.md) page): the settings as on that page, and what uses the device.
  A device or bridge the config has no section for shows its live facts and offers **Add settings for this device**.
- Footer: Remove (bridge, VLAN device, or the settings), with a note naming the interfaces and VLAN devices that run on the device. Options the page has no control for are listed read only and
  kept; device sections of other types (macvlan, ...) are read only.

**Network-wide settings** (`globalsPanel`; the cogwheel of the command bar, titled **Network-wide settings**): the options of the `globals` section of `/etc/config/network`,
edited through the same draft and the same save as everything else. Editable: **IPv6 ULA prefix** (`ula_prefix`: `auto`, or an IPv6 /48 inside `fd00::/8`;
changing it warns that the local IPv6 addresses of every interface with a delegated prefix length are renumbered, removing it warns that local IPv6 then depends on the
provider's prefix), **packet steering** (`packet_steering`: disabled, enabled, enabled for all CPUs), **netifd log level** (`netifd_loglevel`: critical, warning, notice,
info, debug), and the two VRF socket flags (`tcp_l3mdev`, `udp_l3mdev`). Shown read only: the default DHCP DUID (`dhcp_default_duid`, generated at first boot; a mistake could
cost the provider's lease) and any other option of the section. An empty option is deleted from the file; a router with no `globals` section gets one when something is set.
`flab.network config` returns the section as `globals` (`{ section, anonymous, values, secrets }`, none of its options is a secret) and `null` when there is none; the
`other` counts do not include it. A plugin without the `globals` key gets a description of the options and no controls.

**New network wizard** (`wizard.js`, `wizardmodel.js`; `openWizard(ctx, onDone, onOpen)`; the **Network** button of the Interfaces lane): a side drawer (the shared one, so it replaces an open panel) in three steps. 1 *Where does it connect?* an existing device that has
no interface yet (ports that are bridge members come last and are never the default) or the device of another interface, a new VLAN device (base device, ID, name; the ID and name are suggested) or a new bridge (name and ports). 2 *How
does it get its address?* the protocol cards. 3 *Details and name*: the interface name (a free one is suggested from the device), for a static network the address
with a prefix length (a free private /24 that overlaps no interface, tunnel address or route is suggested, with a button to restore it) and an optional gateway, for PPPoE the
username and the masked password. Every step shows what the draft would hold: the model's own validation (`problems()`) runs on a copy and its new errors and warnings are
listed (a taken name, a bad or clashing address, a gateway outside the subnet, a VLAN that exists, a PPPoE name that makes the device name too long; "Next" and "Finish" are
disabled while there is an error). The documentation limits a device name to 14 characters including prefixes (`pppoe-`, `br-`, the `.VLAN` suffix); suggestions respect
it and a name beyond it is a warning (the model itself enforces the kernel's 15). **Finish** adds the bridge or VLAN device and the interface to the draft through the
model functions the panels use; nothing is saved, and the drawer stays on a last page with an **Open <name>** button that shows the new interface's panel in the same drawer (`onDone` tells the page, `onOpen` is that button). The last page lists what the flow does not do, with links: no firewall zone (Firewall page), no DHCP server or
router advertisements (DHCP page), no Wi-Fi network (Wi-Fi radios page), no static routes (Routing page). Escape or a click on another card closes the wizard. While a wizard is open the page does not poll (`wizardOpen()` in the page's
`isPaused`), because the wizard adds to the draft it was opened on; the page's context offers `current()` so the wizard always writes to the latest one.

The controls of one option, the name box, the ports picker, the list of options without a control and the state badge are shared by the panels and the wizard (`controls.js`);
the page has no stylesheet of its own: the board, the panels and the wizard are built from Tabler components and utility classes (the lanes are grid columns, the cards are Tabler cards, the device and
port pickers are select groups, the facts are description lists, the wizard steps are Tabler steps, the Device menu is a dropdown) and everything wraps with `text-break`. The `nb-`, `np-`, `ne-` and `bl-` classes
that remain are hooks for the tests (`ne-form` is also what the pages' polling looks for: a form is open). There are no folds in the panels.

**Rules and saving**, for all the panels and the wizard:
- **The review points at what it is about.** A change or an error of the review (the bell) has a **Show** button that opens the interface, device or the network-wide settings it names in the drawer (`jump` of the editor spec, `core/editpage.js`; keys `if:`, `dev:`, `gl:`).
- **Validation** (errors block Save): IPv4/IPv6 addresses and prefixes, netmasks, MTU ranges, a static address without prefix and without netmask, a gateway outside the
  interface's subnet or equal to its address, two interfaces on the same subnet or with the same address (an overlap is a warning; a disabled interface does not count),
  a device that does not exist (only a warning for one the interface already had), an alias to a missing interface, DHCP and PPPoE option formats, interface and device names (including the
  `pppoe-<name>` length), a VLAN ID, the same VLAN twice, removing a device or interface that another one uses; for a bridge also device names (letters, digits, `_ . : -`, 15 characters, not taken), ports that do not exist or are bridges or listed twice, a port in two bridges, numbers and ranges from the documentation, the query response interval below the query interval. Warnings: no username or password for PPPoE, an MTU above 1492 for
  PPPoE or below 1280 with IPv6, a delegated prefix longer than /64, two interfaces with a default route of the same metric, an interface on a port that is a bridge member; for a bridge a bridge without ports, a forward delay below the 802.1D minimum with STP, the same MAC on two devices, ports the config names that the router lacks.
- **The password is write-only.** The plugin never returns it (nor any other option whose name says it is a secret: a SIM PIN, a modem password, a WireGuard key); the box starts empty and says that one is stored; empty keeps it; the review shows "new value (hidden)".
- **Dangerous changes.** The management network is the interface called `lan` and every interface in a firewall zone that accepts input without NAT; its bridge is the device it runs on.
  Changing its protocol, device, address, netmask, MTU, MAC address, gateway, disabling it, removing it, removing a port from its bridge, switching VLAN filtering and
  removing any interface are listed as warnings in the review banner and, before the change is applied, in a confirmation that says so (and names the address
  the browser is connected at when it is one being changed). Cancel applies nothing.
- **Saving** goes through `applyChange()` like the other editing pages with a **90 second** rollback countdown (set for these calls only through the editor's
  `timeoutS`, which the review banner repeats) and a 4 second settling time (`settleMs`). The check reads the config back through the plugin and netifd's interface dump, retrying for about 10 seconds
  while the network reloads (a failed read during a reload is not yet a failed save), and requires every field of every kept section to read back, new sections to exist, removed ones to be gone, and
  every static interface that was up and is enabled in the form to be up again; otherwise the change is rolled back at once and the message says which interface did not come up.
  Staged leftovers are shown with a "Discard this page's staged changes" button. Unsaved edits survive leaving the page and coming back, and one Save applies them together. A login that may not write, or a router whose plugin lacks `config`, gets the board with a read-only summary in the drawer instead of the editing panels.
- **ACL**: `rpcd/acl.d/flab-network.json` grants `flab.network` `status` and `config` and `uci` `changes` (read), `cable_test` and the `uci`
  write methods (write), and `uci` read and write on the `network` config. It does not grant `uci get`: the pages read the network
  config through `flab.network config` only, so a PPPoE password or a WireGuard key can never reach the browser.

## VLANs view

The **VLANs** view (`interfaces/vlans.js`, read from the same `flab.network` status as the ports page) holds the VLAN tables of the bridges and of the hardware switches, moved here from the Ethernet ports page because they are bridge and switch configuration, not port hardware. It has stat cards (bridges that filter VLANs, VLANs in the tables, VLAN devices) and Tabler's settings layout (`createSections`): **one section per bridge** that filters VLANs or has VLANs (a matrix of VLANs against ports: tagged, untagged and the
PVID) and one per swconfig switch (its VLAN groups), listed at the left under **Bridges** and **Switches**, the one picked shown at the right (a red dot marks a section that holds an error while editing). A bridge's table is read with `bridge vlan show` when iproute2's `bridge` is installed and otherwise built from the `bridge-vlan` sections of
the network config (the card says which). It has its own editor and its own draft, apart from the board's: both stage `/etc/config/network`, and their pending edits are listed together in the bell. A login that may change the
network config sees an **Edit VLANs** button (cogwheel) in the header of each section's card, and a bridge that has Ethernet ports but no VLAN table gets a section with a **Set up VLAN filtering** button; a login that may not sees neither.

The editor (`vlanpage.js`, `vlanedit.js`, `vlanmodel.js`; the sections are `vlans.js`): **Edit VLANs** opens the editable card in place of the read-only
one in the same section, one matrix per bridge and per swconfig switch, each cell a drop-down (the sections are then those of the editor: every bridge with Ethernet ports or VLANs). It edits the network **config**, not the live
table: when the table the kernel runs (`bridge vlan show`) differs from the config the card says so and names the differences,
and the read-only card keeps saying where its table was read. The config is read only while the editor is open, through `flab.network config` (the `device` sections and `sections`: `bridge-vlan`, `switch`,
`switch_vlan`, `switch_port`), because the whole network config holds secrets (PPPoE passwords, WireGuard keys) that the plugin leaves out and the
page's ACL does not let it `uci get`; the plugin reads the committed config, so edits staged earlier in the session are not in it (the editor does not save over them); the page does not poll while the
editor is open (Refresh reloads). The changes use the same flow as the other editing pages: the bell of the top row lists what
changes from what to what, nothing is written until **Save and apply**, then the change is staged, applied with the rollback
countdown (the default 30 seconds), the config is read back through the plugin and netifd's interface list (and the plugin) must still answer, and only then is it
confirmed; a router that kept something else, or that cannot be reached, gets the old configuration back and the edits stay
in the form. Changes staged earlier in the session are shown with a "Discard them" button. **Done** (in each card's header) closes the editor (disabled
while edits are unsaved; Discard edits in the bell drops them). Its ACL fragment is `rpcd/acl.d/flab-vlan.json`
(see [Backend](../backend.md#backend-rpcd-plugins): `flab.network config`, `uci changes` and the write methods on `network`, no `uci get`); the editor adds no plugin.
- *Bridges* (DSA and VLAN-filtering bridges): one row per VLAN (`config bridge-vlan`: `option device`, `option vlan`,
  `list ports 'lan1:t'` / `'lan2:u*'`, `option local`), one column per port of the bridge (the ports of the bridge's `config
  device` section, else its Ethernet members), and a **Router** column (`local`: the router itself is a member and can have an
  address on the VLAN). A cell is not a member, tagged (`t`), untagged (`u`), untagged + PVID (`u*`) or, if the config has it,
  tagged + PVID (`t*`). An entry the edit does not touch keeps its spelling and place in the list; a VLAN is added with its id
  (1 to 4094), removed with its x button (its section is deleted), and its id cannot be edited (remove and add instead). A
  separate checkbox **VLAN filtering** sets `option vlan_filtering` on the bridge's device section (a bridge defined in an
  interface section instead has no such section, and the page says it cannot switch it); it is its own line in the review.
  Errors (block Save): an id that is not 1 to 4094, a VLAN twice, two PVIDs on one port, a port that is not a member of the
  bridge put into a VLAN. Warnings (do not block): VLAN filtering off while the table is edited (the table has no effect
  until the bridge filters), turning filtering on or off (the whole table takes effect at once; ports in no VLAN carry
  nothing), a VLAN device on the bridge (`br-lan.100`) that the table does not cover once the bridge filters, a port untagged
  in several VLANs or untagged with no PVID anywhere (what happens to its untagged frames depends on the netifd version), a
  member port in no VLAN, a VLAN with no member. **Lockout warnings** come from netifd's interface list: the interfaces that are
  up and have an address on the bridge's untagged VLAN or on `<bridge>.<vid>` are known, and removing such a VLAN, the router
  leaving it, or a port leaving or retagging it is warned about with the interface and address; the interface whose address
  is the one the page was opened with is called out ("You are connected through this address"). Only a bridge that filters (or
  is switched to filter) is checked for this, since the table is not in force otherwise.
- *swconfig switches*: one row per `config switch_vlan` (`option device`, `option vlan` = the group number, `option vid` when
  it differs, `option ports '0t 1 2 3'`), one column per user port and one for the CPU port (a new group starts with the CPU
  port tagged and the lowest free group number); a cell is not a member, tagged (`3t`) or untagged (`3`). A checkbox sets
  `option enable_vlan` on the switch's `config switch` section. `switch_port` sections (the PVID of a port) are shown in a note
  and left as they are. Errors: an id or group number that is invalid or twice, a port untagged in more than one group (the
  documentation: an untagged port can only be in one VLAN). Warnings: VLANs off, turning them on or off, a port in no group,
  the CPU port in no group, or leaving the group that carries an interface of the router. **This is covered by a mock only**:
  this repository's router has no swconfig switch, so the swconfig editing has never run against a real one.
- *What it does not do*: ranges of VLAN ids, `alias`, `local_pvid` and the multicast options of a `bridge-vlan` section (left as
  they are), ports of wireless interfaces, a bridge defined by an `interface` section.
