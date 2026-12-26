// The daemon status card: the one section of the page that is about strongSwan as a whole rather than the tunnels.

import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { badge, cardHead, datagrid } from '../../core/ui.js';
import { alg, levelBar } from './parts.js';

// Plugin name -> what it does, shown as a tooltip on the loaded-plugin badges.
const PLUGIN_ROLE = {
  charon: 'IKE daemon core', vici: 'management interface (swanctl)',
  'kernel-netlink': 'kernel IPsec (XFRM) interface', 'socket-default': 'UDP sockets',
  aes: 'AES cipher', gcm: 'AES-GCM AEAD', sha1: 'SHA-1', sha2: 'SHA-2 family', hmac: 'HMAC', xcbc: 'AES-XCBC',
  kdf: 'key derivation', openssl: 'OpenSSL crypto backend', gmp: 'big-number DH backend',
  random: 'random source', nonce: 'nonce generator',
};

// charon status: version, uptime, IKE SA counts, worker-thread usage and loaded plugins. When charon is
// not running the backend reports `running: false` and only a message is shown: an error when connections are
// configured (they should be up), a plain note when none are or the service is switched off.
export function daemonCard(daemon) {
  const head = (subtitle, tone = 'primary') => cardHead({ iconName: 'cpu', tone, title: 'strongSwan daemon', subtitle });
  if (!daemon.running) {
    return h('div', { className: 'card' },
      head(daemon.configured === false ? 'Not running, nothing to run' : 'Not running', daemon.configured === false ? 'secondary' : 'danger'),
      daemon.configured === false
        ? h('div', { className: 'card-body text-secondary' }, t('strongSwan is not running because /etc/config/ipsec has no connection to run, or the service is switched off there.'))
        : h('div', { className: 'card-body text-danger' }, t('charon is not running or its VICI socket is unreachable.')));
  }
  const w = daemon.workers;
  const active = Object.entries(w.active ?? {}).map(([k, v]) => `${k} ${v}`).join(' · ');

  return h('div', { className: 'card' },
    head(t('Running · version {version}', { version: daemon.version ?? '?' }), 'success'),
    h('div', { className: 'card-body vstack gap-4' },
      datagrid([
        ['Status', badge('running', 'success')],
        ['Version', `strongSwan ${daemon.version ?? '?'}`],
        ['Daemon uptime', `${daemon.uptime ?? '–'} (${t('since {time}', { time: daemon.since ?? '–' })})`],
        ['IKE SAs', t('{total} total · {half} half-open', { total: daemon.ike_sas.total, half: daemon.ike_sas.half_open })],
        ['Worker threads', h('div', {}, levelBar(w.total - w.idle, w.total, 'good', t('Worker threads in use')),
          h('div', { className: 'text-secondary small mt-1' }, t('{idle} idle of {total} · active: {active}', { idle: w.idle, total: w.total, active })))],
        ['Scheduled jobs', String(daemon.scheduled ?? '–')],
      ]),
      h('div', {}, h('div', { className: 'subheader mb-2' }, t('Loaded plugins')),
        h('div', { className: 'badge-list' }, daemon.plugins.map(p => alg(p, 'info', PLUGIN_ROLE[p] ? t(PLUGIN_ROLE[p]) : ''))))));
}
