// 213 — the undo of an unfinished deposit, on the real DataProvider, signed in as an ACCOUNTANT (the role whose plain
// DELETE the cloud answered with "0 rows, no error"). Also: transport deletes and clearing PAN / Aadhaar, same defect.
// Run: node scripts/test-deposit-undo-flow.mjs   (uses provider-harness: run alone)
import { mountDataProvider } from './lib/provider-harness.mjs';
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; process.stderr.write(`  ✗ ${msg}\n`); } };
const qlog = console.log; console.error = () => {}; console.info = () => {}; console.warn = () => {};
const S = 'SOC-H';
const h = await mountDataProvider({
  domains: true,
  user: { id: 'u2', name: 'Lekhakar', email: 'acc@harness.test', role: 'accountant', societyId: S },
  seed: {
    society_settings: [{ id: S, society_id: S, name: 'H', societyType: 'credit', financialYear: '2026-27', financialYearStart: '2026-04-01' }],
    members: [{ id: 'm1', memberId: 'M001', name: 'Ram', status: 'active', approvalStatus: 'approved', joinDate: '2024-04-10', shareCapital: 0, society_id: S }],
    member_identity: [{ society_id: S, member_id: 'm1', pan: 'ABCDE1234F', aadhaar: '123456789012' }],
    accounts: [
      { id: '3301', name: 'Cash in Hand', type: 'asset', openingBalance: 0, openingBalanceType: 'debit', society_id: S },
      { id: '2107', name: 'Savings Deposits', nameHi: 'बचत जमा', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', society_id: S },
    ],
    deposit_accounts: [{ id: 'd1', accountNo: 'SB/26/0001', memberId: 'm1', depositType: 'SB', openDate: '2026-04-01', balance: 1000, status: 'active', createdAt: '2026-04-01', society_id: S }],
    transport_vehicles: [{ id: 'v1', regNo: 'HR01', society_id: S }],
    transport_trips: [{ id: 't1', tripNo: 'TR/1', date: '2026-06-10', vehicleId: 'v1', voucherId: 'x', society_id: S }],
  },
});
const c = () => h.ctx();
const run = async (fn) => { await h.act(async () => { fn(); }); await h.settle(60); };
const at = (t, op) => h.calls.findIndex((q) => q.table === t && (!op || q.op === op));
const posted = { data: { status: 'posted', id: 'x', voucherNo: 'RV/1' }, error: null };
const deposit = () => run(() => c().postDepositTransaction('d1', 'deposit', 500, 'cash', '2026-06-10'));
ok(c().depositAccounts.length === 1, 'mounted with one deposit account');

// 1. the balance does not save → voucher withdrawn FIRST, then the line goes through the server
h.reset(); h.respond((q) => q.table === 'rpc:post_voucher' ? posted : q.table === 'deposit_accounts' && q.op === 'update' && q.payload.balance === 1500 ? { data: null, error: { message: 'boom' } } : undefined);
await deposit();
ok(at('deposit_transactions', 'upsert') >= 0, `the line was sent (toasts: ${JSON.stringify(h.toasts.map((t) => t.title))})`);
ok(at('rpc:withdraw_voucher') >= 0 && at('rpc:undo_deposit_line') > at('rpc:withdraw_voucher'), 'balance refused: the voucher is withdrawn, and only then the passbook line is removed on the server');
ok(h.calls.filter((q) => q.table === 'deposit_transactions' && q.op === 'delete').length === 0, 'no plain delete is sent');
ok(c().depositAccounts[0].balance === 1000 && c().depositTransactions.length === 0, 'the screen is back to before');

// 2. the voucher cannot be withdrawn → the line must stay with it
h.reset(); h.respond((q) => q.table === 'rpc:post_voucher' ? posted : q.table === 'rpc:withdraw_voucher' ? { data: null, error: { message: 'post_voucher:withdraw_not_allowed' } } : q.table === 'deposit_accounts' && q.op === 'update' && q.payload.balance === 1500 ? { data: null, error: { message: 'boom' } } : undefined);
await deposit();
ok(at('rpc:withdraw_voucher') >= 0 && at('rpc:undo_deposit_line') < 0, 'voucher still stands: its passbook line is left alone');

// 3. the server refuses the voucher → nothing to withdraw, the line is removed
h.reset(); h.respond((q) => q.table === 'rpc:post_voucher' ? { data: null, error: { message: 'post_voucher:period_locked' } } : undefined);
await deposit();
ok(at('rpc:undo_deposit_line') >= 0 && at('rpc:withdraw_voucher') < 0, 'voucher refused by the server: the line is removed');

// 4. the server cannot remove the line → the clerk is told
h.reset(); h.respond((q) => q.table === 'rpc:post_voucher' ? { data: null, error: { message: 'post_voucher:period_locked' } } : q.table === 'rpc:undo_deposit_line' ? { data: null, error: { message: 'nope' } } : undefined);
await deposit();
ok(h.destructive().some((t) => /पासबुक की पंक्ति नहीं हटी/.test(t.title)), 'a line that could not be removed is said out loud');

// 5. a good deposit: no undo at all
h.reset(); h.respond((q) => q.table === 'rpc:post_voucher' ? posted : undefined);
await deposit();
ok(c().depositAccounts[0].balance === 1500 && at('rpc:undo_deposit_line') < 0 && h.destructive().length === 0, 'a normal deposit is untouched by all this');

// 6. transport: refused up front, the row stays
const T = () => h.domain('transport');
for (const [name, fn, list, table] of [['trip', 'deleteTrip', 'trips', 'transport_trips'], ['vehicle', 'deleteVehicle', 'vehicles', 'transport_vehicles']]) {
  h.reset(); const before = T()[list].length;
  await run(() => T()[fn](name === 'trip' ? 't1' : 'v1'));
  ok(h.writes(table).length === 0 && T()[list].length === before && h.destructive().length === 1, `an accountant's ${name} delete: refused with a message, nothing sent (had ${before}, red ${h.destructive().length})`);
}

// 7. PAN + Aadhaar cleared → the fields are blanked, the row is not deleted
h.reset();
await run(() => c().updateMember('m1', { pan: '', aadhaar: '' }));
const id = h.writes('member_identity');
ok(id.length === 1 && id[0].op === 'update' && id[0].payload.pan === null && id[0].payload.aadhaar === null, `cleared PAN / Aadhaar are sent as an update (got ${id.map((q) => q.op)})`);

qlog(`deposit undo flow (213): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
