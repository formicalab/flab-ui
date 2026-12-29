// Rollback-protected UCI editor for /etc/config/ipsec (OpenWrt strongswan-swanctl schema):
// Connections, Child tunnels, Crypto proposals, Local/Remote auth rounds, Write-only PSK secrets, and Globals,
// wired into createEditor()'s top-bar pending-changes bell.
import { h, onActivate } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { ubus } from '../../core/ubus.js';
import { badge, button, cardHead, closeButton, mono, muted, rollbackBadge } from '../../core/ui.js';
import { createEditor } from '../../core/editpage.js';
import { openDrawer } from '../../core/drawer.js';
import { CONFIG, changesOf, checkApplied, draftFrom, isDirty, itemState, list as parseList, plan, problems } from './model.js';
import { connectionViews } from './configview.js';

// A UCI section name the editor accepts.
const NAME_RE = /^[A-Za-z0-9_]{1,32}$/;

// The algorithm choices of the proposal form, as [value, label]; the pickers also offer "Other / custom…".
const ENC_ALGS = [
  ['aes256gcm16', 'AES-256-GCM-16 (aes256gcm16 · AEAD · recommended)'],
  ['aes128gcm16', 'AES-128-GCM-16 (aes128gcm16 · AEAD · fast)'],
  ['chacha20poly1305', 'ChaCha20-Poly1305 (chacha20poly1305 · AEAD)'],
  ['aes256', 'AES-256-CBC (aes256 · legacy · needs hash)'],
  ['aes128', 'AES-128-CBC (aes128 · legacy · needs hash)'],
];
const DH_GROUPS = [
  ['ecp384', 'ECP-384 / P-384 (ecp384 · recommended PFS)'],
  ['curve25519', 'Curve25519 / X25519 (curve25519 · modern PFS)'],
  ['ecp256', 'ECP-256 / P-256 (ecp256 · compatible)'],
  ['ecp521', 'ECP-521 / P-521 (ecp521)'],
  ['mlkem1024', 'ML-KEM-1024 (mlkem1024 · post-quantum)'],
  ['mlkem768', 'ML-KEM-768 (mlkem768 · post-quantum)'],
  ['modp4096', 'MODP-4096 / Group 16 (modp4096)'],
  ['modp3072', 'MODP-3072 / Group 15 (modp3072)'],
  ['modp2048', 'MODP-2048 / Group 14 (modp2048 · legacy min)'],
  ['', '(none — disables PFS, not recommended)'],
];
const PRF_ALGS = [
  ['prfsha384', 'PRF-SHA-384 (prfsha384 · recommended with ECP-384)'],
  ['prfsha256', 'PRF-SHA-256 (prfsha256)'],
  ['prfsha512', 'PRF-SHA-512 (prfsha512)'],
  ['', '(default / derived from integrity hash)'],
];
const HASH_ALGS = [
  ['', '(none — required for AEAD ciphers like AES-GCM)'],
  ['sha384', 'SHA-384 (sha384 · for CBC ciphers only)'],
  ['sha256', 'SHA-256 (sha256 · for CBC ciphers only)'],
  ['sha512', 'SHA-512 (sha512 · for CBC ciphers only)'],
];

// The open editor panel and the table row (`kind:name`) it edits.
const ui = { drawer: null, activeKey: null };

// The draft, review banner, save and discard of /etc/config/ipsec (core/editpage.js).
export const ipsecEditor = createEditor({
  config: CONFIG,
  readAfter: async () => ({ uciConfig: await ubus('flab.ipsec', 'config') }),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(base, after, draft),
});

// Whether polling must wait: the editor panel is open, or the form has edits, focus or a save in progress.
export const ipsecConfigBusy = () => Boolean(ui.drawer?.isOpen()) || ipsecEditor.paused('.ipsec-cfg-form');

