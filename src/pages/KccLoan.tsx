import { useState, useMemo, useCallback, useEffect } from 'react';
import { useData } from '@/contexts/DataContext';
import { defaultBankAccountId } from '@/lib/storage';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { Plus, Download, Wheat, AlertTriangle, CheckCircle2, FileSpreadsheet, BookOpen } from 'lucide-react';
import { LedgerDialog } from '@/components/registers/LedgerDialog';
import { loanLedger, kccLedgerInput } from '@/lib/registers/subsidiaryLedgers';
import { loanLedgerTable } from '@/lib/registers/ledgerTables';
import { ledgerExcel, ledgerPdf } from '@/lib/registers/ledgerExport';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { addHeader, addPageNumbers, addSignatureBlock, getSignatoryNames, pdfFileName, rightAlignAmountColumns } from '@/lib/pdf';
import type { KccLoan, CropSeasonType } from '@/types';
import { kccLoanSelect, kccLoanInsert, kccLoanUpdate } from '@/lib/supabaseService';
import { interestIncomeAccountId, kccLoanAccountId } from '@/lib/loans/accounts';
import { effectiveLoanStatus, kccAsAccruable } from '@/lib/loans/interestAccrual';
import { kccOutstanding } from '@/lib/memberSnapshot';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { WhatsAppShareButton } from '@/components/WhatsAppShareButton';
import { loanReminderMessage } from '@/lib/whatsappReminders';
import {
  loanInterestDue, repaymentInterestSplit, REF_LOAN_REPAYMENT, REF_LOAN_INTEREST_RELEASE,
  ACC_INTEREST_RECEIVABLE, ACC_OVERDUE_INTEREST_RESERVE, type LoanInterestDue,
} from '@/lib/loans/interestAccrual';
import { useLoanAccruals } from '@/hooks/useLoanAccruals';
import { useLatest } from '@/hooks/useLatest';

const fmt = (n: number) =>
  new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);

const seasonLabel: Record<CropSeasonType, { hi: string; en: string; color: string }> = {
  kharif: { hi: 'खरीफ', en: 'Kharif', color: 'bg-green-100 text-green-800' },
  rabi: { hi: 'रबी', en: 'Rabi', color: 'bg-blue-100 text-blue-800' },
  zaid: { hi: 'जायद', en: 'Zaid', color: 'bg-orange-100 text-orange-800' },
};

const statusColor: Record<string, string> = {
  active: 'bg-yellow-100 text-yellow-800',
  repaid: 'bg-green-100 text-green-800',
  overdue: 'bg-red-100 text-red-800',
};

const emptyForm = {
  memberId: '', memberName: '', cropName: '', cropSeason: 'kharif' as CropSeasonType,
  landAreaHectares: '', sanctionedAmount: '', drawnAmount: '',
  repaidAmount: '', interestRate: '7', disbursementDate: '', dueDate: '', narration: '',
};

