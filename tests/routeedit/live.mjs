// Browser test for the Static routes tab of the Routing page. A real browser opens the deployed UI.
// 1. Against the real router, read only: the tab opens, every uci write it might send is blocked and fails the test, the network config
//    is read only through flab.network config (the whole config holds secrets and `uci get` of it is not granted), and nothing is staged.
// 2. Against a stateful mock of rpcd's `uci` object, a `network.interface dump` and a `flab.routing status` whose kernel routes follow the
//    mocked config: reading, the state of each route, editing cells, validation, adding and removing a route, an older netmask, the
//    confirmation before a change to a default route, a change the router does not keep, a refused confirmation, leftovers staged in
//    the session, a login without write permission, one without read permission and an expired session - WITHOUT touching the router's
//    configuration.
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
// A deep copy, so a test can edit a fixture without touching the original.
const clone = o => JSON.parse(JSON.stringify(o));

//#region The mock router
const WRITES = ['set', 'add', 'delete', 'apply', 'confirm', 'rollback', 'revert', 'commit', 'order', 'rename'];
const SECRET = 'mock-pppoe-password-never-read';
const mock = {
  on: false, cfg: null, staged: [], restage: [], snapshot: null, calls: [], gets: [], dropWrites: false, confirmFails: false, expired: false,
  unsafe: [], networkGets: [], realGets: [], configReads: 0, realConfigReads: 0,
};
let nextId = 1;

// The network config of the mock router: an interface with a secret (which flab.network config leaves out), and the route sections of
// the sample router: a default route, a route with an older netmask, a disabled one, a blackhole in a table of its own, an IPv6 default.
const makeConfig = () => ({
  wan: { '.type': 'interface', proto: 'pppoe', username: 'me', password: SECRET },
  cfg01: { '.type': 'route', interface: 'wan', target: '0.0.0.0/0', gateway: '192.0.2.1', metric: '10' },
  cfg03: { '.type': 'route', interface: 'lan', target: '10.9.0.0', netmask: '255.255.0.0', gateway: '192.168.1.254', mtu: '1400' },
  cfg04: { '.type': 'route', interface: 'lan', target: '172.16.0.0/12', gateway: '192.168.1.254', disabled: '1' },
  cfg05: { '.type': 'route', interface: 'lan', target: '203.0.113.0/24', type: 'blackhole', table: 'voip' },
  cfg11: { '.type': 'route6', interface: 'wan', target: '::/0', gateway: 'fe80::1' },
});

// netifd's interface list of the mock router (wan2 is down).
const interfaces = () => [
  { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], 'ipv6-address': [{ address: 'fd00::1', mask: 64 }] },
  { interface: 'wan', up: true, l3_device: 'wan', 'ipv4-address': [{ address: '192.0.2.50', mask: 24 }], 'ipv6-address': [] },
  { interface: 'wan2', up: false, 'ipv4-address': [], 'ipv6-address': [] },
  { interface: 'loopback', up: true, 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }], 'ipv6-address': [] },
];

// The prefix length of a dotted netmask.
const maskLen = m => m.split('.').reduce((n, o) => n + (+o).toString(2).replace(/0/g, '').length, 0);

// The kernel's routes of the mock router: every enabled route whose interface is up.
function kernelRoutes() {
  const up = new Set(interfaces().filter(i => i.up).map(i => i.interface));
  return Object.values(mock.cfg).filter(s => ['route', 'route6'].includes(s['.type']) && s.disabled !== '1' && up.has(s.interface) && s.target !== mock.hideRoute).map(s => {
    const v6 = s['.type'] === 'route6';
    const prefix = s.target.includes('/') ? s.target : `${s.target}/${s.netmask ? maskLen(s.netmask) : v6 ? 128 : 32}`;
    return {
      family: v6 ? 6 : 4, table: s.table ?? 'main', type: s.type ?? 'unicast', prefix, len: +prefix.split('/')[1], from: s.source ?? null, proto: 'static', metric: Number(s.metric ?? (v6 ? 1024 : 0)), flags: [],
      nexthops: s.type ? [] : [{ via: s.gateway ?? null, dev: s.interface === 'lan' ? 'br-lan' : s.interface, flags: [] }],
    };
  });
}

