/**
 * Advances set against later bills (अग्रिम समायोजन, migration 210). PURE.
 *
 * An adjustment row says "this much of THAT advance voucher pays THIS bill". It is not a voucher and has no ledger
 * effect. Rather than teach every reader about a second source, withAdvancesApplied() folds the rows into the vouchers'
 * billAllocations — the applied part of an 'advance' becomes 'against' that bill — so every existing figure (bill
 * balance, unallocated advance, ageing, late charge, the status printed on the bill) stays ONE formula (RULE 2).
 *
 * The server does the same sums in migration 210 (_advance_left, _bill_owed, _trim_bill_advances): what a bill owes is
 * its total less returns set off and money applied directly; adjustments fill the rest, oldest first. Change together.
 */
import { allocBillId, allocMethod } from '@/lib/billUtils';
import { isCountedVoucher } from '@/lib/countedVoucher';
import type { BillAdvanceAdjustment, BillAllocation, Purchase, Sale, Voucher } from '@/types';

export type BillSide = 'sale' | 'purchase';
export const ADVANCE_REFUND_REF = 'advance-refund';
export const ADVANCE_REF: Record<BillSide, 'bill-receipt' | 'bill-payment'> = { sale: 'bill-receipt', purchase: 'bill-payment' };

const paise = (n: unknown) => Math.round((Number(n) || 0) * 100);
const isAdvance = (a: BillAllocation) => allocMethod(a) === 'advance' || allocMethod(a) === 'on-account';
const counts = (v: Voucher) => isCountedVoucher(v) && !v.reversedBy;

export interface AdvanceInputs {
  vouchers: Voucher[];
  adjustments: readonly BillAdvanceAdjustment[];
  sales: readonly Sale[];
  purchases: readonly Purchase[];
  /** billId → returns set off in the party's account (billUtils.getSaleReturnedMap / getPurchaseReturnedMap). */
  saleReturned: Record<string, number>;
  purchaseReturned: Record<string, number>;
}

/** The refund vouchers that hold money of an advance: live, and not rejected. One waiting for approval holds it too. */
function refundsBySource(vouchers: readonly Voucher[]): Map<string, { paise: number; vouchers: Voucher[] }> {
  const map = new Map<string, { paise: number; vouchers: Voucher[] }>();
  for (const v of vouchers) {
    if (v.refType !== ADVANCE_REFUND_REF || v.isDeleted || v.reversedBy || v.approvalStatus === 'rejected') continue;
    for (const a of v.billAllocations ?? []) {
      if (allocMethod(a) !== 'refund' || !a.sourceVoucherId) continue;
      const e = map.get(a.sourceVoucherId) ?? { paise: 0, vouchers: [] };
      e.paise += paise(a.amount);
      if (!e.vouchers.includes(v)) e.vouchers.push(v);
      map.set(a.sourceVoucherId, e);
    }
  }
  return map;
}

/** The vouchers with adjustments, refunds and reversals folded into billAllocations. Same array when there is nothing to fold. */
export function withAdvancesApplied({ vouchers, adjustments, sales, purchases, saleReturned, purchaseReturned }: AdvanceInputs): Voucher[] {
  const live = adjustments.filter(a => !a.isDeleted);
  const refunds = refundsBySource(vouchers);
  const anyReversed = vouchers.some(v => v.reversedBy && v.billAllocations?.length);
  if (!live.length && !refunds.size && !anyReversed) return vouchers;

  // Money applied directly to each bill.
  const direct = new Map<string, number>();
  if (live.length) {
    for (const v of vouchers) {
      if (!v.billAllocations || !counts(v)) continue;
      for (const a of v.billAllocations) {
        const id = allocMethod(a) === 'against' ? allocBillId(a) : undefined;
        if (id) direct.set(id, (direct.get(id) ?? 0) + paise(a.amount));
      }
    }
  }
  const billIds = new Set(live.map(a => a.billId));
  const room = new Map<string, { left: number; partyId?: string }>();
  for (const s of sales) {
    if (!billIds.has(s.id) || s.isDeleted || s.paymentMode !== 'credit' || s.memberId) continue;
    room.set(`sale:${s.id}`, { partyId: s.customerId, left: paise(s.grandTotal ?? s.netAmount) - paise(saleReturned[s.id]) - (direct.get(s.id) ?? 0) });
  }
  for (const p of purchases) {
    if (!billIds.has(p.id) || p.isDeleted || p.paymentMode !== 'credit') continue;
    room.set(`purchase:${p.id}`, { partyId: p.supplierId, left: paise(p.grandTotal ?? p.netAmount) - paise(purchaseReturned[p.id]) - (direct.get(p.id) ?? 0) });
  }

  const byVoucher = new Map<string, BillAdvanceAdjustment[]>();
  const ordered = [...live].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
  const free = new Map<string, number>();
  for (const v of vouchers) {
    if (counts(v) && v.billAllocations?.some(isAdvance)) {
      free.set(v.id, Math.max(0, v.billAllocations.filter(isAdvance).reduce((s, a) => s + paise(a.amount), 0) - (refunds.get(v.id)?.paise ?? 0)));
    }
  }
  for (const a of ordered) {
    const bill = room.get(`${a.side}:${a.billId}`);
    if (!bill || bill.partyId !== a.partyId) continue;
    const take = Math.min(paise(a.amount), Math.max(0, bill.left), free.get(a.voucherId) ?? 0);
    if (take <= 0) continue;
    bill.left -= take;
    free.set(a.voucherId, (free.get(a.voucherId) ?? 0) - take);
    const list = byVoucher.get(a.voucherId) ?? [];
    list.push({ ...a, amount: take / 100 });
    byVoucher.set(a.voucherId, list);
  }

  return vouchers.map(v => {
    if (!v.billAllocations?.length) return v;
    if (v.reversedBy) return { ...v, billAllocations: undefined };   // money that was reversed settles nothing
    const applied = byVoucher.get(v.id) ?? [];
    let used = applied.reduce((s, a) => s + paise(a.amount), 0) + (refunds.get(v.id)?.paise ?? 0);
    if (!used) return v;
    const rest: BillAllocation[] = [];
    for (const a of v.billAllocations) {
      if (!isAdvance(a)) { rest.push(a); continue; }
      const cut = Math.min(used, paise(a.amount));
      used -= cut;
      if (paise(a.amount) > cut) rest.push({ ...a, amount: (paise(a.amount) - cut) / 100 });
    }
    return { ...v, billAllocations: [...rest, ...applied.map((a): BillAllocation => ({ billId: a.billId, billNo: a.billNo, amount: a.amount, method: 'against' }))] };
  });
}

