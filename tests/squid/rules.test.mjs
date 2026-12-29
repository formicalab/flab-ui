import assert from 'node:assert/strict';
import test from 'node:test';
import { draftFrom, isDirty, plan } from '../../www/js/pages/squid/model.js';
import { evaluate, firewallVerdict, makeRequest, parseConf, redirectSources, setTransparent, transparentPort } from '../../www/js/pages/squid/rules.js';
import { findings } from '../../www/js/pages/squid/policy.js';

const CONF = `acl localnet src 192.168.1.0/24   # the LAN
acl SSL_ports port 443
acl Safe_ports port 80 443
acl Safe_ports port 1025-65535
acl CONNECT method CONNECT
http_access deny !Safe_ports
http_access deny CONNECT !SSL_ports
http_access allow localnet
http_access allow localhost
http_access deny all
access_log none
`;

const judge = (conf, client, url) => evaluate(parseConf(conf), makeRequest(client, url));

test('access rules decide as squid does: order, negation, AND, built-ins and the default', () => {
  assert.deepEqual(judge(CONF, '192.168.1.10', 'http://example.com/'), { action: 'allow', index: 2 });
  assert.deepEqual(judge(CONF, '192.168.1.10', 'http://example.com:25/'), { action: 'deny', index: 0 });
  assert.deepEqual(judge(CONF, '192.168.1.10', 'https://example.com:8443/'), { action: 'deny', index: 1 });
  assert.deepEqual(judge(CONF, '2001:db8::5', 'example.com'), { action: 'deny', index: 4 });
  assert.equal(judge('http_access deny manager\n', '192.168.1.10', 'http://x/').action, 'allow', 'the default is the opposite of the last rule');
  assert.equal(judge('acl w url_regex foo\nhttp_access allow w\n', '192.168.1.10', 'http://x/').action, 'unknown');
});

const fw = {
  zones: [{ name: 'lan', input: 'ACCEPT' }, { name: 'wan', input: 'REJECT' }],
  rules: [{ name: 'no-guest', src: 'lan', family: '', proto: ['tcp'], dest_port: ['3128'], src_ip: ['192.168.100.0/24'], target: 'REJECT' }],
};

test('the firewall verdict follows the rule that covers the subnet, else the zone', () => {
  assert.deepEqual(firewallVerdict(fw, 'lan', '192.168.100.0/24', 3128), { target: 'REJECT', rule: 'no-guest' });
  assert.equal(firewallVerdict(fw, 'lan', '192.168.1.0/24', 3128).target, 'ACCEPT');
  assert.equal(firewallVerdict(fw, 'wan', null, 3128).target, 'REJECT');
});

test('transparent mode redirects only the allowed networks and is never dirty on load', () => {
  const on = setTransparent(CONF, true, 3128);
  assert.equal(transparentPort(on), 3129);
  assert.equal(setTransparent(on, false, 3128), CONF);
  assert.deepEqual(redirectSources(parseConf(on)), ['192.168.1.0/24']);

  const base = { config: null, squid_conf: CONF, networks: [{ zone: 'lan', iface: 'lan', address: '192.168.1.1', prefix: 24 }], redirects: [] };
  const draft = draftFrom(base);
  draft.squid_conf = on;
  const [add] = plan(base, draft);
  assert.equal(add.op, 'add');
  assert.equal(add.name, 'flab_squid_http');
  assert.deepEqual([add.values.src, add.values.src_ip, add.values.src_dip, add.values.dest_port], ['lan', '192.168.1.0/24', '!192.168.1.1', '3129']);

  // A half set up router (the redirect without the line) is left alone until a repair is asked for.
  const stale = { ...base, redirects: [{ section: 'flab_squid_http', enabled: true, src_ip: '192.168.1.0/24', dest_port: '3129' }] };
  const idle = draftFrom(stale);
  assert.equal(isDirty(stale, idle), false);
  assert.ok(findings(stale, CONF, 3128).some(f => f.key === 'halfset'));
  assert.ok(!findings(stale, on, 3128).some(f => f.key === 'halfset'), 'unsaved edits are not a mismatch');
  idle.repair = true;
  assert.deepEqual(plan(stale, idle), [{ op: 'delete', config: 'firewall', section: 'flab_squid_http' }]);
});
