// Pure DOM-free model for editing /etc/config/ipsec (OpenWrt strongswan-swanctl UCI schema):
// globals, crypto_proposal, child, connection, local/remote auth, and write-only secret (PSK) sections.
import { t } from '../../core/i18n.js';

export const CONFIG = 'ipsec';

// A UCI value as a trimmed string ('' when absent).
const str = v => (v == null ? '' : String(v).trim());
// A UCI list (or a space/comma separated string) as an array of non-empty strings.
export const list = v => (Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? str(v).split(/[\s,]+/).filter(Boolean) : []);
// Whether two lists hold the same items in the same order.
const listEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// The kinds of section the editor handles: the UCI type, the label used in messages and the options it edits.
const SCHEMAS = {
  proposals: {
    uciType: 'crypto_proposal',
    label: 'Proposal',
    fields: [
      { key: 'is_esp', type: 'bool' },
      { key: 'encryption_algorithm', type: 'str' },
      { key: 'hash_algorithm', type: 'str' },
      { key: 'dh_group', type: 'str' },
      { key: 'prf_algorithm', type: 'str' },
    ],
  },
  children: {
    uciType: 'child',
    label: 'Child tunnel',
    fields: [
      { key: 'if_id', type: 'str' },
      { key: 'crypto_proposal', type: 'list' },
      { key: 'hw_offload', type: 'str' },
      { key: 'mode', type: 'str' },
      { key: 'dpd_action', type: 'str' },
      { key: 'start_action', type: 'str' },
      { key: 'close_action', type: 'str' },
      { key: 'local_ts', type: 'list' },
      { key: 'remote_ts', type: 'list' },
      { key: 'rekey_time', type: 'str' },
      { key: 'life_time', type: 'str' },
    ],
  },
  connections: {
    uciType: 'connection',
    label: 'Connection',
    fields: [
      { key: 'enabled', type: 'bool' },
      { key: 'keyexchange', type: 'str' },
      { key: 'remote_addrs', type: 'list' },
      { key: 'local_addrs', type: 'list' },
      { key: 'crypto_proposal', type: 'list' },
      { key: 'child', type: 'list' },
      { key: 'local', type: 'list' },
      { key: 'remote', type: 'list' },
      { key: 'dpd_delay', type: 'str' },
      { key: 'keyingtries', type: 'str' },
      { key: 'fragmentation', type: 'str' },
      { key: 'mobike', type: 'str' },
      { key: 'unique', type: 'str' },
      { key: 'rekey_time', type: 'str' },
    ],
  },
  auths: {
    uciType: null, // 'local' or 'remote' from item.kind
    label: 'Auth',
    fields: [
      { key: 'auth', type: 'str' },
      { key: 'id', type: 'str' },
      { key: 'certs', type: 'list' },
      { key: 'cacerts', type: 'list' },
    ],
  },
  secrets: {
    uciType: 'secret',
    label: 'Secret',
    fields: [
      { key: 'type', type: 'str' },
      { key: 'id', type: 'list' },
    ],
  },
};

// A section as the plugin reports it, in draft form: every schema option normalized, plus the _new/_removed marks. A secret
// starts empty (the stored one is never sent; only whether there is one).
function normItem(kind, raw) {
  const out = { name: raw.name, _new: false, _removed: false };
  if (kind === 'auths') out.kind = raw.kind === 'local' ? 'local' : 'remote';
  if (kind === 'secrets') { out.secret_set = Boolean(raw.secret_set); out.secret = ''; }
  for (const f of SCHEMAS[kind].fields) {
    if (f.type === 'bool') out[f.key] = Boolean(raw[f.key]);
    else if (f.type === 'list') out[f.key] = list(raw[f.key]);
    else out[f.key] = str(raw[f.key]);
  }
  return out;
}

// The form's starting values from the page data (or a bare config reply): the globals and every section by name; null
// when the router has no ipsec config.
export function draftFrom(base) {
  const cfg = base?.uciConfig ?? base;
  if (!cfg?.available) return null;
  const g = cfg.globals;
  const draft = {
    globals: {
      section: g?.section ?? 'globals',
      exists: Boolean(g),
      interface: list(g?.interface),
      zone: list(g?.zone),
      listen: list(g?.listen),
      debug: str(g?.debug),
    },
  };
  for (const kind of Object.keys(SCHEMAS))
    draft[kind] = Object.fromEntries((cfg[kind] ?? []).map(item => [item.name, normItem(kind, item)]));
  return draft;
}

