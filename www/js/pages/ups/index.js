// UPS page (route #ups, optional flab-ui-mod-ups): Network UPS Tools (NUT) monitoring and safe-only instant commands.
// Supports standalone, netserver, and netclient (`nut_monitor`) setups: stat cards, health banner, NUT daemon/client
// topology card, per-UPS detail cards (hardware, power, voltage, alarms, self-test, outlets including Main Outlet),
// confirmed safe-only `upscmd` controls (beeper and battery self-test), and searchable raw NUT variables.
import { h } from '../../core/dom.js';
import { t, tn } from '../../core/i18n.js';
import { AuthError, can, ubus } from '../../core/ubus.js';
import { alert, badge, button, cardHead, datagrid, emptyState, healthBanner, mono, muted, spinner, statCard, statCards } from '../../core/ui.js';
import { pauseControl, searchControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { openDialog } from '../../core/modal.js';
import { fmtDur } from '../../core/format.js';
import { metricsAvailable, openMetric } from '../index.js';

const state = { paused: false, section: null, q: '', reload: () => {} };

const CODE_DESC = {
  OL: ['Online (mains power)', 'success'],
  OB: ['On battery', 'warning'],
  LB: ['Low battery', 'danger'],
  HB: ['High battery', 'info'],
  RB: ['Replace battery', 'danger'],
  CHRG: ['Charging', 'info'],
  DISCHRG: ['Discharging', 'warning'],
  BYPASS: ['Bypass active', 'warning'],
  CAL: ['Calibrating', 'info'],
  TEST: ['Self-test running', 'info'],
  WAIT: ['Waiting for power', 'warning'],
  ALARM: ['Hardware alarm', 'danger'],
  OFF: ['Offline', 'danger'],
  OVER: ['Overloaded', 'danger'],
  TRIM: ['Trimming voltage', 'warning'],
  BOOST: ['Boosting voltage', 'warning'],
  FSD: ['Forced shutdown', 'danger'],
};

const SAFE_CMD_META = {
  'beeper.mute': { label: 'Mute beeper', icon: 'eye-slash', desc: 'Temporarily silences the audible UPS alarm until the next power event.' },
  'beeper.enable': { label: 'Enable beeper', icon: 'bell', desc: 'Enables the audible UPS alarm.' },
  'beeper.disable': { label: 'Disable beeper', icon: 'bell', desc: 'Disables the audible UPS alarm.' },
  'test.battery.start.quick': { label: 'Quick battery test', icon: 'play-fill', desc: 'Runs a short non-disruptive battery self-test without dropping output power.' },
  'test.battery.start.deep': { label: 'Deep battery test', icon: 'play-fill', desc: 'Runs an extended battery self-test until low-battery calibration.' },
  'test.battery.stop': { label: 'Stop battery test', icon: 'power', desc: 'Aborts a running battery self-test.' },
};

const MODE_LABEL = {
  netserver: ['Netserver', 'info'],
  standalone: ['Standalone', 'success'],
  netclient: ['Network client', 'info'],
  stopped: ['Stopped', 'danger'],
  none: ['Not configured', ''],
};

// The word and color for a UPS's state from its NUT status codes, the worst condition first.
function statusLabel(u) {
  const codes = u.status_codes ?? [];
  if (u.timer_shutdown != null) return { text: t('Shutting down'), tone: 'danger' };
  if (u.alarm || codes.includes('ALARM') || codes.includes('LB') || codes.includes('FSD') || codes.includes('OVER') || codes.includes('RB'))
    return { text: codes.includes('LB') ? t('Low battery') : codes.includes('OVER') ? t('Overloaded') : u.alarm || codes.includes('ALARM') ? t('Alarm') : t('Fault'), tone: 'danger' };
  if (codes.includes('OB')) return { text: t('On battery'), tone: 'warning' };
  if (codes.includes('OL')) return { text: t('Online'), tone: 'success' };
  return { text: codes.length ? codes.join(' ') : t('Unknown'), tone: codes.length ? 'info' : 'secondary' };
}

// What needs attention, for the health banner.
function findings(data) {
  const out = [];
  if (!data.installed) {
    out.push({ level: 'info', text: t('NUT client (upsc) is not installed on this router.') });
    return out;
  }
  if (!data.running) {
    out.push({ level: 'bad', text: t('NUT is not running or no configured UPS is reachable via upsc.') });
    return out;
  }
  if (!data.units?.length) {
    out.push({ level: 'info', text: t('No UPS device is reported by NUT.') });
    return out;
  }
  for (const u of data.units) {
    const c = u.status_codes ?? [];
    if (u.timer_shutdown != null) out.push({ level: 'bad', text: t('UPS {name}: shutdown timer active ({s}s).', { name: u.name, s: u.timer_shutdown }) });
    if (u.alarm) out.push({ level: 'bad', text: t('UPS {name} alarm: {alarm}', { name: u.name, alarm: u.alarm }) });
    if (c.includes('LB')) out.push({ level: 'bad', text: t('UPS {name}: battery is critically low ({charge}%).', { name: u.name, charge: u.battery_charge ?? '?' }) });
    else if (c.includes('OB')) out.push({ level: 'warn', text: t('UPS {name} is running on battery ({charge}%).', { name: u.name, charge: u.battery_charge ?? '?' }) });
    if (c.includes('OVER')) out.push({ level: 'bad', text: t('UPS {name} is overloaded ({load}%).', { name: u.name, load: u.load ?? '?' }) });
    if (c.includes('RB')) out.push({ level: 'bad', text: t('UPS {name} signals that its battery needs replacement.', { name: u.name }) });
  }
  return out;
}

// The stat cards, taken from the first UPS.
function summary(data) {
  const u = data.units[0];
  const st = statusLabel(u);
  const chargeTone = u.battery_charge == null ? 'secondary' : u.battery_charge <= (u.battery_charge_low ?? 20) ? 'danger' : u.battery_charge < 60 ? 'warning' : 'success';
  const loadTone = u.load == null ? 'secondary' : u.load >= 85 ? 'danger' : u.load >= 65 ? 'warning' : 'success';
  const powerSub = u.realpower != null && u.power != null
    ? `${u.realpower} W · ${u.power} VA`
    : u.realpower != null ? `${u.realpower} W`
      : u.power_nominal != null ? t('of {n} VA nominal', { n: u.power_nominal }) : t('current UPS load');
  return statCards(
    statCard('Power status', st.text, u.status || '–', { iconName: 'lightning-charge-fill', tone: st.tone, valueClass: st.tone !== 'secondary' ? `text-${st.tone}` : '' }),
    statCard('Battery charge', u.battery_charge != null ? `${u.battery_charge}%` : '–',
      u.battery_charge_low != null ? t('low threshold {n}%', { n: u.battery_charge_low }) : (u.battery_type || '–'),
      { iconName: 'shield-check', tone: chargeTone, valueClass: chargeTone !== 'secondary' ? `text-${chargeTone}` : '' }),
    statCard('Estimated runtime', u.battery_runtime != null ? fmtDur(u.battery_runtime) : '–',
      u.battery_type ? t('battery {type}', { type: u.battery_type }) : t('on current load'),
      { iconName: 'clock' }),
    statCard('Load', u.load != null ? `${u.load}%` : '–', powerSub, { iconName: 'activity', tone: loadTone }),
    statCard('Input voltage', u.input_voltage != null ? `${u.input_voltage} V` : '–',
      u.input_frequency != null ? `${u.input_frequency} Hz` : t('mains supply'),
      { iconName: 'speedometer2' }));
}

// Confirms one safe instant command, runs it and shows upscmd's answer in the same dialog.
function openCmdDialog(u, cmd) {
  const meta = SAFE_CMD_META[cmd];
  const cancel = button('Cancel', 'x-lg', () => dialog.close(), 'btn-outline-secondary');
  const go = button(t(meta.label), meta.icon, async () => {
    go.disabled = true;
    cancel.disabled = true;
    dialog.setBody(h('p', { className: 'mb-0' }, spinner(t('Working')), ` ${t(meta.label)}…`));
    let reply = null, err = null;
    try {
      reply = await ubus('flab.ups', 'command', { target: u.target, cmd });
    } catch (e) {
      if (e instanceof AuthError) { dialog.close(); state.reload(); return; }
      err = e.message;
    }
    const ok = reply?.ok === true;
    dialog.setBody(alert(ok ? 'success' : 'danger', ok ? 'check-circle' : 'x-circle',
      ok ? t('{action}: done.', { action: t(meta.label) }) : t('{action} failed.', { action: t(meta.label) }),
      h('div', {},
        reply?.output ? h('pre', { className: 'font-monospace small text-body bg-body-secondary rounded p-2 mt-2 mb-0 overflow-auto' }, reply.output) : null,
        !ok ? h('div', { className: 'mt-2' }, err ?? (reply?.error ? t(reply.error) : t('No answer from the router.'))) : null),
      null, { className: 'mb-0', role: 'status' }));
    dialog.setFooter(button('Close', 'x-lg', () => dialog.close(), 'btn-outline-secondary'));
    state.reload();
  }, 'btn-primary');
  const dialog = openDialog({
    title: `${t(meta.label)} (${u.name})?`,
    body: h('div', {},
      h('p', {}, t(meta.desc)),
      h('p', { className: 'text-secondary small mb-0' }, t('Command:'), ' ', mono(`upscmd ${u.target} ${cmd}`))),
    footer: [cancel, go],
    staticBackdrop: true,
  });
}

// Buttons for the commands on the allowlist that make sense in the beeper's current state.
function safeActionButtons(u) {
  if (!can('flab.ups', 'command') || !u.safe_commands?.length) return [];
  const cmds = u.safe_commands.filter(c => {
    if (c === 'beeper.enable' && u.beeper_status === 'enabled') return false;
    if (c === 'beeper.disable' && u.beeper_status === 'disabled') return false;
    if (c === 'beeper.mute' && u.beeper_status === 'disabled') return false;
    return Boolean(SAFE_CMD_META[c]);
  });
  return cmds.map(c => button(t(SAFE_CMD_META[c].label), SAFE_CMD_META[c].icon, () => openCmdDialog(u, c), 'btn-outline-secondary', { title: t(SAFE_CMD_META[c].desc) }));
}

// The NUT mode and the state of upsd and upsmon.
function daemonCard(d) {
  if (!d) return null;
  const [mLabel, mTone] = MODE_LABEL[d.mode] ?? [d.mode, ''];
  return h('div', { className: 'card' },
    cardHead({ iconName: 'router', title: 'NUT service & topology', subtitle: t('upsd server and upsmon monitor'), end: [badge(t(mLabel), mTone)] }),
    h('div', { className: 'card-body' }, datagrid([
      ['NUT mode', badge(t(mLabel), mTone)],
      ['nut-server (upsd)', badge(d.server_running ? t('Running') : d.server_installed ? t('Stopped') : t('Not installed'), d.server_running ? 'success' : d.server_installed ? 'warning' : '')],
      d.listeners?.length ? ['Listening on', h('div', { className: 'badge-list' }, d.listeners.map(l => mono(l)))] : null,
      ['nut-monitor (upsmon)', badge(d.monitor_running ? t('Running') : d.monitor_installed ? t('Stopped') : t('Not installed'), d.monitor_running ? 'success' : d.monitor_installed ? 'warning' : '')],
      d.monitor?.pollfreq ? ['Poll interval', `${d.monitor.pollfreq}s${d.monitor.deadtime ? ` · ${t('deadtime {s}s', { s: d.monitor.deadtime })}` : ''}`] : null,
      d.monitor?.notifycmd ? ['Notify script', mono(d.monitor.notifycmd)] : null,
    ].filter(Boolean))));
}

// The display name of a UPS: manufacturer and model when reported.
const unitTitle = u => (u.model ? `${u.mfr ?? ''} ${u.model}`.trim() : u.name);

// The cards of one UPS section: details and commands, the NUT service, outlets and the raw variables.
function unitCards(u, daemon) {
  const statusBadges = (u.status_codes ?? []).map(code => {
    const [label, kind] = CODE_DESC[code] ?? [code, ''];
    return badge(`${code} · ${t(label)}`, kind);
  });
  const historyBtn = metricsAvailable()
    ? button(t('History'), 'activity', () => openMetric(`nut-${u.name}`), 'btn-outline-secondary', { title: t('Open historical telemetry for this UPS') })
    : null;
  const powerDetail = [
    u.load != null ? `${u.load}%` : null,
    u.realpower != null ? `${u.realpower} W` : null,
    u.power != null ? `${u.power} VA` : null,
    u.power_factor != null ? `PF ${u.power_factor.toFixed(2)}` : null,
  ].filter(Boolean).join(' · ');

  const mainCard = h('div', { className: 'card' },
    cardHead({
      iconName: 'lightning-charge-fill',
      tone: statusLabel(u).tone,
      title: unitTitle(u),
      subtitle: u.local ? t('Local NUT device {name}', { name: u.target }) : t('Remote NUT device {name}', { name: u.target }),
      end: [...safeActionButtons(u), historyBtn],
    }),
    h('div', { className: 'card-body' }, datagrid([
      ['Status', statusBadges.length ? h('div', { className: 'badge-list' }, statusBadges) : muted('–')],
      u.alarm ? ['Active alarm', badge(u.alarm, 'danger')] : null,
      u.test_result ? ['Last self-test', u.test_result] : null,
      ['Battery charge', u.battery_charge != null ? `${u.battery_charge}%` : muted('–')],
      ['Estimated runtime', u.battery_runtime != null ? fmtDur(u.battery_runtime) : muted('–')],
      ['Low battery threshold', [u.battery_charge_low != null ? `${u.battery_charge_low}%` : null, u.battery_runtime_low != null ? fmtDur(u.battery_runtime_low) : null].filter(Boolean).join(' · ') || muted('–')],
      ['Battery', [u.battery_type, u.battery_voltage != null ? `${u.battery_voltage} V` : null, u.battery_voltage_nominal != null ? t('({v} V nom.)', { v: u.battery_voltage_nominal }) : null].filter(Boolean).join(' · ') || muted('–')],
      ['Load & power', powerDetail || muted('–')],
      u.power_nominal != null ? ['Nominal rating', `${u.power_nominal} VA`] : null,
      ['Input voltage', u.input_voltage != null ? `${u.input_voltage} V${u.input_frequency != null ? ` · ${u.input_frequency} Hz` : ''}` : muted('–')],
      ['Transfer range', (u.input_transfer_low != null || u.input_transfer_high != null) ? `${u.input_transfer_low ?? '?'} V – ${u.input_transfer_high ?? '?'} V` : muted('–')],
      ['Output voltage', u.output_voltage != null ? `${u.output_voltage} V${u.output_voltage_nominal != null ? ` ${t('({v} V nom.)', { v: u.output_voltage_nominal })}` : ''}${u.output_frequency != null ? ` · ${u.output_frequency} Hz` : ''}` : muted('–')],
      u.temperature != null ? ['UPS temperature', `${u.temperature} °C`] : null,
      (u.delay_shutdown != null || u.delay_start != null) ? ['Shutdown / start delay', `${u.delay_shutdown ?? '–'}s / ${u.delay_start ?? '–'}s`] : null,
      ['Firmware & serial', [u.firmware ? `fw ${u.firmware}` : null, u.serial].filter(Boolean).join(' · ') || muted('–')],
      ['NUT driver', u.driver ? mono(`${u.driver}${u.driver_version ? ' ' + u.driver_version : ''}`) : muted('–')],
      ['Beeper', u.beeper_status ? badge(u.beeper_status, u.beeper_status === 'enabled' ? 'info' : '') : muted('–')],
      u.monitor_role ? ['Monitor role', badge(u.monitor_role, 'info')] : null,
      u.clients?.length ? ['Monitoring clients', h('div', { className: 'badge-list' }, u.clients.map(c => badge(c, 'info')))] : null,
    ].filter(Boolean))));

  const outletsCard = u.outlets?.length ? h('div', { className: 'card' },
    cardHead({ iconName: 'power', title: 'Outlets', subtitle: tn('{n} reported outlet', '{n} reported outlets', u.outlets.length) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-vcenter card-table' },
      h('thead', {}, h('tr', {},
        h('th', {}, '#'),
        h('th', {}, t('Description')),
        h('th', {}, t('State')),
        h('th', {}, t('Switchable')),
        h('th', {}, t('Notes')))),
      h('tbody', {}, u.outlets.map(o => h('tr', {},
        h('td', {}, mono(String(o.outlet_id ?? o.slot))),
        h('td', {}, o.desc || (o.slot === 0 ? t('Main Outlet') : muted('–'))),
        h('td', {}, o.status ? badge(o.status, o.status === 'on' ? 'success' : 'warning') : muted('–')),
        h('td', {}, o.switchable ? badge(o.switchable, '') : muted('–')),
        h('td', { className: 'text-secondary small' }, [o.alarm, o.ecocontrol].filter(Boolean).join(' · ')))))))) : null;

  const q = state.q.trim().toLowerCase();
  const entries = Object.entries(u.vars ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([k, v]) => !q || k.toLowerCase().includes(q) || String(v).toLowerCase().includes(q));
  const varsCard = h('div', { className: 'card' },
    cardHead({ iconName: 'list-ul', title: 'NUT variables', subtitle: tn('{n} variable', '{n} variables', entries.length) }),
    h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter card-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Variable')), h('th', {}, t('Value')))),
      h('tbody', {}, entries.length
        ? entries.map(([k, v]) => h('tr', {}, h('td', {}, mono(k)), h('td', { className: 'text-break' }, v)))
        : h('tr', {}, h('td', { colSpan: 2, className: 'text-secondary' }, t('Nothing to show')))))));

  return [mainCard, daemonCard(daemon), outletsCard, varsCard].filter(Boolean);
}

