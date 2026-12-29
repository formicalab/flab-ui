// Browser test for changing a radio's channel on the Wi-Fi radios page. A real browser opens the deployed UI.
// 1. Against the real router, read only: the radio cards show the channel picker built from the router's own
//    channel lists, hovering previews the block a channel would use, and any uci write the page might send in this
//    phase is blocked and fails the test.
// 2. Against a mock of the flab.radio and flab.wifi plugins and a stateful mock of rpcd's `uci` object: the whole
//    editing flow - hover previews, choosing a channel that fits, one that does not, Auto, the review banner and
//    its warnings, a successful save, a change the router does not keep, a radio that does not come back up, a
//    login that may not write, the dark theme and an expired session - WITHOUT touching the router's wireless config.
// Usage: node live.mjs   (env: FLAB_SID and FLAB_ACLS from tests/TestSession.ps1, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import { firePolls, installPollHook, waitRefresh } from '../pw-helpers.mjs';
import path from 'node:path';

const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;
const rootAcls = JSON.parse(process.env.FLAB_ACLS);   // what the session may call, like the ACLs of a real sign-in
const shots = process.env.FLAB_SHOTS;

let failed = 0;
// Prints PASS/FAIL for one condition (with detail on failure) and counts failures for the exit code.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };
// A deep copy of `o`, so each scenario can mutate its own state.
const clone = o => JSON.parse(JSON.stringify(o));

//#region The mock router
// A channel entry like the flab.radio reply's.
const chan = (band, n, flags = {}) => ({ channel: n, freq: (band === '2g' ? 2407 : 5000) + 5 * n, max_power: 23, disabled: false, dfs: Boolean(flags.dfs), no_ir: false });
const BAND5 = [...[36, 40, 44, 48].map(n => chan('5g', n)), ...[52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140].map(n => chan('5g', n, { dfs: true })), ...[149, 153, 157, 161, 165].map(n => chan('5g', n))];
// An access point interface as the plugin reports it.
const ap = (ifname, section) => ({ section, ifname, mode: 'ap', ssid: 'home', networks: ['lan'], encryption: 'sae-mixed', security: 'WPA3', enabled: true, hidden: false, isolate: false, max_clients: null, macfilter: null,
  features: { roaming_11r: true, neighbor_11k: true, bss_transition_11v: true, wps: false, ocv: false, proxy_arp: false, wnm_sleep: false }, up: true, bssid: '94:83:C4:A2:15:C5', bss_status: 'ENABLED', clients: 0, rx_bytes: 1000, tx_bytes: 2000 });