// The badge after a row's name when the draft adds, edits or removes it.
function stateBadges(base, draft, kind, name) {
  const st = itemState(base, draft, kind, name);
  if (st === 'new') return [' ', badge(t('new'), 'info')];
  if (st === 'modified') return [' ', badge(t('edited'), 'warning')];
  if (st === 'removed') return [' ', badge(t('to be removed'), 'danger')];
  return null;
}

// Opens the side panel that adds (`existing` null) or edits a section of `kind`; "Add/Update the changes" puts it in the draft.
function openSectionDrawer(ctx, kind, existing) {
  const isNew = !existing;
  const draft = ctx.draft;
  const nameIn = h('input', { className: 'form-control form-control-sm font-monospace', value: existing?.name ?? '', disabled: !isNew, placeholder: 'my_item', spellcheck: false });
  const errEl = h('div', { className: 'text-danger small', hidden: true });

  const fields = [];
  let buildValue;

  const txt = (val, placeholder = '', extra = {}) => h('input', { className: 'form-control form-control-sm font-monospace', value: val ?? '', placeholder, spellcheck: false, ...extra });
  const sel = (val, opts) => h('select', { className: 'form-select form-select-sm' },
    opts.map(([v, l]) => h('option', { value: v, selected: v === (val ?? '') }, t(l))));
  const area = (arr, placeholder = '') => h('textarea', { className: 'form-control form-control-sm font-monospace', rows: 2, value: (arr ?? []).join('\n'), placeholder, spellcheck: false });
  const chk = (val, label) => {
    const input = h('input', { type: 'checkbox', className: 'form-check-input', checked: Boolean(val) });
    return { input, node: h('label', { className: 'form-check form-switch mb-0' }, input, h('span', { className: 'form-check-label' }, t(label))) };
  };
  const row = (label, el, hint = '') => h('div', {},
    h('label', { className: 'form-label mb-1' }, t(label)),
    el,
    hint ? h('div', { className: 'text-secondary small mt-1' }, t(hint)) : null);

  // Dropdown + chip picker for UCI list references (proposals, child tunnels, auth sections).
  const refPicker = (initial, choices, emptyPrompt) => {
    const selected = [...(initial ?? [])];
    const chips = h('div', { className: 'd-flex flex-wrap gap-1' });
    const dropdown = h('select', { className: 'form-select form-select-sm' });
    const labelOf = id => choices.find(([v]) => v === id)?.[1] ?? id;
    const render = () => {
      chips.replaceChildren(...selected.map(id => h('span', { className: 'badge bg-primary-lt d-inline-flex align-items-center gap-1 fw-normal py-1 px-2', title: labelOf(id) },
        mono(id),
        closeButton(() => { const i = selected.indexOf(id); if (i >= 0) selected.splice(i, 1); render(); }, 'Remove', { style: 'font-size: 0.55rem;' }))));
      const remaining = choices.filter(([v]) => !selected.includes(v));
      dropdown.replaceChildren(
        h('option', { value: '' }, remaining.length ? t(emptyPrompt) : t('All defined sections selected')),
        ...remaining.map(([v, l]) => h('option', { value: v }, l)));
      dropdown.value = '';
      dropdown.disabled = remaining.length === 0;
    };
    dropdown.onchange = () => {
      if (dropdown.value && !selected.includes(dropdown.value)) selected.push(dropdown.value);
      render();
    };
    render();
    return {
      node: h('div', { className: 'vstack gap-2' }, chips, dropdown),
      get: () => [...selected],
      labelOf,
    };
  };

  // Dropdown with "Other / custom…" fallback for strongSwan algorithm names.
  const algPicker = (val, choices, placeholder) => {
    const init = val ?? '';
    const known = choices.some(([v]) => v === init);
    const s = h('select', { className: 'form-select form-select-sm' },
      ...choices.map(([v, l]) => h('option', { value: v, selected: known && v === init }, t(l))),
      h('option', { value: '__custom__', selected: !known }, t('Other / custom…')));
    const customIn = h('input', {
      className: 'form-control form-control-sm font-monospace mt-2',
      value: known ? '' : init,
      placeholder,
      hidden: known,
      spellcheck: false,
    });
    s.onchange = () => { customIn.hidden = s.value !== '__custom__'; };
    return {
      node: h('div', {}, s, customIn),
      get: () => (s.value === '__custom__' ? customIn.value.trim() : s.value),
    };
  };

  // Proposals of the phase being edited first, then the others, each group by name.
  const propChoices = espOnly => Object.values(draft.proposals ?? {})
    .filter(p => !p._removed)
    .sort((a, b) => (a.is_esp !== espOnly) - (b.is_esp !== espOnly) || a.name.localeCompare(b.name))
    .map(p => [p.name, `${p.name} — ${[p.is_esp ? 'ESP' : 'IKE', p.encryption_algorithm, p.dh_group, p.prf_algorithm, p.hash_algorithm].filter(Boolean).join(' · ')}`]);
  const childChoices = Object.values(draft.children ?? {})
    .filter(ch => !ch._removed)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(ch => [ch.name, `${ch.name} — ${[ch.if_id ? `if_id ${ch.if_id}` : null, `${ch.local_ts.join(',') || '*'} › ${ch.remote_ts.join(',') || '*'}`].filter(Boolean).join(' · ')}`]);
  const authChoices = side => Object.values(draft.auths ?? {})
    .filter(a => !a._removed && a.kind === side)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(a => [a.name, `${a.name} — ${[a.auth, a.id].filter(Boolean).join(' · ')}`]);

  if (kind === 'connections') {
    const en = chk(existing ? existing.enabled : true, 'Enabled');
    const ke = sel(existing?.keyexchange || 'ikev2', [['ikev2', 'IKEv2 (recommended)'], ['ikev1', 'IKEv1 (legacy)'], ['ike', 'IKEv1/v2']]);
    const rem = area(existing?.remote_addrs, '203.0.113.10');
    const loc = area(existing?.local_addrs, t('leave blank for automatic WAN IP'));
    const props = refPicker(existing?.crypto_proposal, propChoices(false), 'Add a Phase 1 proposal…');
    const kids = refPicker(existing?.child, childChoices, 'Add a child tunnel…');
    const locAuth = refPicker(existing?.local, authChoices('local'), 'Select local auth…');
    const remAuth = refPicker(existing?.remote, authChoices('remote'), 'Select remote auth…');
    const dpd = txt(existing?.dpd_delay, '30s');
    const tries = txt(existing?.keyingtries, '0');
    const frag = sel(existing?.fragmentation || '', [['', '(default)'], ['yes', 'yes (recommended · avoids MTU drops)'], ['no', 'no'], ['force', 'force']]);
    const mob = sel(existing?.mobike || '', [['', '(default)'], ['0', 'off (0 · recommended for site-to-site / BGP)'], ['1', 'on (1 · for roaming clients)']]);
    const uniq = sel(existing?.unique || '', [['', '(default)'], ['replace', 'replace (recommended · drops stale SAs)'], ['keep', 'keep'], ['never', 'never'], ['no', 'no']]);
    const rekey = txt(existing?.rekey_time, '4h');
    fields.push(
      en.node,
      row('Remote gateway addresses', rem, 'Public IP address or FQDN of the remote VPN peer (one per line).'),
      row('Local addresses (optional)', loc, 'Leave blank to bind automatically to the router WAN address.'),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-6' }, row('Key exchange', ke, 'Use IKEv2 unless the peer only supports legacy IKEv1.')),
        h('div', { className: 'col-6' }, row('DPD delay', dpd, 'Dead Peer Detection probe interval (optimal: 30s).'))),
      row('Phase 1 (IKE) crypto proposals', props.node, 'Encryption, DH group and PRF negotiated for the control channel (IKE SA).'),
      row('Child tunnels (Phase 2)', kids.node, 'Data tunnels carried inside this IKE connection.'),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-6' }, row('Local auth sections', locAuth.node, 'How this router authenticates to the peer.')),
        h('div', { className: 'col-6' }, row('Remote auth sections', remAuth.node, 'How the remote gateway is verified.'))),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-4' }, row('Fragmentation', frag, 'Splits large IKE packets to prevent UDP MTU blackholes.')),
        h('div', { className: 'col-4' }, row('MOBIKE', mob, 'Off for static site-to-site tunnels; on for mobile peers.')),
        h('div', { className: 'col-4' }, row('Unique policy', uniq, 'How duplicate IKE SAs are handled on reconnect.'))),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-6' }, row('Keying tries', tries, '0 = keep retrying indefinitely (recommended for site-to-site).')),
        h('div', { className: 'col-6' }, row('IKE rekey time', rekey, 'Phase 1 key rotation interval (e.g. 4h; empty = default).'))));
    buildValue = () => ({
      enabled: en.input.checked, keyexchange: ke.value, remote_addrs: parseList(rem.value), local_addrs: parseList(loc.value),
      crypto_proposal: props.get(), child: kids.get(), local: locAuth.get(), remote: remAuth.get(),
      dpd_delay: dpd.value.trim(), keyingtries: tries.value.trim(), fragmentation: frag.value, mobike: mob.value, unique: uniq.value, rekey_time: rekey.value.trim(),
    });
  } else if (kind === 'children') {
    const ifid = txt(existing?.if_id, '357', { type: 'number', min: 0 });
    const props = refPicker(existing?.crypto_proposal, propChoices(true), 'Add an ESP proposal…');
    const mode = sel(existing?.mode || 'tunnel', [['tunnel', 'tunnel (recommended)'], ['transport', 'transport'], ['pass', 'pass'], ['drop', 'drop']]);
    const hw = sel(existing?.hw_offload || '', [['', '(default)'], ['auto', 'auto (recommended)'], ['yes', 'yes'], ['no', 'no']]);
    const startA = sel(existing?.start_action || '', [['', '(default)'], ['start', 'start (recommended · auto-connect)'], ['trap', 'trap (connect on traffic)'], ['none', 'none']]);
    const dpdA = sel(existing?.dpd_action || '', [['', '(default)'], ['restart', 'restart (recommended · auto-recover)'], ['trap', 'trap'], ['clear', 'clear'], ['none', 'none']]);
    const closeA = sel(existing?.close_action || '', [['', '(default)'], ['start', 'start (recommended · stay up)'], ['trap', 'trap'], ['none', 'none']]);
    const lts = area(existing?.local_ts, '0.0.0.0/0');
    const rts = area(existing?.remote_ts, '0.0.0.0/0');
    const rekey = txt(existing?.rekey_time, '50m');
    const life = txt(existing?.life_time, '1h');
    fields.push(
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-4' }, row('XFRM if_id', ifid, 'Matches your xfrmN interface for route-based VPN / BGP.')),
        h('div', { className: 'col-4' }, row('Mode', mode, 'Use tunnel for site-to-site VPNs.')),
        h('div', { className: 'col-4' }, row('HW offload', hw, 'auto enables NIC crypto offload when available.'))),
      row('ESP crypto proposals (Phase 2)', props.node, 'Encryption and PFS DH group for data packets (include a DH group for PFS).'),
      row('Local traffic selectors (CIDRs)', lts, 'Local subnets sent through this tunnel (0.0.0.0/0 for route-based XFRM/BGP).'),
      row('Remote traffic selectors (CIDRs)', rts, 'Remote subnets reachable through this tunnel (0.0.0.0/0 for route-based XFRM/BGP).'),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-4' }, row('Start action', startA, 'Action when strongSwan starts.')),
        h('div', { className: 'col-4' }, row('DPD action', dpdA, 'Action when peer stops answering DPD.')),
        h('div', { className: 'col-4' }, row('Close action', closeA, 'Action if remote peer closes the SA.'))),
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-6' }, row('Rekey time', rekey, 'ESP key rotation interval (e.g. 50m; shorter than Lifetime).')),
        h('div', { className: 'col-6' }, row('Lifetime', life, 'Hard expiry if rekey fails (e.g. 1h; empty = default).'))));
    buildValue = () => ({
      if_id: ifid.value.trim(), crypto_proposal: props.get(), mode: mode.value, hw_offload: hw.value,
      start_action: startA.value, dpd_action: dpdA.value, close_action: closeA.value,
      local_ts: parseList(lts.value), remote_ts: parseList(rts.value), rekey_time: rekey.value.trim(), life_time: life.value.trim(),
    });
  } else if (kind === 'proposals') {
    const esp = chk(existing?.is_esp, 'ESP proposal (Phase 2 data tunnel)');
    const enc = algPicker(existing?.encryption_algorithm || 'aes256gcm16', ENC_ALGS, 'aes256gcm16');
    const dh = algPicker(existing ? existing.dh_group : 'ecp384', DH_GROUPS, 'ecp384');
    const prf = algPicker(existing ? existing.prf_algorithm : 'prfsha384', PRF_ALGS, 'prfsha384');
    const hash = algPicker(existing?.hash_algorithm ?? '', HASH_ALGS, 'sha384');
    const prfRow = row('PRF algorithm (Phase 1 IKE only)', prf.node, 'Pseudo-random function for IKE key derivation (not used by Phase 2 ESP).');
    const syncEsp = () => { prfRow.hidden = esp.input.checked; };
    esp.input.onchange = syncEsp;
    syncEsp();
    fields.push(
      esp.node,
      row('Encryption algorithm', enc.node, 'AEAD ciphers (AES-256-GCM-16 or ChaCha20-Poly1305) provide encryption + authentication together.'),
      row('DH / key exchange group (PFS)', dh.node, 'Set a strong group (e.g. ECP-384 or Curve25519) on both Phase 1 and Phase 2 for Perfect Forward Secrecy.'),
      prfRow,
      row('Integrity / hash algorithm', hash.node, 'Leave as (none) for AEAD ciphers like AES-GCM; only required for legacy CBC ciphers.'));
    buildValue = () => ({
      is_esp: esp.input.checked, encryption_algorithm: enc.get(), dh_group: dh.get(),
      prf_algorithm: esp.input.checked ? '' : prf.get(), hash_algorithm: hash.get(),
    });
  } else if (kind === 'auths') {
    const side = sel(existing?.kind || 'remote', [['local', 'local (this router)'], ['remote', 'remote (VPN peer)']]);
    if (!isNew) side.disabled = true;
    const auth = sel(existing?.auth || 'psk', [['psk', 'psk (pre-shared key)'], ['pubkey', 'pubkey (X.509 certificate · recommended for PKI)'], ['eap-mschapv2', 'eap-mschapv2']]);
    const id = txt(existing?.id, t('peer IP or FQDN'));
    const certs = area(existing?.certs, 'my-cert.pem');
    const cacerts = area(existing?.cacerts, 'ca-cert.pem');
    const certBox = h('div', { className: 'vstack gap-3' },
      row('Certificates (pubkey only)', certs, 'Filename(s) under /etc/swanctl/x509/.'),
      row('CA certificates (pubkey only)', cacerts, 'Filename(s) under /etc/swanctl/x509ca/.'));
    const syncAuth = () => { certBox.hidden = auth.value !== 'pubkey'; };
    auth.onchange = syncAuth;
    syncAuth();
    fields.push(
      h('div', { className: 'row g-2' },
        h('div', { className: 'col-5' }, row('Direction', side, 'Local = this router; remote = peer.')),
        h('div', { className: 'col-7' }, row('Auth method', auth, 'Must match the peer authentication method.'))),
      row('Identity (id)', id, 'IKE identity (peer public IP, FQDN, or DN). Leave empty on local to use the WAN IP.'),
      certBox);
    buildValue = () => ({ kind: side.value, auth: auth.value, id: id.value.trim(), certs: parseList(certs.value), cacerts: parseList(cacerts.value) });
  } else if (kind === 'secrets') {
    const tp = sel(existing?.type || 'ike', [['ike', 'ike (IKEv2 PSK · recommended)'], ['eap', 'eap']]);
    const ids = area(existing?.id, '203.0.113.10');
    const secIn = h('input', {
      type: 'password', className: 'form-control form-control-sm font-monospace', autocomplete: 'new-password',
      placeholder: existing?.secret_set ? t('Leave blank to keep existing pre-shared key') : t('Enter pre-shared key'),
      value: existing?.secret ?? '',
    });
    fields.push(
      row('Secret type', tp, 'Use ike for site-to-site pre-shared keys.'),
      row('Matching peer identities (one per line)', ids, 'Remote gateway IP(s) or IKE IDs that authenticate with this key.'),
      row('Pre-shared key (write-only)', secIn, 'Use at least 32 random characters. Stored secrets are never sent back to the browser.'));
    buildValue = () => ({ type: tp.value, id: parseList(ids.value), secret_set: Boolean(existing?.secret_set), secret: secIn.value.trim() });
  }

  const titles = {
    connections: isNew ? t('Add IPsec connection') : t('Edit IPsec connection {name}', { name: existing.name }),
    children: isNew ? t('Add IPsec child tunnel') : t('Edit IPsec child tunnel {name}', { name: existing.name }),
    proposals: isNew ? t('Add crypto proposal') : t('Edit crypto proposal {name}', { name: existing.name }),
    auths: isNew ? t('Add auth section') : t('Edit auth section {name}', { name: existing.name }),
    secrets: isNew ? t('Add pre-shared secret') : t('Edit secret {name}', { name: existing.name }),
  };

  const cancel = button('Cancel', 'x-lg', () => drawer.close(), 'btn-outline-secondary');
  const save = button(isNew ? 'Add to the changes' : 'Update the changes', 'check2', () => {
    const liveDraft = ctx.draft;
    const name = nameIn.value.trim();
    if (!NAME_RE.test(name)) { errEl.textContent = t('Section name must use letters, digits, and underscores (1–32 chars).'); errEl.hidden = false; return; }
    if (isNew && (liveDraft.connections[name] || liveDraft.children[name] || liveDraft.proposals[name] || liveDraft.auths[name] || liveDraft.secrets[name])) {
      errEl.textContent = t('A section with that name already exists in /etc/config/ipsec.');
      errEl.hidden = false;
      return;
    }
    const vals = buildValue();
    if (kind === 'secrets' && isNew && !vals.secret) { errEl.textContent = t('Enter a pre-shared key value.'); errEl.hidden = false; return; }
    liveDraft[kind][name] = { name, ...vals, _new: isNew ? true : Boolean(existing._new), _removed: false };
    drawer.close();
    ctx.touched();
    ctx.rerender();
  }, 'btn-primary');

  ui.activeKey = `${kind}:${existing?.name ?? ''}`;
  const drawer = openDrawer({
    title: titles[kind],
    subtitle: t('Queued in pending changes until you click "Save and apply" in the top bar.'),
    icon: icon('shield-lock', 20),
    body: h('div', { className: 'vstack gap-3' }, row('Section name', nameIn), ...fields, errEl),
    footer: [cancel, save],
    guard: true,
    onClose: () => {
      if (ui.drawer === drawer) {
        ui.drawer = null;
        ui.activeKey = null;
        ctx.rerender();
      }
    },
  });
  ui.drawer = drawer;
  ctx.rerender();
}

