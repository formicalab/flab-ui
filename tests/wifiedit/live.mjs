// Browser test for editing the wireless configuration on the Wi-Fi radios page. A real browser opens the deployed UI.
// 1. Against the real router, read only: the radio cards show the settings of each radio and an editor for each of its wireless
//    networks, built from what flab.radio config reports (no password is ever filled in), and any uci write or `uci get` the
//    page might send in this phase is blocked and fails the test.
// 2. Against a mock of the flab.radio, flab.wifi and flab.mesh plugins and a stateful mock of rpcd's `uci` object: the whole editing flow -
//    radio settings, the mode that decides which channels fit, changing, adding and removing networks, the write-only
//    passwords, validation, the warnings about dangerous changes, saving, a change the router does not keep, a radio or a
//    network that does not come back up, a login that may not write, a plugin that cannot report the configuration, a plugin that is
//    missing, the dark theme and an expired session - WITHOUT touching the router's wireless config.
// Usage: node live.mjs   (env: FLAB_SID and FLAB_ACLS from tests/TestSession.ps1, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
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
// The modes each radio's hardware lists.
const HTMODES = { radio0: ['HT20', 'HT40', 'HE20', 'HE40'], radio1: ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160', 'HE20', 'HE40', 'HE80', 'HE160'] };
const PHY = { radio0: 'phy0', radio1: 'phy1' };
const BAND = { radio0: '2g', radio1: '5g' };
// Options that hold a secret, as the plugin decides (rpcd/ucode/flab.radio.uc SECRET_OPTION).
const SECRET = /^(key[1-4]?|identity|r0kh|r1kh|wps_pin|[a-z0-9_]*(passw|pwd|passphrase|secret|token)[a-z0-9_]*)$/i;
// How many clients each network has.
const CLIENTS = { ap_2g: 3, ap_5g: 1 };

// A wireless config section: its options and its secrets (the values stay in the mock; the page is only told which are set).
const sec = (section, type, values, secrets = {}, anonymous = false) => ({ section, type, anonymous, values, secrets });
// The wireless config the mock starts from.
const BASE = () => [
  sec('radio0', 'wifi-device', { type: 'mac80211', band: '2g', channel: '6', htmode: 'HE40', country: 'IT' }),
  sec('radio1', 'wifi-device', { type: 'mac80211', band: '5g', channel: '104', htmode: 'HE160', country: 'IT', noscan: '1' }),
  sec('ap_2g', 'wifi-iface', { device: 'radio0', mode: 'ap', ssid: 'home', network: 'lan', encryption: 'sae-mixed', ieee80211r: '1', mobility_domain: '40f9', ft_over_ds: '0' }, { key: 'secret-2g-pass' }),
  sec('mesh_2g', 'wifi-iface', { device: 'radio0', mode: 'mesh', mesh_id: 'formicalabmesh', encryption: 'sae', network: 'lan' }, { key: 'secret-mesh-pass' }),
  sec('ap_5g', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'home', network: 'lan', encryption: 'sae-mixed' }, { key: 'secret-5g-pass' }),
  sec('cfg0a1b2c', 'wifi-iface', { device: 'radio1', mode: 'ap', ssid: 'guest', network: 'guest', encryption: 'psk2' }, { key: 'guest-pass-1' }, true),
];
// Every secret value the mock holds, which must never reach the page.
const SECRET_VALUES = ['secret-2g-pass', 'secret-mesh-pass', 'secret-5g-pass', 'guest-pass-1'];

const WRITES = ['set', 'add', 'delete', 'apply', 'confirm', 'rollback', 'revert', 'commit', 'order', 'rename'];
const mock = { on: false, secs: BASE(), staged: [], restage: [], snapshot: null, calls: [], dropWrites: false, confirmFails: false, expired: false, radioDown: false, ifaceDown: null,
  noConfig: false, noPlugin: false, unsafe: [], gets: [], renames: 0, configCalls: 0 };

// Applies the staged operations to the mock's config the way rpcd's uci apply does: an anonymous section whose options change gets
// a new generated name (as libuci derives it from the content).
function commit() {
  for (const o of mock.staged) {
    const target = mock.secs.find(s => s.section === o.section);
    if (o.op === 'add') mock.secs.push(sec(o.name, o.type, Object.fromEntries(Object.entries(o.values).filter(([k]) => !SECRET.test(k))), Object.fromEntries(Object.entries(o.values).filter(([k]) => SECRET.test(k)))));
    else if (!target) continue;
    else if (o.op === 'delete' && !o.options) mock.secs = mock.secs.filter(s => s !== target);
    else {
      if (o.op === 'set') for (const [k, v] of Object.entries(o.values)) (SECRET.test(k) ? target.secrets : target.values)[k] = v;
      else for (const k of o.options) { delete target.values[k]; delete target.secrets[k]; }
      if (target.anonymous) target.section = `cfg${(0xa00000 + ++mock.renames).toString(16)}`;
    }
  }
}

// One uci method of the mock: [ubus status, data].
function uci(method, args) {
  if (method === 'get') { mock.gets.push(`${args.config}${args.section ? '.' + args.section : ''}`); return [0, { values: {} }]; }
  if (method === 'changes') {
    const list = args.config && args.config !== 'wireless' ? [] : mock.staged.flatMap(o => (o.op === 'set' ? Object.entries(o.values).map(([k, v]) => ['set', o.section, k, v]) : [[o.op, o.section]]));
    return [0, { changes: args.config ? list : (list.length ? { wireless: list } : {}) }];
  }
  if (method === 'set') { mock.staged.push({ op: 'set', section: args.section, values: args.values }); return [0, {}]; }
  if (method === 'add') { mock.staged.push({ op: 'add', type: args.type, name: args.name, values: args.values }); return [0, { section: args.name }]; }
  if (method === 'delete') { mock.staged.push({ op: 'delete', section: args.section, options: args.options }); return [0, {}]; }
  if (method === 'revert') { if (args.config !== 'wireless') return [4]; mock.staged = []; return [0, {}]; }
  if (method === 'apply') {
    mock.snapshot = clone(mock.secs);
    mock.restage = mock.staged;
    if (!mock.dropWrites) commit();
    mock.staged = [];
    return [0, {}];
  }
  if (method === 'confirm') {
    if (!mock.snapshot) return [5];
    if (mock.confirmFails) { mock.secs = mock.snapshot; mock.staged = mock.restage; mock.snapshot = null; return [1]; }
    mock.snapshot = null;
    return [0, {}];
  }
  if (method === 'rollback') {
    if (!mock.snapshot) return [5];
    mock.secs = mock.snapshot; mock.staged = mock.restage; mock.snapshot = null;
    return [0, {}];
  }
  return [0, {}];
}