// The mock radios, built fresh for each scenario.
const RADIOS = () => [
  { name: 'radio0', phy: 'phy0', band: '2g', enabled: true, up: true, pending: false, retry_failed: false,
    config: { channel: '6', htmode: 'HE40', country: 'IT', txpower: null, cell_density: 0, noscan: false, legacy_rates: false, beacon_int: null, path: 'platform/soc/18000000.wifi' },
    interfaces: [ap('phy0-ap0', 'ap_2g'), { ...ap('phy0-mesh0', 'mesh_2g'), mode: 'mesh', ssid: 'formicalabmesh' }],
    antennas: { tx: 4, rx: 4 }, standards: ['802.11n', '802.11ax'], channels: Array.from({ length: 13 }, (_, i) => chan('2g', i + 1)),
    live: { channel: 6, freq: 2437, width: 40, center: 2447, txpower: 20 }, survey: { freq: 2437, noise: -92, active: 1000, busy: 100, rx: 50, tx: 20 }, hardware: { hardware: 'MediaTek MT7986', hwmodes: 'ax/n' } },
  { name: 'radio1', phy: 'phy1', band: '5g', enabled: true, up: true, pending: false, retry_failed: false,
    config: { channel: '104', htmode: 'HE160', country: 'IT', txpower: null, cell_density: 0, noscan: true, legacy_rates: false, beacon_int: null, path: 'platform/soc/18000000.wifi+1' },
    interfaces: [ap('phy1-ap0', 'ap_5g')],
    antennas: { tx: 4, rx: 4 }, standards: ['802.11n', '802.11ac', '802.11ax'], channels: BAND5,
    live: { channel: 104, freq: 5520, width: 160, center: 5570, txpower: 23 }, survey: { freq: 5520, noise: -95, active: 1000, busy: 80, rx: 40, tx: 10 }, hardware: { hardware: 'MediaTek MT7986', hwmodes: 'ax/ac/n' } },
];
// The wireless config as the mock holds it: only the radios' own sections (the channel is all the old tests change).
const baseCfg = () => Object.fromEntries(RADIOS().map(r => [r.name, { '.anonymous': false, '.type': 'wifi-device', '.name': r.name, ...r.config, channel: r.config.channel, band: r.band }]));
// The modes each mock radio's hardware reports.
const HTMODES = { radio0: ['HT20', 'HT40', 'HE20', 'HE40'], radio1: ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160', 'HE20', 'HE40', 'HE80', 'HE160'] };

const WRITES = ['set', 'add', 'delete', 'apply', 'confirm', 'rollback', 'revert', 'commit', 'order', 'rename', 'get'];
const mock = { on: false, cfg: baseCfg(), staged: [], restage: [], snapshot: null, calls: [], dropWrites: false, confirmFails: false, expired: false, radioDown: false, unsafe: [], radioCalls: 0 };

// Applies the staged edits to the mock's config, the way rpcd's uci apply does.
function commit() {
  for (const [op, section, option, value] of mock.staged) if (op === 'set') mock.cfg[section][option] = value;
}

// One uci method of the mock: [ubus status, data].
function uci(method, args) {
  if (method === 'get') return [0, { values: clone(args.section ? mock.cfg[args.section] : mock.cfg) }];
  if (method === 'changes') {
    const list = args.config && args.config !== 'wireless' ? [] : mock.staged.map(c => c.slice(0, 4));
    return [0, { changes: args.config ? list : (list.length ? { wireless: list } : {}) }];
  }
  if (method === 'set') { for (const [k, v] of Object.entries(args.values)) mock.staged.push(['set', args.section, k, v]); return [0, {}]; }
  if (method === 'revert') { if (args.config !== 'wireless') return [4]; mock.staged = []; return [0, {}]; }
  if (method === 'apply') {
    mock.snapshot = clone(mock.cfg);
    mock.restage = mock.staged;
    if (!mock.dropWrites) commit();
    mock.staged = [];
    return [0, {}];
  }
  if (method === 'confirm') {
    if (!mock.snapshot) return [5];
    if (mock.confirmFails) { mock.cfg = mock.snapshot; mock.staged = mock.restage; mock.snapshot = null; return [1]; }
    mock.snapshot = null;
    return [0, {}];
  }
  if (method === 'rollback') {
    if (!mock.snapshot) return [5];
    mock.cfg = mock.snapshot; mock.staged = mock.restage; mock.snapshot = null;
    return [0, {}];
  }
  return [0, {}];
}

// The center frequency of the block a radio runs on when it is on channel `c`, for the widths this test uses:
// 40 MHz on 2.4 GHz is the channel plus the one four above it (channels 1-6) or below it (7-13), as netifd decides;
// 160 MHz on 5 GHz is 36-64 or 100-128.
const centerOf = (r, c) => r.band === '2g' ? c.freq + (c.channel < 7 ? 10 : -10) : c.channel <= 64 ? 5250 : 5570;

// The flab.radio reply from the mock config: what is configured is reported, and the radio runs on that channel.
function radioStatus() {
  mock.radioCalls++;
  const radios = RADIOS().map(r => {
    const channel = mock.cfg[r.name].channel;
    r.config.channel = channel;
    const c = r.channels.find(x => String(x.channel) === channel);
    if (c) r.live = { ...r.live, channel: c.channel, freq: c.freq, center: centerOf(r, c) };
    // While a change is applied and not yet confirmed, a radio that is made to fail does not come up.
    if (mock.radioDown && mock.snapshot) r.up = false;
    return r;
  });
  return { radios, regdomain: { country: 'IT', dfs: 'DFS-ETSI' } };
}

// The flab.radio config reply from the mock config: the radios' options without secrets and the wireless networks of RADIOS().
function radioConfig() {
  mock.calls.push('flab.radio.config');
  const strip = s => Object.fromEntries(Object.entries(s).filter(([k, v]) => !k.startsWith('.') && v != null));
  const radios = Object.values(mock.cfg).map((r, i) => ({ section: r['.name'], anonymous: false, index: i, type: 'wifi-device', values: strip(r), secrets: {}, phy: r['.name'], htmodes: { source: 'iwinfo', modes: HTMODES[r['.name']] } }));
  const interfaces = RADIOS().flatMap(r => r.interfaces.map((i, k) => ({ section: i.section, anonymous: false, index: radios.length + k, type: 'wifi-iface', secrets: { key: true },
    values: { device: r.name, mode: i.mode, ssid: i.ssid, network: 'lan', encryption: i.encryption ?? 'sae-mixed' } })));
  return { radios, interfaces, others: [], networks: [{ name: 'lan', proto: 'static' }], countries: [], features: {} };
}

// The flab.wifi reply: the radios with their access points and no clients.
function clientsReply() {
  const radios = radioStatus().radios;
  mock.radioCalls--;
  return { radios: radios.map(r => ({ name: r.name, band: r.band, channel: r.live.channel, htmode: r.config.htmode, interfaces: r.interfaces.map(i => ({ ...i, clients: [] })) })) };
}

// The JSON-RPC answer for a request the mock handles, or null to let it through to the real router.
function answer(body) {
  const [, obj, method, args] = body.params;
  // A JSON-RPC reply for the ubus status `code`, carrying `data` when there is any.
  const ok = ([code, data]) => ({ jsonrpc: '2.0', id: body.id, result: data === undefined ? [code] : [code, data] });
  const denied = { jsonrpc: '2.0', id: body.id, error: { code: -32002, message: 'Access denied' } };

  if (!mock.on) {
    // Real router: reads only. A write would change its configuration, so it is blocked and the test fails.
    if (obj === 'uci' && WRITES.includes(method)) { mock.unsafe.push(`${obj}.${method}`); return ok([6]); }
    return null;
  }
  if (mock.expired && ['uci', 'flab.radio', 'flab.wifi', 'system', 'session'].includes(obj)) return denied;
  if (obj === 'uci') { mock.calls.push(`uci.${method}${args?.section ? ':' + args.section : ''}`); return ok(uci(method, args)); }
  if (obj === 'flab.radio') return ok([0, method === 'config' ? radioConfig() : radioStatus()]);
  if (obj === 'flab.wifi') return ok([0, clientsReply()]);
  if (obj === 'system' && method === 'board') return ok([0, { hostname: 'openwrt', model: 'GL.iNet GL-MT6000' }]);
  return null;
}
//#endregion

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light' });
const errors = [];
await ctx.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  const reply = body ? answer(body) : null;
  return reply ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(reply) }) : route.continue();
});
// Opens the Wi-Fi radios page with a session in sessionStorage, the way a real sign-in leaves the tab. The channel pickers are in the side panel of each radio (its Settings button).
const open = async acls => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await installPollHook(p);
  await p.addInitScript(([id, a]) => {
    sessionStorage.setItem('sid', id);
    sessionStorage.setItem('acls', JSON.stringify(a));
  }, [sid, acls ?? rootAcls]);
  // Only the section on show is visible; the tests reach every panel of the page.
  p.on('domcontentloaded', () => p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.rd-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
  await p.goto(`${baseUrl}#radios`);
  await p.waitForSelector('.rd-form, .login-form', { timeout: 20000 });
  await p.waitForTimeout(200);
  return p;
};
let page = await open();

