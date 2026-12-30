# Overview (default)
The page the UI opens with, refreshed every 10 s. From the top: **stat cards** with the figures worth a glance, a **health verdict**, the **System** card, and Tabler's **settings layout** (`core/sections.js`) with the parts of the router: the sections are listed at the left in two groups, the one picked is shown at the right (above the panel on a narrow screen, where the list becomes one wrapping row). The first one, **Home network**, holds the map and the Internet connection.

**Stat cards** (six, in a row on a wide screen, two across on a narrow one, in the same order as the sections below; all but Uptime are link cards):
- **Uptime**: how long the router has run and since when.
- **Internet**: Connected, Offline, Upstream router (a repeater or access point behind another router) or Unknown (the router refused the data), with the interface that carries the traffic or why there is none. It is green, red, blue or gray.
- **Load average**: the 1, 5 and 15 minute load as `uptime` shows it, with the number of cores; amber when the 1-minute load reaches 70 % of the cores, red when it reaches them all. The header shows the same three figures. The load barely counts interrupt work (packet forwarding, Wi-Fi), which the CPU usage card shows.
- **Memory**: the share in use (without buffers and cache, like `free`) and the amount, green below 75 %, amber from 75 % and red from 90 %.
- **Temperature**: the hottest sensor with its name and level (Normal, Warm, Hot or Throttling). Shown when `flab.sensors` answers and a sensor reports a reading.
- **Free storage**: the free space of the writable root file system (`/` or `/overlay`; a read-only root has none, so no card), its size and the share used, green below 75 %, amber from 75 % and red from 90 %.

A click on a card opens the section that explains it (Home network, CPU and memory, Temperatures, Storage) and scrolls to it; the move takes a history entry, so Back returns to the section that was open.

Under the stat cards the **health verdict** says "Everything looks fine", or lists what needs attention: no Internet connection, memory or storage 90 % full, a hot sensor, an overloaded CPU, a TLS certificate that expired or expires within 30 days (from `flab.certs status`), or a UPS that is on battery, low, in alarm or counting down to shutdown (from `flab.ups`).

**Home network map** (`netmap.js`, `netmap-model.js`, `model.js`), drawn like the Routing page's map (`core/fan.js`): the router at the left and a card per part
of the network at the right. It shows connections and interfaces (state, addresses, traffic); where destinations go is the Routing page's.
- The **router** box: its icon, name and model, framed in amber or red with the health verdict.
- **The internet** (**Upstream router** behind another router), first and largest: the connections that carry the default routes (such as `wan` and `wan6`), their
  protocols and uptime, a connected or offline verdict, the live download and upload, then the IPv4 and IPv6 addresses, delegated global prefix and its lifetime,
  gateways and DNS servers (received but not used ones are marked). What is missing is said below. Inactive, loopback and unique-local prefixes are not
  presented as provider connectivity. When a tunnel holds a default route (a VPN for all traffic), the card stays on the provider's connections and names the
  tunnel in a badge.
- **Other connections** (only when there are some): interfaces with an upstream protocol (PPPoE, DHCP, DHCPv6, mobile, ...) besides the default ones, such as a
  voice connection or a second Internet line, with their addresses and DNS; one that is down is here too, in red.
- **Local networks**: the other interfaces (not tunnels), with what each sits on and its addresses including its own in each delegated prefix, and **Wi-Fi** with
  the number of connected devices. Wired ports have no entry; the Ethernet page shows them.
- **VPN tunnels**: WireGuard, IPsec XFRM, GRE, VTI, VXLAN, IPv6-over-IPv4 and other tunnel protocols, and unmanaged interfaces on a `tun`, `tap`, `wg`,
  `tailscale` or ZeroTier device (`core/netifd.js`), how many are up and each one's traffic. What an XFRM interface runs over comes from `flab.network status`,
  when the network module is there.

Nothing depends on interface names or a particular router: cards and entries follow what netifd reports. A statically addressed WAN that is down has no default
route left to tell it from a local network, so it appears under Local networks.

