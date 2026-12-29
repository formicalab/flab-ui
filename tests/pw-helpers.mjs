// Shared Playwright helpers for browser tests:
// - launchBrowser(options): the Edge every suite uses. It shortens the page's apply-and-verify sleeps, ends fixed
//   waits as soon as the page is idle, and never lets closing the browser hang.
// - installPollHook(page): tracks long-interval timers (>= 1 s) so firePolls(page) triggers a polling tick
//   immediately without waiting 3-11 seconds of wall-clock time (leaves setTimeout untouched so ubus request
//   deadlines are never aborted).
// - firePolls(page): fires all registered polling intervals and waits for any triggered refresh to finish.
// - waitRefresh(page, trigger): runs a UI action that triggers a Refresh/load and waits until the shell's
//   refresh spinner stops (deterministic and much faster than hardcoded 700 ms sleeps).

import { chromium } from 'playwright-core';

// How long the page must have had no ubus request before a fixed wait ends early. Longer than the app's debounces
// (at most 400 ms), so that a request about to be sent is still waited for.
const QUIET_MS = 450;
// How long closing the browser may take before the run goes on without it.
const CLOSE_MS = 5000;

// Runs in the page: a `sleep` (a timer that only resolves a promise, as the apply-and-verify loops use) of 500 ms or more
// takes a tenth of the time. Other timers keep their delay: polls, request deadlines and UI feedback run app functions.
function shortenSleeps() {
  const real = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    const sleep = ms >= 500 && typeof fn === 'function' && /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(fn));
    return real(fn, sleep ? ms / 10 : ms, ...args);
  };
}

// Makes page.waitForTimeout(ms) of 500 ms or more return once the page has been idle for QUIET_MS (no ubus request
// open or just ended, no refresh spinner), and after `ms` at the latest. page.realWait(ms) always waits the whole time.
function idleWaits(page) {
  let open = 0, last = Date.now();
  const track = (request, change) => {
    if (!request.url().includes('/ubus')) return;
    open += change;
    last = Date.now();
  };
  page.on('request', r => track(r, 1));
  page.on('requestfinished', r => track(r, -1));
  page.on('requestfailed', r => track(r, -1));
  const realWait = page.waitForTimeout.bind(page);
  page.realWait = realWait;
  page.waitForTimeout = async ms => {
    if (ms < 500) return realWait(ms);
    const start = Date.now();
    while (Date.now() - start < ms) {
      const quietFor = Date.now() - Math.max(last, start);
      if (open <= 0 && quietFor >= QUIET_MS && await page.locator('.cmd-refresh .icon-rotate').count() === 0) return;
      await realWait(50);
    }
  };
}

// Launches Edge for a browser test. `idle: false` keeps every fixed wait whole, for a suite that checks that nothing
// happens during one (the Toolbox polls a job every 500 ms).
export async function launchBrowser({ idle = true } = {}) {
  const browser = await chromium.launch({ channel: 'msedge' });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const context = await newContext(options);
    await context.addInitScript(shortenSleeps);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      if (idle) idleWaits(page);
      else page.realWait = page.waitForTimeout.bind(page);
      return page;
    };
    return context;
  };
  const close = browser.close.bind(browser);
  browser.close = async () => {
    // Route handlers still waiting for a reply would hold the browser open.
    for (const context of browser.contexts()) {
      for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
      await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    }
    let timer;
    await Promise.race([close(), new Promise(done => { timer = setTimeout(done, CLOSE_MS); })]);
    clearTimeout(timer);
    // If something still keeps Node alive, end the run; the exit code set so far is kept.
    setTimeout(() => process.exit(process.exitCode ?? 0), 2000).unref();
  };
  return browser;
}

export async function installPollHook(page) {
  await page.addInitScript(() => {
    const intervals = new Map();
    const origSI = window.setInterval.bind(window);
    const origCI = window.clearInterval.bind(window);

    window.setInterval = (fn, ms, ...args) => {
      const id = origSI(fn, ms, ...args);
      if (typeof fn === 'function' && ms >= 1000) intervals.set(id, { fn, args, ms });
      return id;
    };
    window.clearInterval = id => {
      intervals.delete(id);
      return origCI(id);
    };
    window.__flabFirePolls = () => {
      for (const { fn, args } of [...intervals.values()]) fn(...args);
    };
  });
}

// Trigger one polling cycle immediately and wait for any resulting in-flight refresh to settle.
export async function firePolls(page, settleMs = 120) {
  await page.evaluate(() => window.__flabFirePolls?.());
  await page.waitForFunction(() => !document.querySelector('.cmd-refresh .icon-rotate'), null, { timeout: 10000 }).catch(() => {});
  if (settleMs > 0) await page.waitForTimeout(settleMs);
}

// Switch a page's primary view whether rendered as desktop segmented tabs (.cmd-view-tabs) or mobile/overflow <select.cmd-view>.
export async function selectView(page, label) {
  const tab = page.locator('.cmd-view-tabs button[role="tab"]', { hasText: label }).first();
  const sel = page.locator('select.cmd-view').filter({ has: page.locator('option', { hasText: label }) }).first();
  await tab.or(sel).first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
  if (await tab.isVisible().catch(() => false)) {
    await tab.click();
    return;
  }
  await sel.selectOption({ label });
}

// Click Refresh (or run a custom trigger) and wait until the shell's refresh spinner clears.
export async function waitRefresh(page, trigger = null) {
  const act = trigger ?? (() => page.click('button:has-text("Refresh")'));
  const resp = page.waitForResponse(r => r.url().includes('/ubus'), { timeout: 10000 }).catch(() => null);
  await act();
  await resp;
  await page.waitForFunction(() => !document.querySelector('.cmd-refresh .icon-rotate'), null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(60);
}
