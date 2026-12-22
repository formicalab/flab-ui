// Pure draft, diff, validation, UCI plan, and read-back verification for the ACME, uhttpd, and Dropbear sections of
// System settings, composed with settings/model.js inside the page's single createEditor() pending-changes bell.
import {
  changesOf as uhttpdChangesOf,
  checkApplied as uhttpdCheckApplied,
  draftFrom as uhttpdDraftFrom,
  plan as uhttpdPlan,
  problems as uhttpdProblems,
} from './uhttpd-model.js';
import { cronLineError, parseCrontab } from './cron-model.js';
import { trimmed as str } from '../../core/fields.js';
import { sectionOps } from '../../core/ops.js';
import { t } from '../../core/i18n.js';

// A multi-line text with LF line endings, the form crontab and rc.local are compared and saved in.
export const normLf = v => String(v ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const listEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const PROFILE_STR_OPTS = ['key_type', 'validation_method', 'dns', 'days', 'calias', 'dalias', 'dns_wait', 'acme_server', 'listen_port'];

// A certificate profile of flab.system certs as the draft holds it, with its defaults. Credentials are write-only, so
// `credentials` starts empty and only the stored variable names are known.
function cloneProfile(p) {
  return {
    name: p.name,
    enabled: Boolean(p.enabled),
    staging: Boolean(p.staging),
    domains: [...(p.domains ?? [])],
    key_type: str(p.key_type) || 'ec256',
    validation_method: str(p.validation_method) || 'dns',
    dns: str(p.dns),
    days: str(p.days),
    calias: str(p.calias),
    dalias: str(p.dalias),
    dns_wait: str(p.dns_wait),
    acme_server: str(p.acme_server),
    listen_port: str(p.listen_port),
    credential_names: [...(p.credential_names ?? [])],
    legacy_options: [...(p.legacy_options ?? [])],
    credentials: [],
    _new: false,
    _removed: false,
  };
}

// The drafts of the extra sections; a part that is missing on this router is null.
export function extraDraftFrom(base) {
  const acmeRaw = base?.certs?.acme;
  const acme = acmeRaw?.installed ? {
    global_section: acmeRaw.global_section ?? null,
    account_email: str(acmeRaw.account_email),
    debug: Boolean(acmeRaw.debug),
    profiles: Object.fromEntries((acmeRaw.configs ?? []).map(p => [p.name, cloneProfile(p)])),
  } : null;

  const dbRaw = base?.access?.dropbear?.[0];
  const dropbear = dbRaw ? {
    section: dbRaw.section,
    port: str(dbRaw.port ?? '22'),
    interface: str(dbRaw.interface),
    password_auth: Boolean(dbRaw.password_auth),
    root_password_auth: Boolean(dbRaw.root_password_auth),
  } : null;

  const uhttpd = base?.uhttpd?.instances?.length ? uhttpdDraftFrom(base.uhttpd) : null;
  const tasks = base?.tasks ? {
    crontab: normLf(base.tasks.crontab),
    rc_local: normLf(base.tasks.rc_local),
  } : null;

  return { acme, dropbear, uhttpd, tasks };
}

// What differs between two versions of a profile, as short texts for the review list.
function profileDiffs(orig, cur) {
  const parts = [];
  const onOff = v => (v ? t('on') : t('off'));
  if (orig.enabled !== cur.enabled) parts.push(t('enabled: {from} → {to}', { from: onOff(orig.enabled), to: onOff(cur.enabled) }));
  if (orig.staging !== cur.staging) parts.push(t('staging: {from} → {to}', { from: onOff(orig.staging), to: onOff(cur.staging) }));
  if (!listEq(orig.domains, cur.domains)) parts.push(t('domains: {from} → {to}', { from: orig.domains.join(', '), to: cur.domains.join(', ') }));
  for (const k of PROFILE_STR_OPTS) {
    const a = str(orig[k]), b = str(cur[k]);
    if (a !== b) parts.push(`${k}: ${a || t('(default)')} → ${b || t('(default)')}`);
  }
  if (cur.credentials?.length) parts.push(t('credentials: new value (hidden)'));
  return parts;
}

// How the profile `name` differs from the router: '', 'new', 'modified' or 'removed' (for its badge).
export function profileState(base, draft, name) {
  const cur = draft?.acme?.profiles?.[name];
  if (!cur) return '';
  if (cur._removed) return 'removed';
  if (cur._new) return 'new';
  const origRaw = base?.certs?.acme?.configs?.find(c => c.name === name);
  if (!origRaw) return 'new';
  return profileDiffs(cloneProfile(origRaw), cur).length ? 'modified' : '';
}

// The review entries of the ACME, Dropbear, uhttpd and scheduled-task edits; secrets are only named.
export function extraChangesOf(base, draft) {
  const out = [];
  const onOff = v => (v ? t('on') : t('off'));
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft) {
    if (str(acmeBase.account_email) !== str(acmeDraft.account_email))
      out.push({ key: 'acme.account_email', label: t('ACME: Account email'), from: str(acmeBase.account_email) || t('(empty)'), to: str(acmeDraft.account_email) || t('(empty)') });
    if (Boolean(acmeBase.debug) !== Boolean(acmeDraft.debug))
      out.push({ key: 'acme.debug', label: t('ACME: Debug logging'), from: onOff(acmeBase.debug), to: onOff(acmeDraft.debug) });

    const origByName = Object.fromEntries((acmeBase.configs ?? []).map(p => [p.name, cloneProfile(p)]));
    for (const [name, cur] of Object.entries(acmeDraft.profiles ?? {})) {
      const label = t('ACME profile {name}', { name });
      if (cur._new && !cur._removed) {
        out.push({ key: `acme.profile.${name}`, label, from: t('(none)'), to: t('add ({details})', { details: `${cur.domains.join(', ')}, ${cur.key_type}` }) });
      } else if (cur._removed && origByName[name]) {
        out.push({ key: `acme.profile.${name}`, label, from: origByName[name].domains.join(', '), to: t('(removed)') });
      } else if (origByName[name]) {
        const diffs = profileDiffs(origByName[name], cur);
        if (diffs.length)
          out.push({ key: `acme.profile.${name}`, label, from: t('current'), to: diffs.join(', ') });
      }
    }
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft) {
    if (str(dbBase.port ?? '22') !== str(dbDraft.port))
      out.push({ key: 'dropbear.port', label: t('SSH: Port'), from: str(dbBase.port ?? '22'), to: str(dbDraft.port) });
    if (str(dbBase.interface) !== str(dbDraft.interface))
      out.push({ key: 'dropbear.interface', label: t('SSH: Listen interface'), from: str(dbBase.interface) || t('Every interface'), to: str(dbDraft.interface) || t('Every interface') });
    if (Boolean(dbBase.password_auth) !== Boolean(dbDraft.password_auth))
      out.push({ key: 'dropbear.password_auth', label: t('SSH: Password authentication'), from: onOff(dbBase.password_auth), to: onOff(dbDraft.password_auth) });
    if (Boolean(dbBase.root_password_auth) !== Boolean(dbDraft.root_password_auth))
      out.push({ key: 'dropbear.root_password_auth', label: t('SSH: Root password authentication'), from: onOff(dbBase.root_password_auth), to: onOff(dbDraft.root_password_auth) });
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd) {
    for (const c of uhttpdChangesOf(base.uhttpd, draft.uhttpd))
      out.push({ ...c, key: `uhttpd.${c.key}`, label: t('Web server · {label}', { label: c.label }) });
  }
  if (base?.tasks && draft?.tasks) {
    const baseCron = normLf(base.tasks.crontab);
    const curCron = normLf(draft.tasks.crontab);
    if (baseCron !== curCron) {
      const fromJobs = parseCrontab(baseCron).filter(e => e.kind === 'job').length;
      const toJobs = parseCrontab(curCron).filter(e => e.kind === 'job').length;
      out.push({ key: 'tasks.crontab', label: t('Scheduled tasks (cron): /etc/crontabs/root'), from: t('{n} job(s)', { n: fromJobs }), to: t('{n} job(s) (edited)', { n: toJobs }) });
    }
    if (normLf(base.tasks.rc_local) !== normLf(draft.tasks.rc_local))
      out.push({ key: 'tasks.rc_local', label: t('Local startup: /etc/rc.local'), from: t('current'), to: t('edited') });
  }
  return out;
}

