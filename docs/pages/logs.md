# Logs (route `#logs`)
The last entries of the **system log** (`logread`, logd's ring buffer in RAM, with the kernel's messages too) or the **kernel log** (`dmesg`), and a
**Sign-ins** view. The three are segmented tabs beside the page title (`tabsControl`; a drop-down on narrow screens). Refreshed every 5 s from
`flab.logs` (Sign-ins: `flab.system access`).

## System and kernel log
- **Order**: oldest first (newest at the bottom); a click on the **Time** heading puts the newest first, at the top. The view follows new entries
  while it is at the newest one and stays put when you scroll away; **Newest** jumps back.
- **Controls**: text filter (every word must match origin, priority or message), minimum severity, source (program), number of lines to load
  (200 to 2000), Newest, Download (the filtered entries as a text file; nothing is uploaded), Pause. Filtering happens in the browser on the loaded
  lines; the log and line count are requested from the router.
- **Stat cards**: entries shown of loaded, errors (severity err or worse), warnings, age of the newest entry. Rows are tinted by severity.
- **Parsing** happens on the router: a system line becomes time, facility, severity (0 emerg to 7 debug; `warn`, `error` and `panic` count as
  warning, err and emerg), program, pid and message; a kernel line takes severity and facility from its syslog priority and its clock time from the
  boot time. A line that does not parse is kept whole.
- **Redaction**: values after `password`, `psk`, `secret`, `token`, `key` and similar names are replaced with `<redacted>` on the router.

## Sign-ins
Who is signed in to the web UI and who signed in or failed to lately (`logs/access.js`). Stat cards: web sessions open now, failed web and failed SSH
sign-ins of the last 24 hours, and the last successful sign-in.
- **Web sessions**: the sessions rpcd holds (user and the idle time left; session ids never leave the router).
- **Recent sign-ins and failures**, newest first (30 rows), with time, result, user, way in and address; a run of the same sign-in is one row with a
  count. The SSH addresses that failed most are listed above the table.
  - *SSH*: dropbear's own lines of the system log, with the address. A failure for an unknown user has no name.
  - *Web page*: neither rpcd nor uhttpd logs a sign-in, so the sign-in page reports it itself, with `flab.system signin` (with the new session) or
    `signin_failed` (callable without a session: `flab-system.json` grants it to `unauthenticated`). The plugin writes `web sign-in: user=<name>` or
    `web sign-in failed: user=<name>` to the system log (authpriv, program `flab-ui`). A name is kept only when it is up to 32 characters of
    `A-Z a-z 0-9 . _ @ -` (else `invalid`), and at most 10 failures a minute are written.
- **Limits**: web lines have no address; a client that calls `/ubus` without the page is not in them; the anonymous call can add false failure
  lines (within the rate limit); a login that may not call `signin` is not logged as a success. The log is a ring buffer in RAM, empty after a reboot.
