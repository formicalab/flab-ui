// Unit test for the temperature helpers of the Overview page (www/js/pages/overview/temperatures.js): sensors
// that give no reading must be left out, never crash the page. Pure functions: no router and no browser.
// Usage: node sensors.test.mjs
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const m = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../www/js/pages/overview/temperatures.js')).href);

let failed = 0;
// Prints PASS/FAIL for one condition (with detail on failure) and counts failures for the exit code.
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };

// Sensors as the flab.sensors plugin reports them; the Qualcomm Wi-Fi drivers of a repeater give no reading while a radio is down.
const sensors = [
  { id: 'hwmon0/temp1', kind: 'hwmon', name: 'ath10k_hwmon', driver: 'ath10k_pci', label: null, temp: null, max: null, crit: null, throttle: null },
  { id: 'hwmon1/temp1', kind: 'hwmon', name: 'ath10k_hwmon', driver: 'ath10k_ahb', label: null, temp: 69, max: null, crit: null, throttle: null },
  { id: 'thermal_zone0', kind: 'zone', name: 'cpu-thermal', temp: 52.5, crit: 105, trips: [] },
];

console.log('== sensors without a reading ==');
check(m.readable(sensors).length === 2 && m.readable(undefined).length === 0 && m.readable([]).length === 0, 'only sensors with a temperature are kept, and a missing list is empty');
check(m.hottest(sensors)?.id === 'hwmon1/temp1', 'the hottest sensor ignores one with no reading', JSON.stringify(m.hottest(sensors)));
check(m.hottest([sensors[0]]) === null && m.hottest([]) === null, 'no readable sensor means no hottest one');
check(m.fmtTemp(null) === '–' && m.fmtTemp(undefined) === '–' && m.fmtTemp(52.5) === '52.5 °C', 'a missing temperature is a dash, a number has one decimal');

console.log('== names and levels ==');
const label = m.sensorLabel(sensors[1]);
check(label.title === 'Wi-Fi radio (Qualcomm)' && label.sub === 'ath10k_ahb · hwmon1', 'a Qualcomm Wi-Fi sensor is named after its driver and hwmon device', JSON.stringify(label));
check(m.sensorLabel({ name: 'mt7915_phy0', id: 'hwmon3/temp1' }).title === 'Wi-Fi radio phy0' && m.sensorLabel(sensors[2]).title === 'CPU (SoC)', 'the known MediaTek and SoC names are kept');
check(m.sensorLevel({ temp: 69 }) === 'good' && m.sensorLevel({ temp: 80 }) === 'fair' && m.sensorLevel({ temp: 91 }) === 'weak' && m.sensorLevel({ temp: 100, crit: 105 }) === 'weak', 'temperature levels: normal, warm, hot, and near the critical limit');

check(m.sensorLevel({ temp: 58, throttling: false, crit: 110 }) === 'good' && m.sensorLevel({ temp: 58, throttling: true }) === 'weak', 'a radio that does not throttle is not hot, one that does is');
console.log('== fans ==');
check(m.sensorLabel({ name: 'mt7996_phy0.2', id: 'hwmon4/temp1' }).title === 'Wi-Fi radio phy0.2', 'a radio of a multi-radio MediaTek chip is named');
check(m.throttling([{ type: 'pwm-fan', fan: true, cur: 2, max: 3 }, { type: 'mt7996_phy0.0', fan: false, cur: 0, max: 99 }]).length === 0, 'a running fan is not throttling');
check(m.throttling([{ type: 'cpufreq-cpu0', fan: false, cur: 1, max: 3 }]).length === 1, 'an active non-fan cooling device is');
check(m.fanState({ rpm: 0, pwm: 0 }).off && !m.fanState({ rpm: 2400, pwm: 150 }).off && m.fanState({ rpm: 2400, pwm: 150 }).percent === 59, 'a fan is off, or has a drive level');
check(m.fanState({ rpm: null, pwm: 255 }).speed === 'speed not reported' && m.fanState({ rpm: 900, pwm: null }).percent === null && m.fanState({ rpm: 900, pwm: null }).speed === '900 rpm', 'a fan without a tachometer or without a PWM control');

console.log(failed ? `\n${failed} check(s) failed` : '\nall sensor checks passed');
process.exit(failed ? 1 : 0);
