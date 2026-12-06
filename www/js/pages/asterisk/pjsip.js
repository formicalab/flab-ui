// SIP, from `flab.asterisk pjsip`, as the cards of the Overview sections: the outbound registrations, the signalling diagram, the endpoints (with a side panel for one), the AORs,
// the contacts and the transports.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { ubus } from '../../core/ubus.js';
import { alert, badge, emptyState, linkButton, mono, muted, spinner, button, trend } from '../../core/ui.js';
import { openDrawer } from '../../core/drawer.js';
import { t, tn } from '../../core/i18n.js';
import { CONTACT_TEXT, ENDPOINT_GROUPS, ROLE_TEXT, allContacts, contactKind, countdown, endpointKind, endpointNotes, fmtRtt, matchesEndpoint, registrationKind } from './pjsipmodel.js';
import { acard, block, chip, chips, dataTable, dot, facts, wire } from './parts.js';
import { go, rtt, state, visit } from './state.js';
import { openTool, toolboxAvailable } from '../index.js';

// One card per outbound registration.
export function registrationCards(p) {
  if (!p.registrations.length) return emptyState('No outbound registration is configured: Asterisk does not register with a provider.');
  return h('div', { className: 'row row-cards' }, p.registrations.map(r => {
    const set = r.settings ?? {};
    const detail = [['Client URI', set.client_uri], ['Server URI', set.server_uri], ['Linked endpoint', r.endpoint], ['Expiration', set.expiration && `${set.expiration} s`], ['Retry interval', set.retry_interval && `${set.retry_interval} s`],
      ['After a fatal error', set.fatal_retry_interval && `${set.fatal_retry_interval} s`], ['After a 403', set.forbidden_retry_interval && `${set.forbidden_retry_interval} s`], ['Max retries', set.max_retries],
      ['Outbound proxy', set.outbound_proxy], ['Authentication', r.auth]].filter(([, v]) => v);
    const ep = p.endpoints.find(e => e.name === r.endpoint);
    return h('div', { className: 'col-md-6 col-xl-4' }, h('div', { className: 'card ast-reg h-100' },
      h('div', { className: `card-status-top ${r.status === 'Registered' ? 'bg-success' : 'bg-danger'}` }),
      h('div', { className: 'card-body' },
        h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mb-1' }, icon('telephone'), h('h3', { className: 'card-title mb-0 text-break' }, r.name), badge(r.status, registrationKind(r.status)),
          ep ? h('span', { className: 'ms-auto' }, button(h('span', {}, r.endpoint), 'arrow-right', () => openEndpointDrawer(ep), 'btn-outline-secondary', { title: 'Open the endpoint of this registration' })) : null),
        h('div', { className: 'text-secondary mb-3' }, r.expires != null ? t('Renews {when}', { when: countdown(r.expires) }) : (r.status === 'Registered' ? '' : t('Not registered: Asterisk keeps retrying by the intervals below.'))),
        facts(detail.map(([k, v]) => [k, mono(String(v))]), '10rem'))));
  }));
}

// Phones on the left, Asterisk with its transports in the middle, trunks on the right.
export function flowDiagram(p) {
  const phones = p.endpoints.filter(e => e.role !== 'trunk'), trunks = p.endpoints.filter(e => e.role === 'trunk');
  const node = e => {
    const reg = p.registrations.find(r => r.name === e.registration);
    return h('button', { type: 'button', className: 'ast-node btn btn-outline-secondary w-100 d-flex flex-wrap align-items-center gap-2 text-start', onclick: () => openEndpointDrawer(e), title: `${e.name}: ${t(e.state)}` },
      dot(endpointKind(e), e.state), h('span', { className: 'fw-semibold me-auto text-break' }, e.name),
      e.registration ? badge(reg?.status ?? '', registrationKind(reg?.status)) : null,
      e.channels ? badge(tn('{n} call', '{n} calls', e.channels), 'info') : null);
  };
  const side = (title, list, empty) => h('div', { className: 'col-12 col-lg' }, h('div', { className: 'vstack gap-2' }, h('div', { className: 'subheader' }, title), list.length ? list.map(node) : muted(empty)));
  const center = h('div', { className: 'col-12 col-lg-3' }, h('div', { className: 'card card-sm' }, h('div', { className: 'card-body text-center' },
    h('div', { className: 'text-primary' }, icon('telephone', 28)), h('div', { className: 'fw-semibold mb-2' }, 'Asterisk'),
    chips(p.transports.map(tr => chip(`${tr.type.toUpperCase()} ${tr.bind}`, 'info', t('Transport {name}', { name: tr.name }))), 'justify-content-center'))));
  const line = () => h('div', { className: 'col-6 col-lg-2 mx-auto' }, wire(p.endpoints.some(e => e.channels > 0) ? 'live' : ''));
  return acard('diagram-3', 'Signalling', h('div', { className: 'card-body' }, h('div', { className: 'row g-3 align-items-center' },
    side(t('Phones and other endpoints'), phones, 'none'), line(), center, line(), side(t('Trunks'), trunks, 'none'))),
  { subtitle: 'Phones on the left, Asterisk with its transports in the middle, trunks on the right' });
}