// Helpers: the side panel, the radio whose settings it shows, its channel tiles, the review in the bell, and screenshots.
const drawer = () => page.locator('aside.fl-drawer');
// Opens the settings panel of radio `name` (the Settings button of its card) unless it is open, and returns the panel.
const inDrawer = async name => {
  const open = await drawer().isVisible().catch(() => false);
  const shown = open ? await drawer().locator('.fl-drawer-title').first().textContent({ timeout: 2000 }).catch(() => '') : '';
  if (!shown.startsWith(`${name} `)) { await page.locator(`#radio-card-${name} .rd-set-btn`).click(); await drawer().waitFor(); await page.waitForTimeout(150); }
  return drawer();
};
// The channel tile `n` in the picker of radio `name`.
const tile = async (name, n) => (await inDrawer(name)).locator('.rd-pick .chans button').filter({ has: page.locator('.n', { hasText: new RegExp(`^${n}$`) }) });
// Whether the element `loc` has CSS class `cls`.
const has = (loc, cls) => loc.evaluate((e, c) => e.classList.contains(c), cls);
// How many channel tiles of radio `name` have CSS class `cls`.
const count = async (name, cls) => (await inDrawer(name)).locator(`.rd-pick .chn.${cls}`).count();
// The channel summary text under the picker of radio `name`.
const summary = async name => (await inDrawer(name)).locator('.rd-pick-sum').innerText();
// The errors and warnings of the form (without the outcome of a save), joined with " | ".
const notes = () => page.locator('.set-bar .set-note:not(.set-outcome)').allInnerTexts().then(t => t.join(' | '));
// The errors, warnings and outcome beside the form.
const bar = () => page.locator('.set-bar').last();
// The bell of the top row: the pending edits, with Discard and Save, are in its menu.
const bell = () => page.locator('a[aria-label^="Show pending changes"]');
const openBell = async () => { if (await bell().getAttribute('aria-expanded') !== 'true') await bell().click(); };
const summaryText = async () => { await openBell(); return page.locator('.set-bar-summary').last().innerText(); };
// The Save and apply button of the bell.
const saveBtn = () => page.locator('.set-pending button:has-text("Save and apply")').last();
const save = async () => {
  await openBell();
  await saveBtn().click();
  // A risky change asks first.
  const apply = page.locator('dialog.fl-dialog[open] button:has-text("Apply the change")');
  if (await apply.count()) await apply.click();
};
// Throws the open edits away (the bell's Discard edits).
const discard = async () => { await openBell(); await page.locator('.set-pending button:has-text("Discard edits")').last().click(); await page.waitForTimeout(600); };
// Saves a full-page screenshot named after `label`, only when a screenshot directory is configured.
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `wifi-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// Waits for the save to end and returns its outcome message.
const outcome = async () => { const n = page.locator('.set-bar .set-outcome.ok, .set-bar .set-outcome.bad').last(); await n.waitFor({ timeout: 40000 }); return (await n.innerText()).trim(); };
// Clicks Refresh and waits for the page to settle.
const refresh = async () => { await waitRefresh(page); };

//#region The real router (read only)
console.log('== the real router: the picker from its own channel lists ==');
const radioCount = await page.locator('.rd-radio').count();
let pickers = 0;
const heads = [];
for (let i = 0; i < radioCount; i++) {
  await page.locator('.rd-set-btn').nth(i).click();
  await drawer().waitFor();
  await page.waitForTimeout(250);
  pickers += await drawer().locator('.rd-pick').count();
  heads.push(...await drawer().locator('.rd-pick-head .label').allInnerTexts());
}
check(pickers >= 1 && pickers === radioCount, 'the settings panel of every radio has a channel picker', String(pickers));
check(heads.every(t => /channel · \d+ allowed · frequency in MHz/i.test(t)), 'each picker says how many channels are allowed and that frequencies are in MHz', heads.join());
check(await page.locator('.rd-pick .chn.cur').count() >= 1 && await page.locator('.rd-pick .chn.span').count() >= 1, 'the running channel and the span of its width are marked');
const firstTile = page.locator('.rd-pick .chans button:not([disabled])').first();
await firstTile.hover();
check(await page.locator('.rd-pick .chn.pv, .rd-pick .chn.pv-bad').count() >= 1 && !/^Hover a channel/.test(await page.locator('.rd-pick-sum').first().innerText()), 'hovering a channel previews the block it would use and says so');
await page.mouse.move(5, 5);
check(await page.locator('.rd-pick .chn.pv, .rd-pick .chn.pv-bad').count() === 0, 'the preview goes away when the pointer leaves');
check(await bar().isHidden(), 'nothing is pending, so the banner is hidden');
check(!/null|undefined/.test(await page.locator('main').innerText()), 'no stray "null" or "undefined" text on the page');
await shot('real');
//#endregion

//#region The mock router
console.log('\n== the mock router: radios ==');
mock.on = true;
await refresh();
check(await (await inDrawer('radio0')).locator('.rd-pick .chans button').count() === 13 && await (await inDrawer('radio1')).locator('.rd-pick .chans button').count() === 24, 'the pickers list the channels of each radio (13 on 2.4 GHz, 24 on 5 GHz)');
check(await (await inDrawer('radio1')).locator('.rd-pick .chans button .f').first().innerText() === '5180' && await (await tile('radio0', 6)).locator('.f').innerText() === '2437', 'every tile shows its frequency in MHz under the channel number');
check(await has((await tile('radio0', 6)), 'cur') && await has((await tile('radio1', 104)), 'cur') && !(await has((await tile('radio1', 104)), 'cfg')), 'the running channel is marked, and is not "configured" as well while it matches');
check(await has((await tile('radio1', 52)), 'dfs') && await (await tile('radio1', 52)).getAttribute('title').then(t => /DFS/.test(t)), 'radar channels are marked');
check(await has((await tile('radio1', 149)), 'nofit') && !await has((await tile('radio1', 36)), 'nofit'), 'a channel whose 160 MHz block is not allowed is dimmed, one that fits is not');
check(/Hover a channel to see the 160 MHz/.test(await summary('radio1')), 'the picker says what to do');
check(await bar().isHidden() && await saveBtn().isDisabled(), 'the banner is hidden and Save is disabled until something changes');

console.log('\n== hovering previews the block ==');
await (await tile('radio1', 44)).hover();
check(await count('radio1', 'pv') === 8 && await has((await tile('radio1', 36)), 'pv') && await has((await tile('radio1', 64)), 'pv') && await has((await tile('radio1', 44)), 'pv-main'), 'hovering 44 at 160 MHz highlights the block 36-64');
check(/Channel 44 at 160 MHz would use channels 36–64 \(5170–5330 MHz\)/.test(await summary('radio1')), 'and the sentence gives the channels and the frequencies', await summary('radio1'));
await shot('hover');
await (await tile('radio1', 149)).hover();
check(await count('radio1', 'pv-bad') >= 1 && await count('radio1', 'pv') === 0 && /cannot carry 160 MHz/.test(await summary('radio1')), 'a block that does not fit is previewed in red with the reason');
await (await tile('radio0', 6)).hover();
check(await count('radio0', 'pv') === 2 && await has((await tile('radio0', 6)), 'pv') && await has((await tile('radio0', 10)), 'pv') && await count('radio0', 'in') === 3 && await count('radio0', 'ov') === 6, 'on 2.4 GHz a 40 MHz channel is two channels (6 and 10), the three between them are covered and the three on each side only partly overlapped');
check(/Channel 6 at 40 MHz would use channel 6 with channel 10 above it \(2427–2467 MHz\), covering channels 6–10 and partly overlapping 6 more/.test(await summary('radio0')), 'and the sentence says so', await summary('radio0'));
await (await tile('radio0', 4)).hover();
check(await count('radio0', 'pv') === 2 && await has((await tile('radio0', 8)), 'pv') && /channel 4 with channel 8 above it \(2417–2457 MHz\), covering channels 4–8/.test(await summary('radio0')), 'channel 4 at 40 MHz is channels 4 and 8 side by side in frequency', await summary('radio0'));
await (await tile('radio0', 9)).hover();
check(await count('radio0', 'pv') === 2 && await has((await tile('radio0', 5)), 'pv') && /channel 9 with channel 5 below it \(2422–2462 MHz\)/.test(await summary('radio0')), 'from channel 7 up the second half is the channel below, as netifd decides', await summary('radio0'));
check(await count('radio0', 'span') === 2 && await has((await tile('radio0', 10)), 'span') && await count('radio0', 'span-in') === 3, 'the running block of radio0 is its two channels and the three between them');
await page.mouse.move(5, 5);
check(await count('radio1', 'pv') + await count('radio1', 'pv-bad') + await count('radio0', 'pv') === 0, 'leaving the tiles clears the preview');
await (await tile('radio1', 44)).focus();
check(await count('radio1', 'pv') === 8, 'focusing a tile with the keyboard previews it too');
await page.mouse.move(5, 5);
await page.evaluate(() => document.activeElement?.blur());

console.log('\n== choosing a channel ==');
await (await tile('radio1', 149)).click();
check(await bar().isHidden() && await count('radio1', 'sel') === 0, 'a channel that does not fit cannot be chosen');
await (await tile('radio1', 36)).click();
await page.mouse.move(5, 5);
check(await has((await tile('radio1', 36)), 'sel') && await count('radio1', 'pend') === 8 && await has((await tile('radio1', 104)), 'cur'), 'the choice is marked, with the block it would take, while the running channel stays marked');
check(/104 → 36/.test(await summary('radio1')) && /would use channels 36–64/.test(await summary('radio1')), 'the sentence says from, to and the block', await summary('radio1'));
const barText = await summaryText();
check(/1 unsaved change/.test(barText) && /radio1: channel/.test(await page.locator('.set-changes').last().innerText()), 'the bell counts and names the change', barText);
check(/radar \(DFS\)/.test(await notes()), 'a block that reaches the radar channels warns about them', await notes());
check(await saveBtn().isEnabled(), 'Save is enabled');
await shot('chosen');
await (await tile('radio1', 36)).click();
await page.mouse.move(5, 5);
check(await bar().isHidden() && await count('radio1', 'sel') === 0 && await count('radio1', 'pend') === 0, 'clicking the choice again undoes it', `${await bar().isHidden()} ${await count('radio1', 'sel')} ${await count('radio1', 'pend')}`);
await (await tile('radio0', 11)).click();
check(/formicalabmesh/.test(await notes()) && /must be moved to the same channel/.test(await notes()), 'a radio that carries the mesh interface warns that the other nodes must follow', await notes());
await page.locator('.rd-pick-head .rd-auto').first().click();
check(await has(page.locator('.rd-pick-head .rd-auto').first(), 'on') && /Auto selected/.test(await summary('radio0')) && /1 unsaved change/.test(await summaryText()) && await count('radio0', 'sel') === 0, 'Auto is chosen with its own chip and no tile selected');
check(/picks its own channel/.test(await notes()), 'and it says the radio picks its own channel');
await page.locator('.rd-pick-head .rd-auto').first().click();
check(!await has(page.locator('.rd-pick-head .rd-auto').first(), 'on') && await bar().isHidden(), 'the chip toggles back to the configured channel, and with it the change');
await (await tile('radio0', 11)).click();
await (await tile('radio1', 36)).click();
check(/2 unsaved changes/.test(await summaryText()), 'two radios are two changes');
check(/radio0: channel: 6 → 11/.test(await page.locator('.set-changes').last().innerText()) && /radio1: channel: 104 → 36/.test(await page.locator('.set-changes').last().innerText()), 'the bell lists each change from and to');
//#endregion

//#region Saving
console.log('\n== saving ==');
const before = mock.radioCalls;
await firePolls(page);
check(await has((await tile('radio1', 36)), 'sel') && mock.radioCalls === before, 'the page does not poll over unsaved edits');
mock.calls = [];
await save();
const done = await outcome();
check(/^Saved/.test(done), 'a successful save says so', done);
check(/^uci\.changes( uci\.set:\S+)+ uci\.apply flab\.radio\.config uci\.confirm/.test(mock.calls.join(' ')), 'checked for leftovers, staged, applied, read the config back through the plugin, confirmed', mock.calls.join(' '));
check(!mock.calls.some(c => c.startsWith('uci.get')), 'the wireless config (which holds the Wi-Fi keys) is never read with uci get', mock.calls.join(' '));
check(mock.cfg.radio0.channel === '11' && mock.cfg.radio1.channel === '36' && mock.cfg.radio1.htmode === 'HE160', 'only the channels were written, the width and the rest are untouched', JSON.stringify(mock.cfg));
await page.waitForTimeout(600);
check(await has((await tile('radio1', 36)), 'cur') && await bar().locator('.set-outcome.ok').count() === 1 && await saveBtn().isHidden() && await page.locator('.set-pending button:has-text("Discard edits")').last().isHidden(), 'the page shows the new running channel and keeps the outcome, without Save and Discard buttons');
check(!/null|undefined/.test(await bar().innerText()) && /No unsaved changes/.test(await summaryText()), 'the banner says nothing is unsaved, with no stray "null"');
check(/36/.test(await page.locator('#radio-card-radio1 .rd-hero').innerText()), 'the key figures of the radio say channel 36');
await shot('saved');

console.log('\n== a change the router does not keep ==');
mock.dropWrites = true;
await (await tile('radio1', 100)).click();
mock.calls = [];
await save();
const lost = await outcome();
check(/rolled back/.test(lost) && /radio1: channel was not saved/.test(lost), 'a change that does not read back is rolled back and reported', lost);
check(mock.calls.includes('uci.rollback') && !mock.calls.includes('uci.confirm') && mock.staged.length === 0, 'rollback is called, confirm is not, and nothing stays staged', mock.calls.join(' '));
check(await has((await tile('radio1', 100)), 'sel') && mock.cfg.radio1.channel === '36', 'the choice stays in the form for a retry, the router is unchanged');
mock.dropWrites = false;
await discard();
await page.waitForTimeout(600);
check(await bar().isHidden() && await count('radio1', 'sel') === 0, 'Discard edits returns to what the router has and hides the banner');

console.log('\n== a radio that does not come back ==');
mock.radioDown = true;
await (await tile('radio1', 100)).click();
mock.calls = [];
await save();
const down = await outcome();
check(/radio1 did not come back up/.test(down) && /rolled back/.test(down), 'a radio that stays down after the change makes the router undo it', down);
check(mock.calls.includes('uci.rollback') && !mock.calls.includes('uci.confirm') && mock.cfg.radio1.channel === '36', 'rollback is called, confirm is not, and the channel is back', mock.calls.join(' '));
mock.radioDown = false;
await discard();
await page.waitForTimeout(600);

console.log('\n== leftovers from an earlier attempt ==');
mock.staged = [['set', 'radio0', 'channel', '1']];
await refresh();
check(/1 change\(s\) are already staged/.test(await page.locator('main').innerText()), 'staged changes in the session are shown');
await page.getByRole('button', { name: "Discard this page's staged changes", exact: true }).click();
await page.waitForFunction(() => !/already staged/.test(document.querySelector('main')?.innerText ?? ''), null, { timeout: 10000 }).catch(() => {});
check(mock.staged.length === 0 && !/already staged/.test(await page.locator('main').innerText()), "Discard clears this page's staged changes");
//#endregion

//#region A login that may not write, theme, expiry
console.log('\n== a login that may not write ==');
const ro = await open({ ubus: { system: ['board', 'info'], 'flab.radio': ['status'], 'flab.wifi': ['clients'], uci: ['get', 'changes'] } });
check(/not allowed to change the configuration/.test(await ro.locator('main').innerText()) && await ro.locator('.rd-pick').count() === 0 && await ro.locator('.rd-chan .chn').count() > 0, 'a read-only login gets the plain channel strip and a note saying why');
await ro.close();

console.log('\n== theme ==');
await page.emulateMedia({ colorScheme: 'dark' });
await (await tile('radio1', 44)).hover();
await page.waitForTimeout(300);
await shot('dark');
await page.mouse.move(5, 5);
await page.emulateMedia({ colorScheme: 'light' });

console.log('\n== the session expires ==');
await (await tile('radio1', 40)).click();
mock.expired = true;
// A poll may notice the expiry before the click lands; either way the sign-in screen must appear.
await bell().click({ timeout: 5000 }).catch(() => {});
await saveBtn().click({ timeout: 5000 }).catch(() => {});
await page.waitForSelector('.login-form', { timeout: 40000 });
check(/Session expired/.test(await page.locator('.login-error').innerText()), 'an expired session returns to the sign-in screen');
//#endregion

check(mock.unsafe.length === 0, 'no uci write reached the real router', mock.unsafe.join());
check(errors.length === 0, 'no console errors', errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall Wi-Fi channel checks passed');
process.exit(failed ? 1 : 0);
