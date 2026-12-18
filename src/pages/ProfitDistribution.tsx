import React, { useMemo, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { defaultBankAccountId } from '@/lib/storage';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Coins, CheckCircle2, AlertTriangle, Info, Download, Users, FileSpreadsheet } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { addHeader, addPageNumbers, addSignatureBlock, getSignatoryNames, pdfFileName, rightAlignAmountColumns } from '@/lib/pdf';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { fyRange } from '@/lib/analyticsMetrics';
import { getVoucherLines } from '@/lib/voucherUtils';
import { StatutoryAppropriationPanel } from '@/components/StatutoryAppropriationPanel';
import { statutoryLimits, dividendRateIssue } from '@/lib/rules/statutoryLimits';
import { useDistributionRuns } from '@/hooks/useDistributionRuns';
import { linesTotal } from '@/lib/distribution/engine';
import { dividendRunLines, liveRunFor, existingRunFor, dividendBreakdown, snapshotLines, postedAppropriation, dividendPaymentsByMember, appropriationFunds, appropriatedToFunds, APPROPRIATION_REF } from '@/lib/distribution/dividendRuns';
import { useAppropriationYear } from '@/hooks/useAppropriationYear';
import { classifyRunSaveError } from '@/lib/distribution/runSaveError';

// ── Account IDs ─────────────────────────────────────────────────────────────
const ACC_NET_SURPLUS   = '1208';
const ACC_DIVIDEND      = '1211'; // Dividend Distribution (equity liability to members)
// Employee bonus appropriated FROM surplus is a LIABILITY (payable to staff), NOT the
// 5207 expense. Crediting the expense reduced total expenses and inflated net profit. #12
const ACC_BONUS_PAYABLE = '2103'; // Salary/Staff Payable (liability)
// Employee bonus is an EXPENSE deducted BEFORE net profit — Haryana Co-operative Societies Act 1984,
// s.87 Explanation (i) ("bonus payable to employees under any law ... " is deducted from gross profit).
// It used to be posted as an appropriation of net surplus (Dr 1208), which overstated net profit and
// every %-of-profit figure built on it (reserve, education fund).
const ACC_BONUS_EXPENSE = '5207'; // Employee Bonus (expense)

const fmt = (n: number) =>
  'Rs. ' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

// ── Check if a distribution journal exists ───────────────────────────────────
// The FY's live appropriation voucher — the shared rule (also used by Member-360 and the portal).
const usePosted = (
  vouchers: ReturnType<typeof useData>['vouchers'],
  debitId: string,
  creditId: string,
  fy: string
) => postedAppropriation(vouchers, debitId, creditId, fy);

// ────────────────────────────────────────────────────────────────────────────
/** The dividend / bonus / payment steps — the whole page body, also rendered as steps 3–4 of the लाभ विनियोजन
 *  wizard (`embedded` hides the page title and the flag-gated statutory panel). One component, one posting path. */
