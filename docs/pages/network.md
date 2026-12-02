# Ethernet ports (route `#network`)
The Ethernet ports as hardware, to read and to change: a page of its own (`network/index.js`), refreshed every 3 s so the rates are sharp. The physical ports only; the bridges and the layered device/interface view are on the [Devices and Interfaces](interfaces.md) board, whose port cards open this page. A port's own settings (the `device` section of `/etc/config/network` that names it: MTU, MAC address, link speed, flow control and the rest) are edited in a side panel that the cogwheel of its row opens (a click on the row does too; below), through the editor the board shares (`interfaces/editor.js`), so an edit made here is still pending on the board and one Save applies both. The Pause and Refresh buttons are the page's, and the pending edits of the settings editor are in the bell of the top row (Discard edits, Save and apply); their errors and the outcome of a save are in the command bar. The backend (`flab.network`) classifies whatever netifd reports (`devtype` dsa/ethernet = port, bridge,vlan), so another board or a new bridge shows up on the next poll. `shared.js` holds the loader (`loadWired`) that the Ethernet ports, Devices and Interfaces and Traffic pages share. On a screen narrower than the table, the table scrolls sideways and its last column (the cable test and the cogwheel) stays in view (`position-sticky end-0`). The browser test is the region *Ethernet ports page* of `tests/network/live.mjs`.

- **Stat cards and findings banner**: ports linked, live throughput of the external ports, errors and drops (the
  totals since boot) and the link speeds (the fastest linked speed and how many ports run at each): only totals no row shows. The switch is described by the line above the table and the link changes by
  each row and the banner, so neither has a card. Like the [Wi-Fi radios](radios.md) page, the page shows each device's live
  state and keeps everything configured in the **settings** side panel of the port, so nothing is shown twice. The banner appears only when something changed or needs attention:
  a downshifted link (negotiated speed below what both ends support), link flaps and new errors since the browser page was loaded,
  an optical module alarm or a CPU link above 90% used. There is no "all healthy" banner: old error counters do not
  trigger a finding, so such a message would contradict the errors card and the rows.
- **Ports** (`ports.js`): one table with a row per port, and nothing else. There is deliberately no wiring diagram and no
  tile grid: how a SoC, its MACs, a switch chip and the PHYs are connected differs from board to board and cannot be drawn
  correctly for all of them, and a tile per port would repeat what the table already says, so the page shows only what each
  port reports. Rows follow the order `/etc/board.json` lists its ports (usually the order on the case) with each switch's
  ports kept together; the SoC MAC that only feeds a switch (its conduit) comes last, labeled "CPU link". Each row has:
  - **Port**: a jack icon tinted by link state (green up, amber when downshifted, flapping, erroring since the page was
    opened or an optical alarm, gray without link: an unplugged port is normal, not red), the name, the LAN/WAN role from the
    board, an SFP tag for a port with an optical module, and the MAC (always shown). Every front-panel port has a **cogwheel** button (blue when the config holds a device section for the port, filled while its panel is open; a click anywhere else on the row opens the panel too) that opens the side panel (`core/drawer.js`; Back or Escape closes it). The panel holds the port's device settings (`portSettings` in `interfaces/panels.js`, the same controls as the board's panels), headed "Device section" (or "Defaults" for a port without one): link speed, duplex, auto-negotiation, pause, EEE, MTU, MAC and the advanced options of the port's device section, and a button that resets the port to its defaults by deleting the section (**Reset to defaults**, or **Drop the new settings** for a section not saved yet; a note above it says what it does); a port without a section (which is normal) shows the same form with the defaults, and the first change adds the section: there is no separate step to start. The advanced options are in the same form, in their groups, not folded. A login that may not change the configuration gets no cogwheels. The form is rebuilt on the 3 second refresh, keeping the focus, and the page does not poll over unsaved edits (`editor.paused('.ne-form')`); the unsaved edits are saved or discarded from the bell of the top row. The internal CPU link has no settings and no button.
  - **Link** (state, speed and duplex; under it what the link negotiated, shown only when it is not the normal
    case or when the port reports it: a forced speed, a downshift, the EEE state, and the speed both ends support with the pause
    frames; how many times the link changed state and how many since the browser page was loaded, an optical alarm). Whether auto-negotiation, pause or EEE are configured is in the port's Settings, not repeated here.
  - **Hardware**: what is particular to the port (the PHY with its switch port, the optical module and its readings, the driver, bus and medium); the facts that three or more ports share (the SoC MAC, the driver) are said once under the switch lines above the table, and the PHY's ID and bus address are the tooltip.
  - **Throughput**: the live rate in each direction, a graph of the recent rates and the totals; a port without counters of
    its own (swconfig) says so instead of drawing an empty graph.
  - **Errors / drops** with the Details button and **Bridge and VLANs** (the bridge, the forwarding state and role, the learned
    MACs, and the VLAN devices on the port).

  Above the table, one line per switch says what the router reports about it: the number of user ports and the fastest speed
  they advertise, its CPU port(s), the CPU link's capacity, how much of it the busier direction (from the conduit MAC's counters)
  uses now (a link above 90% is also a finding in the banner) and, when the linked user ports could send more than it carries, how many times it is
  oversubscribed (for example five 2.5 Gbit/s ports into a 2.5 Gbit/s CPU port). The hardware column gives each switch port's
  number. A switch's CPU port and the SoC MAC behind it come from the device tree (`ports/port@N` with an `ethernet`
  property, matched to the MAC by phandle); a port has an external PHY when its node has a `phy-handle`, otherwise the
  switch's internal one. Nothing is assumed about the chips: the line and the rows are computed from the router's data, so any
  hardware is described the same way.
