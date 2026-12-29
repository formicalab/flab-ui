# Frontend

## Browser requirements

The UI ships native ES modules without transpilation or a bundler. It uses BigInt for IP addresses, optional
chaining, `Array.prototype.at`, `structuredClone` and native `<dialog>`. Use a current browser; the automated browser
suites use Edge. No browser compatibility matrix is established yet. HTTPS is required operationally for credentials;
clipboard and WebCrypto capabilities also depend on the browser and secure context. WireGuard has a JavaScript X25519
fallback, but key generation still requires `crypto.getRandomValues`.

The shell enforces a Content Security Policy through `<meta http-equiv>`: scripts, styles, fonts and ubus
connections are same-origin, data URLs are allowed only for images, and objects are blocked. Inline scripts and
event-handler attributes are forbidden. The router's web server sends no response headers, so another site can frame
the sign-in page unless a fronting proxy or the site configuration adds them (the package does not modify an existing
uhttpd listener). Recommended headers for `/flab/` and its assets:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
X-Frame-Options: DENY
```

Every RPC request sends `Content-Type: application/json`, so a fronting reverse proxy can reject `POST /ubus` requests with any
other content type to block cross-origin simple-POST requests.

## Boot and routing (`js/core/app.js`)

`app.js` routes and keeps the session; `frame.js` draws the frame around every page, and `pagerunner.js` runs the page on show.

- `vendor/tabler-theme.min.js` sets the color mode before the first paint; `main.js` then calls `start()` and `watchSession()`.
- Routing is hash based (`#overview`, `#radios`, ...). The first entry in `pages/index.js` is the default. DNS uses `#dns` for the
  resolver and `#ddns` for Dynamic DNS, so refresh and browser navigation preserve the view.
- The shell builds its horizontal Tabler frame once and fills its slots on each route change:
  - `header.navbar` (top row): hostname and model; uptime, load averages (1, 5 and 15 minutes) and the time of the last read; Refresh, Pause and the
    auto-refresh interval (a browser-local override, `core/prefs.js`); the light/dark switch, the pending-changes bell and the user
    menu (language, keyboard shortcuts, Sign out).
  - `header.fl-menu`: the menu of page groups (`Overview`, `Network`, `Security`, `Apps`, `System`), kept on one line by Tabler's
    `nav-overflow`.
  - `.page-header`: group and page title, the view selector (`cmd-view`) and `cmd-left` controls beside it, other controls at the right.
  - `.pinned`: the review banner (errors, warnings, save outcome) and the stat cards.
  - `main#content`: `#page-content`, redrawn on each poll while disposing replaced Tabler widgets (`disposeWidgets()`).
- Keyboard shortcuts (not while typing or in a dialog): `r` refreshes, `p` pauses or resumes, `/` focuses the page filter, `?` lists them.
- `page.load()` fetches data and `page.view(data, rerender)` returns nodes. `load()` repeats every `page.interval` ms (a function
  gives a period that is re-read before each poll) unless `page.isPaused()` is true. A poll is skipped while the previous one runs and
  while the tab is in the background. Only the newest request counts: a late or superseded reply is dropped, as is a poll reply that
  arrives after the page became paused (so a slow router cannot rebuild a form under the user); an explicit reload is always applied.
  `page.teardown?.()` runs when the route is left or the user signs out. A redraw keeps the focused control and the scroll position of
  tables and lists, and a poll waits while a menu of the page is open.
- Page code is loaded on demand after sign-in (successful imports are cached; stale navigation results are rejected).
- An `AuthError` from the load path returns the user to the sign-in screen ("Session expired"); action handlers must trigger that
  path or show their own session error.

### Browser cache

uhttpd sends no `Cache-Control` header for static files, and packaged files carry a reproducible-build modification time (often
1970), so a browser may keep a file for a very long time. `core/freshness.js` (called once per page load, after sign-in) fixes this:

- `flab.system build` returns `id`, a hash of every file's path, size, modification and status-change time under `/www/flab`, and the
  list of files;
- when `id` differs from the one in `localStorage` (`flab.build`), every file is requested again with `cache: 'reload'`. Only when
  every body has downloaded is the new `id` stored and (except on the first run in this browser) the page reloaded. A failure keeps the
  old `id`, so the next start retries.

The status-change time moves on every write, so installs, upgrades and `-Action Sync` are all noticed. Code cached from a version
without this check cannot run it: after upgrading from one, reload once with Ctrl+F5.

## Page contract

Every page is a plain object, default-exported from its module (full text in `js/pages/index.js`). Its navigation
metadata (`id`, `label`, optional `title`, `icon`, `group`, `order`, `nav`) lives in the registry entry in `pages/index.js` (Overview
and System settings) or in the feature package's manifest under `www/modules/`. The menu is ordered by group (Network, Security, Apps,
System) and then by `order`; that is the only place the order is written.