// Applies the staged edits to the mock's config, the way rpcd's uci apply does. A section named for a staged add gets a new name.
function commit() {
  for (const [op, section, option, value] of mock.staged) {
    if (op === 'set') mock.cfg[section][option] = value;
    else if (op === 'delete') (option ? delete mock.cfg[section][option] : delete mock.cfg[section]);
    else if (op === 'add') mock.cfg[section] = { '.type': option, ...value };
  }
}
// What a rollback or a failed confirmation puts back: the config from before, the edits back in the staging area.
const restore = () => { mock.cfg = mock.snapshot; mock.staged = mock.restage; mock.snapshot = null; };

// One uci method of the mock: [ubus status, data].
function uci(method, args) {
  // The ACL does not grant `uci get` of the network config: any attempt is recorded and refused.
  if (method === 'get') { mock.networkGets.push(args); return [6]; }
  if (method === 'changes') {
    const changes = mock.staged.map(c => c.slice(0, 4));
    return [0, { changes: args.config ? changes : changes.length ? { network: changes } : {} }];
  }
  if (method === 'set') { for (const [k, v] of Object.entries(args.values)) mock.staged.push(['set', args.section, k, v]); return [0, {}]; }
  if (method === 'add') {
    const name = args.name ?? `cfg${100 + nextId++}`;
    mock.staged.push(['add', name, args.type, args.values ?? {}]);
    return [0, { section: name }];
  }
  if (method === 'delete') { for (const o of args.options ?? [undefined]) mock.staged.push(['delete', args.section, o, undefined]); return [0, {}]; }
  if (method === 'revert') { mock.staged = []; return [0, {}]; }
  if (method === 'apply') {
    mock.snapshot = clone(mock.cfg);
    mock.restage = mock.staged;
    if (!mock.dropWrites) commit();
    mock.staged = [];
    return [0, {}];
  }
  if (method === 'confirm') {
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

// What flab.network config answers for the mock's config: the route sections in full, an interface without its secrets.
function networkConfig() {
  const sections = type => Object.entries(mock.cfg).filter(([, s]) => s['.type'] === type)
    .map(([name, { '.type': _, ...values }]) => ({ section: name, anonymous: name.startsWith('cfg'), values, secrets: {} }));
  const interfaces = sections('interface').map(({ values: { password, ...values }, ...s }) => ({ ...s, values, secrets: password ? { password: true } : {} }));
  return { generated: 0, interfaces, devices: [], globals: null, other: {}, bridge_vlans: [], sections: { route: sections('route'), route6: sections('route6'), 'bridge-vlan': [], switch: [], switch_vlan: [], switch_port: [] } };
}

// Answers the ubus calls the mock handles; null lets a call through to the real router.
async function answer(body, route) {
  const [, obj, method, args] = body.params;
  // Wraps a ubus status code and optional data as a JSON-RPC result.
  const ok = ([code, data]) => ({ jsonrpc: '2.0', id: body.id, result: data === undefined ? [code] : [code, data] });
  const denied = { jsonrpc: '2.0', id: body.id, error: { code: -32002, message: 'Access denied' } };

  if (!mock.on) {
    // The real router: reads only. A write would change something, so it is blocked and the test fails.
    if (obj === 'uci' && WRITES.includes(method)) { mock.unsafe.push(`${obj}.${method}`); return ok([6]); }
    if (obj === 'uci' && method === 'get') mock.realGets.push(args);
    if (obj === 'flab.network' && method === 'config') mock.realConfigReads++;
    return null;
  }
  mock.cfg ??= makeConfig();
  if (mock.expired && ['uci', 'flab.routing', 'network.interface', 'session'].includes(obj)) return denied;
  if (mock.noRead && obj === 'flab.network' && method === 'config') return denied;
  if (obj === 'flab.network' && method === 'config') { mock.calls.push('flab.network.config'); mock.configReads++; return ok([0, networkConfig()]); }
  if (obj === 'uci') { mock.calls.push(`uci.${method}`); return ok(uci(method, args)); }
  if (obj === 'network.interface' && method === 'dump') return ok([0, { interface: interfaces() }]);
  if (obj === 'flab.routing' && method === 'status') {
    // The real answer (rules, tables) with the kernel's routes replaced by those of the mocked config.
    const real = (await (await route.fetch()).json()).result[1];
    return ok([0, { ...real, available: !mock.noKernel, routes: mock.noKernel ? [] : kernelRoutes(), table_ids: { main: 254, local: 255, default: 253, voip: 100 } }]);
  }
  return null;
}
//#endregion

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1300 }, colorScheme: 'light' });
const errors = [];
await ctx.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  const reply = body ? await answer(body, route) : null;
  return reply ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(reply) }) : route.continue();
});
// Opens the Static routes tab of the Routing page with a session in sessionStorage, the way a real sign-in leaves the tab.
const open = async acls => {
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.addInitScript(([id, a]) => {
    sessionStorage.setItem('sid', id);
    sessionStorage.setItem('acls', JSON.stringify(a));
  }, [sid, acls ?? rootAcls]);
  // The page shows one section at a time; the checks below work on all of them, so every panel is shown at once (a stylesheet made in the page, which its CSP allows).
  p.on('domcontentloaded', () => p.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.rt-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
  await p.goto(`${baseUrl}#routing`);
  await p.waitForSelector('.rt-sections, .set-note.bad, .login-form', { state: 'attached', timeout: 20000 });
  return p;
};
// The ACLs of a login that may read the config but not change it, and of one that may change it but not read it.
const readOnlyAcls = (() => { const a = clone(rootAcls); a.ubus.uci = a.ubus.uci.filter(m => ['changes', 'configs'].includes(m)); return a; })();
const noReadAcls = (() => { const a = clone(rootAcls); a.ubus['flab.network'] = a.ubus['flab.network'].filter(m => m !== 'config'); return a; })();
let page = await open();

// Helpers: the bell, the rows, the side panel and screenshots.
const bar = () => page.locator('.set-bar').first();
// The bell of the top row: the pending edits, with Discard and Save, are in its menu.
const bell = () => page.locator('a[aria-label^="Show pending changes"]');
const openBell = async () => { if (await bell().getAttribute('aria-expanded') !== 'true') await bell().click(); };
// Whether the bell reports unsaved edits.
const pending = async () => /^Show pending changes: \d+ unsaved/.test(await bell().getAttribute('aria-label'));
const saveBtn = () => page.locator('.set-pending button:has-text("Save and apply")').first();
// Saves the pending edits: opens the bell and presses Save and apply.
const save = async () => { await openBell(); await saveBtn().click(); };
const summary = () => page.locator('.set-bar-summary').first().innerText().then(t => t.trim());
const changes = () => page.locator('.set-changes').first().evaluate(e => e.textContent);
// The row of the route with this target.
const rowOf = target => page.locator('tr[id^="rt-static-"]').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9a-f:./])`) }) });
// The text of a column of a row (0 target, 1 gateway, 2 interface, 3 metric, 4 table, 5 type), and the badge of the state column.
const colOf = async (row, n) => (await row.locator('td').nth(n).innerText()).replace(/\s+/g, ' ').trim();
const badgeOf = async row => (await row.locator('td').nth(-2).locator('.badge').allInnerTexts()).join('|').trim();
// What the "Consulted by" column says: the table and the policy rules that look it up.
const reachOf = async row => (await row.locator('.rt-s-reach').innerText()).replace(/\s+/g, ' ').trim();
// The side panel and its form.
const drawer = () => page.locator('aside.fl-drawer');
const field = label => drawer().locator('.set-field').filter({ has: page.locator('label', { hasText: new RegExp(`^\\s*${label}\\s*$`) }) }).or(drawer().locator('.set-check', { hasText: new RegExp(`^\\s*${label}`) })).first();
const input = label => field(label).locator('input, select').first();
const accept = () => drawer().locator('.fl-drawer-foot button.btn-primary');
const notes = () => drawer().locator('.set-note').allInnerTexts().then(t => t.join(' | '));
// Opens the options of the route with this target in the side panel.
const openRoute = async target => { await rowOf(target).locator('button[aria-label="Route settings"]').click(); await drawer().waitFor(); };
// Accepts the form of the side panel and waits for it to close.
const done = async () => { await accept().click(); await drawer().waitFor({ state: 'detached' }); };
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `routeedit-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// Waits for the review to report the result of a save and returns its text.
const outcome = async () => { const n = page.locator('.set-bar .set-outcome.ok, .set-bar .set-outcome.bad').first(); await n.waitFor({ timeout: 20000 }); return (await n.innerText()).trim(); };
const refresh = async () => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(800); };
const discard = async () => { await openBell(); await page.locator('.set-pending button:has-text("Discard edits")').first().click(); await page.waitForTimeout(600); };
// The confirmation before a change to a default route.
const confirmation = () => page.locator('dialog[open]:has-text("This change can cut your connection")');
// The routes of one family in the mock config, by target.
const sectionOf = target => Object.entries(mock.cfg).find(([, s]) => s.target === target);

