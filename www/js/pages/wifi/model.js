// Pure model of the Wi-Fi radios page's editing: the data the plugins report, the form's draft, the review list, validation, the UCI
// operations a save makes and the check after a save. No DOM and no network, so it is unit-tested on its own
// (tests/wifiedit/model.test.mjs). The geometry of channels is in channels.js, the option tables in schema.js.
//
// The config is edited through rpcd's `uci` object, but it is read through the flab.radio plugin's `config` method, which leaves
// out every secret (Wi-Fi keys, RADIUS secrets, EAP passwords, key-holder lists): the browser never receives one, only whether
// it is set (`secrets`). A secret field of the draft is therefore empty until the user types a value; empty keeps what is stored.
import { asList, differs, errorsOf, flag, normalize, show, valuesOf } from '../../core/fields.js';
import { t, tn } from '../../core/i18n.js';
import { channelCheck, channelOf, widthOf } from './channels.js';
import { CONFIG, ENCRYPTIONS, IFACE_FIELDS, RADIO_FIELDS, encryptionInfo, encryptionLabel } from './schema.js';

export { CONFIG };

// The modes of wifi-iface the page edits; a section of another mode (adhoc, monitor) is left alone.
const EDITABLE_MODES = ['ap', 'sta', 'mesh'];

// The key of the option that names a wireless network: the SSID, or the Mesh ID of a mesh point.
const nameKey = mode => (mode === 'mesh' ? 'mesh_id' : 'ssid');

// An entry of a raw option list (`hostapd_options`) whose value the plugin hid: `sae_password=<redacted>`.
const HIDDEN_ENTRY = /=<redacted>$/;

//#region Reading

// The page's data from the replies of `flab.radio status` (`hw`, the live state) and `flab.radio config` (`cfg`, the
// configuration without secrets; null when the plugin does not offer it, which makes the page read only):
//   radios   each radio of the status with its raw options (`values`), which secrets are set and the htmodes it supports
//   ifaces   every wifi-iface in file order: its section, device (the first radio), radios (all of them: several for a multi-link
//            network), mode, options, secrets, whether the page can edit it (ap, sta and mesh) and the live state of its interface (`live`)
//   mesh     the nodes of the flab.mesh status (peers, paths, parameters), for the checks about a mesh point that has peers
//   networks, countries, features, others, regdomain   what the drop-downs and the checks need
export function readWifi(hw, cfg, mesh = null) {
  const live = liveViews(hw?.radios);
  const radios = (hw?.radios ?? []).map(r => {
    const c = cfg?.radios?.find(x => x.section === r.name);
    return { ...r, interfaces: r.interfaces ?? [], values: c?.values ?? {}, secrets: c?.secrets ?? {}, htmodes: c?.htmodes ?? { source: null, modes: [] } };
  });
  const ifaces = (cfg?.interfaces ?? []).map(i => {
    const mode = i.values?.mode ?? 'ap';
    const list = asList(i.values?.device);
    return { section: i.section, anonymous: Boolean(i.anonymous), device: list[0] ?? '', radios: list, mode, editable: EDITABLE_MODES.includes(mode),
      values: i.values ?? {}, secrets: i.secrets ?? {}, live: live.get(i.section) ?? null };
  });
  return {
    editable: Boolean(cfg) && radios.length > 0,
    radios, ifaces,
    mesh: mesh?.nodes ?? [],
    networks: (cfg?.networks ?? []).map(n => n.name),
    countries: cfg?.countries ?? [],
    features: cfg?.features ?? {},
    others: cfg?.others ?? [],
    regdomain: hw?.regdomain ?? null,
  };
}

//#endregion

//#region Multi-link (MLO)

// The live view of every network of the status by section name. A multi-link (MLO) network is reported under each of its radios:
// those views become one, with the total of its clients and the per-radio ones in `byRadio`.
export function liveViews(radios) {
  const out = new Map();
  for (const r of radios ?? []) {
    for (const i of r.interfaces ?? []) {
      if (!i.mlo) { out.set(i.section, i); continue; }
      const seen = out.get(i.section) ?? { ...i, clients: i.mlo.clients ?? i.clients, byRadio: {} };
      seen.byRadio[r.name] = i;
      seen.up ||= i.up;
      out.set(i.section, seen);
    }
  }
  return out;
}

// Whether a radio has a Wi-Fi 7 (EHT) mode, which a multi-link network needs.
const ehtCapable = r => Boolean(r?.htmodes?.modes?.some(m => m.startsWith('EHT')));

