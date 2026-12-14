// Shared Playwright helpers for browser tests:
// - installPollHook(page): tracks long-interval timers (>= 1 s) so firePolls(page) triggers a polling tick
//   immediately without waiting 3-11 seconds of wall-clock time (leaves setTimeout untouched so ubus request
//   deadlines are never aborted).
// - firePolls(page): fires all registered polling intervals and waits for any triggered refresh to finish.
// - waitRefresh(page, trigger): runs a UI action that triggers a Refresh/load and waits until the shell's
//   refresh spinner stops (deterministic and much faster than hardcoded 700 ms sleeps).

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
  await page.waitForFunction(() => !document.querySelector('.cmd-refresh .fl-spin'), null, { timeout: 10000 }).catch(() => {});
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
  await page.waitForFunction(() => !document.querySelector('.cmd-refresh .fl-spin'), null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(60);
}
