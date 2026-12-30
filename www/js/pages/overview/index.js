// Overview page (default): the figures worth a glance as Tabler's stat cards (the uptime, the Internet, the CPU, memory, the hottest sensor and free storage, in the order of the sections below), the
// health verdict and the router itself, and under them Tabler's settings layout with the parts: the home network (its map and the Internet connection), the CPU and memory,
// the temperatures and the storage. A stat card jumps to the part that explains it (and Back returns to the part that was open).
// System data comes from the standard system board/info calls. CPU counters come from the flab.system plugin and temperatures from flab.sensors;
// both are optional here so that a missing plugin or ACL only hides its own section.
import { h, onActivate, sleep } from '../../core/dom.js';
import { can, ubus, optional } from '../../core/ubus.js';
import { cardHead, healthBanner, statCard, statCards } from '../../core/ui.js';
import { pauseControl } from '../../core/controls.js';
import { createSections, stickyBottom } from '../../core/sections.js';
import { fmtBytes, fmtDur, fmtLoad } from '../../core/format.js';
import { getLocale, t, tn } from '../../core/i18n.js';
import { temperatureCard, temperatureSummary } from './temperatures.js';
import { cpuCard, record, hasDelta } from './cpu.js';
import { memoryCard } from './memory.js';
import { systemCard } from './system.js';
import { connectionSummary } from './network.js';
import { storageCards } from './storage.js';
import { internetUplinks, readOverviewNetwork } from './model.js';
import { mapNodes, mapRates, interfaceRows } from './netmap-model.js';
import { networkMap } from './netmap.js';
import { stationTotals } from '../../core/stations.js';
import { isModem } from '../../core/netifd.js';

// The section on show and pause flag, kept here so they survive the redraw on every poll.
const state = { section: 'network', paused: false };
// The counters of the last poll (for the rates of the map), and the running totals of the Wi-Fi stations.
let lastSample = null;
const stationSums = new Map();

// Reads the devices for the map (netifd; the stations' counters too when WED hides Wi-Fi traffic) and works out the rates
// since the last poll. Null when the devices cannot be read.
async function readMap(network, wanIfaces) {
  const [devices, traffic] = await Promise.all([optional(ubus('network.device', 'status')), can('flab.traffic', 'status') ? optional(ubus('flab.traffic', 'status')) : null]);
  if (!devices) return null;
  const stations = traffic?.stations ?? null;
  const nodes = mapNodes(devices, network?.interface ?? [], wanIfaces, {
    stations: stations && stationTotals(stationSums, stations),
    clients: traffic?.wifi_clients ?? (stations && Object.values(stations).reduce((n, s) => n + Object.keys(s).length, 0)),
  });
  const now = performance.now();
  const rates = mapRates(lastSample?.nodes, nodes, lastSample ? (now - lastSample.at) / 1000 : 0);
  lastSample = { at: now, nodes };
  return { nodes, rates };
}

// What the modems and the outside world say, from the last answers: asked after each draw, so neither slows the page.
let provider = { modems: [], publicAddress: undefined };

// Asks for the modem details when an interface is one, and for the public address when the WAN's own is not public. True when anything changed.
async function askProvider({ dump, network }) {
  const before = JSON.stringify(provider);
  const hasModem = (dump?.interface ?? []).some(i => isModem(i.proto));
  const natted = network.ipv4?.private && !network.upstream ? network.ipv4.address : null;
  const [modems, reply] = await Promise.all([
    hasModem && can('flab.system', 'modem') ? optional(ubus('flab.system', 'modem')) : null,
    natted && can('flab.system', 'public_address') ? optional(ubus('flab.system', 'public_address', { wan: natted })) : null]);
  provider = { modems: modems?.modems ?? [], publicAddress: natted ? reply?.address ?? null : undefined };
  return JSON.stringify(provider) !== before;
}

// The interfaces whose ports carry the Internet traffic.
const internetNames = network => internetUplinks(network).map(u => u.name);

