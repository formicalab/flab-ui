# Squid proxy (route `#squid`, optional module `flab-ui-mod-squid`)

Shows and edits OpenWrt's Squid HTTP proxy in the operator's terms (`Apps → Squid proxy`), refreshed every 10 s. A **Restart** button (`flab.squid restart`) is in the header.

Squid is configured in two places. OpenWrt's init script runs a copy of `squid.conf` with lines from `/etc/config/squid` appended (`http_port`, `coredump_dir`, `visible_hostname`, `pinger_enable`, `mime_table`, `sslcrtd_program`). UCI therefore says how Squid listens and runs, `squid.conf` what it allows, caches and logs; an `http_port` line in `squid.conf` adds a listener rather than replacing the UCI one. The page hides that split: its controls write to whichever holds the setting, and `squid.conf` stays the only source of the access policy. A control rewrites only the lines behind it and keeps the rest of the file.

Summary cards and what needs attention come first (a missing protection; a network allowed over IPv4 but not IPv6; a port listed twice; a firewall redirect that does not match `squid.conf`; an older running copy), then the sections:

- **Status:** version, process, running time, memory, listening ports and logs, then a diagram of who can reach the proxy, the listening ports, the `http_access` directives of `squid.conf` in order (each with what its ACLs hold) and where allowed requests go; dots move outbound only, for connected clients.
- **Access:**
  - *Who may use the proxy:* one switch per router network that is not a WAN, covering its IPv4 subnet and unique local IPv6 `/64` in `acl localnet` (public and link-local IPv6 are left alone), with the firewall's verdict beside it (changed on the Firewall page, not here); other addresses or networks can be added. The state comes from what all the rules do, whatever the ACLs are called: a network let in by another rule, a larger entry or only under conditions is shown on and locked.
  - *Blocked sites:* domains with their subdomains (`acl flab_blocked dstdomain`, denied before the first allow rule).
  - *Allowed ports:* `Safe_ports` and `SSL_ports`.
  - *Protections:* unsafe ports, `CONNECT` to non-HTTPS ports, the router's loopback services, the cache manager and unlisted addresses, judged by what the rules do; a missing one has an Add button.
  - *Custom rules:* `http_access` lines the controls do not describe, read only.
  - *Would this be allowed?* a client address and a URL, checked against the firewall and then the rules; it names the deciding rule. ACL types `src`, `dst`, `dstdomain`, `port`, `method` and Squid's built-ins are evaluated, anything else is reported as unknown; host names are not resolved.
- **Clients:** device names (DHCP hosts and leases, neighbor table), open connections, and requests, denials and cache hits since Squid started (from its cache manager).
- **Settings:** HTTP port, visible hostname, cache memory (`cache_mem`), and two switches:
  - *Transparent HTTP* adds an `intercept` port (after `http_port`) and firewall redirects (`flab_squid_http*`) that send TCP port 80 to it, IPv4 only, for the subnets the rules allow, excluding the router's own address. `squid.conf` is saved and the port must be listening before the redirect is added; turning it off removes the redirect first. HTTPS is not touched.
  - *Access log* sends `access_log` to the system log (in memory), or turns it off.
- **Advanced:** the `squid.conf` editor ([Files as text](../frontend.md#files-as-text); checked with `squid -k parse` by `flab.squid config_check`), the configuration Squid runs with the lines from UCI marked, all rules and ACLs, and the other UCI options.

Changes are queued in the pending-changes bell. UCI changes are rollback protected (`Rollback · 30 s`); `squid.conf` is validated with `squid -k parse` on a temporary file, then atomically replaced and Squid reloaded (`flab.squid config_save`; files over 64 KB cannot be saved, and a failed reload is reported as a warning).

The pinger has no control: OpenWrt builds Squid without ICMP support.
