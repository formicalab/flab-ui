// Live-update test for the network-related pages (Ethernet, Devices and Interfaces with its bridges, Wi-Fi, Mesh,
// WireGuard, Firewall and Logs). A real browser opens the deployed UI; the status calls of the flab.network,
// flab.radio, flab.mesh, flab.wireguard, flab.firewall and flab.logs plugins are intercepted and answered with
// the scenario JSON produced by the backend run, so every page can be driven through link loss, STP changes,
// new bridges, radios going down, DFS, a stale VPN peer, a stopped firewall, secret-looking log lines and so on
// WITHOUT touching the router. Everything else (login, the netifd interface dump) goes to the real router.
// Usage: node live.mjs <dir with scenario JSON>   (env: FLAB_SID, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { selectView } from '../pw-helpers.mjs';

const out = process.argv[2];
const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;   // a session made by tests/TestSession.ps1, so no password is needed
const acls = JSON.parse(process.env.FLAB_ACLS);   // what that session may call, like the ACLs of a real sign-in
const shots = process.env.FLAB_SHOTS;
// Reads <scenario>.flab.<plugin>.json from the backend run.
const scenario = (n, plugin) => JSON.parse(fs.readFileSync(path.join(out, `${n}.flab.${plugin}.json`), 'utf8'));
// The facts mkfx.mjs read from the capture: every port, switch and radio name comes from there.
const expect = JSON.parse(fs.readFileSync(path.join(out, 'expect.json'), 'utf8'));
const { board, use } = expect;
const [c1, c2, c3, c4, c5] = use.cable;

let failed = 0;
// Prints PASS/FAIL for one condition (with detail on failure) and counts failures for the exit code.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };

const mock = { network: null, radio: null, mesh: null, wireguard: null, firewall: null, logs: null, sensors: null };   // null = pass through to the real router
// undefined = pass the netifd interface dump through; an object answers it; null makes the call fail like a refused ACL.
let dumpMock;
// Same idea for flab.system storage: an object answers it, undefined passes it through.
let storageMock;
let tick = null;                                // optional per-poll mutation, used to simulate traffic and airtime
// The cable-test answers by port (the harness results), or null; the ports a test was asked for; and any test that would have reached
// the real router (a test can drop the link, so one must never get there).
let cableMock = null;
const cableCalls = [];
const unsafeCable = [];
const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

// ubus object name -> the key of `mock` that may answer it.
const PLUGINS = { 'flab.network': 'network', 'flab.radio': 'radio', 'flab.mesh': 'mesh', 'flab.wireguard': 'wireguard', 'flab.firewall': 'firewall', 'flab.logs': 'logs', 'flab.sensors': 'sensors' };
// Answers a plugin call with the staged scenario (after applying `tick`), lets every other call through. A cable test is answered
// from `cableMock` and never reaches the router.
const handleUbus = async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  if (body?.params?.[1] === 'flab.network' && body.params[2] === 'cable_test') {
    const port = body.params[3]?.port;
    cableCalls.push(port);
    if (!cableMock) unsafeCable.push(port);
    const result = cableMock?.[port] ?? { ok: false, port, supported: null, error: 'no such test in the mock' };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, result] }) });
  }
  // A port restart never reaches the router from this test either.
  if (body?.params?.[1] === 'flab.network' && body.params[2] === 'port_restart') {
    unsafeCable.push(`restart ${body.params[3]?.port}`);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [6] }) });
  }
  // The network and wireless configuration (the forms of the port and radio settings) is read from the real router; only the status calls are staged.
  if ((body?.params?.[1] === 'flab.network' || body?.params?.[1] === 'flab.radio') && body.params[2] === 'config') return route.continue();
  const plugin = PLUGINS[body?.params?.[1]] ?? null;
  if (storageMock !== undefined && body?.params?.[1] === 'flab.system' && body.params[2] === 'storage')
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, storageMock] }) });
  if (dumpMock !== undefined && body?.params?.[1] === 'network.interface' && body.params[2] === 'dump')
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(dumpMock === null
      ? { jsonrpc: '2.0', id: body.id, result: [6] } : { jsonrpc: '2.0', id: body.id, result: [0, dumpMock] }) });
  if (plugin && mock[plugin]) {
    if (tick) tick(plugin, mock[plugin]);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, mock[plugin]] }) });
  }
  return route.continue();
};
await page.route('**/ubus', handleUbus);

