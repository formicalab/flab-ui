// Unit tests for the pure models of the IPsec page: what each tunnel carries (reach.js) and what would raise a score
// (score.js); no router needed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { carried, outcome, pathTo, sites, supernet } from '../../www/js/pages/ipsec/reach.js';
import { improvements } from '../../www/js/pages/ipsec/score.js';

const conn = (name, dev, peer, gateway, { up = true, ts = ['0.0.0.0/0'] } = {}) => ({
  name, key: name, state: up ? 'ESTABLISHED' : 'DOWN',
  config: { remote_addrs: [gateway] },
  ike: up ? { remote_host: gateway, remote_id: gateway } : null,
  children: [{ name: `T_${name}`, remote_ts: ts, sas: up ? [{ iface: dev ? { name: dev, peer } : null }] : [] }],
});
const route = (prefix, ...devs) => ({ family: prefix.includes(':') ? 6 : 4, table: 'main', type: 'unicast', prefix, len: Number(prefix.split('/')[1]), nexthops: devs.map(dev => ({ dev })) });

const CONNS = [conn('A1', 'xfrm0', '10.0.0.12', '9.0.0.1'), conn('A2', 'xfrm1', '10.0.0.13', '9.0.0.2'), conn('B1', 'xfrm2', '10.1.0.12', '7.0.0.1')];
const ROUTES = [
  route('10.0.16.0/20', 'xfrm0', 'xfrm1'), route('10.0.0.0/22', 'xfrm0', 'xfrm1'), route('10.1.0.0/22', 'xfrm2'),
  route('10.0.0.12/32', 'xfrm0'), route('fe80::/64', 'xfrm0'), route('0.0.0.0/0', 'pppoe-wan'),
];
const SECRETS = [{ id: ['9.0.0.1', '9.0.0.2'] }, { id: ['7.0.0.1'] }];

test('routes through tunnel interfaces become the networks a tunnel carries, without the tunnel far end or link-local', () => {
  assert.deepEqual(carried(CONNS, ROUTES), [
    { prefix: '10.0.0.0/22', carriers: ['A1', 'A2'], standby: [] },
    { prefix: '10.0.16.0/20', carriers: ['A1', 'A2'], standby: [] },
    { prefix: '10.1.0.0/22', carriers: ['B1'], standby: [] },
  ]);
  const policy = [conn('P', null, null, '8.0.0.1', { ts: ['192.168.50.0/24', '0.0.0.0/0'] })];
  assert.deepEqual(carried(policy), [{ prefix: '192.168.50.0/24', carriers: ['P'], standby: [] }], 'a policy-based tunnel carries its selectors');
});

test('connections carrying the same networks form a destination, and a down one joins those sharing its key', () => {
  const list = sites(CONNS, carried(CONNS, ROUTES), SECRETS);
  assert.deepEqual(list.map(s => [s.conns.map(c => c.name).join(), s.label]), [['A1,A2', '10.0.0.0/19'], ['B1', '10.1.0.0/22']]);

  const down = [CONNS[0], conn('A2', 'xfrm1', '10.0.0.13', '9.0.0.2', { up: false }), CONNS[2]];
  const after = sites(down, carried(down, ROUTES), SECRETS);
  assert.deepEqual(after.map(s => s.conns.map(c => c.name).join()), ['A1,A2', 'B1']);
});

test('supernet covers the prefixes and refuses one that says nothing', () => {
  assert.equal(supernet(['10.0.0.0/22', '10.0.252.0/22']), '10.0.0.0/16');
  assert.equal(supernet(['10.0.0.0/8', '192.168.0.0/16']), null);
  assert.equal(supernet(['fd00:1::/64', 'fd00:2::/64']), 'fd00::/30');
});

test('the what-if says which networks are cut off, move to a standby tunnel or lose a path', () => {
  const prefixes = carried(CONNS, ROUTES);
  assert.deepEqual(outcome(prefixes, new Set(['A1'])), { lost: [], moved: [], reduced: ['10.0.0.0/22', '10.0.16.0/20'] });
  assert.deepEqual(outcome(prefixes, new Set(['B1'])), { lost: ['10.1.0.0/22'], moved: [], reduced: [] });
  const paths = [{ prefix: '10.1.0.0/22', dev: 'xfrm2' }, { prefix: '10.1.0.0/22', dev: 'xfrm0' }];
  const learned = carried(CONNS, ROUTES, paths);
  assert.deepEqual(learned.find(p => p.prefix === '10.1.0.0/22').standby, ['A1']);
  assert.deepEqual(outcome(learned, new Set(['B1'])), { lost: [], moved: ['10.1.0.0/22'], reduced: [] });
  assert.deepEqual(outcome(learned, new Set(['B1', 'A1'])).lost, ['10.1.0.0/22']);
});

test('a lookup is told apart: through a tunnel, outside the VPN, or into an interface with no SA', () => {
  const reply = (dev, nexthops = [dev]) => ({ ok: true, dst: '10.0.16.4', get: { ok: true, type: 'unicast', dev }, match: { type: 'unicast', prefix: '10.0.16.0/20', nexthops: nexthops.map(d => ({ dev: d })) } });
  const through = pathTo(reply('xfrm1', ['xfrm0', 'xfrm1']), CONNS);
  assert.equal(through.kind, 'tunnel');
  assert.equal(through.conn.name, 'A2');
  assert.deepEqual(through.others.map(c => c.name), ['A1']);
  assert.equal(pathTo(reply('pppoe-wan'), CONNS).kind, 'outside');
  assert.equal(pathTo(reply('xfrm7'), CONNS).kind, 'broken');
  const policy = [conn('P', null, null, '8.0.0.1', { ts: ['10.0.16.0/24'] })];
  assert.equal(pathTo(reply('pppoe-wan'), policy).kind, 'tunnel', 'a policy-based tunnel takes it whatever the route');
});

test('the changes that would raise a score, each with the grade it gives', () => {
  const p = (key, max, score) => ({ key, max, score });
  const rating = { parts: [p('ike_enc', 20, 20), p('ike_prf', 10, 10), p('ike_ke', 20, 15), p('ike_auth', 10, 6), p('esp_enc', 20, 20), p('esp_pfs', 15, 11.25), p('hygiene', 5, 5)] };
  assert.deepEqual(improvements(rating), [{ id: 'pq', gain: 8.8, score: 96, grade: 'A+' }, { id: 'auth', gain: 4, score: 91, grade: 'A' }]);
  const nopfs = { parts: rating.parts.map(x => (x.key === 'esp_pfs' ? { ...x, score: 0 } : x)) };
  assert.ok(improvements(nopfs).some(c => c.id === 'pfs' && c.gain === 11.3));
});