// The options of one section that differ, as "key: old → new" texts (a typed secret is mentioned, never shown).
function itemDiffs(kind, orig, cur) {
  const parts = [];
  for (const f of SCHEMAS[kind].fields) {
    const a = orig[f.key];
    const b = f.type === 'bool' ? Boolean(cur[f.key]) : f.type === 'list' ? list(cur[f.key]) : str(cur[f.key]);
    const same = f.type === 'list' ? listEq(a, b) : a === b;
    if (!same) {
      // A value in words; "(empty)" or "(default)" when unset.
      const words = v => (f.type === 'bool' ? (v ? t('on') : t('off')) : f.type === 'list' ? (v.join(', ') || t('(empty)')) : (v || t('(default)')));
      parts.push(`${f.key}: ${words(a)} → ${words(b)}`);
    }
  }
  if (kind === 'secrets' && str(cur.secret)) parts.push(t('secret: new value (hidden)'));
  return parts;
}

// How a section of the draft differs from the router: 'removed' | 'new' | 'modified' | '' (unchanged).
export function itemState(base, draft, kind, name) {
  const cfg = base?.uciConfig ?? base;
  const cur = draft?.[kind]?.[name];
  if (!cur) return '';
  if (cur._removed) return 'removed';
  if (cur._new) return 'new';
  const raw = (cfg?.[kind] ?? []).find(x => x.name === name);
  if (!raw) return 'new';
  return itemDiffs(kind, normItem(kind, raw), cur).length ? 'modified' : '';
}

// The name of a section in messages: its kind and name.
const sectionLabel = (schema, name) => t('{kind} {name}', { kind: t(schema.label), name });

// The differences between the router's values and the draft for the review list: [{ key, label, from, to }].
export function changesOf(base, draft) {
  const cfg = base?.uciConfig ?? base;
  if (!cfg?.available || !draft) return [];
  const out = [];
  const gb = cfg.globals ?? { interface: [], zone: [], listen: [], debug: '' };
  for (const [k, label] of [['interface', t('Globals: Interfaces')], ['zone', t('Globals: Firewall zones')], ['listen', t('Globals: Listen interfaces')]]) {
    const a = list(gb[k]), b = list(draft.globals[k]);
    if (!listEq(a, b)) out.push({ key: `globals.${k}`, label, from: a.join(', ') || t('(empty)'), to: b.join(', ') || t('(empty)') });
  }
  if (str(gb.debug) !== str(draft.globals.debug))
    out.push({ key: 'globals.debug', label: t('Globals: Debug'), from: str(gb.debug) || t('(default)'), to: str(draft.globals.debug) || t('(default)') });

  for (const [kind, schema] of Object.entries(SCHEMAS)) {
    const origMap = Object.fromEntries((cfg[kind] ?? []).map(x => [x.name, normItem(kind, x)]));
    for (const [name, cur] of Object.entries(draft[kind] ?? {})) {
      const label = sectionLabel(schema, name);
      if (cur._new && !cur._removed) {
        out.push({ key: `${kind}.${name}`, label, from: t('(none)'), to: t('added') });
      } else if (cur._removed && origMap[name]) {
        out.push({ key: `${kind}.${name}`, label, from: t('configured'), to: t('(removed)') });
      } else if (origMap[name]) {
        const diffs = itemDiffs(kind, origMap[name], cur);
        if (diffs.length) out.push({ key: `${kind}.${name}`, label, from: t('current'), to: diffs.join(', ') });
      }
    }
  }
  return out;
}

// Whether the draft differs from the router in any way.
export const isDirty = (base, draft) => changesOf(base, draft).length > 0;

// The errors that block Save (broken references, missing addresses or secrets) as [{ key, text }]; no warnings yet.
export function problems(base, draft) {
  const cfg = base?.uciConfig ?? base;
  if (!cfg?.available || !draft) return { errors: [], warnings: [] };
  const errors = [];
  const warnings = [];
  // The review banner shows `text`; `message` is kept for the callers that read it.
  const fail = (key, message) => errors.push({ key, text: message, message });
  const liveNames = kind => new Set(Object.values(draft[kind] ?? {}).filter(x => !x._removed).map(x => x.name));
  const proposals = liveNames('proposals');
  const children = liveNames('children');

  for (const c of Object.values(draft.connections ?? {})) {
    if (c._removed) continue;
    if (!list(c.remote_addrs).length)
      fail(`connections.${c.name}`, t('Connection {name}: specify at least one remote gateway address.', { name: c.name }));
    for (const p of list(c.crypto_proposal))
      if (!proposals.has(p)) fail(`connections.${c.name}`, t('Connection {name} references unknown proposal "{ref}".', { name: c.name, ref: p }));
    for (const ch of list(c.child))
      if (!children.has(ch)) fail(`connections.${c.name}`, t('Connection {name} references unknown child tunnel "{ref}".', { name: c.name, ref: ch }));
  }
  for (const ch of Object.values(draft.children ?? {})) {
    if (ch._removed) continue;
    if (str(ch.if_id) && (!/^\d+$/.test(str(ch.if_id)) || Number(ch.if_id) > 4294967295))
      fail(`children.${ch.name}`, t('Child {name}: if_id must be a non-negative integer.', { name: ch.name }));
    for (const p of list(ch.crypto_proposal))
      if (!proposals.has(p)) fail(`children.${ch.name}`, t('Child {name} references unknown proposal "{ref}".', { name: ch.name, ref: p }));
  }
  for (const s of Object.values(draft.secrets ?? {})) {
    if (s._removed) continue;
    if (s._new && !str(s.secret))
      fail(`secrets.${s.name}`, t('Secret {name}: enter a pre-shared key value.', { name: s.name }));
  }
  return { errors, warnings };
}