// Codec chips.
const codecChips = list => (list ?? []).length ? chips(list.map(c => chip(h('span', {}, c), 'info'))) : muted('default');

// The endpoints table; a row opens the side panel.
export function endpointsCard(p) {
  const shown = p.endpoints.filter(e => matchesEndpoint(e, state.q, state.role));
  const rows = shown.map(e => {
    const reachable = e.contacts.filter(c => c.status === 'Avail').length;
    return h('tr', { className: 'ast-row cursor-pointer', tabIndex: 0, onclick: () => openEndpointDrawer(e), onkeydown: onActivate(() => openEndpointDrawer(e)) },
      h('td', {}, h('div', { className: 'fw-semibold' }, e.name), h('div', { className: 'text-secondary small' }, t(ROLE_TEXT[e.role] ?? e.role), e.callerid && e.callerid !== '<unknown>' ? ` · ${e.callerid}` : '')),
      h('td', {}, badge(e.state, endpointKind(e))),
      h('td', {}, e.channels ? (e.max_channels != null ? t('{n} of {max}', { n: e.channels, max: e.max_channels }) : String(e.channels)) : muted('–')),
      h('td', {}, e.context ? linkButton(h('span', {}, e.context), ev => { ev.stopPropagation(); visit(() => go('dialplan', { ctx: e.context, ext: null })); }, { title: t('Show this context in the dialplan') }, 'font-monospace') : muted('–')),
      h('td', {}, codecChips(e.codecs)),
      h('td', {}, e.contacts.length ? t('{ok} of {total} reachable', { ok: reachable, total: e.contacts.length }) : (e.role === 'phone' ? muted('none registered') : muted('–'))),
      h('td', {}, e.identifies.length ? chips(e.identifies.flatMap(i => i.matches).map(m => chip(h('span', {}, m), '', 'Calls from this address are matched to the endpoint'))) : muted('by user name')));
  });
  return acard('person', 'Endpoints',
    dataTable(['Endpoint', 'State', 'Calls', 'Context', 'Codecs', 'Contacts', 'Identified by'],
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 7, className: 'text-secondary' }, t(p.endpoints.length ? 'No endpoint matches the filter.' : 'No endpoint is configured.')))), 'table-hover'),
  { subtitle: `${shown.length !== p.endpoints.length ? t('{shown} of {total}', { shown: shown.length, total: p.endpoints.length }) : String(shown.length)} · ${t('an endpoint is one phone or trunk (who it is and how it behaves); a row opens it')}` });
}

// All contacts with their round-trip time and its recent history.
export function contactsCard(p) {
  const list = allContacts(p);
  if (!list.length) return emptyState('No endpoint has a contact: no phone is registered and no trunk has a fixed address.');
  const rows = list.map(c => h('tr', {},
    h('td', {}, mono(c.endpoint)), h('td', {}, mono(c.uri)), h('td', {}, badge(CONTACT_TEXT[c.status] ?? c.status, contactKind(c.status))),
    h('td', { className: 'text-nowrap' }, fmtRtt(c.rtt)),
    h('td', { style: 'width: 9rem' }, trend(rtt.get(`${c.endpoint}|${c.hash}`) ?? [], { min: 0, label: t('Round trip of {name}', { name: c.endpoint }), height: '1.5rem' })),
    h('td', {}, mono(c.hash))));
  return acard('activity', 'Contacts', dataTable(['Endpoint', 'Contact', 'Status', 'Round trip', 'History', 'Hash'], h('tbody', {}, rows)), { subtitle: `${tn('{n} contact', '{n} contacts', list.length)} · ${t('a contact is one real address (URI) of an endpoint behind its AOR: where a call is sent, and whether it answers')}` });
}

