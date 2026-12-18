/**
 * ConsumerDataContext — Consumer Cooperative store domain state ONLY.
 *
 * Does NOT fork the accounting / voucher / sales / inventory engines — those stay in
 * DataContext (the single SSOT); the Retail Counter posts through the core `addSale`.
 * This bounded seam owns the FIRST consumer-specific state: effective-dated TIER PRICING
 * (member / wholesale / promo overrides on top of the base retail `StockItem.saleRate`).
 *
 * The seam is introduced now (C2) because pricing is real consumer state with its own CRUD
 * and resolver — not before (C1 POS reused the core entirely, so an empty context would have
 * been scaffolding). Persistence mirrors the Dairy/Marketing pattern: optimistic local +
 * localStorage + Supabase upsert with RULE-1 visible rollback and a RULE-6 FY-lock guard.
 *
 * C2 exposes the 'member' tier in the UI; 'wholesale'/'promo' are schema-ready for later slices.
 */
import { tr } from '@/lib/uiLang';
import type { LooseRow } from '@/lib/dbRow';
import { voucherRefusedToast, inFlightToast } from '@/lib/voucherRefused';
import { useLatest } from '@/hooks/useLatest';
import { useInFlight } from '@/hooks/useInFlight';
import { resolveDiscountReceivedAccountId } from '@/lib/invoiceAdjustments';
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { findVoucherOwner, figureAfterCancel, type OwnerGroup } from '@/lib/voucherOwnership';
import { refuseIfWriteBlocked } from '@/lib/connectivity/writeBlock';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase';
import { fetchAllPaged } from '@/lib/supabasePaging';
import { ADVANCE_REFUND_REF, drawFromAdvances, getOpenAdvances, refundOfAdvance, withAdvancesApplied, type BillSide } from '@/lib/advances';
import { getPurchaseReturnedMap, getSaleReturnedMap } from '@/lib/billUtils';
import { postVoucherErrorCode, postVoucherMessage } from '@/lib/ledger/postVoucherMessages';
import { unlessEmpty } from '@/lib/emptyTables';
import { applyLoadsTogether } from '@/lib/batchedLoads';
import { resolveJurisdiction } from '@/lib/jurisdiction';
import { reportError } from '@/lib/errorReporting';
import * as storage from '@/lib/storage';
import { resolveItemPrice } from '@/lib/consumer/pricing';
import { resolveMemberReceivableAccountId, resolvePatronageDistributionAccountId, resolveRebatePayableAccountId, resolveDividendDistributionAccountId, resolveDividendPayableAccountId, resolveSalesReturnAccountId, SALES_RETURN_SUBTYPE } from '@/lib/consumer/accounts';
import { memberOutstanding, memberAgeing, type Ageing, type RecoveryRow } from '@/lib/consumer/credit';
import { computePatronageLines, computeDividendLines, patronageTotal, patronageLegs } from '@/lib/consumer/patronage';
import { poTotal, buildGrnInvoice } from '@/lib/consumer/purchaseOrder';
import { threeWayMatch, hasBlockingVariance, blockingReasons, type MatchReason } from '@/lib/consumer/threeWayMatch';

// ECR-21 Phase 3 — short Hindi labels for a variance-hold toast.
const VARIANCE_LABEL: Record<MatchReason, string> = {
  'short-delivery': 'कम डिलीवरी', 'over-delivery': 'ज़्यादा डिलीवरी', 'over-billed-qty': 'ज़्यादा बिल (मात्रा)',
  'under-billed-qty': 'कम बिल (मात्रा)', 'price-variance': 'दर अंतर', 'unbilled': 'बिल नहीं', 'extra-invoice-line': 'अतिरिक्त बिल पंक्ति',
};
const VARIANCE_LABEL_EN: Record<MatchReason, string> = {
  'short-delivery': 'short delivery', 'over-delivery': 'over-delivery', 'over-billed-qty': 'over-billed (quantity)',
  'under-billed-qty': 'under-billed (quantity)', 'price-variance': 'rate difference', 'unbilled': 'not billed', 'extra-invoice-line': 'extra bill line',
};
import { getBankAccountIds, defaultBankAccountId } from '@/lib/storage';
import { salesReturnCreditAccountId } from '@/lib/consumer/salesReturnAccount';
import { usesCombinedGst, voucherRcmAccountId } from '@/lib/accounting/gstLedgers';
import { isUniqueViolation, nextDocSeq, MAX_RENUMBER_RETRIES } from '@/lib/dbRetry';
import type { BillAdvanceAdjustment, ConsumerPrice, ConsumerPriceTier, Voucher, PatronageRun, PurchaseOrder, PurchaseOrderItem, Purchase, SalesReturn, SalesReturnItem, SalesReturnRefund, PurchaseReturn, PurchaseReturnItem, PurchaseReturnRefund } from '@/types';

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const CASH_ACCOUNT = '3301';   // Cash in Hand (CMS chart)
const RECOVERY_REF = 'consumer.member.recovery';

interface ConsumerDataContextValue {
  consumerReady: boolean;
  guardFYLocked: () => boolean;

  // Effective-dated tier price overrides (C2). Retail = StockItem.saleRate (base).
  consumerPrices: ConsumerPrice[];
  addConsumerPrice: (data: { itemId: string; tier: ConsumerPriceTier; price: number; effectiveFrom: string }) => ConsumerPrice;
  deleteConsumerPrice: (id: string) => void;
  /** Unit price for an item at a tier on a date (default today). Falls back to saleRate. */
  resolvePrice: (item: { id: string; saleRate: number }, tier: string, date?: string) => number;

  // Member store credit (C3). Single "Member Purchase Receivable" control (auto-created);
  // per-member outstanding is DERIVED from credit sales − recoveries.
  memberReceivableAccountId: string | null;
  memberRecoveries: Voucher[];
  /** Record a recovery receipt against a member's store credit: Dr Cash|Bank / Cr receivable. */
  recordMemberRecovery: (data: { memberId: string; memberName: string; amount: number; mode: 'cash' | 'bank'; bankAccountId?: string; date: string; note?: string }) => Voucher | null;
  deleteMemberRecovery: (voucherId: string) => void;
  /** Outstanding store credit for a member (Σ credit sales − Σ recoveries, ≥ 0). */
  getMemberOutstanding: (memberId: string) => number;
  /** FIFO ageing of a member's unpaid credit (default asOf today). */
  getMemberAgeing: (memberId: string, asOf?: string) => Ageing;
  /** Set a member's store-credit limit (0 = no cap). Wraps core updateMember. */
  setMemberCreditLimit: (memberId: string, limit: number) => void;

  // Patronage rebate (C4) — year-end member rebate on purchases, resolution-gated.
  patronageRuns: PatronageRun[];
  /** Preview + create a draft run: rebate = ratePct% of each active member's purchases in [from,to]. */
  createPatronageRun: (args: { from: string; to: string; ratePct: number; fyLabel?: string }) => PatronageRun | null;
  /** Preview + create a draft DIVIDEND run: ratePct% of each active member's paid-up share capital. */
  createDividendRun: (args: { ratePct: number; fyLabel?: string }) => PatronageRun | null;
  /** Approve (resolution no. mandatory) → posts Dr patronage-distribution / Cr member-rebate-payable. */
  approvePatronageRun: (args: { runId: string; resolutionNo: string; resolutionDate?: string }) => PatronageRun | null;
  /** Pay out an approved run: Dr rebate-payable / Cr Cash|Bank (clamped to outstanding). */
  recordPatronagePayment: (args: { runId: string; amount: number; mode: 'cash' | 'bank'; bankAccountId?: string; date: string }) => Voucher | null;
  deletePatronageRun: (runId: string) => void;

  // Purchase Order + GRN (approval-driven procurement). PO/GRN are tracking docs; goods
  // receipt creates the actual Purchase (invoice) via the shared addPurchase engine.
  purchaseOrders: PurchaseOrder[];
  createPurchaseOrder: (data: { supplierId?: string; supplierName: string; supplierPhone?: string; date: string; expectedDate?: string; items: PurchaseOrderItem[]; notes?: string }) => PurchaseOrder | null;
  approvePurchaseOrder: (id: string, data: { resolutionNo?: string }) => PurchaseOrder | null;
  /** Goods receipt (GRN): create the Purchase invoice for received qty, mark PO received. */
  receivePurchaseOrder: (id: string, data: { receivedQty?: Record<string, number>; billedRate?: Record<string, number>; gstPct?: number; interState?: boolean; varianceApproved?: boolean; varianceReason?: string; paymentMode: 'cash' | 'bank' | 'credit'; bankAccountId?: string; date: string }) => Purchase | null;
  cancelPurchaseOrder: (id: string) => void;
  deletePurchaseOrder: (id: string) => void;

  // Sales Return (Feature 1) — reverse a posted sale; goods back in stock, income reduced,
  // GST output reversed, refund by cash/bank or adjusted against member/customer credit.
  salesReturns: SalesReturn[];
  addSalesReturn: (data: { originalSaleId: string; items: SalesReturnItem[]; refundMode: SalesReturnRefund; bankAccountId?: string; date: string }) => SalesReturn | null;
  updateSalesReturn: (id: string, data: { originalSaleId: string; items: SalesReturnItem[]; refundMode: SalesReturnRefund; bankAccountId?: string; date: string }) => SalesReturn | null;
  deleteSalesReturn: (id: string) => void;

  purchaseReturns: PurchaseReturn[];
  addPurchaseReturn: (data: { originalPurchaseId: string; items: PurchaseReturnItem[]; refundMode: PurchaseReturnRefund; bankAccountId?: string; date: string }) => PurchaseReturn | null;
  updatePurchaseReturn: (id: string, data: { originalPurchaseId: string; items: PurchaseReturnItem[]; refundMode: PurchaseReturnRefund; bankAccountId?: string; date: string }) => PurchaseReturn | null;
  deletePurchaseReturn: (id: string) => void;

  // Advances set against later bills (migration 210) — customers and suppliers.
  advanceAdjustments: BillAdvanceAdjustment[];
  /** The vouchers with applied / returned advances folded in. EVERY bill balance and advance figure reads this, not `vouchers`. */
  billVouchers: Voucher[];
  /** Set a party's advances against its bills, oldest advance first. Nothing changes on screen until the server has agreed. */
  applyAdvance: (data: { side: BillSide; partyId: string; bills: { billId: string; amount: number }[]; failTitle?: string }) => Promise<boolean>;
  removeAdvanceAdjustment: (id: string, reason: string) => Promise<boolean>;
  /** Advance money returned: to a customer (payment), or by a supplier (receipt). Posts a real voucher. */
  refundAdvance: (data: { side: BillSide; partyId: string; amount: number; date: string; mode: 'cash' | 'bank'; bankAccountId?: string; narration?: string }) => Voucher | null;
}

const ConsumerDataContext = createContext<ConsumerDataContextValue | null>(null);

