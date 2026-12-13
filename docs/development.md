# Development

## How to add a page

Example: an `ntp` page.

1. **Backend (only if new data is needed).**
   - `rpcd/ucode/flab.ntp.uc` returning `{ 'flab.ntp': { status: { call() {...} } } }`. Reuse
     `import { run } from 'flab.util'` and, for strongSwan-style output, `flab.vici`.
   - `rpcd/acl.d/flab-ntp.json`, so that root (read and write `*`) may call it:
     ```json
     { "flab": { "description": "flab-ui NTP page",
                 "read": { "ubus": { "flab.ntp": ["status"] } }, "write": {} } }
     ```
     A page that reads or writes a config through rpcd's `uci` object needs a fragment too, listing the config
     in its `uci` read (and write) lists, like `flab-settings.json`.
   - Prefer direct data sources, and rpcd's own `uci`, `system` and
     `service` objects where they are enough: no plugin is needed for those.
2. **Frontend.** Create the page folder `www/js/pages/ntp/` with an `index.js` that default-exports the page object (plus helper
   modules next to it):
   ```js
   import { ubus } from '../../core/ubus.js';
   import { card, table } from '../../core/ui.js';
   export default {
     interval: 10000,
     load: () => ubus('flab.ntp', 'status'),
     view: data => [card('Servers', table(['Server', 'Offset'], data.servers.map(s => [s.name, s.offset])))],
   };
   ```
   Build the page from Tabler's classes and utilities; the few rules Tabler has no class for are in `www/css/app.css`, the app's only stylesheet. The full page contract (`controls`, `isPaused`,
   `onRefresh`, the registry fields) is in the header of `www/js/pages/index.js`.
3. **Register.** A base page gets an entry in `basePages` in `www/js/pages/index.js` (`id`, `label`, `icon` and a `resolve`
   function that dynamically imports `./<folder>/index.js`); a feature page gets an entry in a `www/modules/<feature>.json` manifest
   instead (`id`, `label`, `icon`, `order`, `module: "./ntp/index.js"`; the module path must be `./<folder>/index.js`, or the entry is ignored).
   A new feature page also needs a place in the menu table `menuGroups` of `pages/index.js` (it lands under "More" otherwise) and, for the
   package, a module in the feed Makefile that installs its manifest (`tools/package.ps1 -Action Cut` checks that the feed installs every
   file of the tree). Do not statically import page implementations into the registry; the order is the navigation order.
4. **Icons.** If you need a new icon, add one line to `tools/icons.json` (the name the page uses, and the Tabler Icons outline icon behind it,
   see tabler.io/icons) and run `node tools/gen-icons.mjs <unpacked @tabler/icons package>` to regenerate `www/vendor/tabler-icons.svg`.
5. **Tests.** Give the page its own `tests/<page>/` folder with a `run.ps1` like the existing ones (for example `tests/ipsec/` or
   `tests/traffic/`: unit tests of the model, a `mkfx.mjs` that builds fixtures, `harness.uc` and `assert.mjs` that run the plugin on the router,
   and a `live.mjs` browser pass), or add the plugin to `$plugins` in `tests/network/run.ps1`, scenarios to `tests/network/mkfx.mjs`,
   assertions to `assert.mjs` and a browser section to `live.mjs`. Pure `*.test.mjs` files are picked up by `node tests/run-pure.mjs`.
