// Advances set against later bills (migration 210): the arithmetic (lib/advances), the real providers on the founder's
// example (customer and supplier), and the guarantees of the migration. Run: node scripts/test-advances.mjs
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'adv-')), 'b.cjs');
await build({ stdin: { contents: "export * from '@/lib/advances'; export * from '@/lib/billUtils'; export { billPaymentsMap } from '@/lib/lateFee';", resolveDir: ROOT }, bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', alias: { '@': join(ROOT, 'src') } });
const L = createRequire(import.meta.url)(out);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const eq = (a, b, m) => ok(a === b, `${m} (got ${a}, want ${b})`);

// ── 1. arithmetic ──
const adv = (id, amount, extra = {}) => ({ id, voucherNo: id, date: '2026-12-04', createdAt: '2026-12-04T10:00', refType: 'bill-receipt', refId: 'C', amount, billAllocations: [{ amount, method: 'advance' }], ...extra });
const sale = (id, date, grandTotal, extra = {}) => ({ id, saleNo: id, date, customerId: 'C', paymentMode: 'credit', grandTotal, ...extra });
const adj = (id, voucherId, billId, amount, extra = {}) => ({ id, side: 'sale', partyId: 'C', voucherId, billId, billNo: billId, amount, createdAt: `2026-12-11T10:0${id}`, ...extra });
const fold = (o) => L.withAdvancesApplied({ vouchers: [], adjustments: [], sales: [], purchases: [], saleReturned: {}, purchaseReturned: {}, ...o });
const S1 = sale('S1', '2026-12-08', 26800), S2 = sale('S2', '2026-12-11', 107200);
const R = adv('R', 134000);
const left = (vs) => L.getPartyUnallocated(vs, 'bill-receipt', 'C');
const due = (vs, sales = [S1, S2], ret = {}) => L.getOpenBills(sales, vs, 'C', ret).reduce((s, b) => s + b.balance, 0);

{ const vs = [R]; ok(fold({ vouchers: vs, sales: [S1] }) === vs, 'nothing to fold: the same array'); }
const both = fold({ vouchers: [R], sales: [S1, S2], adjustments: [adj(1, 'R', 'S1', 26800), adj(2, 'R', 'S2', 107200)] });
eq(left(both), 0, 'advance used up'); eq(due(both), 0, 'both bills paid');
eq(both[0].amount, 134000, 'the voucher itself is unchanged'); eq(R.billAllocations.length, 1, 'the stored voucher is not mutated');
for (const s of [S1, S2]) eq(L.getBillPaymentState({ id: s.id, date: s.date, total: s.grandTotal }, both).kind, 'paid-advance', `${s.id} prints "paid in full from advance"`);
eq(L.billPaymentsMap(both).S1[0].date, '2026-12-04', 'no late charge: the money counts from the day it came');
const noS2 = fold({ vouchers: [R], sales: [S1, { ...S2, isDeleted: true }], adjustments: [adj(1, 'R', 'S1', 26800), adj(2, 'R', 'S2', 107200)] });
eq(left(noS2), 107200, 'deleted bill: 1,07,200 is an advance again');
eq(left(fold({ vouchers: [R], sales: [S1], adjustments: [adj(1, 'R', 'S1', 26800), adj(2, 'R', 'S2', 107200)] })), 107200, 'bill missing from the list: same');
eq(left(fold({ vouchers: [R], sales: [{ ...S1, grandTotal: 20000 }], adjustments: [adj(1, 'R', 'S1', 26800)] })), 114000, 'lower bill frees the rest');
eq(left(fold({ vouchers: [R], sales: [S1], saleReturned: { S1: 5000 }, adjustments: [adj(1, 'R', 'S1', 26800)] })), 112200, 'return set off frees the rest');
eq(left(fold({ vouchers: [R], sales: [{ ...S1, paymentMode: 'cash' }], adjustments: [adj(1, 'R', 'S1', 26800)] })), 134000, 'bill turned to cash lets go');
eq(left(fold({ vouchers: [R], sales: [{ ...S1, customerId: 'X' }], adjustments: [adj(1, 'R', 'S1', 26800)] })), 134000, 'bill of another party lets go');
eq(left(fold({ vouchers: [R], sales: [{ ...S1, memberId: 'M' }], adjustments: [adj(1, 'R', 'S1', 26800)] })), 134000, 'member store credit is never paid from a customer advance');
eq(left(fold({ vouchers: [R], sales: [S1], adjustments: [adj(1, 'R', 'S1', 26800, { isDeleted: true })] })), 134000, 'a removed adjustment does not count');
{
  const two = fold({ vouchers: [R], sales: [{ ...S1, grandTotal: 100 }], adjustments: [adj(2, 'R', 'S1', 80), adj(1, 'R', 'S1', 60)] });
  eq(left(two), 133900, 'never more than the bill'); eq(two[0].billAllocations.filter(a => a.method === 'against').map(a => a.amount).join(), '60,40', 'the newest is cut first');
}
for (const bad of [{ isDeleted: true }, { approvalStatus: 'pending' }, { approvalStatus: 'rejected' }, { reversedBy: 'Z' }]) {
  const vs = fold({ vouchers: [adv('R', 134000, bad)], sales: [S1], adjustments: [adj(1, 'R', 'S1', 26800)] });
  eq(due(vs, [S1]), 26800, `${JSON.stringify(bad)}: the bill is open again`); eq(L.getOpenAdvances(vs, 'sale', 'C').length, 0, `${JSON.stringify(bad)}: nothing to use`);
}
eq(due(fold({ vouchers: [{ ...R, reversedBy: 'Z', billAllocations: [{ billId: 'S1', amount: 26800 }] }], sales: [S1] }), [S1]), 26800, 'a reversed receipt no longer pays its bill');
const refund = (extra = {}) => ({ id: 'F', voucherNo: 'PV/9', date: '2026-12-20', refType: 'advance-refund', refId: 'C', amount: 107200, billAllocations: [{ method: 'refund', sourceVoucherId: 'R', amount: 107200 }], ...extra });
const refunded = fold({ vouchers: [R, refund()], sales: [S1], adjustments: [adj(1, 'R', 'S1', 26800)] });
eq(left(refunded), 0, 'applied 26,800 + returned 1,07,200: nothing left'); eq(due(refunded, [S1]), 0, 'the bill stays paid');
eq(left(fold({ vouchers: [R, refund({ approvalStatus: 'pending' })] })), 26800, 'a refund waiting for approval holds its money');
eq(left(fold({ vouchers: [R, refund({ isDeleted: true })] })), 134000, 'a cancelled refund gives it back');
eq(L.refundOfAdvance([R, refund()], 'R')?.voucherNo, 'PV/9', 'the refund that blocks cancelling the advance');
{
  const open = [{ voucher: { id: 'A' }, left: 100.1 }, { voucher: { id: 'B' }, left: 50 }];
  eq(JSON.stringify(L.drawFromAdvances(open, [{ key: 'x', amount: 60.05 }, { key: 'y', amount: 90.05 }])), JSON.stringify([{ key: 'x', voucherId: 'A', amount: 60.05 }, { key: 'y', voucherId: 'A', amount: 40.05 }, { key: 'y', voucherId: 'B', amount: 50 }]), 'oldest advance first, to the paisa');
  eq(L.drawFromAdvances(open, [{ key: 'x', amount: 150.11 }]), null, 'more than the advances: refused');
}

{
  const open = [{ voucher: { id: 'A' }, left: 100000 }, { voucher: { id: 'B' }, left: 34000 }];
  const o = (total, text) => { const r = L.offerAdvance(open, total, text); return `${r.left}/${r.amount}/${r.error}`; };
  eq(o(26800, null), '134000/26800/null', 'new bill: the whole bill is suggested when the advance covers it');
  eq(o(200000, null), '134000/134000/null', 'new bill: the whole advance is suggested when it does not');
  eq(o(26800, '10000'), '134000/10000/null', 'the user may use less'); eq(o(26800, '0'), '134000/0/null', 'or none'); eq(o(26800, ''), '134000/0/null', 'an empty box is none');
  eq(o(26800, '26801'), '134000/26801/bill', 'more than the bill is refused'); eq(o(200000, '134001'), '134000/134001/advance', 'more than the advance is refused');
}

// ── 2. the real providers ──
const { mountDataProvider } = await import('./lib/provider-harness.mjs');
const quiet = [console.error, console.warn]; console.error = () => {}; console.warn = () => {};
const soc = 'SOC-H';
const acc = (id, name, type) => ({ id, name, type, openingBalance: 0, openingBalanceType: 'debit', isGroup: false, society_id: soc });
const seed = {
  accounts: [acc('3301', 'Cash', 'asset'), acc('3302-01', 'Bank', 'asset'), acc('CA', 'Gaushala', 'asset'), acc('SA', 'Feed plant', 'liability')],
  customers: [{ id: 'C', name: 'Gaushala', accountId: 'CA', isActive: true, society_id: soc }],
  suppliers: [{ id: 'S', name: 'Feed plant', accountId: 'SA', isActive: true, society_id: soc }],
  sales: [S1, S2].map(s => ({ ...s, customerName: 'Gaushala', items: [], netAmount: s.grandTotal, society_id: soc })),
  purchases: [['P1', '2026-12-08', 24705], ['P2', '2026-12-11', 98820]].map(([id, date, t]) => ({ id, purchaseNo: id, date, supplierId: 'S', supplierName: 'Feed plant', items: [], paymentMode: 'credit', grandTotal: t, netAmount: t, society_id: soc })),
  vouchers: [
    { ...R, type: 'receipt', debitAccountId: '3302-01', creditAccountId: 'CA', society_id: soc, lines: [{ id: '1', accountId: '3302-01', type: 'Dr', amount: 134000 }, { id: '2', accountId: 'CA', type: 'Cr', amount: 134000 }] },
    { ...adv('P', 123525), type: 'payment', date: '2026-12-05', refType: 'bill-payment', refId: 'S', debitAccountId: 'SA', creditAccountId: '3302-01', society_id: soc, lines: [{ id: '1', accountId: 'SA', type: 'Dr', amount: 123525 }, { id: '2', accountId: '3302-01', type: 'Cr', amount: 123525 }] },
  ],
};
{
  const h = await mountDataProvider({ seed, domains: true });
  const c = () => h.domain('consumer');
  let rows = [];
  const server = (q) => {
    if (q.table === 'rpc:apply_bill_advance') { rows = [...rows, ...q.payload.p_rows.map((r, i) => ({ ...r, partyId: r.side === 'sale' ? 'C' : 'S', billNo: r.billId, createdAt: `2026-12-11T10:0${rows.length + i}` }))]; return { data: rows, error: null }; }
    if (q.table === 'rpc:remove_bill_advance') { rows = rows.filter(r => r.id !== q.payload.p_id); return { data: rows, error: null }; }
    return undefined;
  };
  const tb = () => JSON.stringify(h.ctx().getTrialBalance());
  const before = tb(); const nVouchers = h.ctx().vouchers.length;

  h.respond((q) => q.table === 'rpc:apply_bill_advance' ? { data: null, error: { message: 'post_voucher:advance_exceeds_balance' } } : undefined);
  let r; await h.act(async () => { r = await c().applyAdvance({ side: 'sale', partyId: 'C', bills: [{ billId: 'S1', amount: 26800 }] }); }); await h.settle();
  eq(r, false, 'server refuses: not applied'); eq(c().advanceAdjustments.length, 0, 'server refuses: the screen holds nothing (RULE 1)');
  ok(h.destructive().length === 1 && (h.destructive()[0].duration ?? 0) >= 10000, 'server refuses: one red message, 10 seconds or more');

  h.respond(server); h.calls.length = 0;
  await h.act(async () => { r = await c().applyAdvance({ side: 'sale', partyId: 'C', bills: [{ billId: 'S1', amount: 26800 }, { billId: 'S2', amount: 107200 }] }); }); await h.settle();
  eq(r, true, 'customer advance applied');
  await h.act(async () => { r = await c().applyAdvance({ side: 'purchase', partyId: 'S', bills: [{ billId: 'P1', amount: 24705 }, { billId: 'P2', amount: 98820 }] }); }); await h.settle();
  eq(r, true, 'supplier advance applied');
  eq(L.getOpenBills(h.ctx().sales, c().billVouchers, 'C').length + L.getOpenPurchaseBills(h.ctx().purchases, c().billVouchers, 'S').length, 0, 'all four bills are settled');
  eq(L.getPartyUnallocated(c().billVouchers, 'bill-receipt', 'C') + L.getPartyUnallocated(c().billVouchers, 'bill-payment', 'S'), 0, 'no advance left on either side');
  eq(tb(), before, 'trial balance is unchanged'); eq(h.ctx().vouchers.length, nVouchers, 'no new voucher'); eq(h.writes('vouchers').length, 0, 'nothing written to vouchers');

  h.calls.length = 0;
  await h.act(async () => { r = await c().applyAdvance({ side: 'sale', partyId: 'C', bills: [{ billId: 'S1', amount: 1 }] }); }); await h.settle();
  eq(r, false, 'no advance left: refused'); eq(h.calls.filter(q => q.table === 'rpc:apply_bill_advance').length, 0, 'refused before the server is asked');

  await h.act(async () => { await c().removeAdvanceAdjustment(rows.find(x => x.billId === 'S2').id, 'test'); }); await h.settle();
  eq(L.getPartyUnallocated(c().billVouchers, 'bill-receipt', 'C'), 107200, 'removed: an advance again');

  ok(!h.ctx().updateVoucher('R', { amount: 100 }), 'a bill-wise receipt: amount cannot be edited');
  ok(!h.ctx().updateVoucher('R', { creditAccountId: 'SA' }), 'a bill-wise receipt: party cannot be edited');

  let v; await h.act(async () => { v = c().refundAdvance({ side: 'sale', partyId: 'C', amount: 107201, date: '2026-12-18', mode: 'bank', bankAccountId: '3302-01' }); }); await h.settle();
  eq(v, null, 'cannot return more than is left');
  await h.act(async () => { v = c().refundAdvance({ side: 'sale', partyId: 'C', amount: 107200, date: '2026-12-18', mode: 'bank', bankAccountId: '3302-01' }); }); await h.settle();
  ok(v?.id, 'refund recorded');
  if (v) {
    eq([v.type, v.debitAccountId, v.creditAccountId, v.amount].join(), 'payment,CA,3302-01,107200', 'to a customer: Dr customer, Cr bank');
    eq(L.getPartyUnallocated(c().billVouchers, 'bill-receipt', 'C'), 0, 'returned money is no longer an advance');
    ok(!h.ctx().cancelVoucher('R', 'test', 'T'), 'the advance cannot be cancelled while its refund stands');
  }
}
{
  // A bill made with its advance: the bill first, then the adjustment — never the other way, and never on a refusal.
  const h = await mountDataProvider({ domains: true, seed: { ...seed, sales: [], purchases: [],
    accounts: [...seed.accounts, acc('4105', 'Feed sales', 'income'), acc('5114', 'Feed purchase', 'expense')],
    stock_items: [{ id: 'I', name: 'Pellet', unit: 'BAG', openingStock: 500, currentStock: 500, purchaseRate: 1350, saleRate: 1340, isActive: true, salesAccountId: '4105', purchaseAccountId: '5114', society_id: soc }] } });
  const item = (qty, rate) => ({ itemId: 'I', itemName: 'Pellet', unit: 'BAG', qty, rate, amount: qty * rate });
  const bill = (extra) => ({ date: '2026-12-08', discount: 0, cgstPct: 0, sgstPct: 0, igstPct: 0, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, taxAmount: 0, paymentMode: 'credit', narration: '', createdBy: 'T', ...extra });
  const cases = [
    ['addSale', () => bill({ customerId: 'C', customerName: 'Gaushala', items: [item(20, 1340)], totalAmount: 26800, netAmount: 26800, grandTotal: 26800 })],
    ['addPurchase', () => bill({ supplierId: 'S', supplierName: 'Feed plant', items: [item(20, 1350)], totalAmount: 27000, discount: 2295, netAmount: 24705, grandTotal: 24705, tdsPct: 0, tdsAmount: 0 })],
  ];
  for (const [fn, data] of cases) {
    let saved = [], doc;
    h.respond((q) => q.table === 'rpc:post_stock_document' ? { data: null, error: { message: 'post_voucher:period_locked' } } : undefined);
    await h.act(async () => { doc = h.ctx()[fn](data(), { onSaved: (x) => saved.push(x) }); }); await h.settle();
    ok(doc.id && h.calls.some(q => q.table === 'rpc:post_stock_document'), `${fn}: the bill was sent`);
    eq(saved.length, 0, `${fn}: refused by the server, so the advance is not touched`);
    h.respond((q) => q.table === 'rpc:post_stock_document' ? { data: { docNo: 'X/77', events: [] }, error: null } : undefined);
    await h.act(async () => { doc = h.ctx()[fn](data(), { onSaved: (x) => saved.push(x) }); eq(saved.length, 0, `${fn}: not before the server answers`); }); await h.settle();
    eq(JSON.stringify(saved), JSON.stringify([{ id: doc.id, docNo: 'X/77' }]), `${fn}: told once, with the official number`);
  }
}
[console.error, console.warn] = quiet;

// ── 3. the migration and the wiring ──
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const sql = read('supabase/migrations/210_bill_advance_adjustments.sql');
ok(/revoke all on public\.bill_advance_adjustments from public, anon, authenticated;\s*grant select on/.test(sql), 'a login can only read the table');
ok(/for update/.test(sql.slice(sql.indexOf('function public.apply_bill_advance'))), 'apply locks before it adds up');
ok(/restore_tables \(table_name\) values \('bill_advance_adjustments'\)/.test(sql) && /app_migrations \(version, name\) values \('210'/.test(sql), 'restorable and registered');
const msgs = read('src/lib/ledger/postVoucherMessages.ts');
for (const code of new Set([...sql.matchAll(/post_voucher:(\w+)/g)].map(m => m[1]))) ok((msgs.match(new RegExp(`^  ${code}:`, 'gm')) ?? []).length === 2, `refusal ${code} has a Hindi and an English message`);
for (const f of ['src/pages/SaleRegister.tsx', 'src/pages/PurchaseRegister.tsx', 'src/pages/SaleManagement.tsx', 'src/pages/PurchaseManagement.tsx', 'src/pages/BillsOutstanding.tsx', 'src/components/BillWiseSettlement.tsx']) {
  const t = read(f);
  ok(/billVouchers/.test(t) && !/vouchers[^}]*\} = useData\(\)/.test(t), `${f}: balances come from billVouchers, never the raw vouchers`);
}

for (const [f, fn] of [['src/pages/SaleManagement.tsx', 'addSale'], ['src/pages/PurchaseManagement.tsx', 'addPurchase']]) {
  ok(new RegExp(`${fn}\\(payload, fromAdvance > 0 \\? \\{\\s*onSaved: async`).test(read(f)), `${f}: the advance is applied only from onSaved`);
}
ok(/if \(advanceLeft > 0 && allocations\.length > 0 && !\(await confirmAction\(/.test(read('src/components/BillWiseSettlement.tsx')), 'new money against a bill asks first when an advance is waiting');

console.log(`advances: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
