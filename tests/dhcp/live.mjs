// Browser test for the DHCP page. A real browser opens the deployed UI.
// 1. Against the real router, read only: the page shows the router's own clients, static leases and pools. Any uci
//    write the page might send in this phase is blocked and fails the test.
// 2. Against a stateful mock of rpcd's `uci` object, of flab.network config (the globals section), of odhcpd's `dhcp` object and of the interfaces: the whole
//    editing flow - validation, making a lease static, editing a pool and the daemon, a successful save, a change the
//    router does not keep, a stopped odhcpd, a login that may not write, an expired session - WITHOUT touching the
//    router's configuration.
// Usage: node live.mjs   (env: FLAB_SID and FLAB_ACLS from tests/TestSession.ps1, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import path from 'node:path';
import { firePolls, installPollHook, waitRefresh } from '../pw-helpers.mjs';
import { readLocalModules, startStaticServer } from '../local-server.mjs';

const mockOnly = process.env.FLAB_MOCK_ONLY === '1';
const wwwDir = path.resolve(import.meta.dirname, '../../www');
const localSrv = mockOnly ? await startStaticServer(wwwDir) : null;
const baseUrl = localSrv?.url ?? process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID || '0'.repeat(32);
const rootAcls = process.env.FLAB_ACLS ? JSON.parse(process.env.FLAB_ACLS) : { ubus: { '*': ['*'] }, uci: { '*': ['read', 'write'] }, file: { '/tmp/*.leases': ['read'] } };
const shots = process.env.FLAB_SHOTS;
const localModules = mockOnly ? readLocalModules(wwwDir) : null;

let failed = 0;
// Prints PASS/FAIL for one condition (with detail on failure) and counts failures for the exit code.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };
// A deep copy, so a test can edit a fixture without touching the original.
const clone = o => JSON.parse(JSON.stringify(o));