- **Hardware** (when known): the PHY chip (driver name, ID, MDIO address and bus), the switch chip (from the
  device tree of the DSA switch node), the SoC Ethernet MAC, the kernel driver and bus, and the medium. The
  backend reads it once per port (`ethtool -i`, `ethtool`, `/sys/class/mdio_bus`, device-tree `compatible`)
  and reuses it within that request. Deferred-worker caches do not persist across polls. `ethtool` is optional:
  without it (small repeaters leave it out) the driver comes from the
  device's `driver` link in sysfs and the switch is still found from the device tree. A SoC MAC whose netdev has
  no device-tree node (the IPQ4019 Ethernet MAC) takes it from its parent device, so a switch's CPU port is still
  matched to its conduit and that MAC is treated as the link into the switch, not as a port row of its own
  (an `ethN` is only internal when a DSA switch lists it as its conduit). A DSA port's PHY is the one at its
  `PHYAD` that is not attached to another netdev, which
  keeps a switch port on the switch's internal PHY instead of the SoC-bus PHY with the same address.
- **Error breakdown**: a port with errors or drops gets a Details button that opens a panel under it (it
  stays open across refreshes): the non-zero kernel counters with an explanation of each, the driver's own
  error counters (`ethtool -S`, error-like names only), recent system-log lines that mention the port, and
  whether anything is new since the browser page was loaded. The backend only computes this for ports that have
  errors or drops.
- **EEE**: ports with Energy-Efficient Ethernet show a badge (active, idle or off) next to the negotiation, from
  `ethtool --show-eee`; a port that answers without it is not asked again.
- **Optical modules** (SFP and SFP+ cages: the device tree wires the port to an `sfp`, ethtool lists FIBRE among its ports, or the
  port type is fibre or direct attach): the module (vendor, part, type, connector, wavelength) and its diagnostics (Tx and Rx
  power, temperature, voltage, laser bias) from `ethtool -m`, shown with the hardware, an `SFP` tag on the port's row and an
  alarm badge. Module alarms and warnings that read On are listed and are findings; an empty cage says so; a direct-attach
  cable shows no diagnostics. Optical ports have no cable test.
- **VLAN tables**: the VLAN matrices of the bridges and of swconfig switches, and their editor, are on the **VLANs** tab of [Devices and Interfaces](interfaces.md#vlans-view); this page shows only each port's bridge and the VLAN devices on it.
- **swconfig switches** (older boards whose switch ports are not network devices): `swconfig list` finds them, `dev <switch>
  help` gives the driver and the CPU port, `dev <switch> show` the link, speed, duplex and PVID of each port and the VLAN
  groups; `/etc/board.json` names the CPU netdev and the LAN/WAN role of each port. Each user port becomes a port named
  `port<N>` (the switch port number) with no counters (swconfig has none per port); the CPU netdev is the switch's conduit
  rather than a jack, and a port takes its bridge and VLAN devices from the VLAN devices (`eth0.1`, ...) that carry its VLAN
  groups. This follows the documented output of swconfig and is covered by fixtures only: this repository's router has no
  swconfig switch.
- **Cable test**: a button in the last column of each twisted-pair port, beside the cogwheel (not the internal link to a switch, a swconfig port or an
  optical cage) runs `ethtool --cable-test` after a confirmation that says the PHY drops the link for several seconds (and
  that nothing is interrupted for a port without link). The result lists the four pairs (OK, open circuit, short within a pair,
  short to another pair) with the distance of a fault, stays under the port's row until closed, and says what it means: for
  a link at 100 Mbit/s or less, open pairs C and D are the reason it cannot reach 1 Gbit/s. The downshift finding points to
  it. Not every PHY driver supports it: a reply with `supported: false` makes the page forget the button for that port until it is reloaded (the
  plugin's own memory of it, `cable_test: false` in the status, only lasts within one worker). `cable_test` accepts only a physical Ethernet port that exists (never a bridge, a VLAN device or the SoC link into a
  switch) and builds no command otherwise; it is the only method of this plugin under `write` in the ACL fragment, so a login
  that may read but not write sees no buttons.
