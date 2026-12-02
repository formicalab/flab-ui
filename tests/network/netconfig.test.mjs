// core/netconfig.js: the secret-free `flab.network config` reply turned back into the shape of a `uci get` by type.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { sectionsOfType, globalsSection } = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', '..', 'www', 'js', 'core', 'netconfig.js')).href);

const reply = {
  devices: [{ section: 'cfg1', anonymous: true, values: { name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] }, secrets: {} }],
  globals: { section: 'globals', anonymous: false, values: { dhcp_default_duid: '0004ab' }, secrets: {} },
  sections: {
    route: [{ section: 'cfg2', anonymous: true, values: { target: '10.0.0.0/8', gateway: '192.168.1.2' }, secrets: {} }, { section: 'voip', anonymous: false, values: { target: '10.1.0.0/16' }, secrets: {} }],
    route6: [],
  },
};

test('sections come back in file order with the fields of a uci get', () => {
  assert.deepEqual(sectionsOfType(reply, 'route'), {
    cfg2: { '.type': 'route', '.name': 'cfg2', '.anonymous': true, '.index': 0, target: '10.0.0.0/8', gateway: '192.168.1.2' },
    voip: { '.type': 'route', '.name': 'voip', '.anonymous': false, '.index': 1, target: '10.1.0.0/16' },
  });
  assert.deepEqual(Object.keys(sectionsOfType(reply, 'route')), ['cfg2', 'voip']);
  assert.deepEqual(sectionsOfType(reply, 'device').cfg1.ports, ['lan1', 'lan2']);
});

test('a type the plugin does not report is empty, and the globals section is the one the DHCP page reads', () => {
  assert.deepEqual(sectionsOfType(reply, 'route6'), {});
  assert.deepEqual(sectionsOfType(reply, 'switch'), {});
  assert.deepEqual(globalsSection(reply), { '.type': 'globals', '.name': 'globals', '.anonymous': false, dhcp_default_duid: '0004ab' });
  assert.equal(globalsSection({ globals: null }), null);
});
