# Logs (route `#logs`)
Refreshed every 5 s, from `flab.logs` (and, for the Sign-ins view, `flab.system access`). The last entries of the **system log** (`logread`, logd's ring buffer
in RAM: every daemon's messages and the kernel's) or the **kernel log** (`dmesg`), newest at the bottom.
- **Parsing** happens on the router: a system line `Wed Nov 11 12:06:15 2026 daemon.info odhcpd[2571]: ...`
  becomes time, facility, severity (emerg 0 to debug 7; logd's short names `warn`, `error` and `panic` count as
  warning, err and emerg), program, pid and message; a kernel line
  `<6>[ 272373.68] ...` takes its severity and facility from the syslog priority and its wall-clock time from
  the boot time. A line that does not parse is kept whole, with no time or origin, so nothing is dropped.
- **Controls**: log to read, text filter (origin, priority and message; every word must match), minimum
  severity, one source (program), how many lines to load (200 to 2000), Newest (jump to the bottom), Download
  (the filtered entries as a text file; nothing is uploaded), pause, refresh.
- **Follow**: the pane opens scrolled to the bottom and keeps following new entries while it stays there;
  scrolling up stops following and a refresh keeps the position.
- **Stat cards**: entries shown of loaded, errors (severity err or worse), warnings, age of the newest entry.
  The log is a card with a header (the log, how many entries are shown), one line on what the log is, the entries, and under them the levels as the badges the rows use and how the view follows the newest entry. Rows are tinted by severity.
- **Redaction**: values after `password`, `psk`, `secret`, `token`, `key` and similar names are replaced with
  `<redacted>` on the router before they are sent.
- Filtering is done in the browser on the loaded tail, so changing a filter is instant; the log and the line
  count are requested from the router.

## Sign-ins (the third entry of the log selector)
Who is signed in to the web UI and who signed in or failed to lately (`logs/access.js`; it has no filters or line count, which belong to the two logs). Four stat cards come first: the web sessions open now (and who), the failed web
sign-ins and the failed SSH sign-ins of the last 24 hours, and the last successful sign-in.
- **Web sessions**: the web sessions rpcd holds (the user name and how long each lasts without activity; the session ids never leave the router).
- **Recent sign-ins and failures**, newest first (up to 30 rows), with the time as "5 min ago" over the clock time, the result, the user, the way in (web page, or SSH and its method) and the address; a run of the same sign-in is one row with its count.
  The SSH addresses that failed most are listed above the table. Two sources:
  - *SSH*: dropbear's own lines of the system log (`auth succeeded`, `Bad password attempt`, `Login attempt for nonexistent user`), with the address; the addresses that failed most are listed above the table.
    A failure for an unknown user has no name in the log.
  - *Web page*: neither rpcd nor uhttpd logs a sign-in, so the **sign-in page reports it itself**: after a successful sign-in it calls `flab.system signin` (with the new session) and after a refused one
    `flab.system signin_failed` (with no session: `rpcd/acl.d/flab-system.json` grants that one method to the `unauthenticated` group). The plugin writes `web sign-in: user=<name>` or
    `web sign-in failed: user=<name>` to the system log (facility authpriv, program `flab-ui`, so the System log shows them too). The name is kept only when it is up to 32 plain characters (`A-Z a-z 0-9 . _ @ -`),
    otherwise it is logged as `invalid`, and at most 10 failures a minute are written (then one line says that the rest are left out), because anyone can make that call.
- **What the web lines are not.** They are the page's own reports, so they have no address; a client that calls `/ubus` without the page (a script guessing passwords) is not in them; and the anonymous call can be used to
  add false failure lines (within the rate limit). A login that may not call `flab.system signin` (a limited account) is not logged as a success. The log is logd's ring buffer in RAM, so it goes back only as far as the
  buffer does and is empty after a reboot.
