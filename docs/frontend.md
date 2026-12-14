# Frontend

## Browser requirements

The UI ships native ES modules without transpilation or a bundler. It uses BigInt for IP addresses, optional
chaining, `Array.prototype.at`, `structuredClone` and native `<dialog>`. Use a current browser; the automated browser
suites use Edge. No browser compatibility matrix is established yet. HTTPS is required operationally for credentials;
clipboard and WebCrypto capabilities also depend on the browser and secure context. WireGuard has a JavaScript X25519
fallback, but key generation still requires `crypto.getRandomValues`.

The shipped shell enforces a Content Security Policy through `<meta http-equiv>`: scripts, styles, fonts and ubus
connections are same-origin, data URLs are allowed only for images, and objects are blocked. Local dynamic layout
values may use style attributes, but inline script and event-handler attributes are forbidden. The equivalent
policy should also be sent as an HTTP header by a fronting web server so it is visible to browsers before the
document is parsed.

Recommended response headers for `/flab/` and its assets:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
X-Frame-Options: DENY
```

`frame-ancestors` is valid only in an HTTP response header, so the equivalent meta policy cannot enforce it. The router's own web server sends none of these headers, so
until a proxy or the server configuration does, another site can frame the sign-in page and the policy exists only as the meta tag.
The package deliberately does not modify an existing uhttpd listener; apply these headers in its site configuration
or on the trusted reverse proxy that fronts it. Every RPC request also sends `Content-Type: application/json`, so a fronting
reverse proxy can reject `POST /ubus` requests with any other content type to block cross-origin simple-POST requests.

## Boot and routing (`js/core/app.js`)

- `vendor/tabler-theme.min.js` sets the initial color mode in `index.html` before the first paint; `main.js` then calls `start()` and `watchSession()`.
- Routing is hash based (`#overview`, `#radios`, ...). The first entry in `pages/index.js` is the default.
  The merged DNS page uses `#dns` for the resolver and `#ddns` for Dynamic DNS, so refresh and browser navigation
  preserve the selected view.
- The shell (`ensureShell()`) builds its horizontal Tabler frame once and fills its slots on each route change:
  - `header.navbar` (the top row): router hostname and model at the left; at the right the uptime, load average and
    `Updated hh:mm:ss` timestamp, followed by the shell's own Refresh button (`page.onRefresh()` runs with it), the
    page's Pause button (`cmd-pause` from `pauseControl`) and a separate auto-refresh interval dropdown (`cmd-interval`,
    showing the active page's period and offering browser-local overrides via `core/prefs.js`), the light/dark switch,
    the pending-changes bell and the user menu (showing the signed-in account and role, plus Sign out).
  - `header.fl-menu`: the horizontal menu bar of page groups (`Overview`, `Network`, `Security`, `Apps`, `System`), kept on
    one line by Tabler's `nav-overflow` and collapsing behind the navbar toggle on narrow screens.
  - `.page-header`: the group pretitle and page title at the left, the view selector (`cmd-view`) and `cmd-left` controls
    beside it, and the page's other controls (`actions`) at the right.
  - `.pinned`: the sticky review-banner slot (`.fl-banner`, errors/warnings/save outcome) and the stat-card row (`.fl-summary`).
  - `main#content`: `#page-content`, redrawn on each poll while disposing replaced Tabler widget instances (`disposeWidgets()`).
- Keyboard shortcuts (when not typing in a field or inside an open dialog): `r` refreshes, `p` toggles Pause/Resume, and `/` focuses the visible page filter.
- `page.load()` fetches data, `page.view(data, rerender)` returns nodes. A `setInterval` repeats
  `load()` every `page.interval` ms (a page that gives `interval` as a function gets a chained `setTimeout` instead,
  re-reading the period before each poll) unless `page.isPaused()` is true. A poll is also skipped while the previous
  one is still running and while the browser tab is in the background (the tab refreshes when it is shown again).
  Only the newest request counts: a late reply that was overtaken, or one for a page that was left, is dropped. A
  poll's reply is also dropped when the page became paused while it was on its way (the user clicked into a form or
  started an edit), so a slow router cannot rebuild a form under the user; an explicit reload (a save, Refresh) is
  always applied. Leaving a route or signing out calls `page.teardown?.()` so page-owned timers stop immediately.