// One editable table of the configuration panel: a heading with an Add button, then a row per section (click or cogwheel
// edits, trash removes, Undo takes a removal back). `rowCells(item)` makes the cells after the name.
function sectionTable(ctx, kind, heading, addLabel, cols, rowCells) {
  const items = Object.values(ctx.draft[kind] ?? {}).sort((a, b) => a.name.localeCompare(b.name));
  return h('div', { className: 'vstack gap-2' },
    h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
      h('div', { className: 'subheader mb-0' }, t(heading)),
      ctx.canEdit ? button(addLabel, 'plus-lg', () => openSectionDrawer(ctx, kind, null), 'btn-outline-primary') : null),
    items.length
      ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter table-hover mb-0' },
        h('thead', {}, h('tr', {}, ...cols.map(c => h('th', {}, t(c))), ctx.canEdit ? h('th', { className: 'text-end' }, '') : null)),
        h('tbody', {}, items.map(item => {
          const openEdit = () => { if (!item._removed) openSectionDrawer(ctx, kind, item); };
          const removeOrUndo = e => {
            e.stopPropagation();
            if (item._removed) item._removed = false;
            else if (item._new) delete ctx.draft[kind][item.name];
            else item._removed = true;
            ctx.touched();
            ctx.rerender();
          };
          const rowCls = [
            item._removed ? 'opacity-50 text-decoration-line-through' : (item.enabled === false ? 'opacity-50' : ''),
            ui.activeKey === `${kind}:${item.name}` ? 'table-active' : '',
            ctx.canEdit && !item._removed ? 'cursor-pointer' : '',
          ].filter(Boolean).join(' ');
          return h('tr', {
            className: rowCls,
            ...(ctx.canEdit && !item._removed ? { tabIndex: 0, onclick: openEdit, onkeydown: onActivate(openEdit) } : {}),
          },
          h('td', { className: 'text-nowrap' }, mono(item.name), stateBadges(ctx.data, ctx.draft, kind, item.name)),
          ...rowCells(item),
          ctx.canEdit ? h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' },
            !item._removed ? button('', 'gear', e => { e.stopPropagation(); openEdit(); }, 'btn-icon btn-ghost-secondary', { title: t('Edit'), ariaLabel: t('Edit') }) : null,
            item._removed
              ? button(t('Undo'), 'arrow-counterclockwise', removeOrUndo)
              : button('', 'trash', removeOrUndo, 'btn-icon btn-ghost-danger', { title: t('Remove'), ariaLabel: t('Remove') }))) : null);
        }))))
      : h('div', { className: 'text-secondary small' }, t('None configured.')));
}

