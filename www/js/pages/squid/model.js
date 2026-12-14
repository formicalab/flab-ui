// Pure DOM-free model for editing /etc/config/squid and /etc/squid/squid.conf via createEditor() pending-changes bell.
export const CONFIG = 'squid';

const str = v => (v == null ? '' : String(v).trim());
const confStr = v => (v == null ? '' : String(v).replace(/\r\n/g, '\n'));

const FIELDS = [
  ['http_port', 'HTTP port'],
  ['http_port_options', 'HTTP port options'],
  ['visible_hostname', 'Visible hostname'],
  ['config_file', 'Config file'],
  ['coredump_dir', 'Coredump directory'],
  ['mime_table', 'MIME table'],
  ['ssldb', 'SSL DB path'],
  ['ssldb_options', 'SSL DB options'],
];

export function draftFrom(base) {
  const c = base?.config;
  const out = c ? { section: c.section } : { section: null };
  if (c) for (const [k] of FIELDS) out[k] = str(c[k]);
  out.squid_conf = confStr(base?.squid_conf);
  return out;
}

export function changesOf(base, draft) {
  if (!draft) return [];
  const out = [];
  const c = base?.config;
  if (c && draft.section) {
    for (const [k, label] of FIELDS) {
      const a = str(c[k]), b = str(draft[k]);
      if (a !== b) out.push({ key: k, label, from: a || '(default)', to: b || '(default)' });
    }
  }
  const origConf = confStr(base?.squid_conf);
  const nextConf = confStr(draft.squid_conf);
  if (origConf !== nextConf) {
    const aLines = origConf ? origConf.split('\n').length : 0;
    const bLines = nextConf ? nextConf.split('\n').length : 0;
    out.push({ key: 'squid_conf', label: 'squid.conf', from: `${aLines} lines`, to: `${bLines} lines` });
  }
  return out;
}

export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!draft) return { errors, warnings };
  if (base?.config && draft.section) {
    const port = str(draft.http_port);
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      errors.push({ key: 'http_port', text: 'HTTP port must be between 1 and 65535.' });
    for (const k of ['config_file', 'coredump_dir', 'mime_table']) {
      if (str(draft[k]) && !str(draft[k]).startsWith('/'))
        errors.push({ key: k, text: `${k} must be an absolute path.` });
    }
  }
  return { errors, warnings };
}

export function plan(base, draft) {
  const c = base?.config;
  if (!c || !draft?.section) return [];
  const setVals = {};
  const delOpts = [];
  for (const [k] of FIELDS) {
    const a = str(c[k]), b = str(draft[k]);
    if (a === b) continue;
    if (b) setVals[k] = b;
    else if (a) delOpts.push(k);
  }
  const ops = [];
  if (Object.keys(setVals).length) ops.push({ op: 'set', config: CONFIG, section: draft.section, values: setVals });
  if (delOpts.length) ops.push({ op: 'delete', config: CONFIG, section: draft.section, options: delOpts });
  return ops;
}

export function checkApplied(base, after, draft) {
  const post = after?.config;
  if (!base?.config || !draft?.section || !post) return;
  for (const [k, label] of FIELDS) {
    if (str(base.config[k]) !== str(draft[k]) && str(post[k]) !== str(draft[k]))
      throw new Error(`Squid ${label} did not stick after apply.`);
  }
}