// The center frequency of the block a radio runs on when it is on channel `c` at `width` MHz, for the widths this test uses.
const centerOf = (name, c, width) => name === 'radio0' ? c.freq + (c.channel < 7 ? 10 : -10) : width >= 160 ? (c.channel <= 64 ? 5250 : 5570) : width === 80 ? (c.channel <= 48 ? 5210 : 5530) : c.freq;

// The flab.radio status reply from the mock config.
function radioStatus() {
  const radios = mock.secs.filter(s => s.type === 'wifi-device').map(r => {
    const v = r.values, name = r.section, band = BAND[name];
    const channels = band === '2g' ? Array.from({ length: 13 }, (_, i) => chan('2g', i + 1)) : BAND5;
    const c = channels.find(x => String(x.channel) === v.channel);
    const width = Number(/(\d+)$/.exec(v.htmode ?? '')?.[1] ?? 20);
    // While a change is applied and not yet confirmed, a radio that is made to fail does not come up.
    const failing = mock.radioDown && mock.snapshot;
    const enabled = v.disabled !== '1';
    const interfaces = mock.secs.filter(s => s.type === 'wifi-iface' && s.values.device === name).map((s, k) => {
      const on = s.values.disabled !== '1';
      const up = on && enabled && !failing && mock.ifaceDown !== s.section;
      return { section: s.section, ifname: up ? `${PHY[name]}-${s.values.mode}${k}` : undefined, mode: s.values.mode, ssid: s.values.mode === 'mesh' ? s.values.mesh_id : s.values.ssid,
        networks: [].concat(s.values.network ?? []), encryption: s.values.encryption ?? 'none', security: 'WPA3', enabled: on, hidden: false, isolate: false, max_clients: null, macfilter: null,
        features: {}, up, bssid: '94:83:C4:A2:15:C5', bss_status: 'ENABLED', clients: CLIENTS[s.section] ?? 0, rx_bytes: 1000, tx_bytes: 2000 };
    });
    return { name, phy: PHY[name], band, enabled, up: enabled && !failing, pending: false, retry_failed: false,
      config: { channel: v.channel ?? 'auto', htmode: v.htmode, country: v.country, txpower: v.txpower ? +v.txpower : null, cell_density: 0, noscan: v.noscan === '1', legacy_rates: false, beacon_int: null, path: 'platform/soc/18000000.wifi' },
      interfaces, antennas: { tx: 4, rx: 4 }, standards: ['802.11n', '802.11ax'], channels,
      live: c ? { channel: c.channel, freq: c.freq, width, center: centerOf(name, c, width), txpower: 20 } : {}, survey: { freq: c?.freq, noise: -92, active: 1000, busy: 100, rx: 50, tx: 20 }, hardware: { hardware: 'MediaTek MT7986' } };
  });
  return { radios, regdomain: { country: 'IT', dfs: 'DFS-ETSI' } };
}

// The flab.radio config reply from the mock config: every option without its secrets, and which secrets are set.
function radioConfig() {
  mock.configCalls++;
  const view = (s, i) => ({ section: s.section, anonymous: s.anonymous, index: i, type: s.type, values: clone(s.values), secrets: Object.fromEntries(Object.entries(s.secrets).filter(([, v]) => v !== '').map(([k]) => [k, true])) });
  const sections = mock.secs.map((s, i) => [s, i]);
  return {
    radios: sections.filter(([s]) => s.type === 'wifi-device').map(([s, i]) => ({ ...view(s, i), phy: PHY[s.section], htmodes: { source: 'iwinfo', modes: HTMODES[s.section] } })),
    interfaces: sections.filter(([s]) => s.type === 'wifi-iface').map(([s, i]) => view(s, i)),
    others: [], networks: [{ name: 'lan', proto: 'static' }, { name: 'guest', proto: 'static' }, { name: 'wwan', proto: 'dhcp' }],
    countries: [{ code: 'DE', name: 'Germany' }, { code: 'IT', name: 'Italy' }, { code: 'US', name: 'United States' }],
    features: { eap: true, sae: true, owe: true, ft: true, wps: true },
  };
}

// The flab.wifi reply: the radios with their access points and no clients.
function clientsReply() {
  const radios = radioStatus().radios;
  return { radios: radios.map(r => ({ name: r.name, band: r.band, channel: r.live.channel, htmode: r.config.htmode, interfaces: r.interfaces.map(i => ({ ...i, clients: [] })) })) };
}

