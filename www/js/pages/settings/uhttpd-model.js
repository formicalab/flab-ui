// Pure DOM-free model for the Web server (uhttpd) section of System settings: reading /etc/config/uhttpd, building
// the editable draft, computing human-readable changes for the review bell, validating (including self-lockout guards),
// building UCI ops, and verifying read-back after apply.
import { trimmed } from '../../core/fields.js';
import { sectionOps } from '../../core/ops.js';
import { t } from '../../core/i18n.js';

export const CONFIG = 'uhttpd';

// A list option as an array: a single value stays one item (uhttpd listen addresses contain no separator to split on).
const asList = v => (Array.isArray(v) ? v.map(String) : v != null && v !== '' ? [String(v)] : []);
// The list typed in a textarea: one item per line, spaces or commas also separate.
const parseLines = v => String(v ?? '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
const boolOf = v => v === '1' || v === true;
const listEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const INSTANCE_FIELDS = [
  { key: 'listen_http', label: 'HTTP listeners', type: 'list' },
  { key: 'listen_https', label: 'HTTPS listeners', type: 'list' },
  { key: 'redirect_https', label: 'Redirect HTTP to HTTPS', type: 'bool' },
  { key: 'rfc1918_filter', label: 'RFC1918 filter', type: 'bool' },
  { key: 'cert', label: 'TLS certificate path', type: 'string' },
  { key: 'key', label: 'TLS private key path', type: 'string' },
  { key: 'home', label: 'Document root (home)', type: 'string' },
  { key: 'ubus_prefix', label: 'ubus prefix', type: 'string' },
  { key: 'cgi_prefix', label: 'CGI prefix', type: 'string' },
  { key: 'no_symlinks', label: 'Disallow symlinks outside root', type: 'bool' },
  { key: 'no_dirlists', label: 'Disable directory listings', type: 'bool' },
  { key: 'max_requests', label: 'Max concurrent requests', type: 'int', min: 1, max: 1000 },
  { key: 'max_connections', label: 'Max connections', type: 'int', min: 1, max: 10000 },
  { key: 'script_timeout', label: 'Script timeout (s)', type: 'int', min: 1, max: 3600 },
  { key: 'network_timeout', label: 'Network timeout (s)', type: 'int', min: 1, max: 3600 },
  { key: 'http_keepalive', label: 'HTTP keepalive (s)', type: 'int', min: 0, max: 3600 },
  { key: 'tcp_keepalive', label: 'TCP keepalive (s)', type: 'int', min: 0, max: 3600 },
];

const DEFAULT_FIELDS = [
  { key: 'key_type', label: 'Key type', type: 'string', def: 'ec' },
  { key: 'ec_curve', label: 'EC curve', type: 'string', def: 'P-256' },
  { key: 'bits', label: 'RSA bits', type: 'int', min: 1024, max: 8192, def: '2048' },
  { key: 'days', label: 'Validity (days)', type: 'int', min: 1, max: 3650, def: '397' },
  { key: 'commonname', label: 'Common Name', type: 'string', def: 'OpenWrt' },
  { key: 'country', label: 'Country', type: 'string', def: 'ZZ' },
  { key: 'state', label: 'State', type: 'string', def: 'Somewhere' },
  { key: 'location', label: 'Location', type: 'string', def: 'Unknown' },
];

// The values of the `fields` of one raw section: lists as arrays, switches as booleans, the rest trimmed strings.
function normSection(raw, fields) {
  const values = {};
  for (const f of fields) {
    const v = raw?.[f.key];
    if (f.type === 'list') values[f.key] = asList(v);
    else if (f.type === 'bool') values[f.key] = boolOf(v);
    else values[f.key] = trimmed(v ?? f.def ?? '');
  }
  return values;
}

// The uhttpd instances ('main' first) and the certificate defaults from `uci get uhttpd`, plus whether the daemon runs
// (`service list`) and the certificate pairs found on the router (flab.certs status).
export function readUhttpd(cfg, svc = null, certs = null) {
  const instances = [];
  let defaults = null;
  for (const [name, s] of Object.entries(cfg ?? {})) {
    if (s?.['.type'] === 'uhttpd') instances.push({ name, values: normSection(s, INSTANCE_FIELDS) });
    else if (s?.['.type'] === 'cert' && !defaults) defaults = { name, values: normSection(s, DEFAULT_FIELDS) };
  }
  instances.sort((a, b) => (a.name === 'main' ? -1 : b.name === 'main' ? 1 : a.name.localeCompare(b.name)));
  const insts = Object.values(svc?.uhttpd?.instances ?? {});
  return {
    instances,
    defaults,
    running: insts.some(i => i.running),
    certPairs: certs?.cert_pairs ?? [],
  };
}

// The form's values; lists become one item per line for their textarea.
export function draftFrom(base) {
  const instances = {};
  for (const inst of base.instances) {
    const copy = {};
    for (const f of INSTANCE_FIELDS) {
      const v = inst.values[f.key];
      copy[f.key] = f.type === 'list' ? v.join('\n') : v;
    }
    instances[inst.name] = copy;
  }
  const defaults = base.defaults ? { ...base.defaults.values } : null;
  return { instances, defaults };
}

// A value as the review list shows it.
function fmtVal(f, val) {
  if (f.type === 'bool') return val ? t('on') : t('off');
  if (f.type === 'list') return val.length ? val.join(', ') : t('(empty)');
  return val || t('(default)');
}

// A draft value in the form it is compared and written.
function normDraftVal(f, val) {
  if (f.type === 'list') return parseLines(val);
  if (f.type === 'bool') return Boolean(val);
  return trimmed(val);
}

// Whether two normalized values of field `f` are equal.
const sameValue = (f, a, b) => (f.type === 'list' ? listEq(a, b) : a === b);

// The fields of one section that the draft `dv` changes, as [field, old, new].
const changedFields = (fields, values, dv) => fields
  .map(f => [f, values[f.key], normDraftVal(f, dv[f.key])])
  .filter(([f, a, b]) => !sameValue(f, a, b));

// The changes for the review list.
export function changesOf(base, draft) {
  const out = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    for (const [f, a, b] of changedFields(INSTANCE_FIELDS, inst.values, dv))
      out.push({ key: `${inst.name}.${f.key}`, label: `${inst.name}: ${t(f.label)}`, from: fmtVal(f, a), to: fmtVal(f, b) });
  }
  if (base.defaults && draft.defaults) {
    for (const [f, a, b] of changedFields(DEFAULT_FIELDS, base.defaults.values, draft.defaults))
      out.push({ key: `defaults.${f.key}`, label: t('defaults: {label}', { label: t(f.label) }), from: fmtVal(f, a), to: fmtVal(f, b) });
  }
  return out;
}

