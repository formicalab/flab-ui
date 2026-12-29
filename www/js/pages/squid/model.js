// Pure DOM-free model for editing /etc/config/squid, /etc/squid/squid.conf and the firewall redirect of transparent mode via
// createEditor()'s pending-changes bell.
import { textChanges, textNotKept, textPlan, trimmed } from '../../core/fields.js';
import { sectionOps } from '../../core/ops.js';
import { t } from '../../core/i18n.js';
import { checkProblems, fileChange } from '../../core/filedraft.js';
import { parseConf, redirectSources, transparentPort, zoneOf } from './rules.js';

export const CONFIG = 'squid';
// The names of the firewall sections the page owns: flab_squid_http, flab_squid_http2, ...
const REDIRECT = 'flab_squid_http';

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
  // Set to make the firewall match squid.conf when neither was edited.
  out.repair = false;
  return out;
}

// The redirects squid.conf asks for, as [{ section, cidr, values }]; `values` is null when no zone holds the subnet.
export function wantedRedirects(base, conf) {
  const port = transparentPort(conf);
  if (!port) return [];
  return redirectSources(parseConf(conf)).map((cidr, i) => {
    const net = zoneOf(base?.networks, cidr);
    return {
      section: i ? `${REDIRECT}${i + 1}` : REDIRECT,
      cidr,
      // The router's own address is left out, so its web pages are not sent through the proxy.
      values: net ? { name: 'Squid transparent HTTP', src: net.zone, src_ip: cidr, src_dip: `!${net.address}`, src_dport: '80', dest_port: String(port), proto: 'tcp', family: 'ipv4', target: 'DNAT', enabled: '1' } : null,
    };
  });
}

// The firewall operations of a save. The redirects follow squid.conf only when it changes (or a repair is asked for), so an
// opened page is never dirty by itself.
function firewallOps(base, draft) {
  if (!draft.repair && confStr(base?.squid_conf) === confStr(draft.squid_conf)) return [];
  const have = base?.redirects ?? [];
  const wanted = wantedRedirects(base, draft.squid_conf).filter(w => w.values);
  const ops = [];
  for (const w of wanted) {
    const cur = have.find(r => r.section === w.section);
    if (!cur) {
      ops.push({ op: 'add', config: 'firewall', type: 'redirect', name: w.section, values: w.values });
      continue;
    }
    const values = Object.fromEntries(Object.entries(w.values).filter(([k, v]) => (k === 'enabled' ? !cur.enabled : String(cur[k] ?? '') !== v)));
    if (Object.keys(values).length) ops.push({ op: 'set', config: 'firewall', section: w.section, values });
  }
  for (const r of have)
    if (!wanted.some(w => w.section === r.section)) ops.push({ op: 'delete', config: 'firewall', section: r.section });
  return ops;
}

const describeRedirects = list => (list.length ? list.map(r => `${r.src_ip} → ${r.dest_port}`).join(', ') : t('none'));

// The changes for the review list; squid.conf is summarized by its line count.
export function changesOf(base, draft) {
  if (!draft) return [];
  const c = base?.config;
  const shown = v => (v === '(default)' ? t('(default)') : v);
  const out = c && draft.section ? textChanges(FIELDS, c, draft).map(x => ({ ...x, label: t(x.label), from: shown(x.from), to: shown(x.to) })) : [];
  const conf = fileChange('squid_conf', 'squid.conf', base?.squid_conf, draft.squid_conf);
  if (conf) out.push(conf);
  if (firewallOps(base, draft).length)
    out.push({ key: 'redirect', label: t('Firewall redirect of port 80'), from: describeRedirects(base.redirects ?? []), to: describeRedirects(wantedRedirects(base, confStr(draft.squid_conf)).filter(w => w.values).map(w => w.values)) });
  return out;
}

// Dirty means the review has at least one change to list.
export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

// What stops a save: a bad port, a relative path, or transparent mode with nothing to redirect (squid.conf itself is checked
// by the router with squid -k parse).
export function problems(base, draft) {
  const errors = [];
  const warnings = [];
  if (!draft) return { errors, warnings };
  errors.push(...checkProblems('squid-conf', 'squid_conf', 'squid.conf', base?.squid_conf, draft.squid_conf));
  if (base?.config && draft.section) {
    const port = trimmed(draft.http_port);
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      errors.push({ key: 'http_port', text: t('HTTP port must be between 1 and 65535.') });
    for (const k of ['config_file', 'coredump_dir', 'mime_table']) {
      if (trimmed(draft[k]) && !trimmed(draft[k]).startsWith('/'))
        errors.push({ key: k, text: t('{key} must be an absolute path.', { key: k }) });
    }
    if (parseConf(draft.squid_conf).ports.some(p => p.port === Number(port)))
      warnings.push({ key: 'squid_conf', text: t('squid.conf also listens on port {port}, which the UCI settings already add.', { port }) });
  }
  if (transparentPort(draft.squid_conf)) {
    const wanted = wantedRedirects(base, draft.squid_conf);
    if (!wanted.length) errors.push({ key: 'transparent', text: t('Transparent mode needs an IPv4 network that the access rules allow.') });
    for (const w of wanted.filter(w => !w.values))
      errors.push({ key: 'transparent', text: t('Transparent mode: no firewall zone holds {subnet}.', { subnet: w.cidr }) });
  }
  return { errors, warnings };
}

// The UCI operations: the squid section and the firewall redirects; squid.conf is saved separately by the page.
export function plan(base, draft) {
  if (!draft) return [];
  const c = base?.config;
  let ops = [];
  if (c && draft.section) {
    const { values, options } = textPlan(FIELDS, c, draft);
    ops = sectionOps(CONFIG, draft.section, values, options);
  }
  return [...ops, ...firewallOps(base, draft)];
}

// Throws when the status read back after the apply does not hold a changed option or redirect.
export function checkApplied(base, after, draft) {
  const post = after?.config;
  if (base?.config && draft?.section && post) {
    const label = textNotKept(FIELDS, base.config, draft, post);
    if (label) throw new Error(t('Squid {label} did not stick after apply.', { label: t(label) }));
  }
  if (!firewallOps(base, draft).length) return;
  const got = (after?.redirects ?? []).map(r => `${r.section} ${r.src_ip} ${r.dest_port}`).sort();
  const want = wantedRedirects(base, draft.squid_conf).filter(w => w.values).map(w => `${w.section} ${w.cidr} ${w.values.dest_port}`).sort();
  if (got.join('\n') !== want.join('\n')) throw new Error(t('The firewall redirect did not stick after apply.'));
}
