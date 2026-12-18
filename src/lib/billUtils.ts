import type { Sale, Purchase, Voucher, BillAllocation, BillMethod } from '@/types';
import { isCountedVoucher } from '@/lib/countedVoucher';

/**
 * Bill-wise settlement helpers (Tally-style "Bill-wise Details").
 *
 * A credit sale (paymentMode === 'credit') creates a receivable on the customer; a
 * credit purchase creates a payable on the supplier. A bill-receipt / bill-payment
 * voucher carries `billAllocations` — how much of that money is applied to each bill
 * (method 'against'), or held unallocated (method 'advance' / 'on-account').
 *
 * Every bill's settled amount is DERIVED by summing 'against' allocations across all
 * COUNTED vouchers (not deleted, not pending, not rejected — isCountedVoucher) — ONE source of truth (RULE 2/5): deleting or editing a
 * receipt/payment automatically updates bill balances; no stored field can drift.
 *
 * A return adjusted against the party's account ('credit-adjust') also lowers what the bill still owes, the same
 * amount its voucher takes off the party's ledger. A return refunded in cash or by bank does not: the money went
 * back, and the bill stays owed.
 */

// ── Allocation field accessors (back-compat: legacy receipts used saleId/saleNo) ──
export function allocBillId(a: BillAllocation): string | undefined {
  return a.billId ?? a.saleId;
}
export function allocBillNo(a: BillAllocation): string {
  return a.billNo ?? a.saleNo ?? '';
}
export function allocMethod(a: BillAllocation): BillMethod {
  return a.method ?? 'against';
}

/** billId → total amount settled against that bill ('against' allocations, active vouchers). */
export function getBillSettledMap(vouchers: Voucher[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const v of vouchers) {
    // Pending (awaiting approval) and rejected vouchers never settle a bill (isCountedVoucher).
    if (!isCountedVoucher(v) || !v.billAllocations) continue;
    for (const a of v.billAllocations) {
      if (allocMethod(a) !== 'against') continue;
      const id = allocBillId(a);
      if (!id) continue;
      map[id] = (map[id] || 0) + (a.amount || 0);
    }
  }
  return map;
}
/** Back-compat alias (sales side already imports this name). */
export const getBillReceivedMap = getBillSettledMap;

/** billId → total returned and adjusted against the party's account. Pass rows with billId set from originalSaleId / originalPurchaseId. */
export function getBillReturnedMap(
  returns: readonly { billId?: string; grandTotal?: number; refundMode?: string; isDeleted?: boolean }[],
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const r of returns) {
    if (r.isDeleted || r.refundMode !== 'credit-adjust' || !r.billId) continue;
    map[r.billId] = (map[r.billId] || 0) + (Number(r.grandTotal) || 0);
  }
  return map;
}

export function getSaleReturnedMap(returns: readonly { originalSaleId?: string; grandTotal?: number; refundMode?: string; isDeleted?: boolean }[]): Record<string, number> {
  return getBillReturnedMap(returns.map(r => ({ ...r, billId: r.originalSaleId })));
}

export function getPurchaseReturnedMap(returns: readonly { originalPurchaseId?: string; grandTotal?: number; refundMode?: string; isDeleted?: boolean }[]): Record<string, number> {
  return getBillReturnedMap(returns.map(r => ({ ...r, billId: r.originalPurchaseId })));
}

export interface BillStatus {
  total: number;
  received: number;
  balance: number;
  status: 'paid' | 'partial' | 'unpaid';
}

/** Settlement status given a bill total and how much has been settled. */
export function getBillStatusFor(total: number, settled: number, returned = 0): BillStatus {
  const owed = Math.max(total - Math.max(returned, 0), 0);
  const rec = Math.min(Math.max(settled, 0), owed);
  const balance = +(owed - rec).toFixed(2);
  const status: BillStatus['status'] =
    settled <= 0.01 && returned <= 0.01 ? 'unpaid' : (balance <= 0.01 ? 'paid' : 'partial');
  return { total, received: rec, balance, status };
}

/** Sale-based wrapper (back-compat: SaleRegister + ReceivePayment call getBillStatus(sale, received)). */
export function getBillStatus(sale: Sale, received: number, returned = 0): BillStatus {
  return getBillStatusFor(sale.grandTotal ?? sale.netAmount ?? 0, received, returned);
}

/** One receipt / payment applied to a bill, as printed on it. */
export interface BillPaymentRef {
  voucherNo: string;
  date: string;
  amount: number;
  /** The money came in (or went out) before the bill's own date. */
  isAdvance: boolean;
}

export interface BillPaymentState {
  kind: 'paid-advance' | 'paid' | 'partial' | 'unpaid';
  balance: number;
  /** Returns adjusted against the party's account. */
  returned: number;
  /** Oldest first. */
  payments: BillPaymentRef[];
}

/** billId → the vouchers applied to it. Built once for a list, so a row does not walk every voucher. */
export function getVouchersByBill(vouchers: Voucher[]): Map<string, Voucher[]> {
  const map = new Map<string, Voucher[]>();
  for (const v of vouchers) {
    const ids = new Set((v.billAllocations ?? []).filter(a => allocMethod(a) === 'against').map(allocBillId));
    for (const id of ids) {
      if (!id) continue;
      const list = map.get(id);
      if (list) list.push(v); else map.set(id, [v]);
    }
  }
  return map;
}