| Member | Required | Meaning |
|---|---|---|
| `interval` | yes | Auto-refresh period in ms, or a function that returns it |
| `load()` | yes | Async; returns the page data, usually one ubus call |
| `view(data, rerender)` | yes | Returns an array of DOM nodes |
| `controls({ rerender, reload })` | no | Returns `{ nodes, update?(data) }`; controls persist across refreshes |
| `isPaused()` | no | Return true to suspend auto-refresh |
| `onRefresh()` | no | Called on the shell's Refresh button, before the page loads again |
| `teardown()` | no | Called when the user leaves the route or signs out |

`aliases` maps old route names to the page that serves them (`bridges` → `interfaces`, `wifi` and `mesh` → `radios`, `uhttpd` →
`settings`), so bookmarks keep working. A manifest entry may carry `tab` (opens that tab of its module). A manifest's `module` must
be `./<folder>/index.js` with a lower-case folder name.

**Links between pages** go through `pages/index.js`, without importing the other page: `installed(id)` says whether to offer the link,
`openPage(id, request)` opens it and hands `request` to the page module's `receive()`, and `openTool()` is the same for the Toolbox.

**State that must survive refreshes** (filter text, sort order, selected item, paused flag, scroll position) lives in a
module-level `state` object in the page, never in the DOM. The controls are created once per route; only `<main>` is redrawn, so
typing in a filter box is never interrupted.

## Core building blocks

- **`h(tag, props, ...children)`** (`dom.js`) builds elements from properties and text nodes only, so router data is never parsed
  as HTML. Never use `innerHTML` with data. `svgEl()` is the SVG equivalent; `onEnter(fn)` and `onActivate(fn)` are keydown
  listeners for Enter (and Space) on the focused element; `disposeWidgets(root)` disposes Tabler instances before a DOM replace.
- **`sections.js`**: `createSections()`, Tabler's settings layout for pages with several sections: the list at the left, the picked
  one at the right, every panel kept in the page so that its controls can be checked, and a red dot on a section with an error.
- **`ui.js`**: `card`, `cardHead` (header with avatar, title, subtitle and actions), `statCard`/`statCards`, `table`, `sortHead`,
  `datagrid`, `extraOptions` (read-only list of options without a control), `badge`, `rollbackBadge`, `alert`, `accordion`,
  `trend`, `ring`, `spinner`, `emptyState`, `button`, `iconButton`, `settingsButton`, `closeButton`, `linkButton`, `healthBanner`, `muted`, `mono`.
- **`controls.js`**: `searchControl`, `selectControl`, `tabsControl`, `pauseControl` and `toggleControl` bind to a page's `state`.
  `tabsControl` shows 2–4 plain views as a segmented control on wide screens and a drop-down on narrow ones or for more or grouped
  views; the shell puts it beside the title, while filters and selectors go at the right.
- **`format.js`** formats bytes, rates, durations and numbers; `ip.js` parses and compares IPv4 and IPv6 addresses and subnets as
  BigInt.
