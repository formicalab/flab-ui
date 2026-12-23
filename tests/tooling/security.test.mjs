// Static backend security contract: production plugins stay deferred and sensitive ubus writes stay serialized.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pluginsDir = path.join(root, 'rpcd', 'ucode');
const aclDir = path.join(root, 'rpcd', 'acl.d');
const plugins = readdirSync(pluginsDir).filter(file => file.endsWith('.uc'));
for (const file of plugins) {
  const source = readFileSync(path.join(pluginsDir, file), 'utf8');
  assert.match(source, /import \{ deferred \} from 'flab\.worker'/, `${file} imports the deferred worker wrapper`);
  assert.match(source, /return deferred\(/, `${file} registers only through deferred()`);
}

// The declaration `name: { ... }` of a method in a plugin's source, up to its closing brace.
function declaration(source, name) {
  const found = new RegExp(`^\\s*${name}:\\s*\\{`, 'gm');
  const blocks = [];
  for (let m = found.exec(source); m; m = found.exec(source)) {
    let depth = 1, end = found.lastIndex;
    for (; depth && end < source.length; end++) depth += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0;
    blocks.push(source.slice(m.index, end));
  }
  return blocks.filter(block => /\bcall:/.test(block)).join('\n');
}

// Read-only methods placed in `write` ACLs only to restrict access to sensitive captures, backup archives or script output.
const ignoredWriteMethods = new Set(['download', 'inspect', 'result']);
for (const file of readdirSync(aclDir).filter(file => file.endsWith('.json'))) {
  const acl = JSON.parse(readFileSync(path.join(aclDir, file), 'utf8'));
  for (const [object, methods] of Object.entries(acl.flab?.write?.ubus ?? {})) {
    if (!object.startsWith('flab.')) continue;
    const source = readFileSync(path.join(pluginsDir, `${object}.uc`), 'utf8');
    for (const method of methods) {
      const declared = declaration(source, method);
      assert.ok(declared, `${file}: ${object} declares ${method}`);
      if (!ignoredWriteMethods.has(method))
        assert.match(declared, /\bwrite:\s*true\b/, `${file}: ${object}.${method} is declared write: true, so that flab.worker serializes it`);
    }
  }
}

// A fragment that grants `uci get` must not also grant reading a config that holds secrets: `get` returns the whole config (Wi-Fi keys,
// PPPoE passwords, WireGuard keys, DDNS tokens). Those configs are read through their plugins (flab.network config, flab.radio config,
// flab.ddns status), which leave the secrets out. Checked per fragment; rpcd merges the groups of a session, so a login that holds every
// fragment still has `get` from the fragments of the other configs plus the read scope that `uci changes` needs (see "Secrets" in docs/backend.md).
const secretConfigs = ['network', 'wireless', 'ddns', 'acme', 'nut_server', 'nut_monitor', 'ipsec', 'cloudflared'];
const getAllowed = new Map(); // `file:config` -> why it may be read with uci get
for (const file of readdirSync(aclDir).filter(file => file.endsWith('.json'))) {
  const acl = JSON.parse(readFileSync(path.join(aclDir, file), 'utf8'));
  for (const group of Object.values(acl)) {
    if (!group.read?.ubus?.uci?.includes('get')) continue;
    for (const config of group.read.uci ?? [])
      if (secretConfigs.includes(config))
        assert.ok(getAllowed.has(`${file}:${config}`), `${file}: uci get together with a read scope on ${config}, which holds secrets`);
  }
}

const diag = readFileSync(path.join(pluginsDir, 'flab.diag.uc'), 'utf8');
assert.doesNotMatch(diag, /join\(' ', built\.argv\)/, 'simple diagnostic commands use the shared quoting helper');

// OpenWrt 25.12 ucode requires a trailing semicolon after top-level `export function ... { ... };` declarations.
const libDir = path.join(root, 'rpcd', 'lib', 'flab');
for (const file of readdirSync(libDir).filter(f => f.endsWith('.uc'))) {
  const lines = readFileSync(path.join(libDir, file), 'utf8').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('export function ')) continue;
    let close = i;
    while (close < lines.length && !/^\}/.test(lines[close])) close++;
    assert.equal(lines[close], '};', `${file}:${close + 1}: export function must end with '};' for OpenWrt 25.12 ucode`);
  }
}

console.log('PASS production plugins are deferred and sensitive write methods are serialized');
