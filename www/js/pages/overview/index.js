// Overview page (default): the figures worth a glance as Tabler's stat cards (the uptime, the Internet, the CPU, memory, the hottest sensor and free storage, in the order of the sections below), and under
// them Tabler's settings layout with the parts of the router: the system, the Internet connection, the CPU and memory, the temperatures and the storage. A stat card
// jumps to the part that explains it (and Back returns to the part that was open); nothing is shown twice.
// System data comes from the standard system board/info calls. CPU counters come from the flab.system plugin and temperatures from flab.sensors;
// both are optional here so that a missing plugin or ACL only hides its own section.
import { onActivate, sleep } from '../../core/dom.js';
import { ubus, optional } from '../../core/ubus.js';
import { healthBanner, statCard, statCards } from '../../core/ui.js';
import { pauseControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { fmtBytes, fmtDur, fmtLoad } from '../../core/format.js';
import { getLocale, t, tn } from '../../core/i18n.js';
import { temperatureCard, temperatureSummary } from './temperatures.js';
import { cpuCard, record, hasDelta } from './cpu.js';
import { memoryCard } from './memory.js';
import { systemCard } from './system.js';
import { connectionSummary, internetCards } from './network.js';
import { storageCards } from './storage.js';
import { readOverviewNetwork } from './model.js';

// The section on show and pause flag, kept here so they survive the redraw on every poll.
const state = { section: 'system', paused: false };

// The color of a share that fills up (memory, storage): green when healthy, amber from 75 %, red from 90 %.
const fillTone = pct => pct >= 90 ? 'danger' : pct >= 75 ? 'warning' : 'success';

// Memory in use: buffers and cache are not counted, like `free`.
const usedMemory = mem => mem.total - mem.free - mem.buffered - mem.cached;

// The row of stat cards, for the parts that are there, each a link to the section that explains it (`go(id)` opens it). Also returns
// syncActive(id), which highlights the card of the section on show.
function stats(d, go) {
  const { info, sensors, cpu, network, storage } = d;
  const mem = info.memory;
  const used = usedMemory(mem);
  const memPct = Math.round(used / mem.total * 100);
  // The writable root filesystem: what is left for packages and configuration. A root that is read-only (a firmware image without a writable overlay) has no free space to speak of.
  const writable = mount => storage?.filesystems?.find(f => f.mount === mount && !f.readonly);
  const rootfs = writable('/') ?? writable('/overlay');
  const net = connectionSummary(network);
  // The 1-minute load against the cores: amber from 70 % of them busy or waiting, red at full.
  const load1 = info.load[0] / 65536;
  const loadTone = !cpu ? 'secondary' : load1 >= cpu.cores ? 'danger' : load1 >= 0.7 * cpu.cores ? 'warning' : 'success';
  const temp = sensors ? temperatureSummary(sensors) : null;
  // The card colors its value when the tone says something (a problem, a state worth noting), else it keeps the default.
  const colored = tone => ['success', 'warning', 'danger'].includes(tone) ? `text-${tone}` : '';
  const cardsBySection = [];
  // Turns a stat card into a button that opens section `id`; `what` names that section in the tooltip.
  const jump = (card, id, what) => {
    const el = card.querySelector('.card');
    el.classList.add('card-link', 'card-link-pop');
    Object.assign(el, { tabIndex: 0, role: 'button', title: `${t('Show')} ${what}`, onclick: () => go(id), onkeydown: onActivate(() => go(id)) });
    el.style.cursor = 'pointer';
    cardsBySection.push([id, el]);
    return card;
  };
  // Outlines the card of section `active` and marks it as the current one.
  const syncActive = active => {
    for (const [id, el] of cardsBySection) {
      const on = id === active;
      el.classList.toggle('border-primary', on);
      if (on) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    }
  };
  const row = statCards(...[
    jump(statCard(t('Uptime'), fmtDur(info.uptime), t('since {date}', { date: new Date(Date.now() - info.uptime * 1000).toLocaleDateString(getLocale()) }), { iconName: 'clock' }), 'system', t('the system')),
    jump(statCard(t('Internet'), net.text, net.note, { iconName: 'globe2', tone: net.tone, valueClass: colored(net.tone) }), 'network', t('the Internet connection')),
    jump(statCard(t('Load average'), fmtLoad(info.load), [t('1, 5, 15 min'), cpu ? tn('{n} core', '{n} cores', cpu.cores) : null].filter(Boolean).join(' · '),
      { iconName: 'cpu', tone: loadTone, valueClass: colored(loadTone) }), 'performance', t('the CPU usage')),
    jump(statCard(t('Memory'), t('{pct}% used', { pct: memPct }), t('{used} of {total}', { used: fmtBytes(used), total: fmtBytes(mem.total) }), { iconName: 'memory', tone: fillTone(memPct), valueClass: colored(fillTone(memPct)) }), 'performance', t('the memory')),
    temp ? jump(statCard(t('Temperature'), temp.text, temp.note, { iconName: 'thermometer-half', tone: temp.tone, valueClass: colored(temp.tone) }), 'temperatures', t('the temperatures')) : null,
    rootfs ? jump(statCard(t('Free storage'), fmtBytes(rootfs.available), t('of {total} · {pct}% used on {mount}', { total: fmtBytes(rootfs.total), pct: rootfs.percent, mount: rootfs.mount }),
      { iconName: 'hdd-stack', tone: fillTone(rootfs.percent), valueClass: colored(fillTone(rootfs.percent)) }), 'storage', t('the storage')) : null,
  ].filter(Boolean));
  syncActive(state.section);
  return { row, syncActive };
}

export default {
  interval: 10000,
  isPaused: () => state.paused,
  controls: () => ({ nodes: [pauseControl(state)] }),

  // One round of calls. The flab.* calls are optional so the standard system data still renders without them.
  load: async () => {
    const [board, info, sensors, firstCpu, network, storage, certs, ups] = await Promise.all([
      ubus('system', 'board'), ubus('system', 'info'), optional(ubus('flab.sensors', 'status')),
      optional(ubus('flab.system', 'cpu')), optional(ubus('network.interface', 'dump')),
      optional(ubus('flab.system', 'storage')), optional(ubus('flab.certs', 'status')),
      optional(ubus('flab.ups', 'status'))]);

    let cpu = firstCpu;
    if (cpu) {
      record(cpu);
      // Utilization needs two samples; on the first visit take the second one a moment later so the
      // numbers appear immediately instead of after one refresh period.
      if (!hasDelta()) {
        await sleep(1000);
        const again = await optional(ubus('flab.system', 'cpu'));
        if (again) { record(again); cpu = again; }
      }
    }
    return { board, info, sensors, cpu, network: readOverviewNetwork(network), storage, certs, ups };
  },

  // The stat cards, the certificate and UPS alerts (when there are any) and the sections.
  view(data, rerender) {
    const { board, info, sensors, cpu, network, storage } = data;
    const mem = info.memory;
    const items = [
      { id: 'system', title: t('System'), iconName: 'router', blurb: t('Model, build and kernel'), group: t('Router') },
      { id: 'network', title: t('Internet'), iconName: 'globe2', blurb: t('Addresses, DNS and delegation'), group: t('Router') },
      { id: 'performance', title: t('CPU and memory'), iconName: 'cpu', blurb: t('CPU usage, cores and memory'), group: t('Resources') },
      sensors ? { id: 'temperatures', title: t('Temperatures'), iconName: 'thermometer-half', blurb: t('Sensors and throttling'), group: t('Resources') } : null,
      { id: 'storage', title: t('Storage'), iconName: 'hdd-stack', blurb: t('Disks and mount points'), group: t('Resources') },
    ].filter(Boolean);
    let syncActive = () => {};
    const layout = createSections({ prefix: 'ov', label: 'Overview sections', items, current: state.section, onPick: id => { state.section = id; syncActive(id); } });
    // A stat card opens the part that explains it via layout.jump() so Back returns cleanly to the part that was open.
    const go = id => layout.jump(id);
    const statRow = stats(data, go);
    syncActive = statRow.syncActive;
    layout.panelOf('system', systemCard(board, info));
    layout.panelOf('network', internetCards(network));
    layout.panelOf('performance', cpu ? cpuCard(cpu) : null, memoryCard(mem, usedMemory(mem), info.swap));
    if (sensors) layout.panelOf('temperatures', temperatureCard(sensors));
    layout.panelOf('storage', storageCards(storage));
    // Certificates that expired or expire within 30 days, and UPS units that need attention.
    const alerts = [];
    for (const c of data.certs?.certs ?? []) {
      if (c.expired) alerts.push({ level: 'bad', text: t('TLS certificate {cn} has expired.', { cn: c.cn || c.path }) });
      else if (c.days_left != null && c.days_left <= 7) alerts.push({ level: 'bad', text: tn('TLS certificate {cn} expires in {n} day.', 'TLS certificate {cn} expires in {n} days.', c.days_left, { cn: c.cn || c.path }) });
      else if (c.days_left != null && c.days_left <= 30) alerts.push({ level: 'warn', text: tn('TLS certificate {cn} expires in {n} day.', 'TLS certificate {cn} expires in {n} days.', c.days_left, { cn: c.cn || c.path }) });
    }
    for (const u of data.ups?.units ?? []) {
      const st = u.status_codes ?? [];
      if (u.timer_shutdown != null) alerts.push({ level: 'bad', text: t('UPS {name}: shutdown timer active ({s}s).', { name: u.name, s: u.timer_shutdown }) });
      if (u.alarm) alerts.push({ level: 'bad', text: t('UPS {name} alarm: {alarm}', { name: u.name, alarm: u.alarm }) });
      if (st.includes('LB')) alerts.push({ level: 'bad', text: t('UPS {name}: battery is critically low ({charge}%).', { name: u.name, charge: u.battery_charge ?? '?' }) });
      else if (st.includes('OB')) alerts.push({ level: 'warn', text: t('UPS {name} is running on battery ({charge}%).', { name: u.name, charge: u.battery_charge ?? '?' }) });
      else if (st.includes('OVER') || st.includes('RB') || st.includes('ALARM')) alerts.push({ level: 'bad', text: t('UPS {name} reports a hardware alert ({status}).', { name: u.name, status: u.status }) });
    }
    return [statRow.row, alerts.length ? healthBanner(alerts) : null, layout.build()].filter(Boolean);
  },
};
