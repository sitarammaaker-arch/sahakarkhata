// "Today" is the user's date, not UTC's. Between 00:00 and 05:30 in India, new Date().toISOString() is still yesterday:
// found 2026-12-19 00:16, when Bills Outstanding and the bill forms offered 18-12. Also here: the last day of a month
// (a salary accrual was dated one day early, all day) and dates in a bank statement (05/12/2026 was read as 11 May).
// Run: node scripts/test-local-today.mjs
process.env.TZ = 'Asia/Kolkata';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const D = await import(pathToFileURL(join(ROOT, 'src/lib/dateUtils.ts')).href);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const eq = (a, b, m) => ok(a === b, `${m} (got ${a}, want ${b})`);

// ── today, at the moments it used to be wrong ──
const RealDate = Date;
const at = (iso, fn) => {
  const t = RealDate.parse(iso);
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(t); } static now() { return t; } };
  try { return fn(); } finally { globalThis.Date = RealDate; }
};
eq(at('2026-12-19T00:16:00+05:30', () => new Date().toISOString().slice(0, 10)), '2026-12-18', 'the old way really was a day behind at 00:16');
eq(at('2026-12-19T00:16:00+05:30', D.todayStr), '2026-12-19', '00:16 on the 19th is the 19th');
eq(at('2027-04-01T00:05:00+05:30', D.todayStr), '2027-04-01', 'the first minutes of the new financial year are in the new year');
eq(at('2026-12-19T05:29:00+05:30', D.todayStr), '2026-12-19', '05:29');
eq(at('2026-12-19T23:59:00+05:30', D.todayStr), '2026-12-19', '23:59');

// ── month end ──
for (const [m, want] of [['2026-09', '2026-09-30'], ['2027-02', '2027-02-28'], ['2028-02', '2028-02-29'], ['2026-12', '2026-12-31'], ['2027-03', '2027-03-31']]) eq(D.monthEndStr(m), want, `last day of ${m}`);

// ── dates in a bank statement ──
for (const [raw, want] of [
  ['05/12/2026', '2026-12-05'], ['25/12/2026', '2026-12-25'], ['05-12-2026', '2026-12-05'], ['5.12.26', '2026-12-05'], ['2026-12-05', '2026-12-05'], ['2026-12-05T10:00:00', '2026-12-05'],
  ['05 Dec 2026', '2026-12-05'], ['05-Dec-26', '2026-12-05'], ['5 December 2026', '2026-12-05'], ['05/12/2026 14:20', '2026-12-05'], [' 05/12/2026 ', '2026-12-05'],
  [new Date(2026, 11, 5), '2026-12-05'], [new Date(new Date(2026, 11, 5).getTime() - 10_000), '2026-12-05'],
  ['12/25/2026', null], ['31/02/2026', null], ['Total', null], ['', null], [null, null], [undefined, null], ['05 Foo 2026', null], [new Date('x'), null],
]) eq(D.parseIndianDate(raw), want, `bank date ${JSON.stringify(raw)}`);

// ── nobody goes back to the old way ──
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p); } };
walk(join(ROOT, 'src')); walk(join(ROOT, 'supabase/functions'));
const rel = (p) => relative(ROOT, p).replace(/\\/g, '/');
const OLD = /new Date\(\)\s*\.toISOString\(\)\s*\.(split\(['"]T['"]\)|(slice|substring|substr)\(0, ?(10|7|4)\))/;
// The default as-of date for looking up PUBLIC rules; nothing is posted. The caller can send its own asOf.
const ALLOWED = new Set(['supabase/functions/ai-ask/index.ts']);
const bad = files.filter((f) => !ALLOWED.has(rel(f)) && OLD.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map(rel);
ok(bad.length === 0, `"today" comes from todayStr() (lib/dateUtils), never from toISOString(): ${bad.join(', ') || 'none'}`);
const local = files.filter((f) => /new Date\([^()]*(\([^()]*\)[^()]*)*,[^;]*?\)\.toISOString\(\)\.(split|slice)/.test(readFileSync(f, 'utf8').replace(/Date\.UTC\([^)]*\)/g, 'UTC'))).map(rel);
ok(local.length === 0, `no local date (year, month, day) is turned into a string through toISOString(): ${local.join(', ') || 'none'}`);
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
ok(/\? monthEndStr\(base\.month\)/.test(read('src/contexts/DataContext.tsx')), 'a salary accrual is dated the last day of its month');
ok(/parseIndianDate\(dateRaw\)/.test(read('src/pages/BankReconciliation.tsx')) && /unread > 0/.test(read('src/pages/BankReconciliation.tsx')), 'bank import reads day first and reports lines it could not read');
for (const p of ['SaleManagement', 'PurchaseManagement', 'BankReconciliation']) ok(/const TODAY = todayStr;/.test(read(`src/pages/${p}.tsx`)), `${p}: today is read when the form opens, not once when the app loads`);

console.log(`local today: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
