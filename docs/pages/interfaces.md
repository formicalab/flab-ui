# Devices and Interfaces (route `#interfaces`)
The network as a **board**, built from the cable up, and the one place where the network configuration is edited. The `#bridges` route opens this page (`aliases` in `pages/index.js`). Three tabs beside the title: **Board** (below), [VLANs](#vlans-view) and [Connected devices](connected.md). Ports and radios are not edited here: their cards open the [Ethernet ports](network.md) and [Wi-Fi radios](radios.md) pages. Refreshed every 10 s.

A network device (port, Wi-Fi interface, bridge, VLAN device) carries frames; an interface puts a protocol and addresses on one device; a firewall zone groups interfaces. Click an interface, device or zone to see and change it; hover a card to see what it is connected to. `boardmodel.js` is the pure model, `board.js` draws it. Data: `flab.network` (status and `config`), netifd's interface dump, and `flab.radio` / `flab.mesh` (optional).

The board has one lane per layer, left to right:
1. **Ports and radios**: the front-panel Ethernet ports (link, speed, LAN/WAN position, device settings, hardware) and the radios, each a card holding its Wi-Fi and mesh interfaces as chips. A port or radio opens its own page. A configured wireless interface that is not running joins the interface of its `network` option, shown as down. A multi-link (MLO) interface has a chip in each radio it spans; the chips are one item, highlighted and connected together. The DSA conduit and swconfig pseudo ports appear only when something uses them.
2. **Devices**: bridges, VLAN devices (`eth1.1036`), and other `device` sections or devices an interface names that the router does not describe (kept and marked). The **Device** menu adds a bridge or VLAN device. An interface can also sit on a port directly.
3. **Interfaces**: one card per netifd interface: protocol, state, what it sits on or runs over (`tunlink`), addresses, gateway, DNS, routes and IPv6 prefixes. An interface without a protocol is flagged. The **Network** button opens the wizard.
4. **Zones and services** (read only): each firewall zone with its policies, NAT, forwardings, networks and their DHCPv4, DHCPv6 and RA settings; interfaces in no zone get a "No zone" card. Links go to the Firewall and DHCP pages.

A VLAN device on a bridge picks out only the frames with its tag, giving a second interface on the same wires (`lan` and `lan100`), so the board shows each as its own chain. Chains are ordered by their first front-panel port.

Curved **connectors** join connected cards. **Hovering** or opening a card highlights everything built on or under it and dims the rest. Below 1200 px the lanes stack and the connectors are off.

**Tools**: a **filter** box and **Problems only** over the board; **Detailed | Compact** and the **Network-wide settings** cogwheel in the command bar (the cogwheel only with an editable config). Filtering keeps matching chains whole; Compact hides hardware, routes, prefixes, protocol devices, zone networks and the live line. Where the router counts a device, the card shows its rate with a sparkline, link flaps and errors since the page was opened.

Cards that exist only in the form are marked **new**, removed ones **to be removed**, and the board follows the form as you type. **Stat cards**: interfaces up, ports linked, devices, tunnels and Wi-Fi. The findings banner lists down or pending interfaces, unused wireless interfaces, interfaces without a protocol and bridge findings (blocked STP port, topology change, down bridge, STP off with several linked ports).

**The drawer** (`core/drawer.js`): a click or Enter on an interface, device or zone card (or its gear / info button) opens it in a side panel; the board stays usable and another card replaces its content. Editing panels come from `panels.js`; a zone, and every item for a read-only login, gets a summary (`livepanel.js`). The panel survives polls and edits and closes when its card is gone. The page does not poll while an editable panel or the wizard is open, over unsaved edits or during a save.

**Bridge panel** (`bridgepanel.js`; also for bridges without a config section or only in the form): state badges and live rate, then topics (**Ports**, **Spanning tree**, **VLANs and MAC table**, **Multicast**, **Addressing and packets**; `bridgeTopics()` in `panelmodel.js`), each with badges, a **Running now** card and its options, with the rest under **Advanced options**. The ports picker shows each port's STP role, learned MACs, rate and flaps, and lists Wi-Fi and mesh members read only. The spanning-tree topic draws this bridge's position in the tree (the root cannot name the downstream bridge; only that bridge knows it). Learned MACs come from `/sys/class/net/<bridge>/brforward`, each port and MAC once (a MAC learned in several VLANs is listed there once per VLAN). With user-space spanning tree (`ustpd`, `stp_state` 2) the kernel records neither the root bridge nor the port roles, so the panel says that STP is on without claiming a role. The bridge and Wi-Fi member rates are marked as without hardware-offloaded traffic. A bridge without a device section has **Add settings**.

**Editing** (`editor.js`, `panels.js`, `panelmodel.js`, `panelparts.js`, `controls.js`, `wizard.js`, `wizardmodel.js`, `schema.js`, `model.js`, `checks.js`): the page edits `/etc/config/network` through `flab.network config` and rpcd's `uci`. Every panel
edits one shared draft; the bell lists the changes and Save applies them together.

**Words.** The panels use the OpenWrt documentation's words: a *network device* (a NIC or a switch port) and a *bridge device* carry frames; an *interface*
(a "logical network") holds the IP configuration and sits on one device; a *firewall zone* groups interfaces. A `device` section is optional when the layer 2
and layer 3 device is the same one, so a port with no device section is normal and an interface may sit on a port directly.

**Interface panel** (click an interface): the header, a **Running now** card (state, devices, addresses, prefixes, gateway, DNS; a
warning for the management network) and these topics:
1. **Connects through**: one choice per device the router or form has (bridges, ports, VLAN devices, the CPU link, `@interface` aliases), with who uses it and a
   warning for a bridge member port. "No device" and a configured device the router lacks ("not found") stay selectable.
2. **Protocol**: cards for Static address, DHCP client, DHCPv6 client, PPPoE and Unmanaged; each says what switching to it drops, and saving removes those options,
   so a stale static address is never requested by a DHCP client. An interface without a protocol gets a warning.
3. **Settings**: the protocol's essential options, then **Advanced options** with every other option in groups (with OpenWrt documentation hints, `schema.js`) and,
   read only, those the page has no control for.
4. **Used by**: the firewall zone, DHCP/RA services and interfaces that borrow the device or run over it. **Remove interface** (Undo until saved) is refused while
   another interface uses its device; the loopback interface cannot be removed.

Protocols the page does not edit (WireGuard, IPsec, modems, tunnels) get a read-only panel with a link to the owning page.

**Device panel**:
- **Bridge device**: the bridge panel above. Its ports picker lists every Ethernet port (not the DSA conduit or swconfig ports) and VLAN device; a port can be in one
  bridge only, so ticking it moves it. A device name can also be typed. Wi-Fi interfaces join through the wireless `network` option, not here.
- **VLAN device** (802.1Q and 802.1ad): base device, VLAN ID and type, MTU, MAC. The name follows `<base>.<id>` until typed.
- **Network device settings** (a `device` section without type) for devices that are no router port (port settings are on [Ethernet ports](network.md)). A device without a
  section offers **Add settings for this device**.
- Remove names the interfaces and VLAN devices on the device. Other device types (macvlan...) are read only.

**Network-wide settings** (the cogwheel): the `globals` section, saved with everything else: IPv6 ULA prefix (changing or removing it warns about renumbering),
packet steering, netifd log level and the VRF socket flags. The DHCP DUID and other options are read only. A router without the section gets one when something is
set; `flab.network config` returns it as `globals`.

**New network wizard** (`wizard.js`; the **Network** button): a drawer in three steps: where it connects (an existing device, a new VLAN device or a new bridge), how it
gets its address, and details and name (with suggested name and free private /24). Each step validates a copy of the draft. Device names over 14 characters including
prefixes warn (the kernel limit of 15 is an error). **Finish** only adds to the draft; the last page opens the new interface and lists what is not done: firewall zone,
DHCP/RA, Wi-Fi network and static routes. The page does not poll while the wizard is open.

The panels, board and wizard are built from Tabler components (no stylesheet of their own); the `nb-`, `np-`, `ne-` and `bl-` classes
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

The **VLANs** view (`interfaces/vlans.js`, from the `flab.network` status) holds the VLAN tables of the bridges and hardware switches: stat cards, then **one section per
bridge** that filters VLANs or has VLANs (VLANs against ports: tagged, untagged, PVID) and one per swconfig switch. A bridge's table is read with `bridge vlan show` when
available, else from the `bridge-vlan` sections (the card says which). A login that may change the network config sees **Edit VLANs**, and **Set up VLAN filtering** on a
bridge without a table.

The editor (`vlanpage.js`, `vlanedit.js`, `vlanmodel.js`) replaces the card with a matrix of drop-downs. It has its own draft apart from the board's; both stage
`/etc/config/network` and are listed together in the bell. It edits the **config**, read through `flab.network config` (never `uci get`, as the network config holds
secrets), and names any differences from the table the kernel runs. Saving applies with the 30 s countdown, reads the config back, requires netifd and the plugin to
answer, then confirms. The page does not poll while the editor is open; **Done** closes it once nothing is unsaved. ACL: `rpcd/acl.d/flab-vlan.json`
(see [Backend](../backend.md#acl-fragments)).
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
