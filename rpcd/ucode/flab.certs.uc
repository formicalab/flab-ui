#!/usr/bin/ucode
//
// rpcd ucode plugin for TLS certificates and the ACME client (Overview and System settings):
//   ubus call flab.certs status  the certificates in use, the cert/key pairs uhttpd can use and the acme configuration
//   ubus call flab.certs renew   runs `/etc/init.d/acme renew`
//   ubus call flab.certs abort   stops a renewal in progress
//
// Only public certificate metadata is read (`openssl x509`); private key files are never opened, and of the ACME
// credentials only the variable names are returned.

'use strict';
import { deferred } from 'flab.worker';
import { as_list, command_result, one_line, uci_all, MONTHS, cache_read, cache_write } from 'flab.util';

import { open, lsdir, stat, realpath } from 'fs';

// Paths a certificate may be read from: absolute, plain characters.
const CERT_PATH_RE = /^\/[A-Za-z0-9_.\/-]{1,240}$/;

// Civil date (year, month 1..12, day 1..31) -> days since Unix epoch (Howard Hinnant algorithm); avoids timezone drift.
function civil_days(y, m, d) {
	y -= m <= 2 ? 1 : 0;
	let era = int(y / 400);
	let yoe = y - era * 400;
	let doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
	let doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}

// Parses OpenSSL GMT timestamp ("Jan 22 21:02:03 2027 GMT") into UTC epoch seconds, or null.
function parse_x509_time(text) {
	let m = match(trim(text ?? ''), /^([A-Z][a-z]{2})[ ]+([0-9]{1,2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4})/);
	if (!m || !MONTHS[m[1]])
		return null;
	let days = civil_days(+m[6], MONTHS[m[1]], +m[2]);
	return days * 86400 + (+m[3]) * 3600 + (+m[4]) * 60 + (+m[5]);
}

// The metadata of the certificate at `path` as `openssl x509` reports it, or null.
function read_cert(path) {
	let r = command_result(`openssl x509 -in '${path}' -noout -subject -issuer -dates -ext subjectAltName -text 2>/dev/null`, { timeout: 6, max_output: 65536 });
	if (!r.ok || !r.output)
		return null;
	let text = r.output;
	let subj = match(text, /subject=([^\n]+)/)?.[1] ?? '';
	let iss = match(text, /issuer=([^\n]+)/)?.[1] ?? '';
	let nb = match(text, /notBefore=([^\n]+)/)?.[1] ?? '';
	let na = match(text, /notAfter=([^\n]+)/)?.[1] ?? '';
	let nb_t = parse_x509_time(nb), na_t = parse_x509_time(na);
	let sans = [];
	let san_block = match(text, /X509v3 Subject Alternative Name:[^\n]*\n[ \t]*([^\n]+)/);
	if (san_block) {
		for (let item in split(san_block[1], ',')) {
			let v = trim(replace(trim(item), /^(DNS|IP Address):/, ''));
			if (v != '' && index(sans, v) < 0)
				push(sans, v);
		}
	}
	let pk_alg = match(text, /Public Key Algorithm: ([^\n]+)/)?.[1] ?? '';
	let pk_bits = match(text, /Public-Key: \(([0-9]+) bit\)/)?.[1];
	let asn1 = match(text, /ASN1 OID: ([^\n]+)/)?.[1];
	let key_info = match(pk_alg, /ecPublicKey/i)
		? `EC ${asn1 ?? (pk_bits ? pk_bits + '-bit' : '')}`
		: match(pk_alg, /rsa/i)
			? `RSA ${pk_bits ? pk_bits + '-bit' : ''}`
			: trim(pk_alg);
	let cn = match(subj, /CN ?= ?([^,/\n]+)/)?.[1] ?? trim(subj);
	let issuer_cn = match(iss, /O ?= ?([^,/\n]+)/)?.[1] ?? match(iss, /CN ?= ?([^,/\n]+)/)?.[1] ?? trim(iss);
	return {
		path,
		cn: trim(cn),
		subject: trim(subj),
		issuer: trim(issuer_cn),
		self_signed: trim(subj) != '' && trim(subj) == trim(iss),
		not_before: nb_t,
		not_after: na_t,
		sans,
		key_info: trim(key_info),
	};
}

