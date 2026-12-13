// Pure DOM-free model for editing /etc/config/squid via createEditor() pending-changes bell.
export const CONFIG = 'squid';

const str = v => (v == null ? '' : String(v).trim());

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
  if (!c) return null;
  const out = { section: c.section };
  for (const [k] of FIELDS) out[k] = str(c[k]);
  return out;
}

export function changesOf(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
  const out = [];
  for (const [k, label] of FIELDS) {
    const a = str(c[k]), b = str(draft[k]);
    if (a !== b) out.push({ key: k, label, from: a || '(default)', to: b || '(default)' });
  }
  return out;
}

export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!base?.config || !draft) return { errors, warnings };
  const port = str(draft.http_port);
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    errors.push({ key: 'http_port', message: 'HTTP port must be between 1 and 65535.' });
  for (const k of ['config_file', 'coredump_dir', 'mime_table']) {
    if (str(draft[k]) && !str(draft[k]).startsWith('/'))
      errors.push({ key: k, message: `${k} must be an absolute path.` });
  }
  return { errors, warnings };
}

export function plan(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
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
  if (!base?.config || !draft || !post) return;
  for (const [k, label] of FIELDS) {
    if (str(base.config[k]) !== str(draft[k]) && str(post[k]) !== str(draft[k]))
      throw new Error(`Squid ${label} did not stick after apply.`);
  }
}
