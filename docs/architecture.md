# Architecture

flab-ui is a static single-page app served by `uhttpd`, talking to the router through the
standard `ubus` JSON-RPC endpoint and a few small `rpcd` ucode plugins. It was developed and tested on the GL.iNet GL-MT6000
(1 GB RAM).

> **Hard rule: standalone.** flab-ui must never depend on the ubus objects or libraries of another web UI. Read data
> directly from `swanctl`, `asterisk`, `netifd`, `procd`, `nft`, `wg`, sysfs, the kernel (`ip`, `iw`, `hostapd_cli`) and `uci`. rpcd's
> own `uci` object (staged edits, apply with rollback) is part of rpcd and is what configuration changes use.

It is installed as the `flab-ui` package (see [OpenWrt package](package.md#openwrt-package)). It signs in with the router's own
`root` login and creates no login of its own. The pages that never edit UCI configuration are Overview, IPsec VPN (which offers confirmed rekey/initiate/terminate tunnel actions), Asterisk (read only apart from its three reload buttons and in-memory PJSIP Logger), Toolbox (which runs diagnostics and sends a Wake-on-LAN packet) and Logs. The others
edit its configuration through UCI: System settings (`/etc/config/system`), DHCP (`/etc/config/dhcp`, and the server DUID in `/etc/config/network`), DNS (`/etc/config/unbound`, or the dnsmasq section of `/etc/config/dhcp`), Dynamic DNS (`/etc/config/ddns`), Wi-Fi radios (the radios, their wireless networks and mesh points in `/etc/config/wireless`), Devices and Interfaces, which holds the bridges and, on its VLANs tab, the VLAN sections (`/etc/config/network`), WireGuard (the WireGuard interfaces and peers in `/etc/config/network`), Firewall (`/etc/config/firewall`), the static-route editor on Routing (the `route` and `route6` sections of `/etc/config/network`) and the Settings tab of Traffic (`/etc/config/nlbwmon`). The Services page starts, stops and restarts services. How configuration changes are made safely is described in
[Configuration changes](#configuration-changes) and how services are controlled under [Services](pages/services.md#services-route-services).

## Architecture at a glance

```
Browser (ES modules, Tabler 1.7.5, no build step)
   |  HTTPS POST /ubus   {"jsonrpc":"2.0","method":"call","params":[sid, object, method, args]}
   v
uhttpd  (ubus_prefix '/ubus', static files from /www/flab)
   |  ubus
   v
rpcd ---- built-in objects:  session, system, network.interface, service, uci (configuration changes)
   |
   '----- ucode plugins (this repo): flab.wifi, flab.radio, flab.mesh, flab.wireguard, flab.firewall,
                |                    flab.network, flab.ipsec, flab.bgp, flab.routing, flab.asterisk, flab.diag, flab.traffic, flab.dns, flab.ddns, flab.sensors, flab.system, flab.logs, flab.services
                |  import
                v
        shared ucode modules: flab.util, flab.vici, flab.exec, flab.jobs, flab.worker, flab.diag-jobs, flab.diag-validation
                |
                v
   swanctl --raw (VICI) · birdc · asterisk -rx · nft · wg · ip xfrm/route · hostapd_cli · iw · logread · dmesg · netifd · uci · sysfs
```

The installed frontend is modular. `flab-ui-base` always provides the shell, shared assets, Overview and System
settings. Feature packages install page assets, rpcd plugins/ACLs and one JSON manifest under
`/www/flab/modules`. `flab.system modules` discovers the manifests and the shell dynamically registers only those
installed features. `flab-ui` is the metapackage for the complete installation.

Design principles:

- **No build step, no framework.** Plain ES modules and CSS. The whole app (excluding Tabler) is
  small enough to run from the router's RAM.
- **Thin server, rich client.** Plugins return sanitized JSON; the browser does all presentation.
- **Everything is discovered at run time.** Ports, bridges, radios, tunnels, zones and peers come from the
  router on every poll; nothing is hard-coded to one board, so another router is reflected correctly.
- **The router's own login.** The UI signs in as `root` through rpcd and creates no login.
  rpcd gives root read and write `*`, which means every ACL group installed on the router; the ACL fragments in
  `rpcd/acl.d` are what add the flab-ui calls to it. Everything the plugins and pages read or write is therefore
  limited by what root may do, and by the safeguards below (validation, apply with rollback).
- **Modular by feature.** Base pages are registered in the shell; optional packages register entries through
  `/www/flab/modules/*.json`.
- **No secrets leave the router.** Plugins whitelist fields; key material is never forwarded, and log lines
  that look like secrets are redacted.
- **On-demand Client 360° lookups.** Only when opening a client in the **Client 360°** drawer (`core/clientdrawer.js`), `flab.network oui` resolves non-randomized 3-byte OUI prefixes via `api.maclookup.app` / `api.macvendors.com` (cached in `/tmp/flab-cache/oui.json`) and `flab.network rdns` resolves peer hostnames via `nslookup` (cached in `/tmp/flab-cache/rdns.json`); full device lists never trigger external lookups.

## Repository layout

```
flab-ui/
  README.md                  What flab-ui is, how to install it
  LICENSE                    MIT license
  docs/                      The documentation (start at docs/README.md); one file per page under docs/pages/
  tools/gen-icons.mjs        Regenerates www/vendor/tabler-icons.svg from tools/icons.json and @tabler/icons
  tools/icons.json           Maps the icon names pages use to Tabler Icons outline names
  tools/gen-zones.py         Regenerates pages/settings/zones.js from the IANA time zone database
  tools/package.ps1          Copies working-tree files to a router (Sync), deploys published CI-built apks or removes installed packages (Deploy, Remove), verifies release consistency (Check), checks OpenWrt feed formalities (CheckFeed) and publishes releases (Release or Cut) — no local SDK or WSL needed
  tools/package-test.sh      Canonical OpenWrt package test.sh synced into admin/flab-ui/test.sh on release
  tools/check-openwrt-feed.mjs  Validates admin/flab-ui (Makefile, test.sh, files/ ACLs) and PR commits against OpenWrt's CONTRIBUTING.md, AI_POLICY.md, formalities.json and llm-review-rules.md
  tools/artifact-manifest.json  The source-to-install contract the build and the install check against
  .github/workflows/ci.yml   Fast (~25 s) push/PR checks on ubuntu-slim: pure tests, ShellCheck (BusyBox), check-openwrt-feed.mjs and OpenWrt's check_formalities.sh (no SDK build)
  .github/workflows/release.yml  The hosted release workflow: linear build (cached prebuilt OpenWrt 25.12.6 SDK + OpenWrt Dockerfile.feeds isolated rootfs checks) -> publish (SLSA attestation, tag, GitHub release, feed update)
  tests/                     asterisk/, bgp/, ddns/, dhcp/, dns/, execution/, fwedit/, ifedit/, ipsec/, netboard/, netpanels/, network/ (network, Wi-Fi radios with their mesh points, WireGuard, firewall, logs, helpers), nlbwedit/, routeedit/, routing/, services/, settings/, shell/ (the application shell), toolbox/, tooling/ (package and release scripts), traffic/, vlanedit/, wgedit/, wifi/, wifiedit/, run-pure.mjs (the pure-test aggregate), run-all.ps1 (parallel integration/browser runner), local-server.mjs, pw-helpers.mjs,
                             TestSession.ps1 (the temporary rpcd session the browser tests sign in with, and the Invoke-Native helper every run.ps1 uses)
  www/                       Static site, installed to /www/flab
    index.html               Shell page: loads the vendor CSS and JavaScript, css/app.css and js/main.js
    i18n/it-IT.json          Optional Italian language pack (`flab-ui-i18n-it`); discovered at run time via `flab.system locales`
    modules/*.json           One manifest per feature package: the pages it registers (see Package)
    vendor/tabler.min.css    Tabler 1.7.5 (CSS, tabler.min.js and tabler-theme.min.js beside it), vendored so the UI works offline
    vendor/tabler-icons.svg  The icon sprite, generated by tools/gen-icons.mjs from Tabler Icons (tools/icons.json says which)
    vendor/qrcode.js        qrcode-generator 2.0.4 (MIT), the QR encoder; imported by core/qr.js only when a QR code is shown
    css/
      app.css                The one stylesheet: the few rules Tabler has no class for (the pinned block, native dialogs, reading sizes, the side panel, the form-field layout of core/forms.js)
    js/
      main.js                Entry point: start() and watchSession()
      core/                  Framework-level modules shared by all pages
        app.js               Shell: top bar, horizontal menu, page header, hash routing, refresh loop
        ubus.js              ubus JSON-RPC transport, session, AuthError, AccessError, optional(), can()
        uci.js               The one wrapper for rpcd's `uci` object (staged edits, order(), apply with rollback, applyChange())
        netconfig.js         The network config without its secrets, for the pages that edit a part of it (routes, VLANs, the DHCP DUID): reads `flab.network config` and gives the sections back in the shape of a `uci get`
        ops.js               stageOps(): turns a change plan (set / add / delete / order operations) into staged uci calls
        fields.js            Pure form-field model: option readers, value checks (IP, MAC, duration, ...), fieldError()
        forms.js             Form building blocks: legend, note, fieldRow() (a field with `secret` is a write-only password box; an enum's `blank` is the text of its empty choice), the review of pending edits (`reviewBanner`: the changes with Discard edits and Save and apply go to the shell's bell, the errors and the outcome stay in the sticky slot; its countdown text follows the page's rollback seconds)
        editpage.js          createEditor(): the draft, banner, save/discard and notes every editing page shares; optional `timeoutS`, `settleMs` and `confirmSave` (a question before a risky change is applied)
        sections.js          createSections() (Tabler's settings layout: the sections listed on the left, one panel on show; Settings, DNS, DDNS, DHCP, Routing, BGP, Traffic)
        login.js             Sign-in screen (a centered Tabler card, Tabler classes only)
        dom.js               h() element builder (XSS-safe), byId(), sleep(ms), onEnter(), onActivate(), disposeWidgets()
        download.js          saveFile(name, data, type): the browser's own download of generated text or bytes
        qr.js                qrMatrix(), qrSvg(), qrBox(): a QR code as inline SVG (the WireGuard client configuration)
        ui.js                Components: card, cardHead, accordion / accordionItem, alert, stat cards, table, datagrid, extraOptions,
                             badge, button, closeButton, linkButton, trend, ring, spinner, emptyState, healthBanner, muted, mono, GRADE_KIND, SECURITY_KIND
        controls.js          Command-bar controls: search, select, tabs, pause, toggle
        format.js            Bytes, line rates, durations, numbers, ipNum()
        clipboard.js         copyButton(): copy text with a button that confirms (Toolbox, certificates)
        modal.js             openDialog(): a Bootstrap-style modal (.modal, .modal-dialog, .modal-content, .modal-header with .btn-close, .modal-body, .modal-footer) on a native <dialog>; used for confirmations and on-demand dialogs (such as the cable test and radio power actions)
        backnav.js           History entries for the views a page opens without changing the route (a side panel, a jump to a context): Back returns to the previous view instead of leaving the page
        clientdrawer.js      Unified Client 360° drawer (identity, OUI vendor, DHCP leases, Wi-Fi/Ethernet link, nlbwmon, conntrack + reverse DNS, Toolbox & Wi-Fi actions)
        drawer.js            openDrawer(): a side panel on the right edge (Bootstrap's offcanvas markup, not modal: the page stays visible and usable beside it; sticky header and footer, a scrolling body, Escape, a close button, the browser's Back button, closes when the route changes); used across pages for editing and detail panels
        focus.js             focusedInput(), restoreFocus(): preserves keyboard focus and text selection across drawer redraws
        i18n.js              Locale discovery, lazy catalog loading, t() and tn() translation helpers
        ip.js                parseAddress(), parseCidr(), maskPrefix(), formatAddress(): IPv4 and IPv6 addresses and subnets as BigInt values
        prefs.js             Browser-local auto-refresh interval override persisted in localStorage
        rates.js             Rate tracker: turns cumulative counters into rates/ratios between polls
        freshness.js         Browser-cache refresh after an upgrade (ensureCurrent(), see Frontend)
        icons.js             icon(name, px): draws an icon from the Tabler Icons sprite
        theme.js             The light/dark switch (Tabler's data-bs-theme)
      pages/
        index.js             Page registry and the page contract (read this first)
        overview/            index.js (page: stat cards that open the section explaining them, the sections), model.js, system.js, network.js (Internet and IPv6 delegation), memory.js, storage.js, cpu.js, temperatures.js, parts.js
        network/             The Ethernet ports page: index.js (page: stat cards, findings, ports table; a port's settings open in a side panel), shared.js, ports.js, diagnostics.js, cable.js (the cable test), parts.js, util.js. The VLAN tables and their editor are in interfaces/: vlans.js (VLAN matrices), vlanpage.js (the VLAN editor's wiring), vlanedit.js (the editable VLAN cards), vlanmodel.js (pure: the VLAN sections, tables, draft, validation, UCI operations, check after a save)
        connected/           The Connected devices view of Devices and Interfaces (hosted by interfaces/index.js): index.js (the table of connected devices and its side panel)
        radios/              The Wi-Fi radios page: index.js (page: stat cards, the sections, the side panel, the editor wiring, the flab.radio, flab.mesh and flab.network loads), section.js (a radio's section: status, its networks, hardware), table.js (the networks table and its Add menu), networks.js (the live part of a network: badges, interface facts), mesh.js (the live part of a mesh point: peers, paths, parameters, findings, rate recorder), parts.js (the rate tracker, findings, state, key figures, utilization, channel strip), power.js (start, stop and restart a radio), wps.js (the WPS push button of an access point)
        wifi/                The editing of the wireless configuration, used by the radios page: editor.js (the editor), editors.js (the radio settings and the network forms), schema.js (the option tables), model.js (pure: draft, validation, UCI operations,
                             check after a save), channels.js (pure model of the channel change), picker.js (the channel picker)
        ipsec/               index.js (page, stat cards, the sections), overview.js (the connections table), connection.js (a connection's section), actions.js (confirmed rekey/initiate/terminate dialogs), diagram.js (connection Phase 1/2 flow diagram and topology map), daemon.js, parts.js, names.js, rates.js
        wireguard/           index.js (page, stat cards, the editor), iface.js (interface card, peers table, findings), drawers.js (the side panels of an interface and of a peer), edit.js (the form controls, key controls, confirmation), client.js (the Add client drawer), schema.js (option tables), model.js (pure: draft, validation, UCI plan, check after a save), addr.js (pure: address math), keys.js (pure: key checks, X25519)
        firewall/            index.js, model.js (pure zone matrix), matrix.js, zones.js, rules.js, util.js; the editor: schema.js (option tables), check.js (value checks), edit.js (reading and the draft), validate.js, plan.js (review list, UCI operations, check after a save), view.js (the draft laid over the live state), describe.js (plain words), itemdrawer.js (the side drawer of a zone, a rule or a port forward), controls.js, defaults.js (the global settings panel, no folds), parts.js (row buttons, badge, enable switch, `settingsButton`, `fieldSection`, `rowClass`, `clickableRow`)
        dhcp/                DHCP: index.js, schema.js (the options), model.js (pure: the draft, validation, the client list), clients.js (the clients list), prefixes.js (advertised prefixes), rows.js (the row state, cogwheel and remove buttons the lease and boot rows share), pools.js (the daemon and pool panels), boot6.js (the network boot panel), drawers.js and itemdrawer.js (the side panels of a pool, a static lease and a boot entry), fields.js (the option controls)
        dns/                 DNS: index.js (the tabbed DNS/Dynamic DNS shell), resolver.js (resolver page state and editing wiring), schema.js (the options and their areas, ZONE_FIELDS and ZONE_TYPES), edit.js (pure: draft, changes, problems, the UCI plan, the check after a save), zones.js (pure: the zone blocks of Unbound and the server entries of dnsmasq as a draft: items, changes, validation, plan, checks), model.js (pure: stat cards, findings, activity, option areas), zonescard.js (the content of the Zones section), zoneform.js (the side panel that adds or edits a zone), cards.js (the option sections of the configuration, Activity, the card for a router with no resolver)
        ddns/                Dynamic DNS: index.js (page, stat cards, the editing wiring), schema.js (the options and their groups), model.js (pure: reading the plugin's status, the draft, validation, the UCI plan, the check after a save, verdicts, intervals, log parsing), cards.js (the panel of a service with its status, actions and log, and the global settings panel), fields.js (the controls of the options), servicedrawer.js (the side panel that adds a service or edits its options)
        interfaces/          Devices and Interfaces (the network board): index.js (page, state, the drawer wiring), boardmodel.js (pure: lanes, items, edges, highlighting, findings, counts), board.js (the lanes, cards and connectors), livepanel.js (the read-only panels of a zone and of an item the page cannot edit), bridgelive.js (the live information of a bridge), bridgepanel.js (the bridge panel: live facts and options by topic), panels.js (the editing panels), panelmodel.js (pure: protocol cards, essential options, device chooser, suggestions), panelparts.js (the topic headings and the advanced options block of the panels) and controls.js (parts the panels and the wizard share), vlans.js and vlanedit.js (the VLANs view: sections per bridge, the VLAN tables and their editor), wizard.js (the New network drawer) and wizardmodel.js (pure), editor.js (the draft, banner, confirmation), schema.js (option tables), model.js (pure: draft, validation, UCI plan, check after a save), checks.js (value checks)
        routing/             Routing: index.js (page, tabs, state), model.js (pure: addresses, tables, findings, filtering, lookup meaning),
                             lookup.js (next-hop lookup card), tables.js (tables, rules and route list cards), static.js (static-route tables and
                             editor wiring), routedrawer.js (the side drawer of one route), static-model.js (pure: the route and route6 sections, draft, validation, risks, UCI operations, check after a save)
          bgp/               The BGP tab: tab.js (composition), topology.js, peer.js, routes.js, announced.js, system.js, util.js; config.js (the configuration file card and a peer's section of it), configmodel.js (pure reader and review of bird.conf), actions.js (restart, enable, disable, route refresh), routedetail.js and routemodel.js (the drawer that explains BIRD's route choice), flow.js and flowmodel.js (the protocols flow diagram)
        asterisk/            Asterisk (optional module): index.js (page, view drop-down, controls, polling), parts.js (acard and sectioned, the card and settings-layout helpers the tabs share), state.js (the view state, the section on show per tab and the way between tabs), overview.js (stat cards, the Overview sections, daemon card, findings, log problems), pjsip.js (the cards of the SIP sections of the Overview: registrations, signalling diagram, endpoints, AORs, contacts, transports; the endpoint side panel), pjsipmodel.js (pure: state colors, filter, round-trip history, endpoint notes), calls.js (the recent calls, a section of the Overview), activecalls.js (the calls in progress: stat cards, media-path diagrams, channel rows and side panel), callsmodel.js (pure: calls from CDR lines, direction, parties, filter, summary; calls in progress: codecs, transcoding, far end, quality, hold, hangup warning), dialplan.js (the Dialplan sections: all extensions, the contexts, the global variables), steps.js (the step listing with jumps and dials), map.js (the routing map as one SVG, a section of the Dialplan), tester.js (the number tester, also a section), dialplanmodel.js (pure: Asterisk's pattern matching and search order, what steps jump to and dial, the routing map and its findings), apps.js (what the applications do), actions.js (the Reload buttons), config.js (the configuration viewer), configmodel.js (pure: line kinds and sections)
        toolbox/             Toolbox: index.js (page, openTool), diag.js (form, job polling, dispatch of the result views; Wake-on-LAN), parts.js (view parts the views share), output.js (the retained-text limit),
                             diagviews.js (ping, traceroute, DNS, check, comparison and certificate views), diagmodel.js (pure: request
                             checks, output parsing, the check's verdict), iperfmodel.js / iperfview.js (the iperf3 server),
                             dnstracemodel.js / dnstraceview.js (the DNS trace), pathmodel.js / pathview.js (mtr, AS data and the route strip), capturemodel.js / captureview.js (the packet capture),
                             charts.js (SVG ping and throughput charts), tlsdiagram.js (certificate chain and expiry timeline)
        traffic/             Traffic: index.js (page, tabs, state, polling), model.js (pure: interfaces and totals, WAN, findings, entries, NAT,
                             merging hosts by MAC, protocol rows), live.js, connections.js, usage.js, settings.js (the Settings tab: cards and saving),
                             settings-schema.js (the nlbwmon option table), settings-model.js (pure: draft, validation, effects, UCI plan, check after a save)
        services/            Services: index.js (page), model.js (pure: rows, actions, confirmations, outcomes)
        logs/                index.js, entries.js (pure helpers)
        settings/            System settings: index.js, backup.js (configuration archive transfer and restore confirmation),
                             schema.js (the options), model.js (pure: validation, change plan), zones.js (generated)
  rpcd/
    ucode/flab.<name>.uc     rpcd plugins  -> /usr/share/rpcd/ucode/
    acl.d/flab-<name>.json   ACL fragments -> /usr/share/rpcd/acl.d/
    lib/flab/*.uc            Shared ucode modules -> /usr/share/ucode/flab/ (imports such as flab.util and flab.exec);
                             flab.diag-validation and flab.diag-jobs isolate diagnostic request and job security
```

## Security model

- **The router's own login.** The UI signs in with rpcd's `session login`, as `root` (the login every OpenWrt
  router has, with read and write `*` on everything). flab-ui creates no login and changes no rpcd configuration. The
  package ships ACL fragments (in `/usr/share/rpcd/acl.d`) that list the calls of its pages; root's `*` already covers
  every installed fragment, so they can never grant more than root already has, and nothing about it persists in
  `/etc/config/rpcd`.
- **What protects the router** is therefore the root password, HTTPS, the ACL fragments (each lists exactly the
  ubus calls and uci configs its page uses; each editing fragment grants `uci` write on the configs of its page only, for example `system` for the settings fragment and `nlbwmon` for the Traffic one), and the
  care the pages take: input is validated before it is staged, changes use rpcd's rollback timer,
  and recognized stored secret options are filtered (see [Backend rules](backend.md#backend-rules)). Custom options
  and free text are not a guaranteed secret-free boundary; typed or browser-generated credentials necessarily
  exist in the browser.
- **Session.** The session id and the ACLs rpcd returned live in `sessionStorage` (this tab only, gone when it
  closes, unless browser session restoration restores it). The session expires after 900 s without RPC activity;
  polling keeps it alive. It also ends 8 hours after sign-in whatever the activity (`SESSION_MAX_AGE_S`); that limit is enforced by the page, which then signs out and
  destroys the session on the router, so it bounds a browser that was left signed in, not a token that someone copied (rpcd only knows the idle timeout).
  Sign out attempts to destroy it on the router and clears the local copy even if that call fails.
- **Deployment assumptions.** The sign-in is sized for a router whose web interface is reachable only from networks the administrator trusts: the LAN, VPN peers (WireGuard, IPsec) and
  similar. Port 80/443 must not be open on the WAN zone, and every other zone that accepts input (a `lan`, `vpn` or `wg` zone, a guest or IoT network) is a place from which the root password can be
  guessed, so keep untrusted devices out of them or restrict who may reach the web server with a firewall rule. Under that assumption HTTPS, a long root password and the session limits below are
  proportionate. They are not enough for a router that can be reached from the Internet or from networks with devices you do not trust: there, add rate limiting in the firewall, a login that
  records and throttles by client address (a CGI in front of `session login`), the response headers below and, if possible, a limited account instead of root.
- **What this does not do.** Be clear about the limits of the sign-in:
  - *No protection against password guessing.* rpcd's `session login` has no delay or lockout (six wrong passwords in a row are answered at once), and neither rpcd nor uhttpd
    logs a web sign-in, so the sign-in page reports its own sign-ins and refusals to the system log (`flab.system signin`, `signin_failed`) and the Logs page's Sign-ins view shows them with the open web
    sessions and the SSH sign-ins. Those reports have no address and miss anyone who calls `/ubus` without the page, so they are an audit trail, not a defence: limit who can reach port 443
    (firewall zone, VPN, a rate limit in the firewall) and use a long root password. `signin_failed` is callable without a session (it only writes a rate-limited log line).
  - *Not tamper-resistant.* The UI is plain files served over TLS: nothing signs them or checks them in the browser, and the package is unsigned (`apk add --allow-untrusted`). Anyone who can
    write to `/www/flab` or the web server's configuration can change what the sign-in page does, and script injection or a malicious browser extension could read the session
    id from `sessionStorage`. The Content Security Policy only limits where scripts and connections may come from.
  - *No headers from the router.* The policy in `index.html` is a `<meta>` tag; uhttpd sends no `Content-Security-Policy`, `X-Frame-Options` or `frame-ancestors`, so nothing stops another
    site from framing the page unless a fronting proxy adds them (see [frontend.md](frontend.md)).
  - *Everything is root.* The only login the package knows is `root`, with full access; the ACL fragments document what the pages call but do not limit root.
- **Known exposure.** The editing pages list and edit the options of their configs (for example `/etc/config/system`) for anyone who can sign in as
  root; there is no per-option restriction and none is needed. Plugins run inside rpcd with its privileges, which
  is why they whitelist the fields they return.
- **On-demand operations.** `flab.services control`, `flab.ddns control`, `flab.network cable_test` and the diagnostic
  methods run programs on request; these are not protected by UCI rollback. Service control never takes a command:
  it accepts only a plain file name that is in `/etc/init.d` and one of `start`, `stop`, `restart`, `enable`, `disable`,
  refuses the boot-sequence scripts, and the page asks for confirmation before a stop or restart that can lock the
  user out (see [Services](pages/services.md#services-route-services)). The ACL grants no generic `file exec`.
- **Transport.** Configure uhttpd to redirect HTTP to HTTPS and serve with a suitable certificate; the package does
  not configure either. The session token
  travels in the request body, not a cookie, so cross-site requests cannot ride on it.
- **Tests never need the root password.** The browser tests create a temporary rpcd session over ssh and grant
  it the permissions declared in the repository's ACL fragments (`tests/TestSession.ps1`). This exercises those
  declarations, not the installed ACL files or the actual root login configuration. The session is destroyed when the test ends.

## Configuration changes

System settings, DHCP, DNS, Dynamic DNS, Wi-Fi, Devices and Interfaces (which holds the bridges and the VLAN tables), WireGuard, Firewall, the static routes of Routing and the Traffic settings change the router, and set the pattern every later editing page follows. The signed-in login (root) may write; a login that may not (`can('uci', 'set')` is false) gets the same
page with every control disabled and a note saying why.

Configuration backup and restore is a separate flow: it streams a `sysupgrade` archive instead of staging UCI
changes. Restore requires an explicit confirmation and reboot and cannot use rpcd's 30-second UCI rollback window,
so the UI tells the administrator to keep another way to reach the router and a current backup.

**Flow** (all of it is rpcd's `uci` object, wrapped by `www/js/core/uci.js`; pages call `applyChange()`, not the
single steps):

1. **Stage.** `uci.set`, `uci.add`, `uci.delete` and `uci.order` (the sections of a config in a new order; the firewall rules use it) write into the session's staging area; the configuration on
   flash is untouched. rpcd keeps the staging area **per session**, so a second session never sees it.
   `uci.get` reads a whole config. The network config (keys and passwords in its interface sections) is never read with it: the pages that edit part of it read `flab.network config`, which leaves the secrets out (`core/netconfig.js`), and their ACL does not grant `uci get` on `network`.
2. **Review.** `uci.changes()` lists what is staged and `uci.pending()` counts it; `uci.revert()` throws it
   away. `set` takes values as given (rpcd rejects `null`); to remove an option use `uci.delete(config,
   section, [option])`.
3. **Apply.** `uci.apply()` commits the staged changes, reloads the affected services (procd reload
   triggers, for example `system` and `sysntpd` on a `system` change) and starts a countdown
   (`APPLY_TIMEOUT_S`, 30 s; a page may set its own length through the editor's `timeoutS`, as Devices and Interfaces does with 90 s).
4. **Verify and confirm.** The page reads the config back (which also proves the router is still reachable) and
   then calls `uci.confirm()` within the countdown. If the check fails the page calls `uci.rollback()` at once;
   if the page is closed or the connection is cut, the countdown runs out and rpcd restores the previous
   configuration by itself. That rollback is what makes it safe to edit network and firewall settings remotely.
5. **Clean up.** After any rollback rpcd puts the rolled-back edits back into the session's staging area so
   they can be retried. `applyChange()` attempts to discard them before another save, and refuses to start
   while anything is staged anywhere in the session (apply would commit it too). Editing pages show the session-wide
   count; their discard button reverts only the configs that page owns, never unrelated changes.

`applyChange(ed, configs, stage, verify)` does steps 1 to 5 and throws an Error whose message says what
happened. Rollback is reported as confirmed only when rpcd acknowledges it; cleanup errors are included, and a lost
confirmation reply with no acknowledged rollback is explicitly uncertain. No mutation is automatically retried.

### Configuration-change limitations

- rpcd applies **all** configs staged in a session. The preflight checks the entire session and fails closed if it
  cannot read that state, but it does not provide a lock against another client using the same token.
- Verification is not an internet connectivity test. Static-route saves compare stored sections and the full FIB
  identity of changed enabled routes on running interfaces; dormant routes may be saved for later.
- A lost confirmation reply is ambiguous: rpcd may have accepted it already. If explicit rollback cannot be
  acknowledged, check the router before retrying; the UI reports that uncertainty and any cleanup failures.
- Native RPCs, including UCI writes, have a five-second request/body deadline; plugin requests allow 27 seconds
  for bounded backend work. Confirmation reserves a native-request deadline within the rollback window.
- Restarting or reloading rpcd loses its in-memory rollback timer. Do not combine configuration applies with package
  changes or service restarts, and retain alternate access.
- The editor does not lock out other administrators or detect every external config change. Avoid concurrent editors
  and keep a console or a second management path for network changes.

**Rules for the page that edits.**
- Describe the options as data (`settings/schema.js`, `dhcp/schema.js`) and keep the model pure
  (`settings/model.js`: the form's draft, validation, the change list, the UCI operations, the read-back check),
  so the page is only controls. Field checks, form rows, the sticky review banner and the draft, save and discard
  logic are shared (`core/fields.js`, `core/forms.js`, `core/ops.js`, `core/editpage.js` and the form rules of `css/app.css`): a
  page creates an editor with `createEditor()`, which also gives it `isPaused` and the notes above the form. The editor takes `timeoutS` (the
  countdown, which the review banner repeats), `settleMs` (how long to wait after the apply before verifying) and `confirmSave` (an async question asked before
  anything is applied; false cancels the save: the Firewall and Devices and Interfaces pages use it for a change that may cut the administrator off). A change plan
  (`core/ops.js`) is a list of `set`, `add`, `delete` and `order` operations; an `add` may carry an `id` that a later `order` uses for the section rpcd named.
- Validate input in the page before staging; `uci` itself has no schema. Show the effect of the edits (the
  review list) before saving, and disable Save while anything is invalid.
- Write only what changed, delete an emptied option instead of storing an empty string, and leave options the
  page does not know untouched.
- Do not poll over unsaved edits: the shell redraws the page on every poll, so `isPaused()` must return true
  while there is something to lose.

**Status.** `core/ubus.js` and `core/uci.js` (including `applyChange`) are unit-tested against a fake transport
(`tests/network/uci.test.mjs`); the suites of the editing pages (System settings, DHCP, DNS, Dynamic DNS, Wi-Fi, Ethernet VLANs, Devices and Interfaces (with the bridges), WireGuard, Firewall, Static routes and the Traffic settings) test their models and drive the whole flow in a
browser against a mock router. The real path was exercised against the router with the System settings model and
`applyChange`,
restoring the configuration afterwards: a confirmed change (zone, description, log port, NTP servers and
switch), the removal of options, a custom zone rule, a forced rollback and the countdown rollback of an
unconfirmed apply. The Wi-Fi, Ethernet VLAN, Devices and Interfaces, WireGuard, Firewall, Static routes and Traffic settings editors are exercised through their suites against mock routers only; the suites block every write on the real router.