// Dirty means the review has at least one change to list.
export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

// Errors and warnings (see core/editpage.js), including the ones that would lock the user out of this page: `isHttps` is
// whether the page itself was loaded over HTTPS.
export function problems(base, draft, { isHttps = false } = {}) {
  const errors = [];
  const warnings = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const isMain = inst.name === 'main';
    const http = parseLines(dv.listen_http);
    const https = parseLines(dv.listen_https);
    const cert = trimmed(dv.cert);
    const key = trimmed(dv.key);
    const home = trimmed(dv.home);
    const ubusPrefix = trimmed(dv.ubus_prefix);

    if (!http.length && !https.length)
      errors.push({ key: `${inst.name}.listen_https`, text: t('{name}: Specify at least one HTTP or HTTPS listen address.', { name: inst.name }) });
    if (isMain && isHttps && !https.length)
      errors.push({ key: `${inst.name}.listen_https`, text: t('Cannot remove all HTTPS listeners on main while signed in over HTTPS.') });
    if (isMain && !ubusPrefix)
      errors.push({ key: `${inst.name}.ubus_prefix`, text: t('ubus_prefix is required on main so flab-ui can talk to rpcd.') });
    if ((cert && !key) || (!cert && key))
      errors.push({ key: `${inst.name}.${cert ? 'key' : 'cert'}`, text: t('{name}: TLS certificate and private key paths must both be set or both empty.', { name: inst.name }) });
    if (!home)
      errors.push({ key: `${inst.name}.home`, text: t('{name}: Document root (home) is required.', { name: inst.name }) });
    if (https.length && (!cert || !key))
      warnings.push(t('{name}: HTTPS listener configured without explicit cert/key paths (uhttpd will use self-signed defaults).', { name: inst.name }));

    for (const f of INSTANCE_FIELDS.filter(x => x.type === 'int')) {
      const raw = trimmed(dv[f.key]);
      if (raw === '') continue;
      if (!/^\d+$/.test(raw) || Number(raw) < f.min || Number(raw) > f.max)
        errors.push({ key: `${inst.name}.${f.key}`, text: t('{name}: {label} must be between {min} and {max}.', { name: inst.name, label: t(f.label), min: f.min, max: f.max }) });
    }
  }
  if (base.defaults && draft.defaults) {
    for (const f of DEFAULT_FIELDS.filter(x => x.type === 'int')) {
      const raw = trimmed(draft.defaults[f.key]);
      if (!/^\d+$/.test(raw) || Number(raw) < f.min || Number(raw) > f.max)
        errors.push({ key: `defaults.${f.key}`, text: t('defaults: {label} must be between {min} and {max}.', { label: t(f.label), min: f.min, max: f.max }) });
    }
  }
  return { errors, warnings };
}

// The UCI operations: changed options are set, emptied ones deleted; an emptied certificate default goes back to its default.
export function plan(base, draft) {
  const ops = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const setVals = {};
    const delOpts = [];
    for (const [f, , b] of changedFields(INSTANCE_FIELDS, inst.values, dv)) {
      if (f.type === 'bool') setVals[f.key] = b ? '1' : '0';
      else if (b.length) setVals[f.key] = b;
      else delOpts.push(f.key);
    }
    ops.push(...sectionOps(CONFIG, inst.name, setVals, delOpts));
  }
  if (base.defaults && draft.defaults) {
    const setVals = Object.fromEntries(changedFields(DEFAULT_FIELDS, base.defaults.values, draft.defaults).map(([f, , b]) => [f.key, b || f.def || '']));
    ops.push(...sectionOps(CONFIG, base.defaults.name, setVals));
  }
  return ops;
}

// Throws when the configuration read back after the apply does not hold the saved values.
export function checkApplied(base, after, draft) {
  const stuck = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const post = after.instances.find(i => i.name === inst.name);
    if (!post) { stuck.push(inst.name); continue; }
    for (const [f, , wanted] of changedFields(INSTANCE_FIELDS, inst.values, dv))
      if (!sameValue(f, post.values[f.key], wanted)) stuck.push(`${inst.name}.${f.key}`);
  }
  if (base.defaults && draft.defaults && after.defaults) {
    for (const [f, , wanted] of changedFields(DEFAULT_FIELDS, base.defaults.values, draft.defaults))
      if (after.defaults.values[f.key] !== wanted) stuck.push(`defaults.${f.key}`);
  }
  if (stuck.length) throw new Error(t('uhttpd did not keep the saved values ({list}).', { list: stuck.join(', ') }));
}