// The radios a multi-link network can span: the Wi-Fi 7 radios of one chip (one phy), the largest such group; empty below two.
export function mloRadios(w) {
  const chips = new Map();
  for (const r of w.radios) if (ehtCapable(r) && r.phy) chips.set(r.phy, [...(chips.get(r.phy) ?? []), r.name]);
  const best = [...chips.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  return best.length > 1 ? best : [];
}

// `names` in the order the router lists its radios.
export const inRadioOrder = (w, names) => [...w.radios.map(r => r.name).filter(n => names.includes(n)), ...names.filter(n => !w.radios.some(r => r.name === n))];

// Whether two lists name the same radios.
const sameRadios = (a, b) => a.length === b.length && a.every(n => b.includes(n));

// The radios a network gets when multi-link is turned on: its current one, plus the 5 and 6 GHz ones (2.4 GHz adds little and
// carries the older devices), or else every radio that can.
function mloDefault(w, current) {
  const all = mloRadios(w);
  const fast = all.filter(n => ['5g', '6g'].includes(w.radios.find(r => r.name === n)?.band));
  const pick = fast.length > 1 ? fast : all;
  return inRadioOrder(w, all.includes(current) ? [...new Set([current, ...pick])] : pick);
}

// Turns multi-link on or off in the draft values `v` of a network; turning it off keeps its saved radio (`saved`) when still picked.
export function setMlo(w, v, on, saved) {
  v.mlo = on;
  if (on && v.radios.length < 2) v.radios = mloDefault(w, v.radios[0]);
  else if (!on) v.radios = v.radios.includes(saved) ? [saved] : v.radios.slice(0, 1);
}

// The `device` option of a list of radios: a plain option for one, a list for several.
const deviceOption = radios => (radios.length === 1 ? radios[0] : [...radios]);

//#endregion

//#region The form

// The form values of a list of fields from a section's raw options: a boolean, a list or a string ('' = not set).
// The form values of a radio: its channel (chosen with the picker) and its fields.
const radioValues = r => ({ channel: channelOf(r), ...valuesOf(RADIO_FIELDS, r.values) });

// A wireless network's form values: `encryption` 'none' is the same as no encryption option, and is kept as '' (the drop-down's
// "Open" choice) so the two are not told apart. `radios` are the radios it is on.
function ifaceValues(raw) {
  const v = valuesOf(IFACE_FIELDS, raw);
  if (v.encryption === 'none') v.encryption = '';
  v.radios = asList(raw.device);
  return v;
}

// What a field's `show` and the encryption-dependent checks are given for a radio, and for a wireless network with `values`.
export const radioCtx = radio => ({ radio });
export const ifaceCtx = (w, i, values) => ({ mode: i.mode, info: encryptionInfo(values.encryption), features: w.features,
  radio: w.radios.find(r => r.name === (values.radios?.[0] ?? i.device)), mlo: mloRadios(w).length > 1 });

// Whether a field is shown for these values: it applies to the mode and its own `show` agrees. A field without `modes` applies to
// every mode but mesh. A hidden option keeps its value in the file and is neither validated nor written.
export const isShown = (field, values, ctx) => (field.modes ? field.modes.includes(ctx.mode ?? 'ap') : ctx.mode !== 'mesh') && (field.show ? Boolean(field.show(values, ctx)) : true);

// The form's starting values: the router's current ones. Added networks get an id of their own (`new1`, ...) because they have no
// section yet.
export const draftFrom = w => ({
  radios: Object.fromEntries(w.radios.map(r => [r.name, radioValues(r)])),
  ifaces: Object.fromEntries(w.ifaces.filter(i => i.editable).map(i => [i.section, ifaceValues(i.values)])),
  added: [],
  removed: {},
  next: 1,
});

// The wireless networks the form shows, in order: the router's (ap, sta and mesh), then the ones added in the form. Each has an `id`
// (the section name, or `new1`...), its `name` (section name), `device`, `mode`, `isNew` and `removed`.
export function ifaceList(w, draft) {
  return [
    ...w.ifaces.filter(i => i.editable).map(i => ({ ...i, id: i.section, name: i.section, isNew: false, removed: Boolean(draft.removed[i.section]) })),
    ...draft.added.map(a => ({ id: a.id, section: null, name: a.name, device: a.device, mode: a.mode, editable: true, values: {}, secrets: {}, live: null, isNew: true, removed: false })),
  ];
}

// The name a network goes by in messages: its SSID or Mesh ID (the saved one for a network that exists, so the name does not change
// while it is being edited), else its section name, else "New network".
export const ifaceTitle = (i, values) => (i.isNew ? values[nameKey(i.mode)].trim() || (i.mode === 'mesh' ? t('New mesh point') : t('New network')) : i.values[nameKey(i.mode)] || i.name);

// The review-list line for a network added in the form.
const newLabel = (mode, title, device) => {
  const vars = { title, device };
  return mode === 'sta' ? t('New client network "{title}" on {device}', vars) : mode === 'mesh' ? t('New mesh point "{title}" on {device}', vars) : t('New network "{title}" on {device}', vars);
};

// Adds a wireless network on radio `device` to the draft and returns its id. An access point starts protected (WPA3/WPA2 mixed
// when hostapd can do SAE, else WPA2) and attached to lan; a client network starts as WPA2 on wwan, when the router has them; a
// mesh point starts with SAE on lan (without SAE support it starts open, which the checks then warn about). With `mlo` it is a
// multi-link access point on the default radios (`device` is not used), with WPA3 and protected management frames.
export function addIface(w, draft, device, mode, mlo = false) {
  const id = `new${draft.next++}`;
  const used = new Set([...w.radios.map(r => r.name), ...w.ifaces.map(i => i.section), ...w.others.map(o => o.section), ...draft.added.map(a => a.name)]);
  let n = 0;
  while (used.has(`wifinet${n}`)) n++;
  const radios = mlo ? mloDefault(w) : [device];
  draft.added.push({ id, name: `wifinet${n}`, device: radios[0], mode });
  const home = mode === 'sta' ? 'wwan' : 'lan';
  const sae = w.features.sae !== false;
  draft.ifaces[id] = {
    ...ifaceValues({}),
    radios,
    network: w.networks.includes(home) ? [home] : [],
    encryption: mode === 'mesh' ? (sae ? 'sae' : '') : mode === 'ap' && sae ? 'sae-mixed' : 'psk2',
    ...(mlo ? { mlo: true, encryption: 'sae', ieee80211w: '2' } : {}),
  };
  return id;
}

// Marks a network for removal, or drops it when it was only added in the form.
export function removeIface(draft, id) {
  const i = draft.added.findIndex(a => a.id === id);
  if (i < 0) { draft.removed[id] = true; return; }
  draft.added.splice(i, 1);
  delete draft.ifaces[id];
}

// Takes a network back from removal.
export function restoreIface(draft, id) {
  delete draft.removed[id];
}

//#endregion

//#region Review

// A value for the review list: the encryption and enum values in words, else as core/fields.js shows it.
function describe(f, v) {
  if (f.key === 'encryption') return t(encryptionLabel(v || 'none'));
  if (f.type === 'enum' && v !== '' && f.labels?.[v]) return t(f.labels[v]);
  const shown = show(f, v);
  // Only the fixed words are translated, never a value from the configuration.
  return f.type === 'bool' || (f.type === 'list' ? !v.length : v === '') ? t(shown) : shown;
}

// Adds to `out` one review entry per shown field of a section whose draft value `to` differs from `from` (both form values). A
// secret is never shown: the entry says only that it will be replaced.
function diffFields(fields, from, to, ctx, keyPrefix, labelPrefix, secrets, out) {
  for (const f of fields) {
    if (!isShown(f, to, ctx)) continue;
    const key = `${keyPrefix}:${f.key}`, label = `${labelPrefix}: ${t(f.label)}`;
    if (f.secret) {
      if (to[f.key] !== '') out.push({ key, label, from: secrets[f.key] ? t('set (hidden)') : t('not set'), to: t('new value (hidden)') });
      continue;
    }
    const a = normalize(f, from[f.key]), b = normalize(f, to[f.key]);
    if (differs(f, a, b)) out.push({ key, label, from: describe(f, a), to: describe(f, b) });
  }
}

// The differences between the router's values and the draft for the review list: [{ key, label, from, to }].
export function changesOf(w, draft) {
  const out = [];
  for (const r of w.radios) {
    const d = draft.radios[r.name];
    if (!d) continue;
    if (d.channel !== channelOf(r)) out.push({ key: `${r.name}:channel`, label: t('{name}: channel', { name: r.name }), from: channelOf(r), to: d.channel });
    diffFields(RADIO_FIELDS, valuesOf(RADIO_FIELDS, r.values), d, radioCtx(r), r.name, r.name, {}, out);
  }
  for (const i of ifaceList(w, draft)) {
    const v = draft.ifaces[i.id];
    const title = ifaceTitle(i, v);
    if (i.isNew) out.push({ key: `if:${i.id}`, label: newLabel(i.mode, title, v.radios.join(' + ')), from: t('none'), to: t(encryptionLabel(v.encryption || 'none')) });
    else if (i.removed) out.push({ key: `if:${i.id}`, label: i.mode === 'mesh' ? t('Remove mesh point "{title}"', { title }) : t('Remove network "{title}"', { title }), from: `${i.radios.join(' + ')} · ${t(encryptionLabel(i.values.encryption || 'none'))}`, to: t('removed') });
    else {
      if (!sameRadios(v.radios, i.radios)) out.push({ key: `if:${i.id}:radios`, label: `${title}: ${t('Radios')}`, from: i.radios.join(' + '), to: v.radios.join(' + ') });
      diffFields(IFACE_FIELDS, ifaceValues(i.values), v, ifaceCtx(w, i, v), `if:${i.id}`, title, i.secrets, out);
    }
  }
  return out;
}

// Whether the draft differs from the router in any way.
export const isDirty = (w, draft) => changesOf(w, draft).length > 0;

//#endregion

//#region Validation

// The keys of the shown fields of a wireless network whose draft value differs from the router's (all of them for a new network),
// and 'radios' when an existing one moves to other radios.
function changedKeys(w, i, v) {
  const ctx = ifaceCtx(w, i, v);
  const base = i.isNew ? ifaceValues({}) : ifaceValues(i.values);
  const keys = IFACE_FIELDS.filter(f => isShown(f, v, ctx) && (f.secret ? v[f.key] !== '' : differs(f, normalize(f, base[f.key]), normalize(f, v[f.key])))).map(f => f.key);
  if (!i.isNew && !sameRadios(v.radios, i.radios)) keys.push('radios');
  return keys;
}

// The errors of one field's draft value as [{ index?, text }]: the generic checks of core/fields.js, then the field's own `test`
// on a non-empty value (a secret is tested as typed, not trimmed).
function fieldIssues(f, value, label) {
  const out = f.dynamic || f.secret ? [] : errorsOf(f, value, label);
  const v = f.secret ? value : typeof value === 'string' ? value.trim() : '';
  if (f.test && v) {
    const bad = f.test(v);
    if (bad) out.push({ text: `${label} ${bad}.` });
  }
  return out;
}

// "2 clients" / "1 client".
const clients = n => tn('{n} client', '{n} clients', n);

// Errors and warnings for the radios whose settings changed.
function radioProblems(w, draft, errors, warnings, risks) {
  for (const r of w.radios) {
    const d = draft.radios[r.name];
    if (!d) continue;
    const name = r.name;
    const base = radioValues(r);
    const ctx = radioCtx(r);
    // Whether the draft changes option `k` of a shown field (the channel has no field and is always shown).
    const was = k => base[k] !== d[k] && isShown(RADIO_FIELDS.find(f => f.key === k) ?? {}, d, ctx);
    // Records an error against the control of field `key`.
    const err = (key, text) => errors.push({ key: `${name}:${key}`, text: `${name}: ${text}` });
    // Records a warning prefixed with the radio's name.
    const warn = text => warnings.push(`${name}: ${text}`);
    // A warning that clients, or the admin, are cut off.
    const risk = text => { warn(text); risks.push(warnings.at(-1)); };

    for (const f of RADIO_FIELDS) {
      if (f.dynamic || !isShown(f, d, ctx) || !was(f.key)) continue;
      for (const e of fieldIssues(f, d[f.key], `${name}: ${t(f.label)}`)) errors.push({ ...e, key: `${name}:${f.key}` });
      // The router hides the value of a secret entry of a raw option list; writing the list back would store the marker as the secret.
      if (f.type === 'list' && differs(f, normalize(f, base[f.key]), normalize(f, d[f.key])) && d[f.key].some(s => HIDDEN_ENTRY.test(s))) {
        err(f.key, t('{label} holds a secret that the router does not show, so this list cannot be saved as it is. Delete that entry (which removes the secret) or change the list in /etc/config/wireless.', { label: t(f.label) }));
      }
    }

    // The values the hardware reports: a mode it does not list, a country the driver does not know. When it reported none the
    // value is only checked for its form.
    const modes = r.htmodes.modes;
    if (was('htmode') && d.htmode) {
      const ok = modes.includes(d.htmode) || d.htmode === 'NOHT' || (r.band === '2g' && /^HT40[+-]$/.test(d.htmode) && modes.includes('HT40'));
      if (!modes.length) for (const e of fieldIssues(RADIO_FIELDS.find(f => f.key === 'htmode'), d.htmode, `${name}: ${t('Mode and channel width')}`)) errors.push({ ...e, key: `${name}:htmode` });
      else if (!ok) err('htmode', t('this radio does not report support for {mode}. It supports {list}.', { mode: d.htmode, list: modes.join(', ') }));
    }
    if (was('country') && d.country) {
      if (!w.countries.length) for (const e of fieldIssues(RADIO_FIELDS.find(f => f.key === 'country'), d.country, `${name}: ${t('Country')}`)) errors.push({ ...e, key: `${name}:country` });
      else if (!w.countries.some(c => c.code === d.country)) err('country', t('the driver does not know the country code {code}.', { code: d.country }));
    }

    // The channel must be allowed and fit the width the (new) mode needs.
    const channelChanged = was('channel'), modeChanged = was('htmode');
    if (channelChanged || modeChanged) {
      const res = channelCheck(r, d.channel, d.htmode);
      if (res.error) errors.push({ key: channelChanged ? `${name}:channel` : `${name}:htmode`, also: channelChanged ? undefined : `${name}:channel`, text: res.error });
      else for (const warning of res.warnings) if (channelChanged || d.channel !== 'auto') warnings.push(warning);
      const mesh = r.interfaces.find(i => i.mode === 'mesh');
      if (mesh) {
        const vars = { name, mesh: mesh.ssid ?? mesh.section };
        warnings.push(channelChanged
          ? t('{name} carries the mesh interface {mesh}: the other mesh nodes must be moved to the same channel by hand, or they lose this node.', vars)
          : t('{name} carries the mesh interface {mesh}: the other mesh nodes must use the same channel width, or they lose this node.', vars));
        risks.push(warnings.at(-1));
      }
    }
    if (modeChanged && r.band === '2g' && widthOf(d.htmode) >= 40) warn(t('a 40 MHz channel on 2.4 GHz covers most of the band and collides with every neighbor; 20 MHz is usually faster in a crowded place.'));

    // The multi-link networks on this radio: they need a Wi-Fi 7 mode, and keep running on their other radios without it.
    const mloNets = ifaceList(w, draft).filter(i => !i.removed && draft.ifaces[i.id].mlo && !draft.ifaces[i.id].disabled && draft.ifaces[i.id].radios.includes(name));
    if (was('htmode') && d.htmode && !d.htmode.startsWith('EHT')) {
      for (const i of mloNets) err('htmode', t('{network} spans this radio with multi-link (MLO), which needs a Wi-Fi 7 (EHT) mode.', { network: ifaceTitle(i, draft.ifaces[i.id]) }));
    }
    if (was('disabled') && d.disabled) {
      const nets = r.interfaces.filter(i => i.enabled && i.mode !== 'mesh' && !(i.mlo?.radios.length > 1));
      const connected = nets.reduce((n, i) => n + (i.clients ?? 0), 0);
      for (const i of mloNets) warn(t('{network} keeps running on its other radios, but loses this link.', { network: ifaceTitle(i, draft.ifaces[i.id]) }));
      if (nets.length) {
        const list = nets.map(i => i.ssid ?? i.section).join(', ');
        risk(t('this radio will be switched off: {networks} and {clients}. If you manage the router over Wi-Fi on this radio you lose access, and the router undoes the change by itself 30 seconds after the apply.', {
          networks: tn('its {n} network ({list}) stops', 'its {n} networks ({list}) stop', nets.length, { list }),
          clients: tn('{n} client loses the connection', '{n} clients lose the connection', connected),
        }));
      } else if (!mloNets.length) risk(t('this radio will be switched off: nothing runs on it. If you manage the router over Wi-Fi on this radio you lose access, and the router undoes the change by itself 30 seconds after the apply.'));
    }
    if (was('country') && !errors.some(e => e.key === `${name}:country`)) warn(t('changing the country changes which channels and how much power are allowed. Check the channel and the power after saving; the radio moves if its channel is no longer allowed.'));
    if (was('txpower') && d.txpower && /^\d+$/.test(d.txpower)) {
      const channel = /^\d+$/.test(d.channel) ? r.channels?.find(c => c.channel === +d.channel) : null;
      const limits = channel ? [channel.max_power] : (r.channels ?? []).filter(c => !c.disabled).map(c => c.max_power);
      const max = limits.length ? Math.max(...limits.filter(x => x != null)) : null;
      if (max != null && +d.txpower > max) {
        const vars = { power: d.txpower, max, channel: channel?.channel };
        warn(channel ? t('{power} dBm is above the regulatory limit of {max} dBm on channel {channel}; the radio transmits at most that.', vars) : t('{power} dBm is above the regulatory limit of {max} dBm in this regulatory domain; the radio transmits at most that.', vars));
      }
    }
    if (was('legacy_rates') && d.legacy_rates) warn(t('allowing the legacy 802.11b rates lets old devices connect, but every beacon and broadcast then goes out at a very low rate and uses a lot of airtime.'));
    if (was('require_mode') && d.require_mode === 'ac') warn(t('requiring 802.11ac or newer makes some Apple devices unreliable even though they support it, and keeps out every 2.4 GHz and 802.11n-only client.'));
  }
}

// The words for features a network change disrupts, for the warning about connected clients.
const DISRUPTIVE = { ssid: 'the name', mesh_id: 'the Mesh ID', network: 'the networks it is attached to', encryption: 'the encryption', key: 'the password', disabled: 'switching it off', ieee80211w: 'protected management frames', sae_pwe: 'the SAE derivation', ocv: 'operating channel validation', hidden: 'hiding the name', radios: 'its radios', mlo: 'multi-link operation' };

// What is lost when a network of this mode goes away or restarts with other settings: its connected clients, or the peers of a mesh
// point, in words ("2 clients", "the 3 mesh peers"); `i` is the entry of ifaceList.
function whoLoses(w, i) {
  if (i.mode === 'mesh') {
    const n = (w.mesh ?? []).find(x => x.section === i.section)?.peers?.filter(p => p.plink === 'ESTAB').length;
    return n ? tn('{n} mesh peer', '{n} mesh peers', n) : t('its mesh peers');
  }
  const n = i.live?.clients;
  return n ? clients(n) : t('the clients');
}

// "client network", "mesh" or "Wi-Fi network", for the sentence about managing the router over the network that changes.
const overWhat = mode => (mode === 'sta' ? t('client network') : mode === 'mesh' ? t('mesh') : t('Wi-Fi network'));

// What is weak about an encryption value that `encryptionInfo` calls weak, in words.
function weakness(enc) {
  const info = encryptionInfo(enc);
  if (info.kind === 'wep') return t('WEP can be broken within minutes');
  if (/\+tkip/.test(enc)) return t('TKIP is deprecated and weak');
  return t('WPA version 1 is outdated');
}

// The errors of a multi-link (MLO) access point: at least two Wi-Fi 7 radios of one chip, and encryption with protected frames.
function mloProblems(w, draft, v, info, err) {
  if (v.radios.length < 2) err('radios', t('multi-link (MLO) needs at least two radios: choose them, or turn MLO off.'));
  const radios = v.radios.map(n => w.radios.find(r => r.name === n)).filter(Boolean);
  const old = radios.filter(r => !String(draft.radios[r.name]?.htmode || r.values.htmode || r.config?.htmode || '').startsWith('EHT')).map(r => r.name);
  if (old.length) err('radios', t('multi-link (MLO) needs a Wi-Fi 7 (EHT) mode on every radio: set one on {radios}.', { radios: old.join(', ') }));
  if (new Set(radios.map(r => r.phy)).size > 1) err('radios', t('the radios of a multi-link (MLO) network must be on the same chip.'));
  if (info.kind === 'none' || info.kind === 'wep') err('encryption', t('multi-link (MLO) needs WPA3, WPA2 or Enhanced Open encryption.'));
  if (v.ieee80211w === '0') err('ieee80211w', t('multi-link (MLO) needs protected management frames.'));
}

// Errors and warnings for the wireless networks that were added or changed, and for the networks that share an SSID.
function ifaceProblems(w, draft, errors, warnings, risks) {
  const touchedIds = new Set();
  const list = ifaceList(w, draft);
  for (const i of list) {
    const v = draft.ifaces[i.id];
    const title = ifaceTitle(i, v);
    // Records an error against the control of field `key`.
    const err = (key, text) => errors.push({ key: `if:${i.id}:${key}`, text: `${title}: ${text}` });
    // Records a warning prefixed with the network's name.
    const warn = text => warnings.push(`${title}: ${text}`);
    // A warning that clients, or the admin, are cut off.
    const risk = text => { warn(text); risks.push(warnings.at(-1)); };

    if (i.removed) {
      const who = i.mode === 'mesh' || i.live?.clients ? whoLoses(w, i) : null;
      const vars = { who, over: overWhat(i.mode) };
      if (i.values.disabled !== '1') {
        if (i.mode === 'mesh') risk(t('this mesh point is removed, which disconnects {who}. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars));
        else if (who) risk(t('this network is removed, which disconnects {who}. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars));
        else risk(t('this network is removed. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars));
      }
      continue;
    }

    const keys = changedKeys(w, i, v);
    if (!keys.length && !i.isNew) continue;
    touchedIds.add(i.id);
    const ctx = ifaceCtx(w, i, v);
    const info = ctx.info;
    const radio = ctx.radio;
    const enabled = !v.disabled;
    const mesh = i.mode === 'mesh';

    for (const f of IFACE_FIELDS) {
      if (!isShown(f, v, ctx) || !keys.includes(f.key) || f.key === 'network') continue;
      for (const e of fieldIssues(f, v[f.key], `${title}: ${t(f.label)}`)) errors.push({ ...e, key: `if:${i.id}:${f.key}` });
    }

    if (!radio || v.radios.some(n => !w.radios.some(r => r.name === n))) err(nameKey(i.mode), t('the radio {device} does not exist.', { device: v.radios.find(n => !w.radios.some(r => r.name === n)) ?? i.device }));
    if (enabled && v.mlo && i.mode === 'ap') mloProblems(w, draft, v, info, err);
    if (enabled) {
      if (mesh) { if (!v.mesh_id.trim()) err('mesh_id', t('enter the Mesh ID, the name every node of the mesh shares.')); }
      else if (!v.ssid.trim()) err('ssid', t('enter the network name (SSID).'));
      if (!v.network.length) err('network', mesh ? t('choose a network to attach the mesh to, or it carries no traffic for any network.') : t('choose a network to attach it to, or its clients get no connection.'));
      for (const n of v.network) if (!w.networks.includes(n)) warn(t('the network "{name}" is not in /etc/config/network.', { name: n }));
    }
    if (info.needs && w.features[info.needs] === false && (i.isNew || keys.includes('encryption'))) {
      err('encryption', mesh
        ? t('this router\'s wpad was built without WPA3 (SAE) support, so an encrypted mesh is not possible. Install a wpad with mesh support (wpad-mesh-* or the full wpad), or leave the mesh open.')
        : t('this router\'s hostapd was built without {feature} support, so it cannot be used. Install the full wpad package, or choose another encryption.', { feature: { eap: 'WPA-Enterprise', sae: 'WPA3 (SAE)', owe: 'Enhanced Open (OWE)' }[info.needs] }));
    }
    if (enabled && info.key) {
      const stored = i.secrets.key || (info.sae && i.secrets.sae_password) || i.values.wpa_psk_file;
      if (!v.key && !stored) err('key', t('this encryption needs a password. Enter one.'));
    }
    if (enabled && info.kind === 'eap' && i.mode === 'ap') {
      if (!v.auth_server.trim()) err('auth_server', t('enter the RADIUS server that authenticates the clients.'));
      if (!v.auth_secret && !i.secrets.auth_secret) err('auth_secret', t('enter the secret shared with the RADIUS server.'));
    }
    if (enabled && info.kind === 'eap' && i.mode === 'sta') {
      if (!v.eap_type) err('eap_type', t('choose the EAP method.'));
      else if (v.eap_type === 'tls') {
        if (!v.client_cert.trim()) err('client_cert', t('enter the path of the client certificate.'));
        if (!v.priv_key.trim()) err('priv_key', t('enter the path of the private key.'));
      } else {
        if (!v.identity && !i.secrets.identity) err('identity', t('enter the identity (user name).'));
        if (!v.password && !i.secrets.password) err('password', t('enter the EAP password.'));
      }
    }
    if (!mesh && v.ieee80211w === '0' && (info.pmf || info.sae) && (i.isNew || keys.includes('ieee80211w') || keys.includes('encryption'))) {
      err('ieee80211w', t('WPA3 and Enhanced Open need protected management frames, so they cannot be disabled. Choose optional or required, or leave the default.'));
    }
    if (enabled && v.macfilter === 'allow' && !v.maclist.some(x => x.trim()) && keys.some(k => k === 'macfilter' || k === 'maclist')) {
      warn(t('the filter only allows the listed devices and the list is empty, so no client can connect.'));
    }
    if (v.ieee80211r && info.sae && v.pmk_r1_push && (i.isNew || keys.includes('pmk_r1_push') || keys.includes('ieee80211r') || keys.includes('encryption'))) warn(t('PMK-R1 push breaks fast transition (802.11r) with WPA3 (SAE).'));
    if (v.ieee80211r && info.sae && v.ft_psk_generate_local === '1') warn(t('generating the PSK keys locally breaks fast transition (802.11r) with WPA3 and WPA2/WPA3 mixed mode.'));

    // The dangerous settings: open and weak protection, and changes that cut off the clients connected now.
    if (enabled && info.kind === 'none') {
      const reach = v.network.length ? v.network.join(', ') : t('the network');
      warn(i.mode === 'sta'
        ? t('this client network is open: everything the router sends over it is unencrypted.')
        : mesh
          ? t('this mesh is open: any device in range that uses the Mesh ID "{id}" and the same channel joins it and reaches {networks}. Use SAE with a password.', { id: v.mesh_id.trim(), networks: reach })
          : t('this network is open: anyone in range can join it and reach {networks}. Use WPA2 or WPA3 with a password, or Enhanced Open (OWE) if no password is wanted.', { networks: reach }));
    }
    if (enabled && info.weak && (i.isNew || keys.includes('encryption'))) warn(t('{weakness}. Use WPA2 or WPA3.', { weakness: weakness(v.encryption) }));
    if (keys.includes('hidden') && v.hidden) warn(t('a hidden SSID is not a protection, and clients may fail to roam and waste airtime asking for it.'));
    if (i.mode === 'sta' && enabled && i.isNew) warn(t('a client network makes this router join that network as a client; it needs the network\'s password and a signal strong enough to reach it.'));
    if (radio && i.mode === 'sta' && enabled && keys.length && list.some(o => o.id !== i.id && !o.removed && o.mode === 'ap' && !draft.ifaces[o.id].disabled && draft.ifaces[o.id].radios.some(n => v.radios.includes(n)))) {
      warn(t('an access point and a client network on the same radio share its channel: the access point moves to the channel of the network that the client joins.'));
    }
    // A mesh does not take part in spanning tree (the OpenWrt 802.11s page): frames enter the mesh after the bridge's STP, so a second path between the same nodes loops.
    if (mesh && enabled && (i.isNew || keys.some(k => k === 'network' || k === 'disabled'))) {
      const twin = list.find(o => o.id !== i.id && o.mode === 'mesh' && !o.removed && !draft.ifaces[o.id].disabled && draft.ifaces[o.id].network.some(n => v.network.includes(n)));
      warn(twin
        ? t('it shares a network with the mesh point on {device}. Two mesh backhauls (2.4 and 5 GHz) on one bridge form a layer 2 loop: spanning tree does not see the mesh. Attach them to different networks, or use mesh11sd or an nftables rule that drops the looping frames.', { device: twin.device })
        : t('spanning tree has no effect on a mesh, so a cable between mesh nodes that is also in the same bridge forms a layer 2 loop. Keep a mesh node off the wired backhaul, or use mesh11sd or an nftables rule that drops the looping frames.'));
    }
    if (!i.isNew && !ifaceValues(i.values).disabled) {
      const hit = keys.filter(k => DISRUPTIVE[k] && !(k === 'disabled' && !v.disabled) && !(k === 'hidden' && !v.hidden));
      if (hit.length) {
        const vars = { changes: hit.map(k => t(DISRUPTIVE[k])).join(', '), who: whoLoses(w, i), over: overWhat(i.mode) };
        risk(mesh ? t('this change ({changes}) disconnects {who} connected now, and the other nodes must use the same settings to rejoin. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars)
          : hit.includes('key') ? t('this change ({changes}) disconnects {who} connected now, and they must reconnect with the new password. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars)
            : t('this change ({changes}) disconnects {who} connected now, and they must reconnect. If you manage the router over this {over} you lose access, and the router undoes the change by itself 30 seconds after the apply.', vars));
      }
    }
  }

  // Networks of one radio that broadcast the same SSID cannot be told apart by clients.
  const groups = new Map();
  for (const i of list) {
    const v = draft.ifaces[i.id];
    if (i.removed || i.mode !== 'ap' || v.disabled || !v.ssid.trim()) continue;
    for (const radio of v.radios) {
      const key = `${radio}\n${v.ssid.trim()}`;
      groups.set(key, [...(groups.get(key) ?? []), i]);
    }
  }
  for (const [key, members] of groups) {
    if (members.length > 1 && members.some(i => touchedIds.has(i.id))) {
      warnings.push(t('{device}: {networks} broadcast the same SSID "{ssid}" on the same radio. Clients cannot tell them apart and may join the wrong one. Give them different names.',
        { device: key.split('\n')[0], networks: members.map(i => (i.isNew ? t('a new network') : i.name)).join(` ${t('and')} `), ssid: draft.ifaces[members[0].id].ssid.trim() }));
    }
  }
}

// The errors that block Save (keyed by the control they belong to, the key `${radio}:${option}` for a radio and
// `if:${id}:${option}` for a network), the warnings that do not, and among those the `risks` of cutting clients off:
// { errors: [{ key, also?, index?, text }], warnings: [text], risks: [text] }.
// Only what the draft changes is checked, so a configuration that is already odd does not block an unrelated edit.
export function problems(w, draft) {
  const errors = [], warnings = [], risks = [];
  radioProblems(w, draft, errors, warnings, risks);
  ifaceProblems(w, draft, errors, warnings, risks);
  return { errors, warnings, risks };
}

//#endregion

//#region Writing

// The changed options of one section as { set, del }: shown fields only, a secret only when typed (as typed), an emptied option
// deleted, a boolean as '1' or '0', a list as a list (or a plain option when it holds one value and is `single`), and no
// encryption as 'none' so the option stays explicit.
function sectionChange(fields, from, to, ctx) {
  const set = {}, del = [];
  for (const f of fields) {
    if (!isShown(f, to, ctx)) continue;
    if (f.secret) {
      if (to[f.key] !== '') set[f.key] = to[f.key];
      continue;
    }
    const a = normalize(f, from[f.key]), b = normalize(f, to[f.key]);
    if (!differs(f, a, b)) continue;
    if (f.type === 'bool') set[f.key] = flag(b);
    else if (f.type === 'list') {
      if (b.length === 0) del.push(f.key);
      else set[f.key] = f.single && b.length === 1 ? b[0] : b;
    } else if (f.key === 'encryption' && b === '') set[f.key] = 'none';
    else if (b === '') del.push(f.key);
    else set[f.key] = b;
  }
  return { set, del };
}

// The UCI operations that turn the router's config into the draft, as data (see core/ops.js). Only what changed is written; an
// emptied option is deleted rather than set to ''; options the page does not know are left alone, and so is a secret that was
// not retyped. A new network is an `add` of a named wifi-iface section; a removed one a `delete`.
export function plan(w, draft) {
  const ops = [];
  // Queues the set and delete operations of one existing section; a delete is only queued for an option that exists.
  const emit = (section, { set, del }, raw, secrets) => {
    if (Object.keys(set).length) ops.push({ op: 'set', config: CONFIG, section, values: set });
    const existing = del.filter(o => raw[o] !== undefined || secrets[o]);
    if (existing.length) ops.push({ op: 'delete', config: CONFIG, section, options: existing });
  };

  for (const r of w.radios) {
    const d = draft.radios[r.name];
    if (!d) continue;
    const change = sectionChange(RADIO_FIELDS, valuesOf(RADIO_FIELDS, r.values), d, radioCtx(r));
    if (d.channel !== channelOf(r)) change.set.channel = d.channel;
    emit(r.name, change, r.values, {});
  }

  for (const i of ifaceList(w, draft)) {
    const v = draft.ifaces[i.id];
    if (i.removed) { ops.push({ op: 'delete', config: CONFIG, section: i.section }); continue; }
    const ctx = ifaceCtx(w, i, v);
    if (i.isNew) {
      ops.push({ op: 'add', config: CONFIG, type: 'wifi-iface', name: i.name, values: { device: deviceOption(v.radios), mode: i.mode, ...sectionChange(IFACE_FIELDS, ifaceValues({}), v, ctx).set } });
      continue;
    }
    const change = sectionChange(IFACE_FIELDS, ifaceValues(i.values), v, ctx);
    if (!sameRadios(v.radios, i.radios)) change.set.device = deviceOption(v.radios);
    // Multi-link off is the absence of the option.
    if (change.set.mlo === '0') { delete change.set.mlo; change.del.push('mlo'); }
    // A password that no longer applies (open, OWE or enterprise) is removed from the file with the old encryption.
    if (i.secrets.key && !ctx.info.key && changedKeys(w, i, v).includes('encryption')) change.del.push('key');
    emit(i.section, change, i.values, i.secrets);
  }
  return ops;
}

//#endregion

//#region After a save

// The wireless networks the router should hold after the draft is saved, in file order: the ones that stay (with their draft, or
// null for one this page does not edit, such as a mesh interface), then the new ones. The config is read back by position
// because an anonymous section gets a new generated name whenever its options change.
function expectedIfaces(w, draft) {
  return [
    ...w.ifaces.filter(i => !draft.removed[i.section]).map(i => {
      const d = i.editable ? draft.ifaces[i.section] : null;
      return { i: { ...i, isNew: false }, d, radios: d?.radios ?? i.radios };
    }),
    ...draft.added.map(a => ({ i: { section: a.name, name: a.name, device: a.device, mode: a.mode, editable: true, isNew: true, values: {}, secrets: {} }, d: draft.ifaces[a.id], radios: draft.ifaces[a.id].radios })),
  ];
}

// Records in `left` every shown field whose stored value `got` (form values) differs from the draft `want`, as "label: field".
function compareFields(fields, got, want, ctx, label, secrets, left) {
  for (const f of fields) {
    if (!isShown(f, want, ctx)) continue;
    if (f.secret) {
      if (want[f.key] !== '' && !secrets[f.key]) left.push(`${label}: ${t(f.label)}`);
      continue;
    }
    if (differs(f, normalize(f, got[f.key]), normalize(f, want[f.key]))) left.push(`${label}: ${t(f.label)}`);
  }
}

// Throws unless the config `after` (the reply of `flab.radio config` once the change is applied) holds what the draft asked for:
// every radio's channel and options, and the wireless networks (added ones present, removed ones gone, each option as drafted, a
// typed secret now stored). `w` is the data the draft was made from.
export function checkApplied(w, draft, after) {
  const left = [];
  for (const r of w.radios) {
    const d = draft.radios[r.name];
    const a = after.radios?.find(x => x.section === r.name);
    if (!d) continue;
    if (!a) { left.push(t('Radio {name}', { name: r.name })); continue; }
    if (String(a.values.channel ?? 'auto') !== d.channel) left.push(t('{name}: channel', { name: r.name }));
    compareFields(RADIO_FIELDS, valuesOf(RADIO_FIELDS, a.values), d, radioCtx(r), r.name, a.secrets, left);
  }

  const expected = expectedIfaces(w, draft), got = after.interfaces ?? [];
  if (got.length !== expected.length) left.push(t('The list of wireless networks ({expected} expected, {found} found)', { expected: expected.length, found: got.length }));
  else {
    expected.forEach(({ i, d, radios }, k) => {
      const a = got[k];
      const title = d ? ifaceTitle(i, d) : i.section;
      if (!sameRadios(asList(a.values.device), radios) || (a.values.mode ?? 'ap') !== i.mode) left.push(t('{title}: radio or mode', { title }));
      else if (d) compareFields(IFACE_FIELDS, ifaceValues(a.values), d, ifaceCtx(w, i, d), title, a.secrets, left);
    });
  }
  if (left.length) {
    const list = left.slice(0, 4).join(', ');
    throw new Error(left.length > 4 ? t('{list} and {n} more were not saved', { list, n: left.length - 4 }) : left.length > 1 ? t('{list} were not saved', { list }) : t('{list} was not saved', { list }));
  }
}

// What to wait for once the change is applied: the radios that must come up again, as [{ radio, sections }], where `sections` are
// the names (in the config read back, `after`) of the new or changed networks on it that must be running. A radio that was
// not touched, that the draft switches off, or that has no enabled network is not waited for.
export function upTargets(w, draft, after) {
  const expected = expectedIfaces(w, draft);
  const out = [];
  for (const r of w.radios) {
    const d = draft.radios[r.name];
    if (!d || d.disabled) continue;
    const mine = expected.map((e, k) => ({ ...e, k })).filter(e => e.radios.includes(r.name));
    const enabled = e => (e.d ? !e.d.disabled : e.i.values.disabled !== '1');
    if (!mine.some(enabled)) continue;
    const base = radioValues(r);
    const radioChanged = d.channel !== base.channel || RADIO_FIELDS.some(f => isShown(f, d, radioCtx(r)) && differs(f, base[f.key], d[f.key]));
    const changedNets = mine.filter(e => enabled(e) && e.d && (e.i.isNew || changedKeys(w, e.i, e.d).length));
    const removed = w.ifaces.some(i => i.radios.includes(r.name) && draft.removed[i.section]);
    if (!radioChanged && !changedNets.length && !removed) continue;
    out.push({ radio: r.name, sections: changedNets.map(e => after.interfaces?.[e.k]?.section).filter(Boolean) });
  }
  return out;
}

//#endregion

// Whether the encryption drop-down offers `value` to this router: its hostapd was not found to lack the feature it needs.
export const encryptionOffered = (w, value) => {
  const needs = ENCRYPTIONS.find(e => e.value === value)?.needs;
  return !needs || w.features[needs] !== false;
};