// The second sample of a first visit, a second after the first, into the data already on show.
async function sampleAgain(data) {
  await sleep(1000);
  const cpu = data.cpu ? await optional(ubus('flab.system', 'cpu')) : null;
  if (cpu) { record(cpu); data.cpu = cpu; }
  if (data.map) data.map = await readMap(data.dump, internetNames(data.network)) ?? data.map;
}

// The color of a share that fills up (memory, storage): green when healthy, amber from 75 %, red from 90 %.
const fillTone = pct => pct >= 90 ? 'danger' : pct >= 75 ? 'warning' : 'success';

// Memory in use: buffers and cache are not counted, like `free`.
const usedMemory = mem => mem.total - mem.free - mem.buffered - mem.cached;

// The row of stat cards, for the parts that are there; those with a section that explains them link to it (`go(id)` opens
// it). Also returns syncActive(id), which highlights the card of the section on show, and the alerts for the verdict.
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
    statCard(t('Uptime'), fmtDur(info.uptime), t('since {date}', { date: new Date(Date.now() - info.uptime * 1000).toLocaleDateString(getLocale()) }), { iconName: 'clock' }),
    jump(statCard(t('Internet'), net.text, net.note, { iconName: 'globe2', tone: net.tone, valueClass: colored(net.tone) }), 'network', t('the Internet connection')),
    jump(statCard(t('Load average'), fmtLoad(info.load), [t('1, 5, 15 min'), cpu ? tn('{n} core', '{n} cores', cpu.cores) : null].filter(Boolean).join(' · '),
      { iconName: 'cpu', tone: loadTone, valueClass: colored(loadTone) }), 'performance', t('the CPU usage')),
    jump(statCard(t('Memory'), t('{pct}% used', { pct: memPct }), t('{used} of {total}', { used: fmtBytes(used), total: fmtBytes(mem.total) }), { iconName: 'memory', tone: fillTone(memPct), valueClass: colored(fillTone(memPct)) }), 'performance', t('the memory')),
    temp ? jump(statCard(t('Temperature'), temp.text, temp.note, { iconName: 'thermometer-half', tone: temp.tone, valueClass: colored(temp.tone) }), 'temperatures', t('the temperatures')) : null,
    rootfs ? jump(statCard(t('Free storage'), fmtBytes(rootfs.available), t('of {total} · {pct}% used on {mount}', { total: fmtBytes(rootfs.total), pct: rootfs.percent, mount: rootfs.mount }),
      { iconName: 'hdd-stack', tone: fillTone(rootfs.percent), valueClass: colored(fillTone(rootfs.percent)) }), 'storage', t('the storage')) : null,
  ].filter(Boolean));
  syncActive(state.section);
  // What the cards colour as wrong, for the verdict.
  const alerts = [];
  if (!network.unavailable && !network.online) alerts.push({ level: 'bad', text: t('No Internet connection.') });
  if (memPct >= 90) alerts.push({ level: 'warn', text: t('Memory is {pct}% used.', { pct: memPct }) });
  if (rootfs?.percent >= 90) alerts.push({ level: 'warn', text: t('Storage on {mount} is {pct}% full.', { mount: rootfs.mount, pct: rootfs.percent }) });
  if (temp?.tone === 'danger') alerts.push({ level: 'bad', text: t('The router is hot: {temp} ({note}).', { temp: temp.text, note: temp.note }) });
  if (loadTone === 'danger') alerts.push({ level: 'warn', text: t('The CPU is overloaded (load {load}).', { load: fmtLoad(info.load) }) });
  return { row, syncActive, alerts };
}

