// Pure DOM-free model for editing /etc/config/squid and /etc/squid/squid.conf via createEditor() pending-changes bell.
import { textChanges, textNotKept, textPlan, trimmed } from '../../core/fields.js';
import { sectionOps } from '../../core/ops.js';
import { t } from '../../core/i18n.js';

export const CONFIG = 'squid';

// The squid.conf text with LF line endings, the form it is compared and saved in.
export const confStr = v => (v == null ? '' : String(v).replace(/\r\n/g, '\n'));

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

// The form's values from a flab.squid status reply; `section` is null when there is no UCI section.
export function draftFrom(base) {
  const c = base?.config;
  const out = c ? { section: c.section } : { section: null };
  if (c) for (const [k] of FIELDS) out[k] = trimmed(c[k]);
  out.squid_conf = confStr(base?.squid_conf);
  return out;
}

// The changes for the review list; squid.conf is summarized by its line count.
export function changesOf(base, draft) {
  if (!draft) return [];
  const c = base?.config;
  const shown = v => (v === '(default)' ? t('(default)') : v);
  const out = c && draft.section ? textChanges(FIELDS, c, draft).map(x => ({ ...x, label: t(x.label), from: shown(x.from), to: shown(x.to) })) : [];
  const origConf = confStr(base?.squid_conf);
  const nextConf = confStr(draft.squid_conf);
  if (origConf !== nextConf) {
    const aLines = origConf ? origConf.split('\n').length : 0;
    const bLines = nextConf ? nextConf.split('\n').length : 0;
    out.push({ key: 'squid_conf', label: 'squid.conf', from: t('{n} lines', { n: aLines }), to: t('{n} lines', { n: bLines }) });
  }
  return out;
}

// Dirty means the review has at least one change to list.
export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

// What stops a save: a bad port or a relative path (squid.conf itself is checked by the router with squid -k parse).
export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!draft) return { errors, warnings };
  if (base?.config && draft.section) {
    const port = trimmed(draft.http_port);
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      errors.push({ key: 'http_port', text: t('HTTP port must be between 1 and 65535.') });
    for (const k of ['config_file', 'coredump_dir', 'mime_table']) {
      if (trimmed(draft[k]) && !trimmed(draft[k]).startsWith('/'))
        errors.push({ key: k, text: t('{key} must be an absolute path.', { key: k }) });
    }
  }
  return { errors, warnings };
}

// The UCI operations for the section; squid.conf is saved separately by the page.
export function plan(base, draft) {
  const c = base?.config;
  if (!c || !draft?.section) return [];
  const { values, options } = textPlan(FIELDS, c, draft);
  return sectionOps(CONFIG, draft.section, values, options);
}

// Throws when the status read back after the apply does not hold a changed option.
export function checkApplied(base, after, draft) {
  const post = after?.config;
  if (!base?.config || !draft?.section || !post) return;
  const label = textNotKept(FIELDS, base.config, draft, post);
  if (label) throw new Error(t('Squid {label} did not stick after apply.', { label: t(label) }));
}
