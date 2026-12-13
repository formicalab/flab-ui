import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { detectLocale, getLocale, getLocales, matchLocale, setInstalledLocales, setLocale, t, tn } from '../../www/js/core/i18n.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
};

test('setInstalledLocales, matchLocale and detectLocale discover installed locales and fall back to en-US', () => {
  setInstalledLocales([]);
  assert.deepEqual(getLocales().map(l => l.id), ['en-US']);
  assert.equal(matchLocale('it-IT'), 'en-US', 'uninstalled locale falls back to en-US');

  setInstalledLocales([{ id: 'it-IT', label: 'Italiano (IT)' }, { id: '../bad', label: 'Bad' }]);
  assert.deepEqual(getLocales().map(l => l.id), ['en-US', 'it-IT']);
  assert.equal(matchLocale('it'), 'it-IT');
  assert.equal(matchLocale('it-CH'), 'it-IT');
  assert.equal(matchLocale('IT_it'), 'it-IT');
  assert.equal(matchLocale('en-GB'), 'en-US');
  assert.equal(matchLocale('fr-FR'), 'en-US');
  assert.equal(matchLocale(''), 'en-US');

  const storage = memStorage();
  assert.equal(detectLocale(storage, { language: 'it-IT' }), 'it-IT');
  assert.equal(detectLocale(storage, { language: 'de-DE' }), 'en-US');
  storage.setItem('flab-lang', 'en-US');
  assert.equal(detectLocale(storage, { language: 'it-IT' }), 'en-US', 'stored preference wins over navigator.language');
});

test('loadLocale, setLocale, t() and tn() translate, interpolate, and fall back to English', async () => {
  const itJson = JSON.parse(await readFile(new URL('../../www/i18n/it-IT.json', import.meta.url), 'utf8'));
  const fetcher = async url => {
    assert.equal(url, './i18n/it-IT.json');
    return { ok: true, json: async () => itJson };
  };
  const storage = memStorage();

  await setLocale('it-IT', storage, fetcher);
  assert.equal(getLocale(), 'it-IT');
  assert.equal(storage.getItem('flab-lang'), 'it-IT');
  assert.equal(t('Connected'), 'Connesso');
  assert.equal(t('Via {sources}', { sources: 'wan + wan6' }), 'Via wan + wan6');
  assert.equal(t('Default ({interval})', { interval: '5s' }), 'Predefinito (5s)');
  assert.equal(t('Untranslated key'), 'Untranslated key');
  assert.equal(tn('{n} core', '{n} cores', 4), '4 core');

  await setLocale('en-US', storage, () => { throw new Error('en-US must not fetch'); });
  assert.equal(getLocale(), 'en-US');
  assert.equal(t('Connected'), 'Connected');
  assert.equal(tn('{n} core', '{n} cores', 1), '1 core');
  assert.equal(tn('{n} core', '{n} cores', 4), '4 cores');
});

test('www/i18n/it-IT.json has _meta, unique keys, non-empty string translations, and covers every literal t()/tn() call', async () => {
  const raw = await readFile(new URL('../../www/i18n/it-IT.json', import.meta.url), 'utf8');
  const seen = new Set();
  const dups = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*("(?:[^"\\]|\\.)*")\s*:/);
    if (!m) continue;
    const key = JSON.parse(m[1]);
    if (seen.has(key)) dups.push(key);
    else seen.add(key);
  }
  assert.deepEqual(dups, [], `duplicate keys in www/i18n/it-IT.json:\n${dups.join('\n')}`);
  const itJson = JSON.parse(raw);
  assert.equal(typeof itJson._meta?.label, 'string', '_meta.label identifies the language pack');
  const entries = Object.entries(itJson).filter(([k]) => k !== '_meta');
  assert.ok(entries.length >= 80, 'it-IT catalog covers shell, login and Overview');
  for (const [k, v] of entries) {
    assert.equal(typeof v, 'string', `${k} must map to a string`);
    assert.ok(v.trim().length > 0, `${k} must not be empty`);
  }

  const walk = async dir => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
      if (entry.isDirectory()) out.push(...await walk(full));
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  };
  const unescape = s => s.replace(/\\(['"\\])/g, '$1');
  const missing = [];
  for (const file of await walk(new URL('../../www/js/', import.meta.url))) {
    const src = await readFile(file, 'utf8');
    if (!/\bfrom ['"][^'"]*i18n\.js['"]/.test(src)) continue;
    for (const m of src.matchAll(/\bt\(\s*'((?:\\.|[^'\\])*)'/g)) {
      const key = unescape(m[1]);
      if (!Object.hasOwn(itJson, key)) missing.push(`${file.pathname.split('/www/js/')[1]}: ${key}`);
    }
    for (const m of src.matchAll(/\btn\(\s*'((?:\\.|[^'\\])*)'\s*,\s*'((?:\\.|[^'\\])*)'/g)) {
      for (const raw of [m[1], m[2]]) {
        const key = unescape(raw);
        if (!Object.hasOwn(itJson, key)) missing.push(`${file.pathname.split('/www/js/')[1]}: ${key}`);
      }
    }
  }
  assert.deepEqual(missing, [], `missing it-IT translations:\n${missing.join('\n')}`);

  // Also ensure every catalog key is referenced somewhere in www/ or rpcd/ (no dead leftovers after UI edits).
  const walkExts = async (dir, exts) => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
      if (entry.isDirectory()) out.push(...await walkExts(full, exts));
      else if (exts.some(x => entry.name.endsWith(x))) out.push(full);
    }
    return out;
  };
  const corpusFiles = [
    new URL('../../www/index.html', import.meta.url),
    ...await walkExts(new URL('../../www/js/', import.meta.url), ['.js']),
    ...await walkExts(new URL('../../www/modules/', import.meta.url), ['.json']),
    ...await walkExts(new URL('../../rpcd/', import.meta.url), ['.uc', '.json']),
  ];
  const parts = await Promise.all(corpusFiles.map(async f => (await readFile(f, 'utf8'))
    .replace(/(['"])\s*\+\s*\r?\n\s*\1/g, '')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')));
  const corpus = parts.join('\n');
  const unused = entries.map(([k]) => k).filter(k => !corpus.includes(k) && !corpus.includes(k.replace(/\\/g, '\\\\')));
  assert.deepEqual(unused, [], `unused keys in www/i18n/it-IT.json:\n${unused.join('\n')}`);
});
