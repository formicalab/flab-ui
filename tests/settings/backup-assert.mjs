// Checks the output of backup-harness.uc (a JSON object keyed by archive id) against the expectations of backup-cases.mjs.
// Usage: node backup-assert.mjs <output.json>
import fs from 'node:fs';
import { ARCHIVES } from './backup-cases.mjs';

const results = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let failed = 0;
const check = (cond, msg, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  -> ' + extra}`); if (!cond) failed++; };
const j = JSON.stringify;

for (const { id, expect } of ARCHIVES) {
  const { inspect, restore } = results[id] ?? {};
  if (expect.ok) {
    check(inspect?.ok === true && j(inspect.sensitive) === j(expect.sensitive) && Array.isArray(inspect.files) && restore === undefined,
      `${id}: accepted, and the review names ${expect.sensitive.length} sensitive files`, j(inspect)?.slice(0, 400));
  } else {
    check(inspect?.ok === false && expect.error.test(inspect.error ?? '') && restore?.ok === false && restore.error === inspect.error && restore.reboot === undefined,
      `${id}: refused by the inspection and by the restore (${expect.error})`, j(results[id])?.slice(0, 400));
  }
}
const sensitive = results['sensitive-all']?.inspect;
check(sensitive?.files?.includes('./etc/./shadow') && sensitive.files.includes('etc/rc.d/'), 'the listing keeps the names as the archive spells them', j(sensitive?.files));
check(Object.keys(results).length === ARCHIVES.length, `${ARCHIVES.length} archives were run`, Object.keys(results).length);
console.log(failed ? `\n${failed} FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
