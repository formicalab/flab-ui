// Browser test of the Asterisk page. A real browser opens the deployed UI; the flab.asterisk calls are intercepted and answered with the
// scenario JSON produced by the backend run (see run.ps1, mkfx.mjs), so the page can be driven through a rejected registration, a call in
// progress, an unreachable daemon and secrets in the dialplan without touching the PBX. `resolve` goes to the real router so the number
// tester can be compared with Asterisk itself. Usage: node live.mjs <dir with <scenario>.<name>.json files>   (env: FLAB_SID, FLAB_ACLS, FLAB_URL, FLAB_SHOTS)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;
const acls = JSON.parse(process.env.FLAB_ACLS);
const shots = process.env.FLAB_SHOTS;
const scenario = (s, n) => JSON.parse(fs.readFileSync(path.join(out, `${s}.${n}.json`), 'utf8'));

let failed = 0;
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };

// The scenario that answers the page's calls; null passes everything to the router.
let current = null;
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 }, colorScheme: 'light', ignoreHTTPSErrors: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

await page.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  const [, object, method, args] = body?.params ?? [];
  if (current && object === 'flab.asterisk' && method !== 'resolve') {
    const name = method === 'config' ? (args?.file ? `config.${args.file.replace(/\.conf$/, '')}` : 'config') : method;
    const file = path.join(out, `${current}.${name}.json`);
    if (fs.existsSync(file)) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, JSON.parse(fs.readFileSync(file, 'utf8'))] }) });
  }
  return route.continue();
});

