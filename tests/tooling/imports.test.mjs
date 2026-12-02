// Every named import of a module under www/js must be exported by the module it names, and every relative import must exist. A page whose import is broken fails
// to load in the browser ("does not provide an export named ...") while every unit test of its models still passes, so this checks the whole graph.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const www = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../www');
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith('.js')) files.push(f); } })(path.join(www, 'js'));
const known = new Set(files);

const exportsOf = new Map(files.map(f => {
  const src = fs.readFileSync(f, 'utf8');
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) names.add(n); }
  if (/^export\s+default\b/m.test(src)) names.add('default');
  if (/^export\s*\*\s*from/m.test(src)) names.add('*');
  return [f, names];
}));

test('every import of a module under www/js resolves to an export that exists', () => {
  const problems = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(www, f);
    for (const m of src.matchAll(/^import\s+(?:([A-Za-z0-9_$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s+as\s+[A-Za-z0-9_$]+)?\s*from\s*['"](\.[^'"]+)['"]/gm)) {
      const target = path.resolve(path.dirname(f), m[3]);
      if (!known.has(target)) { if (!fs.existsSync(target)) problems.push(`${rel}: ${m[3]} does not exist`); continue; }
      const have = exportsOf.get(target);
      if (m[1] && !have.has('default')) problems.push(`${rel}: ${m[3]} has no default export`);
      for (const part of (m[2] ?? '').split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name && !have.has(name) && !have.has('*')) problems.push(`${rel}: ${m[3]} does not export ${name}`);
      }
    }
    for (const m of src.matchAll(/import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      if (!fs.existsSync(path.resolve(path.dirname(f), m[1]))) problems.push(`${rel}: dynamic import ${m[1]} does not exist`);
    }
  }
  assert.deepEqual(problems, []);
});
