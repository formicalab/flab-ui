// Live-update test for the IPsec page. A real browser opens the deployed UI; the flab.ipsec status call is
// intercepted and answered with the scenario JSON produced by the backend run, so the page can be driven
// through "tunnel down", "second IKE SA", "SA without configuration", IPv6 and a stopped daemon WITHOUT
// touching the router's tunnels. Usage: node live.mjs <dir with scenario JSON>   (env: FLAB_SID, FLAB_URL, FLAB_SHOTS)
import { launchBrowser } from '../pw-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';

const out = process.argv[2];
const baseUrl = process.env.FLAB_URL ?? 'https://openwrt.lab.formicalab.casa/flab/';
const sid = process.env.FLAB_SID;   // a session made by tests/TestSession.ps1, so no password is needed
const acls = JSON.parse(process.env.FLAB_ACLS);   // what that session may call, like the ACLs of a real sign-in
const shots = process.env.FLAB_SHOTS;
// Loads one backend scenario (see mkfx.mjs / assert.mjs) as the object the page would receive from flab.ipsec status.
const scenario = n => JSON.parse(fs.readFileSync(path.join(out, `${n}.json`), 'utf8'));
// Deep copy, so a mutating `tick` never alters the loaded scenario.
const clone = o => JSON.parse(JSON.stringify(o));

let failed = 0;
// Records one assertion: prints PASS/FAIL with the message (plus `extra` diagnostics on failure) and counts failures.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };

let current = null;   // null = pass through to the real router
let tick = null;      // optional per-poll mutation, used to simulate traffic
const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

// Answers the page's flab.ipsec status ubus call with the current scenario (after the optional tick); everything else goes to the real router.
await page.route('**/ubus', async route => {
  let body = null;
  try { body = route.request().postDataJSON(); } catch { /* not JSON */ }
  if (current && body?.params?.[1] === 'flab.ipsec' && body?.params?.[2] === 'status') {
    if (tick) tick(current);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, current] }) });
  }
  return route.continue();
});

