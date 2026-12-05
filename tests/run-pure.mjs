// Pure tests and syntax checks, with no npm dependencies, router or package-feed checkout.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), '..');
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// Re-enter once with --experimental-vm-modules so every module syntax check runs in-process instead of spawning ~330 processes.
if (typeof vm.SourceTextModule !== 'function') {
  run(['--no-warnings=ExperimentalWarning', '--experimental-vm-modules', self]);
  process.exit(0);
}

function files(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .flatMap(entry => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
}

const tests = files(path.join(root, 'tests'));
const tools = files(path.join(root, 'tools'));
const www = files(path.join(root, 'www'));

for (const file of [...files(path.join(root, 'rpcd', 'acl.d')), ...www, ...tools].filter(file => file.endsWith('.json'))) {
  try { JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error(`${file}: ${e.message}`); process.exit(1); }
}

// Parse every JavaScript file in-process: ES modules via SourceTextModule, classic vendor scripts via Script.
for (const file of [...www, ...tests, ...tools].filter(file => /\.(m?js)$/.test(file))) {
  const code = readFileSync(file, 'utf8');
  try {
    if (file.includes(`${path.sep}vendor${path.sep}`) && file.endsWith('.min.js')) new vm.Script(code, { filename: file });
    else new vm.SourceTextModule(code, { identifier: file });
  } catch (e) {
    console.error(`${file}: ${e.stack ?? e.message}`);
    process.exit(1);
  }
}

run(['--no-warnings=ExperimentalWarning', '--experimental-vm-modules', '--test', ...tests.filter(file => file.endsWith('.test.mjs'))]);