// The JSON-RPC answer for a request the mock handles, or null to let it through to the real router.
function answer(body) {
  const [, obj, method, args] = body.params;
  // A JSON-RPC reply for the ubus status `code`, carrying `data` when there is any.
  const ok = ([code, data]) => ({ jsonrpc: '2.0', id: body.id, result: data === undefined ? [code] : [code, data] });
  const denied = { jsonrpc: '2.0', id: body.id, error: { code: -32002, message: 'Access denied' } };

  if (!mock.on) {
    // Real router: reads only. A write would change its configuration, and `uci get` would read the Wi-Fi keys: both are blocked
    // and fail the test.
    if (obj === 'uci' && (WRITES.includes(method) || method === 'get')) { mock.unsafe.push(`${obj}.${method}${args?.config ? ' ' + args.config : ''}`); return ok([6]); }
    return null;
  }
  if (mock.expired && ['uci', 'flab.radio', 'flab.wifi', 'system', 'session'].includes(obj)) return denied;
  // A method the login may not call: the page asks the session whether it has expired, which it has not.
  if (obj === 'session' && method === 'access') return ok([0, { access: true }]);
  if (obj === 'uci') { mock.calls.push(`uci.${method}${args?.section ? ':' + args.section : ''}`); return ok(uci(method, args)); }
  if (obj === 'flab.radio') {
    if (mock.noPlugin) return ok([4]);
    if (method === 'config') { mock.calls.push('flab.radio.config'); return mock.noConfig ? denied : ok([0, radioConfig()]); }
    return ok([0, radioStatus()]);
  }
  if (obj === 'flab.wifi') return ok([0, clientsReply()]);
  if (obj === 'flab.mesh') return ok([0, { nodes: [] }]);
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
// Opens the Wi-Fi radios page (the radios, and the networks on them; their settings are in the side panel) with a session in sessionStorage, the way a real sign-in
// leaves the tab.
const open = async (acls, selector = '.rd-form, .login-form') => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.addInitScript(([id, a]) => {
    sessionStorage.setItem('sid', id);
    sessionStorage.setItem('acls', JSON.stringify(a));
  }, [sid, acls ?? rootAcls]);
  // Only the section on show and the tab on show of a form are visible; the tests reach every panel and tab.
  p.on('domcontentloaded', () => p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.rd-panel[hidden], .wf-pane[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
  await p.goto(`${baseUrl}#radios`);
  await p.waitForSelector(selector, { timeout: 20000 });
  return p;
};
let page = await open();
// Redraws the page from the router without reloading it: the draft of the editor stays (the radios' settings and the networks on them are on one page).
const go = async () => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(700); };

// Helpers: the side panel with the settings of a radio or of a network, the controls of a form, the review in the bell, and screenshots.
const drawer = () => page.locator('aside.fl-drawer');
const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The settings panel of radio `name`: opened with the Settings button of its card unless it is open. Returns the panel.
const settings = async name => {
  const mine = drawer().filter({ has: page.locator('.fl-drawer-title', { hasText: new RegExp(`^${name} `) }) });
  if (!await mine.count()) { await page.locator(`#radio-card-${name} .rd-set-btn`).click(); await drawer().waitFor(); await page.waitForTimeout(150); }
  return mine;
};
// The row of the networks table of the network titled `title` (on radio `radio` when given).
const rowOf = (title, radio) => page.locator('tr[id^="net-row-"]').filter({ has: page.locator('strong', { hasText: new RegExp(`^${esc(title)}$`) }) }).filter(radio ? { hasText: radio } : {});
// The settings panel of the network titled `title` (on radio `radio` when given): opened with the cogwheel of its row unless it is open. Returns the panel.
const net = async (title, radio) => {
  const frame = drawer().filter({ has: page.locator('.fl-drawer-title', { hasText: new RegExp(`^${esc(title)}$`) }) });
  const mine = radio ? frame.filter({ has: page.locator('.fl-drawer-sub', { hasText: radio }) }) : frame;
  if (!await mine.count()) { await rowOf(title, radio).locator('.net-set-btn').first().click(); await drawer().waitFor(); await page.waitForTimeout(150); }
  return mine;
};
// Adds a network of `mode` (ap, sta or mesh) on `radio` with the Add network menu; its panel opens.
const addNet = async (radio, mode) => {
  const names = await page.locator('.rd-radio').evaluateAll(e => e.map(x => x.id.replace('radio-card-', '')));
  await page.locator('.dropdown-toggle:has-text("Add network")').click();
  await page.locator('.dropdown-toggle:has-text("Add network") + .dropdown-menu .dropdown-item').nth(names.indexOf(radio) * 3 + ['ap', 'sta', 'mesh'].indexOf(mode)).click();
  await drawer().waitFor();
  await page.waitForTimeout(300);
};
// The labeled control of a field (text, number, select, secret) or the check box of a boolean field, inside `scope`.
const field = (scope, label) => scope.locator('.set-field').filter({ has: page.locator('label.form-label', { hasText: new RegExp(`^${esc(label)}$`) }) });
const input = (scope, label) => field(scope, label).locator('input, select, textarea').first();
const checkbox = (scope, label) => scope.locator('label.set-check').filter({ hasText: label }).locator('input[type=checkbox]');
// The check box of network `name` in the list a wireless network is attached to.
const netBox = (scope, name) => scope.locator('label.wf-net').filter({ hasText: new RegExp(`^${name}`) }).locator('input[type=checkbox]');
// Sets a text control and lets the page react.
const type = async (scope, label, value) => { await input(scope, label).fill(value); await page.waitForTimeout(50); };
// Chooses an option of a drop-down by its value; the page redraws after a change that adds or removes controls.
const choose = async (scope, label, value) => { await input(scope, label).selectOption(value); await page.waitForTimeout(250); };
// Sets a check box.
const toggle = async (scope, label, on) => { await checkbox(scope, label).setChecked(on); await page.waitForTimeout(250); };
// The errors and warnings of the form (without the outcome of a save), joined with " | ", and the banner that holds them and the outcome of a save.
const notes = () => page.locator('.set-bar .set-note:not(.set-outcome)').allInnerTexts().then(t => t.join(' | '));
const bar = () => page.locator('.set-bar').last();
// The bell of the top row: the pending edits, with Discard and Save, are in its menu, which is closed again so that it does not cover the panel.
const bell = () => page.locator('a[aria-label^="Show pending changes"]');
const openBell = async () => { if (await bell().getAttribute('aria-expanded') !== 'true') await bell().click(); };
const closeBell = async () => { if (await bell().getAttribute('aria-expanded') === 'true') await bell().click(); };
const saveBtn = () => page.locator('.set-pending button:has-text("Save and apply")').last();
// Saves, answering the question a risky change asks first; returns whether it asked.
const save = async () => {
  await openBell();
  await saveBtn().click();
  const apply = page.locator('dialog.fl-dialog[open] button:has-text("Apply the change")');
  const asked = await apply.count() > 0;
  if (asked) await apply.click();
  await closeBell();
  return asked;
};
const summaryText = async () => { await openBell(); const text = await page.locator('.set-bar-summary').last().innerText(); await closeBell(); return text; };
const changesText = async () => { await openBell(); const text = await page.locator('.set-changes').last().innerText(); await closeBell(); return text; };
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `wifiedit-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// Saves a screenshot of one element (a settings block, a network editor), only when a screenshot directory is configured.
const shotOf = async (loc, label) => { if (shots) await loc.screenshot({ path: path.join(shots, `wifiedit-${label.replace(/\W+/g, '-')}.png`) }); };
// Waits for the save to end and returns its outcome message.
const outcome = async () => { const n = page.locator('.set-bar .set-outcome.ok, .set-bar .set-outcome.bad').last(); await n.waitFor({ timeout: 40000 }); return (await n.innerText()).trim(); };
// Clicks Refresh and waits for the page to settle.
const refresh = async () => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(700); };
// The banner disappears only after the discarded draft has been reloaded from the router.
const discard = async () => { await openBell(); await page.locator('.set-pending button:has-text("Discard edits")').last().click(); await closeBell(); await bar().waitFor({ state: 'hidden' }); };
// The text of the whole page without the nodes that hold the live values.
const bodyText = () => page.locator('main').innerText();

//#region The real router (read only)
console.log('== the real router: the editors from its own configuration (read only) ==');
const cards = await page.locator('.rd-radio').count();
check(cards >= 1 && await page.locator('.rd-set-btn').count() === cards && await page.locator('main details').count() === 0, 'every radio card has a Settings button, and the page has no folds', `${cards} cards`);
const rows = await page.locator('tr[id^="net-row-"]').count();
check(rows >= 1 && await page.locator('tr[id^="net-row-"] .net-set-btn').count() === rows, 'every wireless network of the router has a row with a cogwheel, on the same page', String(rows));
check(await page.locator('.dropdown-toggle:has-text("Add network")').count() === 1, 'there is one Add network menu');
await page.locator('.dropdown-toggle:has-text("Add network")').click();
// The multi-link entry, offered when the router has two Wi-Fi 7 radios of one chip, is apart from the per-radio ones.
check(await page.locator('.dropdown-toggle:has-text("Add network") + .dropdown-menu .dropdown-item').filter({ hasNotText: 'MLO' }).count() === cards * 3, 'each radio can take an access point, a client network or a mesh point');
await page.keyboard.press('Escape');
const ssids = [], placeholders = [], values = [];
let hints = [];
for (let i = 0; i < rows; i++) {
  await page.locator('tr[id^="net-row-"] .net-set-btn').nth(i).click();
  await drawer().waitFor();
  await page.waitForTimeout(250);
  ssids.push(...await drawer().locator('.set-field:has(> label.form-label:text-is("SSID")) input, .set-field:has(> label.form-label:text-is("Mesh ID")) input').evaluateAll(e => e.map(x => x.value)));
  values.push(...await drawer().locator('input[type=password]').evaluateAll(e => e.map(x => x.value)));
  placeholders.push(...await drawer().locator('input[type=password]').evaluateAll(e => e.map(x => x.placeholder)));
  hints.push(...await drawer().locator('.set-hint').allInnerTexts());
}
check(ssids.length >= 1 && ssids.every(s => s.length > 0), 'every network panel shows its SSID or Mesh ID', ssids.join());
check(values.length >= 1 && values.every(v => v === '') && placeholders.some(p => /stored; leave empty to keep it/.test(p)), 'password fields are empty and say that one is stored: the page never receives it', String(values.length));
await page.locator('.rd-set-btn').first().click();
await drawer().waitFor();
await page.waitForTimeout(250);
hints.push(...await drawer().locator('.set-hint').allInnerTexts());
check(hints.length > 20 && hints.every(t => t.trim().length > 20), 'every option has a hint', String(hints.length));
check(await bar().isHidden() && await saveBtn().isHidden(), 'nothing is pending, so the banner is hidden');
check(!/null|undefined/.test(await bodyText()), 'no stray "null" or "undefined" text on the page');
check(mock.gets.length === 0 && mock.unsafe.length === 0, 'the page read nothing with uci get and wrote nothing', mock.unsafe.join());
await shot('real');
//#endregion

//#region The mock router
console.log('\n== the mock router: the radio settings ==');
mock.on = true;
await refresh();
await go();
const r0 = await (await settings('radio0'));
const modes0 = await input(r0, 'Mode and channel width').locator('option').evaluateAll(o => o.map(x => x.value));
check(modes0.includes('HT40+') && modes0.includes('HT40-') && !modes0.includes('VHT80'), 'on 2.4 GHz the explicit HT40+ and HT40- are offered, and no mode the radio lacks', modes0.join());
check(await checkbox(r0, 'Allow legacy 802.11b rates').count() === 1, 'the options of 2.4 GHz are shown on that band (legacy rates)');
check((await r0.locator('.set-hint').allInnerTexts()).every(t => t.length > 25), 'the radio options have hints');
check(await page.locator('#radio-card-radio0 .rd-set-btn').count() === 1 && await page.locator('main details').count() === 0, 'a radio has a Settings button in its card, and the page has no folds');
const r1 = await (await settings('radio1'));
const modes = await input(r1, 'Mode and channel width').locator('option').evaluateAll(o => o.map(x => x.value));
check(modes.join() === ',HT20,HT40,VHT20,VHT40,VHT80,VHT160,HE20,HE40,HE80,HE160,NOHT', 'the mode drop-down lists exactly what the hardware reports (and NOHT)', modes.join());
check(await input(r1, 'Mode and channel width').inputValue() === 'HE160' && await input(r1, 'Country').inputValue() === 'IT' && (await input(r1, 'Country').locator('option').allInnerTexts()).some(t => /DE · Germany/.test(t)), 'the current values are selected, the countries come from the driver');
check(await checkbox(r1, 'Allow legacy 802.11b rates').count() === 0 && await checkbox(r1, 'Skip the coexistence scan').count() === 1, 'the 5 GHz radio has no legacy rates and keeps the coexistence scan it has set');
await shotOf(r1, 'radio-settings');

console.log('\n== choosing a mode changes what the channels can carry ==');
await choose(r1, 'Mode and channel width', 'HE80');
check(/1 unsaved change/.test(await summaryText()) && /radio1: Mode and channel width/.test(await changesText()) && /radar \(DFS\)/.test(await notes()), 'the banner names the change and warns about the radar channel the radio is on', await notes());
await (await settings('radio1')).locator('.rd-pick .chans button').filter({ has: page.locator('.n', { hasText: /^44$/ }) }).hover();
check(/would use channels 36–48 \(5170–5250 MHz\)/.test(await (await settings('radio1')).locator('.rd-pick-sum').innerText()) && /80 MHz/.test(await (await settings('radio1')).locator('.rd-pick-sum').innerText()), 'the channel picker previews 80 MHz blocks with the new mode', await (await settings('radio1')).locator('.rd-pick-sum').innerText());
await page.mouse.move(5, 5);
await (await settings('radio1')).locator('.rd-pick .chans button').filter({ has: page.locator('.n', { hasText: /^149$/ }) }).click();
await page.mouse.move(5, 5);
check(!/cannot carry/.test(await notes()) && /104 → 149/.test(await (await settings('radio1')).locator('.rd-pick-sum').innerText()), 'a channel the new width fits can be chosen (149 cannot carry 160 MHz but can carry 80)', await notes());
await choose(r1, 'Mode and channel width', 'HE160');
check(/cannot carry HE160/.test(await notes()) && await (await settings('radio1')).locator('.rd-pick.is-invalid').count() === 1 && await saveBtn().isDisabled(), 'going back to 160 MHz with channel 149 chosen is an error on the picker, and Save is disabled', await notes());
await discard();
check(await bar().isHidden() && await input((await settings('radio1')), 'Mode and channel width').inputValue() === 'HE160', 'Discard edits returns to what the router has');

console.log('\n== validation of the radio settings ==');
await type((await settings('radio1')), 'Transmit power (dBm)', '99');
check(await input((await settings('radio1')), 'Transmit power (dBm)').evaluate(e => e.classList.contains('is-invalid')) && await saveBtn().isDisabled() && /Transmit power \(dBm\) must be at most 40/.test(await notes()), 'a power over 40 dBm marks the control and blocks Save', await notes());
await type((await settings('radio1')), 'Transmit power (dBm)', '30');
check(/30 dBm is above the regulatory limit of 23 dBm on channel 104/.test(await notes()) && await saveBtn().isEnabled(), 'a power above the regulatory limit only warns', await notes());
await type((await settings('radio1')), 'Transmit power (dBm)', '');
await type((await settings('radio1')), 'Beacon interval', '5');
check(/Beacon interval must be at least 15/.test(await notes()), 'a beacon interval under 15 is an error', await notes());
await discard();
await toggle((await settings('radio0')), 'Disable this radio', true);
check(/radio0: this radio will be switched off: its 1 network \(home\) stops and 3 clients lose the connection/.test(await notes()) && /undoes the change by itself 30 seconds/.test(await notes()) && await saveBtn().isEnabled(), 'disabling a radio warns how many networks and clients go down and that the router undoes it', await notes());
await shot('radio-disable');
await discard();

console.log('\n== saving a radio change ==');
await choose((await settings('radio1')), 'Mode and channel width', 'HE80');
await type((await settings('radio1')), 'Transmit power (dBm)', '17');
await choose((await settings('radio1')), 'Coverage cell density', '2');
mock.calls = [];
await save();
const done = await outcome();
check(/^Saved/.test(done), 'a successful save says so', done);
check(/^uci\.changes( uci\.set:radio1)+ uci\.apply flab\.radio\.config uci\.confirm/.test(mock.calls.join(' ')), 'checked for leftovers, staged, applied, read the config back through the plugin, confirmed', mock.calls.join(' '));
check(mock.gets.length === 0, 'the wireless config was never read with uci get', mock.gets.join());
const radio1 = mock.secs.find(s => s.section === 'radio1').values;
check(radio1.htmode === 'HE80' && radio1.txpower === '17' && radio1.cell_density === '2' && radio1.channel === '104' && radio1.country === 'IT' && radio1.noscan === '1', 'only the changed options were written, the rest is untouched', JSON.stringify(radio1));
await page.waitForTimeout(700);
check(await bar().locator('.set-outcome.ok').count() === 1 && await saveBtn().isHidden() && await input((await settings('radio1')), 'Mode and channel width').inputValue() === 'HE80', 'the page shows the new values and keeps the outcome, without Save and Discard');
await shot('saved-radio');

console.log('\n== editing a wireless network ==');
await go();
const home = (await net('home', 'radio0'));
check(await rowOf('home', 'radio0').innerText().then(t => /home/.test(t) && /access point/.test(t) && /WPA2\/WPA3-Personal/.test(t) && /running/.test(t)), 'its row says what the network is and that it runs', await rowOf('home', 'radio0').innerText());
check(await input(home, 'SSID').inputValue() === 'home' && await input(home, 'Encryption').inputValue() === 'sae-mixed' && await netBox(home, 'lan').isChecked() && !await netBox(home, 'guest').isChecked() && await field(home, 'Password').locator('input').getAttribute('placeholder') === 'stored; leave empty to keep it', 'its values are filled in; the password is not');
const encs = await input(home, 'Encryption').locator('option').evaluateAll(o => o.map(x => x.value));
check(encs.join() === ',sae,sae-mixed,psk2,psk2+ccmp,owe,wpa3,wpa3-mixed,wpa2', 'the encryption drop-down offers what hostapd can do (open is the empty choice)', encs.join());
await input(home, 'SSID').fill('home-2g');
await page.waitForTimeout(50);
check(/this change \(the name\) disconnects 3 clients connected now.*you lose access, and the router undoes the change by itself 30 seconds/.test(await notes()) && /home: this change/.test(await notes()), 'renaming a network with clients warns that they are disconnected and that the admin may lose access', await notes());
await field(home, 'Password').locator('input').fill('a-new-passphrase');
check(/this change \(the name, the password\) disconnects 3 clients.*with the new password/.test(await notes()), 'a new password is named in the warning', await notes());
check(!(await bar().innerText()).includes('a-new-passphrase'), 'the banner never shows the password');
const changes = await changesText();
check(/home: SSID: home → home-2g/.test(changes) && /home: Password: set \(hidden\) → new value \(hidden\)/.test(changes) && !changes.includes('a-new-passphrase'), 'the bell lists the change and says only that the password is replaced', changes);
await shotOf(home, 'edit-network');
mock.calls = [];
check(await save(), 'renaming a network with clients asks before applying');
check(/^Saved/.test(await outcome()), 'saved');
const ap2g = mock.secs.find(s => s.section === 'ap_2g');
check(ap2g.values.ssid === 'home-2g' && ap2g.secrets.key === 'a-new-passphrase' && ap2g.values.network === 'lan' && ap2g.values.encryption === 'sae-mixed' && ap2g.values.ieee80211r === '1', 'the SSID and the password were written, everything else kept', JSON.stringify(ap2g));
await page.waitForTimeout(700);
check(await field((await net('home-2g', 'radio0')), 'Password').locator('input').inputValue() === '' && !(await bodyText()).includes('a-new-passphrase') && !(await page.content()).includes('a-new-passphrase'), 'the password field is empty again and the password is nowhere in the page');
check(mock.calls.includes('flab.radio.config') && mock.gets.length === 0, 'it was read back through the plugin');

console.log('\n== an unnamed section ==');
const guest = (await net('guest', 'radio1'));
check(/unnamed/.test(await guest.locator('.fl-drawer-foot').textContent()) && /cfg0a1b2c/.test(await guest.locator('.fl-drawer-foot').textContent()), 'a network in an unnamed section says so and shows the generated name', await guest.locator('.fl-drawer-foot').textContent());
await type(guest, 'SSID', 'guests');
mock.calls = [];
await save();
check(/^Saved/.test(await outcome()), 'saving a change to an unnamed section works although its generated name changes with its content', await bodyText());
check(mock.calls.includes('uci.set:cfg0a1b2c') && mock.secs.some(s => s.values.ssid === 'guests' && s.anonymous), 'the section was addressed by its generated name', mock.calls.join(' '));
await page.waitForTimeout(700);

console.log('\n== validation of a network ==');
const h2 = (await net('home-2g', 'radio0'));
await type(h2, 'SSID', '');
check(/enter the network name/.test(await notes()) && await saveBtn().isDisabled(), 'an empty SSID blocks Save');
await type(h2, 'SSID', 'x'.repeat(33));
check(/SSID is 33 bytes long/.test(await notes()), 'an SSID over 32 bytes is an error');
await type(h2, 'SSID', 'home-2g');
await field(h2, 'Password').locator('input').fill('short');
check(await field(h2, 'Password').locator('input').evaluate(e => e.classList.contains('is-invalid')) && /Password must be at least 8 characters/.test(await notes()), 'a short password marks the field and blocks Save', await notes());
await field(h2, 'Password').locator('input').fill('x'.repeat(64));
check(/hexadecimal/.test(await notes()), 'a 64-character password must be hexadecimal');
await field(h2, 'Password').locator('input').fill('0123456789abcdef'.repeat(4));
check(!/Password/.test(await notes()), '64 hexadecimal digits are a valid key');
await discard();
await netBox((await net('home-2g', 'radio0')), 'lan').setChecked(false);
check(/choose a network to attach it to/.test(await notes()) && await field(await (await net('home-2g', 'radio0')), 'Attached to').locator('.wf-nets.is-invalid').count() === 1, 'a network attached to nothing is an error on the network list');
await discard();
await choose((await net('home-2g', 'radio0')), 'Encryption', 'sae');
await choose((await net('home-2g', 'radio0')), 'Protected management frames (802.11w)', '0');
check(/WPA3 and Enhanced Open need protected management frames/.test(await notes()), 'WPA3 with protected frames disabled is an error');
await discard();

console.log('\n== the dangerous changes ==');
const g = (await net('guests', 'radio1'));
await choose(g, 'Encryption', '');
check(/guests: this network is open: anyone in range can join it and reach guest/.test(await notes()) && await field(g, 'Password').count() === 0, 'choosing open warns who can join, and the password field goes away', await notes());
await shotOf(g, 'open-network');
await choose(g, 'Encryption', 'psk2');
check(!/is open/.test(await notes()) && await bar().isHidden(), 'and the warning goes with it, with the change');
await choose((await net('guests', 'radio1')), 'Encryption', 'owe');
check(await field((await net('guests', 'radio1')), 'Password').count() === 0 && !/is open/.test(await notes()), 'Enhanced Open needs no password and is not called open');
await discard();
await toggle((await net('guests', 'radio1')), 'Hide the SSID', true);
check(/a hidden SSID is not a protection/.test(await notes()), 'hiding the SSID warns');
await discard();
await toggle((await net('home-2g', 'radio0')), 'Disable this network', true);
check(/this change \(switching it off\) disconnects 3 clients/.test(await notes()), 'disabling a network warns');
await discard();

console.log('\n== the MAC filter, 802.11r and enterprise options appear when they apply ==');
const hh = (await net('home-2g', 'radio0'));
check(await field(hh, 'MAC addresses').count() === 0 && await field(hh, 'Mobility domain').count() === 1 && await field(hh, 'RADIUS server').count() === 0, 'the MAC list and the RADIUS options are hidden, the 802.11r ones shown (it is on)');
await choose(hh, 'MAC address filter', 'allow');
check(await field(hh, 'MAC addresses').count() === 1 && /only allows the listed devices and the list is empty/.test(await notes()), 'choosing a filter shows the list and warns that an empty allow list blocks everybody');
await hh.locator('.set-field:has(label.form-label:text-is("MAC addresses")) button:has-text("Add address")').click();
await page.waitForTimeout(250);
await hh.locator('.set-field:has(label.form-label:text-is("MAC addresses")) input').first().fill('00:11:22');
check(/is not a MAC address/.test(await notes()), 'a malformed MAC address is an error');
await hh.locator('.set-field:has(label.form-label:text-is("MAC addresses")) input').first().fill('00:11:22:33:44:55');
await page.waitForTimeout(100);
check(!/MAC address/.test(await notes()) && !/list is empty/.test(await notes()), 'a valid one clears both');
await toggle(hh, 'Fast transition (802.11r)', false);
check(await field(hh, 'Mobility domain').count() === 0, 'switching 802.11r off hides its options');
await toggle(hh, 'Fast transition (802.11r)', true);
await choose(hh, 'Encryption', 'wpa2');
check(await field(hh, 'RADIUS server').count() === 1 && await field(hh, 'RADIUS secret').count() === 1 && await field(hh, 'Password').count() === 0 && /enter the RADIUS server/.test(await notes()) && /enter the secret shared with the RADIUS server/.test(await notes()), 'WPA2-Enterprise swaps the password for the RADIUS options and requires them', await notes());
await type(hh, 'RADIUS server', 'radius.example.com');
await field(hh, 'RADIUS secret').locator('input').fill('shared-secret');
check(!/RADIUS/.test(await notes()), 'filling them in clears the errors');
await shotOf(hh, 'enterprise');
await discard();

console.log('\n== adding and removing networks ==');
await addNet('radio1', 'ap');
const fresh = drawer();
check(await page.locator('tr[id^="net-row-new"]').count() === 1 && /New network/.test(await fresh.locator('.fl-drawer-title').innerText()) && /new/.test(await page.locator('tr[id^="net-row-new"]').innerText()), 'a new network opens its panel and has a row, marked new');
check(/enter the network name/.test(await notes()) && /needs a password/.test(await notes()) && await saveBtn().isDisabled(), 'it needs an SSID and a password before it can be saved');
check(await input(fresh, 'Encryption').inputValue() === 'sae-mixed' && await netBox(fresh, 'lan').isChecked(), 'it starts protected (WPA2/WPA3) and attached to lan');
await type(fresh, 'SSID', 'iot');
await field(fresh, 'Password').locator('input').fill('iot-network-pass');
await netBox(fresh, 'lan').setChecked(false);
await netBox(fresh, 'guest').setChecked(true);
check(/1 unsaved change/.test(await summaryText()) && /New network "iot" on radio1/.test(await changesText()) && !/enter/.test(await notes()), 'the banner has one line for it');
await addNet('radio1', 'sta');
check(await page.locator('tr[id^="net-row-new"]').count() === 2 && /share its channel: the access point moves/.test(await notes()), 'a client network can be added next to an access point, with a warning that they share a channel', await notes());
await drawer().locator('button:has-text("Discard network")').click();
await page.waitForTimeout(300);
check(await page.locator('tr[id^="net-row-new"]').count() === 1, 'a network that was only added can be discarded');
mock.calls = [];
await save();
check(/^Saved/.test(await outcome()), 'saving the new network');
const added = mock.secs.find(s => s.section === 'wifinet0');
check(added && added.values.ssid === 'iot' && added.values.device === 'radio1' && added.values.mode === 'ap' && added.values.network === 'guest' && added.values.encryption === 'sae-mixed' && added.secrets.key === 'iot-network-pass' && mock.calls.includes('uci.apply'), 'it was added as a named wifi-iface section with its options', JSON.stringify(added));
await page.waitForTimeout(700);
check(await rowOf('iot', 'radio1').count() === 1 && /running/.test(await rowOf('iot', 'radio1').innerText()), 'it shows up running after the save');
await (await net('iot', 'radio1')).locator('button:has-text("Remove network")').click();
await page.waitForTimeout(300);
check(/Remove network "iot"/.test(await changesText()) && /to be removed/.test(await rowOf('iot', 'radio1').innerText()) && /is removed when you save/.test(await (await (await net('iot', 'radio1'))).innerText()), 'removing marks the network and offers Undo');
await (await net('iot', 'radio1')).locator('button:has-text("Undo")').click();
await page.waitForTimeout(300);
check(await bar().isHidden(), 'Undo takes the removal back');
await (await net('iot', 'radio1')).locator('button:has-text("Remove network")').click();
await page.waitForTimeout(300);
await save();
check(/^Saved/.test(await outcome()) && !mock.secs.some(s => s.section === 'wifinet0'), 'the network is removed from the config');
await page.waitForTimeout(700);

console.log('\n== a change the router does not keep ==');
await go();
mock.dropWrites = true;
await type((await settings('radio0')), 'Transmit power (dBm)', '15');
mock.calls = [];
await save();
const lost = await outcome();
check(/rolled back/.test(lost) && /radio0: Transmit power \(dBm\) was not saved/.test(lost), 'a change that does not read back is rolled back and reported', lost);
check(mock.calls.includes('uci.rollback') && !mock.calls.includes('uci.confirm') && mock.staged.length === 0, 'rollback is called, confirm is not, and nothing stays staged', mock.calls.join(' '));
check(await input((await settings('radio0')), 'Transmit power (dBm)').inputValue() === '15', 'the edit stays in the form for a retry');
mock.dropWrites = false;
await discard();
check(await input((await settings('radio0')), 'Transmit power (dBm)').inputValue() === '' && await saveBtn().isHidden(),
  'discard reloads the unchanged radio settings before the next edit');

console.log('\n== a radio or a network that does not come back ==');
mock.radioDown = true;
await type((await settings('radio0')), 'Transmit power (dBm)', '15');
mock.calls = [];
await save();
const down = await outcome();
check(/radio0 did not come back up/.test(down) && /rolled back/.test(down) && mock.calls.includes('uci.rollback') && !mock.calls.includes('uci.confirm'), 'a radio that stays down after the change makes the router undo it', down);
check(!mock.secs.find(s => s.section === 'radio0').values.txpower, 'and the power is back');
mock.radioDown = false;
await discard();
await go();
await addNet('radio1', 'ap');
const broken = drawer();
await type(broken, 'SSID', 'broken');
await field(broken, 'Password').locator('input').fill('broken-network-pass');
mock.ifaceDown = 'wifinet0';
mock.calls = [];
await save();
const nodown = await outcome();
check(/radio1 did not come back up/.test(nodown) && mock.calls.includes('uci.rollback') && !mock.secs.some(s => s.section === 'wifinet0'), 'a new network that does not start makes the router undo the change', nodown);
mock.ifaceDown = null;
await discard();
await go();
mock.confirmFails = true;
await type((await settings('radio0')), 'Transmit power (dBm)', '15');
await save();
const nc = await outcome();
check(/^Confirmation failed; the outcome is uncertain\./.test(nc) && /Rollback could not be confirmed/.test(nc) && !/was rolled back/.test(nc)
  && !mock.secs.find(s => s.section === 'radio0').values.txpower, 'the mock restored the config, but the page reports uncertainty without a rollback acknowledgement', nc);
mock.confirmFails = false;
await discard();

console.log('\n== leftovers from an earlier attempt ==');
mock.staged = [{ op: 'set', section: 'radio0', values: { channel: '1' } }];
await refresh();
check(/1 change\(s\) are already staged/.test(await bodyText()), 'staged changes in the session are shown');
await page.getByRole('button', { name: "Discard this page's staged changes", exact: true }).click();
await page.waitForTimeout(700);
check(mock.staged.length === 0 && !/already staged/.test(await bodyText()), "Discard clears this page's staged changes");
//#endregion

//#region Logins and plugins
console.log('\n== a login that may not write ==');
const readOnly = { ubus: { system: ['board', 'info'], 'flab.radio': ['status', 'config'], 'flab.wifi': ['clients'], 'flab.mesh': ['status'], uci: ['changes'] } };
const ro = await open(readOnly);
check(/not allowed to change the configuration/.test(await ro.locator('main').innerText()) && await ro.locator('.rd-set-btn').count() === 2 && await ro.locator('.rd-pick').count() === 0, 'the settings are shown, read only, with a note saying why');
await ro.locator('.rd-set-btn').first().click();
await ro.locator('aside.fl-drawer').waitFor();
await ro.waitForTimeout(200);
const roRadio = await ro.locator('aside.fl-drawer input:not([type=hidden]), aside.fl-drawer select').evaluateAll(e => e.every(x => x.disabled));
await ro.locator('#rd-panel-networks .net-set-btn').first().click();
await ro.waitForTimeout(300);
const roNet = await ro.locator('aside.fl-drawer input:not([type=hidden]), aside.fl-drawer select').evaluateAll(e => e.length > 0 && e.every(x => x.disabled));
check(roRadio && roNet && await ro.locator('.dropdown-toggle:has-text("Add network")').isDisabled(), 'every control of the panels and the Add network menu are disabled');
await ro.close();

console.log('\n== a plugin that cannot report the configuration ==');
mock.noConfig = true;
const old = await open(undefined, '.rd-radio');
check(/cannot report the wireless configuration/.test(await old.locator('main').innerText()) && await old.locator('.rd-set-btn').count() === 0 && await old.locator('.rd-pick').count() === 0 && await old.locator('.rd-chan .chn').count() > 0, 'the radios stay read only with the plain channel strip, and a note says how to fix it');
await old.close();
mock.noConfig = false;

console.log('\n== a router without the Wi-Fi plugins ==');
mock.noPlugin = true;
const none = await open(undefined, 'main');
await none.waitForTimeout(1500);
check(await none.locator('.rd-set-btn').count() === 0 && await none.locator('.rd-radio').count() === 0, 'the page does not offer editing without radios');
await none.close();
mock.noPlugin = false;

console.log('\n== theme ==');
await go();
await refresh();
await page.emulateMedia({ colorScheme: 'dark' });
await choose((await net('guests', 'radio1')), 'Encryption', '');
await page.waitForTimeout(300);
await shotOf((await net('guests', 'radio1')), 'dark');
await page.emulateMedia({ colorScheme: 'light' });
await discard();

console.log('\n== the session expires ==');
await go();
await type((await settings('radio0')), 'Transmit power (dBm)', '12');
mock.expired = true;
// A poll may notice the expiry before the click lands; either way the sign-in screen must appear.
await bell().click({ timeout: 5000 }).catch(() => {});
await saveBtn().click({ timeout: 5000 }).catch(() => {});
await page.waitForSelector('.login-form', { timeout: 40000 });
check(/Session expired/.test(await page.locator('.login-error').innerText()), 'an expired session returns to the sign-in screen');
//#endregion

check(mock.unsafe.length === 0 && mock.gets.length === 0, 'no uci write or read reached the real router, and the wireless config was never read with uci get', `${mock.unsafe.join()} ${mock.gets.join()}`);
check(errors.length === 0, 'no console errors', errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall Wi-Fi editing checks passed');
process.exit(failed ? 1 : 0);