export default {
  interval: 10000,
  isPaused: () => state.paused,
  load: () => ubus('flab.ups', 'status'),

  controls({ rerender, reload }) {
    state.reload = reload;
    return { nodes: [searchControl(state, 'q', rerender, 'Filter NUT variables…'), pauseControl(state)] };
  },

  view(data) {
    const banner = healthBanner(findings(data), t('UPS is online on mains power.'));
    if (!data.installed || !data.running || !data.units?.length) {
      return [banner, daemonCard(data.daemon), emptyState(!data.installed
        ? t('Install nut-upsc and nut-server (or nut-monitor for a remote UPS) to monitor power status.')
        : !data.running ? t('Start nut-server or configure a remote UPS in nut_monitor to report UPS telemetry.')
          : t('No UPS device is configured in NUT.'))].filter(Boolean);
    }
    const items = data.units.map(u => {
      const st = statusLabel(u);
      return {
        id: u.target,
        title: unitTitle(u),
        iconName: 'lightning-charge-fill',
        blurb: `${st.text}${u.battery_charge != null ? ` · ${u.battery_charge}%` : ''}${u.load != null ? ` · ${u.load}%` : ''}`,
        group: u.local ? 'Local UPS' : 'Remote UPS',
      };
    });
    const current = state.section && items.some(i => i.id === state.section) ? state.section : items[0].id;
    state.section = current;
    const layout = createSections({ prefix: 'ups', label: 'UPS devices', items, current, onPick: id => { state.section = id; } });
    for (const u of data.units) layout.panelOf(u.target, ...unitCards(u, data.daemon));
    return [summary(data), banner, layout.build()];
  },
};