/**
 * What a credit bill prints about its payment: the balance is getBillStatusFor's, from the same allocations
 * Bills Outstanding reads (RULE 2), with the vouchers behind it. 'paid-advance' = settled in full, all of it
 * with money dated before the bill.
 */
export function getBillPaymentState(
  bill: { id: string; date: string; total: number },
  vouchers: Voucher[],
  returned = 0,
): BillPaymentState {
  const payments: BillPaymentRef[] = [];
  for (const v of vouchers) {
    if (!isCountedVoucher(v) || !v.billAllocations) continue;
    let amount = 0;
    for (const a of v.billAllocations) {
      if (allocMethod(a) === 'against' && allocBillId(a) === bill.id) amount += a.amount || 0;
    }
    if (amount > 0) payments.push({ voucherNo: v.voucherNo, date: v.date, amount: +amount.toFixed(2), isAdvance: v.date < bill.date });
  }
  payments.sort((a, b) => a.date.localeCompare(b.date));
  const settled = +payments.reduce((s, p) => s + p.amount, 0).toFixed(2);
  const { status, balance } = getBillStatusFor(bill.total, settled, returned);
  const kind: BillPaymentState['kind'] = status === 'paid'
    ? (returned <= 0.01 && payments.length > 0 && payments.every(p => p.isAdvance) ? 'paid-advance' : 'paid')
    : status;
  return { kind, balance, returned: Math.max(returned, 0), payments };
}

export function isCreditBill(sale: Sale): boolean {
  return sale.paymentMode === 'credit';
}
export function isCreditPurchase(p: Purchase): boolean {
  return p.paymentMode === 'credit';
}

/** Open (outstanding) sale bills for a customer — credit sales with balance > 0, oldest first. */
export function getOpenBills(
  sales: Sale[],
  vouchers: Voucher[],
  customerId: string,
  returned: Record<string, number> = {},
): { sale: Sale; balance: number }[] {
  const settled = getBillSettledMap(vouchers);
  return sales
    .filter(s => s.customerId === customerId && isCreditBill(s))
    .map(s => ({ sale: s, balance: getBillStatus(s, settled[s.id] || 0, returned[s.id] || 0).balance }))
    .filter(x => x.balance > 0.01)
    .sort((a, b) => (a.sale.date || '').localeCompare(b.sale.date || ''));
}

/** Open (outstanding) purchase bills for a supplier — credit purchases with balance > 0, oldest first. */
export function getOpenPurchaseBills(
  purchases: Purchase[],
  vouchers: Voucher[],
  supplierId: string,
  returned: Record<string, number> = {},
): { purchase: Purchase; balance: number }[] {
  const settled = getBillSettledMap(vouchers);
  return purchases
    .filter(p => p.supplierId === supplierId && isCreditPurchase(p))
    .map(p => ({ purchase: p, balance: getBillStatusFor(p.grandTotal ?? p.netAmount ?? 0, settled[p.id] || 0, returned[p.id] || 0).balance }))
    .filter(x => x.balance > 0.01)
    .sort((a, b) => (a.purchase.date || '').localeCompare(b.purchase.date || ''));
}

/**
 * Unallocated advance / on-account credit a party holds — sum of 'advance'+'on-account'
 * allocations on active vouchers tagged to that party.
 */
export function getPartyUnallocated(
  vouchers: Voucher[],
  refType: 'bill-receipt' | 'bill-payment',
  partyId: string,
): number {
  let sum = 0;
  for (const v of vouchers) {
    if (!isCountedVoucher(v) || v.refType !== refType || v.refId !== partyId || !v.billAllocations) continue;
    for (const a of v.billAllocations) {
      const m = allocMethod(a);
      if (m === 'advance' || m === 'on-account') sum += a.amount || 0;
    }
  }
  return +sum.toFixed(2);
}

// ── Ageing analysis (Bills Outstanding by age) ──────────────────────────────────
export interface AgeBuckets {
  b0_30: number;
  b31_60: number;
  b61_90: number;
  b90plus: number;
  total: number;
}

/** Age a list of open items (by bill date) into standard buckets as of a given date. */
export function bucketByAge(items: { date: string; balance: number }[], asOf: string): AgeBuckets {
  const b: AgeBuckets = { b0_30: 0, b31_60: 0, b61_90: 0, b90plus: 0, total: 0 };
  const asOfMs = new Date((asOf || '1970-01-01') + 'T00:00:00').getTime();
  for (const it of items) {
    const dms = new Date((it.date || asOf) + 'T00:00:00').getTime();
    const days = Math.floor((asOfMs - dms) / 86400000);
    if (days <= 30) b.b0_30 += it.balance;
    else if (days <= 60) b.b31_60 += it.balance;
    else if (days <= 90) b.b61_90 += it.balance;
    else b.b90plus += it.balance;
    b.total += it.balance;
  }
  return b;
}

/** Days a bill has been outstanding as of a given date (for the ageing report). */
export function ageInDays(billDate: string, asOf: string): number {
  const asOfMs = new Date((asOf || '1970-01-01') + 'T00:00:00').getTime();
  const dms = new Date((billDate || asOf) + 'T00:00:00').getTime();
  return Math.max(0, Math.floor((asOfMs - dms) / 86400000));
}
