// Browser test of the DNS page. A real browser opens the deployed UI; flab.dns status is answered with the replies the backend
// run produced for each scenario (see mkfx.mjs / assert.mjs), so every tile, finding and card can be driven for both engines,
// for both together, for a stopped and for a missing resolver WITHOUT depending on or touching the router's resolver.
// Everything else (login, system board) goes to the real router; the page only ever reads.
// Usage: node live.mjs <work dir with out/<scenario>.json>   (env: FLAB_SID, FLAB_ACLS, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';

const work = process.argv[2];
const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;   // a session made by tests/TestSession.ps1, so no password is needed
const acls = JSON.parse(process.env.FLAB_ACLS);   // what that session may call, like the ACLs of a real sign-in
const shots = process.env.FLAB_SHOTS;
// The parsed output of scenario `name`.
const load = name => JSON.parse(fs.readFileSync(path.join(work, 'out', `${name}.json`), 'utf8'));
const facts = JSON.parse(fs.readFileSync(path.join(work, 'facts.json'), 'utf8'));
// A deep copy, so a test can edit a fixture without touching the original.
const clone = o => JSON.parse(JSON.stringify(o));
// A value as JSON, for comparing structures.
const j = o => JSON.stringify(o);
// A number the way the page writes it, with thousands separators.
const num = n => n.toLocaleString('en-US');

let failed = 0;
// Records one assertion: prints PASS/FAIL with the message (plus `extra` diagnostics on failure) and counts failures.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };

//#region The mock router
const mock = { reply: clone(load('unbound')), dnsCalls: 0, dnsMethods: new Set(), writes: [], unknownFlab: [] };

// A stateful mock of rpcd's uci object for the one config the page edits (the current scenario's `config_section`). The
// committed options are the scenario's plus the changes applied so far; staged edits wait for `apply`; `rollback` restores what
// was there before the apply. Any write to another config is refused and counted in mock.writes, so the test can show the page
// never touched anything else, and nothing here reaches the router.
const uciMock = {
  applied: [], staged: [], backup: null, log: [], failApply: false, engineDown: false,
  // Forgets every edit (a new scenario starts from its own options).
  reset() { this.applied = []; this.staged = []; this.backup = null; },
  // The options of the main section: the scenario's, with the applied edits (and the staged ones when asked). The `server` list of
  // dnsmasq is kept apart (see servers()), and zone sections are not options.
  values(withStaged) {
    const vals = clone(mock.reply.config ?? {});
    const main = mock.reply.config_section?.name;
    for (const op of [...this.applied, ...(withStaged ? this.staged : [])]) {
      if (op.section !== main) continue;
      if (op.kind === 'set') Object.assign(vals, op.values);
      else for (const o of op.options ?? []) delete vals[o];
    }
    delete vals.server;
    return vals;
  },
  // dnsmasq's `server` entries: the scenario's, with the applied edits of the list (and the staged ones when asked).
  servers(withStaged) {
    let list = (mock.reply.forward_uci ?? []).map(e => e.value);
    const main = mock.reply.config_section?.name;
    for (const op of [...this.applied, ...(withStaged ? this.staged : [])]) {
      if (op.section !== main) continue;
      if (op.kind === 'set' && op.values.server) list = [...op.values.server];
      if (op.kind === 'delete' && op.options?.includes('server')) list = [];
    }
    return list;
  },
  // Unbound's zone sections: the scenario's, with the applied edits (add, set, delete). Each is { section, type, enabled, zones,
  // servers, options } as the plugin reports it.
  zones() {
    const map = new Map((mock.reply.forward_uci ?? []).map(e => [e.section, clone(e)]));
    const main = mock.reply.config_section?.name;
    for (const op of this.applied) {
      if (op.section === main) continue;
      if (op.kind === 'add') {
        const { zone_type: type, enabled, zone_name: zones, server: servers, ...options } = op.values;
        map.set(op.section, { section: op.section, type, enabled: enabled === '1', zones: [...zones], servers: [...(servers ?? [])], options });
      } else if (op.kind === 'set' && map.has(op.section)) {
        const e = map.get(op.section);
        for (const [k, v] of Object.entries(op.values)) {
          if (k === 'enabled') e.enabled = v === '1';
          else if (k === 'zone_name') e.zones = [...v];
          else if (k === 'server') e.servers = [...v];
          else e.options[k] = v;
        }
      } else if (op.kind === 'delete' && map.has(op.section)) {
        if (!op.options) map.delete(op.section);
        else for (const o of op.options) { const e = map.get(op.section); if (o === 'server') e.servers = []; else if (o === 'zone_name') e.zones = []; else delete e.options[o]; }
      }
    }
    return [...map.values()];
  },
  // What a status shows after the applied edits: the options, the zones and, for Unbound, the running forwarders of the enabled
  // forward zones (the rows of the extension file stay as they were).
  apply(r) {
    if (!r.config_section) return;
    r.config = this.values(false);
    // Until an edit was applied the scenario's own rows are what the status shows.
    if (!this.applied.length) return;
    if (r.configured === 'dnsmasq') r.forward_uci = this.servers(false).map((value, index) => ({ index, value }));
    if (r.configured !== 'unbound') return;
    const flags = new Map((r.forwards ?? []).map(f => [f.zone, f.flags]));
    r.forward_uci = this.zones();
    r.forwards = [
      ...(r.forwards ?? []).filter(f => f.source !== 'uci'),
      ...r.forward_uci.filter(e => e.enabled && e.type === 'forward_zone').flatMap(e => e.zones.map(zone => ({ zone, servers: e.servers, flags: flags.get(zone) ?? [], tls: e.options.tls_upstream === '1', source: 'uci', section: e.section }))),
    ];
  },
  // Answers one call of the uci object, or null for a method the mock does not know.
  call(method, args, ok, denied, invalid, noData) {
    const sec = mock.reply.config_section;
    const own = sec && args?.config === sec.config;
    this.log.push({ method, args: clone(args ?? {}) });
    if (['set', 'delete', 'add'].includes(method) && !own) { mock.writes.push(`uci.${method} ${args?.config}`); return denied; }
    if (method === 'get') return own ? ok({ values: { [sec.name]: { '.type': mock.reply.configured === 'unbound' ? 'unbound' : 'dnsmasq', '.name': sec.name, ...this.values(true) } } }) : ok({ values: {} });
    if (method === 'set') { this.staged.push({ kind: 'set', section: args.section, values: args.values }); return ok({}); }
    if (method === 'add') { this.staged.push({ kind: 'add', section: args.name, type: args.type, values: args.values }); return ok({ section: args.name }); }
    if (method === 'delete') { this.staged.push({ kind: 'delete', section: args.section, options: args.options }); return ok({}); }
    if (method === 'changes') {
      const list = this.staged.flatMap(op => op.kind === 'add' ? [['add', op.section, op.type]]
        : op.kind === 'set' ? Object.entries(op.values).map(([k, v]) => ['set', op.section, k, v]) : (op.options ?? [null]).map(o => (o ? ['remove', op.section, o] : ['remove', op.section])));
      return ok({ changes: args.config ? (own ? list : []) : (sec && list.length ? { [sec.config]: list } : {}) });
    }
    if (method === 'revert') { if (!own) return denied; this.staged = []; return ok({}); }
    if (method === 'apply') {
      if (this.failApply) return invalid;
      this.backup = clone(this.applied);
      this.applied.push(...this.staged);
      this.staged = [];
      return ok({});
    }
    if (method === 'confirm') { if (!this.backup) return noData; this.backup = null; return ok({}); }
    if (method === 'rollback') {
      if (!this.backup) return noData;
      this.staged = this.applied.slice(this.backup.length);
      this.applied = this.backup;
      this.backup = null;
      return ok({});
    }
    return null;
  },
};

