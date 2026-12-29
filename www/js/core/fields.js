// Shared handling of editable UCI options, used by every page that edits a config (System settings, DHCP, DNS, Dynamic DNS,
// firewall, WireGuard, ...). Pure functions with no DOM and no network.
//
// A page describes its options as a table of fields (see pages/settings/schema.js for the full format):
//   { key, type: string | text | bool | int | enum | list, label, hint?, default?, check?, min?, max?, options?, labels?,
//     number?, numbered?, items?, blank? }
// (`items` is the fixed set of values a list may hold, `labels` gives each value of an enum a description, `numbered` shows the
// value before it in the drop-down ("1: Block private addresses"; the DNS page uses it for levels that are numbers in the file),
// `blank` is the text of an enum's empty choice when it has no default (for example "choose a network") and `number`
// makes an int a number input) and these functions read a field's value from a UCI section, normalize and compare values,
// describe them for the review list, and validate them. A value in a form is a string ('' = not set), a boolean (a
// checkbox, with the OpenWrt default when the option is absent) or an array of strings (a list).

import { parseAddress, parseCidr } from './ip.js';
import { t } from './i18n.js';

//#region Reading UCI

// The options of a section as `uci get` returns it, without its bookkeeping keys (.type, .name, .anonymous).
const optionsOf = section => Object.fromEntries(Object.entries(section).filter(([k]) => !k.startsWith('.')));

// Every section of a type in file order, as [{ section, values }] where `section` is the UCI name (anonymous
// sections are named cfgXXXXXX by uci) and `values` the options.
export function sectionsOf(cfg, type) {
  return Object.entries(cfg ?? {})
    .filter(([, s]) => s['.type'] === type)
    .map(([name, s]) => ({ section: s['.name'] ?? name, values: optionsOf(s) }));
}

// UCI spells booleans several ways; `fallback` is the value when the option is absent or unrecognized.
export function uciBool(v, fallback) {
  const s = String(v ?? '').toLowerCase();
  if (['1', 'true', 'yes', 'on', 'enabled'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'disabled'].includes(s)) return false;
  return fallback;
}

// A UCI option as a list: a single value may hold several words separated by spaces; absent is empty.
export const asList = v => (v == null ? [] : Array.isArray(v) ? v.map(String) : String(v).trim().split(/\s+/).filter(Boolean));

// The form value of a field from the raw option value on the router: a boolean (the default when absent), a
// list, or a string ('' = not set).
export function valueOf(field, raw) {
  if (field.type === 'bool') return uciBool(raw, field.default ?? false);
  if (field.type === 'list') return asList(raw);
  return raw == null ? '' : String(raw);
}

// The form values of `fields` from a section's raw options.
export const valuesOf = (fields, raw) => Object.fromEntries(fields.map(f => [f.key, valueOf(f, raw[f.key])]));

//#endregion

//#region Comparing and describing values

// A value as it will be written: strings trimmed (text keeps inner line breaks), lists trimmed without blanks.
export function normalize(field, v) {
  if (field.type === 'list') return v.map(s => s.trim()).filter(Boolean);
  if (field.type === 'bool') return v;
  return field.type === 'text' ? v.replace(/\r\n/g, '\n').trim() : v.trim();
}

// A value for the review list: on/off, a comma list, the text, or "default" when empty.
export function show(field, v) {
  if (field.type === 'bool') return v ? t('on') : t('off');
  if (field.type === 'list') return v.length ? v.join(', ') : t('none');
  return v === '' ? t('default') : v.length > 60 ? `${v.slice(0, 57)}…` : v;
}

// Whether two lists hold the same values in the same order.
export const listEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Whether two normalized values differ.
export const differs = (field, a, b) => (field.type === 'list' ? a.join('\n') !== b.join('\n') : a !== b);

// Whether a list value has blank rows that normalizing would drop (a row added and not filled in yet).
export const hasBlankRows = (field, v) => field.type === 'list' && v.length !== normalize(field, v).length;

