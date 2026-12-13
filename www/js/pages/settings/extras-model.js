// Pure draft, diff, validation, UCI plan, and read-back verification for the ACME, uhttpd, and Dropbear sections of
// System settings, composed with settings/model.js inside the page's single createEditor() pending-changes bell.
import {
  changesOf as uhttpdChangesOf,
  checkApplied as uhttpdCheckApplied,
  draftFrom as uhttpdDraftFrom,
  plan as uhttpdPlan,
  problems as uhttpdProblems,
} from './uhttpd-model.js';
import { parseCrontab, validateCronSchedule } from './cron-model.js';

const str = v => (v == null ? '' : String(v).trim());
const normLf = v => String(v ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const listEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const PROFILE_STR_OPTS = ['key_type', 'validation_method', 'dns', 'days', 'calias', 'dalias', 'dns_wait', 'acme_server', 'listen_port'];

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

function profileDiffs(orig, cur) {
  const parts = [];
  if (orig.enabled !== cur.enabled) parts.push(`enabled: ${orig.enabled ? 'on' : 'off'} → ${cur.enabled ? 'on' : 'off'}`);
  if (orig.staging !== cur.staging) parts.push(`staging: ${orig.staging ? 'on' : 'off'} → ${cur.staging ? 'on' : 'off'}`);
  if (!listEq(orig.domains, cur.domains)) parts.push(`domains: ${orig.domains.join(', ')} → ${cur.domains.join(', ')}`);
  for (const k of PROFILE_STR_OPTS) {
    const a = str(orig[k]), b = str(cur[k]);
    if (a !== b) parts.push(`${k}: ${a || '(default)'} → ${b || '(default)'}`);
  }
  if (cur.credentials?.length) parts.push('credentials: new value (hidden)');
  return parts;
}

export function profileState(base, draft, name) {
  const cur = draft?.acme?.profiles?.[name];
  if (!cur) return '';
  if (cur._removed) return 'removed';
  if (cur._new) return 'new';
  const origRaw = base?.certs?.acme?.configs?.find(c => c.name === name);
  if (!origRaw) return 'new';
  return profileDiffs(cloneProfile(origRaw), cur).length ? 'modified' : '';
}

export function extraChangesOf(base, draft) {
  const out = [];
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft) {
    if (str(acmeBase.account_email) !== str(acmeDraft.account_email))
      out.push({ key: 'acme.account_email', label: 'ACME: Account email', from: str(acmeBase.account_email) || '(empty)', to: str(acmeDraft.account_email) || '(empty)' });
    if (Boolean(acmeBase.debug) !== Boolean(acmeDraft.debug))
      out.push({ key: 'acme.debug', label: 'ACME: Debug logging', from: acmeBase.debug ? 'on' : 'off', to: acmeDraft.debug ? 'on' : 'off' });

    const origByName = Object.fromEntries((acmeBase.configs ?? []).map(p => [p.name, cloneProfile(p)]));
    for (const [name, cur] of Object.entries(acmeDraft.profiles ?? {})) {
      if (cur._new && !cur._removed) {
        out.push({ key: `acme.profile.${name}`, label: `ACME profile ${name}`, from: '(none)', to: `add (${cur.domains.join(', ')}, ${cur.key_type})` });
      } else if (cur._removed && origByName[name]) {
        out.push({ key: `acme.profile.${name}`, label: `ACME profile ${name}`, from: origByName[name].domains.join(', '), to: '(removed)' });
      } else if (origByName[name]) {
        const diffs = profileDiffs(origByName[name], cur);
        if (diffs.length)
          out.push({ key: `acme.profile.${name}`, label: `ACME profile ${name}`, from: 'current', to: diffs.join(', ') });
      }
    }
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft) {
    if (str(dbBase.port ?? '22') !== str(dbDraft.port))
      out.push({ key: 'dropbear.port', label: 'SSH: Port', from: str(dbBase.port ?? '22'), to: str(dbDraft.port) });
    if (str(dbBase.interface) !== str(dbDraft.interface))
      out.push({ key: 'dropbear.interface', label: 'SSH: Listen interface', from: str(dbBase.interface) || 'Every interface', to: str(dbDraft.interface) || 'Every interface' });
    if (Boolean(dbBase.password_auth) !== Boolean(dbDraft.password_auth))
      out.push({ key: 'dropbear.password_auth', label: 'SSH: Password authentication', from: dbBase.password_auth ? 'on' : 'off', to: dbDraft.password_auth ? 'on' : 'off' });
    if (Boolean(dbBase.root_password_auth) !== Boolean(dbDraft.root_password_auth))
      out.push({ key: 'dropbear.root_password_auth', label: 'SSH: Root password authentication', from: dbBase.root_password_auth ? 'on' : 'off', to: dbDraft.root_password_auth ? 'on' : 'off' });
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd) {
    for (const c of uhttpdChangesOf(base.uhttpd, draft.uhttpd))
      out.push({ ...c, key: `uhttpd.${c.key}`, label: `Web server · ${c.label}` });
  }
  if (base?.tasks && draft?.tasks) {
    const baseCron = normLf(base.tasks.crontab);
    const curCron = normLf(draft.tasks.crontab);
    if (baseCron !== curCron) {
      const fromJobs = parseCrontab(baseCron).filter(e => e.kind === 'job').length;
      const toJobs = parseCrontab(curCron).filter(e => e.kind === 'job').length;
      out.push({ key: 'tasks.crontab', label: 'Scheduled tasks (cron): /etc/crontabs/root', from: `${fromJobs} job(s)`, to: `${toJobs} job(s) (edited)` });
    }
    if (normLf(base.tasks.rc_local) !== normLf(draft.tasks.rc_local))
      out.push({ key: 'tasks.rc_local', label: 'Local startup: /etc/rc.local', from: 'current', to: 'edited' });
  }
  return out;
}