6. **Install and test** with `tools/package.ps1`: `-Action Sync` copies `www/` (and with `-Backend` `rpcd/`) to the router
   in about a second, `-Action Deploy` downloads and installs the CI-built release apks; every file in `rpcd/` and `www/` is picked up
   automatically (see [Package script](package.md#package-script)).

Reuse before writing new code: if two pages need the same widget, move it to `core/ui.js`; if the same
parsing is needed by two plugins, move it to `rpcd/lib/flab/`. Comment non-obvious contracts, units and safety constraints,
follow the [UI conventions](frontend.md#ui-conventions) (buttons, icons, folds, notes, legends) and keep pure logic (models,
filters) in a DOM-free module with a unit test.

## Implementation notes

- **rpcd loads plugins and ACL fragments at startup.** The standard init script's `reload` sends SIGHUP, which makes
  rpcd re-execute and load them again; the package uses that path. Do not reload or restart rpcd during a pending
  apply: its rollback timer is in process memory.
- **A session without a password**: `ubus call session create` plus `session grant` (scopes `ubus` and `uci`)
  over ssh gives a session that works through `/ubus` like a real sign-in; the browser tests grant it what the
  ACL fragments list.
- **Root's `*`**: `read` and `write` `*` in an rpcd login is a list (`list read '*'`) naming every ACL group in
  `/usr/share/rpcd/acl.d`. It is not a wildcard over objects, so a call that no fragment grants is denied even
  for root (JSON-RPC `-32002`). A login that sets `*` as a plain option gets no groups at all.
- **rpcd `uci` object**: staged edits are kept per session, `set` rejects `null` values (use `delete` with
  `options`), `apply` takes no config list (it applies everything staged), and after any rollback (explicit or
  by the countdown) the rolled-back edits reappear in the staging area. `uci get <config>` returns every section
  keyed by name with `.type`, `.name` and `.anonymous`, and a list option as an array. A method the session may
  not call is refused with JSON-RPC `-32002`; a config it may not use is refused by rpcd with ubus status 6.
- **Time zone**: `/etc/config/system` holds `zonename` (IANA name) and `timezone` (POSIX rule); the system only
  uses the rule. `uci apply` on `system` triggers procd to reload `system` (rewrites `/etc/TZ`) and `sysntpd`.
- **UCI file order**: deleting and re-adding an option moves it within the section, and an explicit default
  (`enabled '1'`) stays in the file, so a change and its undo are equivalent but not byte-identical.
- **BusyBox applets depend on the image.** Do not assume optional applets or full GNU options. The tested router's
  dropbear setup needs `scp -O` because it has no SFTP server; shell snippets sent over ssh must be LF-only.
- **Splatting a single path** in PowerShell iterates its characters; wrap it in `@(...)`.
- **hostapd rate units**: `ubus hostapd.<if> get_clients` reports rates in units of 10 bit/s, so divide by
  100000 to get Mbit/s.
- **VICI parsing**: scalar values can contain spaces; see `flab.vici`.
- **`ip monitor`**: `timeout ip ...` runs BusyBox's reduced `ip` applet, which has no `monitor`. Call
  `/sbin/ip` (iproute2) by full path.
- **BIRD has no JSON output**: `flab.bgp` parses `birdc` text (indentation-based sections for protocols,
  header plus tab-indented attribute lines for routes). The parser skips unknown lines, so a newer BIRD only
  loses fields. Protocol names from `birdc` are validated before being used in a shell command.
- **Asterisk has no JSON on its CLI either, and no structured interface is on by default**: `flab.asterisk` parses
  `asterisk -rx` text. The `pjsip show endpoint|registration|transport <name>` commands print a `ParameterName : ParameterValue`
  table, which is the stable part; the lists use fixed columns read from the right. AMI and ARI need a configured user and
  an HTTP or TCP listener (both are off on a stock install) and ARI has no PJSIP detail or dialplan, so the CLI is the only
  source that works everywhere without changing the PBX. `asterisk -rx` accepts one command per process and answers in about
  10 ms. It returns status 0 for an unknown object (`Unable to find object`), so an object name is checked against the list first.
  `dialplan show <exten>@<context>` follows includes and picks the pattern Asterisk would, which makes it the oracle for the
  page's own matcher. `core show application` is empty on OpenWrt builds (no XML documentation).
- **ucode numbers and time**: `+"08"` is 8 (decimal), `timelocal({...})` works for BIRD and logread
  timestamps (month 1-12), `match(s, /re/g)` returns an array of `[full, group]` pairs, `split(s, sep, limit)`
  is supported, `replace(s, /re/gi, '$1<redacted>')` supports backreferences.
- **nft counters**: firewall4 puts a `counter` and a `!fw4: <name>` comment on each rule; chains named
  `reject_from_<zone>` / `drop_from_<zone>` (and `_to_`) hold the packets turned away per zone.
- **Log volume**: logd's buffer holds thousands of lines (every SSH login is several); the plugin asks
  `logread -l N` for the tail instead of reading everything.
- **No favicon request**: `index.html` uses an empty data-URI icon.
- **Module file names end in `.js`.** uhttpd serves `.mjs` as `application/octet-stream`, which browsers refuse for a module, so a
  vendored ES module (`www/vendor/qrcode.js`) keeps the `.js` extension.

## Conventions

- Comment non-obvious behavior, data contracts, units and safety assumptions, not self-explanatory statements.
  Comments describe current behavior and limitations rather than promising outcomes that were not checked. Text, comments and
  these docs and the README use American English (color, center, gray, synchronize).
- PowerShell follows `Set-StrictMode -Version Latest`, `$ErrorActionPreference = 'Stop'`, comment-based help
  on functions and scripts, and `#region` blocks.
- ucode uses tabs, JavaScript and CSS use two spaces. Validate every request argument (type, range, charset; reject line
  breaks with `one_line()` before a `^...$` pattern) before it reaches a command, a path or a UCI name.
- Shell and ucode files check out with LF line endings, including on Windows.
- Everything shown is discovered from the router at run time; nothing is hard-coded to one board.
- Shared UI looks (buttons, icons, folds, notes, legends) follow [Frontend: UI conventions](frontend.md#ui-conventions).
- Code in `rpcd/` and `www/` is deployed as is; there is no build step to keep in sync.
- Tests must not change the router's configuration. Use fixture or mock transports for write paths and document
  separately any deliberate real-router validation; never present a mock save as a real network change.