// Errors and warnings of the extra sections (see core/editpage.js), including the SSH and web server lock-out guards.
export function extraProblems(base, draft) {
  const errors = [];
  const warnings = [];
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft) {
    const emailChanged = str(acmeBase.account_email) !== str(acmeDraft.account_email);
    const email = str(acmeDraft.account_email);
    if (emailChanged && (!email || !email.includes('@')))
      errors.push({ key: 'acme.account_email', text: t('ACME: Enter a valid account email address.') });
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft) {
    const rawPort = str(dbDraft.port);
    if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)
      errors.push({ key: 'dropbear.port', text: t('SSH port must be between 1 and 65535.') });
    const keysCount = (base?.access?.authorized_keys ?? []).length;
    if ((!dbDraft.password_auth || !dbDraft.root_password_auth) && keysCount === 0)
      errors.push({ key: 'dropbear.password_auth', text: t('Add at least one authorized SSH key before disabling password authentication.') });
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd) {
    const found = uhttpdProblems(base.uhttpd, draft.uhttpd, { isHttps: globalThis.location?.protocol === 'https:' });
    for (const e of found.errors) errors.push({ ...e, key: `uhttpd.${e.key}` });
    warnings.push(...found.warnings);
  }
  if (base?.tasks && draft?.tasks) {
    const curCron = normLf(draft.tasks.crontab);
    if (normLf(base.tasks.crontab) !== curCron) {
      const lines = curCron.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#')) continue;
        const err = cronLineError(line);
        if (err) {
          errors.push({ key: 'tasks.crontab', text: t('Crontab line {n}: {error}', { n: i + 1, error: err }) });
          break;
        }
      }
    }
    const curRc = normLf(draft.tasks.rc_local);
    if (normLf(base.tasks.rc_local) !== curRc && !/(^|\n)\s*exit\s+0\s*(\n|$)/.test(curRc))
      warnings.push(t('/etc/rc.local usually ends with "exit 0".'));
  }
  return { errors, warnings };
}

