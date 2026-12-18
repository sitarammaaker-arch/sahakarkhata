/**
 * Society Setup: the two locks must not confront every society all year (founder 2026-12-18).
 *  - lock / roll-over steps appear only after 31 March; a LOCKED year always shows its status + unlock
 *  - locking asks first; the period lock sits in a closed "Advanced" block
 */
import { readFileSync } from 'node:fs';
import { reportStatus } from '../src/lib/reports/reportStatus.ts';
const s = readFileSync(new URL('../src/pages/SocietySetup.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let fail = 0;
const ok = (name, c) => { console.log(`${c ? '  ok' : 'FAIL'} ${name}`); if (!c) fail++; };

const fy = { financialYear: '2026-27' };
ok('31 March 2027: year not over yet', reportStatus(fy, new Date(2027, 2, 31)).yearEnded === false);
ok('1 April 2027: year over', reportStatus(fy, new Date(2027, 3, 1)).yearEnded === true);

const gate = s.indexOf('{(yearEnded || society.fyLocked) && (');
const roll = s.indexOf('{yearEnded && (\n');
const close = s.indexOf('<YearCloseCard />');
const adv = s.indexOf('data-testid="setup-advanced"');
ok('page uses reportStatus for the date', s.includes('const { yearEnded, fyEnd } = reportStatus(society);'));
ok('lock card shows after year end OR while locked', gate > 0 && s.indexOf('onClick={handleLockFY}') > gate && s.indexOf('onClick={handleLockFY}') < roll);
ok('unlock lives in that same card, so a locked society always sees it', s.indexOf('onClick={handleRequestUnlock}') > gate && s.indexOf('onClick={handleApproveUnlock}') < roll);
ok('roll-over only after year end, still needs the lock', roll > 0 && s.indexOf('onClick={() => setRolloverOpen(true)}') > roll && s.indexOf('onClick={() => setRolloverOpen(true)}') < close && s.includes('disabled={!society.fyLocked}'));
ok('locking asks first', /const handleLockFY = async \(\) => \{[\s\S]{0,300}?if \(!\(await confirmAction\(/.test(s) && s.indexOf('await confirmAction', s.indexOf('const handleLockFY')) < s.indexOf('closeFinancialYear({', s.indexOf('const handleLockFY')));
ok('period lock is inside the closed Advanced block', adv > 0 && /<details className="[^"]*" data-testid="setup-advanced">/.test(s) && s.indexOf('onClick={handleSetPeriodLock}') > adv && s.indexOf('onClick={handleClearPeriodLock}') < s.indexOf('</details>', adv));
ok('an effective period lock is named on the closed line', s.indexOf('{periodLockEffective && (') > adv && s.indexOf('{periodLockEffective && (') < s.indexOf('</summary>', adv));

if (fail) { console.error(`${fail} failed`); process.exit(1); }
console.log('year-end locks UI: all passed');
