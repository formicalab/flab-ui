// Pure DOM-free model for the Web server (uhttpd) section of System settings: reading /etc/config/uhttpd, building
// the editable draft, computing human-readable changes for the review bell, validating (including self-lockout guards),
// building UCI ops, and verifying read-back after apply.
export const CONFIG = 'uhttpd';

const asList = v => (Array.isArray(v) ? v.map(String) : v != null && v !== '' ? [String(v)] : []);
const parseLines = v => String(v ?? '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
const boolOf = v => v === '1' || v === true;
const strOf = v => (v == null ? '' : String(v).trim());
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

function normSection(raw, fields) {
  const values = {};
  for (const f of fields) {
    const v = raw?.[f.key];
    if (f.type === 'list') values[f.key] = asList(v);
    else if (f.type === 'bool') values[f.key] = boolOf(v);
    else values[f.key] = strOf(v ?? f.def ?? '');
  }
  return values;
}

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

function fmtVal(f, val) {
  if (f.type === 'bool') return val ? 'on' : 'off';
  if (f.type === 'list') return val.length ? val.join(', ') : '(empty)';
  return val || '(default)';
}

function normDraftVal(f, val) {
  if (f.type === 'list') return parseLines(val);
  if (f.type === 'bool') return Boolean(val);
  return strOf(val);
}

export function changesOf(base, draft) {
  const out = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    for (const f of INSTANCE_FIELDS) {
      const a = inst.values[f.key];
      const b = normDraftVal(f, dv[f.key]);
      const same = f.type === 'list' ? listEq(a, b) : a === b;
      if (!same) out.push({ key: `${inst.name}.${f.key}`, label: `${inst.name}: ${f.label}`, from: fmtVal(f, a), to: fmtVal(f, b) });
    }
  }
  if (base.defaults && draft.defaults) {
    for (const f of DEFAULT_FIELDS) {
      const a = base.defaults.values[f.key];
      const b = normDraftVal(f, draft.defaults[f.key]);
      if (a !== b) out.push({ key: `defaults.${f.key}`, label: `defaults: ${f.label}`, from: fmtVal(f, a), to: fmtVal(f, b) });
    }
  }
  return out;
}

export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

export function problems(base, draft, { isHttps = false } = {}) {
  const errors = [];
  const warnings = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const isMain = inst.name === 'main';
    const http = parseLines(dv.listen_http);
    const https = parseLines(dv.listen_https);
    const cert = strOf(dv.cert);
    const key = strOf(dv.key);
    const home = strOf(dv.home);
    const ubusPrefix = strOf(dv.ubus_prefix);

    if (!http.length && !https.length)
      errors.push({ key: `${inst.name}.listen_https`, message: `${inst.name}: Specify at least one HTTP or HTTPS listen address.` });
    if (isMain && isHttps && !https.length)
      errors.push({ key: `${inst.name}.listen_https`, message: 'Cannot remove all HTTPS listeners on main while signed in over HTTPS.' });
    if (isMain && !ubusPrefix)
      errors.push({ key: `${inst.name}.ubus_prefix`, message: 'ubus_prefix is required on main so flab-ui can talk to rpcd.' });
    if ((cert && !key) || (!cert && key))
      errors.push({ key: `${inst.name}.${cert ? 'key' : 'cert'}`, message: `${inst.name}: TLS certificate and private key paths must both be set or both empty.` });
    if (!home)
      errors.push({ key: `${inst.name}.home`, message: `${inst.name}: Document root (home) is required.` });
    if (https.length && (!cert || !key))
      warnings.push({ key: `${inst.name}.cert`, message: `${inst.name}: HTTPS listener configured without explicit cert/key paths (uhttpd will use self-signed defaults).` });

    for (const f of INSTANCE_FIELDS.filter(x => x.type === 'int')) {
      const raw = strOf(dv[f.key]);
      if (raw === '') continue;
      if (!/^\d+$/.test(raw) || Number(raw) < f.min || Number(raw) > f.max)
        errors.push({ key: `${inst.name}.${f.key}`, message: `${inst.name}: ${f.label} must be between ${f.min} and ${f.max}.` });
    }
  }
  if (base.defaults && draft.defaults) {
    for (const f of DEFAULT_FIELDS.filter(x => x.type === 'int')) {
      const raw = strOf(draft.defaults[f.key]);
      if (raw === '' || !/^\d+$/.test(raw) || Number(raw) < f.min || Number(raw) > f.max)
        errors.push({ key: `defaults.${f.key}`, message: `defaults: ${f.label} must be between ${f.min} and ${f.max}.` });
    }
  }
  return { errors, warnings };
}

export function plan(base, draft) {
  const ops = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const setVals = {};
    const delOpts = [];
    for (const f of INSTANCE_FIELDS) {
      const a = inst.values[f.key];
      const b = normDraftVal(f, dv[f.key]);
      const same = f.type === 'list' ? listEq(a, b) : a === b;
      if (same) continue;
      if (f.type === 'bool') setVals[f.key] = b ? '1' : '0';
      else if (f.type === 'list') { if (b.length) setVals[f.key] = b; else delOpts.push(f.key); }
      else { if (b !== '') setVals[f.key] = b; else delOpts.push(f.key); }
    }
    if (Object.keys(setVals).length) ops.push({ op: 'set', config: CONFIG, section: inst.name, values: setVals });
    if (delOpts.length) ops.push({ op: 'delete', config: CONFIG, section: inst.name, options: delOpts });
  }
  if (base.defaults && draft.defaults) {
    const setVals = {};
    for (const f of DEFAULT_FIELDS) {
      const a = base.defaults.values[f.key];
      const b = normDraftVal(f, draft.defaults[f.key]);
      if (a !== b) setVals[f.key] = b || f.def || '';
    }
    if (Object.keys(setVals).length) ops.push({ op: 'set', config: CONFIG, section: base.defaults.name, values: setVals });
  }
  return ops;
}

export function checkApplied(base, after, draft) {
  const stuck = [];
  for (const inst of base.instances) {
    const dv = draft.instances?.[inst.name];
    if (!dv) continue;
    const post = after.instances.find(i => i.name === inst.name);
    if (!post) { stuck.push(inst.name); continue; }
    for (const f of INSTANCE_FIELDS) {
      const before = inst.values[f.key];
      const wanted = normDraftVal(f, dv[f.key]);
      const same = f.type === 'list' ? listEq(before, wanted) : before === wanted;
      if (same) continue;
      const actual = post.values[f.key];
      const ok = f.type === 'list' ? listEq(actual, wanted) : actual === wanted;
      if (!ok) stuck.push(`${inst.name}.${f.key}`);
    }
  }
  if (base.defaults && draft.defaults && after.defaults) {
    for (const f of DEFAULT_FIELDS) {
      const before = base.defaults.values[f.key];
      const wanted = normDraftVal(f, draft.defaults[f.key]);
      if (before === wanted) continue;
      if (after.defaults.values[f.key] !== wanted) stuck.push(`defaults.${f.key}`);
    }
  }
  if (stuck.length) throw new Error(`uhttpd did not keep the saved values (${stuck.join(', ')}).`);
}
