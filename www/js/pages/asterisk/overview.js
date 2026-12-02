// Overview tab: is the daemon up, the key counts (the stat cards, which every tab starts with), what needs attention, and the parts of the PBX at a glance as Tabler's settings layout: the
// daemon with its modules, the registrations and endpoints, the calls (in progress, and the recent ones) and the recent warnings and errors of the log.
import { h } from '../../core/dom.js';
import { badge, emptyState, healthBanner, muted, mono, statCard, statCards, table } from '../../core/ui.js';
import { fmtSpan } from '../../core/format.js';
import { aorsCard, contactsCard, flowDiagram, registrationCards, endpointsCard, endpointsNote, pjsipDown, transportsCard } from './pjsip.js';
import { acard, chip, chips, facts, sectioned } from './parts.js';
import { activeNodes } from './activecalls.js';
import { historyView } from './calls.js';
import { reload } from './state.js';

// What the commonly seen modules are for, as a tooltip on the module chips; anything else shows its own description.
const MODULE_GROUPS = [
  [/^chan_/, 'channel driver'], [/^res_pjsip/, 'PJSIP'], [/^pbx_/, 'dialplan engine'], [/^app_/, 'dialplan application'],
  [/^func_/, 'dialplan function'], [/^codec_/, 'codec'], [/^format_/, 'file format'], [/^bridge_/, 'bridging'], [/^res_/, 'resource'],
];

// Chip kind for a module group, to tell the families apart at a glance.
const moduleKind = name => /^(chan_|pbx_)/.test(name) ? 'success' : /^res_pjsip/.test(name) ? 'info' : /^(app_|func_)/.test(name) ? 'warning' : '';

// The state of the daemon as a badge.
function stateBadge(s) {
  if (s.state === 'running') return badge('running', 'success');
  if (s.state === 'unreachable') return badge('not answering', 'warning');
  if (s.state === 'disabled') return badge('disabled', '');
  if (s.state === 'not_installed') return badge('not installed', '');
  return badge('stopped', 'danger');
}

// "4d 20h" style uptime with the start date.
function uptimeText(s) {
  if (s.uptime == null) return '–';
  return `${fmtSpan(s.uptime)} (since ${new Date(s.started * 1000).toLocaleString()})`;
}

// The stat cards every tab starts with (the Dialplan and Configuration files tabs add them in index.js).
export function summaryTiles(s) {
  if (s.state === 'not_installed') return null;
  if (s.state !== 'running') {
    return statCards(statCard('Asterisk', { stopped: 'Stopped', disabled: 'Disabled', unreachable: 'Not answering' }[s.state] ?? '–',
      s.state === 'disabled' ? 'enabled is 0 in /etc/config/asterisk' : s.state === 'unreachable' ? 'process alive, no control socket' : 'not running',
      { iconName: 'cpu', tone: s.state === 'disabled' ? 'secondary' : 'danger', valueClass: s.state === 'disabled' ? '' : 'text-danger' }));
  }
  const sum = s.summary;
  const regOk = sum.registrations === 0 || sum.registered === sum.registrations;
  const epDown = sum.endpoints - sum.available;
  return statCards(
    statCard('Asterisk', `${s.version ?? '?'}`, `up ${fmtSpan(s.uptime)}`, { iconName: 'cpu', tone: 'success', valueClass: 'text-success' }),
    statCard('Registrations', sum.registrations ? `${sum.registered} / ${sum.registrations}` : '–', sum.registrations ? (regOk ? 'all registered' : `${sum.registrations - sum.registered} not registered`) : 'none configured',
      { iconName: 'telephone', tone: sum.registrations ? (regOk ? 'success' : 'danger') : 'secondary', valueClass: sum.registrations ? (regOk ? 'text-success' : 'text-danger') : '' }),
    statCard('Endpoints', `${sum.available} / ${sum.endpoints}`, epDown ? `${epDown} unavailable` : 'all available', { iconName: 'person', tone: epDown ? 'warning' : 'primary', valueClass: epDown ? 'text-warning' : '' }),
    statCard('Calls', String(s.calls.active ?? 0), `${s.calls.processed ?? 0} since start`, { iconName: 'activity' }));
}