const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, `asterisk-${label}.png`), fullPage: true }); };
const tab = async name => { await page.locator('select.cmd-view').first().selectOption({ label: name }); await page.waitForTimeout(900); };
// The routing map and the number tester are sections of the Dialplan.
const view = name => ['Routing map', 'Number tester'].includes(name) ? tab('Dialplan').then(() => page.locator('.ast-browse-tab', { hasText: name }).click()).then(() => page.waitForTimeout(400)) : tab(name);
const text = () => page.locator('body').innerText();
// The tabs show one section at a time; the checks below work on all of them, so every panel is shown at once (a stylesheet made in the page, which its CSP allows).
page.on('domcontentloaded', () => page.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('section[class*="-panel"][hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));
const refresh = async () => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(900); };
// The registrations, the endpoints and the calls are sections of the Overview.
const calls = async name => { await tab('Overview'); await page.locator('.ast-overview-tab', { hasText: new RegExp(`^\\s*${name}`, 'i') }).click(); await page.waitForTimeout(900); };
const stage = async (label, name) => { console.log(`\n== ${label} ==`); current = name; await refresh(); };

await page.addInitScript(([id, granted]) => {
  sessionStorage.setItem('sid', id);
  sessionStorage.setItem('acls', JSON.stringify(granted));
}, [sid, acls]);
current = 'base';
await page.goto(`${baseUrl}#asterisk`);
await page.waitForSelector('.tile');
check(await page.locator('.fl-menu .dropdown-item[href="#asterisk"]').count() === 1, 'the Asterisk page is in the navigation (the module manifest is installed)');

console.log('== Overview ==');
const base = scenario('base', 'status');
check(await page.locator('.tile').count() === 4, 'four stat cards', String(await page.locator('.tile').count()));
check((await page.locator('.ast-overview-tab').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim().split(' ')[0]).join() === 'Asterisk,Transports,Registrations,Signalling,Endpoints,AORs,Contacts,Calls,Recent,Warnings,PJSIP' && (await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-overview-panel-daemon', 'the overview is sections at the left: the daemon, the transports, the SIP sections, the calls, the warnings and the PJSIP logger; the daemon is on show');
check(await page.locator('#ast-overview-panel-daemon .accordion, #ast-overview-panel-daemon [aria-expanded]').count() === 0 && await page.locator('#ast-overview-panel-daemon .badge', { hasText: /^cdr_csv$/ }).count() === 1, 'the loaded modules are listed in a card of their own, not folded');
check((await page.locator('.tile .value').first().innerText()).trim() === base.version, 'the first tile shows the Asterisk version', await page.locator('.tile .value').first().innerText());
check((await page.locator('select.cmd-view').first().locator('option').allInnerTexts()).join() === 'Overview,Dialplan,Configuration files', 'one menu: the Overview (SIP and the calls), the Dialplan and the files');
check(await page.locator('select.cmd-view').first().locator('hr').count() === 2 && (await page.locator('select.cmd-view').first().locator('option', { hasText: 'Overview' }).evaluate(o => o.nextElementSibling.tagName === 'HR')), 'separator lines set the Overview, the Dialplan and the files apart');
check(await page.locator('.cmd-reload button').count() === 3 && /^Reload:/.test((await page.locator('.cmd-reload').innerText()).trim()), 'the Reload buttons, labelled, sit beside the view drop-down');
await page.locator('.cmd-reload button', { hasText: 'Dialplan' }).click();
await page.waitForSelector('dialog.fl-dialog[open]');
check(/dialplan reload/.test(await page.locator('dialog.fl-dialog').innerText()), 'a Reload button asks first and names the command');
await page.locator('dialog.fl-dialog button', { hasText: 'Cancel' }).click();
await page.waitForSelector('dialog.fl-dialog', { state: 'detached', timeout: 3000 }).catch(() => {});
check(await page.locator('dialog.fl-dialog').count() === 0, 'Cancel runs nothing (the test never confirms a reload)');
check(/Asterisk daemon/.test(await text()) && /running/.test(await text()), 'the daemon card says running');
check(await page.locator('.ast-log tbody tr').count() === base.problems.entries.length, 'the log table lists the problems', String(await page.locator('.ast-log tbody tr').count()));
await shot('overview');

await stage('a registration is rejected', 'regfail');
check(await page.locator('.alert-danger:has-text("Vodafone is Rejected")').count() === 1, 'a red banner names the rejected registration');
check(await page.locator('.tile:has-text("Registrations") .value.text-danger').count() === 1, 'the registrations tile turns red');

await stage('the daemon does not answer', 'unreachable');
check(/Not answering/.test(await text()) && /control socket/.test(await text()), 'overview says the daemon is not answering');
check(!(await page.locator('.ast-overview-tab').allInnerTexts()).some(x => /Registrations|Endpoints|Transports/.test(x)), 'with the daemon down the SIP sections are not offered');
await tab('Dialplan');
check(/dialplan cannot be read/.test(await text()), 'the Dialplan tab explains too');

await stage('Asterisk is disabled', 'disabled');
await tab('Overview');
check(/Disabled/.test(await text()) && await page.locator('.alert-danger').count() === 0, 'a disabled daemon is a note, not an error');

console.log('\n== SIP ==');
await stage('normal state', 'base');
await calls('Signalling');
const pj = scenario('base', 'pjsip');
check(await page.locator('.tile').count() === 4 && await page.locator('.fl-summary').count() === 1, 'the four stat cards open the Overview');
check((await page.locator('.ast-overview-tab').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim().split(' ')[0]).join() === 'Asterisk,Transports,Registrations,Signalling,Endpoints,AORs,Contacts,Calls,Recent,Warnings,PJSIP', 'the Overview lists the transports, the SIP sections, the calls, warnings and PJSIP logger');
check(await page.locator('.ast-node').count() === pj.endpoints.length, 'the signalling diagram has every endpoint');
await calls('Transports');
check(await page.locator('#ast-overview-panel-transports tbody tr').count() === pj.transports.length, 'one row per transport, in the Overview');
await calls('Registrations');
check(await page.locator('.ast-reg').count() === pj.registrations.length, 'one card per registration, in the Overview');
await calls('Endpoints');
check(await page.locator('.ast-row').count() === pj.endpoints.length, 'one row per endpoint, in the Overview');
await calls('AORs');
check(await page.locator('#ast-overview-panel-aors tbody tr.ast-row').count() === pj.endpoints.flatMap(e => e.aors).length && /no registration|reachable/.test(await page.locator('#ast-overview-panel-aors').innerText()), 'one row per AOR, with how many contacts may register and which are reachable');
await calls('Contacts');
check(await page.locator('#ast-overview-panel-contacts tbody tr').count() === pj.endpoints.flatMap(e => e.contacts).length, 'one row per contact, in the Overview');
await calls('Endpoints');
await page.locator('input[type=search]').first().fill('trunk');
await page.waitForTimeout(300);
check(await page.locator('.ast-row').count() === pj.endpoints.filter(e => e.role === 'trunk').length, 'the filter finds the trunks by role');
await page.locator('input[type=search]').first().fill('');
await page.waitForTimeout(300);
await page.locator('.ast-row').first().click();
await page.waitForSelector('.fl-drawer');
check(await page.locator('.fl-drawer-title').innerText() === pj.endpoints[0].name, 'a row opens the side panel of that endpoint');
await page.locator('.fl-drawer button', { hasText: 'Show every parameter' }).click();
await page.waitForSelector('.fl-drawer table');
check(await page.locator('.fl-drawer table tr').count() > 20, 'the panel lists every parameter on demand');
await shot('pjsip-drawer');
await page.locator('.fl-drawer .btn-close').click();
await shot('pjsip');
// Back closes a side panel and stays on the page; closing it by hand takes its history entry away again.
await page.locator('.ast-row').first().click();
await page.waitForSelector('.fl-drawer');
await page.goBack();
await page.waitForTimeout(500);
check(await page.locator('.fl-drawer').count() === 0 && page.url().endsWith('#asterisk'), 'the browser Back button closes the side panel and stays on the page', page.url());
const beforeDrawer = await page.evaluate(() => history.state?.flEntry ?? null);
await page.locator('.ast-row').first().click();
await page.waitForSelector('.fl-drawer');
await page.locator('.fl-drawer .btn-close').click();
await page.waitForTimeout(500);
check((await page.evaluate(() => history.state?.flEntry ?? null)) === beforeDrawer, 'closing the side panel by hand leaves no history entry behind');

await stage('a call in progress', 'calls');
await calls('Signalling');
check(await page.locator('.tile:has-text("Calls") .value').innerText() === '1', 'the calls tile shows the call in progress');
check(await page.locator('.ast-wire.live').count() === 2, 'the signalling lines animate while a call is up');

console.log('\n== Calls ==');
await stage('normal state', 'base');
await calls('Recent calls');
check(await page.locator('.fl-summary').count() === 1 && await page.locator('.tile').count() === 4, 'the stat cards are above the calls');
check(await page.locator('.cmd-reload button').count() === 3, 'the Reload buttons are there too');
check(await page.locator('.ast-table tbody tr').count() === 7, 'seven calls: the two legs of the Local call are one', String(await page.locator('.ast-table tbody tr').count()));
check(await page.locator('.ast-dir.in').count() === 2 && await page.locator('.ast-dir.out').count() === 3 && await page.locator('.ast-dir.internal').count() === 2, 'incoming, outgoing and internal calls are told apart by the trunk endpoints');
check(/7 calls · 4 answered · 2 missed · 1 failed/.test(await text()), 'the line over the table counts by result', (await text()).match(/\d+ calls? ·[^\n]*/)?.[0]);
check(/Rossi, "Gino"/.test(await text()) && /Clouditalia/.test(await text()) && /2m 2s/.test(await text()), 'a quoted name, the trunk that carried the call and the talking time are shown');
await page.selectOption('select[title="Kind of call"]', 'missed');
await page.waitForTimeout(300);
check(await page.locator('.ast-table tbody tr').count() === 2, 'the Missed filter keeps the unanswered and the busy call', String(await page.locator('.ast-table tbody tr').count()));
await page.selectOption('select[title="Kind of call"]', 'all');
await page.locator('input[placeholder="Filter calls…"]').fill('0612');
await page.waitForTimeout(300);
check(await page.locator('.ast-table tbody tr').count() === 1, 'the text filter finds a call by its number');
await page.locator('input[placeholder="Filter calls…"]').fill('');
await shot('calls');
await stage('a call in progress', 'calls');
await calls('Calls in progress');
const live = page.locator('.card:has(.card-header:has-text("Calls in progress")):has(tbody)');
check(await live.locator('tbody').count() === 1 && await live.locator('tbody tr.ast-row').count() === 2, 'the two channels of the call in progress are listed together in one block');
check(await live.locator('.ast-cf .ast-cf-node').count() === 3 && await live.locator('.ast-cf .ast-cf-wire').count() === 2 && /simple_bridge/.test(await live.locator('.ast-cf').innerText()), 'the media path is drawn: an end, a wire, the bridge, a wire, the other end');
check(await live.locator('.ast-dir').count() >= 1 && await page.locator('#ast-overview-panel-live .fl-summary .tile').count() === 5, 'the direction and the five tiles are shown');
check(/ulaw/.test(await live.innerText()) && /ulaw, alaw/.test(await live.innerText()) && await live.locator('tr.ast-row .badge:has-text("transcoding")').count() === 1 && await live.locator('.ast-cf .badge:has-text("transcoding")').count() === 1, 'the codec in use, the codecs negotiated and the channel that transcodes are shown');
check(/loss in <0\.1% · out <0\.1%/.test(await live.innerText()) && /RTT 12\.0 ms/.test(await live.innerText()), 'the RTP quality is shown');
await live.locator('tbody tr.ast-row').first().click();
await page.waitForFunction(() => /call identifier/i.test(document.querySelector('.fl-drawer')?.innerText ?? ''), null, { timeout: 4000 }).catch(() => {});
check(await page.locator('.fl-drawer').count() === 1 && /call identifier/i.test(await page.locator('.fl-drawer').innerText()) && /C-00000026/.test(await page.locator('.fl-drawer').innerText()), 'a click on a channel opens the side panel with its ids', (await page.locator('.fl-drawer').allInnerTexts()).join('|').slice(0, 200));
await shot('calls-active');
await page.locator('.fl-drawer .btn-close').click();
await stage('no CDR backend', 'nocdr');
await calls('Recent calls');
check(/No call history/.test(await text()) && /asterisk-cdr-csv/.test(await text()), 'without a backend the section says what to install');
await stage('the daemon does not answer', 'unreachable');
check(await page.locator('.ast-table tbody tr').count() === 7 && await page.locator('.ast-dir').count() === 0, 'with Asterisk down the file is still shown, without directions');
await stage('normal state', 'base');
await tab('Overview');

console.log('\n== Dialplan browser ==');
await stage('normal state', 'base');
await tab('Dialplan');
const dp = scenario('base', 'dialplan');
check(await page.locator('.tile').count() === 4 && await page.locator('.fl-summary').count() === 1, 'the same stat cards open the Dialplan tab');
check(await page.locator('.ast-browse-tab').count() === dp.contexts.length + (dp.globals.length ? 1 : 0) + 3, 'the routing map, All extensions, every context, the global variables and the number tester are sections at the left');
const totalExt = dp.contexts.reduce((n, c) => n + c.extensions.length, 0);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-all' && await page.locator('#ast-browse-panel-all tbody tr').count() === totalExt && /from-internal/.test(await page.locator('#ast-browse-panel-all').innerText()), 'All extensions is on show first: a table of every extension with its context', String(await page.locator('#ast-browse-panel-all tbody tr').count()));
await page.locator('#ast-browse-panel-all tbody tr', { hasText: '_0[1-9].' }).first().click();
await page.waitForTimeout(500);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-ctx-from-internal' && await page.locator('#ast-browse-panel-ctx-from-internal .ast-ext.focus').count() === 1, 'a row of the table opens the extension in its context');
await page.locator('button', { hasText: 'Back to all extensions' }).click();
await page.waitForTimeout(400);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-all', 'Back returns to the list of all the extensions');
await page.locator('#ast-browse-panel-all tbody tr', { hasText: '_0[1-9].' }).first().click();
await page.waitForTimeout(400);
await page.goBack();
await page.waitForTimeout(500);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-all', 'the browser Back button returns to the list too');
// A link to another tab or context is a step in the history, too.
await page.locator('.ast-browse-tab', { hasText: 'from-pstn' }).click();
await page.waitForTimeout(300);
await page.locator('#ast-browse-panel-ctx-from-pstn button.badge', { hasText: 'incoming-call' }).first().click();
await page.waitForTimeout(500);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-ctx-incoming-call', 'a link to another context shows it');
await page.goBack();
await page.waitForTimeout(500);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-ctx-from-pstn', 'Back returns to the context the link was in');
await page.locator('.ast-browse-tab', { hasText: 'from-internal' }).click();
await page.waitForTimeout(400);
check(await page.locator('input[placeholder="Filter extensions…"]').isVisible(), 'the extension filter is offered on a context');
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-ctx-from-internal' && await page.locator('#ast-browse-panel-ctx-from-internal .ast-ext').count() === dp.contexts.find(c => c.name === 'from-internal').extensions.length, 'its extensions are shown');
check(/Includes/.test(await text()) && /internal-lab/.test(await text()), 'the include is shown');
const ext = page.locator('#ast-browse-panel-ctx-from-internal .ast-ext', { hasText: '_0[1-9].' });
check(await ext.locator('[aria-expanded], summary').count() === 0, 'an extension is a card with its steps, not a fold');
check(await ext.locator('.ast-app.flow', { hasText: 'Gosub' }).count() >= 1 && /one or more of anything/.test(await ext.innerText()), 'the pattern is explained and the Gosub step is colored as flow');
await page.locator('input[type=search]').last().fill('sub-trunk');
await page.waitForTimeout(300);
check((await page.locator('section[class*="-panel"]:not([hidden])').getAttribute('id')) === 'ast-browse-panel-all' && await page.locator('#ast-browse-panel-all tbody tr').count() > 0 && await page.locator('#ast-browse-panel-all tbody tr').count() < totalExt, 'typing in the filter opens All extensions, which searches every context');
check(await page.locator('#ast-browse-panel-ctx-from-internal .ast-ext').count() > 0 && await page.locator('#ast-browse-panel-ctx-from-internal .ast-ext').count() < dp.contexts.find(c => c.name === 'from-internal').extensions.length, 'the filter narrows the extensions');
await page.locator('input[type=search]').last().fill('0612345678');
await page.waitForTimeout(300);
check(await page.locator('#ast-browse-panel-all tbody tr', { hasText: '_0[1-9].' }).count() === 1 && /answers 0612345678/.test(await page.locator('#ast-browse-panel-all').innerText()), 'a number in the filter finds the extension that answers it, and says so');
await page.locator('input[type=search]').last().fill('');
await page.waitForTimeout(300);
await ext.locator('.ast-src button').first().click();
await page.waitForSelector('.ast-ln.hl');
check(await page.locator('.ast-config-sections .card-title', { hasText: /^extensions\.conf$/ }).count() === 1, 'a source link opens the configuration file at its line', (await page.locator('.ast-config-sections .card-title').allInnerTexts()).join(' | '));
check(await page.locator('.ast-ln.hl').count() === 1, 'the line is highlighted');
await shot('config-from-dialplan');

console.log('\n== Routing map ==');
await tab('Dialplan');
await view('Routing map');
check(!(await page.locator('input[placeholder="Filter extensions…"]').isVisible()), 'the extension filter is not offered on the map');
await page.waitForSelector('.ast-svg');
check(await page.locator('.ast-n.ctx').count() === dp.contexts.length, 'the map has a node per context');
check(await page.locator('.ast-edge.enter').count() >= 1 && await page.locator('.ast-edge.dial').count() >= 1, 'it draws entry and dial edges');
await page.locator('.ast-n.ctx', { hasText: 'from-pstn' }).click();
await page.waitForTimeout(300);
check(await page.locator('.ast-n.ctx.sel').count() === 1 && await page.locator('.ast-edge.dim').count() > 0, 'a click on a context highlights its wiring');
await shot('map');

console.log('\n== Number tester ==');
await view('Number tester');
check(!(await page.locator('input[placeholder="Filter extensions…"]').isVisible()), 'nor on the number tester');
await page.waitForSelector('#ast-digits');
await page.selectOption('#ast-from', { label: 'Context from-internal' });
// Fills the form, submits, waits for Asterisk's answer, returns the text of the result.
const ask = async digits => {
  await page.fill('#ast-digits', digits);
  await page.press('#ast-digits', 'Enter');
  await page.waitForSelector('.alert:has-text("Asterisk")', { timeout: 10000 });
  await page.waitForFunction(() => !/Asking Asterisk/.test(document.body.innerText), null, { timeout: 10000 });
  return text();
};
let t = await ask('1002');
check(/_1XXX/.test(t) && /Asterisk agrees/.test(t), '1002 goes to _1XXX and Asterisk agrees', t.slice(0, 300));
t = await ask('0612345678');
check(/_0\[1-9\]\./.test(t) && /Asterisk agrees/.test(t) && /Vodafone/.test(t), 'an Italian landline goes to _0[1-9]. and dials Vodafone', t.slice(0, 300));
t = await ask('6000');
check(/through the include/.test(t) && /internal-lab/.test(t) && /Asterisk agrees/.test(t), '6000 is found through the include', t.slice(0, 300));
t = await ask('99999');
check(/matches “99999”/.test(t) && /Asterisk agrees: nothing matches/.test(t), 'a number nothing matches says so', t.slice(0, 300));
await page.fill('#ast-digits', 'a b');
await page.press('#ast-digits', 'Enter');
await page.waitForTimeout(300);
check(/Enter a number/.test(await text()), 'an invalid number is refused in the form');
await shot('tester');

console.log('\n== Configuration ==');
await stage('normal state', 'base');
await tab('Configuration files');
await page.waitForSelector('.ast-code');
check(await page.locator('.tile').count() === 4 && await page.locator('.fl-summary').count() === 1, 'the same stat cards open the Configuration files tab');
await page.locator('.ast-config-tab', { hasText: 'pjsip.conf' }).click();
await page.locator('.ast-config-sections .card-title', { hasText: /^pjsip\.conf$/ }).waitFor({ state: 'visible' });
check(await page.locator('.ast-config-sections .card-title', { hasText: /^pjsip\.conf$/ }).count() === 1, 'a file in the list opens in the viewer');
check(await page.locator('.ast-ln.section').count() > 3 && /<redacted>/.test(await page.locator('.ast-code').innerText()), 'sections are marked and passwords are hidden');
check(!/password=[^<\s]/.test(await page.locator('.ast-code').innerText()), 'no password value is left in the file view');
await shot('config');

console.log('\n== Secrets ==');
await stage('secrets in the dialplan', 'secrets');
await tab('Dialplan');
await view('Dialplan');
await page.locator('.ast-browse-tab', { hasText: 'secrets' }).click();
await page.waitForTimeout(400);
const all = await page.evaluate(() => document.body.innerText);
check(!/4321|hunter2|9999|abc123xyz|swordfish/.test(all) && /redacted/.test(all), 'planted secrets never reach the page; the marker does');

check(errors.length === 0, 'no console or page errors', errors.join(' | ').slice(0, 400));
await browser.close();
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll Asterisk browser checks passed');