export function extraProblems(base, draft) {
  const errors = [];
  const warnings = [];
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft) {
    const emailChanged = str(acmeBase.account_email) !== str(acmeDraft.account_email);
    const email = str(acmeDraft.account_email);
    if (emailChanged && (!email || !email.includes('@')))
      errors.push({ key: 'acme.account_email', message: 'ACME: Enter a valid account email address.' });
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft) {
    const rawPort = str(dbDraft.port);
    if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)
      errors.push({ key: 'dropbear.port', message: 'SSH port must be between 1 and 65535.' });
    const keysCount = (base?.access?.authorized_keys ?? []).length;
    if ((!dbDraft.password_auth || !dbDraft.root_password_auth) && keysCount === 0)
      errors.push({ key: 'dropbear.password_auth', message: 'Add at least one authorized SSH key before disabling password authentication.' });
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd) {
    const found = uhttpdProblems(base.uhttpd, draft.uhttpd, { isHttps: globalThis.location?.protocol === 'https:' });
    for (const e of found.errors) errors.push({ ...e, key: `uhttpd.${e.key}` });
    for (const w of found.warnings) warnings.push({ ...w, key: `uhttpd.${w.key}` });
  }
  if (base?.tasks && draft?.tasks) {
    const curCron = normLf(draft.tasks.crontab);
    if (normLf(base.tasks.crontab) !== curCron) {
      const lines = curCron.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#')) continue;
        const special = line.match(/^(@[a-z]+)\s+(.+)$/);
        const std = line.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
        const err = special ? validateCronSchedule(special[1]) : std ? validateCronSchedule(std[1]) : 'Invalid cron line.';
        if (err) {
          errors.push({ key: 'tasks.crontab', message: `Crontab line ${i + 1}: ${err}` });
          break;
        }
      }
    }
    const curRc = normLf(draft.tasks.rc_local);
    if (normLf(base.tasks.rc_local) !== curRc && !/(^|\n)\s*exit\s+0\s*(\n|$)/.test(curRc))
      warnings.push({ key: 'tasks.rc_local', message: '/etc/rc.local usually ends with "exit 0".' });
  }
  return { errors, warnings };
}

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
      if (isNew) {
        ops.push({ op: 'add', config: 'acme', type: 'cert', name, values: setVals });
      } else {
        ops.push({ op: 'set', config: 'acme', section: name, values: setVals });
        if (delOpts.length) ops.push({ op: 'delete', config: 'acme', section: name, options: delOpts });
      }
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
    if (Object.keys(setVals).length) ops.push({ op: 'set', config: 'dropbear', section: dbDraft.section, values: setVals });
    if (delOpts.length) ops.push({ op: 'delete', config: 'dropbear', section: dbDraft.section, options: delOpts });
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd)
    ops.push(...uhttpdPlan(base.uhttpd, draft.uhttpd));
  return ops;
}

export function extraCheckApplied(base, after, draft) {
  const acmeBase = base?.certs?.acme;
  const acmeDraft = draft?.acme;
  if (acmeBase?.installed && acmeDraft && after?.certs?.acme) {
    const post = after.certs.acme;
    if (str(acmeBase.account_email) !== str(acmeDraft.account_email) && str(post.account_email) !== str(acmeDraft.account_email))
      throw new Error('ACME account email did not stick after apply.');
    for (const [name, cur] of Object.entries(acmeDraft.profiles ?? {})) {
      const found = (post.configs ?? []).find(c => c.name === name);
      if (cur._removed) {
        if (found) throw new Error(`ACME profile ${name} still exists after apply.`);
      } else if (cur._new || (acmeBase.configs ?? []).some(c => c.name === name && profileDiffs(cloneProfile(c), cur).length)) {
        if (!found) throw new Error(`ACME profile ${name} was not found after apply.`);
        if (str(found.key_type) !== str(cur.key_type)) throw new Error(`ACME profile ${name} key_type did not stick after apply.`);
      }
    }
  }

  const dbBase = base?.access?.dropbear?.[0];
  const dbDraft = draft?.dropbear;
  if (dbBase && dbDraft && after?.access?.dropbear) {
    const post = after.access.dropbear.find(d => d.section === dbDraft.section);
    if (!post) throw new Error('Dropbear section disappeared after apply.');
    if (str(post.port ?? '22') !== str(dbDraft.port)) throw new Error('Dropbear SSH port did not stick after apply.');
    if (Boolean(post.password_auth) !== Boolean(dbDraft.password_auth)) throw new Error('Dropbear PasswordAuth did not stick after apply.');
    if (Boolean(post.root_password_auth) !== Boolean(dbDraft.root_password_auth)) throw new Error('Dropbear RootPasswordAuth did not stick after apply.');
  }
  if (base?.uhttpd?.instances?.length && draft?.uhttpd && after?.uhttpd)
    uhttpdCheckApplied(base.uhttpd, after.uhttpd, draft.uhttpd);
}