// The JSON-RPC answer for a request the mock handles, or null to let it through to the real router.
function answer(body) {
  const [, obj, method, args] = body.params;
  // Wraps data as a successful JSON-RPC result.
  const ok = data => ({ jsonrpc: '2.0', id: body.id, result: [0, data] });
  const denied = { jsonrpc: '2.0', id: body.id, result: [6] };
  const invalid = { jsonrpc: '2.0', id: body.id, result: [2] };
  const noData = { jsonrpc: '2.0', id: body.id, result: [5] };
  if (obj === 'uci') {
    const r = uciMock.call(method, args ?? {}, ok, denied, invalid, noData);
    return r ?? ok({});
  }
  if (obj === 'flab.dns') {
    mock.dnsMethods.add(method);
    if (method === 'files') return ok(clone(mock.files ?? {}));
    // The checks and the save of the user's files never reach the router: a text with "bogus" is refused, and a saved file
    // never starts.
    if (method === 'draft_check') {
      const bad = args.files[0].content.includes('bogus');
      return ok({ ok: !bad, output: bad ? `/etc/unbound/${args.files[0].name}:2: error: unknown keyword 'bogus'\n` : '', unused: [] });
    }
    if (method === 'file_save') { mock.saved = args.files; return ok({ ok: true }); }
    if (method === 'save_status') return ok({ state: 'restored' });
    mock.dnsCalls++;
    const r = clone(mock.reply);
    // The status reads the configuration fresh, so it shows the edits that were applied; a resolver that "stopped" while an
    // applied change waits for its confirmation is how the test makes a change go wrong.
    if (r.config_section) uciMock.apply(r);
    if (uciMock.engineDown && uciMock.backup && r.engines?.[r.configured]) r.engines[r.configured].running = false;
    return ok(r);
  }
  // The shell's own cache check (flab.system build and modules, once per page load) is not the page's business; the real router answers it.
  if (obj.startsWith('flab.') && obj !== 'flab.dns' && !(obj === 'flab.system' && ['build', 'modules'].includes(method))) mock.unknownFlab.push(`${obj}.${method}`);
  return null;
}
//#endregion

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light', locale: 'en-US' });
const errors = [];
await ctx.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  const reply = body ? answer(body) : null;
  return reply ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(reply) }) : route.continue();
});
const page = await ctx.newPage();
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.addInitScript(([id, granted]) => {
  sessionStorage.setItem('sid', id);
  // A test can replace the permissions (a login that may not write) by keeping them under another key.
  sessionStorage.setItem('acls', sessionStorage.getItem('flab-test-acls') ?? JSON.stringify(granted));
}, [sid, acls]);

