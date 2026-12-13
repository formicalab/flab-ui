import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCron, formatCrontab, parseCrontab, validateCronSchedule } from '../../www/js/pages/settings/cron-model.js';

test('cron schedule validation accepts valid 5-field and @special expressions and rejects bad bounds', () => {
  assert.equal(validateCronSchedule('*/5 * * * *'), null);
  assert.equal(validateCronSchedule('30 0 * * *'), null);
  assert.equal(validateCronSchedule('0 3 * * 0'), null);
  assert.equal(validateCronSchedule('@reboot'), null);
  assert.notEqual(validateCronSchedule('60 * * * *'), null);
  assert.notEqual(validateCronSchedule('* 24 * * *'), null);
  assert.notEqual(validateCronSchedule('* * * *'), null);
  assert.notEqual(validateCronSchedule('@never'), null);
});

test('describeCron renders readable summaries', () => {
  assert.equal(describeCron('*/5 * * * *'), 'Every 5 minutes');
  assert.equal(describeCron('30 0 * * *'), 'Daily at 00:30');
  assert.equal(describeCron('0 3 * * 0'), 'At 03:00, every Sunday');
  assert.equal(describeCron('0 3 8-14 * *'), 'At 03:00, on days 8–14 of every month');
  assert.equal(describeCron('0 3 * * 1-5'), 'At 03:00, on Mon–Fri');
  assert.match(describeCron('0 3 8-14 * 2'), /OR Tue \(cron ORs day & weekday\)/);
  assert.equal(describeCron('@reboot'), 'At every router boot');
});

test('parseCrontab and formatCrontab preserve comments and disabled jobs round-trip', () => {
  const sample = [
    '# system jobs',
    '30 0 * * * /usr/bin/apk update',
    '#flab-disabled# */5 * * * * /bin/sh /etc/nut/notify-status',
    '',
  ].join('\n');
  const entries = parseCrontab(sample);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, 'comment');
  assert.equal(entries[1].enabled, true);
  assert.equal(entries[2].enabled, false);
  assert.equal(entries[2].schedule, '*/5 * * * *');
  assert.equal(formatCrontab(entries), sample);
});