// The AORs (addresses of record): where each endpoint can be reached, how many contacts may register there and which are there now. A row opens the endpoint.
export function aorsCard(p) {
  const rows = p.endpoints.flatMap(e => e.aors.map(a => {
    const mine = e.contacts.filter(c => c.aor === a.name);
    const reachable = mine.filter(c => c.status === 'Avail').length;
    return h('tr', { className: 'ast-row cursor-pointer', tabIndex: 0, onclick: () => openEndpointDrawer(e), onkeydown: onActivate(() => openEndpointDrawer(e)) },
      h('td', {}, mono(a.name)),
      h('td', {}, e.name),
      h('td', {}, a.max_contacts ? String(a.max_contacts) : h('span', { className: 'text-secondary', title: t('max_contacts is 0: nothing can register here; a contact can only be set with the contact option of the AOR') }, t('no registration'))),
      h('td', {}, mine.length ? t('{ok} of {total} reachable', { ok: reachable, total: mine.length }) : muted('none')),
      h('td', { className: 'text-break' }, mine.length ? h('div', { className: 'vstack' }, mine.map(c => mono(c.uri))) : muted('–')));
  }));
  return acard('pin-angle-fill', 'AORs (address records)', rows.length ? dataTable(['AOR', 'Endpoint', 'May register', 'Contacts', 'Where'], h('tbody', {}, rows), 'table-hover') : emptyState('No endpoint has an AOR.'),
    { subtitle: `${tn('{n} AOR', '{n} AORs', rows.length)} · ${t('an AOR is where an endpoint is looked up: it holds the contacts that may register or are fixed for it; a row opens the endpoint')}` });
}

// The transports: what Asterisk listens on and what it announces.
export function transportsCard(p) {
  if (!p.transports.length) return null;
  const rows = p.transports.map(tr => {
    const s = tr.settings ?? {};
    const nets = [].concat(s.local_net ?? []).filter(Boolean);
    const announced = [s.external_signaling_address && t('signalling {addr}', { addr: s.external_signaling_address }), s.external_media_address && t('media {addr}', { addr: s.external_media_address })].filter(Boolean);
    return h('tr', {}, h('td', {}, mono(tr.name)), h('td', {}, tr.type.toUpperCase()), h('td', {}, mono(tr.bind)),
      h('td', {}, announced.length ? h('div', { className: 'vstack' }, announced.map(a => h('span', { className: 'text-nowrap' }, a))) : muted('as bound')),
      h('td', {}, nets.length ? chips(nets.map(n => chip(h('span', {}, n), '', 'Local network: addresses here are not translated'))) : muted('–')));
  });
  return acard('broadcast', 'Transports', dataTable(['Transport', 'Type', 'Listens on', 'Announced as', 'Local networks'], h('tbody', {}, rows)), { subtitle: 'What Asterisk listens on and what it announces' });
}

// Why nothing can be shown about SIP, as a node, or null when PJSIP answers.
export function pjsipDown(p) {
  if (p.available) return null;
  return emptyState(p.reason === 'module' ? 'The PJSIP channel driver (chan_pjsip) is not loaded, so there is nothing to show about SIP. Install asterisk-pjsip.' : 'Asterisk is not running or does not answer, so its SIP state cannot be read.');
}

// The note over the endpoints when the page read only the first ones in detail.
export const endpointsNote = p => p.truncated ? alert('info', 'info-circle', null, 'There are more endpoints than the page reads in detail; the later ones show no codec or context.') : null;

