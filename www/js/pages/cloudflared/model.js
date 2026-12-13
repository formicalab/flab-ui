// Pure DOM-free model for editing /etc/config/cloudflared with write-only tunnel token handling.
export const CONFIG = 'cloudflared';

const str = v => (v == null ? '' : String(v).trim());

const STR_FIELDS = [
  ['protocol', 'Protocol'],
  ['loglevel', 'Log level'],
  ['logfile', 'Log file'],
  ['metrics', 'Metrics address'],
  ['region', 'Region'],
  ['edge_ip_version', 'Edge IP version'],
  ['edge_bind_address', 'Edge bind address'],
  ['grace_period', 'Grace period'],
  ['retries', 'Retries'],
  ['tag', 'Tag'],
  ['config', 'Config YAML path'],
  ['origincert', 'Origin cert path'],
];

export function draftFrom(base) {
  const c = base?.config;
  if (!c) return null;
  const out = { section: c.section, enabled: Boolean(c.enabled), token: '' };
  for (const [k] of STR_FIELDS) out[k] = str(c[k]);
  return out;
}

export function changesOf(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
  const out = [];
  if (Boolean(c.enabled) !== Boolean(draft.enabled))
    out.push({ key: 'enabled', label: 'Enabled', from: c.enabled ? 'on' : 'off', to: draft.enabled ? 'on' : 'off' });
  for (const [k, label] of STR_FIELDS) {
    const a = str(c[k]), b = str(draft[k]);
    if (a !== b) out.push({ key: k, label, from: a || '(default)', to: b || '(default)' });
  }
  if (str(draft.token))
    out.push({ key: 'token', label: 'Tunnel token', from: c.token_set ? '(configured)' : '(empty)', to: 'new value (hidden)' });
  return out;
}

export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!base?.config || !draft) return { errors, warnings };
  if (str(draft.retries) && (!/^\d+$/.test(str(draft.retries)) || Number(draft.retries) > 100))
    errors.push({ key: 'retries', message: 'Retries must be an integer between 0 and 100.' });
  if (str(draft.logfile) && !str(draft.logfile).startsWith('/'))
    errors.push({ key: 'logfile', message: 'Log file must be an absolute path.' });
  if (draft.enabled && !base.config.token_set && !str(draft.token) && !str(draft.config))
    warnings.push({ key: 'token', message: 'Tunnel is enabled without a token or config.yml path.' });
  return { errors, warnings };
}

export function plan(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
  const setVals = {};
  const delOpts = [];
  if (Boolean(c.enabled) !== Boolean(draft.enabled)) setVals.enabled = draft.enabled ? '1' : '0';
  for (const [k] of STR_FIELDS) {
    const a = str(c[k]), b = str(draft[k]);
    if (a === b) continue;
    if (b) setVals[k] = b;
    else if (a) delOpts.push(k);
  }
  if (str(draft.token)) setVals.token = str(draft.token);
  const ops = [];
  if (Object.keys(setVals).length) ops.push({ op: 'set', config: CONFIG, section: draft.section, values: setVals });
  if (delOpts.length) ops.push({ op: 'delete', config: CONFIG, section: draft.section, options: delOpts });
  return ops;
}

export function checkApplied(base, after, draft) {
  const post = after?.config;
  if (!base?.config || !draft || !post) return;
  if (Boolean(post.enabled) !== Boolean(draft.enabled)) throw new Error('cloudflared enabled state did not stick.');
  for (const [k, label] of STR_FIELDS) {
    if (str(base.config[k]) !== str(draft[k]) && str(post[k]) !== str(draft[k]))
      throw new Error(`cloudflared ${label} did not stick after apply.`);
  }
  if (str(draft.token) && !post.token_set) throw new Error('cloudflared token was not stored.');
}
