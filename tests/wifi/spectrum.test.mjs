import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanestChannels } from '../../www/js/pages/radios/spectrum.js';

test('cleanestChannels picks least-crowded non-overlapping 2.4 GHz channels (1, 6, 11)', () => {
  const radio2g = {
    band: '2g',
    channels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(ch => ({ channel: ch, freq: 2407 + ch * 5, disabled: false, dfs: false })),
  };
  const neighbors = [
    { center_freq: 2412, freq: 2412, width: 20, signal: -45 },
    { center_freq: 2437, freq: 2437, width: 40, signal: -55 },
  ];
  const best = cleanestChannels(radio2g, neighbors);
  assert.equal(best[0].channel, 11);
  assert.ok(best[0].score < best[1].score);
});

test('cleanestChannels prefers non-DFS channels on 5 GHz when tied and returns [] when empty', () => {
  const radio5g = {
    band: '5g',
    channels: [
      { channel: 36, freq: 5180, disabled: false, dfs: false },
      { channel: 52, freq: 5260, disabled: false, dfs: true },
      { channel: 149, freq: 5745, disabled: false, dfs: false },
    ],
  };
  const neighbors = [{ center_freq: 5180, freq: 5180, width: 80, signal: -60 }];
  const best = cleanestChannels(radio5g, neighbors);
  assert.equal(best[0].channel, 149);
  assert.deepEqual(cleanestChannels(radio5g, []), []);
  assert.deepEqual(cleanestChannels({ band: '5g', channels: [] }, neighbors), []);
});