// The side panel of one endpoint: what it is, how to reach it, its settings by group, and every parameter on demand.
export function openEndpointDrawer(e) {
  const notes = endpointNotes(e);
  const settings = e.settings ?? {};
  const groups = ENDPOINT_GROUPS.map(([title, keys]) => {
    const rows = keys.map(([label, key]) => settings[key] ? [label, key === 'allow' ? codecChips(e.codecs) : mono(String(settings[key]))] : null).filter(Boolean);
    return rows.length ? block(title, facts(rows, '9rem')) : null;
  });
  const all = h('div', {});
  const showAll = button('Show every parameter Asterisk reports', 'list-ul', async () => {
    showAll.disabled = true;
    all.replaceChildren(h('div', { className: 'text-secondary mt-3' }, spinner('Loading the parameters')));
    try {
      const r = await ubus('flab.asterisk', 'endpoint', { name: e.name });
      const filled = (r.params ?? []).filter(x => x.value !== '');
      all.replaceChildren(h('div', { className: 'table-responsive mt-3' }, h('table', { className: 'table table-sm table-vcenter ast-table' }, h('tbody', {}, filled.map(x => h('tr', {}, h('td', { className: 'font-monospace' }, x.name), h('td', { className: 'font-monospace text-break' }, x.value)))))),
        h('div', { className: 'text-secondary' }, tn('{n} parameter is empty and not shown.', '{n} parameters are empty and not shown.', (r.params ?? []).length - filled.length)));
      showAll.remove();
    } catch (err) {
      all.replaceChildren(h('span', { className: 'text-danger' }, t('Could not read the parameters: {err}', { err: err.message })));
      showAll.disabled = false;
    }
  }, 'btn-outline-secondary');
  const params = block('Parameters', showAll, all);
  const body = h('div', {},
    chips([badge(ROLE_TEXT[e.role] ?? e.role, ''), badge(e.state, endpointKind(e)),
      e.channels ? badge(tn('{n} call', '{n} calls', e.channels), 'info') : null, e.registration ? badge(t('registration {name}', { name: e.registration }), 'info') : null].filter(Boolean), 'mb-3'),
    notes.length ? h('div', { className: 'vstack gap-2 mb-4' }, notes.map(n => alert(n.level === 'warn' ? 'warning' : 'info', n.level === 'warn' ? 'exclamation-triangle' : 'info-circle', null, n.text))) : null,
    ...groups,
    e.auths.length ? block('Credentials', facts(e.auths.map(a => [a.dir === 'in' ? 'Accepts' : 'Presents', mono(`${a.id} · ${t('user {u}', { u: a.username })}`)]), '9rem')) : null,
    e.contacts.length ? block('Contacts', facts(e.contacts.map(c => [c.status === 'Avail' ? 'Reachable' : (CONTACT_TEXT[c.status] ?? c.status), h('span', {}, mono(c.uri), ' ', muted(fmtRtt(c.rtt)))]), '16rem')) : null,
    e.identifies.length ? block('Identified by address', facts(e.identifies.map(i => [i.name, mono(i.matches.join(', '))]), '16rem')) : null,
    params);
  const peerHost = toolboxAvailable() ? endpointTarget(e) : null;
  const drawer = openDrawer({
    title: e.name, subtitle: `${t(ROLE_TEXT[e.role] ?? 'Endpoint')}${e.context ? ` · ${t('context {ctx}', { ctx: e.context })}` : ''}`, icon: icon('telephone'), body,
    footer: [
      e.context ? button('Show its context in the dialplan', 'diagram-3', () => { drawer.close(); visit(() => go('dialplan', { ctx: e.context, ext: null })); }, 'btn-outline-primary') : null,
      peerHost ? button('Ping', 'activity', () => { drawer.close(); openTool('ping', peerHost); }, 'btn-outline-secondary', { title: t('Ping {host} in the Toolbox', { host: peerHost }) }) : null,
      peerHost ? button('Traceroute', 'signpost-split', () => { drawer.close(); openTool('traceroute', peerHost); }, 'btn-outline-secondary', { title: t('Trace the route to {host} in the Toolbox', { host: peerHost }) }) : null,
    ],
  });
}

// Concrete non-loopback host or IP from a PJSIP endpoint's contact URIs or identify matches, or null.
function endpointTarget(e) {
  for (const c of e.contacts ?? []) {
    const m = /^sips?:(?:[^@;?>]+@)?(\[[0-9a-fA-F:]+\]|[A-Za-z0-9_.-]+)(?::\d+)?/.exec(c.uri ?? '');
    if (m) {
      const host = m[1].replace(/^\[|\]$/g, '');
      if (host && host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') return host;
    }
  }
  for (const id of e.identifies ?? []) {
    for (const raw of id.matches ?? []) {
      const s = String(raw).trim();
      const m = /^([^/]+)(?:\/(32|128))?$/.exec(s);
      if (m && (!s.includes('/') || m[2])) {
        const host = m[1];
        if (host && host !== '127.0.0.1' && host !== '::1') return host;
      }
    }
  }
  return null;
}
