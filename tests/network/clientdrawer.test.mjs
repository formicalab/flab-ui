import assert from 'node:assert/strict';
import test from 'node:test';
import { findLeases, isRandomizedMac } from '../../www/js/core/clientdrawer.js';

test('isRandomizedMac detects locally administered (Wi-Fi privacy) MACs and rejects global OUIs', () => {
  assert.equal(isRandomizedMac('02:11:22:33:44:55'), true);
  assert.equal(isRandomizedMac('da:a1:19:00:00:01'), true);
  assert.equal(isRandomizedMac('06:00:00:00:00:00'), true);
  assert.equal(isRandomizedMac('2c:91:ab:d4:65:56'), false);
  assert.equal(isRandomizedMac('00:11:22:33:44:55'), false);
  assert.equal(isRandomizedMac(null), false);
  assert.equal(isRandomizedMac(''), false);
  assert.equal(isRandomizedMac('not-a-mac'), false);
});

test('findLeases handles both current interface-keyed and legacy device-keyed odhcpd replies', () => {
  const ipSet = new Set(['192.168.1.10', '2001:db8::10']);
  const v4New = { interface: { lan: { device: 'br-lan', leases: [{ mac: 'aa:bb:cc:dd:ee:ff', address: '192.168.1.10', hostname: 'host1' }] }, lan100: { device: 'br-lan.100', leases: [] } } };
  const v6New = { interface: { lan: { device: 'br-lan', leases: [{ duid: '0001', 'ipv6-addr': [{ address: '2001:db8::10' }] }] } } };
  const cur = findLeases(v4New, v6New, 'aa:bb:cc:dd:ee:ff', ipSet);
  assert.equal(cur.res4.length, 1);
  assert.equal(cur.res4[0].iface, 'lan');
  assert.equal(cur.res6.length, 1);
  assert.equal(cur.res6[0].iface, 'lan');

  const v4Old = { device: { 'br-lan': { leases: [{ mac: 'aa:bb:cc:dd:ee:ff', address: '192.168.1.10', hostname: 'host1' }] } } };
  const v6Old = { device: { 'br-lan': { leases: [{ duid: '0001', 'ipv6-addr': [{ address: '2001:db8::10' }] }] } } };
  const legacy = findLeases(v4Old, v6Old, 'aa:bb:cc:dd:ee:ff', ipSet);
  assert.equal(legacy.res4.length, 1);
  assert.equal(legacy.res4[0].iface, 'br-lan');
  assert.equal(legacy.res6.length, 1);
  assert.equal(legacy.res6[0].iface, 'br-lan');
});
