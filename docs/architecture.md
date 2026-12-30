# Architecture

flab-ui is a static single-page app served by `uhttpd`, talking to the router through the
standard `ubus` JSON-RPC endpoint and a few small `rpcd` ucode plugins.

> **Hard rule: standalone.** flab-ui must never depend on the ubus objects or libraries of another web UI. Read data
> directly from `swanctl`, `asterisk`, `netifd`, `procd`, `nft`, `wg`, sysfs, the kernel (`ip`, `iw`, `hostapd_cli`) and `uci`. rpcd's
> own `uci` object (staged edits, apply with rollback) is part of rpcd and is what configuration changes use.

It is installed as the `flab-ui` package (see [OpenWrt package](package.md#openwrt-package)) and signs in with the router's own
`root` login; it creates no login of its own. Overview, Asterisk, UPS, Services, Metrics, Toolbox and Logs never edit UCI configuration. The other pages do,
each in its own configs (see [the ACL fragments](backend.md#acl-fragments)). Some pages also run actions on the router (for example IPsec tunnel
control, BGP peer actions, Asterisk reloads, UPS commands and [Services](pages/services.md) control).

## Architecture at a glance

```
Browser (ES modules, Tabler 1.8.6, no build step)
   |  HTTPS POST /ubus   {"jsonrpc":"2.0","method":"call","params":[sid, object, method, args]}
   v
uhttpd  (ubus_prefix '/ubus', static files from /www/flab)
   |  ubus
   v
rpcd ---- built-in objects:  session, system, network.interface, service, uci (configuration changes)
   |
   '----- ucode plugins (this repo): flab.asterisk, flab.backup, flab.bgp, flab.certs, flab.cloudflared, flab.ddns,
                |                    flab.diag, flab.dns, flab.firewall, flab.ipsec, flab.logs, flab.mesh, flab.metrics,
                |                    flab.network, flab.radio, flab.routing, flab.sensors, flab.services, flab.squid,
                |                    flab.system, flab.traffic, flab.ups, flab.wifi, flab.wireguard
                |  import
                v
        shared ucode modules: flab.util, flab.exec, flab.redact, flab.worker, flab.vici, flab.jobs, flab.diag-jobs,
                              flab.diag-validation
                |
                v
   swanctl · birdc · asterisk · nft · wg · ip · hostapd_cli · iw · logread · netifd · uci · sysfs · ...
```

The installed frontend is modular. `flab-ui-base` always provides the shell, shared assets, Overview and System
settings. Feature packages install page assets, rpcd plugins and ACLs, and one JSON manifest under
`/www/flab/modules`. `flab.system modules` discovers the manifests and the shell registers only those
installed features. `flab-ui` is the metapackage for the complete installation.

Design principles:

- **No build step, no framework.** Plain ES modules and CSS, small enough to run from the router's RAM.
- **Thin server, rich client.** Plugins return sanitized JSON; the browser does all presentation.
- **Everything is discovered at run time.** Ports, bridges, radios, tunnels, zones and peers come from the
  router on every poll; nothing is hard-coded to one board.
- **The router's own login.** rpcd gives root read and write `*`, which means every ACL group installed on the router; the fragments in
  `rpcd/acl.d` add the flab-ui calls to it.
- **No secrets leave the router.** Plugins whitelist fields; key material is never forwarded, and log lines
  that look like secrets are redacted.
- **On-demand lookups only.** The **Client 360°** drawer (`core/clientdrawer.js`) resolves OUI vendors (`api.maclookup.app` / `api.macvendors.com`)
  and peer names (reverse DNS) only when a client is opened, and **Traffic → Connections** looks up the names of the addresses on show (the table's first 100 rows, the busiest destinations); device lists never trigger external lookups.

## Repository layout

```
flab-ui/
  README.md, LICENSE
  docs/                      This documentation (start at docs/README.md); one file per page under docs/pages/
  tools/                     gen-icons.mjs + icons.json (icon sprite), gen-zones.py (time zones), package.ps1 (sync, deploy, release; see Package),
                             package-test.sh (OpenWrt package test.sh), feed-makefile.mjs (generates the OpenWrt Makefile from the manifests),
                             check-openwrt-feed.mjs (stages and checks the feed package), artifact-manifest.json (source-to-install contract)
  .github/workflows/         ci.yml (fast checks on push and pull request), release.yml (hosted APK build and publish)
  tests/                     One folder per suite, run-pure.mjs, run-all.ps1 and shared helpers (see Testing)
  www/                       Static site, installed to /www/flab
    index.html               Shell page: vendor CSS and JavaScript, css/app.css and js/main.js
    i18n/it-IT.json          Optional Italian language pack (`flab-ui-i18n-it`), discovered at run time
    modules/*.json           One manifest per feature package: the pages it registers and what its package installs
    vendor/                  Tabler 1.8.6, Tabler Icons 3.62.0 sprite and qrcode.js (qrcode-generator 2.0.4)
    css/app.css              The one stylesheet: the few rules Tabler has no class for
    js/
      main.js                Entry point: start() and watchSession()
      core/                  Modules shared by all pages
        app.js               Shell: hash routing and the session around the pages
        frame.js             The frame around every page: top row, menu, page header (with bell.js and refreshbar.js)
        pagerunner.js        Runs a page: controls, load, redraw in place, polling
        sessionnotice.js, shortcuts.js   The session warning; keyboard shortcuts
        ubus.js              ubus JSON-RPC transport, session, AuthError, AccessError, optional(), can()
        uci.js               The only wrapper for rpcd's `uci` object (staging, order(), apply with rollback, applyChange())
        netconfig.js         The network config without its secrets, from `flab.network config`, shaped like a `uci get`
        editpage.js          createEditor(): draft, review banner, save/discard and notes of every editing page
        forms.js, fields.js  Form rows and the review banner; pure field readers, checks and UCI change helpers
        ops.js               stageOps(): a change plan (set / add / delete / order) as staged uci calls
        sections.js          createSections(): Tabler's settings layout
        ui.js, controls.js   Cards, stat cards, tables, badges, buttons; command-bar controls
        drawer.js, modal.js, action.js, backnav.js, focus.js, clientdrawer.js   Side panel, dialog, actions, Back-button history, focus restore, Client 360°
        codeeditor.js, lex.js  The text editor of configuration files and the tokenizer of its highlighters
        dom.js               h() and svgEl() builders, byId(), sleep(), onEnter(), onActivate(), disposeWidgets()
        format.js, ip.js, rates.js, prefs.js, i18n.js, theme.js, icons.js, login.js, freshness.js, download.js, clipboard.js, qr.js
        stations.js          Wi-Fi traffic from the stations' byte counters (WED)
        netifd.js            How netifd's interfaces read (protocol, device they sit on), for Devices and Interfaces and the Overview map
        wifiguide.js         The Wi-Fi guide dialog: generations, security terms and how the client score is computed
        packets.js, path.js  Moving packet dots; a packet's path drawn as stops and lines
        fan.js               The fan-out map of the Routing page and the Overview: a hub, a card per row and the lines between them
      pages/
        index.js             Page registry and page contract (read this first)
        <page>/index.js      One folder per page; pure logic in *model.js files, views and editors beside them.
                             connected/ is hosted by interfaces/ (a view of Devices and Interfaces), wifi/ is the editor used by radios/,
                             routing/bgp/ is the BGP tab
  rpcd/
    ucode/flab.<name>.uc     rpcd plugins  -> /usr/share/rpcd/ucode/
    acl.d/flab-<name>.json   ACL fragments -> /usr/share/rpcd/acl.d/
    lib/flab/*.uc            Shared ucode modules -> /usr/share/ucode/flab/
```

## Security model

- **The router's own login.** The UI signs in with rpcd's `session login` as `root`. flab-ui creates no login and changes no rpcd configuration.
  The ACL fragments (in `/usr/share/rpcd/acl.d`) list the calls of its pages; root's `*` already covers every installed fragment, so they can never
  grant more than root already has, and nothing about it persists in `/etc/config/rpcd`.
- **What protects the router** is therefore the root password, HTTPS, the ACL fragments (each grants exactly the calls and uci configs of its
  page) and the care the pages take: input is validated before it is staged, changes use rpcd's rollback timer,
  and recognized stored secret options are filtered (see [Secrets](backend.md#secrets)). Custom options
  and free text are not a guaranteed secret-free boundary; typed or browser-generated credentials necessarily
  exist in the browser.
- **Session.** The session id and the ACLs rpcd returned live in `sessionStorage` (this tab only, unless browser session restoration restores it).
  The session expires after 900 s without RPC activity, and the page also ends it 8 hours after sign-in (`SESSION_MAX_AGE_S`), which bounds a
  browser left signed in, not a copied token. Sign out destroys it on the router and clears the local copy even if that call fails.
- **Deployment assumptions.** The sign-in is sized for a web interface reachable only from networks the administrator trusts (LAN, VPN peers).
  Ports 80/443 must not be open on the WAN zone, and every other zone that accepts input (a guest or IoT network, for example) is a place from which
  the root password can be guessed. That is not enough for a router reachable from the Internet or from untrusted devices: there, add rate limiting
  in the firewall, a login that throttles by client address, the response headers below and, if possible, a limited account instead of root.
- **What this does not do.**
  - *No protection against password guessing.* rpcd's `session login` has no delay or lockout, and nothing on the router logs a web sign-in, so the
    sign-in page reports its own sign-ins and refusals ([Logs](pages/logs.md#sign-ins)). That is an audit trail, not a defense.
  - *Not tamper-resistant.* The UI is plain files served over TLS, and the package is unsigned (`apk add --allow-untrusted`). Anyone who can write to
    `/www/flab` or the web server's configuration can change the sign-in page, and script injection or a malicious browser extension could read the
    session id.
  - *No headers from the router.* The Content Security Policy is a `<meta>` tag, so nothing stops another site from framing the page unless a
    fronting proxy adds headers (see [Browser requirements](frontend.md#browser-requirements)).
  - *Everything is root.* The ACL fragments document what the pages call but do not limit root.
- **Known exposure.** The editing pages list and edit the options of their configs for anyone who can sign in as root. Plugins run inside rpcd with
  its privileges, which is why they whitelist the fields they return.
- **On-demand operations.** Service control, DDNS actions, the cable test and the diagnostic tools run programs on request; these are not protected by
  UCI rollback. Service control never takes a command (see [Services](pages/services.md)). The ACL grants no generic `file exec`.
- **Transport.** Configure uhttpd to redirect HTTP to HTTPS with a suitable certificate; the package configures neither. The session token travels in
  the request body, not a cookie, so cross-site requests cannot ride on it.
- **Tests never need the root password** (see [Testing](testing.md#running)).

## Configuration changes

The editing pages (System settings, DHCP, DNS, Dynamic DNS, Wi-Fi radios, Ethernet ports, Devices and Interfaces with its VLAN tables, WireGuard,
IPsec, Firewall, Static routes, Traffic settings, Cloudflare Tunnel and Squid) set the pattern every later editing page follows. A login that may not
write (`can('uci', 'set')` is false) gets the same page with every control disabled and a note saying why.

Configuration backup and restore is a separate flow: it streams a `sysupgrade` archive instead of staging UCI changes. Restore requires an explicit
confirmation and reboot and has no rollback window, so keep another way to reach the router and a current backup.

**Flow** (all of it is rpcd's `uci` object, wrapped by `www/js/core/uci.js`; pages call `applyChange()`, not the single steps):

1. **Stage.** `uci.set`, `add`, `delete` and `order` write into the session's staging area; flash is untouched, and another session never sees it.
   `uci.get` reads a whole config, except for configs with secrets (see [Secrets](backend.md#secrets)).
2. **Review.** `uci.changes()` lists what is staged and `uci.revert()` throws it away. `set` rejects `null`; remove an option with
   `uci.delete(config, section, [option])`.
3. **Apply.** `uci.apply()` commits the staged changes, reloads the affected services and starts a countdown (30 s by default; 45 s when System
   settings change `uhttpd`, 90 s for the network editor shared by Devices and Interfaces and Ethernet ports).
4. **Verify and confirm.** The page reads the config back (which also proves the router is still reachable) and calls `uci.confirm()` within the
   countdown. If the check fails it calls `uci.rollback()`; if the page is closed or the connection is cut, rpcd restores the previous configuration by
   itself. That rollback is what makes it safe to edit network and firewall settings remotely.
5. **Clean up.** After a rollback rpcd puts the edits back into the staging area. `applyChange()` discards them before another save and refuses to
   start while anything is staged anywhere in the session (apply would commit it too). A page's discard button reverts only the configs it owns.

`applyChange(ed, configs, stage, verify)` does steps 1 to 5 and throws an Error whose message says what happened. Rollback is reported as confirmed
only when rpcd acknowledges it, and a lost confirmation reply is reported as uncertain. No mutation is automatically retried.

### Configuration-change limitations

- rpcd applies **all** configs staged in a session. The preflight checks the whole session and fails closed if it cannot read it, but does not lock
  out another client using the same token.
- Verification is not an internet connectivity test. Static-route saves also compare the kernel routes of changed enabled routes on running
  interfaces; dormant routes may be saved for later.
- A lost confirmation reply is ambiguous: if an explicit rollback cannot be acknowledged, check the router before retrying.
- Native RPCs, including UCI writes, have a five-second deadline; plugin requests allow 27 seconds.
- Restarting or reloading rpcd loses its in-memory rollback timer. Do not combine applies with package changes or service restarts.
- The editor does not lock out other administrators or detect every external change. Avoid concurrent editors and keep a second management path.

**Rules for a page that edits.**
- Describe the options as data (`settings/schema.js`, `dhcp/schema.js`) and keep the model pure (`settings/model.js`: draft, validation, change list,
  UCI operations, read-back check), so the page is only controls. Field checks, form rows, the review banner and the draft, save and discard logic are
  shared: create an editor with `createEditor()`, which also gives `isPaused` and the notes above the form. It takes `timeoutS`, `settleMs` (wait after
  the apply before verifying) and `confirmSave` (a question asked before a risky change is applied).
- Validate input before staging (`uci` has no schema), show the review list, and disable Save while anything is invalid.
- Write only what changed, delete an emptied option instead of storing an empty string, and leave unknown options untouched.
- Do not poll over unsaved edits: `isPaused()` must return true while there is something to lose.
