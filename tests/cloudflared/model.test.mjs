import assert from 'node:assert/strict';
import test from 'node:test';
import { changesOf, checkApplied, draftFrom, plan, problems } from '../../www/js/pages/cloudflared/model.js';

const base = () => ({
  config: {
    section: 'config', enabled: true, token_set: true, protocol: 'auto', loglevel: 'info',
    logfile: '/var/log/cloudflared.log', metrics: '', region: '', edge_ip_version: '',
    edge_bind_address: '', grace_period: '', retries: '', tag: '', config: '/etc/cloudflared/config.yml',
    origincert: '/etc/cloudflared/cert.pem',
  },
});

test('cloudflared model masks token in diffs, builds UCI ops, and validates fields', () => {
  const b = base();
  const d = draftFrom(b);
  assert.equal(changesOf(b, d).length, 0);

  d.protocol = 'quic';
  d.token = 'eyJ-super-secret';
  const ch = changesOf(b, d);
  assert.ok(ch.some(c => c.key === 'token' && !c.to.includes('eyJ-super-secret') && c.to.includes('hidden')));
  const ops = plan(b, d);
  assert.deepEqual(ops, [{ op: 'set', config: 'cloudflared', section: 'config', values: { protocol: 'quic', token: 'eyJ-super-secret' } }]);

  d.logfile = 'relative.log';
  assert.ok(problems(b, d).errors.some(e => e.key === 'logfile'));
  d.logfile = '/var/log/cloudflared.log';

  const after = base();
  after.config.protocol = 'quic';
  assert.doesNotThrow(() => checkApplied(b, after, d));
});
