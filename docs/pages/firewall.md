# Firewall (route `#firewall`)
Zones, what may flow between them, traffic rules and port forwards of firewall4, with the live hit counters nftables keeps, and the editor of
`/etc/config/firewall` behind them. Refreshed every 10 s.

The live state comes from `flab.firewall` (`nft -j list ruleset`), so a new zone, rule or port forward shows up on the next poll and every counter
is a kernel counter. The configuration is read with rpcd's `uci get firewall` (standard firewall options are not credentials; custom options are not
filtered), so every section is known by its own name (an anonymous one is `cfgXXXXXX`; positions change when sections are added or removed). The
two are joined by that name; when they do not agree (a change between the two reads, say) the page shows the plugin's data read only.

## Layout
Stat cards and findings on top, then the sections listed on the left (`core/sections.js`):

| Group | Sections |
|---|---|
| Zones | **Zones** (on show first), **Who can reach whom** |
| Traffic | **Traffic rules**, **Port forwards and NAT** |
| Settings | **Global settings** |

A red dot marks a section that holds an error.

- **Stat cards**: zones, traffic rules (enabled / total), port forwards, packets turned away from the Internet (with a live rate), connection
  tracking usage (amber over 80 %) and flow offloading (off, software or hardware).
- **Findings**: firewall not loaded, an Internet-facing zone that accepts input or forwards within itself, a rule accepting every TCP/UDP port from
  it, rules naming a missing zone, interfaces in no zone, zones with no interface, SYN-flood protection off, disabled rules, connection tracking over
  80 % full. While there are edits, the page describes the configuration as it will be once saved.

## Zones
One row per zone: interfaces, the kernel devices the loaded rules really match, the input, output and forward policies (**ACCEPT**, **REJECT** or
**DROP**, shown as *Default (…)* when the zone sets none), NAT and MSS clamping, the zones it may forward to, and the packets its reject/drop chains
turned away, with a live rate. Policies are defaults: rules and forwardings are exceptions, and replies to allowed connections are always let back
in. *Forward* is traffic between interfaces of the same zone; reaching other zones is the *May forward to* column.

**Add zone**, or a click on a row or its cogwheel, opens the side panel; the x button removes the zone (Undo until saved). The panel has:
- name (cannot be changed once saved, because rules and forwardings refer to it), enabled, the three policies (*Default* follows the global one);
- interfaces (an interface can be in one zone only: choosing one that is in another zone moves it), devices (`tun+`), subnets, address family,
  masquerading and its limits, MSS clamping, logging and connection tracking helpers;
- **Traffic to and from other zones**: one box per other zone for *May forward to* and *May receive from*. Each box is one `forwarding` section
  (one direction); ticking adds or enables it, clearing removes it. A forwarding that names "any zone" is left as it is.

Removing a zone also removes the forwardings that name it; rules and port forwards that still name it are errors until changed.

## Who can reach whom
The **Default policies** card (input, output and forward of the `defaults` section, as ACCEPT / REJECT / DROP buttons; without a value the firewall
drops) sits above the matrix card, so a change previews in the matrix. The matrix card has:

- a traffic map drawn inside the outline of the router and its firewall, since every path between zones is forwarded and checked by the router:
  the zones around **Router itself** (the router as source or destination). Boxes and lines can be dragged, the view zoomed, the layout reset, and
  the drawing exported as SVG or PNG. Clicking a zone focuses its traffic and shows its policies and forwardings, editable inline. On a window
  at least 992×700 the map stays at the top, smaller, while the matrix below it is scrolled into view (`firewall/pin.js`);
- **Test a packet**: pick source, destination, protocol and port; the browser evaluates the effective rules in fw4's order (port forwards, rules,
  then zone policy, forwarding or global default) and links to the rule that decided. While the pointer or the keyboard focus is on it, the path is
  highlighted in the map and a dot is sent along it: ACCEPT arrives, REJECT is refused at the destination, DROP vanishes short of it, with the
  verdict beside the line. Pointing at a matrix cell sends the same packet with the cell's verdict (starred when rules override it);