//#region The real router (read only)
console.log('== the real router (read only: nothing is written, nothing is staged) ==');
check(await page.locator('.rt-static-table').count() === 2 && await page.locator('.rt-routes').count() === 1, 'one Routes view shows the static tables and the final route list', await page.locator('main').innerText());
check(await bar().isHidden() && await page.locator('.rt-static button:has-text("Add IPv4 route")').count() === 1, 'nothing is pending, and a route can be added');
check(mock.realConfigReads >= 1 && !mock.realGets.some(g => g.config === 'network'), 'the tab read the network config through flab.network config and never with uci get', JSON.stringify({ reads: mock.realConfigReads, gets: mock.realGets }));
await shot('real');
const staged = await page.evaluate(async () => {
  const sid = sessionStorage.getItem('sid');
  return (await (await fetch('/ubus', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [sid, 'uci', 'changes', {}] }) })).json()).result[1].changes;
});
check(Object.keys(staged).length === 0 && mock.unsafe.length === 0, 'nothing is staged on the router and no write was attempted', JSON.stringify({ staged, unsafe: mock.unsafe }));
//#endregion

//#region Mock: reading
mock.on = true;
await page.close();
page = await open();
console.log('\n== reading (mock router) ==');
check(await page.locator('.rt-static-table').nth(0).locator('tbody tr').count() === 4 && await page.locator('.rt-static-table').nth(1).locator('tbody tr').count() === 1, 'four IPv4 routes and one IPv6 route', await page.locator('main').innerText());
check(/MTU 1400/.test(await colOf(rowOf('10.9.0.0/16'), 0)) && !/255\.255/.test(await colOf(rowOf('10.9.0.0/16'), 0)), 'an older netmask is shown as one prefix in the target, with the MTU beside it');
const rDef = rowOf('0.0.0.0/0'), rOld = rowOf('10.9.0.0/16'), rOff = rowOf('172.16.0.0/12'), rBh = rowOf('203.0.113.0/24'), r6 = rowOf('::/0');
check(await colOf(rDef, 2) === 'wan' && await colOf(rBh, 5) === 'blackhole' && await colOf(rBh, 4) === 'voip', 'interface, type and table are shown');
const states = [await badgeOf(rDef), await badgeOf(rOld), await badgeOf(rOff), await badgeOf(rBh), await badgeOf(r6)];
check(states.join() === 'installed,installed,disabled,installed,installed', 'the state column says what the kernel holds of each route (a disabled route says disabled)', states.join());
const reach = [await reachOf(rDef), await reachOf(r6)];
check(/^main\b.*rule 32766/.test(reach[0]) && /^main\b.*rule 32766/.test(reach[1]), 'the Consulted by column names the table and the kernel rule that looks it up', reach.join(' | '));
check(/^voip\b/.test(await reachOf(rBh)), 'a route in a named table shows that table', await reachOf(rBh));
const tileText = (await page.locator('.tile:has(.label:text-is("Static routes"))').innerText()).replace(/\s+/g, ' ').trim();
check(/static routes 5 4 installed · 0 not installed · 1 disabled/i.test(tileText), 'one card counts the routes: configured, installed, not installed, disabled', tileText);
check(mock.configReads >= 1 && mock.networkGets.length === 0 && !(await page.locator('main').innerHTML()).includes(SECRET), 'in the mock too the config is read through flab.network config only, and a secret is never in the page', JSON.stringify(mock.networkGets));
const sections = (await page.locator('.rt-tab .fw-medium').allInnerTexts()).map(t => t.trim()).join();
check(/^Where does a packet go\?,Rules,main,.*,Interfaces,Static routes,All routes$/.test(sections), 'the sections are listed on the left', sections);
const order = await page.evaluate(() => ['.rt-how', '.rt-rules', '.rt-table-head', '.rt-static', '.rt-routes'].map(s => document.querySelector(s)).map((n, i, all) => i === 0 || Boolean(all[i - 1].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)));
check(order.every(Boolean), 'the sections follow the kernel: how it works, the rules, the tables, static routes, all routes', JSON.stringify(order));
const topTiles = await page.locator('.fl-summary .tile .label').allTextContents();
check(topTiles.includes('Static routes') && topTiles.length === 3 && await page.locator('.rt-static-section .tile').count() === 0, 'the static-route card is with the default routes at the top', topTiles.join('|'));
check(/Where static routes fit[\s\S]*Consulted by/.test(await page.locator('.rt-static .rt-static-how').innerText()), 'the Static routes section explains where they fit');
check(await page.locator('.rt-static-table button[aria-label="Route settings"] use[href$="#gear"]').count() >= 5 && await page.locator('.rt-static-table input').count() === 0, 'a route has a cogwheel for its options and no input in the table');
const finalRoutes = await page.locator('.rt-routes tbody').innerText();
check(/172\.16\.0\.0\/12[\s\S]*disabled/.test(finalRoutes) && /203\.0\.113\.0\/24/.test(finalRoutes),
  'the final list includes disabled and custom-table static routes', finalRoutes);
