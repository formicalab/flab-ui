// The top row's controls of the refresh loop: when the page was last read (with its Paused or Stale cue), the Refresh button, the slot of the page's
// Pause button and the drop-down of the auto-refresh period (with a copy for the user menu on narrow screens). createRefreshBar() returns the nodes and
// what the shell tells them.
import { h, withAttrs } from './dom.js';
import { icon } from './icons.js';
import { fmtInterval } from './format.js';
import { REFRESH_CHOICES, effectiveInterval, getRefreshOverride, setRefreshOverride } from './prefs.js';
import { t } from './i18n.js';

// `onRefresh` runs for the Refresh button, `onInterval` after another period was picked.
export function createRefreshBar({ onRefresh, onInterval }) {
  const stamp = h('span', { className: 'num' });
  const cue = h('span', { className: 'badge bg-secondary-lt ms-1', hidden: true });
  let lastUpdatedAt = 0;
  let lastEffMs = null;
  let lastPaused = false;
  // The cue beside the last-read time: "Paused", or "Stale" once a poll is overdue by 2.5 periods (at least 30 s).
  const syncStale = () => {
    if (lastPaused && lastEffMs) {
      stamp.classList.remove('text-warning');
      cue.className = 'badge bg-secondary-lt ms-1';
      cue.textContent = t('Paused');
      cue.hidden = false;
      return;
    }
    const stale = Boolean(lastUpdatedAt && lastEffMs && lastEffMs > 0 && (Date.now() - lastUpdatedAt) > Math.max(lastEffMs * 2.5, 30_000));
    stamp.classList.toggle('text-warning', stale);
    cue.className = 'badge bg-warning-lt ms-1';
    cue.textContent = t('Stale');
    cue.hidden = !stale;
  };

  const pauseSlot = h('div', { hidden: true });
  // The class is the hook the browser tests use for the refresh button; the shell owns the one button for every page.
  const refreshIcon = icon('arrow-clockwise', 16);
  const refreshBtn = h('button', { type: 'button', className: 'btn btn-primary btn-sm cmd-refresh', title: t('Refresh now (r)'), onclick: onRefresh },
    refreshIcon, h('span', { className: 'd-none d-lg-inline ms-1' }, t('Refresh')));
  refreshBtn.setAttribute('aria-label', t('Refresh'));

  // Separate dropdown for the active page's auto-refresh period, kept beside Pause so users can inspect or override it.
  const intervalLabel = h('span', {});
  const intervalBtn = withAttrs(
    h('button', { type: 'button', className: 'btn btn-sm btn-ghost-secondary dropdown-toggle px-2' }, intervalLabel),
    { 'data-bs-toggle': 'dropdown', 'aria-expanded': 'false', 'aria-label': t('Auto-refresh interval') });
  const intervalMenu = h('div', { className: 'dropdown-menu dropdown-menu-end' });
  const mobileHost = h('div', { className: 'd-md-none', hidden: true });
  const intervalWrap = h('div', { className: 'dropdown d-none d-md-inline-flex align-items-center cmd-interval', hidden: true }, intervalBtn, intervalMenu);
  const pick = value => {
    setRefreshOverride(value);
    onInterval();
  };
  // What the interval menu was last built from.
  let menuKey = null;
  // Fills the interval drop-down (and its copy in the user menu) with the choices, marking the one in use. Rebuilt only when the
  // period or the override changed, so a poll or a focus change does not replace the items of an open menu.
  const renderMenu = (pageMs, override) => {
    const key = `${pageMs}|${override}`;
    if (key === menuKey) return;
    menuKey = key;
    const item = (label, value, active) => h('button', {
      type: 'button',
      className: `dropdown-item d-flex align-items-center justify-content-between gap-3${active ? ' active' : ''}`,
      onclick: () => pick(value),
    }, label, active ? icon('check2', 14, 'icon-inline') : null);
    const defLabel = pageMs ? t('Default ({interval})', { interval: fmtInterval(pageMs) }) : t('Default');
    const buildItems = () => [
      item(defLabel, null, override === null),
      h('div', { className: 'dropdown-divider' }),
      ...REFRESH_CHOICES.map(ms => item(t('Every {interval}', { interval: fmtInterval(ms) }), ms, override === ms)),
      h('div', { className: 'dropdown-divider' }),
      item(t('Manual only (off)'), 0, override === 0),
    ];
    intervalMenu.replaceChildren(...buildItems());
    mobileHost.replaceChildren(
      h('span', { className: 'dropdown-header' }, t('Auto-refresh')),
      ...buildItems(),
      h('div', { className: 'dropdown-divider' }));
  };

  return {
    stamp, cue, refreshBtn, pauseSlot, intervalWrap, mobileHost, syncStale,
    // When the page was last read, for the stale cue.
    setUpdatedAt: ts => { lastUpdatedAt = ts; syncStale(); },
    // Spins the Refresh icon and prevents double-clicks while a manual reload is in flight.
    setRefreshing: busy => {
      refreshBtn.disabled = Boolean(busy);
      refreshIcon?.classList?.toggle('icon-rotate', Boolean(busy));
    },
    // The active page's auto-refresh period, shown beside Pause (disables Pause when Off; dims the label only when paused).
    setRefreshInterval: (pageMs, paused = false) => {
      const override = getRefreshOverride();
      const eff = effectiveInterval(pageMs, override);
      lastEffMs = eff;
      lastPaused = Boolean(paused);
      const pauseBtn = pauseSlot.querySelector?.('.cmd-pause');
      if (eff == null) {
        intervalWrap.hidden = true;
        mobileHost.hidden = true;
        if (pauseBtn) pauseBtn.disabled = false;
        syncStale();
        return;
      }
      intervalWrap.hidden = false;
      mobileHost.hidden = false;
      const off = eff === 0;
      if (pauseBtn) pauseBtn.disabled = off;
      const label = off ? t('Off') : fmtInterval(eff);
      intervalLabel.textContent = label;
      intervalLabel.classList.toggle('opacity-50', Boolean(paused) && !off);
      intervalLabel.classList.toggle('text-decoration-line-through', Boolean(paused) && !off);
      intervalBtn.classList.toggle('text-primary', override !== null && !off);
      intervalBtn.title = off
        ? t('Auto-refresh off (page default: {interval})', { interval: fmtInterval(pageMs) })
        : paused
          ? t('Auto-refresh paused (normally every {interval})', { interval: label })
          : override !== null
            ? t('Auto-refresh override: every {interval} (page default: {def})', { interval: label, def: fmtInterval(pageMs) })
            : t('Auto-refresh interval for this page: every {interval}', { interval: label });
      renderMenu(pageMs, override);
      syncStale();
    },
  };
}