- **`forms.js`, `fields.js`, `ops.js`, `editpage.js`**: what the editing pages share; see
  [Configuration changes](architecture.md#configuration-changes).
- **`modal.js`, `drawer.js`, `action.js`**: `openDialog()` (native `<dialog>` in Bootstrap's modal markup), `openDrawer()` (a side panel that
  leaves the page usable, closed by Escape or a route change), and `actionDialog()` / `confirmDialog()` / `toast()` (see UI conventions). `clipboard.js` copies values, `download.js` saves files, `qr.js`
  draws QR codes.
- **`backnav.js`**: history entries for views that do not change the route, so Back closes a drawer or returns from an in-page jump
  (`pushEntry(restore)`). Use it for every in-page move the user expects Back to undo.
- **`rates.js`**: `createTracker()` turns cumulative counters into per-second rates. A series restarts after a gap, a counter that
  goes backwards counts as zero, and `keep()` drops keys that disappeared.
- **`stations.js`**: `stationTotals()` turns the per-client byte counters of Wi-Fi interfaces into per-interface running totals
  (for WED, where the interface counters miss offloaded traffic); `stationBytes()` sums the connected clients' counters.
- **`ubus.js`**: `ubus(object, method, args)`. JSON-RPC `-32002` means an expired session or an ACL denial, so it asks
  `session.access` which: `AuthError` or `AccessError`. `optional(promise)` resolves to `null` only for ACL or missing
  object/method errors. `can(object, method)` answers from the ACLs returned at sign-in. Native requests have a 5 s timeout, plugin
  requests 27 s; mutating requests are not retried.
- **`uci.js`**: the only code that calls rpcd's `uci` object. Pages call `applyChange()`, not the single steps.
- **Sign-in and session**: the sign-in screen leaves the user name empty and keeps it after a wrong password, and reports each
  sign-in and refusal to the router's log (see [Logs](pages/logs.md#sign-ins)). The session id and ACLs live in `sessionStorage`. It
  expires after 900 s without RPC activity (polling keeps it alive; a paused page does not poll), and the shell warns a minute before
  with "Stay signed in". The shell also enforces an 8-hour maximum age (`SESSION_MAX_AGE_S`). Sign out clears local storage at once
  and destroys the router session. Tests: `tests/shell/session.test.mjs`.

## Styling

- **Tabler 1.8.6** (MIT, vendored in `www/vendor`, Bootstrap 5.3 based) is the whole look: CSS, JavaScript and theme script. Build
  pages from Tabler's components and utility classes as [docs.tabler.io/ui](https://docs.tabler.io/ui) documents them; never invent a
  class, check that it exists in `tabler.min.css`.
- **One stylesheet.** `www/css/app.css` holds only what Tabler has no class for (the pinned block, native dialogs, reading sizes,
  the drawer, the form-field layout, the code editor and viewer). Pages have no stylesheet of their own.
- **Icons** are Tabler Icons 3.62.0: `tools/gen-icons.mjs` generates the sprite from `tools/icons.json` (the name a page uses, mapped to a
  Tabler icon); `core/icons.js` draws `icon(name, px)`.
- **Light/dark** follows the user's choice through `data-bs-theme`; use Tabler's color classes (`text-*`, `bg-*-lt`, `badge`,
  `status-*`), never hard-coded colors.
- **Layout:** on a roomy screen the top row, menu, title, stat cards and banner stay pinned (`.fl-pin`); on a small one only the top
  row and banner do. The cards below are `row row-cards` columns.
- Tabler upper-cases table headers and `subheader` text with CSS, so `innerText` reads upper case in browser tests.

## UI conventions

This is the one place that says how shared UI looks and behaves.

- **Buttons.** `button(label, iconName, onclick, cls = 'btn-outline-secondary', props)` from `core/ui.js`, not by hand.
  `btn-primary` is the primary action; an icon-only button needs a `title` and an `ariaLabel`. Labels and headers are sentence case,
  American English.
- **Feedback and progress.** Tabler alerts (`alert()`) for status, `.table-responsive` for wide tables, `.progress` with
  `role="progressbar"` and ARIA values for measurable bars, `spinner()` for loading.
- **Actions on the running router** (restart or stop a service or radio, cut a tunnel, disconnect a client) use `core/action.js`:
  `actionDialog()` asks, shows progress and then the outcome in one dialog; an action that needs no question reports with `toast()`
  in a corner. A yes/no question alone is `confirmDialog()`. Saving the configuration is `core/editpage.js`: its rollback countdown and outcome also show in the bell, on any page.
- **Risky saves** are confirmed with one dialog: an editor returns the reasons from `risks(base, draft)`.
- **Side panels** that keep what is typed until their button is pressed pass `guard: true`, so × and Escape ask before discarding it.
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

  A new icon is one more line in `tools/icons.json`; `node tools/gen-icons.mjs <unpacked @tabler/icons package>` regenerates the
  sprite.
- **Text size.** Nothing that is read is smaller than 13px: `.small` is raised to 13px in `app.css`, explanatory text is 14px, and
  only badges, buttons and uppercase labels stay at 12px. Do not set font sizes in a page. Keep SVG text at 10 units or more.
- **Checkboxes, radios and switches** are Tabler's `form-check` / `form-switch`.
- **Sections, not folds.** Group content with `core/sections.js`, cards or drawer headings, not expanders. The one accordion is the
  Toolbox's output part. A `<details>` is only for what most readers skip: raw or low-level facts (the kernel's answer, IPsec
  protocol and kernel details), help text, scoring rules and the rest of a long list.
- **Page composition.** Summary and live status come before editable configuration. Empty states offer a next action.
- **Notes and banners.** `note(kind, text)` (`bad`, `warn`, `ok`, `info`) for a line about a form or action,
  `healthBanner(findings, okText)` for what needs attention, `emptyState(text)` for an empty list, badge kinds `success`,
  `warning`, `danger`, `info` for status pills.
- **Sortable tables.** Build sortable headers with `sortHead(label, dir, onclick, opts)` (Tabler's `.table-sort`, sets `aria-sort`).
- **Legends** sit at the top of the card or section they explain, so the key is read before the data.
- **Traffic on diagrams** is always moving round dots ("packets") on a line, from `packets(d, { both })` in `core/packets.js`;
  never animate dashes or bars. A two-way link (tunnel, BGP session, call) gets dots in both directions, a one-way path in its
  direction. A link that carries nothing has no dots: it is static (dashed when down or on hold).
- <a id="files-as-text"></a>**Files as text** (configuration files, scripts) are shown with `codeEditor()` from
  `core/codeeditor.js`: line numbers and colors from the page's highlighter (tokens per line that join back to the line).
  - Without `onInput` it is read only: it says why, and has a **Check** button when the router can check the file
    (`onCheckFile`). It shows the file as it is on the router, never a summary.
  - With `onInput` it edits the page's draft. A changed text is checked once typing pauses (`check`, each text once);
    errors and warnings mark their lines. Without a checker it says the text is not checked.
  - The change goes into the pending bell with `fileChange()` of `core/filedraft.js` (lines added and removed, **View
    changes**); Discard edits restores the file. `checkProblems()` makes a check's errors block Save; warnings do not.
  - The save sends the text the editor started from (`base`); the router refuses when the file changed since, and
    checks the text again before writing it.