await shot('reading');
mock.noKernel = true;
await refresh();
check(await page.locator('.rt-static-table').count() === 2 && /10\.9\.0\.0\/16[\s\S]*state unknown/.test(await page.locator('.rt-routes tbody').innerText()),
  'configured routes remain visible in the final list when kernel state is unavailable');
mock.noKernel = false;
await refresh();
//#endregion

//#region Editing
console.log('\n== editing a route (the side panel) ==');
await openRoute('10.9.0.0/16');
check(await page.locator('dialog[open]').count() === 0 && /IPv4 route 10\.9\.0\.0\/16/.test(await drawer().locator('.fl-drawer-head').innerText()) && /table-active/.test(await rOld.getAttribute('class')), 'the route opens in a side panel, not a dialog, and its row is marked');
check(await input('Target').inputValue() === '10.9.0.0/16' && await input('MTU').inputValue() === '1400' && await accept().isEnabled(), 'the form holds the values of the route and can be accepted as it is');
await input('Target').fill('not a network');
check(await accept().isDisabled() && await input('Target').evaluate(e => e.classList.contains('is-invalid')) && /not an IPv4 address/.test(await notes()), 'an invalid target is marked in the form and blocks it', await notes());
await input('Target').fill('10.9.0.0/24');
check(await accept().isEnabled() && !await pending(), 'a valid edit can be accepted; nothing is pending until it is');
await page.keyboard.press('Escape');
await page.locator('dialog.fl-dialog button:has-text("Discard")').click();
await drawer().waitFor({ state: 'detached' });
check(!await pending() && !/table-active/.test(await rOld.getAttribute('class')), 'discarding throws the edit away and unmarks the row');
await openRoute('10.9.0.0/16');
await input('Target').fill('10.9.0.0/24');
await done();
check(await pending() && /1 unsaved change/.test(await summary()), 'accepting the form puts the change into the bell', await summary());
await openBell();
check(/IPv4 route 10\.9\.0\.0\/16: Target.*10\.9\.0\.0\/16.*→.*10\.9\.0\.0\/24/.test(await changes()), 'the review says what the route was and becomes', await changes());
await shot('edited');
mock.calls = [];
await save();
check(/^Saved/.test(await outcome()), 'a successful save says so');
check(/^uci\.changes( uci\.(set|add|delete))+ uci\.apply( flab\.network\.config)+/.test(mock.calls.join(' ')), 'it checked all leftovers, staged, applied and read back through flab.network config', mock.calls.join(' '));
check(mock.cfg.cfg03.target === '10.9.0.0/24' && !('netmask' in mock.cfg.cfg03) && mock.cfg.cfg03.mtu === '1400', 'the prefix went into target, the older netmask option was removed and the other options kept', JSON.stringify(mock.cfg.cfg03));