// The page shows one section at a time; the checks below work on every option, zone and counter, so every panel is shown at once (a stylesheet
// made in the page, which the page's CSP allows) whenever a document has loaded. The section list itself is checked on its own.
page.on('domcontentloaded', () => page.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('.dns-panel[hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
// Helpers: tiles, banner, cards, rows and screenshots.
const tile = async label => {
  const t = page.locator('.tile').filter({ has: page.locator('.label', { hasText: new RegExp(`^${label}$`) }) });
  return { value: (await t.locator('.value').innerText()).trim(), sub: (await t.locator('.sub').innerText()).trim(), cls: await t.locator('.value').getAttribute('class') };
};
// The labels of all the tiles.
const tileLabels = () => page.locator('.tile .label').allTextContents().then(t => t.map(x => x.trim()));
// The text of the network health banner.
const banner = () => page.locator('.net-health').first().innerText().then(t => t.replace(/\s+/g, ' ').trim());
// The CSS classes of the network health banner, which carry its severity.
const bannerClass = () => page.locator('.net-health').first().getAttribute('class');
// The card whose header contains `title`.
const cardOf = title => (title === 'Configuration' ? page.locator('.dns-panel:not(#dns-panel-zones):not(#dns-panel-activity)') : page.locator(`#dns-panel-${title.toLowerCase()}`));
// The sections of the page, as listed on the left.
const headers = () => page.locator('.dns-tab .fw-medium').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
// The text of an element with its white space collapsed.
const text = loc => loc.innerText().then(t => t.replace(/\s+/g, ' ').trim());
// The texts of all the matching elements, each with its white space collapsed.
const texts = loc => loc.allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
// Clicks Refresh and waits `ms` for the page to redraw.
const refresh = async (ms = 700) => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(ms); };
// Shows a reply: sets the mock and refreshes.
const show = async (reply, ms) => { mock.reply = clone(reply); uciMock.reset(); await refresh(ms); };
// Saves a full-page screenshot named after `label`, when a screenshot folder is set.
const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `dns-${label.replace(/\W+/g, '-')}.png`), fullPage: true }); };
// The browser's span text of core/format.js fmtSpan.
const span = s => { s = Math.round(s); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor(s % 86400 / 3600)}h`; };
// All the rows of the zones table.
const zoneRows = () => page.locator('.dns-table tbody tr');
// The rows as text, without the number of the first column.
const zoneTexts = async () => (await texts(zoneRows())).map(r => r.replace(/^\d+\s+/, ''));
// The row of the zone with this name (a section of /etc/config/unbound).
const zoneRow = name => zoneRows().filter({ has: page.locator('.dns-zone-name', { hasText: new RegExp(`^${name}$`) }) });
// The text box that filters the zones.
const filterBox = () => page.locator('input[placeholder^="Filter zones"]');

//#region Unbound
await page.goto(`${baseUrl}#dns`);
await page.waitForSelector('.tile', { timeout: 20000 });
console.log('== Unbound with extended statistics ==');
const nav = (await page.locator('.fl-menu .dropdown-item').allInnerTexts()).map(t => t.trim());
check(nav.indexOf('DNS') === nav.indexOf('DHCP') + 1 && !nav.includes('Dynamic DNS'), 'the combined DNS page is in the Network menu after DHCP', nav.join(' | '));
check((await page.locator('select.cmd-view').evaluate(s => s.selectedOptions[0]?.textContent.trim())) === 'DNS resolver', 'the resolver tab is selected');
check((await page.locator('.page-title').innerText()).trim() === 'DNS', 'the page title');
check((await tileLabels()).join() === 'Resolver,Queries,Answered from cache,Resolution time,Upstream servers,DNSSEC', 'six tiles in order', (await tileLabels()).join());
const T = facts.ubT;
let x = await tile('Resolver');
check(x.value === 'Unbound' && x.sub === `1.26.2 · up ${span(273600)}`, 'resolver: the engine, its version and uptime', `${x.value} | ${x.sub}`);
x = await tile('Queries');
check(x.value === num(T.queries) && x.sub === `since start · ${Math.round(T.queries / (273600 / 60))} per minute`, 'queries since start and the average per minute', `${x.value} | ${x.sub}`);
x = await tile('Answered from cache');
check(x.value === `${Math.round(T.hits / T.queries * 100)}%` && x.sub === `${num(T.hits)} hits · ${num(T.queries - T.hits)} misses`, 'cache hit share with hits and misses', `${x.value} | ${x.sub}`);
x = await tile('Resolution time');
check(x.value === '51.2 ms' && /^median 32\.1 ms/.test(x.sub), 'resolution time: average and median', `${x.value} | ${x.sub}`);
x = await tile('Upstream servers');
check(x.value === '4' && x.sub === '4 default forwarders · 0 from the WAN', 'upstream servers: the default forwarders; the WAN ones are not among the servers in force', `${x.value} | ${x.sub}`);
x = await tile('DNSSEC');
check(x.value === 'Validating' && !/text-warning/.test(x.cls), 'DNSSEC validating');
let b = await banner();
check((await bannerClass()).includes('warn') && /3 answers failed DNSSEC validation/.test(b) && /12 queries were dropped by rate limiting \(150 per second and client\)/.test(b) && /1 conditional zone \(proxy\.dsl\.vodafone\.it\) is forwarded in clear text/.test(b), 'findings: bogus answers, rate limiting and the one clear-text public zone', b);
check(!/clear text to a public resolver/.test(b) && !/SERVFAIL/.test(b), 'the default forwarders over TLS and 1.9% SERVFAIL are not reported', b);
const heads = await headers();
check(j(heads) === '["General","Security and privacy","Local names and DHCP","Performance and cache","Zones","Activity"]' && await page.locator('.dns-try').count() === 0, 'the sections are listed in order: the four areas of the configuration, Zones and Activity; no Forwarding, Upstream from the WAN or Try it card', heads.join(' | '));
{
  const state = page.locator('#dns-panel-general .card-header .badge:not(.fl-rollback)');
  check(await state.count() === 1 && (await text(state)) === 'Unbound running' && /\bsuccess\b/.test(await state.getAttribute('class')) && /answers on port 53/.test(await state.getAttribute('title')) && /\/etc\/config\/unbound/.test(await text(page.locator('#dns-panel-general'))), 'the header of each option section says in green that Unbound is running (like the daemon card of the DHCP page), and the section names the file', await text(page.locator('#dns-panel-general .card-header')));
}
await page.waitForTimeout(400);
await refresh();
const actTables = await cardOf('Activity').locator('table').evaluateAll(t => t.map(x => Math.round(x.getBoundingClientRect().x)));
check(actTables.length === 2 && actTables[1] > actTables[0] + 300, 'the counters and the answer codes sit side by side', actTables.join());

console.log('\n== Listening on ==');
check(await cardOf('Configuration').locator('.dns-part').count() === 0 && (await page.locator('.dns-panel:not([hidden])').count()) === 1, 'the options are in four sections, General first and Security and privacy second, and one section is on show at a time; no separate "Listening on" part');
check(await page.locator('#dns-panel-general .dns-sock').count() === 2, 'the sockets are in the General panel');
let chips = await texts(page.locator('.dns-sock'));
check(chips.length === 2 && chips[0].startsWith('0.0.0.0:53 TCP/UDP') && chips[0].includes('all addresses') && chips[1].startsWith('[::]:53 TCP/UDP') && chips[1].includes('all addresses'), 'one chip per address and port, protocols together, wildcard marked "all addresses"', chips.join(' | '));
const sectionTitles = await texts(page.locator('#dns-panel-general .dns-sec-title'));
check(sectionTitles.map(t => t.toLowerCase()).join() === 'service and monitoring,listening on,listening and interfaces', 'General holds the sockets as a "Listening on" section between the service options and the listening options', sectionTitles.join(','));
check((await cardOf('Configuration').locator('.dns-listen .dns-area-legend').boundingBox()).y < (await page.locator('.dns-sock').first().boundingBox()).y, 'the legend sits above the chips');