// UCI booleans are written as '1' / '0'.
export const flag = b => (b ? '1' : '0');

//#endregion

//#region Free-text options
// The editors of one section's text options (Squid, Cloudflare Tunnel) compare them as trimmed strings; `fields` are [key, label] pairs.

// A value as a trimmed string; '' when absent.
export const trimmed = v => (v == null ? '' : String(v).trim());

// Review entries [{ key, label, from, to }] for the options that differ between the router's values and the draft.
export const textChanges = (fields, before, draft) => fields.flatMap(([key, label]) => {
  const a = trimmed(before[key]), b = trimmed(draft[key]);
  return a === b ? [] : [{ key, label, from: a || t('(default)'), to: b || t('(default)') }];
});

// The values to set and the options to delete (emptied ones) to turn `before` into `draft`.
export function textPlan(fields, before, draft) {
  const values = {};
  const options = [];
  for (const [key] of fields) {
    const next = trimmed(draft[key]);
    if (trimmed(before[key]) === next) continue;
    if (next) values[key] = next;
    else options.push(key);
  }
  return { values, options };
}

// The label of the first changed option that `after`, read back once applied, does not hold; null when all were kept.
export const textNotKept = (fields, before, draft, after) => fields.find(([key]) => trimmed(before[key]) !== trimmed(draft[key]) && trimmed(after[key]) !== trimmed(draft[key]))?.[1] ?? null;

//#endregion

//#region Validation

// Syntax checks, not full parsers: they catch typos before a daemon rejects the value. HOSTNAME is RFC 1123 (labels of up to 63 letters, digits and
// inner hyphens, 253 characters in all); IPv4, IPv6 and CIDR checks delegate to core/ip.js.
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
export const MAC = /^[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}$/;
// Bare addresses only: a CIDR is neither.
const isIp4 = s => parseAddress(s)?.family === 4;
const isIp6 = s => parseAddress(s)?.family === 6;

// Whether `s` can be given to a daemon as a server: a host name, an IPv4 address or an IPv6 address (an IPv4 address is also a valid HOSTNAME).
export const validServer = s => HOSTNAME.test(s) || isIp6(s);