// The UCI operations for ACME, Dropbear and uhttpd; crontab and rc.local are files the page saves itself.
export function extraPlan(base, draft) {
  const ops = [];
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft) {
    const gSet = {};
    if (str(acmeBase.account_email) !== str(acmeDraft.account_email)) gSet.account_email = str(acmeDraft.account_email);
    if (Boolean(acmeBase.debug) !== Boolean(acmeDraft.debug)) gSet.debug = acmeDraft.debug ? '1' : '0';
    if (Object.keys(gSet).length) {
      if (acmeDraft.global_section) ops.push({ op: 'set', config: 'acme', section: acmeDraft.global_section, values: gSet });
      else ops.push({ op: 'add', config: 'acme', type: 'acme', values: gSet });
    }

    const origByName = Object.fromEntries((acmeBase.configs ?? []).map(p => [p.name, cloneProfile(p)]));
    for (const [name, cur] of Object.entries(acmeDraft.profiles ?? {})) {
      if (cur._removed) {
        if (origByName[name]) ops.push({ op: 'delete', config: 'acme', section: name });
        continue;
      }
      const isNew = cur._new || !origByName[name];
      const orig = origByName[name];
      if (!isNew && !profileDiffs(orig, cur).length) continue;
      const setVals = {
        enabled: cur.enabled ? '1' : '0',
        staging: cur.staging ? '1' : '0',
        domains: cur.domains,
        key_type: cur.key_type,
        validation_method: cur.validation_method,
      };
      // Only delete options that actually exist in UCI (rpcd returns ubus code 4 NOT_FOUND for absent options).
      const delOpts = isNew ? [] : [...(orig.legacy_options ?? [])];
      const opt = (k, v) => {
        const s = str(v);
        if (s) setVals[k] = s;
        else if (!isNew && str(orig[k])) delOpts.push(k);
      };
      opt('dns', cur.validation_method === 'dns' ? cur.dns : '');
      opt('days', cur.days);
      opt('calias', cur.calias);
      opt('dalias', cur.dalias);
      opt('dns_wait', cur.dns_wait);
      opt('acme_server', cur.acme_server);
      opt('listen_port', cur.validation_method === 'standalone' || cur.validation_method === 'alpn' ? cur.listen_port : '');
      if (cur.credentials?.length) setVals.credentials = cur.credentials;
      if (isNew) ops.push({ op: 'add', config: 'acme', type: 'cert', name, values: setVals });
      else ops.push(...sectionOps('acme', name, setVals, delOpts));
    }
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft) {
    const setVals = {};
    const delOpts = [];
    if (str(dbBase.port ?? '22') !== str(dbDraft.port)) setVals.Port = str(dbDraft.port);
    if (Boolean(dbBase.password_auth) !== Boolean(dbDraft.password_auth)) setVals.PasswordAuth = dbDraft.password_auth ? 'on' : 'off';
    if (Boolean(dbBase.root_password_auth) !== Boolean(dbDraft.root_password_auth)) setVals.RootPasswordAuth = dbDraft.root_password_auth ? 'on' : 'off';
    if (str(dbBase.interface) !== str(dbDraft.interface)) {
      if (str(dbDraft.interface)) setVals.Interface = str(dbDraft.interface);
      else delOpts.push('Interface');
    }
    ops.push(...sectionOps('dropbear', dbDraft.section, setVals, delOpts));
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd)
    ops.push(...uhttpdPlan(base.uhttpd, draft.uhttpd));
  return ops;
}

