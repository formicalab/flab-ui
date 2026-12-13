# Asterisk (route `#asterisk`, optional `flab-ui-mod-asterisk`)
The PBX of the router, read only apart from three reload buttons. One menu beside the page title: Overview (which holds the daemon, SIP and the calls), then, after a separator line, the Dialplan and, after another, Configuration files; only the open view is polled (Calls in progress every 3 s, the rest of Overview and Dialplan every 10 s, Configuration not at all: Refresh reads it again). Data comes from the `flab.asterisk` plugin, which talks to
Asterisk through its CLI (`asterisk -rx '<command>'`, over the control socket). The only change the page can make is a
reload (see Reload below): there is no originate and no edit. The page is built for Asterisk 23, the version in the
OpenWrt telephony feed; the parsers skip lines they do not know, so another version loses fields instead of breaking.

## Layout
Every tab follows the layout of the other pages: stat cards on top, then Tabler's settings layout (`core/sections.js`), the parts of
the tab listed at the left and the one on show in a card at the right. `parts.js` has the two helpers: `acard(icon, title, body, {subtitle, end})` (a card with the standard header) and
`sectioned(key, label, items, build, {current, footer, onPick})` (a settings layout whose prefix is `ast-<key>`; the section on show is
remembered in `state.sec`). The sections are: Overview (Asterisk daemon; Transports under *Network*; Registrations, Signalling, Endpoints, AORs, Contacts under *SIP*; Calls in progress, Recent calls; Warnings and errors),
Dialplan (under *Routing* the Routing map and the Number tester; then All extensions, one per context, plus the global
variables) and Configuration files (one per file).

## Reload
Beside the view drop-down, labeled "Reload:", on every tab: **All** (`core reload`), **Dialplan** (`dialplan reload`, extensions.conf
only) and **PJSIP** (`module reload res_pjsip.so`, endpoints and registrations). A button asks first, says what will
happen and which command runs, then shows what Asterisk answered and reads the page again. Calls in progress go on. The
buttons are grayed when Asterisk is not running and absent when the login has no write access to `flab.asterisk reload`. Asterisk's
`Last reload` moves only on **All**, so a Dialplan or PJSIP reload leaves a time marker in `/tmp` (`flab-asterisk-reload.<what>`) and
the "file changed after the last load" banner compares extensions*.conf and pjsip*.conf with it too. The
Overview banner about a configuration file changed after the last load points here.

