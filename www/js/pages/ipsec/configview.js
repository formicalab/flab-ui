// The configuration, one connection at a time: what /etc/config/ipsec says across its connection, child, proposal, auth
// and secret sections, with the references resolved and shared objects marked. Editing opens the same panels as the
// tables below (editor.js).
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, button, mono, muted } from '../../core/ui.js';

// The sections of a draft map that are not marked for removal.
const live = map => Object.values(map ?? {}).filter(x => !x._removed);

// The secrets that fit a connection's identities: one with no identity fits any.
function secretsFor(draft, conn) {
  const ids = [...(conn.remote_addrs ?? []), ...[...(conn.local ?? []), ...(conn.remote ?? [])].map(n => draft.auths?.[n]?.id)].filter(Boolean);
  return live(draft.secrets).filter(s => !s.id?.length || s.id.some(x => ids.includes(x)));
}

// How many connections (or children) name `name` in their `field`.
const usedBy = (draft, field, name) => live(draft.connections).filter(c => c[field]?.includes(name)).length
  + (field === 'crypto_proposal' ? live(draft.children).filter(c => c.crypto_proposal?.includes(name)).length : 0);

// One card per connection of the draft, sorted by name, or null when there is none. `edit(kind, section)` opens a section's panel (`kind` is
// 'connections', 'children', 'proposals', 'auths' or 'secrets'); the buttons for it show only with `ctx.canEdit`.
export function connectionViews(ctx, edit) {
  const draft = ctx.draft;
  const conns = live(draft.connections).sort((a, b) => a.name.localeCompare(b.name));
  if (!conns.length) return null;
  const editButton = (kind, item) => (ctx.canEdit
    ? button('', 'gear', () => edit(kind, item), 'btn-icon btn-ghost-secondary', { title: t('Edit {name}', { name: item.name }), ariaLabel: t('Edit {name}', { name: item.name }) })
    : null);
  const shared = n => (n > 1 ? badge(t('shared by {n}', { n }), 'info') : null);
  const missing = name => badge(t('{name} is not defined', { name }), 'danger');
  const proposal = name => {
    const p = draft.proposals?.[name];
    if (!p || p._removed) return missing(name);
    return h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, mono(name),
      h('span', { className: 'small text-secondary font-monospace' }, [p.encryption_algorithm, p.dh_group, p.prf_algorithm, p.hash_algorithm].filter(Boolean).join(' · ')),
      shared(usedBy(draft, 'crypto_proposal', name)), editButton('proposals', p));
  };
  const auth = name => {
    const a = draft.auths?.[name];
    if (!a || a._removed) return missing(name);
    return h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, mono(a.auth), a.id ? h('span', { className: 'small text-secondary' }, t('as {id}', { id: a.id })) : null, editButton('auths', a));
  };
  const child = name => {
    const c = draft.children?.[name];
    if (!c || c._removed) return h('div', {}, missing(name));
    return h('div', { className: 'border rounded p-2 vstack gap-1 bg-surface-secondary' },
      h('div', { className: 'd-flex flex-wrap align-items-center gap-2' }, h('b', {}, c.name), c.if_id ? h('span', { className: 'small text-secondary' }, `if_id ${c.if_id}`) : null, editButton('children', c)),
      h('div', { className: 'small font-monospace text-break' }, `${c.local_ts.join(', ') || '*'} ⇄ ${c.remote_ts.join(', ') || '*'}`),
      h('div', { className: 'small text-secondary' }, [c.start_action && t('start: {action}', { action: c.start_action }), c.dpd_action && t('DPD: {action}', { action: c.dpd_action }), c.close_action && t('close: {action}', { action: c.close_action }), c.rekey_time && t('rekey {time}', { time: c.rekey_time })].filter(Boolean).join(' · ')),
      c.crypto_proposal.map(proposal));
  };
  const secret = conn => {
    const psk = [...conn.local, ...conn.remote].some(n => draft.auths?.[n]?.auth === 'psk');
    if (!psk) return null;
    const list = secretsFor(draft, conn);
    if (!list.length) return badge(t('No secret matches this connection'), 'danger');
    return h('div', { className: 'vstack gap-1' }, list.map(s => h('div', { className: 'd-flex flex-wrap align-items-center gap-2' },
      mono(s.name), badge(s.secret ? t('New value queued') : s.secret_set ? t('Configured (hidden)') : t('Not set'), s.secret ? 'info' : s.secret_set ? 'success' : 'warning'),
      shared(conns.filter(c => secretsFor(draft, c).includes(s)).length), editButton('secrets', s))));
  };
  const field = (label, content) => content == null ? null : h('div', { className: 'datagrid-item' }, h('div', { className: 'datagrid-title' }, t(label)), h('div', { className: 'datagrid-content vstack gap-1' }, content));
  return h('div', { className: 'vstack gap-3 ipsec-by-conn' },
    h('div', { className: 'subheader mb-0' }, t('By connection')),
    h('div', { className: 'row g-3' }, conns.map(conn => h('div', { className: 'col-xxl-6' }, h('div', { className: `card h-100 ipsec-cfg-conn${conn.enabled ? '' : ' opacity-50'}` },
      h('div', { className: 'card-header py-2' },
        h('div', { className: 'card-title d-flex align-items-center gap-2 mb-0' }, conn.name, badge(conn.enabled ? t('Enabled') : t('Disabled'), conn.enabled ? 'success' : ''), badge(conn.keyexchange || 'ikev2', 'info')),
        h('div', { className: 'card-actions' }, editButton('connections', conn))),
      h('div', { className: 'card-body' }, h('div', { className: 'datagrid' },
        field('Remote gateway', mono(conn.remote_addrs.join(', ') || '–')),
        field('Phase 1 proposals', conn.crypto_proposal.length ? conn.crypto_proposal.map(proposal) : muted(t('default'))),
        field('This router authenticates with', conn.local.length ? conn.local.map(auth) : null),
        field('The peer must prove', conn.remote.length ? conn.remote.map(auth) : null),
        field('Pre-shared key', secret(conn)),
        field('Timers', h('span', { className: 'small' }, [conn.dpd_delay && t('DPD {time}', { time: conn.dpd_delay }), conn.rekey_time && t('rekey {time}', { time: conn.rekey_time })].filter(Boolean).join(' · ') || t('default')))),
        h('div', { className: 'vstack gap-2 mt-3' }, h('div', { className: 'datagrid-title' }, t('Tunnels')), conn.child.length ? conn.child.map(child) : muted(t('none')))))))));
}
