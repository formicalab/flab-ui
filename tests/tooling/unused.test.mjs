// Keeps the front end free of dead code: no named import a module never uses, and no export that nothing else (a module, a page or a test) refers to.
// The checks read source text, so they are approximate on purpose: a name counts as used when it appears as a whole word anywhere else in www/ or tests/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const list = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const f = path.join(dir, e.name);
  return e.isDirectory() ? (e.name === 'vendor' || e.name === 'node_modules' ? [] : list(f, ext)) : ext.test(e.name) ? [f] : [];
});
const modules = list(path.join(root, 'www', 'js'), /\.js$/);
const everything = [...modules, ...list(path.join(root, 'tests'), /\.(m?js|ps1|uc)$/), path.join(root, 'www', 'index.html')];
const text = new Map(everything.map(f => [f, fs.readFileSync(f, 'utf8')]));
const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
// A name after a single dot is a property of something else (a spread, `...name`, is still a use).
const word = (name, member = false) => new RegExp(`(?<![\\w$])${member ? '' : '(?<![^.]\\.)'}${name.replace(/\$/g, '\\$')}(?![\\w$])`);
const rel = f => path.relative(root, f).replaceAll('\\', '/');

test('no module imports a name it never uses', () => {
  const problems = [];
  for (const f of modules) {
    const src = text.get(f);
    for (const m of src.matchAll(/^import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s+as\s+([\w$]+))?\s*from\s*['"][^'"]+['"];?/gm)) {
      const names = [m[1], m[3], ...(m[2] ?? '').split(',').map(p => p.trim().split(/\s+as\s+/).pop().trim())].filter(Boolean);
      const rest = stripComments(src.replace(m[0], ''));
      for (const n of names) if (!word(n).test(rest)) problems.push(`${rel(f)}: ${n} is imported and never used`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every export is used by another module, a page or a test', () => {
  const problems = [];
  for (const f of modules) {
    const src = text.get(f);
    const names = new Set();
    for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([\w$]+)/gm)) names.add(m[1]);
    for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
      for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop().trim(); if (n) names.add(n); }
    }
    for (const n of names) {
      const used = everything.some(g => g !== f && word(n, true).test(stripComments(text.get(g))));
      if (!used) problems.push(`${rel(f)}: ${n} is exported and nothing else uses it`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every icon used in www/ exists in tools/icons.json and tabler-icons.svg, and no sprite icon is unused', () => {
  const icons = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'icons.json'), 'utf8'));
  const sprite = fs.readFileSync(path.join(root, 'www', 'vendor', 'tabler-icons.svg'), 'utf8');
  const spriteIds = new Set([...sprite.matchAll(/<symbol\s+id="([^"]+)"/g)].map(m => m[1]));
  const manifests = list(path.join(root, 'www', 'modules'), /\.json$/);
  const wwwText = [...modules.map(f => stripComments(text.get(f))), ...manifests.map(f => fs.readFileSync(f, 'utf8'))].join('\n');
  const problems = [];
  for (const f of modules) {
    const src = stripComments(text.get(f));
    for (const m of src.matchAll(/\bicon\(\s*['"]([a-z0-9-]+)['"]/g)) if (!icons[m[1]]) problems.push(`${rel(f)}: unknown icon "${m[1]}"`);
    for (const m of src.matchAll(/\biconName\s*:\s*['"]([a-z0-9-]+)['"]/g)) if (!icons[m[1]]) problems.push(`${rel(f)}: unknown iconName "${m[1]}"`);
  }
  for (const f of manifests) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/"icon"\s*:\s*"([^"]+)"/g)) if (!icons[m[1]]) problems.push(`${rel(f)}: unknown manifest icon "${m[1]}"`);
  }
  for (const name of Object.keys(icons)) {
    if (!spriteIds.has(name)) problems.push(`tools/icons.json: "${name}" is missing from www/vendor/tabler-icons.svg`);
    if (!new RegExp(`['"]${name}['"]`).test(wwwText)) problems.push(`tools/icons.json: "${name}" is unused in www/`);
  }
  for (const name of spriteIds) {
    if (!icons[name]) problems.push(`www/vendor/tabler-icons.svg: "${name}" is not in tools/icons.json`);
  }
  assert.deepEqual(problems, []);
});