## Overview
- Stat cards: version and uptime, registrations (registered of all), endpoints (available of all), calls (active and
  processed since start). The same four cards open every tab
  (each tab's poll reads the status too), so the state of the daemon is always in view. The memory in use is in the daemon card, and a configuration file changed after the last reload is in the banner.
- A banner of what needs attention: a registration that is not `Registered`, an endpoint that is `Unavailable`, a
  configuration file changed after Asterisk last loaded it (the reload command is named, not run), errors in the log in the
  last 24 hours, PJSIP not loaded or nothing configured. When Asterisk is not running the page tells the cases apart:
  **disabled** (`/etc/config/asterisk` has `enabled 0`, a note), **stopped** while enabled (an error), **not answering**
  (the process lives but the control socket does not) and **not installed**.
- The daemon card: version, PJPROJECT version, uptime, last reload, process id and resident memory, call counters and
  limit, what is exposed (AMI, AMI over HTTP, realtime), whether CDR has a backend, the logger channels, the directories,
  and, in a card of their own below it, the loaded modules as chips (their descriptions are tooltips).
- The transports and the SIP sections (registrations, signalling, endpoints, AORs, contacts; the read of SIP happens only while one of them is on show, and the endpoint filter by text and role appears beside the menu only on Endpoints), the recent warnings and errors of `/var/log/asterisk/messages.log`
  (the last 30; NOTICE lines are kept because the reason of a failed call is often one), and **PJSIP Logger** (under *Log*): a live SIP packet trace backed by Asterisk's in-memory `res_pjsip_history.so` ring buffer (`pjsip set history on/off/clear`, `pjsip show history`, `pjsip show history entry <n>`), polled every 2 s while capturing, with direction/text filters, Digest `response="..."` redaction on `Authorization`/`Proxy-Authorization` headers, and inline row expansion showing the full SIP message on row click. A known harmless line is marked
  *harmless* and raises no finding: on OpenWrt (musl) Asterisk cannot read the nameservers, so it logs "There are no local
  system nameservers configured" at every start and reload and resolves through the system resolver, which works.

## Calls (sections of the Overview)
The Overview lists them as the group *Calls*; their data (`calls`, `pjsip`, `active`) is read only while one of them is on show, and the filter by kind and text appears beside the menu only on Recent calls.
**Calls in progress** (polled every 3 s while on show) and **Recent calls** (every 10 s):
- **Stat cards** over all calls: how many (by direction), how many channels Asterisk converts (and of those how many sit in a bridge, which is the
  one that matters), the worst loss, the worst jitter, and how many calls are on hold. Loss and jitter are colored green, amber or red.
- **One block per call**, longest running first (the channels that share a bridge are the two sides of one call; a channel still ringing is a call of
  its own). It opens with a line with the **direction** (incoming: the trunk channel runs the dialplan; outgoing: the trunk channel is shown as `AppDial`;
  internal: no trunk), an **on hold** badge when the endpoint reports On Hold (music on hold is playing; Asterisk generates it in its own format, so the
  channel writes `slin` and shows a blue transcoding badge) and an amber/red badge when the dialplan's `TIMEOUT(absolute)` will hang the call up within a
  minute / 15 s. Under it a **diagram of the media path**: the caller's endpoint (who calls, where it is), the wire to the bridge with the codec in use,
  a *transcoding* badge where Asterisk converts, and the quality of that side; the **bridge** (technology, channels, age); the same for the other side, ending
  at the called endpoint with the number dialed. The far end's address is the contact of its endpoint (a phone's address, a provider's host) then the
  addresses that identify it; PJSIP does not tell which contact carries this call, so with several contacts they are all listed. A channel in no bridge (a menu
  or announcement) ends at an Asterisk node with the application it talks to. The wires animate while audio flows and stop, in amber, on hold.
- **One row per channel** under the diagram, caller first: its name, the caller's name and number and the number dialed (`DNID`), its state, what it is
  doing (the application and the dialplan position), then two codec columns in the order they are decided: the codecs **our endpoint allows** (its `allow`
  option, in our order of preference) and the codec **in use** (what Asterisk reads from and writes to the channel, picked among the codecs both sides
  support; when the read and write codecs differ, both are named; under it the codecs *negotiated* with the far side when the call was set up, shown only when
  they say more than the codec in use, i.e. several of them or one that Asterisk converts; Asterisk does not keep the far side's own list), with a
  **transcoding** badge when Asterisk converts the audio (amber between the two sides of a call, which costs CPU and quality; blue for its own audio: a menu,
  an announcement, music on hold, which is normal), the **RTP** quality with a colored dot (loss, jitter and round trip in each direction, from
  `pjsip show channelstats`; loss is counted from the packets, so a loss under 1 % shows; amber from 1 % loss, 30 ms jitter or 150 ms round trip, red from 5 %,
  80 ms or 300 ms; a trend line of the jitter over the last polls; a round trip appears only when the peer sends RTCP reports), the time the channel started
  (from the router's clock) and how long it has been up, with the time at which `TIMEOUT(absolute)` hangs it up. A call with direct media has no RTP numbers
  here, because the media does not pass through the router. The arguments of the application are not shown.
- **Click a channel** for a side panel with everything known about it: ids (unique, linked, call identifier), parties, the far end (endpoint, kind, state,
  addresses), all the codec facts (allowed, negotiated, read, write, conversions, the media streams and their state), the RTP numbers of both directions, the
  bridge and the timing.

The card says so when nothing is in progress, when Asterisk does not answer or when the calls could not be read (for instance a login that may not call `active`).

**Recent calls**: the recent calls, newest first, from the file `cdr_csv.so` writes (`/var/log/asterisk/cdr-csv/Master.csv`). Each row: the start and the end of the call as clock times in the browser's time zone (the end without its date when it is the
same day), direction (incoming, outgoing or internal: a call that came in through a trunk endpoint is incoming, one that
went out through a trunk is outgoing; shown as “–” when PJSIP cannot be read), who called whom (the number, with the caller's name
and the endpoint that carried the call under it), the result (Answered, Missed for no answer or busy, Failed for failed or
congested), the whole duration, the time it rang and the time it was talked. A line over the table counts the calls shown by result and adds the
talk time. A filter by kind (all, incoming, outgoing, internal, missed) and by text (numbers, name, endpoints, result) narrows the
list. The legs of one call (a Local channel makes two CDR lines) are shown as one.

The history is what Asterisk logged, so it needs the setup in the openwrt repo: the `asterisk-cdr-csv` package (or
`utilities/install-asterisk-cdr-csv.sh`), and `unanswered=yes` and `congestion=yes` in `cdr.conf` so that missed and failed calls are
kept too. The file is in `/var/log`, which is RAM on OpenWrt: it is lost at a reboot (no writes to the flash) and a cron job trims
it to the last 5000 lines every night. The page reads the newest 300 calls. The arguments of the last application (`lastdata`) and
the user field are not sent to the browser, because they can hold dialed digits or a PIN being compared; the one exception is an account
code of the form `did:<number>`, which the dialplan of the openwrt repo sets on every incoming call (`Set(CHANNEL(accountcode)=did:${EXTEN})`:
the CDR's own destination is the last extension reached, `s`, never the number dialed, and this firmware has no `CDR()` function) and which
the page shows as the called number, with the endpoint that rang under it.
With Asterisk stopped the file is still read, so the last calls stay visible. Calls logged before that line was added show no called number.

## SIP (sections of the Overview)
How three of the sections relate, as the Asterisk documentation (PJSIP configuration sections and relationships) has it: an **endpoint** is one phone or trunk, who it is and how it behaves (codecs, context, authentication); it names its **AORs** (address records), the places where it is looked up; an AOR holds the **contacts**, the real addresses (URIs) a call is sent to, which a phone registers or the configuration fixes. So one endpoint has one or more AORs and an AOR has zero or more contacts, and a call to an endpoint goes to the contacts of its AORs.
- **Registrations**: one card per outbound registration with its state, when it renews, and its settings (client and server
  URI, intervals, retries, proxy), linked to the endpoint it belongs to.
- **Endpoints**: state, calls, context, codecs, reachable contacts and what identifies the endpoint (by user name, or by
  address). A *trunk* is an endpoint with a registration or an identify address; a *phone* registers with Asterisk.
  Filter by text or by role. A row opens a side panel with the endpoint's settings by group, its credentials (user names,
  never passwords), contacts, identify addresses and, on the button "Show every parameter Asterisk reports", the full table (secrets hidden).

- **AORs** (addresses of record): where each endpoint can be reached. One row per AOR with its endpoint, how many contacts may register there (max_contacts, which limits only the contacts added by registration: with 0, shown as *no registration*, nothing can register and a contact can only be set with the AOR's contact option, as a trunk's is; see the Asterisk documentation for res_pjsip), how many of its contacts answer and the contact addresses. A row opens the endpoint.
- **Contacts**, with the round-trip time and its history since the page started reading SIP (the history is kept in the browser while the page is open).

- **Signalling**: phones on the left, Asterisk with its transports in the middle, trunks on the right; the lines move while
  a call is up.
- **Transports** (a section of its own, under *Network*, before the SIP sections): what Asterisk listens on, what it announces, the local networks.
- An unavailable phone with contacts is told apart from one with none: the first registered but its contacts do not answer
  the periodic check, the second never registered.
- The channels that carry a call are the rows of **Calls in progress**: the application each is in and its duration.

## Dialplan
The loaded dialplan (`dialplan show`), not the file: what Asterisk actually uses. One entry of the page menu; the routing map and the number tester (under a header of their own, first), the extensions, the contexts and the global variables are its sections.

- **Dialplan** (the browser): the contexts as sections on the left (a context that no endpoint enters and nothing includes or jumps to is marked
  *not reached*), the selected context on the right with the endpoints that enter it, what it includes and where it jumps. Each
  extension is a card, always open: the pattern, what it means in words (`_0[1-9].` is “0”, then 1–9, then one or more of anything), what it
  dials (also through the subroutines it calls), and its steps: priority, label, application (colored by what it does; the tooltip says what it does), arguments with
  `${variables}` marked, where the step can go next (a click shows the destination) and the source line, which opens the
  Configuration files tab at that line. **All extensions**, the first of the extension lists, lists every extension under the context it belongs to. A filter narrows the extensions by pattern, application or arguments, in every context at once: typing in it opens All extensions. The filter box, at the right of the counts line above the lists, appears only on the sections that list extensions (All extensions and the contexts), not on the map, the global variables or the number tester. The global variables
  are the last section.
- **Routing map** (the first section): endpoints (where calls enter) → contexts → dialed endpoints (the drawing is capped at its natural width, 980 px, and centred; the endpoints on both sides sit level with the contexts they connect to), drawn from the dialplan and the live endpoints.
  `Dial(PJSIP/+39${EXTEN}@Vodafone)` links the context to the endpoint Vodafone with its live state. A global variable in the
  endpoint position is replaced by its value, so `Dial(PJSIP/${ARG1}@${OUTBOUND_TRUNK})` links to whichever trunk the global names;
  any other variable makes the target dynamic. A click on a context highlights its wiring, and *Open this context* shows it in the list. Under the map: an endpoint whose context the
  dialplan does not define, a `Dial` to an endpoint that does not exist, a jump to a missing context or label, and unused contexts.
- **Number tester** (the second section of the Dialplan, under *Routing* next to the map): pick where the call enters (an endpoint or a context) and type a number. The page follows the dialplan the
  way Asterisk searches it, and shows the extension, whether it was found through an include, what it does next (the endpoints
  it can dial, with their state, also through the subroutines it `Gosub`s or jumps to, such as `sub-trunk`) and its steps.
  Nothing is dialed. The page also asks Asterisk itself
  (`dialplan show <number>@<context>`) and says whether the two agree.

How the search works, as Asterisk does it: the extensions of a context are tried in the order `dialplan show` lists them
(the exact names, then the patterns, the most specific first); the first that matches wins; only when the context's own
extensions do not match are its includes searched, in order. In a pattern `X` is 0–9, `Z` 1–9, `N` 2–9, `[a-c5]` a set,
`.` one or more characters, `!` any rest (even none); spaces and dashes in a pattern are ignored.

PINs and passwords in the dialplan are **hidden** by the backend before anything reaches the browser (see Backend). A hidden
value shows as `<redacted>`, and the count line at the top of the Dialplan view says how many were hidden. This is best effort: it recognizes
`Authenticate(...)` and `DISA(...)`, `Set(NAME=value)` where the name says it is a secret (`PIN`, `PASSWORD`, `SECRET`, `TOKEN`,
…), a comparison of such a variable with a literal (`$["${PIN}" = "3003"]`), and the `[globals]` with such names. A secret under
an innocent name cannot be recognized.

## Configuration files
The files of `/etc/asterisk` and `/etc/config/asterisk`, read only and with the secrets hidden (the value of `password`, `secret`,
`md5_cred` and similar, also in a line that is commented out or written as a UCI `option`, the PIN of each mailbox line of voicemail.conf, and what the Dialplan hides). Only text inside a line changes, so line numbers stay valid: a click on
the source of a dialplan step opens the file with that line highlighted. Files with no settings (only comments) are hidden until
asked for (a button under the file list). Each file is a section; the one picked is read from the router. A file changed after Asterisk last loaded its configuration is marked. The sections of the file are listed in a jump menu above the text (pjsip.conf shows
each object's type, since one name can be an endpoint, an aor, an auth and more).

## Behavior worth knowing
- Back in the browser undoes a move inside the page: closing a side panel, or returning from a context, a configuration file or a tab that a link opened (a context chip, a source line, the Dialplan link of an endpoint, a row of All extensions) to the view the link was in.
- Asterisk's CLI truncates some columns, such as long contact URIs; the page shows what the CLI gives.
- `pjsip show endpoint` is asked once per endpoint (up to 40; more are listed without codecs and context and the page says so).
- Call history is in the Overview (Recent calls), and exists only while a CDR backend writes it (`cdr show status` lists `csv`). Without one
  Asterisk keeps only the counters, and the section says what to install.
- The Recent calls section reads the file `/var/log/asterisk/cdr-csv/Master.csv`; the page cannot clear or change it.
- The active-channel columns follow the documented concise format of `core show channels concise`; they have been checked against
  fixtures built from that format, not against a live call.