- the **verdict matrix**: rows are the source, columns the destination, and the router is both. Every cell shows the fw4 verdict, ACCEPT, REJECT or
  DROP, with `(def)` when it comes from the global defaults. A second line counts rules that override it (*except N rules*) or names an unsaved
  forwarding change. Amber means a refused path that specific rules or port forwards open in part.

The verdicts follow firewall4: *zone › router* is the zone's `input`, *router › zone* its `output`, *zone › same zone* its `forward`, and
*zone › other zone* is ACCEPT through a `forwarding` section, else the global forward policy. Disabled rules and rules that name no or an unknown
zone are ignored, as the firewall does (`model.js`).

A click on a cell or a map line changes nothing: it opens the read-only **Path Inspector** drawer, which lists the rules and port forwards that match
the path and the default verdict behind it, with links to the rule or zone settings. Forwardings are changed with the boxes of the zone's side panel
or of the focused zone.

## Traffic rules, port forwards and NAT
Every section in configuration order, with its match, verdict or target, hit counters and a sentence in plain words ("Allows TCP port 22 from zone
wan to the router itself…"). nft counters are matched to the section through the `!fw4: <name>` comment firewall4 puts on each rule; a rule that
expands to several nft rules has its counters summed. Traffic rules can be filtered by zone and text.

A row has an enable switch, up and down buttons (rules are evaluated from the top), a cogwheel (as a click on the row) and a remove button (Undo
until saved). `nat` sections are listed read only.

- The **rule panel** holds name, verdict (ACCEPT, REJECT, DROP, MARK, NOTRACK), zones, address family, protocols, ICMP types, addresses (also
  ranges, interface names and `!`), MAC, ports, rate limit, mark and schedule.
- The **port forward panel** (DNAT or SNAT) holds the matched traffic, the internal address and port, reflection, rate limit and schedule.

Only options that differ from the firewall's defaults are written. The side panels work on a copy, validate as you type, and put the accepted item
into the pending changes in the bell; Cancel or Escape throws it away.

## Global settings
The rest of the `defaults` section, in three groups: protection (drop invalid, SYN flood, reject answers), flow offloading and advanced kernel
switches. A router without a `defaults` section gets one on the first change.

## Custom nftables files
The *Advanced* section (`firewall/custom.js`) shows the `*.nft` files of `/etc/nftables.d`, which firewall4 includes in its
table, in the shared read-only viewer ([Files as text](../frontend.md#files-as-text)). **Check** runs `fw4 check`, which has
nft check the whole ruleset without loading it, and marks the lines of errors.

## Validation and saving
Validation follows firewall4's parsers (ports, addresses, MACs, limits, times, marks, ICMP types, protocols). Errors block Save; warnings do not. A
problem already in the file, in a section the form has not touched, is only a warning, so unrelated edits can still be saved.

**Lock-out check**: the page works out which zones can reach the web interface's port and SSH today and which can after the edits. A zone that loses
access gets a warning, naming the interface you are using when the URL holds one of the router's addresses, and Save asks for confirmation.

Saving uses `applyChange()` (stage, apply with the 30 s rollback countdown, read back, confirm). The read-back requires every list to hold the same
items in the same order, and, when the firewall was loaded before, the fw4 table with chains for exactly the enabled zones (it waits up to 12 s).
Otherwise the change is rolled back and the edits stay in the form. Only the order of rules and port forwards is staged with `uci order`. The page does
not poll over unsaved edits, an open side panel or a focused control of the defaults.

A login that may not write gets every control disabled; one that may not read the config gets the read-only page. Not offered: renaming a zone,
editing `nat`, `ipset`, `include` and `helper` sections, and options without a control, which stay untouched in the file.

**ACL** (`rpcd/acl.d/flab-firewall.json`): `flab.firewall` `status`, `custom`, `custom_check`, `uci` `get` and `changes` (read) and `set`, `add`, `delete`, `order`, `revert`,
`apply`, `confirm`, `rollback` (write), on the `firewall` config only. The plugin's list of networks carries names, protocol and the router's own
addresses, never a key.