console.log('\n== Zones ==');
const zc = cardOf('Zones');
check(/Unbound · 92 zones · 93 domains/.test(await text(zc.locator('.card-header'))), 'the header counts the zones (blocks) and their domains', await text(zc.locator('.card-header')));
await page.waitForTimeout(400);
await refresh();
check(same((await zc.locator('thead th').allInnerTexts()).map(x => x.trim().toLowerCase()), ['#', 'zone', 'domains', 'servers', 'flags', 'defined in']), 'the table has a column for the position, the zone, its domains, servers, flags and where it is defined');
let rows = await zoneTexts();
check((await zoneRows().count()) === 92 && rows.slice(0, 4).map(r => r.split(' ')[0]).join() === 'auth_icann,fwd_cloudflare,fwd_google,fwd_vodafone', 'one row per zone, in the order of the configuration: the 4 blocks of /etc/config/unbound, then the 88 zones of the extension file', String(await zoneRows().count()));
check(same(await texts(zoneRows().locator('td.dns-order')), Array.from({ length: 92 }, (_, i) => String(i + 1))) && /read after every block/.test(await zoneRows().nth(10).locator('td.dns-order').getAttribute('title')) && /longest matching domain wins/.test(await zc.locator('thead th').first().getAttribute('title')), 'the first column numbers them 1 to 92 (the extension file after the blocks), and says that the longest matching domain decides which zone answers');
const cfRow = zoneRow('fwd_cloudflare');
check(/Forward/.test(await text(cfRow.locator('td').nth(1))) && /^\. \(every other name\)/.test(await text(cfRow.locator('td').nth(2))) && await cfRow.locator('.dns-server').count() === 4 && (await texts(cfRow.locator('.dns-server'))).every(d => d.endsWith('TLS')) && (await cfRow.locator('.dns-server').nth(2).innerText()).startsWith('1.1.1.1'), 'the default forwarders are a forward zone for "." with four servers, each marked TLS', rows[1]);
const ggRow = zoneRows().filter({ hasText: 'fwd_google' });
check(/disabled/.test(await text(ggRow)) && /\. \(every other name\)/.test(await text(ggRow)), 'a disabled block is listed and says so');
const icRow = zoneRows().filter({ hasText: 'auth_icann' });
check(/Authoritative/.test(await text(icRow)) && /lax\.xfr\.dns\.icann\.org/.test(await text(icRow)) && await icRow.locator('.dns-domain').count() === 2 && !/ TLS|clear text/.test(await text(icRow)), 'an authoritative zone shows its type, servers and domains (two here), and no TLS state', await text(icRow));
const vod = zoneRows().filter({ hasText: 'fwd_vodafone' });
check(/clear text/.test(await text(vod)) && /proxy\.dsl\.vodafone\.it/.test(await text(vod)), 'a block keeps its clear-text badge');
const clearBadge = vod.locator('.badge', { hasText: 'clear text' }).first();
const clearTip = await clearBadge.getAttribute('title');
check(/public address/.test(clearTip) && /read every name/.test(clearTip) && /Use TLS/.test(clearTip) && /private addresses are not flagged/.test(clearTip), 'the "clear text" badge explains itself: a public address, no encryption, who can read the names, what to turn on, and that private addresses are not flagged', clearTip);
const insecureBadge = zoneRows().filter({ hasText: 'unbound_ext.conf' }).filter({ hasText: 'lab.formicalab.casa' }).locator('.badge', { hasText: 'not DNSSEC-validated' });
check(/domain_insecure/.test(await insecureBadge.getAttribute('title')) && /Domains without DNSSEC/.test(await insecureBadge.getAttribute('title')), 'the "not DNSSEC-validated" badge says where it comes from');
const legendBox = zc.locator('.dns-labels');
check(await legendBox.isVisible() && await legendBox.locator('summary').count() === 0 && await zc.locator('details.dns-labels').count() === 0 && /what the labels mean/i.test(await text(legendBox.locator('.dns-labels-title'))) && (await legendBox.boundingBox()).y < (await zc.locator('.dns-toolbar').boundingBox()).y && (await zc.locator('.dns-fwd-bar').boundingBox()).y < (await legendBox.boundingBox()).y, '"What the labels mean" is in the header of the card, always visible (no expander), above the toolbar');
const legendText = await text(legendBox);
check(same(await texts(legendBox.locator('dt')), ['clear text', 'TLS', 'not DNSSEC-validated', 'disabled', 'new edited removed']) && /public address/.test(legendText) && /Domains without DNSSEC/.test(legendText) && /not saved yet/.test(legendText), 'it explains clear text, TLS, not DNSSEC-validated, disabled and the pending states', legendText.slice(0, 200));
const searchBox = await zc.locator('.dns-toolbar .search').boundingBox();
const addBox = await zc.locator('.dns-toolbar button:has-text("Add zone")').boundingBox();
check(addBox.y < searchBox.y + searchBox.height && addBox.y + addBox.height > searchBox.y && addBox.x > searchBox.x + searchBox.width && addBox.x - (searchBox.x + searchBox.width) < 24 && await zc.locator('.dns-fwd-bar button').count() === 0, 'Add zone is on the toolbar, on the same line as the filter box and right next to it, and no longer in the header');
rows = await zoneTexts();
check(rows.some(r => r.startsWith('unbound_ext.conf') && /lab\.formicalab\.casa/.test(r) && /not DNSSEC-validated/.test(r)) && rows.some(r => r.startsWith('unbound_ext.conf') && /flumini\.formicalab\.casa/.test(r) && /192\.168\.8\.1/.test(r)), 'the zones of the extension file keep their flags');
await filterBox().fill('vodafone');
check((await zoneRows().count()) === 1 && /^\d+ fwd_vodafone/.test(await text(zoneRows())), 'the filter narrows the list to one');
check(await page.evaluate(() => document.activeElement?.placeholder?.startsWith('Filter zones')), 'typing in the filter does not take the focus away');
await filterBox().fill('10.1.252.68 privatelink');
check((await zoneRows().count()) === 43, 'every word must match: 43 zones of the extension file with that server and "privatelink"', String(await zoneRows().count()));
await filterBox().fill('authoritative');
check((await zoneRows().count()) === 1 && /^\d+ auth_icann/.test(await text(zoneRows())), 'the filter also knows the type of a zone');
await filterBox().fill('zzz');
check(/No zone matches the filter/.test(await text(zc)) && await zoneRows().count() === 0, 'a filter that matches nothing says so');
await filterBox().fill('');
const bar = await text(zc.locator('.dns-fwd-bar'));
check(/A zone is a block of \/etc\/config\/unbound with the servers and settings for a list of domains: 4 here, for 5 domains\./.test(bar) && /88 more only exist in \/etc\/unbound\/unbound_ext\.conf/.test(bar), 'the panel says what a zone is and how many there are', bar);
const fileRows = zoneRows().filter({ hasText: 'unbound_ext.conf' });
check((await fileRows.count()) === 88 && !/UCI/.test(await text(fileRows.first())) && await fileRows.first().locator('button.btn-icon').count() === 0, 'the 88 zones of the extension file are marked as such and have no edit or remove buttons');
check(await cfRow.locator('.badge', { hasText: 'UCI' }).getAttribute('title') === 'The zone section fwd_cloudflare of /etc/config/unbound.' && await cfRow.locator('button.btn-icon:not([disabled])').count() === 2, 'a block says which section it is, and has an enabled Edit and Remove button');
// The chips of the resolvers from the WAN (the first list of servers in the panel, above the table).
const wanChips = () => texts(zc.locator('.dns-servers').first().locator('.dns-server'));
check(same(await wanChips(), ['192.0.2.53 not used', '2001:db8:53::1 not used']) && /Unbound does not ask them: it sends queries to its own forwarders/.test(await text(zc)) && /WAN resolvers not used/.test(await text(zc.locator('.card-header'))), 'the WAN resolvers are in the Zones panel, above the table, and none is used');
{
  const used = load('unbound');
  used.forwards.push({ zone: 'wan.example', servers: ['192.0.2.53'], flags: [], tls: false, source: 'file' });
  await show(used);
  check(same(await wanChips(), ['192.0.2.53 in use', '2001:db8:53::1 not used']) && /Unbound asks some of them through a forward zone with option resolv_conf '1', for wan\.example/.test(await text(zc)) && /some WAN resolvers in use/.test(await text(zc.locator('.card-header'))), 'a WAN resolver that a forward zone asks is "in use" and the panel says through which zone');
  await show(load('unbound'));
}
await shot('unbound');