console.log('\n== adding and removing routes ==');
await page.click('button:has-text("Add IPv4 route")');
await drawer().waitFor();
check(/Add an IPv4 route/.test(await drawer().locator('.fl-drawer-head').innerText()) && await accept().isDisabled() && /Add to the changes/.test(await accept().innerText()) && !await pending(), 'Add route opens an empty form in the side panel; it cannot be accepted yet and is not a change');
await input('Target').fill('10.20.0.0/16');
await input('Gateway').fill('192.168.1.253');
await input('Interface').selectOption('lan');
check(await accept().isEnabled(), 'a filled-in form can be accepted');
await done();
check(/1 unsaved change/.test(await summary()), 'a new route is one change', await summary());
check(/new/.test(await badgeOf(rowOf('10.20.0.0/16'))) && /rt-s-new/.test(await rowOf('10.20.0.0/16').getAttribute('class')), 'its row says it is new');
await save();
check(/^Saved/.test(await outcome()), 'the new route is saved without a question (it is not a default route)');
const added = sectionOf('10.20.0.0/16');
check(added && added[1]['.type'] === 'route' && added[1].interface === 'lan' && added[1].gateway === '192.168.1.253' && !('disabled' in added[1]), 'the route was added as a route section with its options', JSON.stringify(added));
check(await badgeOf(rowOf('10.20.0.0/16')) === 'installed', 'and the kernel now holds it');
await page.click('button:has-text("Add IPv6 route")');
await drawer().waitFor();
await input('Target').fill('2001:db8:5::/48');
await input('Gateway').fill('fd00::fe');
await input('Interface').selectOption('lan');
await done();
await save();
await outcome();
check(sectionOf('2001:db8:5::/48')?.[1]['.type'] === 'route6', 'an IPv6 route is added as a route6 section');
await rowOf('172.16.0.0/12').locator('button[aria-label="Remove this route"]').click();
check(/rt-s-removed/.test(await rowOf('172.16.0.0/12').getAttribute('class')) && /to be removed/.test(await badgeOf(rowOf('172.16.0.0/12'))), 'a removed route is struck through until saved');
await rowOf('172.16.0.0/12').locator('button:has-text("Undo")').click();
check(!await pending(), 'Undo puts it back, and nothing is pending');
await rowOf('172.16.0.0/12').locator('button[aria-label="Remove this route"]').click();
await save();
check(/^Saved/.test(await outcome()) && !sectionOf('172.16.0.0/12'), 'a removed route is deleted from the config');
await shot('after-save');
//#endregion

