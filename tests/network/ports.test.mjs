import assert from 'node:assert/strict';
import test from 'node:test';
import { acknowledge, errorsOf, newErrors, newFlaps, record } from '../../www/js/pages/network/util.js';

test('a bad frame counts as one error, although the kernel also lists it as a CRC error', () => {
  assert.equal(errorsOf({ stats: { rx_errors: 3, rx_crc_errors: 3, tx_errors: 1 } }), 4);
  assert.equal(errorsOf({ stats: { rx_errors: 0, rx_crc_errors: 2 } }), 2);
});

test('an acknowledged port counts link changes and new errors again from there', () => {
  const poll = (flaps, errors) => {
    const port = { name: 'lan3', carrier_changes: flaps, stats: { rx_errors: errors } };
    record({ ports: [port], bridges: [], vlans: [] });
    return port;
  };
  poll(1, 0);
  const flapped = poll(5, 2);
  assert.deepEqual([newFlaps(flapped), newErrors(flapped)], [4, 2]);
  acknowledge(flapped);
  assert.deepEqual([newFlaps(flapped), newErrors(flapped)], [0, 0]);
  const again = poll(7, 2);
  assert.deepEqual([newFlaps(again), newErrors(again)], [2, 0]);
});