console.log('\n== Activity ==');
const act = cardOf('Activity');
const actRows = await texts(act.locator('tbody tr'));
check(/since the resolver started 3d 4h ago/.test(await text(act.locator('.card-header'))), 'the age of the counters is in the header');
check(actRows.some(r => r.startsWith('Answered from the cache') && r.includes(num(T.hits)) && r.includes('65%')) && actRows.some(r => r.startsWith('Rate limited') && r.includes('12')) && actRows.some(r => r.startsWith('DNSSEC bogus answers') && r.includes('3')), 'counters with their shares', actRows.join(' | '));
check(actRows.some(r => r.startsWith('NOERROR') && r.includes(num(44100))) && actRows.some(r => r.startsWith('SERVFAIL') && r.includes('910')) && actRows.some(r => r.startsWith('NXDOMAIN')), 'extended statistics: the answer codes', actRows.join(' | '));
const actCols = await act.locator('table').evaluateAll(t => t.map(x => Math.round(x.getBoundingClientRect().x)));
check(actCols.length === 2 && actCols[1] > actCols[0] + 300, 'the counters and the answer codes sit side by side', actCols.join());

console.log('\n== The sections and the options ==');
const conf = () => cardOf('Configuration');
check(j(await headers()) === '["General","Security and privacy","Local names and DHCP","Performance and cache","Zones","Activity"]', 'the sections are listed in order');
check((await texts(page.locator('.dns-tab .list-group-header, .list-group-header'))).join() === 'SETTINGS,FORWARDING,STATISTICS' || (await page.locator('.list-group-header').allTextContents()).join() === 'Settings,Forwarding,Statistics', 'under the headings Settings, Forwarding and Statistics');
check((await page.locator('#dns-tab-general').innerText()).includes('14 options') && (await page.locator('#dns-tab-security').innerText()).includes('11 options') && (await page.locator('#dns-tab-local').innerText()).includes('8 options') && (await page.locator('#dns-tab-perf').innerText()).includes('5 options') && /7 zones|92 zones/.test(await page.locator('#dns-tab-zones').innerText()), 'each section says how many options it holds');
check(await text(page.locator('#dns-panel-general .card-subtitle')) === 'port 53 · 3 LAN interfaces · remote control: local host, unencrypted · basic statistics' && await text(page.locator('#dns-panel-security .card-subtitle')) === 'DNSSEC on · rebind protection: block private addresses (rfc 1918 and 4193) · local clients only · 150 queries/s per client', 'the header of a section says how it is set');
// Which panels are on show (the stylesheet of the test shows them all; the hidden attribute is what the page controls).
const onShow = () => page.locator('.dns-panel:not([hidden])').evaluateAll(n => n.map(x => x.id));
check(j(await onShow()) === '["dns-panel-general"]', 'one section is on show at a time, General first', j(await onShow()));
await page.locator('#dns-tab-zones').click();
check(j(await onShow()) === '["dns-panel-zones"]' && await page.locator('#dns-tab-zones').getAttribute('aria-selected') === 'true', 'picking Zones shows it and hides the other');
await refresh();
check(j(await onShow()) === '["dns-panel-zones"]', 'the section on show stays when the page redraws');
await page.locator('#dns-tab-general').click();
const confText = (await conf().allInnerTexts()).join(' ').replace(/\s+/g, ' ');
check(/These are the settings of Unbound in \/etc\/config\/unbound/.test(confText) && /DNSSEC validation/.test(confText) && /Rate limit \(queries per second\)/.test(confText), 'the options say what they are and how a change is applied, with plain labels', confText.slice(0, 300));
// A control by its label: the field of a text box, number, drop-down or list, or the checkbox of a yes/no option.
const ctl = label => conf().locator('.set-field').filter({ has: page.locator('label.form-label', { hasText: new RegExp(`^${label}$`) }) });
// The checkbox of the yes/no option labeled `label`.
const chk = label => conf().locator('.set-check').filter({ hasText: new RegExp(`^${label}`) });
// The text of the selected entry of the drop-down labeled `label`.
const picked = label => ctl(label).locator('select option:checked').innerText();
check(await picked('Rebind protection') === '1: Block private addresses (RFC 1918 and 4193)' && await picked('Remote control') === '1: Local host, unencrypted' && await picked('Local domain type') === 'Transparent: may forward or recurse' && await picked('DHCP server linked') === 'odhcpd', 'drop-downs show the words of the value the router has');
const secTitles = (await texts(page.locator('#dns-panel-security .dns-sec-title'))).map(t => t.toLowerCase());
check(j(secTitles) === '["access and abuse","rebind protection","privacy","dnssec","rebind exceptions from the files"]', 'Security and privacy has its sections, ending with the rebind exceptions of the files', j(secTitles));
const priv = conf().locator('.dns-priv-sec');
const privNames = await texts(priv.locator('.dns-priv-list span'));
check(await priv.count() === 1 && /14 domains may resolve to private addresses although rebind protection is on/.test(await text(priv)) && privNames.length === 14 && privNames.includes('lab.formicalab.casa') && await priv.locator('.accordion-button').count() === 0, 'the rebind exceptions are a list that is always shown, not a fold', String(privNames.length));
await shot('config');
//#endregion