// Text of the i-th summary tile value.
const tile = async i => (await page.locator('.tile .value').nth(i).innerText()).trim();
// Whether the first element matching `a` comes before the first matching `b` in the document.
const before = (a, b) => page.evaluate(([x, y]) => { const A = document.querySelector(x), B = document.querySelector(y); return !!A && !!B && !!(A.compareDocumentPosition(B) & Node.DOCUMENT_POSITION_FOLLOWING); }, [a, b]);
// All visible text of every element matching a selector, joined by newlines.
const text = sel => page.locator(sel).allInnerTexts().then(t => t.join('\n'));
// The same as written in the markup, newline-joined: unlike text() it does not apply the page's CSS (Tabler upper-cases badges and table headings) and it
// also reads the sections of a settings layout that are not on show.
const plain = sel => page.locator(sel).allTextContents().then(t => t.join('\n'));
// Clicks Refresh and waits until the shell has finished that reload. The shell rewrites the "Updated hh:mm:ss" stamp (in the top row, titled "When this
// page last read the router") only after a load was drawn, and the explicit reload is always the newest request, so the first rewrite after the click is its
// own. A fixed sleep would be outlasted by a busy router; watching `main` would also fire for unrelated redraws.
const refresh = async () => {
  await page.evaluate(() => {
    window.__redrawn = false;
    const stamp = document.querySelector('[title="When this page last read the router"]');
    const observer = new MutationObserver(() => { window.__redrawn = true; observer.disconnect(); });
    observer.observe(stamp, { childList: true, characterData: true, subtree: true });
  });
  await page.click('.cmd-refresh');
  await page.waitForFunction(() => window.__redrawn, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(200);
};
// Switches one plugin's mock to a scenario (null = back to the live router), refreshes and takes a screenshot.
const stage = async (label, plugin, name) => {
  console.log(`\n== ${label} ==`);
  mock[plugin] = name ? scenario(name, plugin) : null;
  tick = null;
  await refresh();
  if (shots) await page.screenshot({ path: path.join(shots, `${plugin}-${label.replace(/\W+/g, '-')}.png`), fullPage: true });
};
// CSS classes of a port tile on the Ethernet page.
// CSS classes of a port's jack icon on the Ethernet page ('port-ic up', 'port-ic warn' or 'port-ic down').
const portClass = async name => (await page.locator(`.port-table tr:has(strong:text-is("${name}")) .port-ic`).first().getAttribute('class')) ?? '';
// The side panel of a port: opened from the button of its row, and closed again.
const panelOf = page.locator('.fl-drawer.show');
const openPort = async n => {
  if (await panelOf.locator(`[data-port="${n}"]`).count()) return;
  await page.locator(`.port-table tr:has(strong:text-is("${n}")) .port-set-btn`).click();
  await panelOf.locator(`[data-port="${n}"]`).waitFor();
};
const closePanel = async () => {
  if (!await panelOf.count()) return;
  await panelOf.locator('.fl-drawer-head .btn-close').click();
  await panelOf.waitFor({ state: 'detached' });
};
// Whether the panel of port `n` offers the action button `selector`.
const panelHas = async (n, selector) => {
  await openPort(n);
  const found = await panelOf.locator(selector).count() > 0;
  await closePanel();
  return found;
};
// The ports that are jacks, in table order: the SoC MAC that only feeds a switch is listed last, as "CPU link", and is not a jack.
const JACK_ROW = '.port-table tbody tr:not(.diag-row):not(:has(.port-role:text-is("CPU link")))';
const jackNames = () => page.locator(`${JACK_ROW} .port-id strong`).allInnerTexts();
// The row of port `n` in the port table.
const portRow = n => page.locator(`.port-table tr:has(strong:text-is("${n}"))`);
// The tooltip of a port's hardware cell: every fact about it, one "Name: value" per line.
const hwTitle = async name => (await page.locator(`.port-table tr:has(strong:text-is("${name}")) td[title]`).first().getAttribute('title')) ?? '';
// The Wi-Fi radios page shows one section at a time; the tests read them all, so a hidden panel is shown by an adopted stylesheet (once per document).
const showAllRadioPanels = () => page.evaluate(() => { if (window.__rdCss) return; window.__rdCss = true; const s = new CSSStyleSheet(); s.replaceSync('.rd-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; });
const jackCount = () => page.locator(`${JACK_ROW} .port-ic`).count();

// Start signed in, the way a real sign-in leaves the tab: the session id and its ACLs in sessionStorage.
await page.addInitScript(([id, granted]) => {
  sessionStorage.setItem('sid', id);
  sessionStorage.setItem('acls', JSON.stringify(granted));
}, [sid, acls]);
await page.goto(baseUrl);
await page.waitForSelector('.ov-system');
//#region Overview
const menu = await page.locator('.fl-menu .nav-link, .fl-menu .dropdown-item').evaluateAll(els => els.map(e => e.textContent.trim()));
check(menu[0] === 'Overview' && menu.includes('Ethernet ports') && menu.includes('Devices and Interfaces') && menu.includes('System settings'), 'the menu opens with Overview and lists the hardware, firewall, VPN and system pages', menu.join(' | '));
check((await page.locator('.page-title').innerText()).trim() === 'Overview' && await page.locator('select.cmd-view').count() === 0, 'the Overview is a page of its own with no tabs');
// The stat card (a Tabler card-sm) of a label, and its text as the user reads it.
const statCard = label => page.locator(`.tile:has(.label:text-is("${label}"))`);
const statText = async label => (await statCard(label).innerText()).replace(/\s+/g, ' ').trim();
// Whether the section panel of the Overview is on show.
const shown = id => page.locator(`#ov-panel-${id}`).isVisible();
check((await page.locator('.tile .label').allTextContents()).join() === 'Uptime,Internet,Load average,Memory,Temperature,Free storage', 'Overview opens with the stat cards in section order: uptime, Internet, load, memory, temperature and free storage', (await page.locator('.tile .label').allTextContents()).join());
check(await before('.fl-summary', '.ov-tab') && await page.locator('.ov-hero, .card-gradient').count() === 0, 'the stat cards come first, under the title, and no card is a gradient any more');
check(/Connected/.test(await statCard('Internet').textContent()) && /Via /.test(await statText('Internet')), 'the Internet card says Connected and which interface carries it', await statText('Internet'));
check(/\d+\.\d\d · \d+\.\d\d · \d+\.\d\d/.test(await statText('Load average')) && /\d+% used/.test(await statText('Memory')) && /[\d.]+ (GiB|MiB) of/i.test(await statText('Free storage')) && /\d+\.\d °C/.test(await statText('Temperature')) && /\d+h \d+m/.test(await statText('Uptime')), 'the cards hold the live figures', (await page.locator('.tile').allInnerTexts()).join(' | '));
check(/Load \d+\.\d\d · \d+\.\d\d · \d+\.\d\d/.test(await page.locator('header.navbar').innerText()), 'the header shows the load averages like uptime', await page.locator('header.navbar').innerText());
check((await page.locator('.ov-tab').evaluateAll(els => els.map(e => e.id))).join() === 'ov-tab-network,ov-tab-performance,ov-tab-temperatures,ov-tab-storage', 'the parts of the router are Tabler\'s settings layout: home network, CPU and memory, temperatures, storage');
check(/Kernel/i.test(await text('.ov-system')) && await before('.ov-system', '.fl-netmap') && await shown('network') && !(await shown('performance')) && await page.locator('#ov-panel-network .fl-netmap').count() === 1, 'the router itself is above the parts, and the first one, on show, holds the map', await text('.ov-system'));
const mapText = await page.locator('.fl-netmap').textContent();
check(/IPv4/.test(mapText) && /DNS/.test(mapText) && await page.locator('.fl-netmap .fl-copy').count() >= 1 && await page.locator('.ov-internet').count() === 0, 'the map holds the Internet details, with addresses to copy, and there are no separate cards', mapText);
await page.locator('.fl-netmap-internet a[href="#interfaces"]').first().click();
await page.waitForTimeout(800);
check((await page.evaluate(() => location.hash)) === '#interfaces', 'an interface name on the map opens Devices and Interfaces');
await page.goBack();
await page.waitForSelector('.fl-netmap');
await page.click('#ov-tab-performance');
await statCard('Internet').click();
check(await shown('network') && !(await shown('performance')), 'the Internet stat card opens the home network part');
await page.click('#ov-tab-performance');
check(await shown('performance') && !(await shown('network')) && /Per core/i.test(await text('#ov-panel-performance')) && /Buffers/.test(await text('#ov-panel-performance')) && /\d+% busy/.test(await text('#ov-panel-performance')), 'picking CPU and memory shows both cards, the CPU one with the busy share', await text('#ov-panel-performance'));
await refresh();
check(await shown('performance'), 'the part on show survives the next poll');
// A stat card opens the part that explains it, and Back returns to the part that was open.
await statCard('Free storage').click();
check(await shown('storage') && !(await shown('performance')) && await page.locator('.ov-disk').first().isVisible() && /Mount points/.test(await text('#ov-panel-storage')), 'a stat card opens its part', await text('#ov-panel-storage'));
await page.goBack();
await page.waitForTimeout(400);
check(await shown('performance') && !(await shown('storage')) && (await page.evaluate(() => location.hash)) === '#overview', 'Back returns to the part that was open and stays on the Overview');
await page.click('#ov-tab-temperatures');
check(await page.locator('#ov-panel-temperatures .sparkline').count() >= 1 && /thermal throttling|Throttling/.test(await text('#ov-panel-temperatures')), 'the temperatures part lists the sensors and the throttling state', await text('#ov-panel-temperatures'));
// Overview WAN states, driven through a mocked netifd dump. Each one must render a clear statement, never an error.
{
  const lan = { interface: 'lan', up: true, proto: 'static' };
  const wan = { interface: 'wan', up: true, proto: 'pppoe', l3_device: 'pppoe-wan', uptime: 7500, 'ipv4-address': [{ address: '203.0.113.8', mask: 32 }],
    route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1', metric: 10 }], 'dns-server': ['9.9.9.9'] };
  const wan6 = { interface: 'wan6', up: true, proto: 'dhcpv6', l3_device: 'pppoe-wan', 'ipv6-address': [{ address: '2a01:100::1', mask: 64 }],
    route: [{ target: '::', mask: 0, nexthop: 'fe80::1', metric: 512 }], 'dns-server': ['2001:4860:4860::8888'] };
  const withPrefix = assigned => ({ ...wan6, 'ipv6-prefix': [{ address: '2a01:200::', mask: 56, valid: 3600, assigned }] });
  const scenarios = [
    ['no Internet at all', { interface: [lan] }, /Offline/, /No WAN default route is installed/, /No IPv4 default route/, /No IPv6 default route/, /No IPv6 prefix is delegated/],
    ['IPv4 only, no IPv6', { interface: [lan, wan] }, /Connected/, /up 2h 5m/, /No IPv6 default route/, /9\.9\.9\.9/, /No IPv6 prefix is delegated/],
    ['IPv6 without a delegated prefix', { interface: [lan, wan, wan6] }, /Connected/, /2a01:100::1\/64/, /No IPv6 prefix is delegated/],
    ['a repeater behind the main router', { interface: [{ interface: 'loopback', up: true }, { interface: 'lan', up: true, proto: 'static', l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.127', mask: 24 }],
      route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }], 'dns-server': ['192.168.1.1'], 'ipv6-address': [], 'ipv6-prefix': [] }] },
      /Upstream router/, /Default route via 192\.168\.1\.1 on lan/, /static/, /192\.168\.1\.127\/24/],
    ['a prefix delegated to no LAN', { interface: [lan, wan, withPrefix({})] }, /Delegated prefix/, /2a01:200::\/56/, /Not delegated to any network/],
    ['a prefix delegated to a LAN', { interface: [{ ...lan, 'ipv6-prefix-assignment': [{ address: '2a01:200::', mask: 60, 'local-address': { address: '2a01:200::1', mask: 60 } }] }, wan, withPrefix({ lan: { address: '2a01:200::', mask: 60 } })] }, /lan\s*static.*2a01:200::1\/60/],
    ['a private WAN address behind a modem', { interface: [lan, { ...wan, 'ipv4-address': [{ address: '192.168.100.2', mask: 24 }] }] }, /Connected/, /192\.168\.100\.2\/24/, /private address/],
    ['a WAN route without an address', { interface: [lan, { ...wan, 'ipv4-address': [] }] }, /Offline/, /wan has no usable address/, /no address/],
    ['the interface dump being refused', null, /Unknown/, /Connection data is unavailable/, /Delegation data is unavailable/, /Not reported/],
  ];
  for (const [name, dump, ...patterns] of scenarios) {
    dumpMock = dump;
    const before = errors.length;
    await page.reload();
    await page.waitForSelector('#ov-panel-network', { state: 'attached' });
    // The Internet stat card and the part of the Internet connection, shown or not.
    const body = `${await statCard('Internet').textContent()} ${await page.locator('#ov-panel-network').textContent()}`;
    const missing = patterns.filter(p => !p.test(body)).map(String);
    check(missing.length === 0 && errors.length === before,
      `Overview says it plainly when there is ${name}`, `${missing.join(' ')} | ${errors.slice(before).join(' | ')} | ${body.replace(/\s+/g, ' ')}`);
    if (name.startsWith('a repeater'))
      check(!/received|Prefix|Internet provider|The internet/i.test(body), 'a repeater behind the main router claims no provider, no received address and no delegation', body.replace(/\s+/g, ' '));
    if (name.startsWith('IPv6 without')) {
      const box = await page.locator('.fl-netmap-internet').textContent();
      check(/wan \+ wan6PPPoE \+ DHCPv6 · up 2h 5m.*203\.0\.113\.8.*2a01:100::1\/64/.test(box), 'the Internet card of the map holds the connections of the default routes and what came over them', box);
      const entries = (await page.locator('.fl-netmap-entry').evaluateAll(els => els.map(e => e.dataset.iface))).filter(n => n !== 'Wi-Fi');
      check(entries.join() === 'lan', 'the map lists the interfaces of the dump the Internet card does not already hold, one entry each', entries.join());
    }
    if (name.startsWith('a prefix delegated to a LAN'))
      check(/2a01:200::\/56/.test(await page.locator('.fl-netmap-internet').textContent()), 'the Internet card of the map shows the delegated prefix');
    if (name.startsWith('no Internet'))
      check(/danger|bg-danger-lt/.test(await statCard('Internet').locator('.avatar').getAttribute('class')), 'an Internet card without a connection is red');
  }
  dumpMock = undefined;
  await page.reload();
  await page.waitForSelector('.ov-system');
}
// Overview storage on raw NAND (UBI) and eMMC wear states, driven through a mocked flab.system storage answer.
{
  const fs = [{ device: 'overlayfs:/overlay', mount: '/', total: 78798848, used: 475136, available: 74256384, percent: 1, fstype: 'overlay', readonly: false,
    hardware: { kind: 'NAND flash', model: 'Macronix MX30LF1G18AC', partition: 'rootfs_data' }, deviceSize: 87486464 }];
  const nand = nandState => ({ name: 'ubi0', kind: 'NAND flash', model: 'Macronix MX30LF1G18AC', size: 134217728, cell: 'SLC', erase: 126976,
    nand: { maxErase: 33, bad: 4, reserved: 16, blocks: 868, corrected: 1, failures: 0, ...nandState }, partitions: [{ name: 'ubi0_3', label: 'rootfs_data', size: 87486464 }] });
  const emmc = wear => ({ name: 'mmcblk0', kind: 'eMMC', vendor: 'Samsung', model: '8GTF4R', size: 7818182656, ...wear, partitions: [] });
  const cases = [
    ['healthy NAND', nand({}), [/Macronix MX30LF1G18AC/, /spare blocks ok/, /33 erase cycles/, /4 bad blocks of 16 spare/, /1 corrected · 0 failed/, /UBI volumes/, /rootfs_data/]],
    ['NAND running out of spare blocks', nand({ bad: 13 }), [/few spare blocks left/]],
    ['NAND with no spare blocks', nand({ bad: 16 }), [/no spare blocks left/]],
    ['NAND with uncorrectable ECC errors', nand({ failures: 2 }), [/ECC failures/]],
    ['eMMC reporting one wear area only', emmc({ wear: { slc: null, mlc: { from: 0, to: 10 }, worst: { from: 0, to: 10 } }, eol: 'normal' }), [/wear normal/, /0–10% of its rated life used/]],
    ['eMMC near the end of its life', emmc({ wear: { slc: null, mlc: { from: 80, to: 90 }, worst: { from: 80, to: 90 } }, eol: 'normal' }), [/wearing out/]],
    ['eMMC pre-EOL warning', emmc({ eol: 'warning' }), [/end of life: warning/]],
    ['a disk exposing no health data at all', emmc({}), [/Samsung 8GTF4R/, /Capacity/]],
  ];
  for (const [name, disk, patterns] of cases) {
    storageMock = { ok: true, disks: [disk], filesystems: fs };
    const before = errors.length;
    await page.reload();
    await page.waitForSelector('.ov-disk', { state: 'attached' });
    const body = await page.locator('.ov-disk').textContent();
    const missing = patterns.filter(p => !p.test(body)).map(String);
    const badges = await page.locator('.ov-disk .card-header .badge').allTextContents();
    check(missing.length === 0 && errors.length === before, `Storage shows ${name}`, `${missing.join(' ')} | ${errors.slice(before).join(' | ')} | ${body.replace(/\s+/g, ' ')} | ${badges}`);
    if (name.startsWith('a disk exposing'))
      check(badges.length === 1, 'a disk exposing no health data claims no health', badges.join(' | '));
  }
  // A disk and its mount points are separate cards in the Storage part.
  check(await page.locator('#ov-panel-storage > .card').count() === 2, 'the Storage part is one card for the disk and one for the mount points');
  storageMock = undefined;
  await page.reload();
  await page.waitForSelector('.ov-system');
}
// Fans and throttling in the Temperatures part, from the fake sensor trees.
console.log('== overview: fans and throttling ==');
{
  await page.click('#ov-tab-temperatures');
  const temps = () => text('#ov-panel-temperatures');
  const fans = () => page.locator('#ov-panel-temperatures .fl-fan');
  mock.sensors = scenario('s-fan', 'sensors');
  await refresh();
  check(await fans().count() === 1 && /2400 rpm · level 2\/3/.test(await fans().innerText()) && /59%/.test(await fans().innerText()), 'one fan tile with its speed, thermal level and drive', (await fans().allInnerTexts()).join(' | '));
  check(/No thermal throttling/.test(await temps()) && !/Throttling:/.test(await temps()) && !/passive only/.test(await temps()), 'a running fan is not throttling', await temps());
  mock.sensors = scenario('s-throttle', 'sensors');
  await refresh();
  const tiles = (await fans().allInnerTexts()).join(' | ');
  check(await fans().count() === 2 && /speed not reported/.test(tiles) && /900 rpm/.test(tiles) && !/level/.test(tiles), 'a tile per fan, also without a tachometer or a PWM control', tiles);
  check(/Throttling: mt7996_phy0\.1 5\/99/.test(await temps()) && !/Throttling: [^\n]*pwm-fan/.test(await temps()), 'the throttling radio is named, the fan is not', await temps());
  mock.sensors = null;
  await refresh();
}
//#endregion
//#region Ethernet ports page
await page.evaluate(() => { location.hash = '#network'; });
await page.waitForSelector('.port-ic');
check(await page.evaluate(() => location.hash) === '#network' && (await page.locator('.page-title').innerText()).trim() === 'Ethernet ports' && await page.locator('select.cmd-view').count() === 0 && await page.locator('.fl-menu a[aria-current="page"]:has-text("Ethernet ports")').count() === 1, 'the Ethernet ports page is a page of its own in the navigation (no tabs)');
console.log('== live router (pass-through) ==');
const livePorts = await jackCount();
check(livePorts >= 5, 'a row with a jack icon for every port of the live router', String(livePorts));
check(await page.locator('.nb').count() === 0 && await page.locator('.bl').count() === 0, 'the network board and the bridge information are not on this page');
check(/^\d+ \/ \d+$/.test(await tile(0)), 'ports-linked tile', await tile(0));
await refresh(); await refresh();
check(await page.locator('.port-table tbody tr:not(.diag-row) .sparkline').count() >= 1, 'a linked port has a usage graph in its row');
const liveLinked = await tile(0);
const baseNet = scenario('base', 'network');
// Link speeds as the page writes them.
const fmtSpeed = mbit => (mbit >= 1000 ? `${+(mbit / 1000).toFixed(1)} Gbit/s` : `${mbit} Mbit/s`);
// The ports whose PHY has a name, and those of them it is not shown for (in their Hardware cell or on the line of what ports share).
const phyPorts = baseNet.ports.filter(p => p.hardware?.phy?.name);
const phyMissing = async () => {
  const shared = (await page.locator('.card:has(.port-table) .small:text-matches("^Shared by several ports")').allTextContents()).join();
  const missing = [];
  for (const p of phyPorts) if (!shared.includes(p.hardware.phy.name) && !(await portRow(p.name).locator('.port-hw').allInnerTexts()).join().includes(p.hardware.phy.name)) missing.push(`${p.name}: ${p.hardware.phy.name}`);
  return missing;
};

await stage('a link goes down', 'network', 'n-linkdown');
check((await portClass(use.A)).includes('down'), 'the port turns into a down icon', await portClass(use.A));
check(await tile(0) !== liveLinked || (await portClass(use.A)).includes('down'), 'ports-linked tile follows');
const noLink = portRow(use.A).locator('.badge:text-is("no link")');
check(await noLink.count() === 1 && !/danger|warning/.test(await noLink.getAttribute('class')), 'a missing link is a neutral tag, not an error color', await noLink.getAttribute('class'));
check(await portRow(use.A).locator('.port-ic.down').count() === 1 && await portRow(use.A).locator('.port-ic.warn').count() === 0, 'its jack icon is the neutral gray one, not an alarm color');

await stage('a port logs errors', 'network', 'n-errors');
check(phyPorts.length >= 2 && (await phyMissing()).length === 0, 'every PHY chipset the router reports is named', (await phyMissing()).join());
const bHw = baseNet.ports.find(p => p.name === use.B).hardware;
check((await hwTitle(use.B)).includes(`PHY: ${bHw.phy.name}`) && (await hwTitle(use.B)).includes(`Switch: ${bHw.switch}`) && /Driver: /.test(await hwTitle(use.B)), 'the hardware cell\'s tooltip lists PHY, switch, driver and medium', await hwTitle(use.B));
check(await page.locator('.diag').count() === 0, 'the breakdown starts closed');
await portRow(use.B).locator('.diag-btn').click();
await page.waitForTimeout(300);
check(/CRC errors/.test(await text('.diag')) && /Link is Down/.test(await text('.diag')) && /rx_crc_errors/.test(await text('.diag')), 'Details opens kernel counters, driver counters and log lines', await text('.diag'));
await refresh();
check(await page.locator('.diag').count() === 1, 'the open breakdown survives the next poll');
await portRow(use.B).locator('.diag-btn').click();
check(await page.locator('.diag').count() === 0, 'Hide details closes it');

await stage('downshifted link', 'network', 'n-downshift');
check(/check the cable/.test(await text('.net-health')), 'health banner names the downshifted link', await text('.net-health'));
check((await portClass(use.B)).includes('warn'), 'its jack icon turns amber');

await stage('router reports no devices', 'network', 'n-nodevices');
check(await jackCount() === 0 && await tile(0) === '0 / 0', 'page copes with an empty device list', await tile(0));

await stage('back to normal', 'network', 'base');
check(await jackCount() === livePorts, 'the rows are back (the CPU links are listed last and are not jacks)', `${await jackCount()} / ${livePorts}`);
check(/CPU link/.test(await text('.port-table tbody tr:last-child')) , 'the SoC MACs that only feed a switch are the last rows, labeled CPU link', await text('.port-table tbody tr:last-child'));
const cpuLines = () => page.locator('.cpu-link').allInnerTexts();
check(baseNet.switches.length === board.switches.length && (await cpuLines()).length === board.switches.length
  && (await cpuLines()).every((line, i) => { const sw = baseNet.switches[i]; return line.includes(`${sw.label} switch`) && line.includes(`CPU port${sw.cpu_ports.length > 1 ? 's' : ''} ${sw.cpu_ports.map(c => c.port).join(', ')}`); }), 'above the table, a line per switch names it and its CPU port', await text('.cpu-link'));
check((await cpuLines()).every((line, i) => line.includes(`${baseNet.switches[i].ports.length} user ports`) && /\(up to [\d.]+ [GM]bit\/s\)/.test(line)) && (await phyMissing()).length === 0, 'the lines above the table are computed from what the router reports (user ports, fastest speed), not from a table of known chips', await text('.cpu-link'));
const switchPorts = await page.locator('.port-table tbody tr:not(.diag-row)').evaluateAll((rows, dsa) => rows.filter(r => dsa.includes((r.querySelector('strong')?.textContent ?? '').trim())).map(r => /Switch: [^\n]*? · port (\d+)/.exec(r.querySelector('td[title]')?.title ?? '')?.[1]), board.dsa);
check(switchPorts.join() === board.jacks.filter(n => board.dsa.includes(n)).map(n => board.switchPort[n]).join(), 'the port table gives each jack its switch port number, in jack order', switchPorts.join());
check((await jackNames()).join() === board.jacks.join() && /WAN/.test(await text(`.port-table tr:has(strong:text-is("${board.wan}")) .port-role`)), 'rows follow the board order with LAN/WAN labels', (await jackNames()).join());

await stage('another router: four LAN ports, no external PHY', 'network', 'n-board');
const otherJacks = [...board.copper.slice(0, 4).reverse(), ...board.jacks.filter(n => !board.dsa.includes(n))];
check((await jackNames()).join() === otherJacks.join(), 'row order follows the other board', (await jackNames()).join());
const wanPhy = baseNet.ports.find(p => p.name === board.wan).hardware?.phy?.name;
check(!wanPhy || (await hwTitle(board.wan)).includes(wanPhy), 'the port table names the PHY of the port that has one', await hwTitle(board.wan));

await stage('a router without a switch', 'network', 'n-nodsa');
const macPorts = expect.ports.length - board.dsa.length;
check(await page.locator('.cpu-link').count() === 0 && await jackCount() === macPorts, 'no switch line, a plain row per SoC MAC', `${await page.locator('.cpu-link').count()} / ${await jackCount()}`);

await stage('back to normal again', 'network', 'base');
check(await jackCount() === livePorts, 'ports are back');

console.log('\n== MAC addresses ==');
// The MAC address of port `n` in the captured data.
const macOf = n => baseNet.ports.find(p => p.name === n).mac;
const rowMacs = await Promise.all(expect.ports.map(async n => [n, (await text(`.port-table tr:has(strong:text-is("${n}")) .port-id .font-monospace`)).trim()]));
check(rowMacs.every(([n, mac]) => mac === macOf(n)), 'every row shows its own MAC, including the switch ports that inherit the SoC port\'s', JSON.stringify(rowMacs));
check((await portRow(use.A).locator('.port-ic').getAttribute('title')).includes(macOf(use.A)), 'the tooltip of every jack icon gives its MAC and hardware');

console.log('\n== the CPU link ==');
check(/CPU link [\d.]+ [GM]bit\/s · [\d.]+% used/.test(await text('.cpu-link')), 'the switch line says how much of the CPU link is used', await text('.cpu-link'));
// The last switch of the router, and its line.
const busySwitch = baseNet.switches.at(-1), busyCpu = busySwitch.cpu_ports[0];
const busyLine = page.locator('.cpu-link').filter({ hasText: `${busySwitch.label} switch` });
const busy = scenario('base', 'network');
// Each poll adds five seconds' worth of the CPU link's capacity, so any shorter poll interval reads as a full link.
tick = (plugin, d) => { if (plugin === 'network') for (const p of d.ports) { p.stats.rx_bytes += p.name === busyCpu.conduit ? busyCpu.speed * 625_000 : 1000; p.stats.tx_bytes += 1000; } };
mock.network = busy;
await refresh(); await refresh(); await refresh();
check(/9\d% used|100% used/.test(await busyLine.innerText()) && /text-danger/.test(await busyLine.getAttribute('class')) && (await text('.net-health')).includes(`between ${busySwitch.label} and the SoC is`), 'a busy CPU link is called out in the line and in the health banner', `${await text('.cpu-link')} | ${await text('.net-health')}`);
tick = null;
mock.network = scenario('base', 'network');
await refresh();
const oversub = scenario('base', 'network');
// Every user port linked at the speed of its switch's CPU link: it is then oversubscribed as many times as there are ports.
for (const sw of oversub.switches) for (const p of oversub.ports) if (sw.ports.includes(p.name)) { p.carrier = true; p.speed = sw.cpu_ports[0].speed; }
mock.network = oversub;
await refresh();
const overLines = await cpuLines();
check(oversub.switches.every((sw, i) => overLines[i].includes(`linked ports can send up to ${fmtSpeed(sw.ports.length * sw.cpu_ports[0].speed)} (${sw.ports.length.toFixed(1)}× oversubscribed)`)), 'ports that could send more than the CPU link carries are called oversubscribed', overLines.join(' | '));

await stage('an optical module with an alarm', 'network', 'n-sfp');
const moduleRow = portRow(use.sfpModule);
check(/SFP/.test(await moduleRow.locator('.port-id').innerText()) && (await portClass(use.sfpModule)).includes('warn'), 'the port with a module is tagged SFP and its icon turns amber on an alarm', await portClass(use.sfpModule));
check((await text('.net-health')).includes(`optical module in ${use.sfpModule} reports: Laser rx power low`), 'the health banner names the alarm', await text('.net-health'));
check(/Module: FS SFP-GE-LX · Ethernet: 1000BASE-LX · LC · 1310 nm/.test(await hwTitle(use.sfpModule)) && /Optics: Tx -3\.0 dBm · Rx -30\.0 dBm · 41\.5 °C · 3\.30 V · 18\.5 mA/.test(await hwTitle(use.sfpModule)), 'the port table lists the module and its optics', await hwTitle(use.sfpModule));
check(await moduleRow.locator('.badge.bg-danger-lt:text-is("optical alarm")').count() === 1 && !await panelHas(use.sfpModule, '.cable-btn'), 'an alarm badge in the Link column, and no cable test for an optical port');
check(/Module: none inserted/.test(await hwTitle(use.C)) && /DAC-Maker DAC-10G-1M/.test(await hwTitle(use.D)), 'an empty cage says so, a direct-attach cable shows its part', await hwTitle(use.D));
check(!await panelHas(use.D, '.cable-btn') && !await panelHas(use.C, '.cable-btn'), 'optical cages have no cable test, even when empty');

console.log('\n== energy-efficient Ethernet and pause frames ==');
const eeeScenario = scenario('base', 'network');
const [eeeA, eeeB] = [use.A, use.B].map(n => Object.assign(eeeScenario.ports.find(p => p.name === n), { carrier: true, speed: 1000 }));
Object.assign(eeeA, { eee: { enabled: true, active: true }, flow: [] });
Object.assign(eeeB, { eee: { enabled: true, active: false }, flow: ['rx', 'tx'] });
await stage('back to normal', 'network', 'base');
mock.network = eeeScenario;
await refresh();
const linkBadges = async n => (await page.locator(`.port-table tr:has(strong:text-is("${n}")) .neg .badge`).allInnerTexts()).map(t => t.trim()).filter(t => /^(EEE|pause)/.test(t)).join();
check(await linkBadges(use.A) === 'EEE active' && await linkBadges(use.B) === 'pause rx/tx,EEE enabled', 'pause frames and EEE show as badges where they are switched on', `${await linkBadges(use.A)} | ${await linkBadges(use.B)}`);
// The settings of a port whose driver has no EEE show the box disabled; elsewhere it can be ticked.
eeeA.eee = false;
await refresh();
const eeeDisabled = async n => {
  await openPort(n);
  const box = panelOf.locator('.set-check', { hasText: 'Energy-Efficient Ethernet' }).locator('input');
  await box.waitFor();
  const disabled = await box.isDisabled();
  await closePanel();
  return disabled;
};
check(await eeeDisabled(use.A) && !await eeeDisabled(use.B), 'the EEE box is disabled for a driver without EEE and enabled otherwise');
await stage('back to normal', 'network', 'base');

console.log('\n== VLAN tables ==');
await stage('the bridge VLAN table from the kernel', 'network', 'n-vlantable');
check(await page.locator('.vlan-table').count() === 0 && !/VLANs/.test(await text('.card-header')), 'the VLAN tables are not on this page: they are on the VLANs tab of Devices and Interfaces');

console.log('\n== a switch driven through swconfig ==');
await stage('an older board with swconfig', 'network', 'n-swconfig');
const cpuDev = board.conduits[0];
const swcJacks = ['port1', 'port2', 'port3', 'port4', 'port5', ...expect.ports.filter(n => !board.dsa.includes(n) && n !== cpuDev)];
check(/AR8327 switch/.test(await text('.cpu-link')) && (await jackNames()).join() === swcJacks.join(), 'the switch line names it and its user ports are the jack rows (the CPU netdev is not one)', (await jackNames()).join());
const swcPorts = await page.locator('.port-table tbody tr').evaluateAll(rows => rows.filter(r => /^port\d/.test((r.querySelector('strong')?.textContent ?? '').trim())).map(r => /port (\d+)/.exec(r.querySelector('td[title]')?.title ?? '')?.[1]));
check(swcPorts.join() === '1,2,3,4,5' && /CPU port 0/.test(await text('.cpu-link')) && /CPU link [\d.]+ [GM]bit\/s/.test(await text('.cpu-link')), 'switch port numbers, the CPU port and the CPU link follow swconfig', `${swcPorts.join()} | ${await text('.cpu-link')}`);
check(/WAN/.test(await text('.port-table tr:has(strong:text-is("port1")) .port-role')) && (await portClass('port2')).includes('up') && (await portClass('port3')).includes('down'), 'roles from board.json, link state from the switch');
const p2row = page.locator('.port-table tr:has(strong:text-is("port2"))');
check(await p2row.locator('.sparkline').count() === 0 && /no counters/.test(await p2row.locator('.port-rate').first().innerText()), 'a port without counters says so instead of drawing an empty graph', await p2row.locator('.port-rate').first().innerText());
check(await p2row.locator('.status-green').count() === 1 && /100 Mbit\/s half/.test(await p2row.innerText()) && !/total/.test(await p2row.innerText()) && !await panelHas('port2', '.cable-btn, .restart-btn') && (await p2row.innerText()).includes(expect.bridge) && (await p2row.innerText()).includes(`${cpuDev}.1`), 'the port table shows what swconfig reports, no counters, no cable test or restart, and the bridge and VLAN device', await p2row.innerText());
await stage('back to normal', 'network', 'base');
check(await page.locator('.vlan-table').count() === 0 && await jackCount() === livePorts, 'and the DSA board is back');

console.log('\n== cable test (answered by the fixtures: no cable is ever tested) ==');
cableMock = JSON.parse(fs.readFileSync(path.join(out, 'cable.json'), 'utf8'));
// The cable-test button in the side panel of port `n`, the confirmation dialog, and a helper that runs the test of a port.
const cableBtn = n => page.locator(`.fl-drawer.show [data-port="${n}"] .cable-btn`);
const dlg = page.locator('dialog.fl-dialog[open]');
// Runs the cable test of port `n` through the confirmation and waits for its result panel.
const runCable = async n => {
  await openPort(n);
  await cableBtn(n).click();
  await dlg.locator('button:has-text("Run the test")').click();
  await page.locator(`.cable-panel:has-text("Cable test of ${n}")`).locator('table, .text-danger').first().waitFor();
};
check(await page.locator('.port-table .cable-btn').count() === 0, 'the rows have no action buttons of their own: a port\'s actions are in its panel');
await openPort(c1);
check(await cableBtn(c1).count() === 1 && await panelOf.locator('.restart-btn').count() === 1, 'the panel of a twisted-pair port has the cable test and the restart');
await cableBtn(c1).click();
await dlg.waitFor();
if (shots) await page.screenshot({ path: path.join(shots, 'network-cable-test-dialog.png') });
check((await dlg.innerText()).includes(`drops the link on ${c1} for several seconds`) && /your connection to the router/.test(await dlg.innerText()) && cableCalls.length === 0, 'the confirmation says what the test does to a link that is up, and nothing has been asked yet', await dlg.innerText());
await dlg.locator('button:has-text("Cancel")').click();
check(await dlg.count() === 0 && cableCalls.length === 0, 'Cancel runs nothing');
await stage('a link goes down', 'network', 'n-linkdown');
await openPort(c1);
await cableBtn(c1).click();
await dlg.waitFor();
check((await dlg.innerText()).includes(`${c1} has no link, so nothing is interrupted`), 'for a port without link the confirmation says nothing is interrupted', await dlg.innerText());
await dlg.locator('button:has-text("Cancel")').click();
await stage('back to normal', 'network', 'base');
await runCable(c1);
check(cableCalls.join() === c1 && await page.locator('.cable-panel tbody tr').count() === 4 && await page.locator('.cable-panel .badge.bg-success-lt').count() === 4 && /All four pairs are intact/.test(await text('.cable-panel')), 'the result lists the four pairs and says the cable is intact', await text('.cable-panel'));
await refresh();
check(await page.locator('.cable-panel').count() === 1, 'the result survives the next poll');
await page.click('.cable-panel button:has-text("Close")');
check(await page.locator('.cable-panel').count() === 0, 'Close hides it');
await closePanel();
await runCable(c2);
check(await page.locator('.cable-panel .badge.bg-warning-lt:text-is("Open Circuit")').count() === 2 && /enough for 10 and 100 Mbit\/s/.test(await text('.cable-panel')), 'open pairs C and D on a gigabit link are a plain warning', await text('.cable-panel'));
await page.click('.cable-panel button:has-text("Close")');
await closePanel();
await stage('downshifted link', 'network', 'n-downshift');
check(/A cable test in the port's panel shows which pair is at fault/.test(await text('.net-health')), 'a downshifted link points to the cable test');
await runCable(c2);
check(/cannot carry 1 Gbit\/s/.test(await text('.cable-panel')) && /Pairs A and B are intact and C and D are open/.test(await text('.cable-panel')), 'on a downshifted link open C and D are named as the reason', await text('.cable-panel'));
await page.click('.cable-panel button:has-text("Close")');
await closePanel();
await runCable(c3);
check(await page.locator('.cable-panel .badge.bg-danger-lt:text-is("Short within Pair")').count() === 1 && /fault at about 12\.5 m/.test(await text('.cable-panel')), 'a fault is shown with its distance', await text('.cable-panel'));
await page.click('.cable-panel button:has-text("Close")');
await closePanel();
await runCable(c4);
check(/does not support cable testing/.test(await text('.cable-panel')), 'a PHY that cannot test is told so', await text('.cable-panel'));
await page.click('.cable-panel button:has-text("Close")');
await closePanel();
await runCable(c5);
check(/did not complete: something odd happened/.test(await text('.cable-panel')), 'output that is not a result is an error');
await page.click('.cable-panel button:has-text("Close")');
await closePanel();
check(cableCalls.join() === [c1, c2, c2, c3, c4, c5].join() && unsafeCable.length === 0, 'every test went to the mock, none to the router', cableCalls.join());
// A port that the plugin has found cannot be tested loses its button.
const noTest = scenario('base', 'network');
noTest.ports.find(p => p.name === c4).cable_test = false;
mock.network = noTest;
await refresh();
await openPort(c4);
check(await cableBtn(c4).count() === 0, 'a port known not to support the test has no button');
await closePanel();
await openPort(c5);
check(await cableBtn(c5).count() === 1, 'and the others keep theirs');
await closePanel();
// A link change since the page was opened turns the port amber; Acknowledge in its panel clears it.
const flapped = scenario('base', 'network');
flapped.ports.find(p => p.name === c5).carrier_changes += 100;
mock.network = flapped;
await refresh();
await openPort(c5);
check((await portClass(c5)).includes('warn') && /changed link state/.test(await panelOf.innerText()), 'a port whose link changed is amber and its panel says so', await panelOf.innerText());
await panelOf.locator('.ack-btn').click();
await page.waitForTimeout(400);
check(!(await portClass(c5)).includes('warn') && await panelOf.locator('.ack-btn').count() === 0, 'Acknowledge clears the warning', await portClass(c5));
await closePanel();
// A login that may read but not run the actions sees no buttons.
const ro = await ctx.newPage();
await ro.route('**/ubus', handleUbus);
await ro.addInitScript(([id]) => {
  sessionStorage.setItem('sid', id);
  sessionStorage.setItem('acls', JSON.stringify({ ubus: { 'flab.network': ['status'], system: ['board', 'info'], service: ['list'], session: ['access', 'destroy'], 'network.interface': ['dump'] } }));
}, [sid]);
await ro.goto(`${baseUrl}#network`);
await ro.waitForSelector('.port-ic');
check(await ro.locator('.port-table .port-set-btn').count() === 0, 'a login that may neither change the settings nor run the actions has no panel buttons');
await ro.close();
cableMock = null;
await stage('back to normal', 'network', 'base');

console.log('\n== live throughput ==');
mock.network = scenario('base', 'network');
tick = (plugin, d) => { if (plugin === 'network') for (const p of d.ports) { p.stats.rx_bytes += 5_000_000; p.stats.tx_bytes += 1_000_000; } };
await refresh(); await refresh(); await refresh();
check(/^↓ [1-9]/.test(await tile(1)) && !/0 bit/.test((await tile(1)).split('\n')[0]), 'throughput tile shows a measured rate', await tile(1));
check((await page.locator('.port-table tr:has(.port-ic.up) .port-rate').allInnerTexts()).some(t => /Mbit\/s/.test(t)), 'port rows show live rates', (await page.locator('.port-table tr:has(.port-ic.up) .port-rate').allInnerTexts()).join(' | '));
tick = null;
check((await page.locator('.tile .label').allTextContents()).join() === 'Ports linked,Live throughput,Errors & drops,Link speed' && /Gbit\/s|Mbit\/s/.test(await tile(3)), 'four stat cards: ports linked, live throughput, errors and drops and the link speeds', (await page.locator('.tile .label').allTextContents()).join());

console.log('\n== port settings (the side panel) ==');
await stage('back to normal', 'network', 'base');
const gear = n => portRow(n).locator('.port-set-btn');
const drawer = page.locator('.fl-drawer.show');
check(await gear(use.A).count() === 1 && await gear(board.wan).count() === 1 && (await Promise.all(board.conduits.map(c => gear(c).count()))).every(n => n === 0), 'every front-panel port has a cogwheel, the internal CPU links have none');
await gear(use.A).click();
await drawer.waitFor();
check((await drawer.locator('.fl-drawer-title').innerText()).includes(use.A) && await drawer.locator('.ne-form').count() >= 1 && await page.locator(`#port-row-${use.A}.table-active`).count() === 1, 'the cogwheel opens the port\'s settings in the side panel and marks its row', await drawer.locator('.fl-drawer-title').innerText());
await refresh();
check(await drawer.count() === 1 && await drawer.locator('.ne-form').count() >= 1, 'the panel survives the next poll');
await page.goBack();
await page.waitForTimeout(600);
check(await drawer.count() === 0 && (await page.evaluate(() => location.hash)) === '#network' && await page.locator('.port-table tr.table-active').count() === 0, 'Back closes the panel and stays on the page');
await portRow(use.B).locator('.port-id').click();
await drawer.waitFor();
check((await drawer.locator('.fl-drawer-title').innerText()).includes(use.B), 'a click on the row opens the panel too', await drawer.locator('.fl-drawer-title').innerText());
await drawer.locator('.btn-close').click();
await page.waitForTimeout(600);
check(await drawer.count() === 0 && await page.locator('.port-table tr.table-active').count() === 0, 'closing the panel unmarks the row');
//#endregion

//#region Bridges on the Devices and Interfaces board
await page.evaluate(() => { location.hash = '#interfaces'; });
await page.waitForSelector('.nb-card');
console.log('\n== bridges: live router (pass-through) ==');
mock.network = null;
await refresh();
// The live information of the bridge `name` as the bridge panel builds it (bridgelive.js), made from the status the page gets now (the mocked
// scenario or the router) and shown in a box at the end of <body>; returns the box.
const bridgeLive = async name => {
  await page.evaluate(async n => {
    document.getElementById('bl-test')?.remove();
    const id = sessionStorage.getItem('sid');
    // One ubus call from the page, through the session (the test's route answers it with the scenario).
    const call = async obj => (await (await fetch('/ubus', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [id, obj, 'status', {}] }) })).json()).result?.[1];
    const [net, mesh] = await Promise.all([call('flab.network'), call('flab.mesh')]);
    const { bridgeLive: build } = await import(new URL('js/pages/interfaces/bridgelive.js', document.baseURI));
    const box = document.createElement('div');
    box.id = 'bl-test';
    const node = build(net, mesh, n);
    if (node) box.append(node);
    document.body.append(box);
  }, name);
  return page.locator('#bl-test');
};
// The names of the bridge cards of the devices lane (bridges come first).
const bridgeCards = () => page.locator('.nb-lane-devices .nb-card:has(.badge:text-is("bridge")) .nb-name').allInnerTexts();
const lanBridgeName = (await bridgeCards())[0];
check(await page.locator('.port-table').count() === 0 && lanBridgeName && await page.locator('.nb-lane-devices .nb-card:has(.badge:text-is("bridge"))').count() >= 1, 'the bridge card is drawn on the board, no port table on this page', String(lanBridgeName));
check(await (await bridgeLive(lanBridgeName)).locator('.bl-member').count() >= 3, 'the bridge information lists the member ports');
check(await bridgeLive('no-such-bridge').then(b => b.locator('.bl').count()) === 0, 'a bridge the router does not have gives no live information');

await stage('this bridge becomes STP root', 'network', 'n-root');
check(await (await bridgeLive(lanBridgeName)).locator('.bl-stp.root').count() === 1 && /spanning-tree root/.test(await text('#bl-test .bl-stp.root')) && /STP root/.test(await text('#bl-test .bl-head')), 'the bridge information says it is the root');
await stage('mesh peers from the capture', 'mesh', 'base');
check(await (await bridgeLive(lanBridgeName)).locator('.bl-stp.root .bl-peer').count() >= 1 && /^([0-9a-f]{2}:){5}[0-9a-f]{2}/.test(await text('#bl-test .bl-stp.root .bl-peer')) && (await text('#bl-test .bl-stp.root .bl-peer')).includes(`via ${expect.mesh.ifname}`) && /ESTAB/.test(await text('#bl-test .bl-stp.root .bl-peer')), 'the root bridge lists the mesh peers that reach the network through it', await text('#bl-test .bl-stp.root'));
check(/Mesh/.test(await text('#bl-test .bl-member')) && /\d+ peers?/.test(await text('#bl-test .bl-member')), 'a mesh member port is labeled Mesh with its number of peers', await text('#bl-test .bl-member'));
await stage('back to the live router', 'mesh', null);

await stage('kernel spanning tree with a root elsewhere', 'network', 'n-kstp');
const kLive = await bridgeLive(lanBridgeName);
check(await kLive.locator('.bl-stp:not(.root):not(.off)').count() === 1 && /Root bridge/.test(await kLive.locator('.bl-stp').innerText()) && (await kLive.locator('.bl-stp').innerText()).includes(`via ${use.A}`) && /STP: not root/.test(await kLive.locator('.bl-head').innerText()), 'the bridge information shows the root and the port leading to it', await kLive.innerText());

await stage('spanning tree in user space', 'network', 'n-ustp');
const uLive = await bridgeLive(lanBridgeName);
check(await uLive.locator('.bl-stp.root, .bl-stp.off').count() === 0 && /runs in user space/.test(await uLive.locator('.bl-stp').innerText()) && /STP on/.test(await uLive.locator('.bl-head').innerText()) && !/STP root|STP: not root/.test(await uLive.locator('.bl-head').innerText()) && !/Root bridge/.test(await uLive.locator('.bl-stp').innerText()), 'user-space spanning tree claims no root and no role', await uLive.innerText());
await page.evaluate(() => document.getElementById('bl-test')?.remove());
const bridgeDrawer = page.locator('.fl-drawer.show');
await page.locator('.nb-lane-devices .nb-card:has(.badge:text-is("bridge"))').first().click();
const stpTopic = bridgeDrawer.locator('.np-topic:has(.np-topic-title:text-is("Spanning tree"))');
await stpTopic.waitFor();
const stpText = await stpTopic.textContent();
check(/Not reported: spanning tree runs in user space/.test(stpText) && !/This bridge is the root|Not the root/.test(stpText) && await stpTopic.locator('.badge:text-is("on")').count() >= 1, 'the bridge panel says the role is not reported', stpText);
await bridgeDrawer.locator('.btn-close').click();
await page.waitForTimeout(600);

await stage('blocked port and topology change', 'network', 'n-blocked');
check(/blocked by spanning tree/.test(await text('.net-health')), 'health banner reports the blocked port', await text('.net-health'));
check(/topology change/.test(await text('.net-health')) && /topology change/.test(await (await bridgeLive(lanBridgeName)).innerText()), 'the topology change is reported in the banner and on the bridge');

await stage('STP switched off', 'network', 'n-nostp');
check(/STP off/.test(await (await bridgeLive(lanBridgeName)).innerText()) && await page.locator('#bl-test .bl-stp.off').count() === 1, 'the bridge shows STP off');

await stage('second bridge appears', 'network', 'n-newbridge');
check(await bridgeCards().then(n => n.length) === 2 && /br-guest/.test((await bridgeCards()).join()), 'a second bridge card appears on the board');
check(/2 bridges/.test(await page.locator('.tile .sub').nth(2).innerText()), 'the Devices stat card counts two bridges', await page.locator('.tile .sub').nth(2).innerText());

await stage('router reports no devices', 'network', 'n-nodevices');
const keptBridge = page.locator('.nb-lane-devices .nb-card:has(.badge:text-is("bridge"))');
check(await keptBridge.count() === 1 && /not present/.test(await keptBridge.first().innerText()), 'the configured bridge stays on the board, marked not present');

await stage('back to normal', 'network', 'base');
check(await bridgeCards().then(n => n.length) === 1, 'the bridge is back');
await page.evaluate(() => document.getElementById('bl-test')?.remove());
//#endregion

//#region Devices and Interfaces board
console.log('\n== interfaces: live router (pass-through) ==');
mock.network = null;
await refresh();
// The board card of the interface `n`.
const ifCard = n => page.locator(`.nb-lane-interfaces .nb-card:has(.nb-name:text-is("${n}"))`);
// The board cards of a lane that are highlighted as connected to what the mouse is over.
const related = lane => page.locator(`.nb-lane-${lane} .nb-card.nb-rel`);
check(await page.locator('.port-table').count() === 0 && await page.locator('#bl-test').count() === 0, 'no port table on this page');
await ifCard('lan').hover();
check((await ifCard('lan').innerText()).includes(`on ${expect.bridge}`) && await related('ports').count() >= 3 && await related('devices').count() >= 1, 'lan sits on the bridge, which groups ports and Wi-Fi: hovering it highlights them');
check(/radio\d/.test(await text('.nb-lane-ports .nb-radio')) && await page.locator('.nb-lane-ports .nb-radio .nb-chip').count() >= 1, 'Wi-Fi interfaces are grouped in the card of the radio they are on');
check(await page.locator('.nb-lane-ports a.nb-chip[href="#radios"]').count() >= 2, 'the mesh interface and the Wi-Fi interfaces are chips that link to the Wi-Fi radios page, where they are configured');
check(/wi-fi/i.test(await text('.tile')) && /radios up · \d+ interface/.test(await text('.tile')), 'the Wi-Fi stat card counts radios and wireless interfaces');
const wanVlan = expect.wanVlan;
check(wanVlan && /pppoe-wan/.test(await ifCard('wan').innerText()) && (await ifCard('wan').innerText()).includes(`on ${wanVlan.device}`) && (await text('.nb-lane-devices')).includes(`VLAN ${wanVlan.vid} on ${wanVlan.parent}`), 'wan is PPPoE over a VLAN on the WAN port', JSON.stringify(wanVlan));
check(/on the PPPoE session of wan/.test(await ifCard('wan6').innerText()) && /shared/.test(await ifCard('wan6').innerText()), 'wan6 is shown riding on the PPPoE session of wan');
check(/runs over wan/.test(await ifCard('xfrm0').innerText()), 'the IPsec interface runs over wan');
check(/^\d+ \/ \d+$/.test(await tile(0)), 'interfaces-up tile', await tile(0));
check(await before('.nb-legend', '.nb') && /Hover a card/.test(await text('.nb-legend')), 'the one-line caption is above the board');
await ifCard('lan100').hover();
check(await related('ports').count() >= 3 && (await text('.nb-lane-devices .nb-rel')).includes(`VLAN 100 on ${expect.bridge}`), 'lan100 sits on the same ports through the VLAN 100 device on the bridge');
await page.mouse.move(0, 0);
const zoneCard = n => page.locator(`.nb-lane-zones .nb-card:has(.nb-name:text-is("${n}"))`);
check(/\blan\b/.test(await zoneCard('lan').innerText()) && /DHCP/.test(await zoneCard('lan').innerText()), 'zone and DHCP service of lan');
check(/\bwan\b/.test(await zoneCard('wan').innerText()) && /NAT/.test(await zoneCard('wan').innerText()), 'the WAN zone is shown with NAT');
check(/xfrm0/.test(await zoneCard('vpn').innerText()) && /wg0/.test(await zoneCard('wg').innerText()), 'tunnel interfaces are listed in their firewall zone');
check(/route\s+10\.0\.0\.0\/8 via/.test(await ifCard('voip').textContent()) && /route\s+192\.168\.8\.0\/24 on link/.test(await ifCard('wg0').textContent()), 'static routes are listed under their interface (on-link ones say so)');
check(/prefix\s+[0-9a-f:]+\/60/.test(await ifCard('lan').textContent()), 'delegated prefixes are listed');

await stage('router reports no devices', 'network', 'n-nodevices');
check(await page.locator(`.nb-lane-devices .nb-card:has-text("${expect.bridge}")`).count() >= 1 && /not present|does not describe/.test(await text('.nb-lane-devices')), 'a device the router no longer reports is kept (marked not present, or as an unknown device), not dropped', await text('.nb-lane-devices'));

await stage('back to normal', 'network', 'base');

await stage('a Wi-Fi interface on a network that does not exist', 'radio', 'r-newssid');
check(/guest_2g.*not attached to any network interface/.test(await text('.net-health')), 'findings name the unattached wireless interface', await text('.net-health'));
await stage('radios back to the live router', 'radio', null);
check(!/not attached to any network interface/.test(await text('.net-health')), 'the finding is gone again');
//#endregion

//#region Mesh points on the Wi-Fi radios page
await page.evaluate(() => { location.hash = '#radios'; });
await page.waitForSelector('.rd-card');
await showAllRadioPanels();
console.log('\n== mesh points on the Wi-Fi radios page: live router (pass-through) ==');
mock.mesh = null; mock.network = null;
await refresh();
const meshTiles = () => page.locator('.tile:has(.label:text-is("Mesh peers")) .value');
// The row of the mesh point in the Wireless networks section, and its panel: the peers, paths and parameters are on the panel's Status tab.
const meshRow = page.locator('#rd-panel-networks tr, #rd-panel-networks .rd-net').filter({ hasText: /mesh/i }).filter({ has: page.locator('.net-set-btn') }).first();
const radioDrawer = page.locator('.fl-drawer.show');
const openMeshStatus = async () => {
  await meshRow.locator('.net-set-btn').click();
  await radioDrawer.waitFor();
  await radioDrawer.locator('.wf-tabs .nav-link:text-is("Status")').click();
};
const meshText = () => radioDrawer.locator('.mesh-live').innerText();
check(await meshRow.count() === 1, 'the mesh point of a radio is a row of the Wireless networks section, from the live router');
await openMeshStatus();
check(await radioDrawer.locator('.mesh-live .mesh-table').count() >= 2, 'its panel holds the peers and paths tables on the Status tab, from the live router');
check(await meshTiles().count() === 1, 'a mesh peers stat card');

await stage('a second peer, one not established', 'mesh', 'm-twopeers');
check(await radioDrawer.locator('.mesh-table').first().locator('tbody tr').count() === 2, 'two peer rows');
check(await meshTiles().innerText() === '1 / 2', 'mesh peers card counts 1 of 2', await meshTiles().innerText());
check(/not established/.test(await text('.net-health')), 'the findings of the radio name the peer that is not established', await text('.net-health'));
check(await radioDrawer.locator('.mesh-table').nth(1).locator('tbody tr').count() >= 2, 'mesh paths listed, including multi-hop and unresolved ones');

await stage('a weak, lossy link', 'mesh', 'm-weak');
check(/weak link/.test(await text('.net-health')) && /failed/.test(await text('.net-health')), 'weak signal and transmission failures reported', await text('.net-health'));

await stage('forwarding switched off', 'mesh', 'm-fwdoff');
check(/forwarding is off/.test(await text('.net-health')) && /forwarding\s*off/i.test(await meshText()), 'forwarding off is called out and listed with the parameters in force', await text('.net-health'));

await stage('no peers', 'mesh', 'm-nopeer');
check(/no mesh peer/.test(await text('.net-health')), 'no peers is reported');

await stage('mesh interface not running', 'mesh', 'm-down');
check(/not running/.test(await text('.net-health')) && /not running, so there are no peers/.test(await radioDrawer.innerText()), 'a mesh point that is down is shown as such');

await radioDrawer.locator('.btn-close').click();
await stage('no mesh configured', 'mesh', 'm-nomesh');
check(await page.locator('.mesh-live').count() === 0 && await meshTiles().count() === 0, 'without a mesh status there is no mesh live part and no mesh stat card');

await stage('back to normal', 'mesh', 'base');
check(await meshRow.count() === 1 && await meshTiles().count() === 1, 'the mesh point is back');
// What the mesh panel says about the bridge the mesh is a port of.
await openMeshStatus();
await stage('a mesh port under kernel spanning tree', 'network', 'n-kstp');
check((await radioDrawer.innerText()).includes(`This mesh port is a member of ${expect.bridge} (`), 'the mesh panel names the bridge and the port\'s role', await radioDrawer.innerText());
await stage('a mesh port under user-space spanning tree', 'network', 'n-ustp');
check((await radioDrawer.innerText()).includes(`This mesh port is a member of ${expect.bridge}.`) && !/spanning-tree root|root port/.test(await radioDrawer.innerText()), 'under user-space spanning tree it claims no role', await radioDrawer.innerText());
await radioDrawer.locator('.btn-close').click();
mock.network = null;
//#endregion
//#region WireGuard page
await page.evaluate(() => { location.hash = '#wireguard'; });
await page.waitForSelector('.wg-card');
console.log('\n== wireguard: live router (pass-through) ==');
mock.wireguard = null;
await refresh();
check(await page.locator('.wg-table tbody tr').count() >= 2, 'peers listed from the live router');
check(/^\d+ \/ \d+$/.test(await tile(0)) && /^\d+ \/ \d+$/.test(await tile(1)) && (await plain('.tile .label')) === 'Interfaces up\nPeers connected\nLatest handshake\nTraffic now', 'stat cards: interfaces up, peers connected, latest handshake and traffic', `${await tile(0)} | ${await tile(1)} | ${await plain('.tile .label')}`);
check(await page.locator('.wg-table .text-primary').count() >= 1 && /site-to-site/.test(await plain('.wg-table')) && /client/.test(await plain('.wg-table')), 'a network behind a peer is marked as a site, single hosts as clients');
check(!/CANARY|private/i.test(await text('main')), 'no key material on the page');

await stage('one site peer connected', 'wireguard', 'base');
const wgRows = await page.locator('.wg-table tbody tr').count();
check(/^1 \/ \d+$/.test(await tile(1)) && /healthy|has not connected/.test(await text('.net-health')), 'one connected peer', await tile(1));

await stage('peer silent for a long time', 'wireguard', 'w-stale');
check(/^0 \/ \d+$/.test(await tile(1)) && /last handshake .* ago/.test(await text('.net-health')), 'a stale handshake is called out', `${await tile(1)} ${await text('.net-health')}`);
check(/no recent handshake/.test(await plain('.wg-table')), 'the peer shows as not recently connected');

await stage('interface not running', 'wireguard', 'w-down');
check(await page.locator('.wg-card:has(.card-header .badge.bg-danger-lt:text-is("down"))').count() === 1 && /configured but not running/.test(await text('.net-health')) && /not loaded/.test(await plain('.wg-table')), 'a WireGuard interface that is down is shown as such', await text('.net-health'));

await stage('a peer added at run time', 'wireguard', 'w-newpeer');
check(await page.locator('.wg-table tbody tr').count() === wgRows + 1 && /not in the configuration/.test(await plain('.wg-table')) && /203\.0\.113\.7:51820/.test(await plain('.wg-table')), 'a peer the configuration does not know is listed and flagged');

await stage('routes for a site not installed', 'wireguard', 'w-noroutes');
check(/route_allowed_ips is off/.test(await text('.net-health')) && /routes not installed/.test(await plain('.wg-table')), 'a site peer without routes is warned about', await text('.net-health'));

await stage('interface without a firewall zone', 'wireguard', 'w-nozone');
check(/no firewall zone/.test(await text('.net-health')) && /no firewall zone/.test(await plain('.wg-card .card-header')), 'a missing firewall zone is warned about');

await stage('no WireGuard at all', 'wireguard', 'w-nowg');
check(await page.locator('.wg-card').count() === 0 && /No WireGuard interface/.test(await text('main')), 'empty state when WireGuard is not configured');

console.log('\n== wireguard: live traffic ==');
mock.wireguard = scenario('base', 'wireguard');
tick = (plugin, d) => { if (plugin === 'wireguard') for (const i of d.interfaces) for (const p of i.peers) if (p.state === 'connected') { p.rx_bytes += 3_000_000; p.tx_bytes += 500_000; } };
await refresh(); await refresh(); await refresh();
check(/Mbit\/s|kbit\/s/.test(await plain('.wg-table tbody')) && /[1-9]/.test((await tile(3)).split('\n')[0]) && !/^0 bit/.test(await tile(3)), 'peer traffic shows a measured rate', await tile(3));
await stage('back to the live router', 'wireguard', null);
//#endregion

//#region Firewall page
// Firewall uses Tabler's settings layout (core/sections.js) with Zones first; unhide its panels so the checks below can inspect all of them together.
await page.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('section.fw-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; });
await page.evaluate(() => { location.hash = '#firewall'; });
await page.waitForSelector('.fwm');
console.log('\n== firewall: live router (pass-through) ==');
mock.firewall = null;
await refresh();
const zoneNames = (await page.locator('.fwm thead th').allTextContents()).slice(1).map(s => s.trim()).filter(s => s !== 'Router');
check(zoneNames.length >= 2 && await page.locator('.fwm tbody tr').count() === zoneNames.length + 1, 'the matrix has the router plus every zone', zoneNames.join());
check(await before('#fw-panel-zones .card-body.border-bottom', '#fw-panel-zones .fw-table') && /ACCEPT.*REJECT.*DROP/.test(await plain('#fw-panel-zones .card-body.border-bottom')) && /Input policy/.test(await plain('#fw-panel-zones thead')), 'the zones card explains ACCEPT/REJECT/DROP defaults above the table, and the columns say "policy"');
check(await page.locator('.fwm-open').count() >= 3 && await page.locator('.fwm-partial').count() >= 1 && await page.locator('.fwm-closed').count() >= 1, 'open, partial and closed cells');
check(await page.locator('#fw-panel-matrix .legend-list').count() === 1 && await before('#fw-panel-matrix .legend-list', '.fwm'), 'the matrix legend is above the matrix');
check(await page.locator('.fw-table').count() >= 3 && /Zones/.test(await text('.card-header')) && /Traffic rules/.test(await text('.card-header')), 'zones, rules and port-forward tables');
check(await page.locator('.fw-table').nth(1).locator('tbody tr').count() >= 10, 'the traffic rules are listed', String(await page.locator('.fw-table').nth(1).locator('tbody tr').count()));
check(!/Reachable from the Internet/.test(await text('.card-header')) && /UDP 51820/.test(await plain('#fw-panel-rules')), 'what is open to the Internet is read from the rules (the WireGuard port), with no table of its own');
check(/^\d+ \/ \d+$/.test(await tile(1)) && /^\d+$/.test((await tile(0)).trim()), 'summary tiles', `${await tile(0)} ${await tile(1)}`);

await stage('a port forward from the Internet', 'firewall', 'f-redirect');
check(await tile(2) === '1' && /Web/.test(await text('.fw-table')) && /8080/.test(await text('.fw-table')) && /192\.168\.1\.10:80/.test(await text('.fw-table')), 'the port forward is listed with what it forwards to');
check(/Port forwards and NAT/.test(await text('.card-header')) && /port forward/i.test(await text('main')), 'and the port forwards card lists it');
check(/7/.test(await text('.fw-table tbody')) , 'its hit counter is shown');

await stage('Internet-facing zone wide open', 'firewall', 'f-exposed');
check(/accepts all traffic to the router/.test(await text('.net-health')) && /Open-All accepts every TCP\/UDP port/.test(await text('.net-health')) && await page.locator('.net-health.bad').count() === 1, 'an open WAN is a red finding', await text('.net-health'));

await stage('a disabled rule', 'firewall', 'f-disabled');
check(/1 rule is disabled: Allow-Ping/.test(await text('.net-health')) && await page.locator('#fw-panel-rules tr.opacity-50').count() === 1, 'a disabled rule is grayed out and reported');

await stage('an unnamed rule', 'firewall', 'f-anonymous');
check(/@rule\[\d+\]/.test(await text('.fw-table')) && /unnamed/.test(await text('.fw-table')) && /TCP 2222/.test(await text('.fw-table')), 'an unnamed rule is listed by its position');

await stage('an interface in no zone', 'firewall', 'f-unzoned');
check(/lan100 is in no firewall zone/.test(await text('.net-health')), 'an unzoned interface is reported');

await stage('connection table nearly full', 'firewall', 'f-conntrack');
check(/Connection tracking is \d+ % full/.test(await text('.net-health')) && /text-warning/.test(await page.locator('.tile .value').nth(4).getAttribute('class')), 'a nearly full connection table is reported');

await stage('firewall not loaded', 'firewall', 'f-stopped');
check(/not loaded/.test(await text('.net-health')) && await page.locator('.net-health.bad').count() === 1, 'a stopped firewall is a red finding');

console.log('\n== firewall: live counters ==');
mock.firewall = scenario('base', 'firewall');
tick = (plugin, d) => { if (plugin === 'firewall') { for (const r of d.rules) if (r.hits) { r.hits.packets += 50; r.hits.bytes += 5000; } for (const z of d.zones) if (z.blocked_from) { z.blocked_from.packets += 200; z.blocked_from.bytes += 20000; } } };
await refresh(); await refresh(); await refresh();
check(await page.locator('#fw-panel-zones td .text-success').count() >= 1 && /pkt\/s/.test(await plain('#fw-panel-zones td .text-success')), 'zones show a live rate of turned-away packets', await plain('#fw-panel-zones td .text-success'));
check(await page.locator('.fw-table .status-dot-animated').count() >= 1, 'rules with traffic show an activity dot');
check(/pkt\/s/.test(await tile(3)) || /pkt\/s/.test(await text('.tile')), 'the summary tile shows the rate');
await stage('back to the live router', 'firewall', null);
//#endregion

//#region Logs page
await page.evaluate(() => { location.hash = '#logs'; });
await page.waitForSelector('.log-table');
console.log('\n== logs: live router (pass-through) ==');
mock.logs = null;
await refresh();
// The rows of the log table.
const logRows = () => page.locator('.log-table tbody tr');
// Whether the log pane is scrolled to (within 30 px of) its bottom.
const atBottom = () => page.evaluate(() => { const p = document.querySelector('.log-pane'); return p.scrollHeight - p.scrollTop - p.clientHeight < 30; });
// Picks `value` in the toolbar select with the given title.
const choose = (title, value) => page.selectOption(`select[title="${title}"]`, value);
const LEVEL = 'Hide entries below this severity', PROGRAM = 'Show one source only', LINES = 'How many of the newest lines to load';
check(await logRows().count() >= 20, 'system log entries from the live router', String(await logRows().count()));
check(await before('.log-legend', '.log-pane') && /System log \(logread\)/.test(await text('.card-header')) && /logd/.test(await text('.log-legend')) && await before('.log-pane', '.log-pane + .card-footer') && /<redacted>/.test(await plain('.log-pane + .card-footer')), 'the legend sits above the entries and the note about redaction under them');
check(/^\d+ \/ \d+$/.test(await tile(0)) && (await plain('.tile .label')) === 'Entries shown\nErrors\nWarnings\nNewest entry', 'stat cards: entries shown, errors, warnings and the newest entry', `${await tile(0)} | ${await plain('.tile .label')}`);
check(await atBottom(), 'the newest entries are in view: the pane opens scrolled to the bottom');

await page.evaluate(() => { document.querySelector('.log-pane').scrollTop = 0; });
await page.waitForTimeout(200);
await refresh();
check(!(await atBottom()), 'after scrolling up the view stays where it is on refresh');
await page.click('button:has-text("Newest")');
await page.waitForTimeout(300);
check(await atBottom(), 'Newest jumps back to the newest entry and resumes following');

await choose(LINES, '200');
await page.waitForTimeout(900);
check(await logRows().count() <= 200, 'asking for 200 lines loads at most 200', String(await logRows().count()));
await choose(LINES, '500');

await selectView(page, 'Kernel log');
await page.waitForTimeout(900);
check(/Kernel log \(dmesg\)/.test(await text('.card-header')) && /kernel ring buffer/.test(await text('.log-legend')) && (await page.locator('.log-origin').allInnerTexts()).every(t => t.trim() === 'kernel') && await logRows().count() > 10, 'the kernel log: every entry comes from the kernel');
await selectView(page, 'System log');
await page.waitForTimeout(900);

console.log('\n== logs: filtering and states ==');
await stage('the captured system log', 'logs', 'base');
const total = await logRows().count();
await choose(LEVEL, 'err');
check(await logRows().count() < total && await page.locator('.log-table tbody tr:not(.lv-err)').count() === 0, 'the level filter keeps only errors', `${await logRows().count()} of ${total}`);
await choose(LEVEL, 'all');
await page.fill('.search input', 'dropbear');
check(await logRows().count() > 0 && (await page.locator('.log-origin').allInnerTexts()).every(t => /dropbear/.test(t)) && /^\d+ \/ \d+$/.test(await tile(0)) && (await text('.tile')).includes('matching the filter'), 'the text filter narrows the entries and says so', await tile(0));
await page.fill('.search input', 'zzz-no-such-text');
check(await logRows().count() === 0 && /No entries match the filter/.test(await text('main')), 'a filter that matches nothing says so');
await page.fill('.search input', '');
await choose(PROGRAM, 'dropbear');
check(await logRows().count() > 0 && (await page.locator('.log-origin').allInnerTexts()).every(t => /^dropbear/.test(t)), 'the source filter shows one program');
await choose(PROGRAM, 'all');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download")')]);
check(dl.suggestedFilename() === 'system-log.txt', 'Download saves the entries as a text file', dl.suggestedFilename());

await stage('a secret and odd lines', 'logs', 'l-odd');
const odd = await text('.log-table');
check(!odd.includes('CANARY') && /password=<redacted>/.test(odd), 'a redacted secret is shown as <redacted>, never the value');
check(await page.locator('.log-table tr.lv-none').count() >= 1 && /kept whole/.test(await text('.log-table tr.lv-none')), 'a line without a header is shown whole, dimmed');
check(await page.locator('.log-table tr.lv-err.table-danger').count() >= 1 && await page.locator('.log-table tr.lv-err .badge.bg-danger-lt').count() >= 1, 'errors are tinted and carry a red level badge');

await stage('an empty log', 'logs', 'l-empty');
check(await page.locator('.log-table').count() === 0 && /The log is empty/.test(await text('main')), 'an empty log has an empty state');
await stage('back to the live router', 'logs', null);
//#endregion

//#region Wireless networks on the Wi-Fi radios page
await page.evaluate(() => { location.hash = '#radios'; });
await page.waitForSelector('.rd-card');
await showAllRadioPanels();

console.log('\n== wireless networks: live router (pass-through) ==');
mock.radio = null;
await refresh();
// The networks of every radio are the rows of the Wireless networks section (one per wireless interface of the configuration).
const networkRows = () => page.locator('#rd-panel-networks tr[id^=\"net-row-\"]').count();
check(await page.locator('.rd-radio').count() >= 1, 'a card per radio drawn from the live router');
check(await networkRows() >= 1, 'the Wireless networks section lists the networks of every radio');
check(await page.locator('.rd-card a[href="#mesh"], .rd-card a[href="#wifi"]').count() === 0, 'no link to the Wi-Fi or Mesh pages: the networks and the mesh points are on the page');
check(await page.locator('details.legend').count() === 0 && await page.locator('.fixed-grid').count() === 0, 'the client tables and their legend are not here: they are on the Connected devices tab');

await stage('base radios', 'radio', 'base');
const baseNets = await networkRows();
await stage('new SSID', 'radio', 'r-newssid');
check(await networkRows() === baseNets && await page.locator('.rd-radio').count() >= 1, 'a wireless interface that only the status reports adds no row: the table is the configuration, and the page keeps working', String(baseNets));
//#endregion
//#region Wi-Fi radios page
await page.waitForSelector('.rd-hero', { state: 'attached' });
const radiosUp = () => page.locator('.tile:has(.label:text-is("Radios up")) .value').innerText();
const upCount = async () => { const [a, b] = (await radiosUp()).split('/').map(s => Number(s.trim())); return { up: a, total: b }; };
check((await page.locator('.page-title').innerText()).trim() === 'Wi-Fi radios' && await page.locator('.rd-radio .rd-hero').count() >= 1 && await page.locator('.rd-radio .rd-pick, .rd-radio .rd-chan').count() >= 1, 'the Wi-Fi radios page has a section per radio with its live figures and its channels');
check(/guest is an open network/.test(await text('.net-health')), 'open network warned about', await text('.net-health'));

await stage('a radio goes down', 'radio', 'r-down');
const down = await upCount();
check(down.up < down.total && /text-warning/.test(await page.locator('.tile:has(.label:text-is("Radios up")) .value').getAttribute('class')), 'the Radios up card counts one radio less and turns amber', await radiosUp());
check(/not running/.test(await text('.net-health')), 'findings explain it', await text('.net-health'));

await stage('DFS availability check', 'radio', 'r-dfs');
check(/radar channel availability check/.test(await text('.net-health')), 'DFS wait is explained', await text('.net-health'));

await stage('channel change', 'radio', 'r-channel');
const { config: oldChannel, live: newChannel } = expect.channel;
check((await text('.net-health')).includes(`Running on channel ${newChannel} but configured for ${oldChannel}`), 'channel mismatch reported', await text('.net-health'));
check(await page.locator('.rd-chan .chans .bg-primary').filter({ hasText: new RegExp(`^${newChannel}\\b`) }).count() === 1, 'channel strip highlights the new channel');

await stage('radio disabled', 'radio', 'r-disabled');
check(/disabled in the configuration/.test(await text('.net-health')), 'disabled radio explained', await text('.net-health'));

await stage('base radios', 'radio', 'base');

console.log('\n== live channel utilization ==');
mock.radio = scenario('base', 'radio');
tick = (plugin, d) => { if (plugin === 'radio') for (const r of d.radios) if (r.survey) { r.survey.active += 1000; r.survey.busy += 250; r.survey.rx += 100; r.survey.tx += 50; } };
await refresh(); await refresh(); await refresh();
check(/25\.0 %/.test(await text('.rd-air .h2')), 'airtime counters become a utilization percentage', await text('.rd-air .h2'));
//#endregion

check(unsafeCable.length === 0, 'no cable test reached the real router', unsafeCable.join());
check(errors.length === 0, 'no console or page errors', errors.join(' | '));
await browser.close();
if (failed) { console.log(`\n${failed} check(s) FAILED`); process.exit(1); }
console.log('\nall Network / Wi-Fi live-update checks passed');
process.exit(0);