//#region The default route
console.log('\n== a change to a default route ==');
await openRoute('0.0.0.0/0');
await input('Enabled').uncheck();
await done();
mock.calls = [];
await save();
await confirmation().waitFor({ timeout: 10000 });
check(/default route/.test(await confirmation().innerText()) && !mock.calls.includes('uci.apply'), 'the page asks first, and nothing is applied yet', await confirmation().innerText());
await shot('confirm');
await confirmation().locator('button:has-text("Cancel")').click();
await confirmation().waitFor({ state: 'detached' });
await page.waitForTimeout(500);
check(!mock.calls.includes('uci.apply') && mock.staged.length === 0 && mock.cfg.cfg01.disabled === undefined, 'Cancel leaves the router as it was and nothing staged', mock.calls.join(' '));
check(await pending(), 'the edit stays pending');
await save();
await confirmation().waitFor({ timeout: 10000 });
await confirmation().locator('button:has-text("Apply the change")').click();
check(/^Saved/.test(await outcome()) && mock.cfg.cfg01.disabled === '1', 'Apply the change saves it', JSON.stringify(mock.cfg.cfg01));
check(await badgeOf(rowOf('0.0.0.0/0')) === 'disabled', 'and the route shows as disabled');
//#endregion

//#region Failures
console.log('\n== a change the router does not keep ==');
mock.dropWrites = true;
await openRoute('203.0.113.0/24');
await input('MTU').fill('1300');
await done();
await save();
const bad = await outcome();
check(/rolled back/.test(bad) && /does not hold the routes that were saved/.test(bad), 'a router that applies nothing is detected, and the outcome says the change was rolled back', bad);
check(mock.staged.length === 0 && mock.cfg.cfg05.mtu === undefined && /1 unsaved change/.test(await summary()), 'nothing is left staged, the config is as before and the edit stays pending');
mock.dropWrites = false;
mock.confirmFails = true;
await save();
const refused = await outcome();
check(/confirmation failed/i.test(refused) && /outcome is uncertain/.test(refused) && mock.cfg.cfg05.mtu === undefined,
  'an expired confirmation with no active rollback snapshot is reported as uncertain, not as acknowledged recovery', refused);