// Section names in monospace, separated by spaces.
const monoList = names => names.flatMap((name, i) => (i ? [' ', mono(name)] : [mono(name)]));

// The configuration card (only shown when the router has the config): connections, child tunnels, proposals, auth
// rounds, secrets and globals.
export function ipsecConfigPanel(data, rerender) {
  // A safety net: the page only offers this section when the config is available.
  if (!data.uciConfig?.available)
    return h('div', { className: 'card' }, cardHead({ iconName: 'gear', title: 'IPsec configuration', subtitle: '/etc/config/ipsec' }),
      h('div', { className: 'card-body text-secondary' }, t('/etc/config/ipsec is not available on this router.')));

  const canEdit = ipsecEditor.begin(data, rerender);
  const ctx = { data, get draft() { return ipsecEditor.state.draft; }, canEdit, inputs: {}, sync: () => {}, touched: () => {}, rerender };
  ctx.touched = ipsecEditor.touched(ctx);
  ctx.sync = () => { ipsecEditor.markErrors(ctx.inputs, canEdit); };

  const g = ctx.draft.globals;
  const gInput = (key, placeholder) => h('input', {
    className: 'form-control form-control-sm font-monospace',
    value: Array.isArray(g[key]) ? g[key].join(' ') : g[key],
    placeholder,
    disabled: !canEdit,
    spellcheck: false,
    oninput: e => { g[key] = Array.isArray(g[key]) ? parseList(e.target.value) : e.target.value; ctx.touched(); },
  });

  const body = h('div', { className: 'card-body vstack gap-4 ipsec-cfg-form' },
    ...ipsecEditor.notes(data),
    connectionViews(ctx, (kind, item) => openSectionDrawer(ctx, kind, item)),
    h('div', { className: 'subheader mb-0 pt-3 border-top' }, t('All configuration objects')),
    sectionTable(ctx, 'connections', 'Connections', 'Add connection', ['Name', 'Remote gateways', 'Proposals', 'Tunnels', 'State'], c => [
      h('td', { className: 'font-monospace small text-break' }, c.remote_addrs.join(', ') || muted('–')),
      h('td', { className: 'small' }, monoList(c.crypto_proposal)),
      h('td', { className: 'small' }, monoList(c.child)),
      h('td', {}, badge(c.enabled ? t('Enabled') : t('Disabled'), c.enabled ? 'success' : '')),
    ]),
    h('div', { className: 'pt-3 border-top' },
      sectionTable(ctx, 'children', 'Child tunnels (Phase 2)', 'Add tunnel', ['Name', 'if_id', 'Proposals', 'Local › Remote TS', 'Actions'], ch => [
        h('td', {}, ch.if_id ? mono(ch.if_id) : muted('–')),
        h('td', { className: 'small' }, ch.crypto_proposal.join(', ') || muted('–')),
        h('td', { className: 'font-monospace small text-break' }, `${ch.local_ts.join(', ') || '–'} › ${ch.remote_ts.join(', ') || '–'}`),
        h('td', { className: 'small text-secondary' }, [ch.start_action, ch.dpd_action, ch.rekey_time].filter(Boolean).join(' · ') || '–'),
      ])),
    h('div', { className: 'pt-3 border-top' },
      sectionTable(ctx, 'proposals', 'Crypto proposals', 'Add proposal', ['Name', 'Phase', 'Encryption', 'DH / PRF'], p => [
        h('td', {}, badge(p.is_esp ? 'ESP (P2)' : 'IKE (P1)', p.is_esp ? 'info' : '')),
        h('td', {}, mono(p.encryption_algorithm || '–')),
        h('td', { className: 'font-monospace small' }, [p.dh_group, p.prf_algorithm, p.hash_algorithm].filter(Boolean).join(' · ') || '–'),
      ])),
    h('div', { className: 'pt-3 border-top' },
      sectionTable(ctx, 'auths', 'Authentication rounds (local / remote)', 'Add auth', ['Name', 'Side', 'Method', 'Identity'], a => [
        h('td', {}, badge(a.kind, a.kind === 'local' ? 'info' : '')),
        h('td', {}, mono(a.auth)),
        h('td', { className: 'font-monospace small' }, a.id || muted('–')),
      ])),
    h('div', { className: 'pt-3 border-top' },
      sectionTable(ctx, 'secrets', 'Pre-shared secrets (write-only)', 'Add secret', ['Name', 'Type', 'Identities', 'Secret'], s => [
        h('td', {}, mono(s.type)),
        h('td', { className: 'font-monospace small text-break' }, s.id.join(', ') || muted('–')),
        h('td', {}, badge(s.secret ? t('New value queued') : s.secret_set ? t('Configured (hidden)') : t('Not set'), s.secret ? 'info' : s.secret_set ? 'success' : 'warning')),
      ])),
    h('div', { className: 'vstack gap-2 pt-3 border-top' },
      h('div', { className: 'subheader mb-0' }, t('Globals')),
      h('div', { className: 'row g-3' },
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Interfaces')), gInput('interface', 'wan')),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Firewall zones')), gInput('zone', 'vpn')),
        h('div', { className: 'col-md-4' }, h('label', { className: 'form-label' }, t('Listen interfaces')), gInput('listen', 'wan')))));

  ctx.sync();
  return h('div', { className: 'card' },
    cardHead({ iconName: 'gear', title: 'IPsec configuration', subtitle: mono('/etc/config/ipsec'), end: rollbackBadge(30) }),
    body);
}