//#region Changing the options
console.log('\n== changing the options (Unbound) ==');
const ub = load('unbound');
// The bell of the top row: the pending edits, with Discard and Save, are in its menu.
const bell = () => page.locator('a[aria-label^="Show pending changes"]');
const openBell = async () => { if (await bell().getAttribute('aria-expanded') !== 'true') await bell().click(); };
// The save bar: the errors and warnings of the form and the outcome of the last save.
const rbar = () => page.locator('.set-bar').first();
// What the bell says is pending: "N unsaved changes" and the names of the changes, as the review lists them.
const pending = async () => `${(await text(page.locator('.set-bar-summary').first()))}${(await page.locator('.set-changes li b').count()) ? `: ${(await texts(page.locator('.set-changes li b'))).join(', ')}` : ''}`;
const rateIn = () => ctl('Rate limit \\(queries per second\\)').locator('input');
const saveBtn = () => page.locator('.set-pending button:has-text("Save and apply")').first();
const outcome = async re => { await page.waitForFunction(r => new RegExp(r).test(document.querySelector('.set-bar')?.innerText ?? ''), re.source, { timeout: 20000 }); return text(rbar().locator('.set-outcome')); };
const setValues = call => JSON.stringify(Object.fromEntries(Object.entries(call.args.values).sort()));
await show(ub);
check(await rbar().isHidden() && /No unsaved changes/.test(await pending()), 'with nothing changed there is no review banner');
check(await chk('Extended statistics').locator('input').isEnabled() && await rateIn().isEnabled() && await ctl('Rebind protection').locator('select').isEnabled() && await ctl('Local domain').locator('input').isEnabled(), 'the single-valued options are editable for a login that may write');
await chk('Extended statistics').locator('input').check();
await rateIn().fill('500');
await ctl('Rebind protection').locator('select').selectOption('2');
await ctl('Local domain').locator('input').fill('lan.example');
check(/4 unsaved changes: Extended statistics, Rate limit \(queries per second\), Rebind protection, Local domain/.test(await pending()) && (await bell().getAttribute('aria-label')).includes('4 unsaved'), 'editing counts the changes in the bell and lists which', await pending());
await openBell();
const changeList = await text(page.locator('.set-changes').first());
check(/Extended statistics: off → on/.test(changeList) && /Rate limit \(queries per second\): 300 → 500/.test(changeList) && /Rebind protection: Block private addresses \(RFC 1918 and 4193\) → Also this router's own global \/64/.test(changeList) && /Local domain: lab\.formicalab\.casa → lan\.example/.test(changeList), 'the review says what changes from what to what', changeList);
check(await saveBtn().isEnabled() && await rbar().locator('.set-note.bad').count() === 0 && uciMock.log.every(c => c.method !== 'set'), 'Save is available and nothing has been sent to the router yet');
await shot('editing');
await openBell(); await saveBtn().click();
const saved = await outcome(/Saved: the router applied the change/);
const methods = uciMock.log.map(c => c.method);
check(/Saved: the router applied the change and it was confirmed/.test(saved) && methods.indexOf('set') > -1 && methods.indexOf('set') < methods.indexOf('apply') && methods.indexOf('apply') < methods.indexOf('confirm') && !methods.includes('rollback'), 'Save stages the edits, applies them with the rollback countdown and confirms', methods.join());
const setCall = uciMock.log.find(c => c.method === 'set');
check(setCall.args.config === 'unbound' && setCall.args.section === 'ub_main' && setValues(setCall) === '{"domain":"lan.example","extended_stats":"1","rate_limit":"500","rebind_protection":"2"}', 'only the changed options are written, to the unbound section, a boolean as 1', JSON.stringify(setCall.args));
check(j(uciMock.log.find(c => c.method === 'apply').args) === '{"rollback":true,"timeout":30}', 'the change is applied with a 30 second rollback countdown');
check(await chk('Extended statistics').locator('input').isChecked() && await rateIn().inputValue() === '500' && await ctl('Local domain').locator('input').inputValue() === 'lan.example' && /No unsaved changes/.test(await pending()), 'the form shows what was saved and nothing is pending');

// An emptied option is deleted; a risky change is warned about before saving.
await rateIn().fill('');
await chk('Local service only').locator('input').uncheck();
const notes = await text(rbar().locator('.set-note').first().locator('xpath=..'));
check(/open resolver/.test(notes) && await rbar().locator('.set-note.warn').count() === 1 && await saveBtn().isEnabled(), 'switching off "local service only" is warned about but can still be saved', notes);
uciMock.log.length = 0;
await openBell(); await saveBtn().click();
await outcome(/Saved: the router applied the change/);
const del = uciMock.log.find(c => c.method === 'delete');
check(setValues(uciMock.log.find(c => c.method === 'set')) === '{"localservice":"0"}' && del && j(del.args.options) === '["rate_limit"]' && del.args.section === 'ub_main', 'an emptied option is deleted, and a switch that was on by default is written as 0', j(uciMock.log.map(c => c.method)));
check(await rateIn().inputValue() === '' && await rateIn().getAttribute('placeholder') === 'default: 0' && !await chk('Local service only').locator('input').isChecked(), 'the emptied option shows its default again');

// An invalid value stops the save, marks the control and the section that holds it; the Show button of the error takes the user there.
await page.locator('#dns-tab-zones').click();
await page.evaluate(() => { const el = [...document.querySelectorAll('.dns-panel .set-field')].find(f => f.querySelector('label')?.textContent === 'Threads').querySelector('input'); el.value = '0'; el.dispatchEvent(new Event('input', { bubbles: true })); });
check(await saveBtn().isDisabled() && /Threads.*at least 1/.test(await text(rbar().locator('.set-note.bad'))) && await ctl('Threads').locator('input.is-invalid').count() === 1 && await page.locator('#dns-tab-perf .dns-nav-error').isVisible() && !(await page.locator('#dns-tab-general .dns-nav-error').isVisible()), 'an out-of-range number blocks Save, marks the control and puts a red dot on the section that holds it', await text(rbar()));
await rbar().locator('button:has-text("Show")').first().click();
check(j(await onShow()) === '["dns-panel-perf"]', 'the Show button of the error opens that section', j(await onShow()));
await openBell();
await page.locator('.set-pending button:has-text("Discard edits")').first().click();
await page.waitForTimeout(600);
check(await rbar().isHidden() && await ctl('Threads').locator('input').inputValue() === '4' && !(await page.locator('#dns-tab-perf .dns-nav-error').isVisible()), 'Discard edits puts back what the router has and clears the dot');

// A change that makes the resolver stop is rolled back, and the edits stay in the form.
uciMock.engineDown = true;
uciMock.log.length = 0;
await ctl('Log verbosity').locator('select').selectOption('2');
await openBell();
await openBell(); await saveBtn().click();
const rolled = await outcome(/rolled back/);
const m2 = uciMock.log.map(c => c.method);
check(/^The change was rolled back \(confirmed by the router\) after verification failed: Unbound is not running after the change/.test(rolled) && m2.includes('apply') && m2.includes('rollback') && !m2.includes('confirm'), 'a change after which the resolver does not run is rolled back, not confirmed', `${rolled} / ${m2.join()}`);
check(uciMock.staged.length === 0 && /1 unsaved change/.test(await pending()) && await ctl('Log verbosity').locator('select').inputValue() === '2', 'the router keeps its previous settings, nothing stays staged and the edit stays in the form');
uciMock.engineDown = false;
await openBell();
await page.locator('.set-pending button:has-text("Discard edits")').first().click();
await page.waitForTimeout(600);
//#endregion

//#region The zone side panel
console.log('\n== zones: the side panel ==');
await show(ub);
await page.locator('#dns-tab-zones').click();
const drawer = () => page.locator('aside.fl-drawer');
const doneBtn = () => drawer().locator('.fl-drawer-foot button.btn-primary');
const listIn = label => drawer().locator('.set-field').filter({ has: page.locator('label.form-label', { hasText: new RegExp(`^${label}$`) }) });
const gear = name => zoneRow(name).locator('button[aria-label="Zone settings"]');
check(await gear('fwd_vodafone').count() === 1 && (await gear('fwd_vodafone').locator('use').getAttribute('href')).endsWith('#gear') && await zoneRow('fwd_vodafone').locator('button[aria-label="Edit"]').count() === 0, 'the button of a zone is a cogwheel, like the buttons of the other editing pages, not a pencil');

// The cogwheel opens the zone in the side panel: no modal dialog, the page stays usable, the row is marked.
await gear('fwd_vodafone').click();
await drawer().waitFor();
const dbody = await text(drawer());
check(await page.locator('dialog[open]').count() === 0 && /Edit zone fwd_vodafone/.test(await text(drawer().locator('.fl-drawer-head'))) && /Forward zone/.test(dbody) && ['Domains', 'Servers', 'Use TLS', 'TLS certificate name', 'Enabled'].every(s => dbody.includes(s)), 'the zone opens in a side panel (not a modal dialog) with the fields of a forward zone', dbody.slice(0, 200));
check(/table-active/.test(await zoneRow('fwd_vodafone').getAttribute('class')), 'the row being edited is marked');
check(await listIn('Domains').locator('.set-row input').inputValue() === 'proxy.dsl.vodafone.it' && await listIn('Servers').locator('.set-row input').count() === 2 && await doneBtn().isEnabled() && /Update the changes/.test(await text(doneBtn())), 'the form holds the values of the block and can be accepted as it is');
await page.keyboard.press('Escape');
await drawer().waitFor({ state: 'detached' });
check(!/table-active/.test(await zoneRow('fwd_vodafone').getAttribute('class')) && /No unsaved changes/.test(await pending()), 'Escape closes it, unmarks the row and changes nothing');

// Another zone replaces the panel that is open.
await gear('fwd_vodafone').click();
await drawer().waitFor();
await gear('fwd_cloudflare').click();
await page.waitForFunction(() => /Edit zone fwd_cloudflare/.test(document.querySelector('aside.fl-drawer .fl-drawer-head')?.innerText ?? ''));
check(await drawer().count() === 1 && /table-active/.test(await zoneRow('fwd_cloudflare').getAttribute('class')) && !/table-active/.test(await zoneRow('fwd_vodafone').getAttribute('class')), 'opening another zone replaces the panel and moves the mark');
// A form that is not valid cannot be accepted.
await listIn('Servers').locator('.set-row input').first().fill('bad server');
check(await doneBtn().isDisabled() && /Server "bad server"/.test(await text(drawer().locator('.set-note.bad'))) && await listIn('Servers').locator('input.is-invalid').count() === 1, 'a wrong server stops the form: the error is listed and the input marked');
await drawer().locator('button:has-text("Cancel")').click();
await drawer().waitFor({ state: 'detached' });
check(/No unsaved changes/.test(await pending()), 'Cancel throws the edit away');

// Editing a block: add a server; the review is in the bell, as for the options.
await gear('fwd_vodafone').click();
await drawer().waitFor();
await drawer().locator('button:has-text("Add server")').click();
await listIn('Servers').locator('.set-row input').last().fill('91.80.35.1');
await doneBtn().click();
await drawer().waitFor({ state: 'detached' });
check(/1 unsaved change: fwd_vodafone: Servers/.test(await pending()) && /edited/.test(await text(zoneRow('fwd_vodafone'))) && await zoneRow('fwd_vodafone').locator('.dns-server').count() === 3, 'accepting the form puts the change into the review and the row says it is edited', await pending());
await openBell();
await page.locator('.set-pending button:has-text("Discard edits")').first().click();
await page.waitForTimeout(600);

// A new zone opens an empty form; nothing is flagged before the user starts typing.
await page.click('.dns-toolbar button:has-text("Add zone")');
await drawer().waitFor();
check(/Add a zone/.test(await text(drawer().locator('.fl-drawer-head'))) && await doneBtn().isDisabled() && await drawer().locator('.set-note.bad').count() === 0 && /Add to the changes/.test(await text(doneBtn())) && same(await drawer().locator('select').first().locator('option').allInnerTexts(), ['Forward zone', 'Stub zone', 'Authoritative zone']), 'Add zone opens an empty form in the side panel, and the type is chosen from the three kinds');
await shot('zone-drawer');
await page.keyboard.press('Escape');
await drawer().waitFor({ state: 'detached' });
//#endregion
//#region The other resolvers and states
console.log('\n== dnsmasq, a stopped resolver and none ==');
await show(load('dnsmasq'));
x = await tile('Resolver');
check(x.value === 'dnsmasq' && x.sub === `2.93 · up ${span(facts.dmAge)}`, 'resolver: dnsmasq, version and uptime', `${x.value} | ${x.sub}`);
check(j(await headers()).includes('"General"') && j(await headers()).includes('"DHCP"') && j(await headers()).endsWith('"Zones","Activity"]'), 'the areas are the ones of dnsmasq, then Zones and Activity', j(await headers()));
check(await text(page.locator('#dns-panel-general .card-header .badge:not(.fl-rollback)')) === 'dnsmasq running' && /\bsuccess\b/.test(await page.locator('#dns-panel-general .card-header .badge:not(.fl-rollback)').getAttribute('class')) && /\/etc\/config\/dhcp/.test(await text(page.locator('#dns-panel-general'))), 'each section says in green that dnsmasq runs, and names its file');
check(await page.locator('.dns-priv-sec').count() === 0, 'dnsmasq has no private-domain list to show: its exceptions are the editable rebind exceptions option');
await shot('dnsmasq');
await show(load('stopped'));
check(await text(page.locator('#dns-panel-general .card-header .badge:not(.fl-rollback)')) === 'Unbound not running' && /\bdanger\b/.test(await page.locator('#dns-panel-general .card-header .badge:not(.fl-rollback)').getAttribute('class')), 'a resolver that does not run says so in red');
await show(load('none'));
x = await tile('Resolver');
check(x.value === 'None' && /text-danger/.test(x.cls) && (await tile('Upstream servers')).value === '–' && (await tile('DNSSEC')).value === '–', 'no resolver: None and dashes', `${x.value}`);
check((await bannerClass()).includes('bad') && /No DNS resolver is running or installed/.test(await banner()), 'the banner is critical');
check(await page.locator('.dns-tab').count() === 0 && /Listening on/.test(await text(page.locator('main'))) && /No resolver is installed, so there are no counters/.test(await text(page.locator('main'))), 'without a resolver there is no list of sections, only where the router listens');
await show(ub);
//#endregion

//#region The user's own files
console.log('\n== your own files ==');
mock.files = { files: [{ name: 'unbound_srv.conf', path: '/etc/unbound/unbound_srv.conf', exists: true, text: 'private-domain: lan\n', truncated: false, pending: true }] };
await show(ub);
const file = page.locator('.dns-file');
const area = page.getByRole('textbox', { name: '/etc/unbound/unbound_srv.conf' });
const bellLink = page.locator('a[aria-label^="Show pending changes"]');
check(await area.inputValue() === 'private-domain: lan\n' && /changed since Unbound started/.test(await text(file)), 'the file is in the editor, marked when Unbound reads an older copy');
await area.fill('private-domain: lan\nbogus: yes\n');
await page.realWait(2500);
check(/unknown keyword 'bogus'/.test(await text(file.locator('[role=status]'))) && await file.locator('.fl-code-view .fl-code-line.error').count() === 1 && /with errors/.test(await bellLink.getAttribute('aria-label')), 'an edited text is checked by the router; an error marks its line and shows in the bell');
await area.fill('private-domain: lan\nprivate-domain: casa\n');
await page.realWait(2500);
check(/The check passes/.test(await text(file.locator('[role=status]'))), 'a good text passes');
// Unbound does not start with it: the router restores the previous file.
await bellLink.click();
await page.getByRole('button', { name: 'Save and apply' }).click();
await page.locator('.set-outcome', { hasText: 'previous ones are back' }).waitFor({ timeout: 30000 });
check(same(mock.saved, [{ name: 'unbound_srv.conf', content: 'private-domain: lan\nprivate-domain: casa\n', base: 'private-domain: lan\n' }]), 'the save sends the text and what it was made from, and a restart that fails is reported', j(mock.saved));
await bellLink.click();
await page.getByRole('button', { name: 'Discard edits' }).click();
await page.waitForTimeout(600);
check(await area.inputValue() === 'private-domain: lan\n', 'Discard edits restores the file');
mock.files = null;
await show(ub);
//#endregion

check(mock.writes.length === 0, 'the page wrote to no other config than the one it edits (and the mock never reached the router)', mock.writes.join());
check(uciMock.log.every(c => c.args.config === undefined || ['unbound', 'dhcp'].includes(c.args.config)), 'every uci call named the unbound or the dhcp config', [...new Set(uciMock.log.map(c => c.args.config))].join());
check([...mock.dnsMethods].sort().join() === 'draft_check,file_save,files,save_status,status' && mock.unknownFlab.length === 0, 'the only flab.dns calls are the status and those of the Files section, and no other flab object is called', `${[...mock.dnsMethods]} ${mock.unknownFlab}`);
check(errors.length === 0, 'no console or page errors', errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

// Whether two values are equal as JSON.
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }