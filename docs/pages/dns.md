# DNS (route `#dns`; `#ddns` opens its Dynamic DNS tab)
The DNS navigation entry combines two tabs: **DNS resolver** and **Dynamic DNS**. The latter is the ddns-scripts
configuration and runtime described in [Dynamic DNS](ddns.md).

## DNS resolver

The state of the router's DNS resolver and its settings. It shows what the resolver does and how it is configured, and lets
you change the resolver's **single-valued options** (a yes/no option, a choice, a number, a name) in `/etc/config/unbound` or
`/etc/config/dhcp`, and its **zones** (Unbound's `config zone` blocks, dnsmasq's `server` entries: add, edit, remove, in a side panel);
lists of options are shown read only (edit them in the file). It
understands both engines, **Unbound** (read through `unbound-control`, which needs `option unbound_control '1'` in
`/etc/config/unbound`) and **dnsmasq** (read through the ubus object `dnsmasq metrics` and UCI), and every mix: Unbound
running, dnsmasq running, both (one of them on another port, for instance dnsmasq on 5353 behind Unbound; both are
reported and the one on port 53 is the engine the page describes), none running (a finding) and installed but stopped
(the configured engine is still described from its configuration). One call, `flab.dns status`, every 10 s (the Pause and Refresh buttons are shared by both tabs); the page
pauses while a text box has the focus or the side panel of a zone is open. Top to bottom:
- **Summary cards**: Resolver (engine, version, uptime, and "dnsmasq also runs (port 5353)" when both run), Queries (since the resolver
  started, and the average per minute; for dnsmasq the forwarded plus the locally answered), the share answered without
  asking upstream (Unbound: cache hits against hits and misses; dnsmasq: its own answers against those and the forwarded
  ones, labeled "Answered locally"), Resolution time (Unbound's average and median; dnsmasq reports none, so the forwarded
  count is shown instead), Upstream servers (the default forwarders and the resolvers the WAN gave, each counted once;
  "Recursive" for an Unbound with no default forwarder) and DNSSEC (Validating, Off, or Not supported by this build).
- **Banner** (`model.findings`, worst first): no resolver installed or running, or installed but stopped (critical); a running
  engine with nothing on port 53; the other engine also running (information); DNSSEC off (a warning that says which option
  turns it on) and a dnsmasq build without DNSSEC (information only); rebind protection off; dnsmasq with no upstream at all
  (critical; an Unbound without forwarders is recursive, not broken); forwarding in clear text to a public address (information:
  every public `server=` of dnsmasq, and for Unbound a forward zone that is known not to use TLS); `unbound-control` not enabled
  or no dnsmasq metrics; SERVFAIL above 5% of the answers (needs extended statistics and at least 20 answers); bogus DNSSEC
  answers; rate-limited queries; dnsmasq with more than 2% of its forwarded queries unanswered (at least 20 forwarded); a cut list.
  **Clear text for Unbound**: `unbound-control list_forwards` does not say whether a forwarder uses TLS (the `+` flags are
  `i`, not DNSSEC-validated, and possibly others), so the plugin reads the `forward-tls-upstream` setting of each `forward-zone`
  clause of Unbound's generated configuration; a zone that is not found there is "unknown" and never accused.
- **Layout**: Tabler's settings layout with *Settings* (the configuration areas, each with a badge saying whether the engine runs), *Forwarding* (Zones) and *Statistics* (Activity); a red dot marks a section with an option to fix.
- **Configuration** (the Settings group): every option the page knows, one section per area, with the file it is saved in.
  **General** comes first (service, monitoring, *Listening on* with one chip per address and port from `netstat -lntup`, ports and
  interfaces), then **Security and privacy** (access, rate limit, rebind protection, query privacy, DNSSEC), then local names,
  DHCP, performance and cache, and *Other options* for options without a description. Without a resolver there is only the
  *Listening on* card. For Unbound, Security and privacy also lists, read only, the domains exempt from rebind protection
  (`private-domain:`): the ones UCI generates and those in `/etc/unbound/unbound_srv.conf` (there is no UCI option for that list;
  `flab.dns` returns it as `private_domains`).
  The options are data in `dns/schema.js`, drawn with the shared controls (`core/forms.js`); a choice that is a number in the file
  shows the number before its words, and an unset option shows its default.
  **Changing the options**: every described single-value option can be edited by a login that may write; lists and unknown options
  stay disabled. The review in the bell lists each change, with warnings for risky ones (losing the control channel this page
  reads, another port, no longer local-only, no rebind protection or DNSSEC, stopping the resolver, manual configuration).
  Saving applies with the 30 s rollback, reads `flab.dns status` back (the changes held and the resolver still runs) and confirms,
  else the previous settings return and the edits stay in the form. Only what changed is written, to the `unbound` section or the
  dnsmasq section (`config_section`). The model is `dns/edit.js`.
- **Zones** (the Forwarding group): a zone is one **block** as UCI holds it, not one domain. For Unbound it is a `config zone`
  section of `/etc/config/unbound` (see the OpenWrt Unbound package README): a `zone_type` (`forward_zone`, `stub_zone` or
  `auth_zone`), domains (`zone_name`), servers and the settings of that type. For dnsmasq it is one `server` entry
  (`/a/b/address#port`, `/a/` answers locally, `/a/#` uses the default servers, a plain address is a default forwarder).
  At the top it shows *Resolvers from the WAN* (full width): the resolvers in
  `/tmp/resolv.conf.d/resolv.conf.auto` (loopback ones left out), each marked *in use* or *not used*, and a sentence that says why. dnsmasq
  asks them unless its `noresolv` is set. Unbound asks them only through a forward zone with `resolv_conf '1'`, so they count as
  used when they are among the servers of the forwarders in force (the zones are named); otherwise the sentence says that Unbound
  uses its own forwarders, or recurses from the root servers, and how to change that. The header (engine, number of zones and of
  domains, and the verdict) repeats it, and the *Upstream servers* card counts only the WAN resolvers that are used.
  Below that is one table in the **order of the configuration** (extension file entries last). The order does not decide which
  zone answers: Unbound and dnsmasq take the **longest matching domain**. Each row has the section name, type, pending or disabled
  state, domains, servers (TLS or clear text, or the URL of an authoritative zone), flags (`i`, shown as "not DNSSEC-validated",
  comes from `domain_insecure`) and where it is defined: *UCI* or *unbound_ext.conf* (read only). A filter box matches all of
  these, and a "What the labels mean" block explains them.
  **Add zone**, **Edit** and **Remove** work on the page's draft, saved like the options.
  - The **side panel** has the fields of the zone's type (`ZONE_TYPES` in `dns/schema.js`); the type is fixed after creation.
    It validates as you type: valid domains and servers, a name in only one enabled zone, addresses for a stub zone, a server or
    URL for an authoritative zone. Blocks cut by the plugin or of an unknown type are read only.
  - A new zone gets a section named from its type and first domain (`fwd_corp_example`) and only non-default settings; a changed
    one writes only changed options; dnsmasq writes the whole `server` list. Warnings: a public clear-text server, TLS without a
    certificate name, a server on this router, the last default forwarder going away.
  - After a save the page checks that the blocks hold what was asked and that Unbound lists the forwarded domains; otherwise the
    change is rolled back and the edit stays.
- **Activity** (the Statistics group): the engine's counters and, with Unbound extended statistics, the answer codes. A counter the
  engine does not report is left out, never shown as zero, and the card says how to turn them on.
- **Files** (the Advanced group, Unbound only; `dns/files.js`): `unbound_srv.conf` and `unbound_ext.conf` of `/etc/unbound`
  (with `manual_conf` also `unbound.conf`) in the shared editor ([Files as text](../frontend.md#files-as-text)), marked when
  the copy Unbound reads is older. A login that may save edits them; else they are read only with a **Check** button
  (`flab.dns files_check`). Edits join the page's review:
  - A changed text is checked when typing pauses (`draft_check`: `unbound-checkconf` on a copy of the configuration that
    reads it), and errors block Save.
  - **Save** (`file_save`) checks all edited files together, writes them and restarts Unbound in a detached job, which
    puts the previous files back and restarts again when Unbound does not stay listening. The page waits for the outcome
    (`save_status`).

## The plugin
`flab.dns` changes only the user's Unbound files (`file_save`); its ACL fragment (`rpcd/acl.d/flab-dns.json`) grants `status`,
`files`, `files_check`, `save_status`, `draft_check` and `file_save` (writes) and, for editing, the `uci` methods on `unbound`
and `dhcp` only. Only `draft_check` and `file_save` take arguments (file names from a fixed list and their texts), and every
command is built from fixed strings and those names (a test checks). A command that fails leaves its part null and adds a
warning. The reply of `status`:
- `engine` (the running engine on port 53, else any running one, Unbound first), `configured` (the one described when none runs)
  and `engines.unbound` / `engines.dnsmasq` (`installed`, `running`, `pid`, `version`, `uptime`, `port`, `stats`, and `control` for
  Unbound);
- `listeners`, `config` (the whitelisted UCI options of `dns/schema.js`), `config_section`, `defaults`, `dnssec`;
- `forwards` (zones in force, with `tls`, `flags` and whether they come from UCI or the extension file) and `forward_uci` (the
  UCI zone blocks or `server` entries, marked `cut` when too long to edit), `upstream`, `upstream_used`, `local_names`,
  `private_domains`;
- `stats` (extended Unbound counters are null when extended statistics are off), `truncated` and `warnings`.
