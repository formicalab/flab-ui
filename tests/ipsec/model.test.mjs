import assert from 'node:assert/strict';
import test from 'node:test';
import { changesOf, checkApplied, draftFrom, plan, problems } from '../../www/js/pages/ipsec/model.js';

const baseCfg = () => ({
  available: true,
  globals: { section: 'globals', interface: ['wan'], zone: ['vpn'], listen: ['wan'], debug: '' },
  proposals: [{ name: 'P1', is_esp: false, encryption_algorithm: 'aes256gcm16', dh_group: 'ecp384', prf_algorithm: 'prfsha384', hash_algorithm: '' }],
  children: [{ name: 'T1', if_id: '357', crypto_proposal: ['P1'], mode: 'tunnel', local_ts: ['0.0.0.0/0'], remote_ts: ['0.0.0.0/0'], hw_offload: 'auto', start_action: 'start', dpd_action: 'restart', close_action: 'start', rekey_time: '50m', life_time: '' }],
  connections: [{ name: 'Azure_1', enabled: true, keyexchange: 'ikev2', remote_addrs: ['9.235.5.53'], local_addrs: [], crypto_proposal: ['P1'], child: ['T1'], local: ['A_loc'], remote: ['A_rem'], dpd_delay: '30s', keyingtries: '0', fragmentation: 'yes', mobike: '0', unique: 'replace', rekey_time: '' }],
  auths: [{ name: 'A_loc', kind: 'local', auth: 'psk', id: '', certs: [], cacerts: [] }],
  secrets: [{ name: 'sec1', type: 'ike', id: ['9.235.5.53'], secret_set: true }],
});

test('ipsec model masks secrets in diffs, validates refs, and avoids deleting absent UCI options', () => {
  const base = { uciConfig: baseCfg() };
  const draft = draftFrom(base);
  assert.equal(changesOf(base, draft).length, 0);

  draft.connections.Azure_1.dpd_delay = '45s';
  draft.secrets.sec1.secret = 'top-secret-psk';
  const ch = changesOf(base, draft);
  assert.ok(ch.some(c => c.key === 'secrets.sec1' && !c.to.includes('top-secret-psk') && c.to.includes('hidden')));
  const ops = plan(base, draft);
  assert.ok(ops.some(o => o.op === 'set' && o.section === 'Azure_1' && o.values.dpd_delay === '45s'));
  assert.ok(ops.some(o => o.op === 'set' && o.section === 'sec1' && o.values.secret === 'top-secret-psk'));
  assert.ok(!ops.some(o => o.op === 'delete'));

  draft.proposals.P1._removed = true;
  const p = problems(base, draft);
  assert.ok(p.errors.some(e => /unknown proposal "P1"/.test(e.message)));

  draft.proposals.P1._removed = false;
  const after = baseCfg();
  after.connections[0].dpd_delay = '45s';
  assert.doesNotThrow(() => checkApplied(base, { uciConfig: after }, draft));
});
