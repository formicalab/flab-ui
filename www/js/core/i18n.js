// Lightweight i18n with English (en-US) as built-in source keys and runtime-discovered JSON catalogs under www/i18n/<locale>.json.
// English needs zero network requests; missing translations fall back cleanly to the English source text.

const LANG_KEY = 'flab-lang';
const BASE_LOCALE = { id: 'en-US', label: 'English (US)' };
const LOCALE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

// Installed locales discovered from `flab.system modules` (always starts with built-in en-US).
let locales = [BASE_LOCALE];
let current = 'en-US';
let catalog = {};
const cache = new Map([['en-US', {}]]);

// The installed locales as { id, label }[].
export const getLocales = () => locales;

// Updates the list of installed locales from `flab.system modules` ({ id, label }[]).
export function setInstalledLocales(list = []) {
  const seen = new Set(['en-US']);
  const next = [BASE_LOCALE];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item.id !== 'string' || !LOCALE_RE.test(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    next.push({ id: item.id, label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.id });
  }
  locales = next;
}

// Matches a browser or stored locale string to an installed locale id, defaulting to en-US.
export function matchLocale(tag) {
  if (typeof tag !== 'string' || !tag.trim()) return 'en-US';
  const clean = tag.trim().replace('_', '-');
  const exact = locales.find(l => l.id.toLowerCase() === clean.toLowerCase());
  if (exact) return exact.id;
  const prefix = clean.split('-')[0].toLowerCase();
  const byPrefix = locales.find(l => l.id.split('-')[0].toLowerCase() === prefix);
  return byPrefix?.id ?? 'en-US';
}

// Resolves the initial locale: stored preference first (if installed), then navigator.language, else en-US.
export function detectLocale(storage = globalThis.localStorage, nav = globalThis.navigator) {
  try {
    const saved = storage?.getItem?.(LANG_KEY);
    if (saved && locales.some(l => l.id === saved)) return saved;
  } catch { /* ignore storage errors */ }
  const preferred = nav?.languages?.[0] ?? nav?.language;
  return matchLocale(preferred);
}

// The id of the chosen locale; it stays set when its catalog could not be loaded (texts are then English).
export const getLocale = () => current;

// Loads the catalog for `locale` (en-US needs no fetch). Falls back to en-US if the file is unavailable.
export async function loadLocale(locale = detectLocale(), fetcher = globalThis.fetch) {
  const id = matchLocale(locale);
  current = id;
  if (globalThis.document?.documentElement) globalThis.document.documentElement.lang = id;
  if (cache.has(id)) {
    catalog = cache.get(id);
    return id;
  }
  try {
    const res = await fetcher(`./i18n/${id}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    catalog = data && typeof data === 'object' ? data : {};
    cache.set(id, catalog);
  } catch {
    catalog = {};
  }
  return id;
}

// Persists the chosen locale in localStorage and loads its catalog.
export async function setLocale(locale, storage = globalThis.localStorage, fetcher = globalThis.fetch) {
  const id = matchLocale(locale);
  try { storage?.setItem?.(LANG_KEY, id); } catch { /* lasts until reload */ }
  return loadLocale(id, fetcher);
}

// Translates `key` with optional `{name}` interpolation.
export function t(key, vars) {
  const raw = Object.hasOwn(catalog, key) ? catalog[key] : null;
  const text = typeof raw === 'string' ? raw : key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? `{${name}}`));
}

// Pluralized translation: picks `one` when n === 1, else `other`, interpolating `{n}` and any extra `vars`.
export function tn(one, other, n, vars) {
  return t(n === 1 ? one : other, { n, ...vars });
}