mock.confirmFails = false;
await save();
check(/^Saved/.test(await outcome()) && mock.cfg.cfg05.mtu === '1300', 'and the retry succeeds');

console.log('\n== a saved route that never reaches the kernel ==');
mock.hideRoute = '10.9.0.0/24';
await openRoute('10.9.0.0/24');
await input('Metric').fill('13');
await done();
await save();
const absent = await outcome();
check(/installation.*could not be verified/.test(absent) && /confirmed by the router/.test(absent)
  && mock.cfg.cfg03.metric === undefined, 'failed kernel installation is detected and rolled back even though UCI saved it', absent);
mock.hideRoute = null;
await discard();

console.log('\n== leftovers staged in the session ==');
mock.staged = [['set', 'cfg05', 'metric', '5']];
await refresh();
check(/1 change\(s\) are already staged in this session/.test(await page.locator('main').innerText()), 'changes staged earlier are said so above the tables');
await page.click('button:has-text("Discard this page\'s staged changes")');
await page.waitForTimeout(800);
check(mock.staged.length === 0 && !/already staged/.test(await page.locator('main').innerText()), 'Discard them reverts them');
//#endregion

//#region Permissions and the session
console.log('\n== a login that may not write ==');
mock.cfg = null;
await page.close();
page = await open(readOnlyAcls);
check(await page.locator('button:has-text("Add IPv4 route")').isDisabled(), 'no route can be added');
await rowOf('0.0.0.0/0').locator('button[aria-label="Route settings"]').click();
await drawer().waitFor();
check(await input('Target').isDisabled() && await accept().isDisabled(), 'the options can be read in the side panel, but not changed');
check(/not allowed to change the configuration/.test(await page.locator('main').innerText()), 'and the page says why');
await shot('no-write');
await page.close();
mock.noRead = true;
page = await open(noReadAcls);
check(await page.locator('.rt-static-table').count() === 0 && /cannot be read/.test(await page.locator('main').innerText()), 'a login that may not read the config sees a message instead of the tables', await page.locator('main').innerText());
await page.close();
mock.noRead = false;

console.log('\n== the session expires while saving ==');
page = await open();
await openRoute('203.0.113.0/24');
await input('MTU').fill('1200');
await done();
mock.expired = true;
await openBell().catch(() => {});
await saveBtn().click({ timeout: 5000 }).catch(() => {});
await page.waitForSelector('.login-form', { timeout: 20000 });
check(await page.locator('.login-form').isVisible(), 'the page returns to the sign-in screen');
mock.expired = false;
await page.close();
//#endregion

check(mock.unsafe.length === 0, 'no write ever reached the real router', mock.unsafe.join());
check(errors.length === 0, 'the page logged no errors', errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\nFAILED: ${failed}` : '\nall static routes browser checks passed');
process.exit(failed ? 1 : 0);