// The daemon card: status, version, process, what is exposed, logging and directories.
function daemonCard(s) {
  if (s.state === 'not_installed') return emptyState('Asterisk is not installed on this router. Install the asterisk packages (asterisk, asterisk-pjsip and the modules you need) to use this page.');
  if (s.state !== 'running') {
    const text = s.state === 'disabled' ? 'Asterisk is not running because it is disabled: /etc/config/asterisk has option enabled 0.'
      : s.state === 'unreachable' ? 'The Asterisk process is alive, but its control socket does not answer.'
        : 'Asterisk is not running. The service is enabled, so it should be: check the system log.';
    return acard('cpu', 'Asterisk daemon', h('div', { className: `card-body ${s.state === 'stopped' ? 'text-danger' : 'text-secondary'}` }, text), { end: stateBadge(s) });
  }
  const exposed = (on, name) => on ? badge(`${name} enabled`, 'warning') : badge(`${name} off`, '');
  const settings = s.settings, dir = s.directories;
  return acard('cpu', 'Asterisk daemon', h('div', { className: 'card-body' }, h('div', { className: 'row g-4' },
    h('div', { className: 'col-lg-6' }, facts([
      ['Status', stateBadge(s)],
      ['Version', `Asterisk ${s.version ?? '?'}${s.pjproject ? ` · PJPROJECT ${s.pjproject}` : ''}`],
      ['Uptime', uptimeText(s)],
      ['Last reload', s.reloaded ? `${fmtSpan(s.now - s.reloaded)} ago` : '–'],
      ['Process', s.pid ? h('span', {}, mono(String(s.pid)), ` · ${(s.rss_kb / 1024).toFixed(1)} MiB resident`) : '–'],
      ['Calls', `${s.calls.active ?? 0} active · ${s.calls.processed ?? 0} processed since start`],
      ['Call limit', settings.max_calls == null ? 'not set' : String(settings.max_calls)],
      ['Open file limit', settings.max_open_files == null ? '–' : String(settings.max_open_files)],
      ['Entity ID', settings.entity_id ? mono(settings.entity_id) : '–'],
    ], '10rem')),
    h('div', { className: 'col-lg-6' }, facts([
      ['Management', chips([exposed(s.subsystems.ami, 'AMI'), exposed(s.subsystems.ami_http, 'AMI over HTTP'), exposed(s.subsystems.realtime, 'Realtime')])],
      ['Call records (CDR)', s.cdr.enabled ? badge(s.cdr.backends.length ? `${s.cdr.backends.length} backend${s.cdr.backends.length > 1 ? 's' : ''}` : 'no backend: nothing is stored', s.cdr.backends.length ? 'success' : '') : badge('off', '')],
      ['Logging', s.logger.length ? h('div', {}, s.logger.map(l => h('div', {}, mono(l.channel), ' ', muted(`${l.type} · ${l.status === 'Enabled' ? l.levels.join(' ').toLowerCase() : 'disabled'}`)))) : muted('no channel')],
      ['Configuration', mono(dir.config ?? '–')],
      ['Run directory', mono(dir.run ?? '–')],
      ['Log directory', mono(dir.log ?? '–')],
      ['Spool directory', mono(dir.spool ?? '–')],
    ], '10rem')))), { end: stateBadge(s) });
}

// The loaded modules, as chips colored by family.
function modulesCard(s) {
  return acard('list-ul', 'Loaded modules', h('div', { className: 'card-body' },
    chips(s.modules.map(m => chip(m.name.replace(/\.so$/, ''), moduleKind(m.name), `${m.desc}${m.use ? ` · in use ${m.use}×` : ''} · ${MODULE_GROUPS.find(([re]) => re.test(m.name))?.[1] ?? 'module'}`)))),
  { subtitle: `${s.modules.length} modules` });
}

// The recent warnings and errors from /var/log/asterisk/messages.log.
function problemsCard(s) {
  const p = s.problems;
  if (!p.available) return acard('journal-text', 'Recent warnings and errors', h('div', { className: 'card-body text-secondary' }, 'Asterisk writes no messages.log, so there is nothing to show. Enable a "messages" file channel in logger.conf to see warnings and errors here.'));
  const levelKind = { error: 'danger', fatal: 'danger', warning: 'warning', notice: 'info' };
  const rows = [...p.entries].reverse().map(e => [muted(e.time), badge(e.level, e.benign ? '' : levelKind[e.level] ?? ''), mono(e.source),
    h('span', { className: 'text-break', title: e.benign ?? '' }, e.text, e.benign ? [' ', badge('harmless', 'info')] : null)]);
  return acard('journal-text', 'Recent warnings and errors',
    rows.length ? h('div', { className: 'ast-log overflow-auto', style: 'max-height: 36rem' }, table(['Time', 'Level', 'Source', 'Message'], rows)) : h('div', { className: 'card-body text-secondary' }, 'The log holds no warning or error.'),
    { subtitle: p.available ? `${p.entries.length} entr${p.entries.length === 1 ? 'y' : 'ies'}, newest first` : null });
}