export const ProfitDistributionPanel: React.FC<{ embedded?: boolean; section?: 'all' | 'bonus' | 'dividend' }> = ({ embedded = false, section = 'all' }) => {
  // The wizard posts the employee bonus FIRST (an expense — it lowers the net profit the funds are a % of), then the
  // funds, then the dividend: `section` shows / posts only that part. The standalone page keeps 'all'.
  const showBonus = section !== 'dividend';
  const showDividend = section !== 'bonus';
  const { language } = useLanguage();
  const { user } = useAuth();
  const { vouchers, accounts, members, society, getProfitLoss, addVoucher, getShareCapitalReconciliation, getAccountBalance, guardPageWrite } = useData();
  const shareRecon = getShareCapitalReconciliation();   // ECR-05: dividend reads the member (subsidiary) base — enforce it ties to the control ledger first
  const { toast } = useToast();

  const hi = language === 'hi';
  // YE-07: the year being appropriated (a rolled-over year still closing, else the current one) and ITS surplus.
  const { fy, fyEnd } = useAppropriationYear();

  // ── Net Surplus ────────────────────────────────────────────────────────────
  const { netProfit } = useMemo(() => getProfitLoss(fyEnd), [getProfitLoss, fyEnd]);

  // Appropriations are OPTIONAL — subtract the TOTAL actually posted to ANY fund
  // (Dr 1208 / Cr <fund under group 1200>), whichever funds the society chose.
  // THE shared rules (lib/distribution/dividendRuns) — the same fund set and "already appropriated" test as the
  // Reserve Fund page; a rejected voucher no longer counts.
  const fundAccountIds = useMemo(() => appropriationFunds(accounts).map(a => a.id), [accounts]);
  const appropriatedAmt = useMemo(() => appropriatedToFunds(vouchers, fundAccountIds, fy), [vouchers, fy, fundAccountIds]);
  // Already-posted dividend & bonus are appropriations of surplus too — subtract them so
  // Distributable stays correct after a refresh (input fields reset; posted vouchers persist). #13
  const existingDivVoucher   = usePosted(vouchers, ACC_NET_SURPLUS, ACC_DIVIDEND, fy);
  // Legacy years posted the bonus as an appropriation (Dr 1208) — it must still be subtracted here.
  // New postings are an expense (Dr 5207): already inside netProfit, so subtracting again would count it twice.
  const legacyBonusVoucher   = usePosted(vouchers, ACC_NET_SURPLUS, ACC_BONUS_PAYABLE, fy);
  const expenseBonusVoucher  = usePosted(vouchers, ACC_BONUS_EXPENSE, ACC_BONUS_PAYABLE, fy);
  const existingBonusVoucher = expenseBonusVoucher ?? legacyBonusVoucher;
  const divPosted   = !!existingDivVoucher;
  const bonusPosted = !!existingBonusVoucher;
  const postedDividend = existingDivVoucher?.amount || 0;
  const postedBonus    = legacyBonusVoucher?.amount || 0;
  const distributable  = Math.round((netProfit - appropriatedAmt - postedDividend - postedBonus) * 100) / 100;

  // Per-member dividend runs (066): the split frozen at posting time — the voucher stays the authority.
  const { runs: distributionRuns, saveRun } = useDistributionRuns();
  const liveDividendRun = useMemo(
    () => (divPosted ? liveRunFor(distributionRuns, fy, 'dividend', postedDividend) : undefined),
    [distributionRuns, fy, divPosted, postedDividend],
  );

  // ── User inputs ────────────────────────────────────────────────────────────
  const [dividendRate, setDividendRate] = useState('');   // % of share capital
  const [bonusAmt, setBonusAmt]         = useState('');   // flat amount
  const [confirmOpen, setConfirmOpen]   = useState(false);
  const [payMode, setPayMode]           = useState<'cash' | 'bank'>('cash');
  const [payDate, setPayDate]           = useState(() => todayStr());

  const dividendRatePct = parseFloat(dividendRate) || 0;
  const bonusAmount     = parseFloat(bonusAmt) || 0;
  // Statutory dividend cap for the society's State — ENFORCED only when checked against the text
  // (Haryana Rules r.72(1): ≤10% p.a. of paid-up share capital).
  const limits = useMemo(() => statutoryLimits(society.state, todayStr()), [society.state]);
  const dividendCapIssue = divPosted ? null : dividendRateIssue(limits, dividendRatePct);

  // ── Total share capital of active members ─────────────────────────────────
  const activeMembers = useMemo(
    () => members.filter(m => m.status === 'active' && (!m.approvalStatus || m.approvalStatus === 'approved')),
    [members]
  );
  const totalShareCapital = useMemo(
    () => activeMembers.reduce((s, m) => s + (m.shareCapital || 0), 0),
    [activeMembers]
  );

  // ── Per-member dividend ────────────────────────────────────────────────────
  const memberDividends = useMemo(() =>
    activeMembers.map(m => ({
      ...m,
      dividend: Math.round((m.shareCapital || 0) * dividendRatePct / 100 * 100) / 100,
    })),
    [activeMembers, dividendRatePct]
  );
  const totalDividend = memberDividends.reduce((s, m) => s + m.dividend, 0);

  // ── Remaining surplus (only NEW, not-yet-posted appropriations reduce it further) ──
  const remaining = Math.round((distributable - (divPosted ? 0 : totalDividend) - (bonusPosted ? 0 : bonusAmount)) * 100) / 100;

  // ── Account balance helper ─────────────────────────────────────────────────
  // Credit-positive balance from the ONE shared balance (DataContext.getAccountBalance, Dr−Cr: journal-aware,
  // same as Trial Balance / Balance Sheet). This page kept its own voucher loop — a second balance formula (RULE 2).
  const getBalance = (id: string) => -getAccountBalance(id);

  // ── Dividend PAYMENT (settlement) ──────────────────────────────────────────
  // Appropriation only credits the payable (Cr 1211). Settlement pays members
  // (Dr 1211 / Cr Cash-Bank) so the liability clears and each member's ledger
  // shows the dividend received.
  const existingDivPayment = useMemo(() =>
    vouchers.find(v => !v.isDeleted && v.narration.includes(fy) && /dividend paid|डिविडेंड भुगतान/i.test(v.narration)
      && getVoucherLines(v).some(l => l.accountId === ACC_DIVIDEND && l.type === 'Dr')),
    [vouchers, fy]);
  const divPaid = !!existingDivPayment;
  // ── Dividend PAYMENT REGISTER — who's been paid, who's pending ─────────────
  // Joins each member's ENTITLED dividend (settlementRows) with the actual
  // per-member payment vouchers (Dr 1211, memberId-tagged) for audit evidence.
  // Shared rule (Member-360 + portal show the same "paid").
  const paidByMember = useMemo(() => dividendPaymentsByMember(vouchers, fy), [vouchers, fy]);
  // Each member's entitled dividend: from the frozen run (new posts); for a legacy year, the actual
  // payment vouchers (if paid) or the old share-capital split (if not — an admin can freeze it).
  const dividendSplit = useMemo(
    () => (divPosted
      ? dividendBreakdown({ run: liveDividendRun, postedAmount: postedDividend, members, paidByMember })
      : { rows: [], source: 'proportional' as const }),
    [divPosted, liveDividendRun, postedDividend, members, paidByMember],
  );
  const settlementRows = dividendSplit.rows;

  const freezeLegacySplit = async () => {
    if (guardPageWrite('update')) return;   // ARCH-07: role / FY lock / plan / period lock — the same refusals as every DataContext save.
    if (!existingDivVoucher || dividendSplit.source !== 'proportional' || settlementRows.length === 0) return;
    const prior = existingRunFor(distributionRuns, fy, 'dividend');
    const res = await saveRun({
      id: prior?.id ?? crypto.randomUUID(), fyLabel: fy, kind: 'dividend', basis: 'share_capital', ratePct: null,
      total: postedDividend, lines: snapshotLines(settlementRows), status: 'approved', voucherId: existingDivVoucher.id,
      source: 'snapshot', createdBy: user?.name ?? null, createdAt: new Date().toISOString(), isDeleted: false,
    });
    toast(res.ok
      ? { title: hi ? '✅ सदस्यों के हिस्से पक्के हो गए' : '✅ Member shares frozen', description: hi ? 'अब शेयर बदलने पर भी ये हिस्से नहीं बदलेंगे।' : 'They will no longer change with share capital.' }
      : { title: hi ? 'हिस्से सहेजे नहीं जा सके' : 'Could not save the shares', description: hi ? 'Cloud से संपर्क नहीं हुआ — कुछ नहीं बदला, फिर कोशिश करें।' : 'Cloud save failed — nothing changed, please retry.', variant: 'destructive', duration: 10000 });
  };

  const settleDividend = () => {
    if (guardPageWrite('create', payDate)) return;   // ARCH-07: role / FY lock / plan / period lock — the same refusals as every DataContext save.
    if (!divPosted || divPaid || settlementRows.length === 0) return;
    const creditAcc = payMode === 'bank' ? defaultBankAccountId(accounts) : '3301';
    let n = 0;
    let paidTotal = 0;
    const failed: string[] = [];
    for (const r of settlementRows) {
      const v = addVoucher({
        type: 'payment', date: payDate,
        debitAccountId: ACC_DIVIDEND, creditAccountId: creditAcc, amount: r.dividend,
        narration: `Dividend paid to ${r.name} — FY ${fy}`,
        createdBy: user?.name ?? 'System', memberId: r.id,
      });
      // Count only vouchers that exist — a refused one (permission / FY lock / plan) is NOT a payment.
      if (v?.id) { n++; paidTotal += r.dividend; } else failed.push(r.name);
    }
    if (failed.length > 0) {
      toast({ title: hi ? `${failed.length} सदस्यों का भुगतान दर्ज नहीं हुआ` : `${failed.length} payment(s) NOT recorded`, description: `${failed.slice(0, 5).join(', ')}${failed.length > 5 ? '…' : ''} — ${hi ? 'वाउचर नहीं बना — ऊपर वाला संदेश देखें (अनुमति / FY लॉक / प्लान)।' : 'No voucher was created — see the message above (permission / FY lock / plan).'}`, variant: 'destructive', duration: 12000 });
    }
    if (n > 0) toast({ title: hi ? `✅ ${n} सदस्यों को डिविडेंड भुगतान` : `✅ Dividend paid to ${n} members`, description: fmt(Math.round(paidTotal * 100) / 100) });
  };

  const paymentRegister = useMemo(() =>
    settlementRows.map(r => {
      const paid = paidByMember.get(r.id);
      const paidAmt = paid?.amount || 0;
      const status: 'paid' | 'partial' | 'pending' =
        paidAmt >= r.dividend - 0.01 ? 'paid' : paidAmt > 0 ? 'partial' : 'pending';
      return { ...r, paidAmt, voucherNo: paid?.voucherNo || '', paidDate: paid?.date || '', status };
    }),
    [settlementRows, paidByMember]);
  const regTotalEntitled = paymentRegister.reduce((s, r) => s + r.dividend, 0);
  const regTotalPaid = paymentRegister.reduce((s, r) => s + r.paidAmt, 0);
  const regPendingCount = paymentRegister.filter(r => r.status !== 'paid').length;

  const exportPaymentRegister = () =>
    downloadCSV(
      ['Member', 'Entitled Dividend', 'Paid', 'Voucher No', 'Paid Date', 'Status'],
      paymentRegister.map(r => [r.name, r.dividend, r.paidAmt, r.voucherNo || '—', r.paidDate || '—', r.status]),
      'dividend-payment-register',
    );

  // ── Post journals ──────────────────────────────────────────────────────────
  // Appropriations (reserve/education) are OPTIONAL — never block dividend/bonus.
  const effDividend = showDividend ? totalDividend : 0;
  const effBonus = showBonus ? bonusAmount : 0;
  const canPost = ((!divPosted && effDividend > 0) || (!bonusPosted && effBonus > 0)) && remaining >= 0;

  const handlePost = async () => {
    // RULE 6: nothing is written while the FY is audit-locked (the run is saved before the voucher).
    if (guardPageWrite('create', todayStr())) return;   // ARCH-07: role / FY lock / plan / period lock — the same refusals as every DataContext save. The run is saved BEFORE the voucher, so a refusal must come first.
    // Guard: the statutory dividend cap (never post a dividend the law forbids).
    if (dividendCapIssue && effDividend > 0) {
      toast({ title: hi ? 'लाभांश दर क़ानूनी सीमा से अधिक' : 'Dividend rate above the legal cap', description: `${hi ? dividendCapIssue.hi : dividendCapIssue.en} (${dividendCapIssue.cite})`, variant: 'destructive', duration: 10000 });
      return;
    }
    // Guard: never let dividend + bonus exceed the distributable surplus (over-appropriation). #13
    if (remaining < 0) {
      toast({
        title: hi ? 'सरप्लस से अधिक वितरण' : 'Exceeds surplus',
        description: hi ? 'डिविडेंड + बोनस उपलब्ध वितरण-योग्य सरप्लस से अधिक है।' : 'Dividend + bonus exceed the distributable surplus.',
        variant: 'destructive',
      });
      return;
    }
    const today = todayStr();
    let posted = 0;

    if (!divPosted && effDividend > 0) {
      // Freeze each member's share FIRST (RULE 1: nothing is posted unless the cloud has the split).
      const lines = dividendRunLines(members, dividendRatePct);
      const total = linesTotal(lines);
      const run = {
        id: existingRunFor(distributionRuns, fy, 'dividend')?.id ?? crypto.randomUUID(),
        fyLabel: fy, kind: 'dividend' as const, basis: 'share_capital', ratePct: dividendRatePct, total, lines,
        status: 'approved' as const, voucherId: null as string | null, source: 'posted' as const,
        createdBy: user?.name ?? null, createdAt: new Date().toISOString(), isDeleted: false,
      };
      const saved = await saveRun(run);
      // Migration 066 not run yet ⇒ the table does not exist: post the old way (as before this
      // feature) and say so, rather than blocking the society's year-end.
      // MEM-05: a duplicate (a run for this year already exists) is NOT "table missing" — it posts nothing.
      const failure = saved.ok ? null : classifyRunSaveError(saved);
      const tableMissing = failure === 'table-missing';
      if (failure === 'duplicate') {
        toast({
          title: hi ? 'लाभांश पहले से दर्ज है' : 'Dividend already recorded',
          description: hi ? `FY ${fy} का लाभांश run पहले से मौजूद है (शायद किसी दूसरी विंडो या उपयोगकर्ता से) — दोबारा पोस्ट नहीं किया गया। पेज refresh करके देखें।` : `A dividend run for FY ${fy} already exists (perhaps from another window or user) — nothing was posted again. Refresh the page to see it.`,
          variant: 'destructive', duration: 12000,
        });
        return;
      }
      if (tableMissing) {
        toast({
          title: hi ? 'पुराने तरीके से पोस्ट हुआ' : 'Posted the old way',
          description: hi ? 'Migration 066 अभी नहीं चली — सदस्यों के हिस्से पक्के नहीं हुए। Admin से 066 चलवाएँ।' : 'Migration 066 has not been run — member shares were not frozen. Ask the admin to run 066.',
          duration: 10000,
        });
      }
      if (!saved.ok && !tableMissing) {
        toast({
          title: hi ? 'डिविडेंड पोस्ट नहीं हुआ' : 'Dividend not posted',
          description: hi ? 'सदस्यों के हिस्से cloud में सहेजे नहीं जा सके — कुछ भी पोस्ट नहीं किया गया। फिर कोशिश करें।' : 'Member shares could not be saved to the cloud — nothing was posted. Please retry.',
          variant: 'destructive', duration: 10000,
        });
      } else {
        const v = addVoucher({
          type: 'journal',
          date: today,
          debitAccountId: ACC_NET_SURPLUS,
          creditAccountId: ACC_DIVIDEND,
          amount: total,
          narration: `Dividend Appropriation @ ${dividendRatePct}% of Share Capital — FY ${fy}`,
          refType: APPROPRIATION_REF, refId: fy,   // YE-07
          createdBy: user?.name ?? 'System',
        });
        if (v.id) {
          // Link for audit (best effort — the run is matched to the voucher by FY + total anyway).
          if (saved.ok) void saveRun({ ...run, voucherId: v.id });
          posted++;
        }
      }
    }

    if (!bonusPosted && effBonus > 0) {
      // An expense OF this FY: dated inside it (the FY end once the year is over), so it reduces THIS
      // year's net profit — never next year's.
      const fyEnd = fyRange(fy).end;
      const bonusDate = fyEnd && today > fyEnd ? fyEnd : today;
      const bv = addVoucher({
        type: 'journal',
        date: bonusDate,
        debitAccountId: ACC_BONUS_EXPENSE,
        creditAccountId: ACC_BONUS_PAYABLE,
        amount: bonusAmount,
        narration: `Employee Bonus (expense, deducted before net profit — Haryana Act s.87 Explanation (i)) — FY ${fy}`,
        createdBy: user?.name ?? 'System',
      });
      if (bv?.id) posted++;
      else toast({ title: hi ? 'बोनस जर्नल पोस्ट नहीं हुआ' : 'Bonus journal NOT posted', description: hi ? 'वाउचर नहीं बना — ऊपर वाला संदेश देखें (अनुमति / FY लॉक / प्लान)।' : 'No voucher was created — see the message above (permission / FY lock / plan).', variant: 'destructive', duration: 10000 });
    }

    setConfirmOpen(false);
    if (posted > 0) {
      toast({
        title: hi
          ? `${posted} जर्नल एंट्रियाँ पोस्ट की गईं`
          : `${posted} journal entries posted`,
      });
    }
  };

  // ── CSV / Excel ────────────────────────────────────────────────────────────
  const csvHeaders = ['Member', 'Share Capital', 'Distribution %', 'Amount'];
  const getCsvRows = () =>
    memberDividends.map(m => [m.name, m.shareCapital || 0, dividendRatePct, m.dividend]);

  const handleCSV = () =>
    downloadCSV(csvHeaders, getCsvRows(), 'profit-distribution');

  const handleExcel = () =>
    downloadExcelSingle(csvHeaders, getCsvRows(), 'profit-distribution', 'Profit Distribution');

  // ── PDF ────────────────────────────────────────────────────────────────────
  const handleDownloadPDF = () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const { startY, font } = addHeader(doc, 'Profit Distribution Statement', society, `Financial Year: ${fy}`, { reportCode: 'PD' });
    const marginL = 14; // autoTable default left margin (mm)
    let y = startY;

    // Part A — Appropriation Summary
    autoTable(doc, {
      startY,
      head: [['Particulars', 'Amount (Rs.)']],
      body: [
        ['Net Surplus (from P&L)', fmt(netProfit)],
        [`Less: Fund Appropriations (posted)`, `(${fmt(appropriatedAmt)})`],
        ['Distributable Surplus', fmt(distributable)],
        [`Less: Dividend @ ${dividendRatePct}% of Share Capital`, `(${fmt(totalDividend)})`],
        [`Less: Employee Bonus`, `(${fmt(bonusAmount)})`],
        ['Balance Carried Forward', fmt(remaining)],
      ],
      styles: { fontSize: 9, cellPadding: 2 },
      headStyles: { fillColor: [22, 163, 74] },
      columnStyles: { 1: { halign: 'right' } },
      didParseCell: (data) => {
        // Right-align amount column across head/body/foot
        if (data.column.index === 1) data.cell.styles.halign = 'right';
        if (data.section === 'body' && (data.row.index === 2 || data.row.index === 5)) {
          data.cell.styles.fontStyle = 'bold';
        }
      },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    // Part B — Member-wise Dividend
    if (totalDividend > 0) {
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.text('Member-wise Dividend', marginL, y); y += 5;

      autoTable(doc, {
        startY: y,
        head: [['#', 'Member ID', 'Member Name', 'Share Capital', `Dividend @ ${dividendRatePct}%`]],
        body: memberDividends.map((m, i) => [
          i + 1,
          m.memberId,
          m.name,
          fmt(m.shareCapital || 0),
          fmt(m.dividend),
        ]),
        foot: [['', '', 'Total', fmt(totalShareCapital), fmt(totalDividend)]],
        styles: { fontSize: 8 },
        headStyles: { fillColor: [37, 99, 235] },
        footStyles: { fontStyle: 'bold' },
        columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } },
        didParseCell: rightAlignAmountColumns(3, 4),
      });
    }

    const sigY = (doc as any).lastAutoTable?.finalY ? (doc as any).lastAutoTable.finalY + 10 : startY + 80;
    const sig = getSignatoryNames(society);
    addSignatureBlock(doc, font, ['Accountant', 'Secretary', 'President'], sigY, undefined,
      [sig.accountant, sig.secretary, sig.president]);
    addPageNumbers(doc, font, society?.name);
    doc.save(pdfFileName('ProfitDistribution', society));
  };

  // ────────────────────────────────────────────────────────────────────────────
  return (
    <div className={embedded ? 'space-y-4' : 'p-4 space-y-4'}>
      {/* Header */}
      <div className="flex items-center gap-3 flex-wrap">
        {!embedded && (<>
        <div className="p-2 bg-yellow-100 rounded-lg">
          <Coins className="h-6 w-6 text-yellow-700" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            {hi ? 'लाभ वितरण विवरण' : 'Profit Distribution Statement'}
          </h1>
          <p className="text-sm text-gray-500">{society.name} · {hi ? 'वित्तीय वर्ष' : 'FY'} {fy}</p>
        </div>
        </>)}
        <div className="ml-auto flex gap-2 flex-wrap">
          <Button variant="outline" size="sm" className="gap-2" onClick={handleDownloadPDF}>
            <Download className="h-4 w-4" />
            {hi ? 'PDF डाउनलोड' : 'Download PDF'}
          </Button>
          <Button variant="outline" size="sm" className="gap-2" onClick={handleCSV}>
            <FileSpreadsheet className="h-4 w-4" />
            CSV
          </Button>
          <Button variant="outline" size="sm" className="gap-2" onClick={handleExcel}>
            <FileSpreadsheet className="h-4 w-4" />
            Excel
          </Button>
        </div>
      </div>

      {/* T-20: statutory appropriation (UCAS) — renders only when the per-tenant flag is on (additive) */}
      {!embedded && <StatutoryAppropriationPanel />}

      {/* ECR-05: block dividend distribution until share capital ties to the control ledger */}
      {!shareRecon.reconciled && (
        <div className="flex items-start gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{hi
            ? `शेयर कैपिटल बही से मेल नहीं खाता — सदस्य रिकॉर्ड ₹${shareRecon.subsidiaryTotal.toLocaleString('en-IN')} बनाम बही ₹${shareRecon.controlBalance.toLocaleString('en-IN')} (अंतर ₹${Math.abs(shareRecon.difference).toLocaleString('en-IN')})। वितरण से पहले मिलान करें — तब तक "वितरण जर्नल पोस्ट करें" बंद है।`
            : `Share capital does not tie to the ledger — member records ₹${shareRecon.subsidiaryTotal.toLocaleString('en-IN')} vs ledger ₹${shareRecon.controlBalance.toLocaleString('en-IN')} (drift ₹${Math.abs(shareRecon.difference).toLocaleString('en-IN')}). Reconcile before distributing — "Post Distribution Journals" is disabled until then.`}</span>
        </div>
      )}

      {/* Info banner */}
      <div className="flex items-start gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800">
        <Info className="h-4 w-4 mt-0.5 shrink-0" />
        <span>
          {hi
            ? 'फंड आवंटन (रिज़र्व/शिक्षा) वैकल्पिक है — "रिज़र्व फंड" पृष्ठ पर जितना चाहें (% या राशि) पोस्ट करें। उसके बाद बची हुई वितरण-योग्य राशि को डिविडेंड व बोनस के रूप में बाँटें।'
            : 'Fund appropriations (reserve/education) are optional — post whatever you like (% or amount) on the Reserve Fund page. The remaining distributable surplus can then be shared as dividend and bonus.'}
        </span>
      </div>

      {/* Net surplus warning */}
      {netProfit <= 0 && (
        <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {hi ? 'नेट सरप्लस शून्य या ऋणात्मक है — वितरण संभव नहीं।' : 'Net surplus is zero or negative — distribution not applicable.'}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ── Appropriation summary ── */}
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">
              {hi ? 'सरप्लस आवंटन विवरण' : 'Surplus Appropriation'}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm space-y-1">
            <Row
              label={hi ? 'नेट सरप्लस (P&L)' : 'Net Surplus (P&L)'}
              value={fmt(netProfit)}
              valueClass={netProfit >= 0 ? 'text-green-700 font-semibold' : 'text-red-600 font-semibold'}
            />
            <div className="border-t pt-2 space-y-1">
              <Row label={hi ? 'घटाएं: फंड आवंटन (पोस्ट)' : 'Less: Fund Appropriations (posted)'}
                   value={`(${fmt(appropriatedAmt)})`} valueClass="text-orange-600" />
            </div>
            <div className="border-t pt-2 border-b pb-2">
              <Row label={hi ? 'वितरण योग्य सरप्लस' : 'Distributable Surplus'}
                   value={fmt(distributable)}
                   valueClass={distributable >= 0 ? 'text-blue-700 font-bold text-base' : 'text-red-600 font-bold text-base'} />
            </div>
            <div className="border-b pb-2 space-y-1">
              <Row label={hi ? `घटाएं: डिविडेंड (${dividendRatePct}%)` : `Less: Dividend (${dividendRatePct}%)`}
                   value={`(${fmt(totalDividend)})`} valueClass="text-orange-600" />
              <Row label={hi ? 'घटाएं: कर्मचारी बोनस' : 'Less: Employee Bonus'}
                   value={`(${fmt(bonusAmount)})`} valueClass="text-orange-600" />
            </div>
            <div className="pt-1">
              <Row label={hi ? 'शेषांश (अग्रेषित)' : 'Balance Carried Forward'}
                   value={fmt(remaining)}
                   valueClass={remaining >= 0 ? 'text-green-700 font-bold text-base' : 'text-red-600 font-bold text-base'} />
            </div>
          </CardContent>
        </Card>

        {/* ── Input panel ── */}
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">
              {section === 'bonus' ? (hi ? 'कर्मचारी बोनस' : 'Employee Bonus') : section === 'dividend' ? (hi ? 'लाभांश' : 'Dividend') : (hi ? 'वितरण निर्धारण' : 'Distribution Settings')}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Dividend rate */}
            {showDividend && (<div className="space-y-1">
              <Label className="text-sm">
                {hi ? 'डिविडेंड दर (% शेयर कैपिटल पर)' : 'Dividend Rate (% on Share Capital)'}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min="0" max="100" step="0.5"
                  value={dividendRate}
                  onChange={e => setDividendRate(e.target.value)}
                  placeholder="e.g. 10"
                  className="w-28"
                  disabled={divPosted}
                />
                <span className="text-sm text-gray-500">%</span>
                <span className="text-sm text-gray-600 ml-auto">
                  {hi ? 'कुल' : 'Total'}: <strong>{fmt(totalDividend)}</strong>
                </span>
              </div>
              {dividendCapIssue && (
                <p className="text-xs text-red-600">{hi ? dividendCapIssue.hi : dividendCapIssue.en} ({dividendCapIssue.cite})</p>
              )}
              <p className="text-xs text-gray-500">
                {hi
                  ? `कुल शेयर कैपिटल: ${fmt(totalShareCapital)} | ${activeMembers.length} सक्रिय सदस्य`
                  : `Total share capital: ${fmt(totalShareCapital)} | ${activeMembers.length} active members`}
              </p>
            </div>)}

            {/* Bonus */}
            {showBonus && (<div className="space-y-1">
              <Label className="text-sm">
                {hi ? 'कर्मचारी बोनस (राशि ₹)' : 'Employee Bonus (Amount ₹)'}
              </Label>
              <Input
                type="number"
                min="0" step="100"
                value={bonusAmt}
                onChange={e => setBonusAmt(e.target.value)}
                placeholder="e.g. 25000"
                className="w-40"
                disabled={bonusPosted}
              />
              <p className="text-xs text-muted-foreground">
                {hi
                  ? 'बोनस खर्च (5207) के रूप में दर्ज होगा और शुद्ध लाभ में घटेगा (हरियाणा अधिनियम धारा 87 व्याख्या (i))। इसलिए इसे संचय / शिक्षा निधि आवंटन से पहले पोस्ट करें।'
                  : 'Posted as an expense (5207), so it reduces net profit (Haryana Act s.87 Explanation (i)). Post it BEFORE the reserve / education fund appropriation.'}
              </p>
              {bonusPosted && legacyBonusVoucher && !expenseBonusVoucher && (
                <p className="text-xs text-amber-700">{hi ? 'इस वर्ष का बोनस पुराने तरीके (लाभ का बँटवारा, Dr 1208) से पोस्ट है।' : "This year's bonus was posted the old way (appropriation, Dr 1208)."}</p>
              )}
            </div>)}

            {/* Fund balances */}
            {showDividend && <div className="text-xs text-gray-500 space-y-0.5 border-t pt-3">
              <p>{hi ? 'डिविडेंड खाता शेष' : 'Dividend Account (1211)'}:{' '}
                <span className="font-medium text-gray-700">{fmt(getBalance(ACC_DIVIDEND))}</span>
              </p>
            </div>}

            {/* Post button */}
            <div className="pt-2">
              {distributable <= 0 ? (
                <p className="text-xs text-amber-600">
                  {hi ? 'वितरण योग्य सरप्लस नहीं है।' : 'No distributable surplus available.'}
                </p>
              ) : canPost ? (
                <Button
                  onClick={() => setConfirmOpen(true)}
                  className="w-full bg-yellow-700 hover:bg-yellow-800"
                  // Share-capital reconciliation and the dividend cap block the DIVIDEND only — a bonus can post alone.
                  disabled={(effDividend === 0 && effBonus === 0) || (effDividend > 0 && (!shareRecon.reconciled || !!dividendCapIssue))}
                >
                  <Coins className="h-4 w-4 mr-2" />
                  {hi ? 'वितरण जर्नल पोस्ट करें' : 'Post Distribution Journals'}
                </Button>
              ) : (
                <div className="flex items-center gap-2 text-green-700 text-sm font-medium">
                  <CheckCircle2 className="h-4 w-4" />
                  {hi ? 'इस वर्ष के लिए पोस्ट हो चुका है' : 'Already posted for this FY'}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ── Member-wise dividend table ── */}
      {showDividend && dividendRatePct > 0 && activeMembers.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Users className="h-4 w-4 text-blue-600" />
              {hi ? 'सदस्यवार डिविडेंड विवरण' : 'Member-wise Dividend'}
              {divPosted && (
                <Badge className="ml-2 bg-green-100 text-green-800 border-green-300 text-xs">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  {hi ? 'पोस्ट हो चुका' : 'Posted'}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">#</TableHead>
                  <TableHead>{hi ? 'सदस्य आईडी' : 'Member ID'}</TableHead>
                  <TableHead>{hi ? 'नाम' : 'Name'}</TableHead>
                  <TableHead className="text-right">{hi ? 'शेयर कैपिटल' : 'Share Capital'}</TableHead>
                  <TableHead className="text-right">{hi ? `डिविडेंड @ ${dividendRatePct}%` : `Dividend @ ${dividendRatePct}%`}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {memberDividends.map((m, i) => (
                  <TableRow key={m.id}>
                    <TableCell className="text-gray-500 text-sm">{i + 1}</TableCell>
                    <TableCell className="font-mono text-sm">{m.memberId}</TableCell>
                    <TableCell className="text-sm">{m.name}</TableCell>
                    <TableCell className="text-right text-sm">{fmt(m.shareCapital || 0)}</TableCell>
                    <TableCell className="text-right font-semibold text-green-700">{fmt(m.dividend)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <tfoot>
                <tr className="bg-gray-50 font-bold border-t">
                  <td colSpan={3} className="px-4 py-2 text-sm">{hi ? 'कुल' : 'Total'}</td>
                  <td className="px-4 py-2 text-right text-sm">{fmt(totalShareCapital)}</td>
                  <td className="px-4 py-2 text-right text-sm text-green-700">{fmt(totalDividend)}</td>
                </tr>
              </tfoot>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ── Posted vouchers ── */}
      {((showDividend && divPosted) || (showBonus && bonusPosted)) && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base text-green-700 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4" />
              {hi ? 'पोस्ट जर्नल एंट्रियाँ' : 'Posted Journals'}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{hi ? 'वाउचर नं.' : 'Voucher No.'}</TableHead>
                  <TableHead>{hi ? 'तिथि' : 'Date'}</TableHead>
                  <TableHead>{hi ? 'विवरण' : 'Description'}</TableHead>
                  <TableHead className="text-right">{hi ? 'राशि' : 'Amount'}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[showDividend ? existingDivVoucher : undefined, showBonus ? existingBonusVoucher : undefined].filter(Boolean).map(v => v && (
                  <TableRow key={v.id}>
                    <TableCell className="font-mono text-sm">{v.voucherNo}</TableCell>
                    <TableCell className="text-sm">{fmtDate(v.date)}</TableCell>
                    <TableCell className="text-sm">{v.narration}</TableCell>
                    <TableCell className="text-right font-semibold">{fmt(v.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ── Dividend settlement (pay members) ── */}
      {showDividend && divPosted && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Coins className="h-4 w-4 text-amber-600" />
              {hi ? 'सदस्यों को डिविडेंड भुगतान' : 'Pay Dividend to Members'}
              {divPaid
                ? <Badge className="ml-auto bg-green-100 text-green-800 border-green-200"><CheckCircle2 className="h-3 w-3 mr-1" />{hi ? 'भुगतान हुआ' : 'Paid'}</Badge>
                : <Badge variant="outline" className="ml-auto bg-amber-50 text-amber-700 border-amber-200">{hi ? 'देय' : 'Payable'} {fmt(postedDividend)}</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {divPaid ? (
              <p className="text-sm text-muted-foreground">
                {hi ? 'डिविडेंड देय (1211) सदस्यों को चुकता कर दिया गया है — प्रत्येक सदस्य की बही में दिख रहा है।' : 'The dividend payable (1211) has been settled to members — visible in each member ledger.'}
              </p>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  {hi ? 'अपॉइंटमेंट पोस्ट हो चुका (Cr 1211)। नीचे भुगतान करने पर प्रत्येक सदस्य को उसका डिविडेंड चुकता होगा (Dr 1211 / Cr नकद-बैंक)।'
                      : 'Appropriation is posted (Cr 1211). Paying below settles each member their dividend (Dr 1211 / Cr Cash-Bank).'}
                </p>
                {dividendSplit.source === 'run' ? (
                  <p className="text-xs rounded-md bg-green-50 text-green-800 border border-green-200 p-2">
                    {hi ? '✓ हर सदस्य का हिस्सा पोस्ट के समय पक्का किया गया है — शेयर बदलने पर भी नहीं बदलेगा।' : '✓ Each member’s share was frozen when posted — it will not change if share capital changes.'}
                  </p>
                ) : (
                  <div className="text-xs rounded-md bg-amber-50 text-amber-800 border border-amber-200 p-2 flex flex-wrap items-center justify-between gap-2">
                    <span>{hi ? '⚠ यह पुराना वर्ष है — हिस्से आज की शेयर पूँजी से गिने जा रहे हैं, इसलिए शेयर बदलने पर बदल सकते हैं। भुगतान से पहले इन्हें पक्का कर लें।'
                              : '⚠ Legacy year — shares are computed from today’s share capital and may change. Freeze them before paying.'}</span>
                    {user?.role === 'admin' && (
                      <Button size="sm" variant="outline" className="h-7" onClick={freezeLegacySplit} disabled={settlementRows.length === 0}>
                        {hi ? 'हिस्से पक्के करें' : 'Freeze shares'}
                      </Button>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div className="space-y-1">
                    <Label>{hi ? 'भुगतान विधि' : 'Payment mode'}</Label>
                    <select value={payMode} onChange={e => setPayMode(e.target.value as 'cash' | 'bank')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                      <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
                      <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
                    </select>
                  </div>
                  <div className="space-y-1"><Label>{hi ? 'तिथि' : 'Date'}</Label><Input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} /></div>
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">{settlementRows.length} {hi ? 'सदस्य' : 'members'}</p>
                    <p className="text-lg font-bold text-amber-700">{fmt(settlementRows.reduce((s, r) => s + r.dividend, 0))}</p>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button className="gap-1 bg-amber-600 hover:bg-amber-700" disabled={settlementRows.length === 0} onClick={settleDividend}>
                    <Coins className="h-4 w-4" />{hi ? 'डिविडेंड भुगतान करें' : 'Pay Dividend'}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── Dividend payment register (who's paid / pending) ── */}
      {showDividend && divPosted && paymentRegister.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="h-4 w-4 text-amber-600" />
                {hi ? 'डिविडेंड भुगतान रजिस्टर' : 'Dividend Payment Register'}
              </CardTitle>
              {regPendingCount === 0
                ? <Badge className="bg-green-100 text-green-800 border-green-200"><CheckCircle2 className="h-3 w-3 mr-1" />{hi ? 'सभी भुगतान हुए' : 'All paid'}</Badge>
                : <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">{regPendingCount} {hi ? 'बाकी' : 'pending'}</Badge>}
              <Button variant="outline" size="sm" className="ml-auto gap-1" onClick={exportPaymentRegister}>
                <Download className="h-4 w-4" />CSV
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{hi ? 'सदस्य' : 'Member'}</TableHead>
                  <TableHead className="text-right">{hi ? 'देय डिविडेंड' : 'Entitled'}</TableHead>
                  <TableHead className="text-right">{hi ? 'भुगतान' : 'Paid'}</TableHead>
                  <TableHead>{hi ? 'वाउचर नं.' : 'Voucher No.'}</TableHead>
                  <TableHead>{hi ? 'तिथि' : 'Date'}</TableHead>
                  <TableHead>{hi ? 'स्थिति' : 'Status'}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paymentRegister.map(r => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm">{r.name}</TableCell>
                    <TableCell className="text-right font-mono">{fmt(r.dividend)}</TableCell>
                    <TableCell className="text-right font-mono">{r.paidAmt > 0 ? fmt(r.paidAmt) : '—'}</TableCell>
                    <TableCell className="font-mono text-xs">{r.voucherNo || '—'}</TableCell>
                    <TableCell className="text-sm">{r.paidDate ? fmtDate(r.paidDate) : '—'}</TableCell>
                    <TableCell>
                      {r.status === 'paid'
                        ? <Badge className="bg-green-100 text-green-800 border-green-200 text-[10px]">{hi ? 'भुगतान हुआ' : 'Paid'}</Badge>
                        : r.status === 'partial'
                          ? <Badge className="bg-blue-100 text-blue-800 border-blue-200 text-[10px]">{hi ? 'आंशिक' : 'Partial'}</Badge>
                          : <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-[10px]">{hi ? 'बाकी' : 'Pending'}</Badge>}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow className="bg-muted/50 font-bold">
                  <TableCell>{hi ? 'कुल' : 'Total'}</TableCell>
                  <TableCell className="text-right font-mono">{fmt(regTotalEntitled)}</TableCell>
                  <TableCell className="text-right font-mono">{fmt(regTotalPaid)}</TableCell>
                  <TableCell colSpan={3} className="text-xs text-muted-foreground">
                    {hi ? 'बकाया' : 'Outstanding'}: {fmt(Math.max(0, Math.round((regTotalEntitled - regTotalPaid) * 100) / 100))}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ── Confirm dialog ── */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {hi ? 'वितरण जर्नल पोस्ट करें?' : 'Post Distribution Journals?'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>{hi ? 'निम्नलिखित जर्नल एंट्रियाँ बनाई जाएंगी:' : 'The following journal entries will be created:'}</p>
                {!divPosted && effDividend > 0 && (
                  <div className="bg-gray-50 rounded p-2 font-mono text-xs">
                    Dr 1208 Net Surplus &nbsp;{fmt(totalDividend)}<br />
                    &nbsp;&nbsp;Cr 1211 Dividend Distribution &nbsp;{fmt(totalDividend)}<br />
                    <span className="text-gray-500">@ {dividendRatePct}% of Share Capital</span>
                  </div>
                )}
                {!bonusPosted && effBonus > 0 && (
                  <div className="bg-gray-50 rounded p-2 font-mono text-xs">
                    Dr 5207 Employee Bonus (expense) &nbsp;{fmt(bonusAmount)}<br />
                    &nbsp;&nbsp;Cr 2103 Salary / Staff Payable &nbsp;{fmt(bonusAmount)}<br />
                    <span className="text-gray-500">{hi ? `खर्च — शुद्ध लाभ में घटेगा (धारा 87 व्याख्या (i)) · FY ${fy}` : `Expense — reduces net profit (s.87 Explanation (i)) · FY ${fy}`}</span>
                  </div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{hi ? 'रद्द करें' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction onClick={handlePost} className="bg-yellow-700 hover:bg-yellow-800">
              {hi ? 'पोस्ट करें' : 'Post'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

// ── Helper ────────────────────────────────────────────────────────────────────
const Row: React.FC<{ label: string; value: string; valueClass?: string }> = ({ label, value, valueClass = '' }) => (
  <div className="flex justify-between items-center">
    <span className="text-gray-600">{label}</span>
    <span className={valueClass || 'font-medium'}>{value}</span>
  </div>
);

const ProfitDistribution: React.FC = () => <ProfitDistributionPanel />;

export default ProfitDistribution;