//#region The mock router
const section = (name, type, values) => ({ '.anonymous': false, '.type': type, '.name': name, ...values });
// The dhcp config like the real router's: the daemon, two pools, and four static leases (one with only a name and a MAC).
const baseCfg = () => ({
  odhcpd: section('odhcpd', 'odhcpd', { maindhcp: '1', leasefile: '/tmp/odhcpd.leases', loglevel: '6' }),
  lan: section('lan', 'dhcp', { interface: 'lan', start: '128', limit: '120', leasetime: '8h', dhcpv4: 'server', dhcpv6: 'server', ra: 'server', ra_slaac: '0', ra_flags: ['managed-config', 'other-config'], dns: '192.168.1.1', domain: 'lab.example.com', dhcp_option: ['3,192.168.1.254'], force: '1' }),
  lan100: section('lan100', 'dhcp', { interface: 'lan100', start: '128', limit: '120', dhcpv4: 'server', ra: 'server' }),
  cfg1: section('cfg1', 'host', { mac: '88:AE:DD:66:16:05', ip: '192.168.1.2', name: 'flabn01' }),
  cfg2: section('cfg2', 'host', { mac: '38:A6:CE:49:BF:D6', name: 'SkyQ-L2-Mesh' }),
  cfg3: section('cfg3', 'host', { mac: ['02:F0:F4:50:6B:7D', '02:F0:F4:50:6B:7E'], ip: '192.168.1.3', name: 'homeassistant', leasetime: '1h' }),
  cfg4: section('cfg4', 'host', { duid: '000100011ee0f1ed4cbad7bba6ae', hostid: '11', name: 'soundbar' }),
  boot1: section('boot1', 'boot6', { url: 'tftp://[fd11::1]/pxe.efi', arch: '07' }),
});
// The globals section of the network config (the only part of it the page reads, through flab.network config), with a second option the page ignores.
const baseNet = () => ({ globals: section('globals', 'globals', { ula_prefix: 'fd00::/48', dhcp_default_duid: '0004b324b3332b47450aaa442f1f235bff2b' }) });
const DUMP = { interface: [
  { interface: 'lan', up: true, l3_device: 'br-lan', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
  { interface: 'lan100', up: true, l3_device: 'br-lan.100', 'ipv4-address': [{ address: '192.168.100.1', mask: 24 }] },
  { interface: 'wan', up: true, l3_device: 'eth1', 'ipv4-address': [{ address: '203.0.113.7', mask: 29 }] },
  { interface: 'guest', up: true, l3_device: 'br-guest', 'ipv4-address': [{ address: '192.168.50.1', mask: 24 }] },
] };
const LEASES4 = { interface: { lan: { device: 'br-lan', leases: [
  { mac: '88aedd661605', hostname: 'flabn01', flags: ['bound', 'static'], address: '192.168.1.2', valid: 19688 },
  { mac: 'aabbccddeeff', hostname: 'laptop', flags: ['bound'], address: '192.168.1.150', valid: 3600 },
  { mac: '112233445566', hostname: '', flags: ['bound', 'broken-hostname'], address: '192.168.1.140', valid: 100 },
] }, lan100: { device: 'br-lan.100', leases: [{ mac: '665544332211', hostname: 'iot', flags: ['bound'], address: '192.168.100.130', valid: 7000 }] } } };
const LEASES6 = { interface: { lan: { device: 'br-lan', leases: [
  { duid: '000100011ee0f1ed4cbad7bba6ae', iaid: 7, hostname: 'soundbar', flags: ['bound', 'static'], valid: 4544,
    'ipv6-addr': [{ address: '2a01:827::11', 'preferred-lifetime': 1844, 'valid-lifetime': 4544 }, { address: 'fd92::11', 'preferred-lifetime': 1844, 'valid-lifetime': 4544 }],
    'ipv6-prefix': [{ address: 'fd00:1:2:3::', 'prefix-length': 64, 'preferred-lifetime': 10, 'valid-lifetime': 20 }] },
  { duid: '00030001aabbccddeeff', iaid: 9, hostname: '', flags: ['bound'], valid: 3000, 'ipv6-addr': [{ address: '2a01:827::596', 'preferred-lifetime': 1000, 'valid-lifetime': 3000 }] },
] } } };
const RA = { interface: { lan: { device: 'br-lan', prefixes: [{ prefix: '2a01:827::1', length: 60, stale: false }, { prefix: 'fd92::1', length: 60, stale: true }] } } };

const WRITES = ['set', 'add', 'delete', 'apply', 'confirm', 'rollback', 'revert', 'commit', 'order', 'rename'];
const mock = { on: mockOnly, cfg: baseCfg(), net: baseNet(), staged: [], restage: [], snapshot: null, calls: [], dropWrites: false, confirmFails: false, expired: false, noDaemon: false, dnsmasq: false, leaseFile: null, unsafe: [], networkGets: [], realGets: [], realConfigReads: 0 };
let nextId = 1;

// The staged edits are [op, section, option or type, value, config]; an edit without a config belongs to dhcp.
const configOf = c => c[4] ?? 'dhcp';
// The mock's copy of a config: dhcp is the whole config, network only the globals section.
const target = config => (config === 'network' ? mock.net : mock.cfg);

// Applies the staged edits to the mock's config, the way rpcd's uci apply does.
function commit() {
  for (const c of mock.staged) {
    const [op, section, option, value] = c;
    const cfg = target(configOf(c));
    if (op === 'set') cfg[section][option] = value;
    else if (op === 'delete') (option ? delete cfg[section][option] : delete cfg[section]);
    else if (op === 'add') cfg[section] = section_(section, option, value);
  }
}
// `section` under another name, for the code above that has a `section` parameter of its own.
const section_ = (name, type, values) => section(name, type, values);
// What a rollback or a failed confirmation puts back.
const restore = () => { mock.cfg = mock.snapshot.cfg; mock.net = mock.snapshot.net; mock.staged = mock.restage; mock.snapshot = null; };

// One uci method of the mock: [ubus status, data].
function uci(method, args) {
  if (method === 'get') {
    // The ACL does not grant `uci get` of the network config: any attempt is recorded and refused.
    if (args.config === 'network') { mock.networkGets.push(args); return [6]; }
    return [0, { values: clone(mock.cfg) }];
  }
  if (method === 'changes') {
    // rpcd answers a bare list for one named config and a table keyed by config otherwise.
    if (args.config) return [0, { changes: mock.staged.filter(c => configOf(c) === args.config).map(c => c.slice(0, 4)) }];
    const keyed = {};
    for (const c of mock.staged) (keyed[configOf(c)] ??= []).push(c.slice(0, 4));
    return [0, { changes: keyed }];
  }
  if (method === 'set') { for (const [k, v] of Object.entries(args.values)) mock.staged.push(['set', args.section, k, v, args.config]); return [0, {}]; }
  if (method === 'add') {
    const name = args.name ?? `cfg${100 + nextId++}`;
    mock.staged.push(['add', name, args.type, args.values ?? {}, args.config]);
    return [0, { section: name }];
  }
  if (method === 'delete') { for (const o of args.options ?? [undefined]) mock.staged.push(['delete', args.section, o, undefined, args.config]); return [0, {}]; }
  if (method === 'revert') { mock.staged = mock.staged.filter(c => configOf(c) !== args.config); return [0, {}]; }
  if (method === 'apply') {
    mock.snapshot = { cfg: clone(mock.cfg), net: clone(mock.net) };
    mock.restage = mock.staged;
    if (!mock.dropWrites) commit();
    mock.staged = [];
    return [0, {}];
  }
  if (method === 'confirm') {
    if (!mock.snapshot) return [5];
    if (mock.confirmFails) { restore(); return [1]; }
    mock.snapshot = null;
    return [0, {}];
  }
  if (method === 'rollback') {
    if (!mock.snapshot) return [5];
    restore();
    return [0, {}];
  }
  return [0, {}];
}

// The flab.network config answer for the mocked network config: the globals section, no secrets.
function networkConfig() {
  const { '.type': _t, '.name': name, '.anonymous': anonymous, ...values } = mock.net.globals ?? {};
  return { generated: 0, interfaces: [], devices: [], globals: mock.net.globals ? { section: name, anonymous, values, secrets: {} } : null, other: {}, bridge_vlans: [], sections: {} };
}

// The JSON-RPC answer for a request the mock handles, or null to let it through to the real router.
function answer(body) {
  const [, obj, method, args] = body.params;
  // Wraps a ubus status code and optional data as a JSON-RPC result.
  const ok = ([code, data]) => ({ jsonrpc: '2.0', id: body.id, result: data === undefined ? [code] : [code, data] });
  const denied = { jsonrpc: '2.0', id: body.id, error: { code: -32002, message: 'Access denied' } };

  if (!mock.on) {
    // Real router: reads only. A write would change its configuration, so it is blocked and the test fails.
    if (obj === 'uci' && WRITES.includes(method)) { mock.unsafe.push(`${obj}.${method}`); return ok([6]); }
    if (obj === 'uci' && method === 'get') mock.realGets.push(args);
    if (obj === 'flab.network' && method === 'config') mock.realConfigReads++;
    return null;
  }
  if (mock.expired && ['uci', 'dhcp', 'system', 'service', 'session', 'network.interface', 'flab.network'].includes(obj)) return denied;
  if (obj === 'flab.network' && method === 'config') { mock.calls.push('flab.network.config'); return ok([0, networkConfig()]); }
  if (obj === 'uci') { mock.calls.push(`uci.${method}`); return ok(uci(method, args)); }
  if (obj === 'dhcp') return mock.noDaemon ? ok([4]) : mock.dnsmasq && method === 'ipv4leases' ? ok([4]) : ok([0, method === 'ipv4leases' ? LEASES4 : method === 'ipv6leases' ? LEASES6 : RA]);
  if (obj === 'file' && method === 'read') return ok([0, { data: mock.leaseFile }]);
  if (obj === 'network.interface' && method === 'dump') return ok([0, DUMP]);
  if (obj === 'system' && method === 'board') return ok([0, { hostname: 'openwrt', model: 'GL.iNet GL-MT6000' }]);
  if (obj === 'system' && method === 'info') return ok([0, { uptime: 3600, load: [1000, 1000, 1000] }]);
  if (obj === 'flab.system' && method === 'modules' && mockOnly) return ok([0, localModules]);
  if (obj === 'session' && method === 'list' && mockOnly) return ok([0, { ubus_rpc_session: sid, timeout: 1800, expires: 1800, acls: rootAcls, data: { username: 'root' } }]);
  if (obj === 'service' && method === 'list') return ok([0, mock.noDaemon ? {} : { odhcpd: { instances: { instance1: { running: true } } }, ...(mock.dnsmasq ? { dnsmasq: { instances: { cfg01: { running: true } } } } : {}) }]);
  return mockOnly ? ok([0, {}]) : null;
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
// Opens the DHCP page with a session in sessionStorage, the way a real sign-in leaves the tab.
const open = async acls => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  // The page shows one section at a time; the checks below work on all of them, so every panel is shown at once (a stylesheet made in the page, which its CSP allows).
  p.on('domcontentloaded', () => p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.dhcp-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
  await installPollHook(p);
  await p.addInitScript(([id, a]) => {
    sessionStorage.setItem('sid', id);
    sessionStorage.setItem('acls', JSON.stringify(a));
  }, [sid, acls ?? rootAcls]);
  await p.goto(`${baseUrl}#dhcp`);
  await p.waitForSelector('.dhcp-form, main .set-note, .login-form', { timeout: 20000 });
  return p;
};
let page = await open();

// Helpers: stat cards, the sections, the clients list, the side panel with the options of an item, the bell and screenshots.
const tile = async i => (await page.locator('.tile .value').nth(i).innerText()).trim();
// The small text under the value of stat card number `i`.
const tileSub = async i => (await page.locator('.tile .sub').nth(i).innerText()).trim();
// Text on one line.
const norm = t => t.replace(/\s+/g, ' ').trim();
// The card whose header contains `title`.
const cardOf = title => page.locator('.card').filter({ has: page.locator('.card-header', { hasText: title }) });
// The panel of a section (`clients`, `prefixes`, `daemon`, `boot`, `pool-<section>`) and the sections that are on show (the stylesheet of the test shows them all; the hidden attribute is what the page controls).
const panel = id => page.locator(`#dhcp-panel-${id}`);
const onShow = () => page.locator('.dhcp-panel:not([hidden])').evaluateAll(n => n.map(x => x.id));
// A static lease by the name it has now. Rows are found by their draft key (h0, h1, ... in the order of the config, new ones after them), which the page puts in
// the id of the row; the keys start over after a save.
let KEYS = { flabn01: 'h0', 'SkyQ-L2-Mesh': 'h1', homeassistant: 'h2', soundbar: 'h3' };
// The row of the static lease for the host called `name`.
const hostRow = name => page.locator(`#dhcp-host-${KEYS[name]}`);
// Every static lease, and every client of the list, static or dynamic.
const hostRows = () => page.locator('.dhcp-clients tr[id^="dhcp-host-"]');
const clientRows = () => page.locator('.dhcp-clients tbody > tr');
// The client row whose text says `text`.
const clientOf = text => clientRows().filter({ hasText: text });
// The side panel, the form field (or checkbox) labeled `label` in it, and its input.
const drawer = () => page.locator('aside.fl-drawer');
const rx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fieldIn = (scope, label) => scope.locator('.set-field').filter({ has: page.locator('label', { hasText: new RegExp(`^\\s*${rx(label)}\\s*$`) }) }).or(scope.locator('.set-check', { hasText: new RegExp(`^\\s*${rx(label)}`) })).first();
const field = label => fieldIn(drawer(), label);
const input = label => field(label).locator('input, select').first();
// The buttons that accept and that cancel the form of the side panel, and the errors and warnings in it.
const accept = () => drawer().locator('.fl-drawer-foot button.btn-primary');
const notes = () => drawer().locator('.set-note').allInnerTexts().then(t => t.join(' | '));
// Accepts the form and waits for the panel to go.
const done = async () => { await accept().click(); await drawer().waitFor({ state: 'detached' }); };
// Opens the side panel of a static lease, of a pool (by its section name) and of a boot entry (by its key).
const openHost = async name => { await hostRow(name).locator('button[aria-label="Static lease settings"]').click(); await drawer().waitFor(); };
const openPool = async section => { await panel(`pool-${section}`).locator('.card-header button:has-text("Settings")').click(); await drawer().waitFor(); };
const openBoot = async key => { await page.locator(`#dhcp-boot-${key} button[aria-label="Boot entry settings"]`).click(); await drawer().waitFor(); };
// The bell of the top row: the pending edits, with Discard and Save, are in its menu.
const bar = () => page.locator('.set-bar').last();
const bell = () => page.locator('a[aria-label^="Show pending changes"]');
const openBell = async () => { if (await bell().getAttribute('aria-expanded') !== 'true') await bell().click(); };
// What the bell says is pending, and the review of the changes.
const summaryText = () => page.locator('.set-bar-summary').last().innerText().then(t => t.trim());
const changes = () => page.locator('.set-changes').last().evaluate(e => e.textContent);
// The "Save and apply" button of the bell, and the number of errors it lists.
const saveBtn = () => page.locator('.set-pending button:has-text("Save and apply")').last();
const errorCount = () => bar().locator('.set-note.bad').count();
// Saves a full-page screenshot named after `label`, when a screenshot folder is set.
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `dhcp-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// Waits for the save bar to report the result of a save and returns its text.
const outcome = async () => { const n = page.locator('.set-bar .set-outcome.ok, .set-bar .set-outcome.bad').last(); await n.waitFor({ timeout: 20000 }); return (await n.innerText()).trim(); };
// Clicks Refresh and waits for the redraw to finish.
const refresh = async () => { await waitRefresh(page); };
// Throws the open edits away (the bell's Discard edits).
const discard = async () => { await openBell(); await waitRefresh(page, () => page.locator('.set-pending button:has-text("Discard edits")').last().click()); };

//#region Navigation and the real router (read only)
console.log('== navigation ==');
const nav = (await page.locator('.fl-menu .dropdown-item').allInnerTexts()).map(t => t.trim());
check(nav.includes('DHCP') && nav.includes('DNS') && (await page.locator('.page-title').innerText()).trim() === 'DHCP', 'DHCP is in the navigation and the page title says so', nav.join(' | '));

if (!mockOnly) {
  console.log('\n== the real router (read only, nothing is written) ==');
  const real = await page.evaluate(async () => {
    const sid = sessionStorage.getItem('sid');
    // One ubus call from the page with its session, returning the data of the reply.
    const call = async (obj, method, args = {}) => (await (await fetch('/ubus', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [sid, obj, method, args] }) })).json()).result[1];
    const cfg = (await call('uci', 'get', { config: 'dhcp' })).values;
    // The number of leases across all the interfaces or devices of a DHCP lease reply.
    const count = r => Object.values(r?.interface ?? r?.device ?? {}).reduce((n, d) => n + (d.leases?.length ?? 0), 0);
    return {
      hosts: Object.values(cfg).filter(s => s['.type'] === 'host').length, pools: Object.values(cfg).filter(s => s['.type'] === 'dhcp').length,
      v4: count(await call('dhcp', 'ipv4leases')), v6: count(await call('dhcp', 'ipv6leases')),
    };
  });
  check(real.pools >= 1 && real.hosts >= 1, 'the router has pools and static leases to show', JSON.stringify(real));
  check(await tile(0) === 'Running' && await tile(1) === String(real.v4) && await tile(2) === String(real.v6) && await tile(3) === String(real.hosts), 'the stat cards show the real daemon state, lease counts and static leases', `${await tile(0)} ${await tile(1)} ${await tile(2)} ${await tile(3)} vs ${JSON.stringify(real)}`);
  const realClients = await clientRows().count();
  check(realClients >= Math.max(real.v4, real.v6, real.hosts) && realClients <= real.v4 + real.v6 + real.hosts, 'every lease and static lease is in the clients list, with a client holding several of them once', `${realClients} clients for ${JSON.stringify(real)}`);
  check(await hostRows().count() === real.hosts && await page.locator('.dhcp-panel[id^="dhcp-panel-pool-"]').count() === real.pools, 'every static lease is a row and every pool is a section');
  check(await saveBtn().isDisabled() && await hostRows().first().locator('button[aria-label="Static lease settings"]').isEnabled() && await hostRows().first().locator('button[aria-label="Remove this static lease"]').count() === 1, 'the router login may edit; nothing is pending and Save is disabled until something changes');
  check(await page.locator('.dhcp-client-id').evaluateAll(els => els.some(e => e.textContent.includes(':'))), 'clients show their MAC addresses');
  check(mock.realConfigReads >= 1 && !mock.realGets.some(g => g.config === 'network'), 'the server DUID was read through flab.network config, and the network config never with uci get', JSON.stringify({ reads: mock.realConfigReads, gets: mock.realGets }));
  await shot('real');
}
//#endregion

//#region Mock: reading
if (!mockOnly) {
  mock.on = true;
  await page.reload();
  await page.waitForSelector('.dhcp-form');
}
console.log('\n== reading (mock router) ==');
check(await tile(0) === 'Running' && /main DHCPv4 server/.test(await tileSub(0)) && await tile(1) === '4' && /1 static · 3 dynamic/.test(await tileSub(1)) && await tile(2) === '2' && /1 static · 1 dynamic/.test(await tileSub(2)) && await tile(3) === '4' && /2 with a lease now/.test(await tileSub(3)), 'stat cards: daemon, 4 DHCPv4 leases (1 static), 2 DHCPv6 leases, 4 static leases (2 with a lease now)', `${await tile(0)} ${await tile(1)} ${await tileSub(1)} ${await tile(2)} ${await tileSub(2)} ${await tile(3)} ${await tileSub(3)}`);
const tabs = (await page.locator('.dhcp-tab').allInnerTexts()).map(norm);
check(tabs.join(' | ') === 'Clients 7 clients · 4 static | Advertised prefixes 2 prefixes | odhcpd daemon running | Network boot 1 boot file | Pool lan DHCPv4 · DHCPv6 · RA | Pool lan100 DHCPv4 · RA'
  && (await page.locator('.dhcp-sections .list-group-header, .list-group-header').allInnerTexts()).map(t => t.trim().toLowerCase()).join() === 'live,server,pools', 'the sections are listed at the left in three groups: the live lists, the server, and one section per pool', tabs.join(' | '));
check((await onShow()).join() === 'dhcp-panel-clients', 'the clients are on show first, and only that section');
const clients = (await clientRows().allInnerTexts()).map(norm);
check(clients.length === 7 && /flabn01.*88:ae:dd:66:16:05.*lan.*192\.168\.1\.2.*static/i.test(clients[0]) && /homeassistant.*static.*no lease now/i.test(clients[1]) && /192\.168\.1\.140.*dynamic.*bad hostname/i.test(clients[2]) && /laptop.*192\.168\.1\.150.*2a01:827::596.*IA_NA.*dynamic/i.test(clients[3]) && /soundbar.*IA_NA.*IA_PD.*static/i.test(clients[4]) && /iot.*lan100.*192\.168\.100\.130.*dynamic/i.test(clients[5]) && /SkyQ-L2-Mesh.*static.*no lease now/i.test(clients[6]), 'one row per client, sorted by interface and address: a static lease holds its leases, a client with DHCPv4 and DHCPv6 leases is one row, a static lease with none says so', clients.join(' / '));
check(/fd00:1:2:3::\/64/.test(clients[4]) && /1 × \/64/.test(clients[4]) && /2a01:827::11/.test(clients[4]), 'delegated prefixes show with their /64 size next to the addresses', clients[4]);
check(await clientOf('flabn01').locator('button[aria-label="Ping 192.168.1.2"]').count() === 1 && await clientOf('laptop').locator('button[aria-label="Ping 192.168.1.150"]').count() === 1 && await clientOf('soundbar').locator('button[aria-label^="Ping"]').count() === 0 && await clientOf('homeassistant').locator('button[aria-label="Wake this client"]').count() === 1 && await clientOf('SkyQ-L2-Mesh').locator('button[aria-label="Wake this client"]').count() === 1 && await clientOf('flabn01').locator('button[aria-label="Wake this client"]').count() === 0, 'with the Toolbox installed, a client that holds an IPv4 address has Ping and a saved static lease with no lease now has Wake');
check(await clientOf('flabn01').locator('button:has-text("Make static")').count() === 0 && await clientOf('laptop').locator('button:has-text("Make static")').count() === 1 && await clientOf('iot').locator('button:has-text("Make static")').count() === 1, 'only dynamic clients have Make static');
check(await clientOf('laptop').locator('.dhcp-client-id').innerText() === 'aa:bb:cc:dd:ee:ff', 'a link-layer DUID joins the DHCPv6 lease to its DHCPv4 client, which is shown by MAC');
check(await panel('prefixes').locator('tbody tr').count() === 2 && /stale/i.test(await panel('prefixes').locator('tbody tr').nth(1).innerText()), 'advertised prefixes, one of them stale');
check(await hostRows().count() === 4 && await hostRows().first().locator('button[aria-label="Static lease settings"] svg use').getAttribute('href').then(h => /#gear$/.test(h)) && await page.locator('.dhcp-edit, .dhcp-clients input').count() === 0 && await drawer().count() === 0, 'four static leases, each with a cogwheel; there is no editor in the list');
check(await panel('daemon').locator('.set-field, .set-check').count() === 8 && await fieldIn(panel('daemon'), 'Server DUID').locator('input').inputValue() === '0004b324b3332b47450aaa442f1f235bff2b' && /main DHCPv4 server · log level 6/.test(await panel('daemon').locator('.card-subtitle').innerText()) && /running/i.test(await panel('daemon').locator('.card-header .badge:not(.fl-rollback)').innerText()), 'the daemon\'s options and the server DUID are in its panel, whose header sums up the main switch and the log level');
check(await panel('boot').locator('tbody tr').count() === 1 && /tftp:\/\/\[fd11::1\]\/pxe\.efi/.test(await panel('boot').locator('tbody tr').innerText()) && /architecture 7 \(EFI x64\)/.test(await panel('boot').locator('tbody tr').innerText()) && await panel('boot').locator('input').count() === 0, 'the network boot entry is shown read only with its address and architecture');
check(/192\.168\.1\.1\/24 · DHCPv4 192\.168\.1\.128 – 192\.168\.1\.247 \(120\) · DHCPv6 server · RA server/.test(await panel('pool-lan').locator('.card-subtitle').innerText()) && await panel('pool-lan').locator('.datagrid').count() === 1 && /br-lan/.test(await panel('pool-lan').locator('.datagrid').innerText()) && /3 DHCPv4 · 2 DHCPv6/.test(await panel('pool-lan').locator('.datagrid').innerText()), 'a pool\'s panel says its subnet, range, services and the leases on it', await panel('pool-lan').locator('.card-subtitle').innerText());
check(/dhcp_option/.test(await panel('pool-lan').locator('.dhcp-extra').textContent()) && /3,192\.168\.1\.254/.test(await panel('pool-lan').locator('.dhcp-extra').textContent()) && /force/.test(await panel('pool-lan').locator('.dhcp-extra').textContent()) && await panel('pool-lan100').locator('.dhcp-extra').count() === 0, 'options this page has no control for are listed read only in their pool, and only where there are some');
check(await panel('pool-lan').locator('.card-header button:has-text("Settings")').count() === 1 && await panel('pool-lan').locator('.dhcp-groups, details, [aria-expanded]').count() === 0, 'a pool has a Settings button and no folds');
await page.locator('.dhcp-tab').filter({ hasText: 'odhcpd daemon' }).click();
check((await onShow()).join() === 'dhcp-panel-daemon', 'picking a section puts it on show');
await page.locator('.dhcp-tab').filter({ hasText: 'Clients' }).click();
check(await bar().isHidden() || /No unsaved changes/.test(await summaryText()), 'nothing is pending while nothing is edited');
await shot('mock-base');

console.log('\n== filtering ==');
const clientsCard = cardOf('DHCP clients');
const search = clientsCard.locator('.search input');
await search.fill('laptop');
check(await search.evaluate(el => document.activeElement === el), 'typing in the filter keeps focus while the list redraws');
check(await clientRows().count() === 1 && /1 of 7/.test(await clientsCard.locator('.card-subtitle').innerText()), 'the text filter matches names, addresses and identifiers');
await search.fill('2a01:827::11');
check(await clientRows().count() === 1 && /soundbar/.test(await clientRows().first().innerText()), 'it finds a client by an IPv6 address too');
await search.fill('IA_PD');
check(await clientRows().count() === 1, 'and by what the client holds from DHCPv6');
await search.fill('');
await clientsCard.locator('select[title="Show the clients of one interface"]').selectOption('lan100');
check(await clientRows().count() === 1 && /iot/.test(await clientRows().first().innerText()), 'the interface filter shows one network');
await clientsCard.locator('select[title="Show the clients of one interface"]').selectOption('all');
const typeSelect = clientsCard.locator('select[title="Show static or dynamic leases"]');
await typeSelect.selectOption('static');
check(await clientRows().count() === 4, 'the type filter can show only static leases');
await typeSelect.selectOption('dynamic');
check(await clientRows().count() === 3 && await clientsCard.locator('button:has-text("Make static")').count() === 3, 'only dynamic leases');
await typeSelect.selectOption('idle');
check(await clientRows().count() === 2 && /SkyQ|homeassistant/.test((await clientRows().allInnerTexts()).join()), 'or the static leases that hold no lease now');
await typeSelect.selectOption('all');
//#endregion

//#region Editing static leases
console.log('\n== editing static leases (the side panel) ==');
await openHost('flabn01');
check(/Static lease flabn01/.test(await drawer().locator('.fl-drawer-title').innerText()) && /table-active/.test(await hostRow('flabn01').getAttribute('class')) && await input('IPv4 address').inputValue() === '192.168.1.2' && await drawer().locator('.set-field').count() === 6 && await drawer().locator('.set-hint').count() === 6, 'the cogwheel opens the static lease in a side panel, not in the list: a labelled, explained box for each of its six options, and its row is marked');
check(await accept().isEnabled() && await drawer().locator('.set-note').count() === 0, 'the form holds the values of the lease and can be accepted as it is');
await input('IPv4 address').fill('192.168.1.20');
await page.keyboard.press('Escape');
await page.locator('dialog.fl-dialog button:has-text("Keep editing")').click();
check(await drawer().count() === 1 && await input('IPv4 address').inputValue() === '192.168.1.20', 'Escape asks first, and Keep editing keeps what was typed');
await page.keyboard.press('Escape');
await page.locator('dialog.fl-dialog button:has-text("Discard")').click();
await drawer().waitFor({ state: 'detached' });
await page.waitForTimeout(200);
check(!/table-active/.test(await hostRow('flabn01').getAttribute('class')) && /No unsaved changes/.test(await openBell().then(summaryText)) && await clientOf('flabn01').innerText().then(t => /192\.168\.1\.2\b/.test(t)), 'Discard throws the edit away and unmarks the row; nothing is pending');
await openHost('homeassistant');
check(await input('MAC address(es)').inputValue() === '02:F0:F4:50:6B:7D 02:F0:F4:50:6B:7E', 'two MACs of one static lease are shown in one box');
await drawer().locator('.fl-drawer-foot button:has-text("Cancel")').click();
await drawer().waitFor({ state: 'detached' });
await openHost('flabn01');
await input('IPv4 address').fill('192.168.1.3');
check(/also reserved for (homeassistant|flabn01)/.test(await notes()) && await input('IPv4 address').evaluate(e => e.classList.contains('is-invalid')) && await accept().isDisabled(), 'an address already reserved is marked in the form and blocks it', await notes());
await input('IPv4 address').fill('192.168.1.1');
check(/router's own address/.test(await notes()), 'the router\'s own address is refused');
await input('IPv4 address').fill('10.9.9.9');
check(/outside every subnet/.test(await notes()) && await accept().isEnabled(), 'an address outside the served subnets only warns');
await input('IPv4 address').fill('192.168.1.20');
await input('MAC address(es)').fill('zz');
check(/not a MAC address/.test(await notes()) && await accept().isDisabled(), 'a bad MAC blocks it');
await input('MAC address(es)').fill('88-ae-dd-66-16-05');
await done();
await openBell();
check(/1 unsaved change/.test(await summaryText()) && /Static lease flabn01: IPv4 address: 192\.168\.1\.2 → 192\.168\.1\.20/.test(await changes()) && !/MAC/.test(await changes()), 'accepting puts the change into the bell; another spelling of the same MAC is not a change', await changes());
await page.locator('.set-changes li button:has-text("Show")').first().click();
await drawer().waitFor();
check(/Static lease flabn01/.test(await drawer().locator('.fl-drawer-title').innerText()) && await input('IPv4 address').inputValue() === '192.168.1.20', 'the Show button of a change opens the lease in its side panel');
await drawer().locator('.btn-close').click();
await drawer().waitFor({ state: 'detached' });

await page.locator('button:has-text("Add static lease")').click();
await drawer().waitFor();
check(/Add a static lease/.test(await drawer().locator('.fl-drawer-title').innerText()) && await accept().isDisabled() && await drawer().locator('.set-note').count() === 0, 'Add static lease opens an empty form; it cannot be accepted yet and does not complain');
await input('Name').fill('printer');
check(/needs a MAC address or a DUID/.test(await notes()) && await accept().isDisabled(), 'a new static lease with a name but no MAC is refused');
await input('MAC address(es)').fill('dc:cd:2f:a8:b1:7a');
await input('IPv4 address').fill('192.168.1.21');
check(!/needs a MAC/.test(await notes()) && await accept().isEnabled(), 'filled in, it is valid');
await done();
check(await hostRows().count() === 5 && await clientRows().first().getAttribute('id') === 'dhcp-host-h4' && /\bnew\b/i.test(await clientRows().first().innerText()), 'the new static lease is the first row, marked new');

await clientOf('laptop').locator('button:has-text("Make static")').click();
await drawer().waitFor();
check(await input('IPv4 address').inputValue() === '192.168.1.150' && await input('MAC address(es)').inputValue() === 'AA:BB:CC:DD:EE:FF' && await input('Name').inputValue() === 'laptop' && await accept().isEnabled(), 'Make static opens the form with the client\'s name, address and MAC');
await done();
check(await hostRows().count() === 6 && await clientOf('laptop').count() === 1 && await clientOf('laptop').locator('button:has-text("Make static")').count() === 0 && /\bnew\b/i.test(await clientOf('laptop').innerText()) && /2a01:827::596/.test(await clientOf('laptop').innerText()), 'the client stays one row: it is now the new static lease, still showing what it holds');

const sky = hostRow('SkyQ-L2-Mesh');
await sky.locator('button[aria-label="Remove this static lease"]').click();
check(/to be removed/i.test(await sky.innerText()) && await sky.locator('button:has-text("Undo")').count() === 1 && await sky.locator('button[aria-label="Static lease settings"]').count() === 0, 'Remove marks an existing static lease (it is not gone until saved)');
await sky.locator('button:has-text("Undo")').click();
check(!/to be removed/i.test(await hostRow('SkyQ-L2-Mesh').innerText()), 'Undo brings it back');
await page.locator('#dhcp-host-h5 button[aria-label="Remove this static lease"]').click();
check(await hostRows().count() === 5 && await clientOf('laptop').locator('button:has-text("Make static")').count() === 1, 'removing a new row drops it at once, and the client offers Make static again');
await clientOf('laptop').locator('button:has-text("Make static")').click();
await drawer().waitFor();
await done();
check(await hostRows().count() === 6, 'which adds it once more');
await shot('mock-static-leases');
//#endregion

//#region Editing pools and the daemon
console.log('\n== editing pools and the daemon ==');
await openPool('lan');
check(/Settings of pool lan/.test(await drawer().locator('.fl-drawer-title').innerText()) && (await drawer().locator('.subheader').allInnerTexts()).map(t => t.trim().toLowerCase()).join(' | ') === 'services | dhcpv4 pool and options | dhcpv6 | router advertisements | neighbor discovery proxy | other', 'a pool\'s options are in a side panel, in six groups, each with its explanation');
await field('Pool start').locator('input').fill('300');
check(/beyond the end of the subnet/.test(await notes()) && await accept().isDisabled(), 'a pool that starts beyond its subnet is refused');
await field('Pool start').locator('input').fill('100');
await field('Pool size').locator('input').fill('80');
await field('Lease time').locator('input').fill('12h');
await field('DNS servers').locator('button:has-text("Add DNS server")').click();
await page.keyboard.type('1.1.1.1');
await field('Router lifetime (s)').locator('input').fill('9999');
check(/at most 9000/.test(await notes()) && await accept().isDisabled(), 'the numbers are checked');
await field('Router lifetime (s)').locator('input').fill('1800');
await field('Create leases dynamically').locator('input').uncheck();
check(await drawer().locator('.set-note.bad').count() === 0 && await field('DNS servers').locator('input').nth(1).inputValue() === '1.1.1.1', 'a list option is edited with Add, and keeps its rows when the form is redrawn');
await done();
await openBell();
check(/lan: DNS servers/.test(await changes()) && /lan: Pool start/.test(await changes()), 'the review lists the options of the pool that changed', await changes());
await openPool('lan100');
await input('DHCPv4').selectOption('disabled');
await done();
const daemon = panel('daemon');
await fieldIn(daemon, 'Log level (0 to 7)').locator('input').fill('5');
await fieldIn(daemon, 'Use odhcpd as the main DHCPv4 server').locator('input').uncheck();
await openBell();
check(/no longer the main DHCPv4 server/.test(await bar().innerText()), 'switching odhcpd off as the main DHCPv4 server warns');
await fieldIn(daemon, 'Use odhcpd as the main DHCPv4 server').locator('input').check();
await shot('mock-pools');
//#endregion

//#region Saving
console.log('\n== saving ==');
await firePolls(page);
check(await hostRows().count() === 6 && await fieldIn(daemon, 'Log level (0 to 7)').locator('input').inputValue() === '5', 'the page does not poll over unsaved edits');
await openHost('SkyQ-L2-Mesh');
await input('Name').fill('SkyQ-Mesh');
await firePolls(page);
check(await drawer().count() === 1 && await input('Name').inputValue() === 'SkyQ-Mesh', 'nor does it redraw under an open side panel');
await done();
await hostRow('homeassistant').locator('button[aria-label="Remove this static lease"]').click();
mock.calls = [];
await openBell();
await saveBtn().click();
const done1 = await outcome();
check(/^Saved/.test(done1), 'a successful save says so', done1);
KEYS = { flabn01: 'h0', renamed: 'h0', 'SkyQ-Mesh': 'h1', soundbar: 'h2', printer: 'h3' };
check(/^uci\.changes( uci\.(set|add|delete))+ uci\.apply( uci\.get| flab\.network\.config)+ uci\.confirm/.test(mock.calls.join(' ')), 'checked the whole session for leftovers, staged, applied, read back, confirmed', mock.calls.join(' '));
const cfg = mock.cfg;
check(cfg.cfg1.ip === '192.168.1.20' && cfg.cfg1.mac === '88:AE:DD:66:16:05' && cfg.cfg2.name === 'SkyQ-Mesh' && !cfg.cfg3, 'changed static leases were written, a removed one is gone, untouched options kept', JSON.stringify([cfg.cfg1, cfg.cfg2, cfg.cfg3]));
const added = Object.values(cfg).filter(s => s['.type'] === 'host' && ['printer', 'laptop'].includes(s.name));
check(added.length === 2 && added.find(s => s.name === 'printer').mac === 'DC:CD:2F:A8:B1:7A' && added.find(s => s.name === 'laptop').ip === '192.168.1.150', 'new static leases were added with their MACs in capitals', JSON.stringify(added));
check(cfg.lan.start === '100' && cfg.lan.limit === '80' && cfg.lan.leasetime === '12h' && cfg.lan.dynamicdhcp === '0' && cfg.lan.ra_lifetime === '1800' && JSON.stringify(cfg.lan.dns) === '["192.168.1.1","1.1.1.1"]' && cfg.lan100.dhcpv4 === 'disabled' && cfg.odhcpd.loglevel === '5' && cfg.odhcpd.maindhcp === '1', 'pool and daemon options were written (a list as a list, switches as 0/1)', JSON.stringify([cfg.lan, cfg.lan100, cfg.odhcpd]));
check(await tile(3) === '5' && await bar().locator('.set-outcome.ok').count() === 1 && !/null|undefined/.test(await bar().innerText()), 'the page shows the saved state and keeps the outcome');
check(await hostRows().count() === 5, 'the list shows the saved static leases');
await openHost('printer');
check(await input('MAC address(es)').inputValue() === 'DC:CD:2F:A8:B1:7A', 'and a saved lease opens with its saved values');
await page.keyboard.press('Escape');
await drawer().waitFor({ state: 'detached' });
await shot('mock-saved');

console.log('\n== a change the router does not keep ==');
mock.dropWrites = true;
await openHost('flabn01');
await input('Name').fill('renamed');
await done();
mock.calls = [];
await openBell();
await saveBtn().click();
const lost = await outcome();
check(/rolled back/.test(lost) && /Static leases was not saved/.test(lost), 'a change that does not read back is rolled back and reported', lost);
check(mock.calls.includes('uci.rollback') && !mock.calls.includes('uci.confirm') && mock.staged.length === 0, 'rollback is called, confirm is not, and nothing stays staged', mock.calls.join(' '));
await openHost('renamed');
check(await input('Name').inputValue() === 'renamed' && mock.cfg.cfg1.name === 'flabn01', 'the edit stays in the form for a retry, the router is unchanged');
await page.keyboard.press('Escape');
await drawer().waitFor({ state: 'detached' });
mock.dropWrites = false;
await discard();
check(/No unsaved changes/.test(await summaryText()) && await clientOf('flabn01').count() === 1, 'Discard edits returns to what the router has');

console.log('\n== leftovers from an earlier attempt ==');
mock.staged = [['set', 'cfg1', 'name', 'stale'], ['delete', 'cfg2', undefined]];
await refresh();
check(/2 change\(s\) are already staged/.test(await page.locator('main').innerText()), 'staged changes in the session are shown');
await page.getByRole('button', { name: "Discard this page's staged changes", exact: true }).click();
await page.waitForTimeout(700);
check(mock.staged.length === 0 && !/already staged/.test(await page.locator('main').innerText()), "Discard clears this page's staged changes");
//#endregion

//#region Pools, network boot entries and the server DUID
console.log('\n== adding and removing pools ==');
mock.cfg.spare = section('spare', 'dhcp', { interface: 'wan', dhcpv4: 'disabled', dhcpv6: 'disabled', ra: 'disabled' });
await refresh();
check(await panel('pool-spare').count() === 1 && /DHCPv4 disabled/.test(await panel('pool-spare').locator('.card-subtitle').innerText()), 'a pool the router has for another interface is shown');
await page.locator('.dhcp-sections button:has-text("Add pool"), button:has-text("Add pool")').first().click();
await drawer().waitFor();
check(/Add a pool/.test(await drawer().locator('.fl-drawer-title').innerText()) && JSON.stringify(await field('Interface').locator('option').allInnerTexts()) === '["guest"]' && await accept().isEnabled(), 'only interfaces without a pool are offered for a new one, which starts as a server for DHCPv4, DHCPv6 and RA', JSON.stringify(await field('Interface').locator('option').allInnerTexts()));
check(await input('DHCPv4').inputValue() === 'server' && await input('DHCPv6').inputValue() === 'server' && await input('Router advertisements (RA)').inputValue() === 'server', 'the services are on in the new pool');
await field('Pool start').locator('input').fill('300');
check(/guest: the pool starts beyond the end of the subnet 192\.168\.50\.1\/24/.test(await notes()) && await accept().isDisabled(), 'a new pool is checked against its interface\'s subnet');
await field('Pool start').locator('input').fill('50');
check(await drawer().locator('.set-note.bad').count() === 0 && await accept().isEnabled(), 'and is fine once the start is inside it');
await done();
const guest = panel('pool-guest');
check((await onShow()).join() === 'dhcp-panel-pool-guest' && /\bnew\b/i.test(await guest.locator('.card-header').innerText()) && /192\.168\.50\.1\/24 · DHCPv4 192\.168\.50\.50 – 192\.168\.50\.199 \(150\) · DHCPv6 server · RA server/.test(await guest.locator('.card-subtitle').innerText()), 'accepting adds the pool and shows it, marked new', await guest.locator('.card-subtitle').innerText());
check(await page.locator('button:has-text("Add pool")').first().isDisabled() && /Every interface already has a pool/.test(await page.locator('.dhcp-sections, .dhcp-form').first().innerText()), 'once every interface has a pool there is nothing left to add');

await panel('pool-spare').locator('.card-header button:has-text("Remove")').click();
await openBell();
check(/to be removed/i.test(await panel('pool-spare').locator('.card-header').innerText()) && await panel('pool-spare').locator('.card-header button:has-text("Settings")').isDisabled() && /Pool wan is removed/.test(await bar().innerText()), 'Remove marks an existing pool (with a warning) until it is saved');
await panel('pool-spare').locator('.card-header button:has-text("Undo")').click();
check(!/to be removed/i.test(await panel('pool-spare').locator('.card-header').innerText()) && await panel('pool-spare').locator('.card-header button:has-text("Settings")').isEnabled(), 'Undo brings it back');
await panel('pool-spare').locator('.card-header button:has-text("Remove")').click();

console.log('\n== the server DUID, network boot entries and the options without a control ==');
const duidInput = fieldIn(daemon, 'Server DUID').locator('input');
check(await duidInput.inputValue() === '0004b324b3332b47450aaa442f1f235bff2b', 'the server DUID of the network config is in the daemon panel');
await duidInput.fill('xyz');
await openBell();
check(/Server DUID must be hexadecimal/.test(await bar().innerText()) && await duidInput.evaluate(e => e.classList.contains('is-invalid')) && await saveBtn().isDisabled(), 'a DUID that is not hexadecimal is refused');
check(await page.locator('#dhcp-tab-daemon .dhcp-nav-error').isVisible(), 'and the daemon section carries the red dot');
await duidInput.fill('0004aabbccdd');
await panel('boot').locator('button:has-text("Add entry")').click();
await drawer().waitFor();
check(/Add a network boot entry/.test(await drawer().locator('.fl-drawer-title').innerText()) && await accept().isDisabled() && await drawer().locator('.set-note').count() === 0, 'Add entry opens an empty form that is not complained about');
await input('Boot file address').fill('pxe.efi');
check(/must be an address such as tftp/.test(await notes()), 'a boot address needs a scheme');
await input('Boot file address').fill('tftp://[fd11::1]/arm.efi');
await input('Architecture code').fill('7');
check(/already serves architecture 7/.test(await notes()) && await accept().isEnabled(), 'a second entry for the same architecture ("07" and "7") only warns');
await input('Architecture code').fill('efi');
check(/Architecture code must be a whole number/.test(await notes()), 'the architecture code is a number');
await input('Architecture code').fill('11');
await done();
check(await panel('boot').locator('tbody tr').count() === 2 && /architecture 11 \(EFI Arm 64\)/.test(await panel('boot').locator('tbody tr').nth(1).innerText()) && /\bnew\b/i.test(await panel('boot').locator('tbody tr').nth(1).innerText()), 'the new entry is a row marked new');
await openBell();
const review = await changes();
check(/New pool guest/.test(review) && /Remove pool wan/.test(review) && /odhcpd: Server DUID/.test(review) && /New network boot entry tftp:\/\/\[fd11::1\]\/arm\.efi/.test(review), 'the review lists the new pool, the removed pool, the DUID and the boot entry', review);
await shot('mock-new-pool');

mock.calls = [];
await saveBtn().click();
const doneP = await outcome();
check(/^Saved/.test(doneP), 'a change across both configs is saved', doneP);
check(/^uci\.changes( uci\.(set|add|delete))+ uci\.apply( uci\.get| flab\.network\.config)+ uci\.confirm/.test(mock.calls.join(' ')), 'the whole session was checked for leftovers, staged, applied, read back and confirmed', mock.calls.join(' '));
check(mock.cfg.guest?.['.type'] === 'dhcp' && mock.cfg.guest.interface === 'guest' && mock.cfg.guest.dhcpv4 === 'server' && mock.cfg.guest.start === '50' && mock.cfg.guest.limit === undefined && !mock.cfg.spare, 'the new pool was added as a dhcp section named after the interface, with only the options that differ from the defaults, and the removed one is gone', JSON.stringify(mock.cfg.guest));
check(mock.net.globals.dhcp_default_duid === '0004aabbccdd' && mock.net.globals.ula_prefix === 'fd00::/48', 'the DUID was written to the network config and its other options were left alone', JSON.stringify(mock.net));
const boots = Object.values(mock.cfg).filter(s => s['.type'] === 'boot6');
check(boots.length === 2 && boots.some(s => s.url === 'tftp://[fd11::1]/arm.efi' && s.arch === '11') && boots.some(s => s.arch === '07'), 'the new boot entry was added next to the old one', JSON.stringify(boots));
check(await panel('pool-guest').count() === 1 && !/\bnew\b/i.test(await panel('pool-guest').locator('.card-header').innerText()) && await panel('pool-spare').count() === 0 && await panel('boot').locator('tbody tr').count() === 2, 'the page shows the saved state: guest is a normal pool, wan is gone, two boot entries');

console.log('\n== a DUID the router does not keep ==');
mock.dropWrites = true;
await fieldIn(daemon, 'Server DUID').locator('input').fill('0004ffff');
mock.calls = [];
await openBell();
await saveBtn().click();
const lostDuid = await outcome();
check(/rolled back/.test(lostDuid) && /Server DUID was not saved/.test(lostDuid) && mock.net.globals.dhcp_default_duid === '0004aabbccdd' && mock.staged.length === 0, 'a network change that does not read back is rolled back and named', lostDuid);
mock.dropWrites = false;
await discard();
check(await fieldIn(daemon, 'Server DUID').locator('input').inputValue() === '0004aabbccdd', 'Discard edits returns to the saved DUID');
//#endregion

//#region A stopped odhcpd, a login that may not write, theme, expiry
console.log('\n== odhcpd stopped ==');
mock.noDaemon = true;
await refresh();
check(/odhcpd is not running/.test(await page.locator('main').innerText()) && await tile(0) === 'Stopped' && await tile(1) === '0' && await hostRows().count() === 5 && await hostRow('flabn01').locator('button[aria-label="Remove this static lease"]').isEnabled(), 'without the daemon there are no leases, the state says so, and the config can still be edited');
mock.noDaemon = false;
await refresh();

console.log('\n== dnsmasq serves DHCPv4, odhcpd only DHCPv6 and router advertisements ==');
const soon = Math.floor(Date.now() / 1000) + 5000;
mock.cfg.odhcpd.maindhcp = '0';
mock.dnsmasq = true;
mock.leaseFile = `${soon} 88:ae:dd:66:16:05 192.168.1.2 flabn01 *\n${soon} cc:dd:ee:00:11:22 192.168.1.151 phone *\n${soon} 66:55:44:33:22:11 192.168.100.131 * *\n`;
await refresh();
check(await tile(0) === 'Running' && /dnsmasq serves DHCPv4/.test(await tileSub(0)) && await tile(1) === '3' && /from dnsmasq/.test(await tileSub(1)) && await tile(2) === '2', 'the summary says dnsmasq serves DHCPv4 and counts its leases next to odhcpd\'s DHCPv6 ones', `${await tile(0)} | ${await tileSub(0)} | ${await tile(1)} | ${await tileSub(1)} | ${await tile(2)}`);
const row4 = (await clientRows().allInnerTexts()).map(norm);
check(row4.length === 7 && row4.some(t => t.includes('192.168.1.2') && t.includes('flabn01') && /static/i.test(t)), 'a lease with a static lease is shown on that static lease', row4.join(' || '));
check(row4.some(t => t.includes('phone') && /dynamic/i.test(t)) && row4.some(t => t.includes('lan100') && t.includes('192.168.100.131')), 'other leases are dynamic and sit on the interface of their subnet', JSON.stringify(row4));
await shot('dnsmasq');
mock.leaseFile = null;
await refresh();
await page.waitForFunction(() => /lease file could not be read/.test(document.body.innerText), null, { timeout: 5000 });
check(/lease file could not be read/.test(await page.locator('body').innerText()) && await tile(1) === '0', 'an unreadable lease file is reported, not shown as no leases');
mock.dnsmasq = false;
mock.cfg.odhcpd.maindhcp = '1';
mock.leaseFile = null;
await refresh();
check(await tile(1) === '4' && !/dnsmasq/.test(await tileSub(0)), 'with odhcpd as the main server its own leases are back');

console.log('\n== a login that may not write ==');
const ro = await open({ ubus: { system: ['board', 'info'], service: ['list'], 'network.interface': ['dump'], dhcp: ['ipv4leases', 'ipv6leases', 'ipv6ra'], 'flab.network': ['config'], uci: ['get', 'changes'] } });
check(/not allowed to change the configuration/.test(await ro.locator('main').innerText()) && await ro.locator('button[aria-label="Static lease settings"]').first().isDisabled() && await ro.locator('button:has-text("Add static lease")').isDisabled() && await ro.locator('button:has-text("Make static")').count() === 0, 'the cogwheels are disabled, there is no Make static button, and the page says why');
check(await ro.locator('button:has-text("Add pool")').first().isDisabled() && await ro.locator('.dhcp-panel[id^="dhcp-panel-pool-"] .card-header button:has-text("Remove")').first().isDisabled(), 'and so are Add pool and Remove pool');
check(await ro.locator('#dhcp-panel-boot button:has-text("Add entry")').isDisabled() && await ro.locator('#dhcp-panel-daemon input').first().isDisabled(), 'and so are the network boot and daemon controls');
await ro.close();

console.log('\n== theme ==');
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForTimeout(300);
await shot('dark');
await page.emulateMedia({ colorScheme: 'light' });

console.log('\n== the session expires ==');
await openHost('flabn01');
await input('Name').fill('x1');
await done();
await openBell();
mock.expired = true;
// A poll may notice the expiry before the click lands; either way the sign-in screen must appear.
await saveBtn().click({ timeout: 5000 }).catch(() => {});
await page.waitForSelector('.login-form', { timeout: 20000 });
check(/Session expired/.test(await page.locator('.login-error').innerText()), 'an expired session returns to the sign-in screen');
//#endregion

check(mock.unsafe.length === 0, 'no uci write reached the real router', mock.unsafe.join());
check(mock.networkGets.length === 0, 'the page never asked for the network config with uci get', JSON.stringify(mock.networkGets));
check(errors.length === 0, 'no console or page errors', errors.slice(0, 3).join(' | '));

await browser.close();
await localSrv?.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall DHCP browser checks passed');
process.exit(failed ? 1 : 0);