// Throws when the data read back after the apply does not hold the saved ACME, Dropbear or uhttpd values.
export function extraCheckApplied(base, after, draft) {
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft && after?.certs?.acme) {
    const post = after.certs.acme;
    if (str(acmeBase.account_email) !== str(acmeDraft.account_email) && str(post.account_email) !== str(acmeDraft.account_email))
      throw new Error(t('ACME account email did not stick after apply.'));
    for (const [name, cur] of Object.entries(acmeDraft.profiles ?? {})) {
      const found = (post.configs ?? []).find(c => c.name === name);
      if (cur._removed) {
        if (found) throw new Error(t('ACME profile {name} still exists after apply.', { name }));
      } else if (cur._new || (acmeBase.configs ?? []).some(c => c.name === name && profileDiffs(cloneProfile(c), cur).length)) {
        if (!found) throw new Error(t('ACME profile {name} was not found after apply.', { name }));
        if (str(found.key_type) !== str(cur.key_type)) throw new Error(t('ACME profile {name} key_type did not stick after apply.', { name }));
      }
    }
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft && after?.access?.dropbear) {
    const post = after.access.dropbear.find(d => d.section === dbDraft.section);
    if (!post) throw new Error(t('Dropbear section disappeared after apply.'));
    if (str(post.port ?? '22') !== str(dbDraft.port)) throw new Error(t('Dropbear SSH port did not stick after apply.'));
    if (Boolean(post.password_auth) !== Boolean(dbDraft.password_auth)) throw new Error(t('Dropbear PasswordAuth did not stick after apply.'));
    if (Boolean(post.root_password_auth) !== Boolean(dbDraft.root_password_auth)) throw new Error(t('Dropbear RootPasswordAuth did not stick after apply.'));
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd && after?.uhttpd)
    uhttpdCheckApplied(base.uhttpd, after.uhttpd, draft.uhttpd);
}
