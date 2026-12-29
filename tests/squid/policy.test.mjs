import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, makeRequest, parseConf } from '../../www/js/pages/squid/rules.js';
import {
  addProtection, addValues, blockedSites, cleanDomain, customRules, findings, lanNetworks, networkState, protections, removeValues,
  setBlockedSites, setCacheMem, setNetwork, setPortList,
} from '../../www/js/pages/squid/policy.js';

const CONF = `acl localnet src 192.168.1.0/24
acl SSL_ports port 443
acl Safe_ports port 80
acl Safe_ports port 443
acl Safe_ports port 1025-65535
acl CONNECT method CONNECT
# Deny requests to unsafe ports.
http_access deny !Safe_ports
http_access deny CONNECT !SSL_ports
http_access allow localhost manager
http_access deny manager
http_access deny to_localhost
http_access deny to_linklocal
# Allow only the primary LAN and the router itself.
http_access allow localnet
http_access allow localhost
http_access deny all
access_log none
`;

const judge = (conf, client, url) => evaluate(parseConf(conf), makeRequest(client, url)).action;
const LAN = ['192.168.1.0/24', 'fd00:1::/64'];

test('a network switch adds and removes its IPv4 and IPv6 subnets together', () => {
  assert.equal(networkState(CONF, LAN).state, 'partial');
  const on = setNetwork(CONF, LAN, true);
  assert.equal(networkState(on, LAN).state, 'on');
  assert.equal(judge(on, 'fd00:1::9', 'http://example.com/'), 'allow');
  const off = setNetwork(on, LAN, false);
  assert.equal(networkState(off, LAN).state, 'off');
  assert.ok(!off.includes('http_access allow localnet'), 'no rule names an ACL that is gone');
  assert.equal(judge(off, '192.168.1.9', 'http://example.com/'), 'deny');
  assert.equal(networkState(setNetwork(off, LAN, true), LAN).state, 'on');
  assert.equal(networkState(CONF.replace('192.168.1.0/24', '192.168.0.0/16'), LAN.slice(0, 1)).state, 'wider');
  assert.equal(removeValues(addValues(CONF, ['10.8.0.0/24']), v => v === '10.8.0.0/24'), CONF);
});

test('blocked sites are written before the allow rules and leave no trace when emptied', () => {
  const one = setBlockedSites(CONF, ['example.com']);
  assert.deepEqual(blockedSites(one), ['example.com']);
  assert.equal(judge(one, '192.168.1.9', 'https://www.example.com/'), 'deny');
  assert.equal(judge(one, '192.168.1.9', 'https://example.org/'), 'allow');
  assert.deepEqual(blockedSites(setBlockedSites(one, ['a.example.com', 'example.com', 'b.net'])), ['example.com', 'b.net']);
  assert.equal(setBlockedSites(one, []), CONF);
  assert.equal(cleanDomain('https://WWW.Example.com:8443/x?y'), 'www.example.com');
  assert.equal(cleanDomain('not a domain'), null);
});

test('protections are judged by behaviour and each missing one can be added', () => {
  assert.ok(protections(CONF).every(p => p.ok));
  let bare = 'acl localnet src 192.168.1.0/24\nhttp_access allow localnet\nhttp_access allow all\n';
  assert.ok(protections(bare).every(p => p.ok === false));
  for (const { key } of protections(bare)) bare = addProtection(bare, key);
  assert.ok(protections(bare).every(p => p.ok), bare);
  assert.equal(judge(bare, '127.0.0.1', 'http://127.0.0.1/squid-internal-mgr/info'), 'allow', 'the page can still read its statistics');
  assert.equal(judge(bare, '192.168.1.9', 'http://example.com/'), 'allow');
});

test('a network is judged by all the rules, whatever the ACL is called', () => {
  const guests = ['192.168.100.0/24'];
  const named = CONF.replace('http_access deny all', 'acl guests src 192.168.100.0/24\nhttp_access allow guests\nhttp_access deny all');
  assert.equal(networkState(named, guests).state, 'other');
  const listed = CONF.replace('http_access deny all', 'acl guests src 192.168.100.0/24\nacl work dstdomain .example.org\nhttp_access allow guests work\nhttp_access deny all');
  assert.equal(networkState(listed, guests).state, 'limited');
  assert.equal(networkState(CONF.replace('allow localnet', 'allow all'), guests).state, 'other');
  assert.equal(networkState(setBlockedSites(CONF, ['example.com']), LAN.slice(0, 1)).state, 'on');
});

test('a port added to a list does not read as a missing protection', () => {
  const ok = conf => Object.fromEntries(protections(conf).map(p => [p.key, p.ok]));
  assert.equal(ok(setPortList(CONF, 'SSL_ports', ['443', '8443'])).connect, true);
  assert.equal(ok(setPortList(CONF, 'Safe_ports', ['80', '443', '25'])).ports, true);
  assert.equal(ok(CONF.replace('http_access deny CONNECT !SSL_ports\n', '')).connect, false);
});

test('custom rules, ports and cache memory', () => {
  assert.deepEqual(customRules(parseConf(CONF)), []);
  assert.deepEqual(customRules(parseConf(`http_access deny bad\n${CONF}`)).map(r => r.text), ['bad']);
  assert.ok(setPortList(CONF, 'Safe_ports', ['80']).includes('acl SSL_ports port 443\nacl Safe_ports port 80\nacl CONNECT'));
  assert.equal(setCacheMem(setCacheMem(CONF, '64'), ''), CONF);
});

test('networks and findings: the WAN is left out, a network allowed over IPv4 only is flagged', () => {
  const data = {
    squid_conf: CONF,
    zones: [{ name: 'lan' }, { name: 'wan', masq: true }],
    networks: [
      { zone: 'lan', iface: 'lan', address: '192.168.1.1', prefix: 24, ula: ['fd00:1::1'] },
      { zone: 'wan', iface: 'wan', address: '203.0.113.2', prefix: 32, ula: [] },
    ],
  };
  assert.deepEqual(lanNetworks(data).map(n => [n.iface, n.subnets]), [['lan', LAN]]);
  assert.deepEqual(findings(data, CONF, 3128).map(f => f.key), ['ipv6']);
  assert.deepEqual(findings(data, setNetwork(CONF, LAN, true), 3128), []);
});