Every interface name links to its page (Devices and Interfaces; Wi-Fi to the radios), and addresses have a copy button. The line of a card moves dots while it
carries more than 5 kB/s in a direction and thickens with the rate: the Internet, Wi-Fi on the local networks, and the tunnels. "Connected" means an active global
WAN address and default route; it is a routing-state verdict, not an external probe. Rates come from netifd's `network.device status` (granted by the base ACL):
the Internet counts the physical ports (or the modem's network device), which include offloaded traffic; Wi-Fi counts the stations from `flab.traffic status` with
WED, else the Wi-Fi interfaces; the number of connected devices is its `wifi_clients`. A carrier-grade NAT address (100.64.0.0/10) is called so.
For an interface on a cellular modem, `flab.system modem` adds the **mobile network**: operator, technology (such as 5G · LTE) and signal. When the WAN's own
address is not public (carrier-grade NAT, or behind another router or modem), `flab.system public_address` adds the **public address** the Internet sees, asked
by the router of `cloudflare.com` (the browser would report its own network's). Both are asked after the page is drawn.
Without the devices there is no Wi-Fi entry. Narrow screens stack the cards without the lines.

Rates and CPU usage need two samples: the page is drawn with the first, the figures shown as placeholders, and drawn again about a second later.

**System card** (`system.js`): the model, host name and release in the card header, then the build (the revision; the tooltip has the description and the build time), kernel, processor, target, board name, build date and when the router started.

**Sections** (the one on show is kept across the refresh):
- **Home network** (group Router): the map.
- **CPU and memory** (group Resources): the *CPU usage* card (the busy share of all cores now, its history, breakdown and per-core bars) and the *Memory* card.
- **Temperatures** (group Resources, when `flab.sensors` answers): the *Temperatures* card.
- **Storage** (group Resources): one card per physical disk and a *Mount points* card.
`flab.system storage` reads the mounted-filesystem table without depending on a feature package. The Storage section also describes each physical disk (vendor, model, capacity, manufacture date,
firmware, the device's own wear estimate and end-of-life state, bytes written and read since boot, erase unit and the
partition map, each partition with the mount points it holds) and shows each
mount point with its backing hardware (kind, model, partition, e.g. eMMC), filesystem type, device, read-only state,
used/free/total bytes and utilization, for the root overlay, flash, temporary and other meaningful mounts; the kinds of storage and file systems listed are explained under the table.

**CPU usage** comes from `flab.system cpu`, which returns the kernel's cumulative counters from
`/proc/stat` (plus task counts; the load averages come from `system info`). Utilization is a rate, so the browser derives it from
the difference between two successive samples (`overview/cpu.js`): total busy percentage (in the card's header), the busy history of the last minutes as a chart, a stacked bar per
state (user, system, interrupts = irq + softirq, I/O wait, steal) and one bar per core. "Busy" excludes idle and I/O wait, like top and htop. On a router the interrupts share is worth
watching: packet forwarding and Wi-Fi show up as softirq. The first visit takes a second sample a moment after
the first; the history restarts after a gap longer than 20 s.

**Memory** is one stacked bar of what the memory holds (used, buffers, cached; the rest is free) with each part's amount and share, then the memory programs can still take and the swap in use.

Temperatures come from `flab.sensors`: thermal zones plus hwmon sensors (deduplicated, since the CPU appears
as both). Health: Normal below 75 C, Warm from 75 C, Hot from 90 C, within 5 C of a sensor's critical limit or while its driver reports throttling (the mt76 `throttle1` state). The card shows a ring per sensor, filled towards the sensor's limit, and one per fan, filled with its PWM drive level, with its speed from the hwmon tachometer and, on a router with one fan and one fan cooling device, the thermal level that drives it ("off" below the first trip point that drives it is normal). Under them are the throttling state, the CPU trip points and the cooling devices; a running fan does not count as throttling.
Sensor names are friendly for the drivers seen so far (MediaTek and Qualcomm radios, the SoC thermal zone, MDIO PHYs); others
show their own label or name.

Files: `overview/index.js` (loading, stat cards, verdict, sections), `netmap.js`, `netmap-model.js`, `system.js`, `network.js`, `cpu.js`, `memory.js`, `temperatures.js`, `storage.js`, `parts.js` (shared chip and progress bar; the datagrid is in `core/ui.js`) and `model.js` (the interpretation of the interface dump). The page imports only `core/` and its own files. The browser test is in `tests/network/live.mjs` (region Overview); the model is tested by `tests/network/overview.test.mjs`.