export interface OpenAdvance { voucher: Voucher; left: number }

/** A party's advance vouchers with money left, oldest first. `vouchers` = the folded list. */
export function getOpenAdvances(vouchers: readonly Voucher[], side: BillSide, partyId: string): OpenAdvance[] {
  return vouchers
    .filter(v => v.refType === ADVANCE_REF[side] && v.refId === partyId && counts(v))
    .map(v => ({ voucher: v, left: (v.billAllocations ?? []).filter(isAdvance).reduce((s, a) => s + paise(a.amount), 0) / 100 }))
    .filter(x => x.left > 0)
    .sort((a, b) => a.voucher.date.localeCompare(b.voucher.date) || String(a.voucher.createdAt).localeCompare(String(b.voucher.createdAt)));
}

/** Take the amounts asked for from the advances, oldest advance first. Null when they do not cover it. */
export function drawFromAdvances<K extends string>(advances: readonly OpenAdvance[], wanted: readonly { key: K; amount: number }[]): { key: K; voucherId: string; amount: number }[] | null {
  const left = advances.map(a => ({ id: a.voucher.id, paise: paise(a.left) }));
  const out: { key: K; voucherId: string; amount: number }[] = [];
  for (const w of wanted) {
    let need = paise(w.amount);
    for (const a of left) {
      if (need <= 0) break;
      const take = Math.min(need, a.paise);
      if (take <= 0) continue;
      a.paise -= take; need -= take;
      out.push({ key: w.key, voucherId: a.id, amount: take / 100 });
    }
    if (need > 0) return null;
  }
  return out;
}

/** The live refund voucher that returned money of this advance, if any: the advance cannot be cancelled under it. */
export function refundOfAdvance(vouchers: readonly Voucher[], voucherId: string): Voucher | null {
  return refundsBySource(vouchers).get(voucherId)?.vouchers[0] ?? null;
}

/** Bill-wise vouchers: their party and amount are tied to bills, so neither is edited in place. */
export function isBillWiseVoucher(v: Pick<Voucher, 'refType' | 'billAllocations'>): boolean {
  return (v.refType === 'bill-receipt' || v.refType === 'bill-payment' || v.refType === ADVANCE_REFUND_REF) && !!v.billAllocations?.length;
}

export interface BillAdvanceOffer { left: number; amount: number; error: 'bill' | 'advance' | null }

/** The advance offered on a new bill: what is available, and how much to use — the suggestion until the user types. */
export function offerAdvance(advances: readonly OpenAdvance[], billTotal: number, text: string | null): BillAdvanceOffer {
  const left = advances.reduce((s, a) => s + paise(a.left), 0);
  const total = Math.max(0, paise(billTotal));
  const amount = text === null ? Math.min(left, total) : Math.max(0, paise(parseFloat(text)));
  return { left: left / 100, amount: amount / 100, error: amount > left ? 'advance' : amount > total ? 'bill' : null };
}