// The sections that need more than the status, and what each reads (see index.js): the page reads that data only while the section is on show.
export const CALL_SECTIONS = ['live', 'history'];
export const SIP_SECTIONS = ['transports', 'registrations', 'signalling', 'endpoints', 'aors', 'contacts'];

// The Overview tab's nodes for a reply of `flab.asterisk status` and, for the section on show, the data it needs: `extra` is { section, c, pjsip, active }
// (`calls`, `pjsip` and `active` for the calls, `pjsip` for the SIP sections).
export function overviewView(s, extra = {}) {
  if (s.state === 'not_installed') return [daemonCard(s)];
  const running = s.state === 'running';
  const sum = s.summary;
  const sip = running && s.pjsip_loaded;
  const items = [
    { id: 'daemon', title: 'Asterisk daemon', iconName: 'cpu', blurb: running ? `Asterisk ${s.version ?? '?'} · ${s.modules.length} modules` : 'not running', group: 'PBX' },
    ...(sip ? [
      { id: 'transports', title: 'Transports', iconName: 'broadcast', blurb: 'What Asterisk listens on', group: 'Network' },
      { id: 'registrations', title: 'Registrations', iconName: 'telephone', blurb: sum.registrations ? `${sum.registered} of ${sum.registrations} registered` : 'none configured', group: 'SIP' },
      { id: 'signalling', title: 'Signalling', iconName: 'diagram-3', blurb: 'Phones, Asterisk and trunks', group: 'SIP' },
      { id: 'endpoints', title: 'Endpoints', iconName: 'person', blurb: `Phones and trunks · ${sum.available} of ${sum.endpoints} available`, group: 'SIP' },
      { id: 'aors', title: 'AORs (address records)', iconName: 'pin-angle-fill', blurb: 'Where each endpoint is looked up', group: 'SIP' },
      { id: 'contacts', title: 'Contacts', iconName: 'activity', blurb: 'The addresses behind an AOR, now', group: 'SIP' },
    ] : []),
    { id: 'live', title: 'Calls in progress', iconName: 'telephone', blurb: running ? (s.calls.active ? `${s.calls.active} now` : 'none now') : 'not available', group: 'Calls' },
    { id: 'history', title: 'Recent calls', iconName: 'clock-history', blurb: s.cdr?.backends?.length ? 'from the call records' : 'no call history', group: 'Calls' },
    { id: 'problems', title: 'Warnings and errors', iconName: 'journal-text', blurb: s.problems.available ? `${s.problems.entries.length} in the log` : 'no log file', group: 'Log' },
  ];
  const on = id => extra.section === id;
  return [
    summaryTiles(s),
    healthBanner(s.findings, 'Asterisk looks healthy.'),
    sectioned('overview', 'Asterisk overview sections', items, layout => {
      layout.panelOf('daemon', daemonCard(s), running ? modulesCard(s) : null);
      if (on('transports') && extra.pjsip) layout.panelOf('transports', pjsipDown(extra.pjsip) ?? transportsCard(extra.pjsip) ?? emptyState('No transport is configured.'));
      if (on('signalling') && extra.pjsip) layout.panelOf('signalling', pjsipDown(extra.pjsip) ?? flowDiagram(extra.pjsip));
      if (on('registrations') && extra.pjsip) layout.panelOf('registrations', pjsipDown(extra.pjsip) ?? registrationCards(extra.pjsip));
      if (on('endpoints') && extra.pjsip) layout.panelOf('endpoints', ...(pjsipDown(extra.pjsip) ? [pjsipDown(extra.pjsip)] : [endpointsNote(extra.pjsip), endpointsCard(extra.pjsip)]));
      if (on('aors') && extra.pjsip) layout.panelOf('aors', pjsipDown(extra.pjsip) ?? aorsCard(extra.pjsip));
      if (on('contacts') && extra.pjsip) layout.panelOf('contacts', pjsipDown(extra.pjsip) ?? contactsCard(extra.pjsip));
      if (on('live') && extra.c) layout.panelOf('live', ...activeNodes(extra.active, extra.pjsip));
      if (on('history') && extra.c) layout.panelOf('history', ...historyView(extra.c, extra.pjsip));
      layout.panelOf('problems', problemsCard(s));
    }, { onPick: () => reload() }),
  ];
}