// Reads public metadata of one X.509 certificate via `openssl x509`; never reads private key files. What openssl says is
// kept in `cache` until the file changes; the days left are worked out on every call.
function inspect_cert(path, used_by, cache) {
	if (!one_line(path) || !match(path, CERT_PATH_RE) || index(path, '..') >= 0 || match(path, /\.key$/i))
		return null;
	let st = stat(path);
	if (!st || st.type != 'file')
		return null;
	let key = `${st.mtime}:${st.ctime}:${st.size}:${st.inode}`;
	if (cache.certs[path]?.key != key) {
		let info = read_cert(path);
		if (!info)
			return null;
		cache.certs[path] = { key, info };
		cache.changed = true;
	}
	let info = cache.certs[path].info;
	let na_t = info.not_after, now = time();
	return { ...info, days_left: na_t != null ? int((na_t - now) / 86400) : null, expired: na_t != null && na_t <= now, used_by };
}

// The display name and option variable names of an acme.sh DNS API script, from the `*_info` text at its head:
// { id, name, options }.
function read_dns_provider(path, id) {
	let fd = open(path, 'r');
	if (!fd) return { id, name: id, options: [] };
	let head = fd.read(900) ?? '';
	fd.close();
	let name = id;
	let options = [];
	let in_info = false;
	let in_opts = false;
	for (let line in split(head, '\n')) {
		if (!in_info) {
			let m = match(line, /_info=['"](.*)$/);
			if (m) {
				in_info = true;
				let first = trim(replace(m[1], /['"]$/, ''));
				if (length(first)) name = first;
				if (match(m[1], /['"]$/)) break;
			}
			continue;
		}
		if (match(line, /^['"][ \t]*$/)) break;
		if (match(line, /^Options(Alt)?:/)) { in_opts = true; continue; }
		if (match(line, /^[A-Za-z]+:/)) { in_opts = false; continue; }
		if (in_opts) {
			let om = match(line, /^[ \t]+([A-Za-z0-9_]+)/);
			if (om && length(options) < 10 && index(options, om[1]) < 0)
				push(options, om[1]);
		}
	}
	return { id, name, options };
}

// The `status` method: TLS certificates from uhttpd, /etc/ssl/acme and /etc/acme, the cert/key pairs uhttpd can use and
// the acme configuration (credential variable names only, never their values).
function status() {
	let by_real = {};
	let add = (path, label) => {
		if (!one_line(path) || !match(path, CERT_PATH_RE) || index(path, '..') >= 0 || match(path, /\.(key|csr|conf)$/i))
			return;
		let real = realpath(path) ?? path;
		let entry = (by_real[real] ??= { path, used_by: [] });
		if (label && index(entry.used_by, label) < 0)
			push(entry.used_by, label);
	};

	let uh = uci_all('uhttpd');
	for (let name, s in uh) {
		if (s['.type'] == 'uhttpd' && s.cert)
			add(s.cert, `uhttpd (${name})`);
	}

	for (let f in sort(lsdir('/etc/ssl/acme') ?? [])) {
		if (match(f, /\.fullchain\.crt$/) || (match(f, /\.crt$/) && !match(f, /\.(ca|chain)\.crt$/)))
			add(`/etc/ssl/acme/${f}`, 'ACME');
	}

	let acme_uci = uci_all('acme');
	let acme_certs = [];
	let account_email = null;
	let global_section = null;
	let acme_debug = false;
	for (let name, s in acme_uci) {
		if (s['.type'] == 'acme' && !global_section) {
			global_section = name;
			account_email = s.account_email ?? null;
			acme_debug = s.debug == '1';
		}
		if (s['.type'] == 'cert') {
			let domains = as_list(s.domains);
			// Expose only credential variable names (before '='), never secret values.
			let cred_names = [];
			for (let line in as_list(s.credentials)) {
				let eq = index(line, '=');
				let k = eq > 0 ? trim(substr(line, 0, eq)) : '';
				if (k != '' && index(cred_names, k) < 0) push(cred_names, k);
			}
			let kt = s.key_type;
			if (!kt && s.keylength)
				kt = index(s.keylength, 'ec-') == 0 ? replace(s.keylength, /^ec-/, 'ec') : `rsa${s.keylength}`;
			let legacy_options = [];
			if (s.keylength != null) push(legacy_options, 'keylength');
			if (s.use_staging != null) push(legacy_options, 'use_staging');
			push(acme_certs, {
				name,
				enabled: s.enabled != '0',
				staging: s.staging == '1' || s.use_staging == '1',
				domains,
				key_type: kt ?? 'ec256',
				validation_method: s.validation_method ?? (s.dns ? 'dns' : 'webroot'),
				dns: s.dns ?? null,
				days: s.days ?? null,
				calias: s.calias ?? null,
				dalias: s.dalias ?? null,
				acme_server: s.acme_server ?? null,
				dns_wait: s.dns_wait ?? null,
				listen_port: s.listen_port ?? null,
				credential_names: cred_names,
				legacy_options,
			});
			if (s.enabled != '0' && length(domains)) {
				let main = domains[0];
				for (let p in [`/etc/acme/${main}_ecc/fullchain.cer`, `/etc/acme/${main}/fullchain.cer`])
					if (stat(p)) add(p, `acme (${name})`);
			}
		}
	}

	// Reading the ~200 DNS API scripts takes a while; the list only changes with the package (the directory with it).
	let cache = { ...cache_read('certs'), changed: false };
	cache.certs ??= {};
	let api_dir = '/usr/lib/acme/client/dnsapi';
	let api_key = `${stat(api_dir)?.mtime}`;
	if (cache.providers?.key != api_key) {
		let found = [];
		for (let f in sort(lsdir(api_dir) ?? [])) {
			let m = match(f, /^(dns_[A-Za-z0-9_-]+)\.sh$/);
			if (m) push(found, read_dns_provider(`${api_dir}/${f}`, m[1]));
		}
		cache.providers = { key: api_key, list: sort(found, (a, b) => {
			let la = lc(a.name), lb = lc(b.name);
			return la < lb ? -1 : la > lb ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
		}) };
		cache.changed = true;
	}
	let dns_providers = cache.providers.list;

	// Discover usable cert/key pairs for the uhttpd TLS picker (never reading key contents).
	let cert_pairs = [];
	for (let f in sort(lsdir('/etc/ssl/acme') ?? [])) {
		let m = match(f, /^(.+)\.fullchain\.crt$/);
		if (!m) continue;
		let cp = `/etc/ssl/acme/${f}`;
		let kp = `/etc/ssl/acme/${m[1]}.key`;
		if (stat(kp))
			push(cert_pairs, { label: `ACME · ${m[1]}`, cert: cp, key: kp });
	}
	if (stat('/etc/uhttpd.crt') && stat('/etc/uhttpd.key'))
		push(cert_pairs, { label: 'uhttpd default (/etc/uhttpd.crt)', cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key' });

	let list = [];
	let by_cert = {};
	for (let real, meta in by_real) {
		let info = inspect_cert(meta.path, meta.used_by, cache);
		if (!info) continue;
		// Deduplicate identical cert copies (e.g. .crt, .fullchain.crt, fullchain.cer) by subject + expiry.
		let key = `${info.subject}|${info.not_after ?? ''}`;
		if (by_cert[key]) {
			for (let u in info.used_by)
				if (index(by_cert[key].used_by, u) < 0)
					push(by_cert[key].used_by, u);
		} else {
			by_cert[key] = info;
			push(list, info);
		}
	}
	list = sort(list, (a, b) => (a.days_left ?? 99999) - (b.days_left ?? 99999));
	if (cache.changed)
		cache_write('certs', { certs: cache.certs, providers: cache.providers });

	return {
		generated: time(),
		openssl: trim(command_result('command -v openssl 2>/dev/null', { timeout: 3 }).output ?? '') != '',
		acme: {
			installed: stat('/etc/init.d/acme') != null,
			global_section,
			account_email,
			debug: acme_debug,
			dns_providers,
			configs: sort(acme_certs, (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
		},
		cert_pairs,
		certs: list,
	};
}

// The `renew` method: runs `/etc/init.d/acme renew`.
function acme_renew() {
	if (!stat('/etc/init.d/acme'))
		return { ok: false, output: '', error: 'ACME service is not installed.' };
	let r = command_result('/etc/init.d/acme renew 2>&1', { timeout: 15 });
	return { ok: r.ok, output: trim(r.output ?? ''), error: r.ok ? null : (trim(r.output ?? '') || 'ACME renewal failed.') };
}

// The `abort` method: stops a renewal in progress.
function acme_abort() {
	if (!stat('/etc/init.d/acme'))
		return { ok: false, output: '', error: 'ACME service is not installed.' };
	let r = command_result('/etc/init.d/acme abort 2>&1', { timeout: 10 });
	return { ok: r.ok, output: trim(r.output ?? ''), error: r.ok ? null : (trim(r.output ?? '') || 'ACME abort failed.') };
}

// rpcd registration: ubus object flab.certs.
return deferred({
	'flab.certs': {
		// TLS certificates and the acme configuration.
		status: { call: status },
		renew: { write: true, call: acme_renew },
		abort: { write: true, call: acme_abort },
	},
});
