// Browser-local UI preferences persisted in localStorage (not router UCI config).

const REFRESH_KEY = 'flab-refresh-ms';

// Preset auto-refresh intervals (in ms) offered in the header override menu.
export const REFRESH_CHOICES = [3000, 5000, 10000, 30000, 60000];

// Returns the stored refresh override: null (use page default), 0 (manual only), or a positive ms value.
export function getRefreshOverride(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(REFRESH_KEY);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (n === 0) return 0;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

// Saves a refresh override (null clears it back to page defaults; 0 disables auto-refresh).
export function setRefreshOverride(value, storage = globalThis.localStorage) {
  try {
    if (value == null) storage?.removeItem?.(REFRESH_KEY);
    else if (value === 0 || (Number.isFinite(value) && value > 0)) storage?.setItem?.(REFRESH_KEY, String(value));
  } catch { /* storage unavailable: preference lasts until reload */ }
}

// Resolves the effective polling period for a page whose own interval is `pageMs`:
// unpolled views (null/<=0) stay unpolled; override 0 disables polling; positive overrides replace `pageMs`.
export function effectiveInterval(pageMs, override = getRefreshOverride()) {
  if (!Number.isFinite(pageMs) || pageMs <= 0) return null;
  if (override === 0) return 0;
  if (Number.isFinite(override) && override > 0) return override;
  return pageMs;
}