export function ConsumerProvider({ children }: { children: ReactNode }) {
  const { society, accounts, addAccount, vouchers, sales, members, addVoucher, cancelVoucher, updateMember, addPurchase, deletePurchase, addStockMovement, purchases, suppliers, customers, stockItems, registerVoucherOwner, registerVoucherCancelFollower, gstLegs, knownEmptyTables } = useData();
  const { user } = useAuth();
  const { toast } = useToast();
  const societyId = user?.societyId || 'SOC001';
  // T-01: stamp BOTH tenancy keys (society_id + jurisdiction) — the value comes from the SSOT
  // resolver so a domain row carries the same jurisdiction the main context writes (anti-IRR-4).
  const withSoc = <T extends object>(d: T): LooseRow => ({ ...d, society_id: societyId, jurisdiction: resolveJurisdiction(society?.state) });

  const societyRef = useRef(society);
  societyRef.current = society;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  // X-1: a voucher refused late → the domain record is not made either (rows are written only in onSaved).
  const voucherRefused = (title: string) => voucherRefusedToast(toastRef.current, title);
  const inFlight = useInFlight(() => inFlightToast(toastRef.current));

  const guardFYLocked = useCallback((): boolean => {
    if (refuseIfWriteBlocked(toastRef.current)) return true; // F1: online-only entry (shared rule)
    if (societyRef.current?.fyLocked) {
      toastRef.current({
        title: 'FY Locked',
        description: tr('Cannot modify data while the Financial Year is audit-locked. (वित्तीय वर्ष लॉक है)', 'Cannot modify data while the Financial Year is audit-locked. (FY is locked)'),
        variant: 'destructive',
      });
      return true;
    }
    return false;
  }, []);

  // ── Price list (localStorage seed → Supabase load on session) ─────────────────
  const [consumerPrices, setPricesState] = useState<ConsumerPrice[]>(() => storage.getConsumerPrices());


  const addConsumerPrice = useCallback((data: { itemId: string; tier: ConsumerPriceTier; price: number; effectiveFrom: string }): ConsumerPrice => {
    const now = new Date().toISOString();
    const rec: ConsumerPrice = { id: crypto.randomUUID(), itemId: data.itemId, tier: data.tier, price: data.price, effectiveFrom: data.effectiveFrom, createdAt: now, updatedAt: now };
    if (guardFYLocked()) return { ...rec, id: '', createdAt: '', updatedAt: '' };
    setPricesState(prev => { const u = [...prev, rec]; storage.setConsumerPrices(u); return u; });
    supabase.from('consumer_price_lists').upsert(withSoc(rec)).then(({ error }) => {
      if (error) {
        console.error('Consumer price save error:', error.message); reportError('consumer-save', error.message);
        setPricesState(prev => { const r = prev.filter(x => x.id !== rec.id); storage.setConsumerPrices(r); return r; });
        toastRef.current({ title: tr('मूल्य सेव नहीं हुआ', 'Price not saved'), description: tr(`क्लाउड में सेव नहीं हुआ — ${error.message}. Refresh करने पर कुछ ग़लत नहीं होगा। (पहली बार: supabase-tables.sql का consumer_price_lists block चलाएँ।)`, `Not saved to the cloud — ${error.message}. Refresh will not leave anything wrong. (First time: run the consumer_price_lists block of supabase-tables.sql.)`), variant: 'destructive', duration: 12000 });
      }
    });
    return rec;
  }, [societyId]);

  const deleteConsumerPrice = useCallback((id: string) => {
    if (guardFYLocked()) return;
    const before = consumerPrices.find(p => p.id === id);
    if (!before) return;
    setPricesState(prev => { const r = prev.filter(x => x.id !== id); storage.setConsumerPrices(r); return r; });
    supabase.from('consumer_price_lists').delete().eq('id', id).eq('society_id', societyId).then(({ error }) => {
      if (error) {
        setPricesState(prev => { const u = [...prev, before]; storage.setConsumerPrices(u); return u; });
        toastRef.current({ title: tr('मूल्य हटा नहीं', 'Price not deleted'), description: tr(`क्लाउड से हटाना नहीं हुआ — ${error.message}. Refresh करने पर वापस दिखेगा।`, `Not deleted from the cloud — ${error.message}. It will show again on Refresh.`), variant: 'destructive', duration: 12000 });
      }
    });
  }, [consumerPrices, societyId]);

  const resolvePrice = useCallback(
    (item: { id: string; saleRate: number }, tier: string, date?: string) =>
      resolveItemPrice(item, tier, consumerPrices, date || new Date().toISOString().slice(0, 10)),
    [consumerPrices],
  );

  // C3 domain ledgers (member receivable, patronage/dividend distribution + payable, sales return)
  // are NOT created here. The old load-time seeder wrote duplicate accounts (RM-05); they are now
  // provisioned only by an explicit admin action — Ledger Hygiene → "डोमेन खाते बनाएँ"
  // (useDomainAccountProvisioning). Posting paths below refuse with a toast while one is missing.

  const memberReceivableAccountId = resolveMemberReceivableAccountId(accounts);

  // ── Sales Returns (Feature 1) — state + load ────────────────────────────────
  const [salesReturns, setSalesReturnsState] = useState<SalesReturn[]>(() => storage.getSalesReturns());
  const activeReturns = salesReturns.filter(r => !r.isDeleted);

  const [purchaseReturns, setPurchaseReturnsState] = useState<PurchaseReturn[]>(() => storage.getPurchaseReturns());

  const [advanceAdjustments, setAdvanceAdjustments] = useState<BillAdvanceAdjustment[]>([]);
  const billVouchers = useMemo(() => withAdvancesApplied({
    vouchers, adjustments: advanceAdjustments, sales, purchases,
    saleReturned: getSaleReturnedMap(salesReturns), purchaseReturned: getPurchaseReturnedMap(purchaseReturns),
  }), [vouchers, advanceAdjustments, sales, purchases, salesReturns, purchaseReturns]);

  const memberRecoveries = vouchers.filter(v => v.refType === RECOVERY_REF);
  const recoveryRows: RecoveryRow[] = memberRecoveries.map(v => ({ memberId: v.memberId, amount: v.amount, isDeleted: v.isDeleted }));

  const getMemberOutstanding = useCallback(
    (memberId: string) => memberOutstanding(sales, recoveryRows, memberId, activeReturns),
    [sales, recoveryRows, activeReturns],
  );
  const getMemberAgeing = useCallback(
    (memberId: string, asOf?: string) => memberAgeing(sales, recoveryRows, memberId, asOf || new Date().toISOString().slice(0, 10), activeReturns),
    [sales, recoveryRows, activeReturns],
  );

  const recordMemberRecovery = useCallback((data: { memberId: string; memberName: string; amount: number; mode: 'cash' | 'bank'; bankAccountId?: string; date: string; note?: string }): Voucher | null => {
    if (guardFYLocked()) return null;
    if (!(data.amount > 0)) { toastRef.current({ title: tr('मान्य राशि दर्ज करें', 'Enter a valid amount'), variant: 'destructive' }); return null; }
    if (!memberReceivableAccountId) { toastRef.current({ title: tr('सदस्य प्राप्य खाता नहीं मिला', 'Member receivable account not found'), description: tr('Member receivable account missing — Ledger Hygiene पेज पर "डोमेन खाते बनाएँ" चलाएँ (admin).', 'Member receivable account missing — run "Create domain accounts" on the Ledger Hygiene page (admin).'), variant: 'destructive' }); return null; }
    const debit = data.mode === 'cash' ? CASH_ACCOUNT : (data.bankAccountId || defaultBankAccountId(accounts));
    return addVoucher({
      type: 'receipt',
      date: data.date,
      debitAccountId: debit,
      creditAccountId: memberReceivableAccountId,
      amount: data.amount,
      memberId: data.memberId,
      narration: data.note?.trim() || `सदस्य उधार वसूली — ${data.memberName}`,
      createdBy: user?.name ?? 'Counter',
      refType: RECOVERY_REF,
      refId: data.memberId,
    }, {
      // X-1: the recovery IS its voucher (no row of its own); say so plainly when the server refuses it.
      onFailed: () => voucherRefused(tr('उधार वसूली दर्ज नहीं हुई', 'Credit recovery not recorded')),
    });
  }, [memberReceivableAccountId, accounts, addVoucher, user]);

  const deleteMemberRecovery = useCallback((voucherId: string) => {
    if (guardFYLocked()) return;
    cancelVoucher(voucherId, 'Member recovery reversed', user?.name ?? 'Counter', { viaParent: true });
  }, [cancelVoucher, user]);

  const setMemberCreditLimit = useCallback((memberId: string, limit: number) => {
    updateMember(memberId, { creditLimit: Math.max(0, limit) });
  }, [updateMember]);

  // ── C4: patronage rebate runs (draft → approve → pay), mirrors Dairy distribution ──
  const [patronageRuns, setPatronageRunsState] = useState<PatronageRun[]>(() => storage.getConsumerPatronageRuns());
  const patronageRunsLatest = useLatest(patronageRuns);   // X-1: onSaved updates start from the CURRENT run

  const commitPatronageRun = useCallback((next: PatronageRun, revertTo: PatronageRun | null, onFail?: () => void) => {
    setPatronageRunsState(prev => { const u = prev.some(r => r.id === next.id) ? prev.map(r => r.id === next.id ? next : r) : [...prev, next]; storage.setConsumerPatronageRuns(u); return u; });
    supabase.from('consumer_patronage_runs').upsert(withSoc(next)).then(({ error }) => {
      if (error) {
        console.error('Patronage save error:', error.message); reportError('consumer-save', error.message);
        setPatronageRunsState(prev => { const u = revertTo ? prev.map(r => r.id === next.id ? revertTo : r) : prev.filter(r => r.id !== next.id); storage.setConsumerPatronageRuns(u); return u; });
        onFail?.();
        toastRef.current({ title: tr('रिबेट रन सेव नहीं हुआ', 'Rebate run not saved'), description: tr(`क्लाउड में सेव नहीं हुआ — ${error.message}. Refresh par purana data. (पहली बार: consumer_patronage_runs block चलाएँ।)`, `Not saved to the cloud — ${error.message}. On Refresh, the old data will come back. (First time: run the consumer_patronage_runs block.)`), variant: 'destructive', duration: 12000 });
      }
    });
  }, [societyId]);

  const createPatronageRun = useCallback((args: { from: string; to: string; ratePct: number; fyLabel?: string }): PatronageRun | null => {
    if (guardFYLocked()) return null;
    if (!(args.ratePct > 0)) { toastRef.current({ title: tr('दर ज़रूरी', 'Rate is required'), description: tr('धनात्मक रिबेट % डालें।', 'Enter a positive rebate %.'), variant: 'destructive' }); return null; }
    const lines = computePatronageLines(sales, members, { from: args.from, to: args.to, ratePct: args.ratePct }, activeReturns);
    if (lines.length === 0) { toastRef.current({ title: tr('कोई राशि नहीं', 'No amount'), description: tr('इस अवधि में किसी सक्रिय सदस्य की खरीद नहीं।', 'No active member made purchases in this period.'), variant: 'destructive' }); return null; }
    const total = patronageTotal(lines);
    const run: PatronageRun = { id: crypto.randomUUID(), kind: 'patronage', from: args.from, to: args.to, ratePct: args.ratePct, fyLabel: args.fyLabel, resolutionNo: '', lines, total, status: 'draft', amountPaid: 0, createdAt: new Date().toISOString() };
    commitPatronageRun(run, null);
    toastRef.current({ title: tr('रिबेट रन बनाया (draft)', 'Rebate run created (draft)'), description: tr(`${lines.length} सदस्य · कुल ₹${total.toLocaleString('en-IN')}`, `${lines.length} members · total ₹${total.toLocaleString('en-IN')}`) });
    return run;
  }, [sales, members, activeReturns, guardFYLocked, commitPatronageRun]);

  const createDividendRun = useCallback((args: { ratePct: number; fyLabel?: string }): PatronageRun | null => {
    if (guardFYLocked()) return null;
    if (!(args.ratePct > 0)) { toastRef.current({ title: tr('दर ज़रूरी', 'Rate is required'), description: tr('धनात्मक लाभांश % डालें।', 'Enter a positive dividend %.'), variant: 'destructive' }); return null; }
    const lines = computeDividendLines(members, args.ratePct);
    if (lines.length === 0) { toastRef.current({ title: tr('कोई राशि नहीं', 'No amount'), description: tr('किसी सक्रिय सदस्य की शेयर पूंजी नहीं।', 'No active member has share capital.'), variant: 'destructive' }); return null; }
    const total = patronageTotal(lines);
    const run: PatronageRun = { id: crypto.randomUUID(), kind: 'dividend', from: '', to: '', ratePct: args.ratePct, fyLabel: args.fyLabel, resolutionNo: '', lines, total, status: 'draft', amountPaid: 0, createdAt: new Date().toISOString() };
    commitPatronageRun(run, null);
    toastRef.current({ title: tr('लाभांश रन बनाया (draft)', 'Dividend run created (draft)'), description: tr(`${lines.length} सदस्य · कुल ₹${total.toLocaleString('en-IN')}`, `${lines.length} members · total ₹${total.toLocaleString('en-IN')}`) });
    return run;
  }, [members, guardFYLocked, commitPatronageRun]);

  const approvePatronageRun = useCallback((args: { runId: string; resolutionNo: string; resolutionDate?: string }): PatronageRun | null => {
    if (guardFYLocked()) return null;
    const cur = patronageRuns.find(r => r.id === args.runId);
    if (!cur || cur.status !== 'draft') { toastRef.current({ title: tr('पहले से approved', 'Already approved'), variant: 'destructive' }); return null; }
    if (!args.resolutionNo || !args.resolutionNo.trim()) { toastRef.current({ title: tr('प्रस्ताव संख्या आवश्यक', 'Resolution number is required'), description: tr('रिबेट वितरण के लिए सभा/बोर्ड प्रस्ताव संख्या ज़रूरी है।', 'A general body/board resolution number is required for rebate distribution.'), variant: 'destructive', duration: 10000 }); return null; }
    const isDiv = cur.kind === 'dividend';
    const label = isDiv ? 'लाभांश' : 'संरक्षण रिबेट';
    const distAcc = isDiv ? resolveDividendDistributionAccountId(accounts) : resolvePatronageDistributionAccountId(accounts);
    const payAcc = isDiv ? resolveDividendPayableAccountId(accounts) : resolveRebatePayableAccountId(accounts);
    if (!distAcc || !payAcc) { toastRef.current({ title: tr('खाते नहीं मिले', 'Accounts not found'), description: tr('Distribution / payable ledger missing — Ledger Hygiene पेज पर "डोमेन खाते बनाएँ" चलाएँ (admin).', 'Distribution / payable ledger missing — run "Create domain accounts" on the Ledger Hygiene page (admin).'), variant: 'destructive', duration: 12000 }); return null; }
    const legs = patronageLegs(cur.total, distAcc, payAcc);
    if (legs.length === 0) { toastRef.current({ title: tr('पोस्ट नहीं हुआ', 'Not posted'), variant: 'destructive' }); return null; }
    if (!inFlight.begin(`patronage-run:${cur.id}`)) return null;   // X-1: one save at a time for this run
    const voucher = addVoucher({
      type: 'journal', date: args.resolutionDate || new Date().toISOString().slice(0, 10),
      debitAccountId: distAcc, creditAccountId: payAcc, amount: cur.total,
      lines: legs.map(l => ({ id: crypto.randomUUID(), accountId: l.accountId, type: l.type, amount: l.amount })),
      narration: `${label} वितरण — प्रस्ताव ${args.resolutionNo} — कुल ₹${cur.total} (${cur.lines.length} सदस्य)`,
      refType: isDiv ? 'consumer.dividend' : 'consumer.patronage', refId: cur.id,
      createdBy: user?.name || 'admin',
    } as Parameters<typeof addVoucher>[0], {
      // X-1: approved only once the server has the voucher; a late refusal leaves the draft as it was.
      onSaved: (sv) => {
        inFlight.end(`patronage-run:${cur.id}`);
        const now = patronageRunsLatest.current.find(r => r.id === cur.id) ?? cur;
        const next: PatronageRun = { ...now, status: 'approved', resolutionNo: args.resolutionNo.trim(), resolutionDate: args.resolutionDate, voucherId: sv.id, approvedAt: new Date().toISOString(), approvedBy: user?.name || 'admin' };
        commitPatronageRun(next, now, () => cancelVoucher(sv.id, `${label} approval rolled back (cloud save failed)`, user?.name || 'System', { viaParent: true, rollback: true }));
        toastRef.current({ title: `✅ ${label} approved`, description: tr(`प्रस्ताव ${args.resolutionNo} — कुल ₹${cur.total.toLocaleString('en-IN')}`, `Resolution ${args.resolutionNo} — total ₹${cur.total.toLocaleString('en-IN')}`) });
      },
      onFailed: () => { inFlight.end(`patronage-run:${cur.id}`); voucherRefused(tr(`${label} approve नहीं हुआ`, 'Run not approved')); },
    });
    if (!voucher?.id) { inFlight.end(`patronage-run:${cur.id}`); return null; }
    return { ...cur, status: 'approved', resolutionNo: args.resolutionNo.trim(), resolutionDate: args.resolutionDate, voucherId: voucher.id };
  }, [patronageRuns, accounts, addVoucher, cancelVoucher, guardFYLocked, commitPatronageRun, user]);

  const recordPatronagePayment = useCallback((args: { runId: string; amount: number; mode: 'cash' | 'bank'; bankAccountId?: string; date: string }): Voucher | null => {
    if (guardFYLocked()) return null;
    const cur = patronageRuns.find(r => r.id === args.runId);
    if (!cur || cur.status !== 'approved') { toastRef.current({ title: tr('पहले approve करें', 'Approve it first'), variant: 'destructive' }); return null; }
    const outstandingAmt = +(cur.total - cur.amountPaid).toFixed(2);
    const amount = +Math.min(args.amount, outstandingAmt).toFixed(2);
    if (!(amount > 0)) { toastRef.current({ title: tr('कुछ बकाया नहीं', 'Nothing outstanding'), variant: 'destructive' }); return null; }
    const isDiv = cur.kind === 'dividend';
    const payAcc = isDiv ? resolveDividendPayableAccountId(accounts) : resolveRebatePayableAccountId(accounts);
    if (!payAcc) { toastRef.current({ title: tr('देय खाता नहीं मिला', 'Payable account not found'), description: tr('Ledger Hygiene पेज पर "डोमेन खाते बनाएँ" चलाएँ (admin).', 'Run "Create domain accounts" on the Ledger Hygiene page (admin).'), variant: 'destructive', duration: 12000 }); return null; }
    const creditAcc = args.mode === 'bank' ? (args.bankAccountId || defaultBankAccountId(accounts)) : CASH_ACCOUNT;
    if (!inFlight.begin(`patronage-run:${cur.id}`)) return null;   // X-1: one save at a time for this run
    const voucher = addVoucher({
      type: 'payment', date: args.date,
      debitAccountId: payAcc, creditAccountId: creditAcc, amount,
      lines: [{ id: crypto.randomUUID(), accountId: payAcc, type: 'Dr', amount }, { id: crypto.randomUUID(), accountId: creditAcc, type: 'Cr', amount }],
      narration: `${isDiv ? 'लाभांश' : 'संरक्षण रिबेट'} भुगतान — प्रस्ताव ${cur.resolutionNo}`,
      refType: isDiv ? 'consumer.dividend.payment' : 'consumer.patronage.payment', refId: cur.id,
      createdBy: user?.name || 'admin',
    } as Parameters<typeof addVoucher>[0], {
      // X-1: the paid amount moves only once the server has the payment — from the CURRENT row.
      onSaved: (sv) => {
        inFlight.end(`patronage-run:${cur.id}`);
        const now = patronageRunsLatest.current.find(r => r.id === cur.id) ?? cur;
        const next: PatronageRun = { ...now, amountPaid: +(now.amountPaid + amount).toFixed(2) };
        commitPatronageRun(next, now, () => cancelVoucher(sv.id, 'Patronage payment rolled back (cloud save failed)', user?.name || 'System', { viaParent: true, rollback: true }));
        toastRef.current({ title: tr('✅ भुगतान दर्ज', '✅ Payment recorded'), description: `₹${amount.toLocaleString('en-IN')}` });
      },
      onFailed: () => { inFlight.end(`patronage-run:${cur.id}`); voucherRefused(tr('भुगतान दर्ज नहीं हुआ', 'Payment not recorded')); },
    });
    if (!voucher?.id) { inFlight.end(`patronage-run:${cur.id}`); return null; }
    return voucher;
  }, [patronageRuns, accounts, addVoucher, cancelVoucher, guardFYLocked, commitPatronageRun, user]);

  const deletePatronageRun = useCallback((runId: string) => {
    if (guardFYLocked()) return;
    const cur = patronageRuns.find(r => r.id === runId);
    if (!cur) return;
    if (cur.status === 'approved' && cur.amountPaid > 0.005) { toastRef.current({ title: tr('भुगतान मौजूद', 'Payment exists'), description: tr('पहले भुगतान reverse करें, फिर हटाएँ।', 'Reverse the payment first, then delete.'), variant: 'destructive' }); return; }
    // H / RULE 3: never mark the run deleted while its voucher stays live (lock / permission refusal).
    // X-3: the run is marked deleted only once the cloud has CONFIRMED the cancel (not when it was merely started).
    const markDeleted = () => commitPatronageRun({ ...cur, isDeleted: true }, cur);
    if (cur.status === 'approved' && cur.voucherId) cancelVoucher(cur.voucherId, 'Patronage run deleted', user?.name || 'System', { viaParent: true, onCancelled: markDeleted });
    else markDeleted();
  }, [patronageRuns, cancelVoucher, guardFYLocked, commitPatronageRun, user]);

  // ── Purchase Order + GRN (approval-driven procurement) ──────────────────────
  const [purchaseOrders, setPOState] = useState<PurchaseOrder[]>(() => storage.getConsumerPurchaseOrders());
  // H / RULE 3: vouchers these documents carry are cancelled through the document, not alone.
  const ownerGroupsRef = useRef<OwnerGroup[]>([]);
  ownerGroupsRef.current = [{ label: tr('बिक्री वापसी (Sales Return)', 'Sales Return'), docs: salesReturns }, { label: tr('ख़रीद वापसी (Purchase Return)', 'Purchase Return'), docs: purchaseReturns }, { label: tr('संरक्षण लाभांश (Patronage)', 'Patronage dividend'), docs: patronageRuns }, { label: 'Purchase Order', docs: purchaseOrders }];
  useEffect(() => registerVoucherOwner('consumer', id => findVoucherOwner(ownerGroupsRef.current, id)), [registerVoucherOwner]);
  // J5: these five tables used to load in five separate effects — five React commits after login, each
  // re-rendering every consumer. applyLoadsTogether applies them in one commit; each table keeps its own
  // fallback to the cached copy. (Placed here, after the last of these state declarations.)
  useEffect(() => {
    const sid = user?.societyId;
    if (!sid) {
      setPricesState([]);
      setSalesReturnsState([]);
      setPurchaseReturnsState([]);
      setPatronageRunsState([]);
      setPOState([]);
      setAdvanceAdjustments([]);
      return;
    }
    const empty = knownEmptyTables(sid);   // S2: one shared call; known-empty tables are not fetched
    applyLoadsTogether([
      [unlessEmpty(empty, 'consumer_price_lists', () => fetchAllPaged<ConsumerPrice>('consumer_price_lists', sid)), setPricesState, storage.getConsumerPrices],
      [unlessEmpty(empty, 'sales_returns', () => fetchAllPaged<SalesReturn>('sales_returns', sid)), setSalesReturnsState, storage.getSalesReturns],
      [unlessEmpty(empty, 'purchase_returns', () => fetchAllPaged<PurchaseReturn>('purchase_returns', sid)), setPurchaseReturnsState, storage.getPurchaseReturns],
      [unlessEmpty(empty, 'consumer_patronage_runs', () => fetchAllPaged<PatronageRun>('consumer_patronage_runs', sid)), setPatronageRunsState, storage.getConsumerPatronageRuns],
      [unlessEmpty(empty, 'consumer_purchase_orders', () => fetchAllPaged<PurchaseOrder>('consumer_purchase_orders', sid)), setPOState, storage.getConsumerPurchaseOrders],
      [unlessEmpty(empty, 'bill_advance_adjustments', () => fetchAllPaged<BillAdvanceAdjustment>('bill_advance_adjustments', sid)), setAdvanceAdjustments, () => []],
    ], 'consumer tables');
  }, [user?.societyId, knownEmptyTables]);

  const commitPO = useCallback((next: PurchaseOrder, revertTo: PurchaseOrder | null, onFail?: () => void) => {
    setPOState(prev => { const u = prev.some(p => p.id === next.id) ? prev.map(p => p.id === next.id ? next : p) : [...prev, next]; storage.setConsumerPurchaseOrders(u); return u; });
    // ECR-21 Phase 3: variance-approval columns are late-added — keep them out of the
    // base upsert (schema-cache safe) and patch them step-2, so RULE-1 rollback still
    // works before the migration runs.
    const { varianceStatus, varianceReason, varianceApprovedBy, ...base } = next;
    supabase.from('consumer_purchase_orders').upsert(withSoc(base)).then(({ error }) => {
      if (error) {
        console.error('PO save error:', error.message); reportError('consumer-save', error.message);
        setPOState(prev => { const u = revertTo ? prev.map(p => p.id === next.id ? revertTo : p) : prev.filter(p => p.id !== next.id); storage.setConsumerPurchaseOrders(u); return u; });
        onFail?.();
        toastRef.current({ title: tr('खरीद ऑर्डर सेव नहीं हुआ', 'Purchase order not saved'), description: tr(`क्लाउड में सेव नहीं हुआ — ${error.message}. (पहली बार: consumer_purchase_orders block चलाएँ।)`, `Not saved to the cloud — ${error.message}. (First time: run the consumer_purchase_orders block.)`), variant: 'destructive', duration: 12000 });
        return;
      }
      if (varianceStatus || varianceReason || varianceApprovedBy) {
        supabase.from('consumer_purchase_orders').update({ varianceStatus, varianceReason, varianceApprovedBy }).eq('id', next.id)
          .then(({ error: vErr }) => { if (vErr) { console.warn('PO variance patch:', vErr.message); reportError('write-partial', vErr.message, { at: 'PO variance patch:' }); } });
      }
    });
  }, [societyId]);

  const createPurchaseOrder = useCallback((data: { supplierId?: string; supplierName: string; supplierPhone?: string; date: string; expectedDate?: string; items: PurchaseOrderItem[]; notes?: string }): PurchaseOrder | null => {
    if (guardFYLocked()) return null;
    const items = data.items.filter(i => i.itemId && i.qty > 0);
    if (items.length === 0) { toastRef.current({ title: tr('कोई वस्तु नहीं', 'No item'), description: tr('कम-से-कम एक वस्तु + मात्रा डालें।', 'Enter at least one item + quantity.'), variant: 'destructive' }); return null; }
    if (!data.supplierName?.trim()) { toastRef.current({ title: tr('आपूर्तिकर्ता चुनें', 'Select a supplier'), variant: 'destructive' }); return null; }
    const fy = society.financialYear;
    const seq = purchaseOrders.filter(p => p.poNo?.includes(fy)).reduce((m, p) => { const x = p.poNo?.match(/\/(\d+)$/); return x ? Math.max(m, parseInt(x[1], 10)) : m; }, 0) + 1;
    const po: PurchaseOrder = {
      id: crypto.randomUUID(), poNo: `PO/${fy}/${String(seq).padStart(3, '0')}`,
      date: data.date, supplierId: data.supplierId, supplierName: data.supplierName.trim(), supplierPhone: data.supplierPhone,
      expectedDate: data.expectedDate, items, total: poTotal(items), status: 'draft', notes: data.notes, createdAt: new Date().toISOString(),
    };
    commitPO(po, null);
    toastRef.current({ title: tr(`खरीद ऑर्डर बना — ${po.poNo}`, `Purchase order created — ${po.poNo}`), description: tr(`${items.length} वस्तु · ₹${po.total.toLocaleString('en-IN')}`, `${items.length} items · ₹${po.total.toLocaleString('en-IN')}`) });
    return po;
  }, [purchaseOrders, society.financialYear, guardFYLocked, commitPO]);

  const approvePurchaseOrder = useCallback((id: string, data: { resolutionNo?: string }): PurchaseOrder | null => {
    if (guardFYLocked()) return null;
    const cur = purchaseOrders.find(p => p.id === id);
    if (!cur || cur.status !== 'draft') { toastRef.current({ title: tr('केवल draft ऑर्डर approve होगा', 'Only a draft order can be approved'), variant: 'destructive' }); return null; }
    const next: PurchaseOrder = { ...cur, status: 'approved', approvedBy: user?.name || 'admin', approvedAt: new Date().toISOString(), resolutionNo: data.resolutionNo?.trim() || undefined };
    commitPO(next, cur);
    toastRef.current({ title: tr(`✅ ऑर्डर approved — ${cur.poNo}`, `✅ Order approved — ${cur.poNo}`) });
    return next;
  }, [purchaseOrders, guardFYLocked, commitPO, user]);

  const receivePurchaseOrder = useCallback((id: string, data: { receivedQty?: Record<string, number>; billedRate?: Record<string, number>; gstPct?: number; interState?: boolean; varianceApproved?: boolean; varianceReason?: string; paymentMode: 'cash' | 'bank' | 'credit'; bankAccountId?: string; date: string }): Purchase | null => {
    if (guardFYLocked()) return null;
    const cur = purchaseOrders.find(p => p.id === id);
    if (!cur || cur.status !== 'approved') { toastRef.current({ title: tr('पहले ऑर्डर approve करें', 'Approve the order first'), variant: 'destructive' }); return null; }
    const items: PurchaseOrderItem[] = cur.items.map(i => ({ ...i, receivedQty: data.receivedQty?.[i.itemId] ?? i.qty }));
    // ECR-21 Phase 2: value the invoice at the supplier's actual billed rate (default PO rate)
    // + real GST split, so input credit posts and the 3-way match sees a genuine variance.
    const invoice = buildGrnInvoice(items, { billedRate: data.billedRate, gstPct: data.gstPct, interState: data.interState });
    if (invoice.items.length === 0) { toastRef.current({ title: tr('कोई माल प्राप्त नहीं', 'No goods received'), description: tr('कम-से-कम एक वस्तु की received मात्रा डालें।', 'Enter the received quantity for at least one item.'), variant: 'destructive' }); return null; }
    // ECR-21 Phase 3: 3-way match gate. A payment-risk exception (e.g. billed rate beyond
    // tolerance) HOLDS the receipt until the user explicitly approves the variance.
    const match = threeWayMatch(items, invoice.items);
    const blocked = hasBlockingVariance(match);
    if (blocked && !data.varianceApproved) {
      const reasons = blockingReasons(match).map(r => tr(VARIANCE_LABEL[r], VARIANCE_LABEL_EN[r])).join(', ');
      toastRef.current({ title: tr('अंतर मिला — approve ज़रूरी', 'Difference found — approval required'), description: tr(`PO ${cur.poNo}: ${reasons}. यह अंतर approve करके ही माल प्राप्ति दर्ज होगी।`, `PO ${cur.poNo}: ${reasons}. The goods receipt will be recorded only after this difference is approved.`), variant: 'destructive', duration: 12000 });
      return null;
    }
    try {
      const purchase = addPurchase({
        date: data.date, supplierName: cur.supplierName, supplierPhone: cur.supplierPhone, supplierId: cur.supplierId,
        items: invoice.items, totalAmount: invoice.netAmount, discount: 0, netAmount: invoice.netAmount,
        cgstPct: invoice.cgstPct, sgstPct: invoice.sgstPct, igstPct: invoice.igstPct, tdsPct: 0,
        cgstAmount: invoice.cgstAmount, sgstAmount: invoice.sgstAmount, igstAmount: invoice.igstAmount, tdsAmount: 0,
        taxAmount: invoice.taxAmount, grandTotal: invoice.grandTotal, paymentMode: data.paymentMode, bankAccountId: data.bankAccountId,
        narration: `PO ${cur.poNo} — माल प्राप्ति (GRN)`, createdBy: user?.name ?? 'admin',
      });
      if (!purchase?.id) return null;
      const next: PurchaseOrder = {
        ...cur, items, status: 'received', receivedAt: new Date().toISOString(), purchaseId: purchase.id, purchaseNo: purchase.purchaseNo,
        // ECR-21 Phase 3: record the audit trail when a variance was force-approved.
        ...(blocked ? { varianceStatus: 'approved' as const, varianceReason: data.varianceReason?.trim() || 'Variance approved at goods receipt', varianceApprovedBy: user?.name || 'admin' } : {}),
      };
      commitPO(next, cur, () => {
        // RULE 1/3: the Purchase (invoice + stock + voucher) was already created above. If the PO
        // status could not be durably saved, undo the whole receipt via the core cascade — else the
        // invoice stays live while the PO reverts to 'approved', allowing a SECOND receipt (double
        // purchase + double stock). deletePurchase soft-cancels the vouchers, reverses stock_items and
        // deletes the stock_movements. (Admin fully cascades; the delete role-gate makes it a no-op for
        // non-admins, i.e. no worse than before, and PO receipt is an admin/manager flow in practice.)
        deletePurchase(purchase.id);
      });
      toastRef.current({ title: tr(`✅ माल प्राप्त — ${purchase.purchaseNo}`, `✅ Goods received — ${purchase.purchaseNo}`), description: blocked ? tr('अंतर approve सहित दर्ज', 'Recorded with difference approval') : tr('स्टॉक अपडेट + खरीद दर्ज', 'Stock updated + purchase recorded') });
      return purchase;
    } catch (err) {
      toastRef.current({ title: tr('माल प्राप्ति दर्ज नहीं हुई', 'Goods receipt not recorded'), description: err instanceof Error ? err.message : undefined, variant: 'destructive', duration: 10000 });
      return null;
    }
  }, [purchaseOrders, guardFYLocked, commitPO, addPurchase, deletePurchase, user]);

  const cancelPurchaseOrder = useCallback((id: string) => {
    if (guardFYLocked()) return;
    const cur = purchaseOrders.find(p => p.id === id);
    if (!cur) return;
    if (cur.status === 'received') { toastRef.current({ title: tr('माल प्राप्त हो चुका', 'Goods already received'), description: tr('received ऑर्डर cancel नहीं होगा।', 'A received order cannot be cancelled.'), variant: 'destructive' }); return; }
    commitPO({ ...cur, status: 'cancelled' }, cur);
  }, [purchaseOrders, guardFYLocked, commitPO]);

  const deletePurchaseOrder = useCallback((id: string) => {
    if (guardFYLocked()) return;
    const cur = purchaseOrders.find(p => p.id === id);
    if (!cur) return;
    commitPO({ ...cur, isDeleted: true }, cur);
  }, [purchaseOrders, guardFYLocked, commitPO]);

  // ── Sales Return (Feature 1) ────────────────────────────────────────────────
  const commitSalesReturn = useCallback((next: SalesReturn, revertTo: SalesReturn | null, onFail?: () => void) => {
    setSalesReturnsState(prev => { const u = prev.some(r => r.id === next.id) ? prev.map(r => r.id === next.id ? next : r) : [...prev, next]; storage.setSalesReturns(u); return u; });
    // On a duplicate returnNo (another till minted the same number), bump + retry.
    // revertTo === null means a fresh insert — the only case eligible for renumber.
    const attempt = (row: SalesReturn, tries: number) => {
      supabase.from('sales_returns').upsert(withSoc(row)).then(({ error }) => {
        if (!error) return;
        if (isUniqueViolation(error) && revertTo === null && tries < MAX_RENUMBER_RETRIES) {
          setSalesReturnsState(prev => {
            const fy = societyRef.current.financialYear;
            const seq = nextDocSeq(prev.filter(r => r.id !== row.id).map(r => r.returnNo), fy);
            const renumbered = { ...row, returnNo: `SRET/${fy}/${String(seq).padStart(3, '0')}` };
            const u = prev.map(r => r.id === row.id ? renumbered : r); storage.setSalesReturns(u);
            attempt(renumbered, tries + 1);
            return u;
          });
          return;
        }
        console.error('Sales return save error:', error.message); reportError('consumer-save', error.message);
        setSalesReturnsState(prev => { const u = revertTo ? prev.map(r => r.id === row.id ? revertTo : r) : prev.filter(r => r.id !== row.id); storage.setSalesReturns(u); return u; });
        onFail?.();
        toastRef.current({ title: tr('बिक्री वापसी सेव नहीं हुई', 'Sales return not saved'), description: tr(`क्लाउड में सेव नहीं हुआ — ${error.message}. (पहली बार: sales_returns block चलाएँ।)`, `Not saved to the cloud — ${error.message}. (First time: run the sales_returns block.)`), variant: 'destructive', duration: 12000 });
      });
    };
    attempt(next, 0);
  }, [societyId]);

  const addSalesReturn = useCallback((data: { originalSaleId: string; items: SalesReturnItem[]; refundMode: SalesReturnRefund; bankAccountId?: string; date: string }): SalesReturn | null => {
    if (guardFYLocked()) return null;
    const sale = sales.find(s => s.id === data.originalSaleId && !(s as { isDeleted?: boolean }).isDeleted);
    if (!sale) { toastRef.current({ title: tr('मूल बिक्री नहीं मिली', 'Original sale not found'), variant: 'destructive' }); return null; }
    // Self-heal: a society (e.g. marketing, or a consumer one not yet provisioned) using Sales
    // Return can lack this account — which used to make every sale-return bail here. Create it on
    // demand, inside this explicit user save (never at load time).
    let salesReturnAccId = resolveSalesReturnAccountId(accounts);
    if (!salesReturnAccId) {
      const created = addAccount({ name: 'Sales Return', nameHi: 'बिक्री वापसी', type: 'income', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '4100', subtype: SALES_RETURN_SUBTYPE });
      salesReturnAccId = created?.id || null;
    }
    if (!salesReturnAccId) { toastRef.current({ title: tr('बिक्री वापसी खाता नहीं बना', 'Sales return account not created'), description: tr('Sales Return account could not be created — दोबारा कोशिश करें, या Ledger Hygiene पर "डोमेन खाते बनाएँ" चलाएँ (admin).', 'Sales Return account could not be created — try again, or run "Create domain accounts" on Ledger Hygiene (admin).'), variant: 'destructive', duration: 12000 }); return null; }
    const items = data.items.filter(i => i.itemId && i.qty > 0).map(i => ({ ...i, amount: round2(i.qty * i.rate) }));
    if (items.length === 0) { toastRef.current({ title: tr('कोई मात्रा नहीं', 'No quantity'), description: tr('कम-से-कम एक वस्तु की वापसी मात्रा डालें।', 'Enter the return quantity for at least one item.'), variant: 'destructive' }); return null; }
    // Cap: returned qty (incl. prior returns) must not exceed sold qty.
    const priorByItem = new Map<string, number>();
    salesReturns.filter(r => !r.isDeleted && r.originalSaleId === sale.id).forEach(r => r.items.forEach(it => priorByItem.set(it.itemId, (priorByItem.get(it.itemId) || 0) + it.qty)));
    for (const it of items) {
      const sold = sale.items.find(si => si.itemId === it.itemId)?.qty || 0;
      if (it.qty + (priorByItem.get(it.itemId) || 0) > sold) { toastRef.current({ title: tr('बेची गई मात्रा से अधिक वापसी नहीं', 'Cannot return more than the quantity sold'), description: it.itemName, variant: 'destructive' }); return null; }
    }
    const netAmount = round2(items.reduce((s, i) => s + i.amount, 0));
    // Proportional GST reversal from the original sale.
    const ratio = (sale.netAmount || 0) > 0 ? netAmount / sale.netAmount : 0;
    const cgstAmount = round2((sale.cgstAmount || 0) * ratio);
    const sgstAmount = round2((sale.sgstAmount || 0) * ratio);
    const igstAmount = round2((sale.igstAmount || 0) * ratio);
    const taxAmount = round2(cgstAmount + sgstAmount + igstAmount);
    const grandTotal = round2(netAmount + taxAmount);
    if (!(grandTotal > 0)) { toastRef.current({ title: tr('वापसी राशि शून्य', 'Return amount is zero'), variant: 'destructive' }); return null; }
    const fy = society.financialYear;
    const seq = salesReturns.filter(r => r.returnNo?.includes(fy)).reduce((m, r) => { const x = r.returnNo?.match(/\/(\d+)$/); return x ? Math.max(m, parseInt(x[1], 10)) : m; }, 0) + 1;
    const returnNo = `SRET/${fy}/${String(seq).padStart(3, '0')}`;
    // Refund destination: cash/bank, else credit the receivable the ORIGINAL sale debited (the customer's
    // own ledger / member receivable) so the buyer's outstanding drops — never the bare 3303 control.
    const creditAccId = salesReturnCreditAccountId({
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, bankAccountIds: getBankAccountIds(accounts),
      saleVoucher: sale.voucherId ? vouchers.find(v => v.id === sale.voucherId) : null,
      memberId: sale.memberId, memberReceivableAccountId: resolveMemberReceivableAccountId(accounts), debtorsAccountId: storage.defaultDebtorsAccountId(accounts),
    });
    const lid = () => crypto.randomUUID();
    const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [{ id: lid(), accountId: salesReturnAccId, type: 'Dr', amount: netAmount }];
    // RM-17: reverse the GST on the ledger(s) the ORIGINAL sale used — head-wise, or the combined 2201 for an older bill.
    gstLegs('output', { cgst: cgstAmount, sgst: sgstAmount, igst: igstAmount, total: taxAmount }, { legacy: usesCombinedGst('output', sale.voucherId ? vouchers.find(v => v.id === sale.voucherId) : null) })
      .forEach(g => lines.push({ id: lid(), accountId: g.accountId, type: 'Dr', amount: g.amount }));
    lines.push({ id: lid(), accountId: creditAccId, type: 'Cr', amount: grandTotal });
    const ret: SalesReturn = {
      id: lid(), returnNo, date: data.date, originalSaleId: sale.id, saleNo: sale.saleNo,
      customerName: sale.customerName, memberId: sale.memberId, customerId: sale.customerId,
      items, netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, grandTotal,
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, voucherId: '',
      createdBy: user?.name ?? 'admin', createdAt: new Date().toISOString(),
    };
    const key = 'sales-return:new';   // X-1: the number and the sold-qty cap read the list — one new return at a time
    if (!inFlight.begin(key)) return null;
    const voucher = addVoucher({
      type: 'credit_note', date: data.date,
      debitAccountId: salesReturnAccId, creditAccountId: creditAccId, amount: grandTotal, lines,
      narration: `बिक्री वापसी — ${sale.saleNo}`, refType: 'sale.return', refId: sale.id,
      createdBy: user?.name ?? 'admin',
    } as Parameters<typeof addVoucher>[0], {
      // X-1: the stock and the return row move only once the server has the credit note — a late refusal
      // leaves no phantom inventory and no return pointing at a voucher that does not exist.
      onSaved: (sv) => {
        inFlight.end(key);
        // Goods back in stock (positive adjustment; canonical stock formula adds it).
        items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: it.qty, rate: it.rate, amount: it.amount, referenceNo: returnNo, narration: `Sales return ${sale.saleNo}` }));
        commitSalesReturn({ ...ret, voucherId: sv.id }, null, () => {
          cancelVoucher(sv.id, 'Sales return rolled back (cloud save failed)', user?.name || 'System', { viaParent: true, rollback: true });
          // RULE 1/2: also reverse the stock added back at creation (compensating negative adjustment),
          // else a failed cloud save leaves phantom inventory with no return record — mirrors deleteSalesReturn.
          items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: -it.qty, rate: it.rate, amount: -it.amount, referenceNo: `${returnNo}/REV`, narration: `Sales return rolled back ${sale.saleNo}` }));
        });
        toastRef.current({ title: tr(`✅ वापसी दर्ज — ${returnNo}`, `✅ Return recorded — ${returnNo}`), description: tr(`स्टॉक वापस + ₹${grandTotal.toLocaleString('en-IN')}`, `Stock back + ₹${grandTotal.toLocaleString('en-IN')}`) });
      },
      onFailed: () => { inFlight.end(key); voucherRefused(tr('बिक्री वापसी दर्ज नहीं हुई', 'Sales return not recorded')); },
    });
    if (!voucher?.id) { inFlight.end(key); return null; }
    return { ...ret, voucherId: voucher.id };
  }, [sales, salesReturns, accounts, vouchers, society.financialYear, guardFYLocked, addVoucher, cancelVoucher, addStockMovement, addAccount, commitSalesReturn, gstLegs, user]);

  // Edit a posted sales return (fix a wrong quantity/refund). Reverses the old return's
  // voucher + stock, then re-posts the new one under the SAME return number & id. RULE 1/2/3.
  const updateSalesReturn = useCallback((id: string, data: { originalSaleId: string; items: SalesReturnItem[]; refundMode: SalesReturnRefund; bankAccountId?: string; date: string }): SalesReturn | null => {
    if (guardFYLocked()) return null;
    const cur = salesReturns.find(r => r.id === id);
    if (!cur || cur.isDeleted) { toastRef.current({ title: tr('वापसी नहीं मिली', 'Return not found'), variant: 'destructive' }); return null; }
    const sale = sales.find(s => s.id === data.originalSaleId && !(s as { isDeleted?: boolean }).isDeleted);
    if (!sale) { toastRef.current({ title: tr('मूल बिक्री नहीं मिली', 'Original sale not found'), variant: 'destructive' }); return null; }
    let salesReturnAccId = resolveSalesReturnAccountId(accounts);
    if (!salesReturnAccId) {
      const created = addAccount({ name: 'Sales Return', nameHi: 'बिक्री वापसी', type: 'income', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '4100', subtype: SALES_RETURN_SUBTYPE });
      salesReturnAccId = created?.id || null;
    }
    if (!salesReturnAccId) { toastRef.current({ title: tr('बिक्री वापसी खाता नहीं बना', 'Sales return account not created'), variant: 'destructive', duration: 12000 }); return null; }
    const items = data.items.filter(i => i.itemId && i.qty > 0).map(i => ({ ...i, amount: round2(i.qty * i.rate) }));
    if (items.length === 0) { toastRef.current({ title: tr('कोई मात्रा नहीं', 'No quantity'), description: tr('कम-से-कम एक वस्तु की वापसी मात्रा डालें।', 'Enter the return quantity for at least one item.'), variant: 'destructive' }); return null; }
    // Cap: total returned (OTHER live returns of this sale, excluding THIS one) + new qty ≤ sold.
    const priorByItem = new Map<string, number>();
    salesReturns.filter(r => !r.isDeleted && r.originalSaleId === sale.id && r.id !== id).forEach(r => r.items.forEach(it => priorByItem.set(it.itemId, (priorByItem.get(it.itemId) || 0) + it.qty)));
    for (const it of items) {
      const sold = sale.items.find(si => si.itemId === it.itemId)?.qty || 0;
      if (it.qty + (priorByItem.get(it.itemId) || 0) > sold) { toastRef.current({ title: tr('बेची गई मात्रा से अधिक वापसी नहीं', 'Cannot return more than the quantity sold'), description: it.itemName, variant: 'destructive' }); return null; }
    }
    const netAmount = round2(items.reduce((s, i) => s + i.amount, 0));
    const ratio = (sale.netAmount || 0) > 0 ? netAmount / sale.netAmount : 0;
    const cgstAmount = round2((sale.cgstAmount || 0) * ratio);
    const sgstAmount = round2((sale.sgstAmount || 0) * ratio);
    const igstAmount = round2((sale.igstAmount || 0) * ratio);
    const taxAmount = round2(cgstAmount + sgstAmount + igstAmount);
    const grandTotal = round2(netAmount + taxAmount);
    if (!(grandTotal > 0)) { toastRef.current({ title: tr('वापसी राशि शून्य', 'Return amount is zero'), variant: 'destructive' }); return null; }

    // X-1: the NEW credit note is posted FIRST; only once the server has it is the old one reversed (voucher + stock)
    // and the new stock and row written. A late refusal now leaves the old return fully intact — before, the old
    // voucher was already cancelled, so the ledger was left with no credit note at all.
    const key = `sales-return:${cur.id}`;
    if (!inFlight.begin(key)) return null;
    const creditAccId = salesReturnCreditAccountId({
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, bankAccountIds: getBankAccountIds(accounts),
      saleVoucher: sale.voucherId ? vouchers.find(v => v.id === sale.voucherId) : null,
      memberId: sale.memberId, memberReceivableAccountId: resolveMemberReceivableAccountId(accounts), debtorsAccountId: storage.defaultDebtorsAccountId(accounts),
    });
    const lid = () => crypto.randomUUID();
    const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [{ id: lid(), accountId: salesReturnAccId, type: 'Dr', amount: netAmount }];
    // RM-17: reverse the GST on the ledger(s) the ORIGINAL sale used — head-wise, or the combined 2201 for an older bill.
    gstLegs('output', { cgst: cgstAmount, sgst: sgstAmount, igst: igstAmount, total: taxAmount }, { legacy: usesCombinedGst('output', sale.voucherId ? vouchers.find(v => v.id === sale.voucherId) : null) })
      .forEach(g => lines.push({ id: lid(), accountId: g.accountId, type: 'Dr', amount: g.amount }));
    lines.push({ id: lid(), accountId: creditAccId, type: 'Cr', amount: grandTotal });
    const updated: SalesReturn = {
      ...cur, date: data.date, originalSaleId: sale.id, saleNo: sale.saleNo,
      customerName: sale.customerName, memberId: sale.memberId, customerId: sale.customerId,
      items, netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, grandTotal,
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, voucherId: '',
    };
    const voucher = addVoucher({
      type: 'credit_note', date: data.date,
      debitAccountId: salesReturnAccId, creditAccountId: creditAccId, amount: grandTotal, lines,
      narration: `बिक्री वापसी (संशोधित) — ${sale.saleNo}`, refType: 'sale.return', refId: sale.id,
      createdBy: user?.name ?? 'admin',
    } as Parameters<typeof addVoucher>[0], {
      onSaved: (sv) => {
        inFlight.end(key);
        // 1. Reverse the OLD return: cancel its voucher + compensating −qty stock (mirrors delete).
        // H4: if the old voucher cannot be cancelled (lock/permission), withdraw the NEW one — never two live postings.
        // X-3: the new figures are applied only once the old credit note's cancel is CONFIRMED by the cloud; a late refusal
        // withdraws the new one too (never two live postings, never a revised return over a live old note).
        const withdrawNew = () => {
          cancelVoucher(sv.id, 'Sales return edit withdrawn (old credit note could not be cancelled)', user?.name || 'System', { viaParent: true, rollback: true });
          toastRef.current({ title: tr('वापसी संशोधित नहीं हुई', 'Return not revised'), description: tr('पुराना credit note रद्द नहीं हो सका, इसलिए नया भी वापस ले लिया गया — वापसी पहले जैसी है।', 'The old credit note could not be cancelled, so the new one was withdrawn too — the return is as it was.'), variant: 'destructive', duration: 12000 });
        };
        const applyEdit = () => {
          cur.items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: -it.qty, rate: it.rate, amount: -it.amount, referenceNo: `${cur.returnNo}/EDIT`, narration: `Sales return edited — reverse old ${cur.saleNo}` }));
          // 2. New goods-back-in-stock movements under the original return no.
          items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: it.qty, rate: it.rate, amount: it.amount, referenceNo: cur.returnNo, narration: `Sales return (edited) ${sale.saleNo}` }));
          commitSalesReturn({ ...updated, voucherId: sv.id }, cur);
          toastRef.current({ title: tr(`✅ वापसी संशोधित — ${cur.returnNo}`, `✅ Return revised — ${cur.returnNo}`), description: tr(`नई राशि ₹${grandTotal.toLocaleString('en-IN')}`, `New amount ₹${grandTotal.toLocaleString('en-IN')}`) });
        };
        if (!cur.voucherId) { applyEdit(); return; }
        if (!cancelVoucher(cur.voucherId, 'Sales return edited', user?.name || 'System', { viaParent: true, onCancelled: applyEdit, onFailed: withdrawNew })) withdrawNew();
      },
      onFailed: () => { inFlight.end(key); voucherRefused(tr('वापसी संशोधित नहीं हुई — पुरानी वापसी जस की तस है', 'Return not revised — the old return is unchanged')); },
    });
    if (!voucher?.id) { inFlight.end(key); return null; }
    return { ...updated, voucherId: voucher.id };
  }, [sales, salesReturns, accounts, vouchers, guardFYLocked, addVoucher, cancelVoucher, addStockMovement, addAccount, commitSalesReturn, gstLegs, user]);

  const deleteSalesReturn = useCallback((id: string) => {
    if (guardFYLocked()) return;
    const cur = salesReturns.find(r => r.id === id);
    if (!cur || cur.isDeleted) return;
    // H4 / RULE 3: never mark the return deleted while its voucher stays live.
    // X-3: stock and the return change only once the cloud has CONFIRMED the cancel.
    const reverseReturn = () => {
      // Reverse the stock that was added back (compensating negative adjustment).
      const today = new Date().toISOString().slice(0, 10);
      cur.items.forEach(it => addStockMovement({ date: today, itemId: it.itemId, type: 'adjustment', qty: -it.qty, rate: it.rate, amount: -it.amount, referenceNo: `${cur.returnNo}/REV`, narration: `Sales return reversed ${cur.saleNo}` }));
      commitSalesReturn({ ...cur, isDeleted: true }, cur);
    };
    if (cur.voucherId) cancelVoucher(cur.voucherId, 'Sales return deleted', user?.name || 'System', { viaParent: true, onCancelled: reverseReturn });
    else reverseReturn();
  }, [salesReturns, guardFYLocked, cancelVoucher, addStockMovement, commitSalesReturn, user]);

  // ── Purchase Return / Returns Outward — Debit Note (Feature 2) ───────────────
  const commitPurchaseReturn = useCallback((next: PurchaseReturn, revertTo: PurchaseReturn | null, onFail?: () => void) => {
    setPurchaseReturnsState(prev => { const u = prev.some(r => r.id === next.id) ? prev.map(r => r.id === next.id ? next : r) : [...prev, next]; storage.setPurchaseReturns(u); return u; });
    const attempt = (row: PurchaseReturn, tries: number) => {
      supabase.from('purchase_returns').upsert(withSoc(row)).then(({ error }) => {
        if (!error) return;
        if (isUniqueViolation(error) && revertTo === null && tries < MAX_RENUMBER_RETRIES) {
          setPurchaseReturnsState(prev => {
            const fy = societyRef.current.financialYear;
            const seq = nextDocSeq(prev.filter(r => r.id !== row.id).map(r => r.returnNo), fy);
            const renumbered = { ...row, returnNo: `PRET/${fy}/${String(seq).padStart(3, '0')}` };
            const u = prev.map(r => r.id === row.id ? renumbered : r); storage.setPurchaseReturns(u);
            attempt(renumbered, tries + 1);
            return u;
          });
          return;
        }
        console.error('Purchase return save error:', error.message); reportError('consumer-save', error.message);
        setPurchaseReturnsState(prev => { const u = revertTo ? prev.map(r => r.id === row.id ? revertTo : r) : prev.filter(r => r.id !== row.id); storage.setPurchaseReturns(u); return u; });
        onFail?.();
        toastRef.current({ title: tr('खरीद वापसी सेव नहीं हुई', 'Purchase return not saved'), description: tr(`क्लाउड में सेव नहीं हुआ — ${error.message}. (पहली बार: purchase_returns block चलाएँ।)`, `Not saved to the cloud — ${error.message}. (First time: run the purchase_returns block.)`), variant: 'destructive', duration: 12000 });
      });
    };
    attempt(next, 0);
  }, [societyId]);

  const addPurchaseReturn = useCallback((data: { originalPurchaseId: string; items: PurchaseReturnItem[]; refundMode: PurchaseReturnRefund; bankAccountId?: string; date: string }): PurchaseReturn | null => {
    if (guardFYLocked()) return null;
    const purchase = purchases.find(p => p.id === data.originalPurchaseId && !(p as { isDeleted?: boolean }).isDeleted);
    if (!purchase) { toastRef.current({ title: tr('मूल खरीद नहीं मिली', 'Original purchase not found'), variant: 'destructive' }); return null; }
    const items = data.items.filter(i => i.itemId && i.qty > 0).map(i => ({ ...i, amount: round2(i.qty * i.rate) }));
    if (items.length === 0) { toastRef.current({ title: tr('कोई मात्रा नहीं', 'No quantity'), description: tr('कम-से-कम एक वस्तु की वापसी मात्रा डालें।', 'Enter the return quantity for at least one item.'), variant: 'destructive' }); return null; }
    // Cap: returned qty (incl. prior returns) must not exceed purchased qty.
    const priorByItem = new Map<string, number>();
    purchaseReturns.filter(r => !r.isDeleted && r.originalPurchaseId === purchase.id).forEach(r => r.items.forEach(it => priorByItem.set(it.itemId, (priorByItem.get(it.itemId) || 0) + it.qty)));
    for (const it of items) {
      const bought = purchase.items.find(pi => pi.itemId === it.itemId)?.qty || 0;
      if (it.qty + (priorByItem.get(it.itemId) || 0) > bought) { toastRef.current({ title: tr('खरीदी गई मात्रा से अधिक वापसी नहीं', 'Cannot return more than the quantity purchased'), description: it.itemName, variant: 'destructive' }); return null; }
    }
    const netAmount = round2(items.reduce((s, i) => s + i.amount, 0));
    // Proportional GST-ITC reversal from the original purchase.
    const ratio = (purchase.netAmount || 0) > 0 ? netAmount / purchase.netAmount : 0;
    const cgstAmount = round2((purchase.cgstAmount || 0) * ratio);
    const sgstAmount = round2((purchase.sgstAmount || 0) * ratio);
    const igstAmount = round2((purchase.igstAmount || 0) * ratio);
    const taxAmount = round2(cgstAmount + sgstAmount + igstAmount);
    // Cash discount on the original bill (115, after GST): the returned share comes back out of 4499 Discount
    // Received in proportion, so the supplier is debited only what the bill actually owed for these goods.
    const cashDiscShare = round2(((purchase as { cashDiscount?: number }).cashDiscount || 0) * ratio);
    // Reverse charge: a purchase posted with a reverse-charge payable line never credited the supplier with the
    // GST, so the return takes back the value only and reverses the tax against that same payable head.
    const rcmAccId = taxAmount > 0 ? voucherRcmAccountId(purchase.voucherId ? vouchers.find(v => v.id === purchase.voucherId) : null, accounts) : null;
    const grandTotal = round2(netAmount + (rcmAccId ? 0 : taxAmount) - cashDiscShare);
    if (!(grandTotal > 0)) { toastRef.current({ title: tr('वापसी राशि शून्य', 'Return amount is zero'), variant: 'destructive' }); return null; }
    const fy = society.financialYear;
    const seq = purchaseReturns.filter(r => r.returnNo?.includes(fy)).reduce((m, r) => { const x = r.returnNo?.match(/\/(\d+)$/); return x ? Math.max(m, parseInt(x[1], 10)) : m; }, 0) + 1;
    const returnNo = `PRET/${fy}/${String(seq).padStart(3, '0')}`;
    // Refund source: cash/bank received back, else adjust the supplier's payable.
    const supplierAccId = purchase.supplierId ? (suppliers.find(s => s.id === purchase.supplierId)?.accountId || storage.defaultCreditorsAccountId(accounts)) : storage.defaultCreditorsAccountId(accounts);
    const debitAccId = data.refundMode === 'cash' ? '3301'
      : data.refundMode === 'bank' ? (data.bankAccountId || defaultBankAccountId(accounts))
      : supplierAccId;
    const lid = () => crypto.randomUUID();
    // Cr: Purchases A/c — split by each item's purchaseAccountId (faithful inverse of the purchase Dr).
    const totalItemAmount = items.reduce((s, i) => s + i.amount, 0) || 1;
    const purchaseAccBuckets = new Map<string, number>();
    items.forEach(it => {
      const acc = stockItems.find(s => s.id === it.itemId)?.purchaseAccountId || '5101';
      const itemNet = (it.amount / totalItemAmount) * netAmount;
      purchaseAccBuckets.set(acc, (purchaseAccBuckets.get(acc) || 0) + itemNet);
    });
    const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [];
    purchaseAccBuckets.forEach((amt, accId) => { const r = round2(amt); if (r > 0) lines.push({ id: lid(), accountId: accId, type: 'Cr', amount: r }); });
    // RM-17: reverse the ITC on the ledger(s) the ORIGINAL purchase used — head-wise, or the combined 3310 for an older bill.
    gstLegs('input', { cgst: cgstAmount, sgst: sgstAmount, igst: igstAmount, total: taxAmount }, { legacy: usesCombinedGst('input', purchase.voucherId ? vouchers.find(v => v.id === purchase.voucherId) : null) })
      .forEach(g => lines.push({ id: lid(), accountId: g.accountId, type: 'Cr', amount: g.amount }));
    lines.push({ id: lid(), accountId: debitAccId, type: 'Dr', amount: grandTotal });
    if (rcmAccId) lines.push({ id: lid(), accountId: rcmAccId, type: 'Dr', amount: taxAmount });
    if (cashDiscShare > 0) lines.push({ id: lid(), accountId: resolveDiscountReceivedAccountId(accounts), type: 'Dr', amount: cashDiscShare });
    const primaryCrAcc = purchaseAccBuckets.size > 0 ? [...purchaseAccBuckets.keys()][0] : '5101';
    const ret: PurchaseReturn = {
      id: lid(), returnNo, date: data.date, originalPurchaseId: purchase.id, purchaseNo: purchase.purchaseNo,
      supplierName: purchase.supplierName, supplierId: purchase.supplierId,
      items, netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, grandTotal,
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, voucherId: '',
      createdBy: user?.name ?? 'admin', createdAt: new Date().toISOString(),
    };
    const key = 'purchase-return:new';   // X-1: the number and the bought-qty cap read the list — one new return at a time
    if (!inFlight.begin(key)) return null;
    const voucher = addVoucher({
      type: 'debit_note', date: data.date,
      debitAccountId: debitAccId, creditAccountId: primaryCrAcc, amount: grandTotal, lines,
      narration: `खरीद वापसी — ${purchase.purchaseNo}`, refType: 'purchase.return', refId: purchase.id,
      createdBy: user?.name ?? 'admin',
    } as Parameters<typeof addVoucher>[0], {
      // X-1: the stock and the return row move only once the server has the debit note.
      onSaved: (sv) => {
        inFlight.end(key);
        // Goods leave stock (negative adjustment; canonical stock formula subtracts it).
        items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: -it.qty, rate: it.rate, amount: -it.amount, referenceNo: returnNo, narration: `Purchase return ${purchase.purchaseNo}` }));
        commitPurchaseReturn({ ...ret, voucherId: sv.id }, null, () => {
          cancelVoucher(sv.id, 'Purchase return rolled back (cloud save failed)', user?.name || 'System', { viaParent: true, rollback: true });
          // RULE 1/2: also restore the stock removed at creation (compensating positive adjustment),
          // else a failed cloud save leaves inventory understated with no return record — mirrors deletePurchaseReturn.
          items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: it.qty, rate: it.rate, amount: it.amount, referenceNo: `${returnNo}/REV`, narration: `Purchase return rolled back ${purchase.purchaseNo}` }));
        });
        toastRef.current({ title: tr(`✅ खरीद वापसी दर्ज — ${returnNo}`, `✅ Purchase return recorded — ${returnNo}`), description: tr(`स्टॉक कम + ₹${grandTotal.toLocaleString('en-IN')}`, `Stock reduced + ₹${grandTotal.toLocaleString('en-IN')}`) });
      },
      onFailed: () => { inFlight.end(key); voucherRefused(tr('खरीद वापसी दर्ज नहीं हुई', 'Purchase return not recorded')); },
    });
    if (!voucher?.id) { inFlight.end(key); return null; }
    return { ...ret, voucherId: voucher.id };
  }, [purchases, purchaseReturns, suppliers, stockItems, accounts, vouchers, society.financialYear, guardFYLocked, addVoucher, cancelVoucher, addStockMovement, commitPurchaseReturn, gstLegs, user]);

  // Edit a posted purchase return. Reverses the old return's voucher + stock, then re-posts
  // the new one under the SAME return number & id. RULE 1/2/3.
  const updatePurchaseReturn = useCallback((id: string, data: { originalPurchaseId: string; items: PurchaseReturnItem[]; refundMode: PurchaseReturnRefund; bankAccountId?: string; date: string }): PurchaseReturn | null => {
    if (guardFYLocked()) return null;
    const cur = purchaseReturns.find(r => r.id === id);
    if (!cur || cur.isDeleted) { toastRef.current({ title: tr('वापसी नहीं मिली', 'Return not found'), variant: 'destructive' }); return null; }
    const purchase = purchases.find(p => p.id === data.originalPurchaseId && !(p as { isDeleted?: boolean }).isDeleted);
    if (!purchase) { toastRef.current({ title: tr('मूल खरीद नहीं मिली', 'Original purchase not found'), variant: 'destructive' }); return null; }
    const items = data.items.filter(i => i.itemId && i.qty > 0).map(i => ({ ...i, amount: round2(i.qty * i.rate) }));
    if (items.length === 0) { toastRef.current({ title: tr('कोई मात्रा नहीं', 'No quantity'), description: tr('कम-से-कम एक वस्तु की वापसी मात्रा डालें।', 'Enter the return quantity for at least one item.'), variant: 'destructive' }); return null; }
    // Cap: OTHER live returns of this purchase (excluding THIS one) + new qty ≤ purchased.
    const priorByItem = new Map<string, number>();
    purchaseReturns.filter(r => !r.isDeleted && r.originalPurchaseId === purchase.id && r.id !== id).forEach(r => r.items.forEach(it => priorByItem.set(it.itemId, (priorByItem.get(it.itemId) || 0) + it.qty)));
    for (const it of items) {
      const bought = purchase.items.find(pi => pi.itemId === it.itemId)?.qty || 0;
      if (it.qty + (priorByItem.get(it.itemId) || 0) > bought) { toastRef.current({ title: tr('खरीदी गई मात्रा से अधिक वापसी नहीं', 'Cannot return more than the quantity purchased'), description: it.itemName, variant: 'destructive' }); return null; }
    }
    const netAmount = round2(items.reduce((s, i) => s + i.amount, 0));
    const ratio = (purchase.netAmount || 0) > 0 ? netAmount / purchase.netAmount : 0;
    const cgstAmount = round2((purchase.cgstAmount || 0) * ratio);
    const sgstAmount = round2((purchase.sgstAmount || 0) * ratio);
    const igstAmount = round2((purchase.igstAmount || 0) * ratio);
    const taxAmount = round2(cgstAmount + sgstAmount + igstAmount);
    // Cash discount on the original bill (115, after GST): the returned share comes back out of 4499 Discount
    // Received in proportion, so the supplier is debited only what the bill actually owed for these goods.
    const cashDiscShare = round2(((purchase as { cashDiscount?: number }).cashDiscount || 0) * ratio);
    // Reverse charge: a purchase posted with a reverse-charge payable line never credited the supplier with the
    // GST, so the return takes back the value only and reverses the tax against that same payable head.
    const rcmAccId = taxAmount > 0 ? voucherRcmAccountId(purchase.voucherId ? vouchers.find(v => v.id === purchase.voucherId) : null, accounts) : null;
    const grandTotal = round2(netAmount + (rcmAccId ? 0 : taxAmount) - cashDiscShare);
    if (!(grandTotal > 0)) { toastRef.current({ title: tr('वापसी राशि शून्य', 'Return amount is zero'), variant: 'destructive' }); return null; }

    // X-1: the NEW debit note is posted FIRST; only once the server has it is the old one reversed (voucher + stock)
    // and the new stock and row written — a late refusal leaves the old return fully intact.
    const key = `purchase-return:${cur.id}`;
    if (!inFlight.begin(key)) return null;
    const supplierAccId = purchase.supplierId ? (suppliers.find(s => s.id === purchase.supplierId)?.accountId || storage.defaultCreditorsAccountId(accounts)) : storage.defaultCreditorsAccountId(accounts);
    const debitAccId = data.refundMode === 'cash' ? '3301'
      : data.refundMode === 'bank' ? (data.bankAccountId || defaultBankAccountId(accounts))
      : supplierAccId;
    const lid = () => crypto.randomUUID();
    const totalItemAmount = items.reduce((s, i) => s + i.amount, 0) || 1;
    const purchaseAccBuckets = new Map<string, number>();
    items.forEach(it => {
      const acc = stockItems.find(s => s.id === it.itemId)?.purchaseAccountId || '5101';
      const itemNet = (it.amount / totalItemAmount) * netAmount;
      purchaseAccBuckets.set(acc, (purchaseAccBuckets.get(acc) || 0) + itemNet);
    });
    const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [];
    purchaseAccBuckets.forEach((amt, accId) => { const r = round2(amt); if (r > 0) lines.push({ id: lid(), accountId: accId, type: 'Cr', amount: r }); });
    // RM-17: reverse the ITC on the ledger(s) the ORIGINAL purchase used — head-wise, or the combined 3310 for an older bill.
    gstLegs('input', { cgst: cgstAmount, sgst: sgstAmount, igst: igstAmount, total: taxAmount }, { legacy: usesCombinedGst('input', purchase.voucherId ? vouchers.find(v => v.id === purchase.voucherId) : null) })
      .forEach(g => lines.push({ id: lid(), accountId: g.accountId, type: 'Cr', amount: g.amount }));
    lines.push({ id: lid(), accountId: debitAccId, type: 'Dr', amount: grandTotal });
    if (rcmAccId) lines.push({ id: lid(), accountId: rcmAccId, type: 'Dr', amount: taxAmount });
    if (cashDiscShare > 0) lines.push({ id: lid(), accountId: resolveDiscountReceivedAccountId(accounts), type: 'Dr', amount: cashDiscShare });
    const primaryCrAcc = purchaseAccBuckets.size > 0 ? [...purchaseAccBuckets.keys()][0] : '5101';
    const updated: PurchaseReturn = {
      ...cur, date: data.date, originalPurchaseId: purchase.id, purchaseNo: purchase.purchaseNo,
      supplierName: purchase.supplierName, supplierId: purchase.supplierId,
      items, netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, grandTotal,
      refundMode: data.refundMode, bankAccountId: data.bankAccountId, voucherId: '',
    };
    const voucher = addVoucher({
      type: 'debit_note', date: data.date,
      debitAccountId: debitAccId, creditAccountId: primaryCrAcc, amount: grandTotal, lines,
      narration: `खरीद वापसी (संशोधित) — ${purchase.purchaseNo}`, refType: 'purchase.return', refId: purchase.id,
      createdBy: user?.name ?? 'admin',
    } as Parameters<typeof addVoucher>[0], {
      onSaved: (sv) => {
        inFlight.end(key);
        // 1. Reverse the OLD return: cancel its voucher + restore the stock it removed (+qty).
        // If the old voucher cannot be cancelled, withdraw the NEW one — never two live postings.
        // X-3: applied only once the old debit note's cancel is CONFIRMED; a late refusal withdraws the new one too.
        const withdrawNew = () => {
          cancelVoucher(sv.id, 'Purchase return edit withdrawn (old debit note could not be cancelled)', user?.name || 'System', { viaParent: true, rollback: true });
          toastRef.current({ title: tr('खरीद वापसी संशोधित नहीं हुई', 'Purchase return not revised'), description: tr('पुराना debit note रद्द नहीं हो सका, इसलिए नया भी वापस ले लिया गया — वापसी पहले जैसी है।', 'The old debit note could not be cancelled, so the new one was withdrawn too — the return is as it was.'), variant: 'destructive', duration: 12000 });
        };
        const applyEdit = () => {
          cur.items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: it.qty, rate: it.rate, amount: it.amount, referenceNo: `${cur.returnNo}/EDIT`, narration: `Purchase return edited — restore old ${cur.purchaseNo}` }));
          // 2. New goods-leave-stock movements under the original return no.
          items.forEach(it => addStockMovement({ date: data.date, itemId: it.itemId, type: 'adjustment', qty: -it.qty, rate: it.rate, amount: -it.amount, referenceNo: cur.returnNo, narration: `Purchase return (edited) ${purchase.purchaseNo}` }));
          commitPurchaseReturn({ ...updated, voucherId: sv.id }, cur);
          toastRef.current({ title: tr(`✅ खरीद वापसी संशोधित — ${cur.returnNo}`, `✅ Purchase return revised — ${cur.returnNo}`), description: tr(`नई राशि ₹${grandTotal.toLocaleString('en-IN')}`, `New amount ₹${grandTotal.toLocaleString('en-IN')}`) });
        };
        if (!cur.voucherId) { applyEdit(); return; }
        if (!cancelVoucher(cur.voucherId, 'Purchase return edited', user?.name || 'System', { viaParent: true, onCancelled: applyEdit, onFailed: withdrawNew })) withdrawNew();
      },
      onFailed: () => { inFlight.end(key); voucherRefused(tr('खरीद वापसी संशोधित नहीं हुई — पुरानी वापसी जस की तस है', 'Purchase return not revised — the old return is unchanged')); },
    });
    if (!voucher?.id) { inFlight.end(key); return null; }
    return { ...updated, voucherId: voucher.id };
  }, [purchases, purchaseReturns, suppliers, stockItems, accounts, vouchers, guardFYLocked, addVoucher, cancelVoucher, addStockMovement, commitPurchaseReturn, gstLegs, user]);

  const deletePurchaseReturn = useCallback((id: string) => {
    if (guardFYLocked()) return;
    const cur = purchaseReturns.find(r => r.id === id);
    if (!cur || cur.isDeleted) return;
    // X-3: stock and the return change only once the cloud has CONFIRMED the cancel.
    const reverseReturn = () => {
      // Restore the stock that left (compensating positive adjustment).
      const today = new Date().toISOString().slice(0, 10);
      cur.items.forEach(it => addStockMovement({ date: today, itemId: it.itemId, type: 'adjustment', qty: it.qty, rate: it.rate, amount: it.amount, referenceNo: `${cur.returnNo}/REV`, narration: `Purchase return reversed ${cur.purchaseNo}` }));
      commitPurchaseReturn({ ...cur, isDeleted: true }, cur);
    };
    if (cur.voucherId) cancelVoucher(cur.voucherId, 'Purchase return deleted', user?.name || 'System', { viaParent: true, onCancelled: reverseReturn });
    else reverseReturn();
  }, [purchaseReturns, guardFYLocked, cancelVoucher, addStockMovement, commitPurchaseReturn, user]);

  // ── Advances set against bills (migration 210) ──────────────────────────────
  // Not optimistic: the server decides (it alone can stop two people spending the same advance), then the screen
  // takes the rows it returns — so local state can never hold an adjustment the database does not (RULE 1).
  const advanceCall = useCallback(async (fn: 'apply_bill_advance' | 'remove_bill_advance', args: Record<string, unknown>, failTitle: string): Promise<boolean> => {
    let message: string | null = null;
    try {
      const { data, error } = await supabase.rpc(fn, { ...args, p_by: user?.name || null } as never);
      const rows: unknown = data;
      if (!error && Array.isArray(rows)) { setAdvanceAdjustments(rows as BillAdvanceAdjustment[]); return true; }
      message = error?.message ?? 'empty answer';
    } catch (e) { message = e instanceof Error ? e.message : String(e); }
    reportError('advance-adjust', message, { at: fn });
    toastRef.current({ title: failTitle, description: postVoucherMessage(postVoucherErrorCode(message), message), variant: 'destructive', duration: 12000 });
    return false;
  }, [user?.name]);

  const applyAdvance = useCallback(async (data: { side: BillSide; partyId: string; bills: { billId: string; amount: number }[]; failTitle?: string }): Promise<boolean> => {
    if (guardFYLocked()) return false;
    const failed = data.failTitle ?? tr('अग्रिम बिल में नहीं लगा', 'Advance not applied');
    const draws = drawFromAdvances(getOpenAdvances(billVouchers, data.side, data.partyId), data.bills.filter(b => b.amount > 0).map(b => ({ key: b.billId, amount: b.amount })));
    if (!draws || draws.length === 0) {
      toastRef.current({ title: failed, description: draws ? tr('किसी बिल के सामने रकम भरें।', 'Enter an amount against a bill.') : tr('रकम बचे हुए अग्रिम से ज़्यादा है।', 'The amount is more than the advance left.'), variant: 'destructive' });
      return false;
    }
    const key = `advance:${data.side}:${data.partyId}`;
    if (!inFlight.begin(key)) return false;
    try {
      return await advanceCall('apply_bill_advance', { p_rows: draws.map(d => ({ id: crypto.randomUUID(), side: data.side, voucherId: d.voucherId, billId: d.key, amount: d.amount })) }, failed);
    } finally { inFlight.end(key); }
  }, [billVouchers, guardFYLocked, advanceCall]);

  const removeAdvanceAdjustment = useCallback(async (id: string, reason: string): Promise<boolean> => {
    if (guardFYLocked()) return false;
    return advanceCall('remove_bill_advance', { p_id: id, p_reason: reason }, tr('समायोजन नहीं हटा', 'Adjustment not removed'));
  }, [guardFYLocked, advanceCall]);

  const refundAdvance = useCallback((data: { side: BillSide; partyId: string; amount: number; date: string; mode: 'cash' | 'bank'; bankAccountId?: string; narration?: string }): Voucher | null => {
    if (guardFYLocked()) return null;
    const draws = drawFromAdvances(getOpenAdvances(billVouchers, data.side, data.partyId), [{ key: 'refund', amount: data.amount }]);
    if (!(data.amount > 0) || !draws?.length) {
      toastRef.current({ title: tr('अग्रिम वापसी दर्ज नहीं हुई', 'Advance refund not recorded'), description: tr('रकम शून्य से ज़्यादा और बचे हुए अग्रिम तक होनी चाहिए।', 'The amount must be above zero and within the advance left.'), variant: 'destructive' });
      return null;
    }
    const out = data.side === 'sale';   // to a customer: money goes out; from a supplier: it comes in
    const party = out ? customers.find(c => c.id === data.partyId) : suppliers.find(s => s.id === data.partyId);
    const partyAcc = party?.accountId || (out ? storage.defaultDebtorsAccountId(accounts) : storage.defaultCreditorsAccountId(accounts));
    const moneyAcc = data.mode === 'cash' ? '3301' : (data.bankAccountId || defaultBankAccountId(accounts));
    const amount = round2(data.amount);
    const [dr, cr] = out ? [partyAcc, moneyAcc] : [moneyAcc, partyAcc];
    const v = addVoucher({
      type: out ? 'payment' : 'receipt', date: data.date, debitAccountId: dr, creditAccountId: cr, amount,
      narration: `${party?.name || ''} ${out ? 'को अग्रिम वापस किया' : 'से अग्रिम वापस मिला'}${data.narration?.trim() ? ' · ' + data.narration.trim() : ''}`,
      refType: ADVANCE_REFUND_REF, refId: data.partyId, origin: 'manual',
      billAllocations: draws.map(d => ({ method: 'refund' as const, sourceVoucherId: d.voucherId, amount: d.amount })),
      lines: [{ id: crypto.randomUUID(), accountId: dr, type: 'Dr', amount }, { id: crypto.randomUUID(), accountId: cr, type: 'Cr', amount }],
      createdBy: user?.name ?? 'System',
    }, {
      // Said only once the server has it; a refusal is toasted (and rolled back) by addVoucher itself.
      onSaved: (sv) => toastRef.current({ title: out ? tr('✅ अग्रिम वापस किया', '✅ Advance returned') : tr('✅ अग्रिम वापस मिला', '✅ Advance received back'), description: `${party?.name || ''} — ₹${amount.toLocaleString('en-IN')} (${sv.voucherNo})` }),
      onFailed: () => voucherRefused(tr('अग्रिम वापसी दर्ज नहीं हुई', 'Advance refund not recorded')),
    });
    return v?.id ? v : null;
  }, [billVouchers, guardFYLocked, customers, suppliers, accounts, addVoucher, user?.name]);

  // An advance that was (partly) returned cannot be cancelled while its refund stands.
  const vouchersLatest = useLatest(vouchers);
  useEffect(() => registerVoucherOwner('advance-refund', id => {
    const refund = refundOfAdvance(vouchersLatest.current, id);
    return refund ? tr(`अग्रिम वापसी ${refund.voucherNo}`, `Advance refund ${refund.voucherNo}`) : null;
  }), [registerVoucherOwner, vouchersLatest]);

  // X-5 (audit 2026-11-17): a payment / collection voucher cancelled from the Vouchers page takes its amount back off
  // its document here (DataContext calls this only after the cloud CONFIRMED the cancel, and only for a direct cancel).
  const followFailedC = (what: string, msg: string) => {
    reportError('voucher-cancel-follow', msg, { at: what });
    toastRef.current({ title: tr('⚠ document ठीक नहीं हुआ', '⚠ Document not updated'), description: tr(`वाउचर रद्द हुआ, पर ${what} की राशि क्लाउड पर नहीं घटी — ${msg}. Refresh करके देखें।`, `The voucher was cancelled, but ${what}'s figure did not go down on the cloud — ${msg}. Refresh and check.`), variant: 'destructive', duration: 15000 });
  };
  const followedToastC = (what: string, due: number) => toastRef.current({ title: tr('document भी ठीक किया गया', 'Document updated too'), description: tr(`भुगतान रद्द हुआ — ${what} पर ₹${due.toLocaleString('en-IN')} फिर से बकाया है।`, `The payment was cancelled — ₹${due.toLocaleString('en-IN')} is due again on ${what}.`), duration: 10000 });
  useEffect(() => registerVoucherCancelFollower('consumer', {
    refTypes: ['consumer.patronage.payment', 'consumer.dividend.payment'], label: tr('संरक्षण लाभांश / लाभांश (Consumer)', 'Patronage / dividend run'),
    follow: (v) => {
      const cur = patronageRunsLatest.current.find(r => r.id === v.refId);
      if (!cur) return;
      const next: PatronageRun = { ...cur, amountPaid: figureAfterCancel(cur.amountPaid, v.amount) };
      commitPatronageRun(next, cur);
      followedToastC(tr('लाभांश run', 'the dividend run'), +(cur.total - next.amountPaid).toFixed(2));
    },
  }), [registerVoucherCancelFollower, commitPatronageRun]);
  void followFailedC;   // commitPatronageRun reports its own cloud failure

  return (
    <ConsumerDataContext.Provider value={{
      consumerReady: true, guardFYLocked,
      consumerPrices, addConsumerPrice, deleteConsumerPrice, resolvePrice,
      memberReceivableAccountId, memberRecoveries, recordMemberRecovery, deleteMemberRecovery,
      getMemberOutstanding, getMemberAgeing, setMemberCreditLimit,
      patronageRuns, createPatronageRun, createDividendRun, approvePatronageRun, recordPatronagePayment, deletePatronageRun,
      purchaseOrders, createPurchaseOrder, approvePurchaseOrder, receivePurchaseOrder, cancelPurchaseOrder, deletePurchaseOrder,
      salesReturns, addSalesReturn, updateSalesReturn, deleteSalesReturn,
      purchaseReturns, addPurchaseReturn, updatePurchaseReturn, deletePurchaseReturn,
      advanceAdjustments, billVouchers, applyAdvance, removeAdvanceAdjustment, refundAdvance,
    }}>
      {children}
    </ConsumerDataContext.Provider>
  );
}

export function useConsumerData() {
  const ctx = useContext(ConsumerDataContext);
  if (!ctx) throw new Error('useConsumerData must be used within a ConsumerProvider');
  return ctx;
}