export default function KccLoan() {
  const { members, addVoucher, cancelVoucher, accounts, society, vouchers } = useData();
  // KCC-1: each KCC loan's open accrued interest (069 rows with a live journal − live repayments).
  const { accruals, ready: accrualsReady } = useLoanAccruals();   // LOAN-03: ready = rows really loaded
  const dueOf = useCallback((loanId: string): LoanInterestDue => loanInterestDue(loanId, accruals, vouchers), [accruals, vouchers]);
  const { user } = useAuth();
  const { language } = useLanguage();
  const { toast } = useToast();
  const hi = language === 'hi';
  const societyId = user?.societyId || 'SOC001';

  const [loans, setLoans] = useState<KccLoan[]>([]);
  const loansLatest = useLatest(loans);   // LOAN-05: the undo starts from the CURRENT row
  // Loan Ledger for a KCC loan: the SAME sources as dueOf (live repayment vouchers + live accruals).
  const isIncome = (id: string) => accounts.find(a => a.id === id)?.type === 'income';
  const ledgerTableOf = (k: KccLoan) => loanLedgerTable(loanLedger(kccLedgerInput(k), vouchers, accruals, isIncome),
    { loanNo: k.loanNo, memberName: k.memberName, kind: 'KCC', recordedOutstanding: k.outstandingAmount });
  const [ledgerLoan, setLedgerLoan] = useState<KccLoan | null>(null);
  const ledgerTable = ledgerLoan ? ledgerTableOf(ledgerLoan) : null;
  const allLedgers = () => [...loans].sort((a, b) => a.loanNo.localeCompare(b.loanNo)).map(ledgerTableOf);
  const [showDialog, setShowDialog] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Load from Supabase
  useEffect(() => {
    if (!societyId) return;
    kccLoanSelect(societyId).then(({ data, error }) => {
      if (error) { console.error('KCC load error:', error); return; }
      setLoans(data as KccLoan[]);
    });
  }, [societyId]);

  const activeMembers = useMemo(() => members.filter(m => m.status === 'active' && (!m.approvalStatus || m.approvalStatus === 'approved')), [members]);

  const nextLoanNo = () => `KCC-${new Date().getFullYear()}-${String(loans.length + 1).padStart(4, '0')}`;

  // ONE overdue rule (RULE 2): the interest run (LoanInterest → accrualRows / isOverdueAt) decides overdue as
  // "due date before today, something outstanding, or hand-marked overdue". This page compared Date objects
  // (overdue ON the due day) and ignored a hand-set status, so a loan could read "active" here while its interest
  // went to the Overdue Interest Reserve.
  const computeStatus = (loan: KccLoan): 'active' | 'repaid' | 'overdue' => {
    if (kccOutstanding(loan) <= 0.005) return 'repaid';
    const eff = effectiveLoanStatus(kccAsAccruable(loan), todayStr());
    return eff === 'cleared' ? 'repaid' : eff;
  };

  // WhatsApp reminder — the same outstanding / interest due / overdue rule this row shows.
  const kccShare = (l: KccLoan & { status: KccLoan['status'] }) => {
    const member = members.find(m => m.id === l.memberId);
    return {
      phone: member?.phone,
      message: loanReminderMessage({
        memberName: member?.name || l.memberName, societyName: society.nameHi || society.name, loanNo: l.loanNo, kind: 'kcc',
        label: [l.cropName, seasonLabel[l.cropSeason]?.hi].filter(Boolean).join(', '),
        outstanding: kccOutstanding(l), interestDue: dueOf(l.id).receivable,
        dueDate: l.dueDate ? fmtDate(l.dueDate) : undefined, overdue: l.status === 'overdue',
      }),
    };
  };

  const enrichedLoans = useMemo(() =>
    loans.map(l => ({ ...l, status: computeStatus(l) as KccLoan['status'] })),
    [loans]);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!form.memberName.trim()) e.memberName = hi ? 'सदस्य आवश्यक है' : 'Member required';
    if (!form.cropName.trim()) e.cropName = hi ? 'फसल नाम आवश्यक है' : 'Crop name required';
    if (!form.sanctionedAmount || isNaN(Number(form.sanctionedAmount))) e.sanctionedAmount = hi ? 'मान्य राशि दर्ज करें' : 'Valid amount required';
    if (!form.disbursementDate) e.disbursementDate = hi ? 'वितरण तिथि आवश्यक है' : 'Disbursement date required';
    if (!form.dueDate) e.dueDate = hi ? 'देय तिथि आवश्यक है' : 'Due date required';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSave = useCallback(async () => {
    if (!validate()) return;

    const sanctioned = Number(form.sanctionedAmount);
    const drawn = Number(form.drawnAmount) || sanctioned;
    const repaid = Number(form.repaidAmount) || 0;

    if (society.fyLocked) { toast({ title: hi ? 'FY लॉक' : 'FY Locked', description: hi ? 'ऑडिट-लॉक होने पर दर्ज नहीं कर सकते।' : 'Cannot record while FY is audit-locked.', variant: 'destructive' }); return; }
    // The loan to the member is an ASSET (never 2305, the society's own DCCB borrowing).
    const loanAccId = kccLoanAccountId(accounts);
    const cashAccount = accounts.find(a => a.id === '3301');

    let voucherId: string | undefined;
    if (drawn > 0 && cashAccount) {
      try {
        const v = addVoucher({
          date: form.disbursementDate,
          type: 'payment',
          debitAccountId: loanAccId,
          creditAccountId: cashAccount.id,
          amount: drawn,
          narration: `KCC Loan disbursed to ${form.memberName} — ${form.cropName} (${hi ? seasonLabel[form.cropSeason].hi : seasonLabel[form.cropSeason].en})`,
          createdBy: user?.name || '',
        });
        voucherId = v?.id || undefined;
      } catch { voucherId = undefined; }
      // The disbursement voucher is the record of the cash — no voucher, no loan (addVoucher already
      // told the user why: permission / FY lock / plan).
      if (!voucherId) {
        toast({ title: hi ? 'KCC ऋण दर्ज नहीं हुआ' : 'KCC loan NOT recorded', description: hi ? 'वितरण का वाउचर नहीं बना, इसलिए ऋण नहीं जोड़ा गया।' : 'The disbursement voucher was not created, so the loan was not added.', variant: 'destructive', duration: 10000 });
        return;
      }
    }

    const newLoan: KccLoan & { society_id: string } = {
      id: `kcc_${crypto.randomUUID()}`,
      loanNo: nextLoanNo(),
      memberId: form.memberId,
      memberName: form.memberName,
      cropName: form.cropName,
      cropSeason: form.cropSeason,
      landAreaHectares: Number(form.landAreaHectares) || 0,
      sanctionedAmount: sanctioned,
      drawnAmount: drawn,
      repaidAmount: repaid,
      outstandingAmount: drawn - repaid,
      interestRate: Number(form.interestRate) || 7,
      disbursementDate: form.disbursementDate,
      dueDate: form.dueDate,
      status: 'active',
      voucherId,
      narration: form.narration,
      createdAt: new Date().toISOString(),
      createdBy: user?.name || '',
      society_id: societyId,
    };

    const { error } = await kccLoanInsert(newLoan);
    if (error) {
      // RULE 1: the loan row did not save — take the disbursement back out of the books too.
      if (voucherId) cancelVoucher(voucherId, 'KCC loan save failed — auto-cancelled', user?.name || 'System', { viaParent: true, rollback: true });
      toast({ title: hi ? 'KCC ऋण सेव नहीं हुआ' : 'KCC loan save failed', description: `${error}${voucherId ? (hi ? ' — वितरण वाउचर रद्द कर दिया गया।' : ' — the disbursement voucher was cancelled.') : ''}`, variant: 'destructive', duration: 10000 }); return;
    }
    setLoans(prev => [newLoan, ...prev]);
    setShowDialog(false);
    setForm(emptyForm);
    toast({ title: hi ? 'KCC ऋण दर्ज किया गया' : 'KCC Loan recorded' });
  }, [form, loans, accounts, user, hi, societyId, society, addVoucher, cancelVoucher, toast]);

  const handleRepayment = useCallback(async (loanId: string, totalAmt: number, interestAmt: number, mode: 'cash' | 'bank', date: string) => {
    if (society.fyLocked) { toast({ title: hi ? 'FY लॉक' : 'FY Locked', description: hi ? 'ऑडिट-लॉक होने पर दर्ज नहीं कर सकते।' : 'Cannot record while FY is audit-locked.', variant: 'destructive' }); return; }
    const loan = loans.find(l => l.id === loanId);
    if (!loan) return;
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const interest = round2(Math.max(0, Math.min(interestAmt, totalAmt)));
    const principal = round2(totalAmt - interest);
    const newRepaid = round2(loan.repaidAmount + principal);           // only principal reduces the loan
    const newOutstanding = Math.max(0, round2(loan.outstandingAmount - principal));
    if (interest > 0 && !accrualsReady) {
      // LOAN-03: an unloaded accrual list looks like "nothing accrued" — the interest would reach income twice.
      toast({ title: hi ? 'चुकौती दर्ज नहीं हुई' : 'Repayment NOT recorded', description: hi ? 'इस ऋण के पहले से लगे ब्याज का हिसाब अभी load नहीं हुआ — ब्याज सहित चुकौती अभी नहीं होगी। पेज refresh करके दोबारा करें।' : 'The interest already accrued on this loan has not loaded — a repayment with interest is refused for now. Refresh the page and try again.', variant: 'destructive', duration: 12000 });
      return;
    }
    if (principal > loan.outstandingAmount + 0.005) {
      toast({ title: hi ? 'मूलधन बकाया से ज़्यादा है' : 'Principal exceeds outstanding', description: hi ? 'अतिरिक्त राशि ब्याज में लिखें या चुकौती कम करें।' : 'Enter the extra as interest or reduce the repayment.', variant: 'destructive' });
      return;
    }

    // Post the receipt: Dr Cash/Bank (total) / Cr KCC Loan (principal) / Cr Interest Income (interest).
    const loanAccId = kccLoanAccountId(accounts);   // the member's KCC loan (asset) — never 2305 DCCB borrowing
    const debitAccId = mode === 'bank' ? defaultBankAccountId(accounts) : '3301';
    const lid = () => crypto.randomUUID();
    const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [{ id: lid(), accountId: debitAccId, type: 'Dr', amount: totalAmt }];
    if (principal > 0) lines.push({ id: lid(), accountId: loanAccId, type: 'Cr', amount: principal });
    // KCC-1 (same as H2-2): accrued interest clears the receivable 3313 — never income twice; only
    // un-accrued interest goes to income. Overdue first (founder decision D4).
    const split = repaymentInterestSplit(interest, dueOf(loan.id));
    const incomeAccId = interestIncomeAccountId(accounts);   // income, never 2208 Interest Payable
    if (split.toReceivable > 0) lines.push({ id: lid(), accountId: ACC_INTEREST_RECEIVABLE, type: 'Cr', amount: split.toReceivable });
    if (split.toIncome > 0) lines.push({ id: lid(), accountId: incomeAccId, type: 'Cr', amount: split.toIncome });
    let voucherId: string | undefined;
    let releaseId = '';
    // LOAN-04: receipt + release share one groupId (cancelling the receipt takes its release with it).
    const groupId = crypto.randomUUID();
    // LOAN-05: either voucher refused LATE → the other is withdrawn and the KCC row comes back by the principal.
    let refusedOnce = false;
    let loanMoved = false;
    const onLateRefusal = () => {
      if (refusedOnce) return;
      refusedOnce = true;
      for (const vid of [voucherId, releaseId]) if (vid) cancelVoucher(vid, 'KCC repayment voucher refused by the server — auto-withdrawn', user?.name || 'System', { viaParent: true, rollback: true });
      if (loanMoved && principal > 0) {
        const cur = loansLatest.current.find(l => l.id === loanId);
        if (cur) {
          const back = { repaidAmount: Math.max(0, round2(cur.repaidAmount - principal)), outstandingAmount: round2(cur.outstandingAmount + principal) };
          void kccLoanUpdate(loanId, back);
          setLoans(prev => prev.map(l => l.id !== loanId ? l : { ...l, ...back }));
        }
      }
      toast({ title: hi ? 'चुकौती दर्ज नहीं हुई' : 'Repayment NOT recorded', description: hi ? 'सर्वर ने इसका वाउचर स्वीकार नहीं किया, इसलिए KCC की चुकौती भी वापस कर दी गई। कारण ऊपर की सूचना में है।' : 'The server did not accept its voucher, so the KCC repayment was undone as well. The reason is in the message above.', variant: 'destructive', duration: 12000 });
    };
    try {
      const v = addVoucher({
        date, type: 'receipt', debitAccountId: debitAccId, creditAccountId: loanAccId, amount: totalAmt, lines,
        narration: `KCC Loan repayment — ${loan.memberName} (${loan.loanNo})${interest > 0 ? ` incl. interest ₹${interest.toLocaleString('en-IN')}` : ''}`,
        createdBy: user?.name || '', memberId: loan.memberId,
        refType: REF_LOAN_REPAYMENT, refId: loan.id, groupId,
      } as Parameters<typeof addVoucher>[0], { onFailed: onLateRefusal });
      voucherId = v?.id || undefined;
    } catch { voucherId = undefined; }
    // The receipt voucher is the record of the cash — if it was refused, the loan is NOT reduced.
    if (!voucherId) {
      toast({ title: hi ? 'चुकौती दर्ज नहीं हुई' : 'Repayment NOT recorded', description: hi ? 'रसीद वाउचर नहीं बना, इसलिए ऋण में कोई बदलाव नहीं किया गया।' : 'The receipt voucher was not created, so the loan was left unchanged.', variant: 'destructive', duration: 10000 });
      return;
    }
    // Recovered overdue interest leaves the Overdue Interest Reserve for income (s.87 Explanation (ii)).
    if (split.releaseFromReserve > 0) {
      try {
        const r = addVoucher({
          type: 'journal', date, debitAccountId: ACC_OVERDUE_INTEREST_RESERVE, creditAccountId: incomeAccId, amount: split.releaseFromReserve,
          narration: `Overdue interest recovered — ${loan.memberName} (${loan.loanNo}): reserve to income (s.87 Explanation (ii))`,
          createdBy: user?.name || '', memberId: loan.memberId,
          refType: REF_LOAN_INTEREST_RELEASE, refId: loan.id, groupId,
        } as Parameters<typeof addVoucher>[0], { onFailed: onLateRefusal });
        releaseId = r?.id || '';
      } catch { releaseId = ''; }
      if (!releaseId) {
        refusedOnce = true;
        cancelVoucher(voucherId, 'Reserve release failed — auto-cancelled', user?.name || 'System', { viaParent: true, rollback: true });
        toast({ title: hi ? 'चुकौती दर्ज नहीं हुई' : 'Repayment NOT recorded', description: hi ? 'अतिदेय ब्याज संचय से आय का जर्नल नहीं बना, इसलिए रसीद भी रद्द कर दी गई और ऋण में कोई बदलाव नहीं हुआ।' : 'The reserve-to-income journal was not created, so the receipt was cancelled too and the loan was left unchanged.', variant: 'destructive', duration: 10000 });
        return;
      }
    }

    const { error } = await kccLoanUpdate(loanId, { repaidAmount: newRepaid, outstandingAmount: newOutstanding });
    if (error) {
      // RULE 1: the loan did not update — take the receipt (and any reserve release) back out too.
      refusedOnce = true;
      cancelVoucher(voucherId, 'KCC repayment save failed — auto-cancelled', user?.name || 'System', { viaParent: true, rollback: true });
      if (releaseId) cancelVoucher(releaseId, 'KCC repayment save failed — auto-cancelled', user?.name || 'System', { viaParent: true, rollback: true });
      toast({ title: hi ? 'चुकौती सेव नहीं हुई' : 'Repayment save failed', description: `${error}${hi ? ' — रसीद वाउचर रद्द कर दिया गया।' : ' — the receipt voucher was cancelled.'}`, variant: 'destructive', duration: 10000 }); return;
    }
    loanMoved = true;
    setLoans(prev => prev.map(l =>
      l.id !== loanId ? l : { ...l, repaidAmount: newRepaid, outstandingAmount: newOutstanding }
    ));
    toast({ title: hi ? '✅ चुकौती दर्ज (बही में पोस्ट)' : '✅ Repayment recorded & posted', description: `${totalAmt.toLocaleString('en-IN')}${interest > 0 ? ` · ${hi ? 'ब्याज' : 'interest'} ₹${interest.toLocaleString('en-IN')}` : ''}` });
  }, [loans, accounts, society, addVoucher, cancelVoucher, user, hi, toast, dueOf, accrualsReady, loansLatest]);

  const kccHeaders = ['Loan No.', 'Member', 'Crop', 'Season', 'Hectare', 'Sanctioned', 'Drawn', 'Repaid', 'Outstanding', 'Rate %', 'Due Date', 'Status'];

  const kccDataRows = () =>
    enrichedLoans.map(l => [
      l.loanNo, l.memberName, l.cropName,
      seasonLabel[l.cropSeason].en,
      l.landAreaHectares.toFixed(2),
      l.sanctionedAmount, l.drawnAmount, l.repaidAmount, l.outstandingAmount,
      `${l.interestRate}%`, l.dueDate, l.status,
    ]);

  const handleCSV = () => downloadCSV(kccHeaders, kccDataRows(), 'kcc-loans');
  const handleExcel = () => downloadExcelSingle(kccHeaders, kccDataRows(), 'kcc-loans', 'KCC Loans');

  const handlePDF = () => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const { startY, font } = addHeader(doc, 'KCC / Crop Loan Report', society, undefined, { reportCode: 'KCC' });

    autoTable(doc, {
      startY,
      head: [['Loan No.', 'Member', 'Crop', 'Season', 'Hectare', 'Sanctioned', 'Drawn', 'Repaid', 'Outstanding', 'Rate %', 'Due Date', 'Status']],
      body: enrichedLoans.map(l => [
        l.loanNo, l.memberName, l.cropName,
        seasonLabel[l.cropSeason].en,
        l.landAreaHectares.toFixed(2),
        l.sanctionedAmount.toFixed(0),
        l.drawnAmount.toFixed(0),
        l.repaidAmount.toFixed(0),
        l.outstandingAmount.toFixed(0),
        `${l.interestRate}%`,
        l.dueDate,
        l.status,
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [39, 174, 96] },
      didParseCell: rightAlignAmountColumns(5, 6, 7, 8),
    });

    const sigNames = getSignatoryNames(society);
    const finalY = (doc as any).lastAutoTable.finalY + 10;
    addSignatureBlock(doc, font, ['Secretary / Manager', 'President / Chairman'], finalY, undefined,
      [sigNames.secretary, sigNames.president]);
    addPageNumbers(doc, font, society?.name);
    doc.save(pdfFileName('KCC_CropLoan', society));
  };

  const active = enrichedLoans.filter(l => l.status === 'active');
  const overdue = enrichedLoans.filter(l => l.status === 'overdue');
  const repaid = enrichedLoans.filter(l => l.status === 'repaid');
  const totalOutstanding = enrichedLoans.reduce((s, l) => s + l.outstandingAmount, 0);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold">{hi ? 'KCC / फसल ऋण' : 'KCC / Crop Loan'}</h1>
          <p className="text-muted-foreground text-sm">{hi ? 'किसान क्रेडिट कार्ड ऋण प्रबंधन (PACS)' : 'Kisan Credit Card Loan Management (PACS)'}</p>
        </div>
        <div className="flex gap-2">
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" onClick={handlePDF}><Download className="h-4 w-4 mr-2" />PDF</Button>
            <Button variant="outline" onClick={handleExcel}><FileSpreadsheet className="h-4 w-4 mr-2" />Excel</Button>
            <Button variant="outline" onClick={handleCSV}><FileSpreadsheet className="h-4 w-4 mr-2" />CSV</Button>
            {loans.length > 0 && <Button variant="outline" onClick={() => ledgerPdf(society, allLedgers(), 'KCL', 'KCC_Ledger')}><BookOpen className="h-4 w-4 mr-2" />{hi ? 'खाता-बही PDF' : 'Ledger PDF'}</Button>}
            {loans.length > 0 && <Button variant="outline" onClick={() => ledgerExcel(allLedgers(), 'KCC_Ledger', 'KCC Ledger')}><FileSpreadsheet className="h-4 w-4 mr-2" />{hi ? 'खाता-बही Excel' : 'Ledger Excel'}</Button>}
          </div>
          <Button onClick={() => { setForm(emptyForm); setErrors({}); setShowDialog(true); }}>
            <Plus className="h-4 w-4 mr-2" />{hi ? 'नया ऋण' : 'New Loan'}
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'कुल बकाया' : 'Total Outstanding'}</p>
          <p className="font-bold text-lg text-amber-700">{fmt(totalOutstanding)}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'सक्रिय' : 'Active'}</p>
          <p className="font-bold text-lg text-yellow-700">{active.length}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'अतिदेय' : 'Overdue'}</p>
          <p className="font-bold text-lg text-red-700">{overdue.length}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'चुकाया' : 'Repaid'}</p>
          <p className="font-bold text-lg text-green-700">{repaid.length}</p>
        </CardContent></Card>
      </div>

      <Tabs defaultValue="active">
        <TabsList>
          <TabsTrigger value="active">{hi ? 'सक्रिय' : 'Active'} ({active.length})</TabsTrigger>
          <TabsTrigger value="overdue" className="text-red-600">{hi ? 'अतिदेय' : 'Overdue'} ({overdue.length})</TabsTrigger>
          <TabsTrigger value="repaid">{hi ? 'चुकाया' : 'Repaid'} ({repaid.length})</TabsTrigger>
          <TabsTrigger value="all">{hi ? 'सभी' : 'All'}</TabsTrigger>
        </TabsList>

        {(['active', 'overdue', 'repaid', 'all'] as const).map(tab => {
          const tabData = tab === 'all' ? enrichedLoans
            : tab === 'active' ? active
            : tab === 'overdue' ? overdue
            : repaid;

          return (
            <TabsContent key={tab} value={tab}>
              <Card>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{hi ? 'ऋण सं.' : 'Loan No.'}</TableHead>
                          <TableHead>{hi ? 'सदस्य' : 'Member'}</TableHead>
                          <TableHead>{hi ? 'फसल / मौसम' : 'Crop / Season'}</TableHead>
                          <TableHead className="text-right">{hi ? 'स्वीकृत' : 'Sanctioned'}</TableHead>
                          <TableHead className="text-right">{hi ? 'बकाया' : 'Outstanding'}</TableHead>
                          <TableHead className="text-right">{hi ? 'दर' : 'Rate'}</TableHead>
                          <TableHead>{hi ? 'देय तिथि' : 'Due Date'}</TableHead>
                          <TableHead className="text-center">{hi ? 'स्थिति' : 'Status'}</TableHead>
                          {tab !== 'repaid' && <TableHead />}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {tabData.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} className="text-center text-muted-foreground py-8">
                              <Wheat className="h-8 w-8 mx-auto mb-2 opacity-30" />
                              {hi ? 'कोई ऋण नहीं' : 'No loans'}
                            </TableCell>
                          </TableRow>
                        ) : tabData.map(l => (
                          <TableRow key={l.id} className={l.status === 'overdue' ? 'bg-red-50' : ''}>
                            <TableCell className="font-mono text-xs">
                              <button type="button" className="inline-flex items-center gap-1 text-primary hover:underline" title={hi ? 'ऋण खाता-बही' : 'Loan ledger'} onClick={() => setLedgerLoan(l)}><BookOpen className="h-3.5 w-3.5" />{l.loanNo}</button>
                            </TableCell>
                            <TableCell className="font-medium">{l.memberName}</TableCell>
                            <TableCell>
                              <div>{l.cropName}</div>
                              <span className={`px-1.5 py-0.5 rounded text-xs ${seasonLabel[l.cropSeason].color}`}>
                                {hi ? seasonLabel[l.cropSeason].hi : seasonLabel[l.cropSeason].en}
                              </span>
                            </TableCell>
                            <TableCell className="text-right font-mono">{fmt(l.sanctionedAmount)}</TableCell>
                            <TableCell className="text-right font-mono font-semibold">{fmt(l.outstandingAmount)}</TableCell>
                            <TableCell className="text-right">{l.interestRate}%</TableCell>
                            <TableCell className={l.status === 'overdue' ? 'text-red-600 font-medium' : ''}>{l.dueDate}</TableCell>
                            <TableCell className="text-center">
                              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColor[l.status]}`}>
                                {l.status === 'active' ? (hi ? 'सक्रिय' : 'Active')
                                  : l.status === 'overdue' ? (hi ? 'अतिदेय' : 'Overdue')
                                  : (hi ? 'चुकाया' : 'Repaid')}
                              </span>
                            </TableCell>
                            {tab !== 'repaid' && (
                              <TableCell>
                                {l.outstandingAmount > 0 && (
                                  <div className="flex items-center gap-1">
                                    <RepayButton loan={l} hi={hi} due={dueOf(l.id)} onRepay={handleRepayment} />
                                    {(() => {
                                      const share = kccShare(l);
                                      return <WhatsAppShareButton kind="kcc" iconOnly hi={hi} phone={share.phone} message={share.message} />;
                                    })()}
                                  </div>
                                )}
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          );
        })}
      </Tabs>

      {/* New Loan Dialog */}
      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'नया KCC ऋण' : 'New KCC Loan'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>{hi ? 'सदस्य' : 'Member'} *</Label>
              <Select value={form.memberId} onValueChange={v => {
                const m = activeMembers.find(m => m.id === v);
                setForm(p => ({ ...p, memberId: v, memberName: m?.name || '' }));
              }}>
                <SelectTrigger><SelectValue placeholder={hi ? 'सदस्य चुनें' : 'Select member'} /></SelectTrigger>
                <SelectContent>
                  {activeMembers.map(m => <SelectItem key={m.id} value={m.id}>{m.name} ({m.memberId})</SelectItem>)}
                </SelectContent>
              </Select>
              {errors.memberName && <p className="text-xs text-red-600 mt-1">{errors.memberName}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{hi ? 'फसल का नाम' : 'Crop Name'} *</Label>
                <Input value={form.cropName} onChange={e => setForm(p => ({ ...p, cropName: e.target.value }))} placeholder={hi ? 'जैसे: गेहूं, धान' : 'e.g. Wheat, Paddy'} />
                {errors.cropName && <p className="text-xs text-red-600 mt-1">{errors.cropName}</p>}
              </div>
              <div>
                <Label>{hi ? 'मौसम' : 'Season'}</Label>
                <Select value={form.cropSeason} onValueChange={v => setForm(p => ({ ...p, cropSeason: v as CropSeasonType }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="kharif">{hi ? 'खरीफ (जून-नवंबर)' : 'Kharif (Jun-Nov)'}</SelectItem>
                    <SelectItem value="rabi">{hi ? 'रबी (नवंबर-मार्च)' : 'Rabi (Nov-Mar)'}</SelectItem>
                    <SelectItem value="zaid">{hi ? 'जायद (मार्च-जून)' : 'Zaid (Mar-Jun)'}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{hi ? 'भूमि (हेक्टेयर)' : 'Land (Hectares)'}</Label>
                <Input type="number" step="0.01" value={form.landAreaHectares} onChange={e => setForm(p => ({ ...p, landAreaHectares: e.target.value }))} placeholder="1.50" />
              </div>
              <div>
                <Label>{hi ? 'ब्याज दर %' : 'Interest Rate %'}</Label>
                <Input type="number" step="0.5" value={form.interestRate} onChange={e => setForm(p => ({ ...p, interestRate: e.target.value }))} />
              </div>
              <div>
                <Label>{hi ? 'स्वीकृत राशि' : 'Sanctioned Amount'} *</Label>
                <Input type="number" value={form.sanctionedAmount} onChange={e => setForm(p => ({ ...p, sanctionedAmount: e.target.value }))} />
                {errors.sanctionedAmount && <p className="text-xs text-red-600 mt-1">{errors.sanctionedAmount}</p>}
              </div>
              <div>
                <Label>{hi ? 'आहरित राशि' : 'Drawn Amount'}</Label>
                <Input type="number" value={form.drawnAmount} onChange={e => setForm(p => ({ ...p, drawnAmount: e.target.value }))} placeholder={hi ? 'स्वीकृत राशि जितना' : 'Same as sanctioned'} />
              </div>
              <div>
                <Label>{hi ? 'वितरण तिथि' : 'Disbursement Date'} *</Label>
                <Input type="date" value={form.disbursementDate} onChange={e => setForm(p => ({ ...p, disbursementDate: e.target.value }))} />
                {errors.disbursementDate && <p className="text-xs text-red-600 mt-1">{errors.disbursementDate}</p>}
              </div>
              <div>
                <Label>{hi ? 'देय तिथि' : 'Due Date'} *</Label>
                <Input type="date" value={form.dueDate} onChange={e => setForm(p => ({ ...p, dueDate: e.target.value }))} />
                {errors.dueDate && <p className="text-xs text-red-600 mt-1">{errors.dueDate}</p>}
              </div>
            </div>
            <div>
              <Label>{hi ? 'टिप्पणी' : 'Narration'}</Label>
              <Input value={form.narration} onChange={e => setForm(p => ({ ...p, narration: e.target.value }))} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
              <Button onClick={handleSave}>{hi ? 'सहेजें' : 'Save'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <LedgerDialog table={ledgerTable} hi={hi} onClose={() => setLedgerLoan(null)}
        onPdf={() => ledgerTable && ledgerPdf(society, [ledgerTable], 'KCL', `KCC_Ledger_${ledgerLoan?.loanNo ?? ''}`)}
        onExcel={() => ledgerTable && ledgerExcel([ledgerTable], `KCC_Ledger_${ledgerLoan?.loanNo ?? ''}`, 'KCC Ledger')} />
    </div>
  );
}

function RepayButton({ loan, hi, due, onRepay }: { loan: KccLoan; hi: boolean; due: LoanInterestDue; onRepay: (id: string, total: number, interest: number, mode: 'cash' | 'bank', date: string) => void }) {
  const [open, setOpen] = useState(false);
  const [amt, setAmt] = useState('');
  const [interest, setInterest] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(() => todayStr());
  const total = Number(amt) || 0;
  const int = Number(interest) || 0;
  const principal = Math.max(0, total - int);

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {hi ? 'चुकौती' : 'Repay'}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{hi ? 'चुकौती दर्ज करें' : 'Record Repayment'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{hi ? 'बकाया:' : 'Outstanding:'} <strong>{loan.outstandingAmount.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' })}</strong></p>
            {due.receivable > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                <span>
                  {hi ? 'इस ऋण पर प्राप्य ब्याज' : 'Accrued interest receivable'}: <strong>₹{due.receivable.toLocaleString('en-IN')}</strong>
                  {due.reserve > 0 && <> ({hi ? 'अतिदेय' : 'overdue'} ₹{due.reserve.toLocaleString('en-IN')})</>}
                </span>
                <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setInterest(String(due.receivable))}>
                  {hi ? 'प्राप्य ब्याज भरें' : 'Fill accrued interest'}
                </Button>
              </div>
            )}
            <div>
              <Label>{hi ? 'कुल चुकौती राशि' : 'Total Repayment Amount'}</Label>
              <Input type="number" value={amt} onChange={e => setAmt(e.target.value)} />
            </div>
            <div>
              <Label>{hi ? 'इसमें ब्याज (वैकल्पिक)' : 'Of which interest (optional)'}</Label>
              <Input type="number" value={interest} onChange={e => setInterest(e.target.value)} max={total} placeholder="0" />
              {total > 0 && <p className="text-xs text-muted-foreground mt-1">{hi ? 'मूलधन' : 'Principal'}: ₹{principal.toLocaleString('en-IN')} · {hi ? 'ब्याज' : 'Interest'}: ₹{int.toLocaleString('en-IN')}</p>}
            </div>
            <div>
              <Label>{hi ? 'भुगतान विधि' : 'Payment mode'}</Label>
              <select value={mode} onChange={e => setMode(e.target.value as 'cash' | 'bank')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
                <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
              </select>
            </div>
            <div>
              <Label>{hi ? 'तिथि' : 'Date'}</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button disabled={!(total > 0) || int > total} onClick={() => { onRepay(loan.id, total, int, mode, date); setOpen(false); setAmt(''); setInterest(''); }}>
                {hi ? 'सहेजें व पोस्ट करें' : 'Save & Post'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
