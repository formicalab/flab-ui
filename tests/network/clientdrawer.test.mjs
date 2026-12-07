import assert from 'node:assert/strict';
import test from 'node:test';
import { isRandomizedMac } from '../../www/js/core/clientdrawer.js';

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
