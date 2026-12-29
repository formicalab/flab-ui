// Module manifests (www/modules/*.json) and the page registry built from them (pages/index.js installedPages()): one ordered registry with unique ids, and invalid entries ignored.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
// Every manifest the feature packages install under /www/flab/modules.
const manifests = (await readdir(path.join(root, 'www', 'modules'))).filter(name => name.endsWith('.json'))
  .map(async name => JSON.parse(await readFile(path.join(root, 'www', 'modules', name), 'utf8')));
const resolved = await Promise.all(manifests);
globalThis.location = { hash: '#overview' };
const { basePages, buildMenu, installedPages } = await import(pathToFileURL(path.join(root, 'www', 'js', 'pages', 'index.js')));

test('installed feature manifests create one unique registry, ordered by group and by each page\'s order', () => {
  const pages = installedPages(resolved);
  assert.equal(pages[0].id, 'overview');
  assert.equal(new Set(pages.map(p => p.id)).size, pages.length);
  assert.equal(pages.length, resolved.flatMap(m => m.entries).length + basePages.length, 'no manifest entry is rejected');
  const menu = buildMenu(pages);
  assert.deepEqual(menu.map(g => g.name), ['Overview', 'Network', 'Security', 'Apps', 'System'], 'every module page names a group of the menu');
  const places = pages.slice(1).map(p => `${p.group}/${p.order}`);
  assert.equal(new Set(places).size, places.length, 'no two pages of a group share an order');
  for (const group of menu.slice(1)) assert.deepEqual(group.items.map(p => p.order), group.items.map(p => p.order).sort((a, b) => a - b), group.name);
});

test('a manifest group the menu table does not know still appears, before More', () => {
  const pages = installedPages([{ entries: [
    { id: 'custom', label: 'Custom', icon: 'x', order: 1, module: './custom/index.js', group: 'Extras' },
    { id: 'loose', label: 'Loose', icon: 'x', order: 2, module: './loose/index.js' },
  ] }]);
  assert.deepEqual(buildMenu(pages).map(g => g.name), ['Overview', 'System', 'Extras', 'More']);
});

test('invalid and duplicate module entries are ignored and base pages remain', () => {
  assert.deepEqual(installedPages([{ entries: [
    { id: '../bad', label: 'Bad', icon: 'x', order: 1, module: './bad.js' },
    { id: 'overview', label: 'Duplicate', icon: 'x', order: 2, module: './bad.js' },
    { id: 'unsafe', label: 'Unsafe', icon: 'x', order: 3, module: 'https://example.invalid/x.js' },
    { id: 'escape', label: 'Escape', icon: 'x', order: 4, module: './../../elsewhere/index.js' },
  ] }]).map(p => p.id), basePages.map(p => p.id));
});
