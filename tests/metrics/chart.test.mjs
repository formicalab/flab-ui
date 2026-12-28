import assert from 'node:assert/strict';
import test from 'node:test';
import { fmtMetricValue } from '../../www/js/pages/metrics/chart.js';

test('fmtMetricValue formats collectd units cleanly and handles nulls', () => {
  assert.equal(fmtMetricValue(null, '%'), '–');
  assert.equal(fmtMetricValue(Number.NaN, 'V'), '–');
  assert.equal(fmtMetricValue(42.56, '%'), '42.6%');
  assert.equal(fmtMetricValue(53.24, 'C'), '53.2 °C');
  assert.equal(fmtMetricValue(2399.6, 'rpm'), '2400 rpm');
  assert.equal(fmtMetricValue(228.4, 'V'), '228.4 V');
  assert.equal(fmtMetricValue(50.0, 'Hz'), '50.0 Hz');
  assert.equal(fmtMetricValue(-58.2, 'dBm'), '-58 dBm');
  assert.equal(fmtMetricValue(3600, 's'), '1h 0m');
  assert.equal(fmtMetricValue(1048576, 'bytes'), '1.0 MiB');
  assert.equal(fmtMetricValue(3.4, 'clients'), '3');
  assert.equal(fmtMetricValue(0.456, ''), '0.46');
});