- The registry contains the rendered navigation metadata and dynamic imports. The shell uses its label, title and icon
  as the single source of truth, loads the selected page only after sign-in, caches successful imports and rejects
  stale navigation results. There is one stylesheet for every page (`css/app.css`).
- An `AuthError` from the shell's load path returns the user to the sign-in screen ("Session expired"); action
  handlers must explicitly trigger that path or display their own session error.

### Browser cache

uhttpd sends no `Cache-Control` header for static files, and the packaged files carry a reproducible-build
modification time (often 1970). A browser may then reuse a file it has for a very long time (months, even years) without asking the router, so after an
upgrade it keeps showing the old pages. `core/freshness.js` (called once per page load by `core/app.js`, after sign-in)
removes that problem:

- the router's `flab.system build` returns `id`, a hash of every file's path, size, modification time and status-change
  time under `/www/flab`, and `files`, the list of those files;
- the browser compares `id` with the one in `localStorage` (`flab.build`). When it differs, every file is requested
  again with `cache: 'reload'`, which replaces the cached copy. Each complete response body must finish downloading
  before the new `id` is stored and, unless this is the first run in this browser, the page reloads so the new code
  runs. A failed status or interrupted body leaves the stored `id`, so the next start retries; a router that cannot
  answer leaves the page as it is.

The status-change time moves whenever a file is written, so every install, upgrade and `-Action Sync` is noticed
even when the size and modification time do not change. Code cached before this check existed cannot run it: after
upgrading from such a version, reload once with Ctrl+F5.

## Page contract

Every page is a plain object, default-exported from its module (full text in `js/pages/index.js`). Its navigation
metadata (route `id`, `label`, optional `title`, `icon`, `nav`) is not part of the object: it lives in the registry
entry in `pages/index.js` (Overview and System settings) or in the feature package's manifest under `www/modules/`.

| Member | Required | Meaning |
|---|---|---|
| `interval` | yes | Auto-refresh period in ms, or a function that returns it (read again before each poll: a page whose views poll at different rates can use it) |
| `load()` | yes | Async; returns the page data, usually one ubus call |
| `view(data, rerender)` | yes | Returns an array of DOM nodes |
| `controls({ rerender, reload })` | no | Returns `{ nodes, update?(data) }`; controls persist across refreshes |
| `isPaused()` | no | Return true to suspend auto-refresh |
| `onRefresh()` | no | Called when the user presses the shell's Refresh button, before the page is loaded again (a page that reuses an answer for a while drops it here) |
| `teardown()` | no | Called when the user leaves the route or signs out, so page-owned timers stop immediately |

`aliases` (exported next to `basePages`) maps a route name to the page that serves it (`bridges` → `interfaces`, `wifi` and `mesh` → `radios`); `core/app.js` replaces the hash, so a bookmark keeps working. A manifest entry may carry `tab` (opens that tab of its page module) or `activation: 'toolbox'` (hands over a pending `openTool` request); the shell calls the resulting `activate(module)` once the page module is imported. A manifest's `module` must be `./<folder>/index.js` with a lower-case folder name; anything else is ignored.

**State that must survive refreshes** (filter text, sort order, selected radio, paused flag, scroll
position) lives in a module-level `state` object in the page, never in the DOM. The controls are created
once per route; only `<main>` is redrawn on refresh, so typing in a filter box is never interrupted.

## Core building blocks

- **`h(tag, props, ...children)`** builds elements from properties and text nodes only. Router data is
  therefore never parsed as HTML. Never use `innerHTML` with data (`core/` uses no `innerHTML` at all; icons and QR codes
  are built with `document.createElementNS`). `dom.js` also has `onEnter(fn)` and `onActivate(fn)`, keydown
  listeners for Enter (and Space) that act only when the element itself has focus: use them instead of testing `e.key` by hand,
  and `disposeWidgets(root)` to dispose Tabler component instances before replacing DOM subtrees.
