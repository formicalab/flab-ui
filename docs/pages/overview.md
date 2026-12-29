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

**Home network map** (`netmap.js`, `netmap-model.js`): the Internet (with the WAN's IPv4 and IPv6 addresses, and the uplink's name, protocol and uptime), the router (with the delegated IPv6 prefix), and what hangs off it (Ethernet with linked ports,
Wi-Fi with connected devices, WireGuard and IPsec tunnels up), each link with its live rate; dots move on a link while it carries more
than 5 kB/s in a direction, and the line thickens with the rate. A box opens its page; the Internet box scrolls to the Internet details below the map. Rates come from netifd's
`network.device status` (granted by the base ACL): the Internet and Ethernet count the physical ports, which include offloaded
traffic; Wi-Fi counts the stations from `flab.traffic status` with WED, else the Wi-Fi interfaces. Narrow screens stack the map.

**System card** (`system.js`): the model, host name and release in the card header, then the build (the revision; the tooltip has the description and the build time), kernel, processor, target, board name, build date and when the router started.

**Sections** (the one on show is kept across the refresh):
- **Home network** (group Router): the map, then the *Internet connectivity* card and the *IPv6 delegation* card.
- **CPU and memory** (group Resources): the *CPU usage* card (the busy share of all cores now, its history, breakdown and per-core bars) and the *Memory* card.
- **Temperatures** (group Resources, when `flab.sensors` answers): the *Temperatures* card.
- **Storage** (group Resources): one card per physical disk and a *Mount points* card.

The Internet connectivity card reads `network.interface dump`. It reports IPv4 and IPv6 independently from active default routes:
the primary WAN name, protocol, address, gateway, interface uptime and DNS servers. "Connected" means an active global WAN address and
default route; it is a routing-state verdict, not an external probe. The IPv6 delegation card shows a global delegated
prefix and every prefix assignment reported for LAN interfaces. Inactive, loopback and unique-local prefixes are
not presented as provider connectivity; behind an upstream router there is nothing to delegate and the card is left out.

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