export default {
  interval: 10000,
  isPaused: () => state.paused,
  controls: () => ({ nodes: [pauseControl(state)] }),

  // One round of calls. The flab.* calls are optional so the standard system data still renders without them.
  load: async () => {
    const [board, info, sensors, cpu, network, storage, certs, ups, wired] = await Promise.all([
      ubus('system', 'board'), ubus('system', 'info'), optional(ubus('flab.sensors', 'status')),
      optional(ubus('flab.system', 'cpu')), optional(ubus('network.interface', 'dump')),
      optional(ubus('flab.system', 'storage')), optional(ubus('flab.certs', 'status')),
      optional(ubus('flab.ups', 'status')),
      // Only for what the tunnels run over; without the network module the map says less about them.
      can('flab.network', 'status') ? optional(ubus('flab.network', 'status')) : null]);

    if (cpu) record(cpu);
    const overview = readOverviewNetwork(network);
    const map = await readMap(network, internetNames(overview));
    return { board, info, sensors, cpu, network: overview, dump: network, interfaces: interfaceRows(network?.interface ?? [], wired?.tunlinks), storage, certs, ups, map };
  },

  // The stat cards, the health verdict, the router itself, the home network map and the sections.
  view(data, rerender) {
    // CPU usage and the map's rates need two samples. The first visit is drawn with them pending and takes the second ones a moment later, so the page does
    // not wait for them.
    if (!data.resampled && ((data.cpu && !hasDelta()) || (data.map && !data.map.rates.internet)))
      data.resampled = sampleAgain(data).then(rerender, () => {});
    if (!data.asked) data.asked = askProvider(data).then(changed => { if (changed) rerender(); }, () => {});
    const { board, info, sensors, cpu, network, storage } = data;
    const mem = info.memory;
    const items = [
      { id: 'network', title: t('Home network'), iconName: 'diagram-3', blurb: t('Map, Internet and delegation'), group: t('Router') },
      { id: 'performance', title: t('CPU and memory'), iconName: 'cpu', blurb: t('CPU usage, cores and memory'), group: t('Resources') },
      sensors ? { id: 'temperatures', title: t('Temperatures'), iconName: 'thermometer-half', blurb: t('Sensors and throttling'), group: t('Resources') } : null,
      { id: 'storage', title: t('Storage'), iconName: 'hdd-stack', blurb: t('Disks and mount points'), group: t('Resources') },
    ].filter(Boolean);
    let syncActive = () => {};
    const layout = createSections({ prefix: 'ov', label: 'Overview sections', items, current: state.section, onPick: id => { state.section = id; syncActive(id); } });
    // Brings `el` into sight under the pinned block.
    const scrollTo = el => requestAnimationFrame(() => window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top - stickyBottom() - 16, behavior: 'smooth' }));
    // A stat card opens the part that explains it (layout.jump(), so that Back returns to the part that was open).
    const go = id => {
      layout.jump(id);
      scrollTo(layout.panels[id]);
    };
    const statRow = stats(data, go);
    syncActive = statRow.syncActive;
    layout.panelOf('performance', cpu ? cpuCard(cpu) : null, memoryCard(mem, usedMemory(mem), info.swap));
    if (sensors) layout.panelOf('temperatures', temperatureCard(sensors));
    layout.panelOf('storage', storageCards(storage));
    // The verdict: the Internet, what runs out (memory, storage), heat and load, certificates that expired or expire within
    // 30 days, and UPS units that need attention.
    const alerts = [...statRow.alerts];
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
    const health = alerts.some(a => a.level === 'bad') ? 'danger' : alerts.length ? 'warning' : 'success';
    // The home network map: what the provider sent, the router and its other interfaces. Without the devices there is no Wi-Fi box.
    const map = h('div', { className: 'card' },
      cardHead({ iconName: 'diagram-3', title: t('Home network'), subtitle: t('Live traffic; names open their pages, addresses can be copied') }),
      h('div', { className: 'card-body' }, networkMap({
        nodes: data.map?.nodes ?? { wifi: null },
        rates: data.map?.rates ?? {},
        network,
        interfaces: data.interfaces,
        router: { name: board.hostname, model: board.model },
        health,
        measuring: Boolean(data.map && !data.map.rates.internet),
        provider,
      })));
    layout.panelOf('network', map);
    return [statRow.row, healthBanner(alerts, t('Everything looks fine.')), systemCard(board, info), layout.build()];
  },
};
