// Pure DOM-free model for editing /etc/config/cloudflared with write-only tunnel token handling.
import { textChanges, textNotKept, textPlan, trimmed } from '../../core/fields.js';
import { sectionOps } from '../../core/ops.js';
import { t } from '../../core/i18n.js';

export const CONFIG = 'cloudflared';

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

// The form's values from a flab.cloudflared status reply, or null without a UCI section. The token is never sent by the
// router: the box starts empty, and typing in it replaces the stored one.
export function draftFrom(base) {
  const c = base?.config;
  if (!c) return null;
  const out = { section: c.section, enabled: Boolean(c.enabled), token: '' };
  for (const [k] of STR_FIELDS) out[k] = trimmed(c[k]);
  return out;
}

// The changes for the review list; a new token is named but never shown.
export function changesOf(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
  const out = [];
  if (Boolean(c.enabled) !== Boolean(draft.enabled))
    out.push({ key: 'enabled', label: t('Enabled'), from: c.enabled ? t('on') : t('off'), to: draft.enabled ? t('on') : t('off') });
  const shown = v => (v === '(default)' ? t('(default)') : v);
  out.push(...textChanges(STR_FIELDS, c, draft).map(x => ({ ...x, label: t(x.label), from: shown(x.from), to: shown(x.to) })));
  if (trimmed(draft.token))
    out.push({ key: 'token', label: t('Tunnel token'), from: c.token_set ? t('(configured)') : t('(empty)'), to: t('new value (hidden)') });
  return out;
}

// Dirty means there is something to review, so a newly typed token counts.
export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

// What stops a save, and what only deserves a warning (see core/editpage.js).
export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!base?.config || !draft) return { errors, warnings };
  if (trimmed(draft.retries) && (!/^\d+$/.test(trimmed(draft.retries)) || Number(draft.retries) > 100))
    errors.push({ key: 'retries', text: t('Retries must be an integer between 0 and 100.') });
  if (trimmed(draft.logfile) && !trimmed(draft.logfile).startsWith('/'))
    errors.push({ key: 'logfile', text: t('Log file must be an absolute path.') });
  if (draft.enabled && !base.config.token_set && !trimmed(draft.token) && !trimmed(draft.config))
    warnings.push(t('Tunnel is enabled without a token or config.yml path.'));
  return { errors, warnings };
}

// The UCI operations: only what changed, emptied options deleted, the token only when a new one was typed.
export function plan(base, draft) {
  const c = base?.config;
  if (!c || !draft) return [];
  const { values, options } = textPlan(STR_FIELDS, c, draft);
  if (Boolean(c.enabled) !== Boolean(draft.enabled)) values.enabled = draft.enabled ? '1' : '0';
  if (trimmed(draft.token)) values.token = trimmed(draft.token);
  return sectionOps(CONFIG, draft.section, values, options);
}

// Throws when the status read back after the apply does not hold what was saved.
export function checkApplied(base, after, draft) {
  const post = after?.config;
  if (!base?.config || !draft || !post) return;
  if (Boolean(post.enabled) !== Boolean(draft.enabled)) throw new Error(t('cloudflared enabled state did not stick.'));
  const label = textNotKept(STR_FIELDS, base.config, draft, post);
  if (label) throw new Error(t('cloudflared {label} did not stick after apply.', { label: t(label) }));
  if (trimmed(draft.token) && !post.token_set) throw new Error(t('cloudflared token was not stored.'));
}
