import assert from 'node:assert/strict';
import test from 'node:test';
import { changesOf, checkApplied, draftFrom, isDirty, plan, problems, readUhttpd } from '../../www/js/pages/settings/uhttpd-model.js';

const sampleCfg = {
  main: {
    '.type': 'uhttpd',
    listen_http: ['0.0.0.0:80', '[::]:80'],
    listen_https: ['0.0.0.0:443', '[::]:443'],
    redirect_https: '1',
    rfc1918_filter: '1',
    home: '/www',
    ubus_prefix: '/ubus',
    cert: '/etc/ssl/acme/router.fullchain.crt',
    key: '/etc/ssl/acme/router.key',
    max_requests: '3',
    max_connections: '100',
  },
  defaults: {
    '.type': 'cert',
    days: '397',
    key_type: 'ec',
    ec_curve: 'P-256',
    bits: '2048',
    country: 'ZZ',
    state: 'Somewhere',
    location: 'Unknown',
    commonname: 'OpenWrt',
  },
};

test('uhttpd model detects edits, builds UCI ops, and verifies read-back', () => {
  const base = readUhttpd(sampleCfg);
  const draft = draftFrom(base);
  assert.equal(isDirty(base, draft), false);
  assert.deepEqual(problems(base, draft, { isHttps: true }), { errors: [], warnings: [] });

  draft.instances.main.max_connections = '200';
  draft.instances.main.no_dirlists = true;
  draft.defaults.ec_curve = 'P-384';

  assert.equal(isDirty(base, draft), true);
  assert.equal(changesOf(base, draft).length, 3);
  const ops = plan(base, draft);
  assert.deepEqual(ops, [
    { op: 'set', config: 'uhttpd', section: 'main', values: { no_dirlists: '1', max_connections: '200' } },
    { op: 'set', config: 'uhttpd', section: 'defaults', values: { ec_curve: 'P-384' } },
  ]);

  const after = readUhttpd({
    main: { ...sampleCfg.main, max_connections: '200', no_dirlists: '1' },
    defaults: { ...sampleCfg.defaults, ec_curve: 'P-384' },
  });
  assert.doesNotThrow(() => checkApplied(base, after, draft));
  assert.throws(() => checkApplied(base, base, draft), /main\.max_connections/);
});

test('uhttpd model blocks self-lockout and unpaired cert/key edits', () => {
  const base = readUhttpd(sampleCfg);
  const draft = draftFrom(base);
  draft.instances.main.listen_https = '';
  draft.instances.main.ubus_prefix = '';
  draft.instances.main.key = '';
  const p = problems(base, draft, { isHttps: true });
  assert.ok(p.errors.some(e => e.key === 'main.listen_https'));
  assert.ok(p.errors.some(e => e.key === 'main.ubus_prefix'));
  assert.ok(p.errors.some(e => e.key === 'main.key'));
});