- **`sections.js`**: `createSections()`, Tabler's settings layout for a page with several sections (System settings, the Overview, the DNS resolver, DDNS, DHCP, Routing, BGP, Traffic, Asterisk, Wi-Fi radios, Firewall, IPsec, WireGuard): the sections listed on the left, the one picked shown on the right, every panel kept in the page so that its controls can be checked, and a red dot on a section that holds an error. A section is a card with a body (`panel`) or a stack of ready-made cards (`panelOf`).
- **`ui.js`** components: `card`, `cardHead` (a card header with an avatar, title, subtitle and actions), `statCard`/`statCards` (Tabler's stat cards: an avatar, a label, a value and a line of context), `table`, `datagrid` / `datagridItem` (Tabler's datagrid of labeled facts: `[label, content, wide]` rows, `width`, `padding` and `cls`; an item takes `tooltip`, `note` and `wide`), `extraOptions` (the read-only list of the options of a section that a page has no control for), `badge` (soft pill: `success`,
  `warning`, `danger`, `info`), `alert`, `accordion` / `accordionItem` (collapsible sections), `trend` and `ring` (Tabler sparklines), `spinner`, `emptyState`, `button`, `closeButton` (the x of a dialog, drawer or alert), `linkButton` (a button that reads as a
  link), `healthBanner` (findings list or all-clear), `muted` and `mono`
  (inline text), `GRADE_KIND` and `SECURITY_KIND` (badge kinds of the A+ to D security grades and wireless security labels). See
  [UI conventions](#ui-conventions) for `button` and the other shared looks.
- **`controls.js`**: `searchControl`, `selectControl`, `tabsControl`, `pauseControl`, `toggleControl`
  bind to a page's `state` object. A page with 2–4 plain views offers them as a visible **segmented control** (`.nav-segmented`) on desktop (`md+`) with a `<select>` drop-down fallback on narrow screens and for 5+ / grouped views (`tabsControl`). The shell puts the first such view control, and a control that switches what the page shows (class `cmd-view`, the Logs source), beside the title, so
  they do not move from view to view; the controls that change with the view (filters, selectors, a second drop-down of views) are at the right.
- **`format.js`**: `fmtBytes`, `fmtBps`, `fmtLine` (bytes per second as Mbit/s), `fmtDur`, `fmtSpan`,
  `fmtNum`, `fmtRate`, `ipNum`. `ip.js` (`parseAddress()`, `parseCidr()`, `maskPrefix()`, `formatAddress()`: IPv4 and IPv6 as BigInt) is for parsing, validating and comparing addresses and subnets.
- **`forms.js`, `fields.js`, `ops.js`, `editpage.js`**: what the editing pages share (field rows, option
  checks, the review banner, the draft/save/discard logic); see
  [Configuration changes](architecture.md#configuration-changes).
- **`modal.js`, `drawer.js`**: `openDialog()` (a native `<dialog>` in Bootstrap's modal markup) and `openDrawer()` (a
  side panel that leaves the page usable beside it, closed by Escape or a route change); each header lists the options.
  `clipboard.js` has `copyText()` and `copyButton()`; `download.js` has `saveFile()`; `qr.js` draws a QR code as inline SVG (`qrBox()`), importing the vendored encoder only when the first code is shown.
- **`backnav.js`**: history entries for a view a page opens without changing the route. A drawer takes one when it opens (so Back closes it and the page stays; closing it by hand takes the entry away again) and a page makes one for a jump to another tab or context with `pushEntry(restore)`; Back runs `restore` and the page shows the view it left. Use it for every in-page move the user will expect Back to undo (the Asterisk page does it in `visit()`). A link to another route needs nothing: the browser already keeps it.
- **`rates.js`**: `createTracker()` turns the cumulative counters the router reports into per-second rates
  and ratios from successive polls. A series restarts after a gap (polling paused, background tab), a counter
  that goes backwards counts as zero, and `keep()` drops series whose key disappeared. Every page that shows
  live traffic uses it; `pages/ipsec/rates.js` only chooses which IPsec counters to feed it.
- **`ubus.js`**: `ubus(object, method, args)`. A JSON-RPC error `-32002` is ambiguous (expired session
  or ACL denial), so it asks `session.access` to tell them apart: an expired session raises
  `AuthError`; an ACL denial raises `AccessError` naming the object and method. `optional(promise)`
  resolves to `null` for data a page can do without (a missing plugin or ACL) but still raises
  `AuthError`. `can(object, method)` answers from the ACLs returned at sign-in (root's `*` allows everything),
  so a page can disable controls the login may not use.
  `optional()` suppresses only ACL or object/method-unavailable errors. Transport, protocol, timeout and backend
  failures remain visible instead of looking like an uninstalled optional feature.
  An optional fourth argument supplies `timeoutMs`: native/UCI requests are capped at five seconds, plugin requests
  at 27 seconds, including response-body reads. Backend error details from nonzero ubus results are included in the
  exception with a bounded length. Mutating requests are not retried automatically.
- **`uci.js`**: the only code that calls rpcd's `uci` object, see [Configuration changes](architecture.md#configuration-changes).
  `applyChange()` runs a whole change with its safety net; pages should call that, not the single steps.
- The sign-in screen leaves the user name empty (it does not offer `root`) and keeps what was typed after a wrong password. It reports each sign-in and each refused one to the router's log
  (`reportSignin()` in `ubus.js`; the router's side is described under [Logs](pages/logs.md)); that never delays or fails a sign-in.
- The session id, ACLs and timing live in `sessionStorage`; browser session restoration may restore that storage. Login timeout
  is 900 s without RPC activity (`login()` accepts another `timeoutS`), not 900 s from sign-in. Polling keeps the session alive,
  as does any call rpcd accepts. `sessionStatus()` gives the idle time left by the browser's reckoning, and the shell shows a
  notice (`sessionNotice()`) a minute before the end, with a "Stay signed in" button that makes a cheap call. A paused page, such
  as an open editor, does not poll. `login()` also accepts `maxAgeS`, an absolute session age (8 hours, `SESSION_MAX_AGE_S`, unless the
  caller passes another or `null`) that the shell enforces by signing out and destroying the session on the router; no call extends it.
  The page enforces it, so it bounds a browser that was left signed in, not a copied session id. Sign out clears local storage immediately and destroys the router-side session (repeated once if the first
  attempt fails; a "denied" answer means it is already gone); when the router cannot be told, the login
  screen says the session ends by itself after the idle time. Tests: `tests/shell/session.test.mjs`.

## Styling

- **Tabler 1.8.2** (MIT, vendored in `www/vendor`, Bootstrap 5.3 based) is the whole look: its CSS, its JavaScript (dropdowns, collapse, tooltips,
  nav-overflow, sparkline) and its theme script. Pages are built from Tabler's own components and utility classes, marked up as
  [docs.tabler.io/ui](https://docs.tabler.io/ui) documents them (cards, tables, badges, status dots, datagrid, progress, alerts, accordions,
  steps, timeline, empty state, segmented control, sparkline...); never invent a class, check it exists in `tabler.min.css`.
- **One stylesheet.** `www/css/app.css` is the only stylesheet of the app (after Tabler's): the pinned block, the native dialogs, the reading sizes, the side panel (drawer) and the layout of the form fields built by `core/forms.js`. A page has no stylesheet of its own: it is built from Tabler's classes and utilities (for example `core/sections.js` lays its list out with `flex-row flex-lg-column`, and the ports table keeps its last column in view with `position-sticky end-0`).
- **Page tools.** A one-line caption over the content with the filter box at its right (Asterisk's Dialplan, Devices and Interfaces, Connected devices). The box is built once, so typing keeps the focus across the redraws. Controls that belong to one view of a page (the board's density drop-down and its Network-wide settings cogwheel) are built once in the command bar and shown or hidden with the view.
- **Stat cards in one row.** `statCards` wraps by count; a page that wants all its cards in one row at wide widths narrows the set to five with `row-cols-xl-5` (the Board and Connected devices views). With a drawer open the room is smaller than the window and the cards truncate their sub-lines.
- **Drawer panels without folds.** The Interfaces panels show their topics as headings with badges and a legend (`topicItem`, `topicFold` and `advancedSection` in `pages/interfaces/panelparts.js`); the advanced options are a plain block under the essential ones. The New network wizard is a drawer whose last page offers *Open* for the new interface.
- **Link cards.** A stat card can be a link to the section that explains it (`card-link card-link-pop`) and take a history entry with `pushEntry` (see `core/backnav.js`); the Overview does this.
- **Icons** are Tabler Icons: `www/vendor/tabler-icons.svg` is a sprite generated by `tools/gen-icons.mjs` from `tools/icons.json` (the name a
  page uses, mapped to the Tabler icon behind it); `core/icons.js` draws `icon(name, px)` from it.
- **Light/dark** follows the user's choice (the toggle in the top row) through Tabler's `data-bs-theme`; Tabler's colors are `light-dark()`,
  so nothing in the app names a color. Use Tabler's color classes (`text-*`, `bg-*-lt`, `badge`, `status-*`), not hard-coded values.
- **Layout:** the shell (`core/app.js`) is Tabler's horizontal layout: a sticky top row (router identity, uptime, last refresh, Pause and
  Refresh, theme, pending changes, user menu), a menu row of drop-down groups that `nav-overflow` keeps on one line, then the page title with the
  page's own controls, the stat cards and the errors and save outcome of an editing page (its review banner). The pending edits themselves, with Discard edits and Save and apply, are in the bell of the top row, which counts them. On a roomy screen all of it is pinned
  (`.fl-pin`); on a small one only the top row and the banner stay in sight. The cards below are `row row-cards` columns.
- Tabler upper-cases table headers and `subheader` text with CSS; `innerText` therefore reads upper case in browser tests.
## UI conventions

This is the one place that says how shared UI looks and behaves; the other docs and the page docs refer to it.

- **Buttons.** Build them with `button(label, iconName, onclick, cls = 'btn-outline-secondary', props = {})` from
  `core/ui.js`, not by hand. `cls` is a native Bootstrap button variant (`btn-primary` for the primary action) and may
  add page classes; `props` sets other
  element properties (`title`, `disabled`, `ariaLabel`). An icon-only button (empty label) needs a `title` and an `ariaLabel`.
  Labels and headers are sentence case, American English.
- **Feedback and progress.** Use Tabler alerts (`alert()` in `core/ui.js`) for status feedback, `.table-responsive` for wide tables,
  `.progress` with `role="progressbar"` and complete ARIA values for measurable bars, and the shared `spinner()` helper
  from `core/ui.js` for loading states.
- **Icon vocabulary.** A concept uses the same icon on every page (names are the keys of `tools/icons.json`):

  | Concept | Icon |
  |---|---|
  | Remove or discard an item (with a text label) | `trash` |
  | Small icon-only remove-row button (with a title) | `x-lg` |
  | Add | `plus-lg` |
  | Save, confirm | `check2` |
  | Discard edits, revert | `arrow-counterclockwise` |
  | Refresh, reload | `arrow-clockwise` |
  | Edit, settings (a drawer opens) | `gear` (the cogwheel) |
  | Error (`note('bad')`, `healthBanner` level `bad`) | `x-circle` |
  | Warning | `exclamation-triangle` |
  | Security risk (a weak cipher, a risky service action) | `shield-exclamation` |
  | Info, notice | `info-circle` |
  | Success | `check-circle` |
  | Download, upload | `download`, `upload` |

  The navigation icons are in `pages/index.js`. A new icon is one more line in `tools/icons.json`; `node tools/gen-icons.mjs <unpacked @tabler/icons package>` regenerates the sprite.
- **Text size.** Nothing that is read is set smaller than 13px. Tabler's .small (12.25px beside a 14px body) is raised to 13px in css/app.css, and the text that explains (hints under a control, a card's legend, a note) is 14px, the size of the page's own text. Badges, buttons and uppercase labels (table headings, subheaders) stay at 12px. Use small and `text-secondary` for a caption and plain text for a paragraph; do not set a font size in a page. Text inside an SVG drawing (the BIRD flow diagram) is sized in the drawing's units: keep it at 10 or more, which is about 13px at the width the page usually has.
- **Checkboxes, radios and switches** are Tabler's `form-check` / `form-switch`; a page does not restyle them, except for layout.
- **Sections, not folds.** A page does not hide its content behind expanders: its groups are the sections of `core/sections.js`, cards, or the headings of a drawer panel. The one remaining accordion is the Toolbox's output part (`accordion` / `accordionItem` in `core/ui.js`).
- **Page composition.** Summary and live status come before editable configuration when the page combines both.
  Use `page-section-title` to label the transition. Empty states should offer a direct next action (clear filters,
  add the missing item, open Services, and so on) when one exists.
- **Notes and banners.** `note(kind, text)` from `core/forms.js` (kinds `bad`, `warn`, `ok`, `info`) for a line about a form or
  an action, `healthBanner(findings, okText)` for what needs attention on a page, `emptyState(text)` when a page has nothing to
  list, and `badge` kinds `success`, `warning`, `danger` and `info` for status pills.
- **Sortable tables.** Build every sortable column header with `sortHead(label, dir, onclick, opts)` from `core/ui.js` (Tabler's `.table-sort`): unsorted columns show the double chevron (`↕`) so users see they are clickable, and the active column switches to a single directional chevron (`.asc` / `.desc`) with `aria-sort` on the `<th>`.
- **Legends** and "how to read" notes sit at the top of the card or section they explain, so the key is read before the data.

## Page-specific frontend notes

- **IPsec**: `connection.js` renders one card per connection from the backend JSON; `names.js` maps
  strongSwan identifiers to friendly names (`AES_GCM_16`+256 to `AES-256-GCM`); `rates.js` feeds the shared
  tracker with the `xfrmN` interface counters (they survive child SA rekeys), keyed by the backend's
  `conn.key`; `daemon.js` shows daemon state and the score model.
- **Overview**: the sensors and CPU calls are optional, so a missing plugin or ACL hides that section
  instead of breaking the page. `cpu.js` keeps the sample history and builds the CPU card;
  `temperatures.js` builds the temperature cards. A sensor that gives no reading (a Qualcomm Wi-Fi radio that is
  down) is not reported by the plugin and is ignored by the page.
- **Routing**: `index.js` owns the page state, the views and the command bar (the view drop-down, the filters of each
  tab) and loads only the open tab; `model.js` holds the pure parts (address and prefix math, the table overview,
  findings, filtering and sorting, what a lookup answer means, who added a rule); `lookup.js` and `tables.js` build the
  Routes tab cards; `static.js` and `static-model.js` embed static-route editing (in the side drawer of `routedrawer.js`) and a combined configured/kernel
  inventory in the same Routes view. The Toolbox page (`toolbox/`) is separate: `index.js` is the page and exports `openTool`, which the
  lookup answer's buttons use; `diag.js` is the form, job polling and the choice of result view, `diagviews.js`
  the ping, traceroute, DNS, check, comparison and certificate views, `diagmodel.js` the pure parts (the request a form may
  build, the parsers for the classic tools' output, the check's verdict), and the newer tools have a model and a view each
  (`iperfmodel.js`/`iperfview.js`, `dnstracemodel.js`/`dnstraceview.js`, `pathmodel.js`/`pathview.js`, `capturemodel.js`/`captureview.js`) plus `charts.js` and
  `tlsdiagram.js` for the pictures.
  The BGP tab is `bgp/`: `tab.js` composes the sections; `topology.js`, `peer.js`, `routes.js`,
  `announced.js` and `system.js` each export card builders that take the backend data; `util.js` holds the
  per-peer color helpers, AS-path chips and prefix sort key. `config.js` draws the read-only configuration file card and a
  peer's section of it, `actions.js` the per-peer actions (each behind a confirmation dialog) and `routedetail.js` the drawer that
  explains BIRD's choice among the routes of a prefix; their pure parts are `configmodel.js` (the scanner and block finder for
  bird.conf, which knows comments and strings, the names BIRD gives unnamed protocols, the import and export statements of a
  channel, and the review of the file), `routemodel.js` (the selection rules) and `flowmodel.js` (the geometry of the protocols
  diagram, which `flow.js` draws as SVG).
- **Pure models**: `firewall/model.js` (zone matrix) and `firewall/edit.js`, `validate.js`, `plan.js`, `view.js`, `check.js`, `describe.js` (the editor),
  `interfaces/boardmodel.js` (the network board), `interfaces/model.js`, `interfaces/checks.js`, `interfaces/panelmodel.js` and `interfaces/wizardmodel.js` (the network editor),
  `interfaces/vlanmodel.js` (the VLAN editor), `routing/static-model.js` (the static routes), `routing/bgp/configmodel.js`, `routing/bgp/routemodel.js` and `routing/bgp/flowmodel.js` (the BGP configuration, route choice and protocols diagram), `wifi/model.js` and `wifi/channels.js`, `wireguard/model.js`, `wireguard/addr.js` and
  `wireguard/keys.js`, `traffic/settings-model.js`, `logs/entries.js` (log filtering and formatting), `settings/model.js` and `dhcp/model.js` (validation and the
  UCI change plan) and `core/fields.js` (field checks)
  have no DOM access and are unit-tested on their own.