// Text of the i-th summary tile's value.
const tile = async i => (await page.locator('.tile .value').nth(i).innerText()).trim();
// Number of connection sections (one per IKE SA) currently drawn.
const cards = () => page.locator('.ipsec-conn').count();
// Full text of the page body.
const text = () => page.locator('main').innerText();
// Clicks Refresh and waits for the page to re-render.
const refresh = async () => { await page.click('button:has-text("Refresh")'); await page.waitForTimeout(700); };
// Switches the intercepted backend response to `data`, clears any tick, refreshes and optionally saves a screenshot.
const stage = async (label, data) => { console.log(`\n== ${label} ==`); current = data; tick = null; await refresh(); if (shots) await page.screenshot({ path: path.join(shots, `ipsec-${label.replace(/\W+/g, '-')}.png`) }); };
// The page shows one section at a time; the checks below work on all of them, so every panel is shown at once (a stylesheet made in the page, which its CSP allows).
page.on('domcontentloaded', () => page.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('section[class*="-panel"][hidden] { display: block !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }).catch(() => {}));

// Start signed in, the way a real sign-in leaves the tab: the session id and its ACLs in sessionStorage.
await page.addInitScript(([id, granted]) => {
  sessionStorage.setItem('sid', id);
  sessionStorage.setItem('acls', JSON.stringify(granted));
}, [sid, acls]);
await page.goto(`${baseUrl}#ipsec`);
await page.waitForSelector('.tile');
await page.waitForSelector('.ipsec-conn');

console.log('== live router (pass-through) ==');
check(await page.locator('.fl-menu .dropdown-item[href="#ipsec"]').count() === 1, 'the IPsec page is in the navigation');
check(await cards() === 4, '4 connection sections from the live router', String(await cards()));
check(await tile(0) === '4 / 4', 'tunnels stat card 4 / 4', await tile(0));
check(await page.locator('.tile').count() === 3, 'three stat cards', String(await page.locator('.tile').count()));
const sectionNames = (await page.locator('.ipsec-tab').allInnerTexts()).map(x => x.trim().split('\n')[0]).join();
check(/^Overview,Follow a packet,Compare tunnels,Security,.+,Configuration,strongSwan daemon$/.test(sectionNames), 'the sections: overview, follow, compare and security first, then a section per connection, configuration and daemon', sectionNames);
check(await page.locator('#ipsec-panel-score details .score-model tbody tr').count() === 7, 'the score rules are folded under Security');
check(await page.locator('#ipsec-panel-overview .ipsec-row').count() === 4 && (await page.locator('#ipsec-panel-overview .ipsec-row').first().innerText()).includes('ESTABLISHED'), 'the overview lists every connection with its state');
check(await page.locator('.net-health.ok').count() === 1, 'the banner is all-clear while every tunnel is up');
check(/reachable over at least two tunnels/.test(await page.locator('.ipsec-verdict').innerText()), 'the verdict says every network has two tunnels', await page.locator('.ipsec-verdict').innerText());
check(await page.locator('.ipsec-map .ipsec-edge').count() === 4 && await page.locator('.ipsec-map .ipsec-site').count() === 2, 'the map draws four tunnels to two destinations');
check(await page.locator('.ipsec-destination').count() === 2 && /10\.0\.0\.0\/22/.test(await page.locator('.ipsec-destination').first().innerText()), 'each destination lists its networks');
check(await page.locator('.ipsec-timeline .ipsec-mark-child').count() >= 4, 'the key renewals are on a timeline');

console.log('\n== what if a tunnel fails (nothing is sent to the router) ==');
const whatIf = () => page.locator('.ipsec-whatif-result').innerText();
const toggle = n => page.locator('.ipsec-whatif button', { hasText: n }).click();
await toggle('Azure_1');
check(/every network is still reachable/.test(await whatIf()) && await page.locator('.ipsec-edge-failed').count() === 1, 'one tunnel down cuts off nothing', await whatIf());
await toggle('Azure_2');
check(/move to a standby path over Azure_3, Azure_4: 10\.0\./.test(await whatIf()) && /cut off: 10\.0\.0\.0\/22\n/.test(await whatIf()), 'with both tunnels of a destination down, BGP\'s standby path over the others takes its networks, all but the hub\'s own', await whatIf());
await toggle('Azure_3');
await toggle('Azure_4');
check(/are cut off: 10\.0\./.test(await whatIf()), 'with every tunnel down the networks are cut off', await whatIf());
await page.locator('.ipsec-whatif button', { hasText: 'Restore all' }).click();
check(await page.locator('.ipsec-whatif-result').count() === 0 && await page.locator('.ipsec-edge-failed').count() === 0, 'Restore all brings them back');

console.log('\n== follow a packet ==');
const follow = () => page.locator('.ipsec-follow').innerText();
await page.locator('.ipsec-example').first().click();
await page.waitForFunction(() => /is reached through/.test(document.querySelector('.ipsec-follow')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
check(/is reached through Azure_[12]\./.test(await follow()) && await page.locator('.ipsec-path .rt-stop').count() === 7, 'an address behind the VPN is drawn through its tunnel', await follow());
await page.locator('.ipsec-example', { hasText: '1.1.1.1' }).click();
await page.waitForFunction(() => /does not use the VPN/.test(document.querySelector('.ipsec-follow')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
check(/does not use the VPN/.test(await follow()), 'an Internet address is said not to use the VPN', await follow());
await page.locator('.ipsec-follow input').fill('nonsense');
await page.locator('.ipsec-follow button[type=submit]').click();
check(/Type an IPv4 or IPv6 address/.test(await follow()), 'an invalid address is refused', await follow());

console.log('\n== compare, security, configuration ==');
check(/All tunnels are set up alike/.test(await page.locator('.ipsec-compare').innerText()) && await page.locator('.ipsec-compare .ipsec-differs').count() === 0, 'alike tunnels have nothing highlighted');
check(/\+8\.8 pts[\s\S]*A\+/.test(await page.locator('.ipsec-raise').innerText()), 'Security says what would raise the grade', await page.locator('.ipsec-raise').innerText());
check(await page.locator('.ipsec-cfg-conn').count() === 4 && /shared by 4/.test(await page.locator('.ipsec-by-conn').innerText()), 'the configuration is shown per connection, shared objects marked');

console.log('\n== a row opens its connection, Back returns ==');
check(await page.locator('.ipsec-tab.active').first().innerText().then(t => /Overview/.test(t)), 'the overview is on show first');
await page.locator('#ipsec-panel-overview .ipsec-row').nth(1).click();
const opened = await page.locator('.ipsec-tab.active').innerText();
check(!/Overview/.test(opened) && opened.includes((await page.locator('#ipsec-panel-overview .ipsec-row').nth(1).locator('td').first().innerText()).split('\n')[0]), 'a click on a row puts that connection\'s section on show', opened);
await page.goBack();
await page.waitForTimeout(400);
check(/Overview/.test(await page.locator('.ipsec-tab.active').innerText()) && page.url().endsWith('#ipsec'), 'Back returns to the previous section and stays on the page', page.url());

await stage('a tunnel goes down', scenario('down'));
check(await tile(0) === '3 / 4', 'tunnels stat card updates to 3 / 4', await tile(0));
check(await page.locator('.ipsec-conn.is-down').count() === 1 && await cards() === 4, 'exactly one connection switches to the down style');
check(/Tunnel is not established/.test(await page.locator('.ipsec-conn.is-down').innerText()), 'its flow diagram says the tunnel is not established');
check(await page.locator('.net-health.bad').count() === 1 && /no IKE SA is established/.test(await page.locator('.net-health').innerText()), 'the banner names the connection that is down');
check(/Azure_2 is down; the same destination is still reached through Azure_1\./.test(await page.locator('.ipsec-verdict').innerText()) && await page.locator('.ipsec-edge-down').count() === 1, 'the verdict says the other tunnel still reaches its destination', await page.locator('.ipsec-verdict').innerText());

await stage('a second IKE SA appears', scenario('multi'));
check(await cards() === 5 && await tile(0) === '5 / 5', 'five sections, tunnels stat card 5 / 5', `${await cards()} / ${await tile(0)}`);
check(await page.locator('.ipsec-head :text("IKE SA #900")').count() === 1, 'the extra IKE SA is labeled with its id');

await stage('SAs without configuration', scenario('orphan'));
check(await page.locator('.ipsec-head :text("Not in configuration")').count() === 1, 'one connection is flagged "Not in configuration"');
check(await page.locator(':text("(not in configuration)")').count() >= 2, 'orphan child tunnels are labeled', String(await page.locator(':text("(not in configuration)")').count()));
check(/not in the loaded configuration/.test(await page.locator('.ipsec-conn:has(.ipsec-head :text("Not in configuration")) .warnings').innerText()), 'its score card explains why it cannot be fully rated');

await stage('child rekey overlap', scenario('rekey'));
check(await page.locator(':text("2 SAs (rekeying)")').count() === 1, 'the rekey overlap is announced on the tunnel');
check(await page.locator('.ipsec-head :text("Not in configuration")').count() === 0, 'orphan flags are gone again once the configuration is whole');

await stage('NAT-T and PFS states', scenario('natt'));
const nattText = await text();
check(nattText.includes('UDP/4500 · NAT-T (local NAT)') && nattText.includes('Behind NAT') && nattText.includes('UDP-encap 4500→4500 (NAT-T)'), 'NAT-T connection shows local NAT, UDP/4500 NAT-T, and UDP-encap in diagram');
check(/· NAT-T/.test(await page.locator('.ipsec-map').textContent()) && nattText.includes('1 NAT-T'), 'the map and the table mark the NAT-T connection');
check(nattText.includes('UDP/500 · Direct (no NAT)') && nattText.includes('Native ESP · proto 50'), 'direct connections show Direct (no NAT) and Native ESP · proto 50 in diagram');
check(nattText.includes('No PFS') && nattText.includes('Perfect forward secrecy is not enabled for the child SA.'), 'rekeyed child SA without dh-group still renders No PFS and warning');
check(await page.locator('.ipsec-compare .ipsec-differs').count() > 0, 'the comparison highlights what differs');

await stage('a hybrid post-quantum tunnel', scenario('hybrid'));
check(/ML-KEM-768/.test(await page.locator('.ipsec-conn').first().innerText()) && /A\+/.test(await page.locator('.ipsec-scorerow').first().innerText()), 'the hybrid exchange is named and graded A+', await page.locator('.ipsec-scorerow').first().innerText());

console.log('\n== IPsec control actions (confirmation dialog only, never executed on router) ==');
check(await page.locator('.ipsec-conn button:has-text("Rekey IKE")').count() >= 1 && await page.locator('.ipsec-conn button:has-text("Terminate")').count() >= 1, 'established connections offer Rekey IKE and Terminate');
await page.locator('.ipsec-conn button:has-text("Rekey"):not(:has-text("IKE"))').first().click();
await page.waitForSelector('dialog.fl-dialog[open]');
check(/swanctl --rekey --child /.test(await page.locator('dialog.fl-dialog').innerText()), 'Rekey dialog previews the exact swanctl command');
await page.locator('dialog.fl-dialog button:has-text("Cancel")').click();
await page.waitForSelector('dialog.fl-dialog', { state: 'detached', timeout: 3000 }).catch(() => {});
check(await page.locator('dialog.fl-dialog').count() === 0, 'Cancel closes the dialog without running swanctl');

await stage('IPv6 on the xfrm interface', scenario('ipv6'));
const body6 = await text();
check(/IPv6 address/i.test(body6) && body6.includes('fd00:ab::1/64') && body6.includes('fd00:cd::1 ⇄ fd00:cd::2'), 'global IPv6 addresses are shown');

await stage('charon stopped', scenario('daemondown'));
check(await cards() === 0 && /No IPsec connections are configured/.test(await text()), 'no connection sections and an empty overview message');
check(/charon is not running/.test(await text()), 'the daemon section reports charon is not running');
check(await page.locator('#ipsec-panel-daemon .card-body.text-danger:has-text("charon is not running")').count() === 1 && await page.locator('.net-health.bad').count() === 1, 'with connections configured the message is an error, and the banner says so');

await stage('charon stopped, nothing configured', scenario('unconfigured'));
check(/has no connection to run/.test(await text()) && await page.locator('main .text-danger, main .alert-danger').count() === 0, 'with nothing configured the message is a plain note, not an error', (await page.locator('main .text-danger, main .alert-danger').evaluateAll(els => els.map(e => `${e.className}: ${e.textContent.slice(0, 80)}`))).join(' | ') || await text());

await stage('back to normal', scenario('base'));
check(await cards() === 4 && await tile(0) === '4 / 4', 'everything is back after the daemon returns', `${await cards()} / ${await tile(0)}`);

console.log('\n== live throughput ==');
const traffic = clone(scenario('base'));
current = traffic;
// Each poll adds 5 MB rx / 1 MB tx to every SA's interface counters, so the page can derive a non-zero rate.
tick = d => { for (const c of d.connections) for (const ch of c.children) for (const sa of ch.sas) if (sa.iface) { sa.iface.rx_bytes += 5_000_000; sa.iface.tx_bytes += 1_000_000; } };
await refresh(); await refresh(); await refresh();
check((await tile(1)).startsWith('↓') && !/^↓ 0 ?b/i.test(await tile(1)) && !(await tile(1)).includes('–'), 'throughput tile shows a measured rate', await tile(1));
check(await page.locator('.ipsec-conn .rate b').first().innerText() !== '–', 'per-tunnel rate is shown');

check(errors.length === 0, 'no console or page errors', errors.join(' | '));
await browser.close();
if (failed) { console.log(`\n${failed} check(s) FAILED`); process.exit(1); }
console.log('\nall IPsec live-update checks passed');