// The UCI operations that turn the router's config into the draft (see core/ops.js): globals, then per section a delete, a
// named add, or the changed options (an emptied one is deleted; a secret is written only when typed).
export function plan(base, draft) {
  const cfg = base?.uciConfig ?? base;
  if (!cfg?.available || !draft) return [];
  const ops = [];
  const gb = cfg.globals ?? { interface: [], zone: [], listen: [], debug: '' };
  const gSet = {};
  const gDel = [];
  for (const k of ['interface', 'zone', 'listen']) {
    const a = list(gb[k]), b = list(draft.globals[k]);
    if (!listEq(a, b)) {
      if (b.length) gSet[k] = b;
      else if (a.length) gDel.push(k);
    }
  }
  if (str(gb.debug) !== str(draft.globals.debug)) {
    if (str(draft.globals.debug)) gSet.debug = str(draft.globals.debug);
    else if (str(gb.debug)) gDel.push('debug');
  }
  if (Object.keys(gSet).length) {
    if (draft.globals.exists) ops.push({ op: 'set', config: CONFIG, section: draft.globals.section, values: gSet });
    else ops.push({ op: 'add', config: CONFIG, type: 'globals', name: draft.globals.section, values: gSet });
  }
  if (gDel.length && draft.globals.exists) ops.push({ op: 'delete', config: CONFIG, section: draft.globals.section, options: gDel });

  for (const [kind, schema] of Object.entries(SCHEMAS)) {
    const origMap = Object.fromEntries((cfg[kind] ?? []).map(x => [x.name, normItem(kind, x)]));
    for (const [name, cur] of Object.entries(draft[kind] ?? {})) {
      if (cur._removed) {
        if (origMap[name]) ops.push({ op: 'delete', config: CONFIG, section: name });
        continue;
      }
      const isNew = cur._new || !origMap[name];
      const orig = origMap[name];
      if (!isNew && !itemDiffs(kind, orig, cur).length) continue;
      const setVals = {};
      const delOpts = [];
      for (const f of schema.fields) {
        const b = f.type === 'bool' ? Boolean(cur[f.key]) : f.type === 'list' ? list(cur[f.key]) : str(cur[f.key]);
        if (f.type === 'bool') {
          if (isNew || orig[f.key] !== b) setVals[f.key] = b ? '1' : '0';
        } else if (f.type === 'list') {
          if (isNew) { if (b.length) setVals[f.key] = b; }
          else if (!listEq(orig[f.key], b)) { if (b.length) setVals[f.key] = b; else delOpts.push(f.key); }
        } else {
          if (isNew) { if (b) setVals[f.key] = b; }
          else if (orig[f.key] !== b) { if (b) setVals[f.key] = b; else delOpts.push(f.key); }
        }
      }
      if (kind === 'secrets' && str(cur.secret)) setVals.secret = str(cur.secret);
      const uciType = schema.uciType ?? cur.kind;
      if (isNew) ops.push({ op: 'add', config: CONFIG, type: uciType, name, values: setVals });
      else {
        if (Object.keys(setVals).length) ops.push({ op: 'set', config: CONFIG, section: name, values: setVals });
        if (delOpts.length) ops.push({ op: 'delete', config: CONFIG, section: name, options: delOpts });
      }
    }
  }
  return ops;
}

// Throws unless the config read back after the save (`after`) shows the draft's removals, additions and changes (and a
// typed secret as stored).
export function checkApplied(base, after, draft) {
  const cfg = base?.uciConfig ?? base;
  const post = after?.uciConfig ?? after;
  if (!cfg?.available || !draft || !post) return;
  for (const [kind, schema] of Object.entries(SCHEMAS)) {
    const origMap = Object.fromEntries((cfg[kind] ?? []).map(x => [x.name, normItem(kind, x)]));
    for (const [name, cur] of Object.entries(draft[kind] ?? {})) {
      const found = (post[kind] ?? []).find(x => x.name === name);
      if (cur._removed) {
        if (found) throw new Error(t('{kind} {name} still exists after apply.', { kind: t(schema.label), name }));
      } else if (cur._new || (origMap[name] && itemDiffs(kind, origMap[name], cur).length)) {
        if (!found) throw new Error(t('{kind} {name} was not saved.', { kind: t(schema.label), name }));
        if (kind === 'secrets' && str(cur.secret) && !found.secret_set)
          throw new Error(t('Secret {name} was not stored.', { name }));
      }
    }
  }
}
