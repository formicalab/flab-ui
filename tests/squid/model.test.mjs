import assert from 'node:assert/strict';
import test from 'node:test';
import { changesOf, checkApplied, draftFrom, plan, problems } from '../../www/js/pages/squid/model.js';

const base = () => ({
  config: {
    section: 'squid', http_port: '3128', http_port_options: '', visible_hostname: 'OpenWrt',
    config_file: '/etc/squid/squid.conf', coredump_dir: '/tmp/squid', mime_table: '/etc/squid/mime.conf',
    ssldb: '', ssldb_options: '',
  },
});

test('squid model validates port/paths, builds UCI ops, and verifies read-back', () => {
  const b = base();
  const d = draftFrom(b);
  assert.equal(changesOf(b, d).length, 0);

  d.http_port = '8080';
  d.visible_hostname = 'proxy.lan';
  assert.deepEqual(plan(b, d), [{ op: 'set', config: 'squid', section: 'squid', values: { http_port: '8080', visible_hostname: 'proxy.lan' } }]);

  d.http_port = '99999';
  assert.ok(problems(b, d).errors.some(e => e.key === 'http_port' && e.text));
  d.http_port = '8080';

  d.squid_conf = 'http_port 8080\nhttp_access allow localnet\n';
  assert.ok(changesOf(b, d).some(c => c.key === 'squid_conf'));

  const after = base();
  after.config.http_port = '8080';
  after.config.visible_hostname = 'proxy.lan';
  assert.doesNotThrow(() => checkApplied(b, after, d));
});