// The checks a field's `check` names: each returns an error message, or null when the value is fine.
// They run on non-empty values only (an empty value means "not set").
export const CHECKS = {
  label: v => (LABEL.test(v) ? null : t('must be one name of letters, digits and hyphens, without dots or spaces')),
  host: v => (validServer(v) ? null : t('is not a valid host name or IP address')),
  domain: v => (HOSTNAME.test(v) ? null : t('is not a valid domain name')),
  ip: v => (parseAddress(v) ? null : t('is not an IP address')),
  ip4: v => (isIp4(v) ? null : t('is not an IPv4 address')),
  ip6: v => (isIp6(v) ? null : t('is not an IPv6 address')),
  ip4ignore: v => (v === 'ignore' || isIp4(v) ? null : t('must be an IPv4 address, or "ignore"')),
  prefix6: v => (parseCidr(v, { family: 6, bare: 'refuse' }) ? null : t('must be an IPv6 prefix such as 2001:db8::/32')),
  mac: v => (MAC.test(v) ? null : t('is not a MAC address such as 00:11:22:33:44:55')),
  duid: v => (/^([0-9A-Fa-f]{2})+(%[0-9A-Fa-f]+)?$/.test(v) ? null : t('must be hexadecimal digits in pairs, optionally followed by %IAID')),
  hostid: v => (v === 'ignore' || /^[0-9A-Fa-f]{1,16}$/.test(v) ? null : t('must be up to 16 hexadecimal digits, or "ignore"')),
  duration: v => (v === 'infinite' || /^\d+[smhdw]?$/.test(v) ? null : t('must be a time such as 12h, 30m, 3600 or infinite')),
  uri: v => (/^https?:\/\/\S+$/.test(v) ? null : t('must be an http or https address')),
  url: v => (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+$/.test(v) ? null : t('must be an address such as tftp://[fd11::1]/pxe.efi')),
  dnr: v => (/^\d{1,5}\s+[A-Za-z0-9.-]+(\s+\S+)*$/.test(v) && +v.split(/\s+/)[0] <= 65535 ? null : t('must be "priority domain-name [addresses] [parameters]", for example 1 dns.example.com 192.0.2.1 alpn=h2')),
  path: v => (/^\/\S+$/.test(v) ? null : t('must be an absolute path without spaces')),
  seed: v => (v === '0' || /^\/\S+$/.test(v) ? null : t('must be 0 or an absolute path without spaces')),
  ifname: v => (/^[A-Za-z0-9_.-]+$/.test(v) ? null : t('must be a network interface name (letters, digits, _ . -)')),
  // Wireless radio options: a channel or a range of channels, a data rate in kb/s, a high throughput capability.
  wifichannels: v => { const m = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(v); return m && (!m[2] || +m[1] <= +m[2]) ? null : t('must be a channel or a range such as 36 or 1-11'); },
  wifirate: v => (/^\d+$/.test(v) && +v > 0 ? null : t('must be a rate in kb/s, such as 6000')),
  htcapab: v => (/^\[?[A-Za-z0-9+-]+\]?$/.test(v) ? null : t('must be a capability such as SHORT-GI-40 or LDPC')),
  // The characters ddns-scripts accepts in a host name or DNS server (it also allows "@") and in a domain (which may also hold "*").
  ddnshost: v => (/^[@A-Za-z0-9.:_-]+$/.test(v) ? null : t('may only contain letters, digits and @ . : _ -')),
  ddnsdomain: v => (/^[@A-Za-z0-9._*-]+$/.test(v) ? null : t('may only contain letters, digits and @ . _ * -')),
  // A proxy as [user:password@]host:port, the port being required (an IPv6 host goes in square brackets).
  proxy: v => (/^([^@\s/]*:[^@\s/]*@)?(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):\d{1,5}$/.test(v) ? null : t('must be [user:password@]host:port, with the port')),
};

// The error for one non-empty value of a field, or null.
function fieldError(field, v) {
  if (field.type === 'int') {
    if (!/^\d+$/.test(v)) return t('must be a whole number');
    const n = +v;
    if (field.min != null && n < field.min) return t('must be at least {min}', { min: field.min });
    if (field.max != null && n > field.max) return t('must be at most {max}', { max: field.max });
    return null;
  }
  if (field.type === 'enum') return field.options.includes(v) ? null : t('must be one of {list}', { list: field.options.join(', ') });
  if (field.items && !field.items.includes(v)) return t('must be one of {list}', { list: field.items.join(', ') });
  if (field.type === 'string' && /[\r\n]/.test(v)) return t('must be a single line');
  return field.check ? CHECKS[field.check](v) : null;
}

// The errors of one field's draft value as [{ index?, text }], where `label` introduces each message. A list
// reports the row of each invalid or repeated item (blank rows are ignored); other fields report one error.
export function errorsOf(field, draftValue, label = field.label) {
  const out = [];
  if (field.type === 'bool') return out;
  if (field.type === 'list') {
    const seen = new Set();
    draftValue.forEach((raw, index) => {
      const v = raw.trim();
      if (!v) return;
      const bad = fieldError(field, v);
      if (bad) out.push({ index, text: t('{label}: "{value}" {problem}.', { label: t(label), value: v, problem: bad }) });
      else if (seen.has(v.toLowerCase())) out.push({ index, text: t('{label}: "{value}" is listed twice.', { label: t(label), value: v }) });
      seen.add(v.toLowerCase());
    });
    return out;
  }
  const v = normalize(field, draftValue);
  const bad = v ? fieldError(field, v) : null;
  if (bad) out.push({ text: t('{label} {problem}.', { label: t(label), problem: bad }) });
  return out;
}

//#endregion
