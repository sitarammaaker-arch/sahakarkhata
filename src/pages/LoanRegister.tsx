import React, { useState, useMemo } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import EmptyState from '@/components/EmptyState';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Plus, Download, Search, Edit, Trash2, Landmark, AlertTriangle, CheckCircle, Clock, BookOpen, FileSpreadsheet, UserCheck, X } from 'lucide-react';
import { LedgerDialog } from '@/components/registers/LedgerDialog';
import { loanLedger, memberLoanLedgerInput } from '@/lib/registers/subsidiaryLedgers';
import { loanLedgerTable } from '@/lib/registers/ledgerTables';
import { ledgerExcel, ledgerPdf } from '@/lib/registers/ledgerExport';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { generateLoanRegisterPDF } from '@/lib/pdfLazy';
import { loanOutstanding } from '@/lib/memberSnapshot';
import { loanInterestDue, type LoanInterestDue } from '@/lib/loans/interestAccrual';
import { useLoanAccruals } from '@/hooks/useLoanAccruals';
import { useLoanRepayment } from '@/hooks/useLoanRepayment';
import { effectiveLoanStatus } from '@/lib/loans/interestAccrual';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import type { Loan, LoanType, LoanStatus, LoanSurety } from '@/types';
import { loanSureties, normalizeSureties, suretyProblem, suretyRegisterTable, suretyExposureTable, suretySummary } from '@/lib/loans/sureties';
import { WhatsAppShareButton } from '@/components/WhatsAppShareButton';
import { loanReminderMessage } from '@/lib/whatsappReminders';
import { useOpenOnNew } from '@/hooks/useOpenOnNew';
import { canHoldShares } from '@/lib/members/shareRules';
import { loanExposureBase } from '@/lib/loanExposure';

const EMPTY_FORM = {
  memberId: '',
  loanType: 'short-term' as LoanType,
  purpose: '',
  amount: '',
  interestRate: '',
  disbursementDate: todayStr(),
  dueDate: '',
  repaidAmount: '',
  status: 'active' as LoanStatus,
  security: '',
  sureties: [] as LoanSurety[],
  monthlyInstallment: '',
};

/** Select value for a surety who is not a member (typed name). */
const OUTSIDE = '__outside__';

interface LoanFormProps {
  form: typeof EMPTY_FORM;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY_FORM>>;
  hi: boolean;
  members: import('@/types').Member[];
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

const LoanForm: React.FC<LoanFormProps> = ({ form, setForm, hi, members, onSubmit, onCancel }) => (
  <form onSubmit={onSubmit} className="space-y-4">
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1 col-span-2">
        <Label>{hi ? 'सदस्य *' : 'Member *'}</Label>
        <Select value={form.memberId} onValueChange={v => setForm(f => ({ ...f, memberId: v }))}>
          <SelectTrigger><SelectValue placeholder={hi ? 'सदस्य चुनें' : 'Select member'} /></SelectTrigger>
          <SelectContent>
            {members.map(m => <SelectItem key={m.id} value={m.id}>{m.memberId} — {m.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {/* A member needs a nominee, share capital and receipts — made on the Members page, not inline. */}
        <a href="/members" className="text-xs text-primary underline">{hi ? 'सदस्य सूची में नहीं? सदस्य पेज पर नया सदस्य जोड़ें →' : 'Not in the list? Add the member on the Members page →'}</a>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'ऋण प्रकार' : 'Loan Type'}</Label>
        <Select value={form.loanType} onValueChange={v => setForm(f => ({ ...f, loanType: v as LoanType }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="short-term">{hi ? 'अल्पकालीन' : 'Short-term'}</SelectItem>
            <SelectItem value="medium-term">{hi ? 'मध्यकालीन' : 'Medium-term'}</SelectItem>
            <SelectItem value="long-term">{hi ? 'दीर्घकालीन' : 'Long-term'}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'ब्याज दर (% वार्षिक)' : 'Interest Rate (% p.a.)'}</Label>
        <Input type="number" step="0.01" value={form.interestRate} onChange={e => setForm(f => ({ ...f, interestRate: e.target.value }))} placeholder="12" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'राशि (₹) *' : 'Amount (₹) *'}</Label>
        <Input type="number" min="0" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="50000" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'चुकाई गई राशि (₹)' : 'Repaid Amount (₹)'}</Label>
        <Input type="number" min="0" value={form.repaidAmount} onChange={e => setForm(f => ({ ...f, repaidAmount: e.target.value }))} placeholder="0" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'वितरण तिथि *' : 'Disbursement Date *'}</Label>
        <Input type="date" value={form.disbursementDate} onChange={e => setForm(f => ({ ...f, disbursementDate: e.target.value }))} />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'देय तिथि *' : 'Due Date *'}</Label>
        <Input type="date" value={form.dueDate} onChange={e => setForm(f => ({ ...f, dueDate: e.target.value }))} />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'मासिक किस्त — मूलधन (₹)' : 'Monthly instalment — principal (₹)'}</Label>
        <Input type="number" min="0" step="0.01" value={form.monthlyInstallment} onChange={e => setForm(f => ({ ...f, monthlyInstallment: e.target.value }))} placeholder={hi ? 'खाली = बराबर किस्तें' : 'blank = equal instalments'} />
        <p className="text-[11px] text-muted-foreground">{hi ? 'वसूली सूची इसी किस्त से बनती है; ब्याज अलग से जुड़ता है। खाली छोड़ने पर ऋण को देय तिथि तक बराबर किस्तों में बाँटा जाता है।' : 'The recovery list uses this instalment; interest is added separately. Left blank, the loan is spread in equal instalments up to its due date.'}</p>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'स्थिति' : 'Status'}</Label>
        <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v as LoanStatus }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">{hi ? 'सक्रिय' : 'Active'}</SelectItem>
            <SelectItem value="overdue">{hi ? 'बकाया' : 'Overdue'}</SelectItem>
            <SelectItem value="cleared">{hi ? 'चुकता' : 'Cleared'}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1 col-span-2">
        <Label>{hi ? 'उद्देश्य' : 'Purpose'}</Label>
        <Input value={form.purpose} onChange={e => setForm(f => ({ ...f, purpose: e.target.value }))} placeholder={hi ? 'ऋण उद्देश्य' : 'Loan purpose'} />
      </div>
      <div className="space-y-1 col-span-2">
        <Label>{hi ? 'सुरक्षा / जमानत' : 'Security / Collateral'}</Label>
        <Textarea rows={2} value={form.security} onChange={e => setForm(f => ({ ...f, security: e.target.value }))} placeholder={hi ? 'भूमि, संपत्ति आदि' : 'Land, property, etc.'} />
      </div>
      {/* Sureties (guarantors): a member, or a named person outside the society. Kept on the loan (column 169). */}
      <div className="space-y-2 col-span-2">
        <Label>{hi ? 'ज़मानतदार' : 'Sureties (guarantors)'}</Label>
        {form.sureties.map((sv, i) => {
          const setRow = (patch: Partial<LoanSurety>) => setForm(f => ({ ...f, sureties: f.sureties.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
          const outside = !sv.memberId;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select value={sv.memberId || OUTSIDE} onValueChange={v => setRow(v === OUTSIDE ? { memberId: undefined } : { memberId: v, name: '' })}>
                <SelectTrigger className="w-full sm:w-64"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={OUTSIDE}>{hi ? '— सदस्य नहीं (नाम लिखें) —' : '— Not a member (type the name) —'}</SelectItem>
                  {members.filter(m => m.id !== form.memberId).map(m => <SelectItem key={m.id} value={m.id}>{m.memberId} — {m.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {outside && <Input className="flex-1 min-w-[10rem]" value={sv.name} onChange={e => setRow({ name: e.target.value })} placeholder={hi ? 'ज़मानतदार का नाम' : 'Surety name'} />}
              <Button type="button" variant="ghost" size="icon" title={hi ? 'हटाएँ' : 'Remove'} onClick={() => setForm(f => ({ ...f, sureties: f.sureties.filter((_, j) => j !== i) }))}><X className="h-4 w-4" /></Button>
            </div>
          );
        })}
        <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => setForm(f => ({ ...f, sureties: [...f.sureties, { name: '' }] }))}><Plus className="h-4 w-4" />{hi ? 'ज़मानतदार जोड़ें' : 'Add a surety'}</Button>
        <p className="text-[11px] text-muted-foreground">{hi ? 'कितने ज़मानतदार चाहिए, यह आपकी उपविधि और ऋण नियम तय करते हैं — app कोई संख्या लागू नहीं करता।' : 'How many sureties a loan needs is set by your bye-laws and loan rules — the app does not enforce a number.'}</p>
      </div>
    </div>
    <div className="flex justify-end gap-2 pt-2">
      <Button type="button" variant="outline" onClick={onCancel}>{hi ? 'रद्द' : 'Cancel'}</Button>
      <Button type="submit">{hi ? 'सहेजें' : 'Save'}</Button>
    </div>
  </form>
);

const LoanRegister: React.FC = () => {
  const { language } = useLanguage();
  const { members, loans, addLoan, updateLoan, deleteLoan, society, getTrialBalance, vouchers, accounts } = useData();
  // H2-2: each loan's open accrued interest (069 rows with a live journal − live repayments).
  const { accruals, ready: accrualsReady } = useLoanAccruals();   // LOAN-03
  const dueOf = (loanId: string): LoanInterestDue => loanInterestDue(loanId, accruals, vouchers);
  // Loan Ledger: disbursement + live repayment vouchers + live interest accruals (same sources as dueOf).
  const isIncome = (id: string) => accounts.find(a => a.id === id)?.type === 'income';
  const ledgerTableOf = (l: Loan) => loanLedgerTable(loanLedger(memberLoanLedgerInput(l), vouchers, accruals, isIncome),
    { loanNo: l.loanNo, memberName: members.find(m => m.id === l.memberId)?.name ?? l.memberId, kind: 'Member loan', recordedOutstanding: loanOutstanding(l) });
  const [ledgerLoan, setLedgerLoan] = useState<Loan | null>(null);
  const ledgerTable = ledgerLoan ? ledgerTableOf(ledgerLoan) : null;
  const allLedgers = () => loans.filter(l => !l.isDeleted).sort((a, b) => a.loanNo.localeCompare(b.loanNo)).map(ledgerTableOf);
  const { user } = useAuth();
  const { toast } = useToast();
  const hi = language === 'hi';

  // Record a loan repayment — the one posting routine, shared with the monthly recovery (hooks/useLoanRepayment.ts).
  const recordRepayment = useLoanRepayment(dueOf, accrualsReady);
  const approvedMembers = useMemo(() => members.filter(m => !m.approvalStatus || m.approvalStatus === 'approved'), [members]);
  // A new loan only for a live member (the edit form and the PDF keep every approved member's name).
  const lendableMembers = useMemo(() => members.filter(canHoldShares), [members]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [isAddOpen, setIsAddOpen] = useState(false);
  useOpenOnNew(() => { setForm(EMPTY_FORM); setIsAddOpen(true); });   // ＋ नई entry → ऋण
  const [editLoan, setEditLoan] = useState<Loan | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const fmt = (n: number) => new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);
  const getMemberName = (id: string) => members.find(m => m.id === id)?.name || id;

  // One overdue rule for the whole app (due date passed, or marked) — the accrual uses it too.
  const today = todayStr();
  const statusOf = (l: Loan) => effectiveLoanStatus(l, today);
  const filtered = loans.filter(l => {
    const memberName = getMemberName(l.memberId).toLowerCase();
    const matchSearch = memberName.includes(search.toLowerCase()) || l.loanNo.toLowerCase().includes(search.toLowerCase());
    const matchStatus = statusFilter === 'all' || statusOf(l) === statusFilter;
    return matchSearch && matchStatus;
  });

  const totalDisbursed = loans.reduce((s, l) => s + l.amount, 0);
  const totalOutstanding = loans.filter(l => l.status !== 'cleared').reduce((s, l) => s + loanOutstanding(l), 0);
  const overdueCount = loans.filter(l => statusOf(l) === 'overdue').length;
  const activeCount = loans.filter(l => statusOf(l) === 'active').length;

  // P3-2: loan-exposure ceiling — total loans should not exceed 10× (share capital + reserves).
  // Not an Act section (Haryana s.32 = first committee); legacy "sec32" names kept.
  // Share Capital accounts: 1101–1103 (parentId 1100); Reserve accounts: parentId 1200
  const sec32Limit = (() => {
    // One formula with the Dashboard checklist (lib/loanExposure, RULE 2); ledgers in a sub-group count.
    return loanExposureBase(getTrialBalance(), accounts);
  })();
  const sec32Breach = sec32Limit.base > 0 && totalOutstanding > sec32Limit.limit;

  // The form says why a surety list cannot be saved (the data layer refuses it too).
  const suretyError = (borrowerId: string, list: LoanSurety[]): boolean => {
    const p = suretyProblem(borrowerId, list);
    if (!p) return false;
    toast({
      title: hi ? 'ज़मानतदार ठीक करें' : 'Fix the sureties',
      description: p === 'self' ? (hi ? 'ऋणी अपना ही ज़मानतदार नहीं हो सकता।' : 'The borrower cannot be their own surety.')
        : p === 'duplicate' ? (hi ? 'एक ही सदस्य दो बार ज़मानतदार नहीं हो सकता।' : 'The same member cannot be a surety twice.')
        : (hi ? 'जो ज़मानतदार सदस्य नहीं है उसका नाम भरें।' : 'Enter the name of a surety who is not a member.'),
      variant: 'destructive',
    });
    return true;
  };

  // The data layer refuses this too; the form says it first.
  const instalmentError = (): boolean => {
    if (!(Number(form.monthlyInstallment) > Number(form.amount) + 0.005)) return false;
    toast({ title: hi ? 'मासिक किस्त ऋण राशि से ज़्यादा नहीं हो सकती' : 'The monthly instalment cannot be more than the loan amount', variant: 'destructive' });
    return true;
  };

  // Surety register: loan-wise and surety-wise, from the loans on screen (live loans only).
  const [suretyOpen, setSuretyOpen] = useState(false);
  const [suretyView, setSuretyView] = useState<'loan' | 'surety'>('loan');
  const memberOf = (id: string) => { const m = members.find(x => x.id === id); return m ? { memberNo: m.memberId, name: m.name } : undefined; };
  const suretyTable = suretyView === 'loan' ? suretyRegisterTable(loans, memberOf) : suretyExposureTable(loans, memberOf);
  const suretyCounts = suretySummary(loans);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.memberId || !form.amount || !form.dueDate) {
      toast({ title: hi ? 'कृपया आवश्यक फ़ील्ड भरें' : 'Please fill required fields', variant: 'destructive' });
      return;
    }
    if ((Number(form.repaidAmount) || 0) > Number(form.amount) + 0.005) {
      toast({ title: hi ? 'चुकाई गई राशि ऋण राशि से ज़्यादा नहीं हो सकती' : 'Repaid amount cannot exceed the loan amount', variant: 'destructive' });
      return;
    }
    if (suretyError(form.memberId, form.sureties)) return;
    if (instalmentError()) return;
    const created = addLoan({
      sureties: normalizeSureties(form.sureties),
      monthlyInstallment: Number(form.monthlyInstallment) > 0 ? Number(form.monthlyInstallment) : null,
      memberId: form.memberId,
      loanType: form.loanType,
      purpose: form.purpose,
      amount: Number(form.amount),
      interestRate: Number(form.interestRate) || 0,
      disbursementDate: form.disbursementDate,
      dueDate: form.dueDate,
      repaidAmount: Number(form.repaidAmount) || 0,
      status: form.status,
      security: form.security,
    });
    if (!created.id) return;   // refused (FY lock / not a live member) — the context said why; keep the form
    toast({ title: hi ? 'ऋण जोड़ा गया' : 'Loan added' });
    setForm(EMPTY_FORM);
    setIsAddOpen(false);
  };

  const handleEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editLoan) return;
    if ((Number(form.repaidAmount) || 0) > Number(form.amount) + 0.005) {
      toast({ title: hi ? 'चुकाई गई राशि ऋण राशि से ज़्यादा नहीं हो सकती' : 'Repaid amount cannot exceed the loan amount', variant: 'destructive' });
      return;
    }
    if (suretyError(form.memberId, form.sureties)) return;
    if (instalmentError()) return;
    updateLoan(editLoan.id, {
      sureties: normalizeSureties(form.sureties),
      monthlyInstallment: Number(form.monthlyInstallment) > 0 ? Number(form.monthlyInstallment) : null,
      memberId: form.memberId,
      loanType: form.loanType,
      purpose: form.purpose,
      amount: Number(form.amount),
      interestRate: Number(form.interestRate) || 0,
      disbursementDate: form.disbursementDate,
      dueDate: form.dueDate,
      repaidAmount: Number(form.repaidAmount) || 0,
      status: form.status,
      security: form.security,
    }, {
      // NEW-08: say "updated" only once the cloud write landed (a refusal shows DataContext's own red toast).
      onSaved: () => toast({ title: hi ? 'ऋण अपडेट किया गया' : 'Loan updated' }),
    });
    setEditLoan(null);
  };

  const openEdit = (l: Loan) => {
    setEditLoan(l);
    setForm({
      memberId: l.memberId,
      loanType: l.loanType,
      purpose: l.purpose,
      amount: String(l.amount),
      interestRate: String(l.interestRate),
      disbursementDate: l.disbursementDate,
      dueDate: l.dueDate,
      repaidAmount: String(l.repaidAmount),
      status: l.status,
      security: l.security,
      sureties: loanSureties(l),
      monthlyInstallment: Number(l.monthlyInstallment) > 0 ? String(l.monthlyInstallment) : '',
    });
  };

  const statusBadge = (s: LoanStatus) => {
    if (s === 'active') return <Badge className="bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300">{hi ? 'सक्रिय' : 'Active'}</Badge>;
    if (s === 'cleared') return <Badge className="bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300">{hi ? 'चुकता' : 'Cleared'}</Badge>;
    return <Badge className="bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300">{hi ? 'बकाया' : 'Overdue'}</Badge>;
  };

  // WhatsApp reminder — the same outstanding / interest due / overdue rule this row shows.
  const LOAN_TYPE_HI: Record<string, string> = { 'short-term': 'अल्पकालीन', 'medium-term': 'मध्यकालीन', 'long-term': 'दीर्घकालीन' };
  const loanShare = (l: Loan) => {
    const member = members.find(m => m.id === l.memberId);
    return {
      phone: member?.phone,
      message: loanReminderMessage({
        memberName: member?.name, societyName: society.nameHi || society.name, loanNo: l.loanNo, kind: 'loan',
        label: LOAN_TYPE_HI[l.loanType], outstanding: loanOutstanding(l), interestDue: dueOf(l.id).receivable,
        dueDate: l.dueDate ? fmtDate(l.dueDate) : undefined, overdue: statusOf(l) === 'overdue',
      }),
    };
  };

  const loanTypeLabel = (t: LoanType) => {
    if (t === 'short-term') return hi ? 'अल्पकालीन' : 'Short-term';
    if (t === 'medium-term') return hi ? 'मध्यकालीन' : 'Medium-term';
    return hi ? 'दीर्घकालीन' : 'Long-term';
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Landmark className="h-7 w-7 text-primary" />
            {hi ? 'ऋण रजिस्टर' : 'Loan Register'}
          </h1>
          <p className="text-muted-foreground">{hi ? 'सदस्य ऋण का पूर्ण विवरण' : 'Complete record of member loans'}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-2" onClick={() => generateLoanRegisterPDF(loans.map(l => ({ ...l, status: statusOf(l) })), approvedMembers, society)}>
            <Download className="h-4 w-4" />PDF
          </Button>
          {loans.length > 0 && (
            <>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => ledgerPdf(society, allLedgers(), 'LNL', 'Loan_Ledger')}><BookOpen className="h-4 w-4" />{hi ? 'खाता-बही PDF' : 'Ledger PDF'}</Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => ledgerExcel(allLedgers(), 'Loan_Ledger', 'Loan Ledger')}><FileSpreadsheet className="h-4 w-4" />{hi ? 'खाता-बही Excel' : 'Ledger Excel'}</Button>
              <Button variant="outline" size="sm" className="gap-2" onClick={() => { setSuretyView('loan'); setSuretyOpen(true); }}><UserCheck className="h-4 w-4" />{hi ? 'ज़मानतदार रजिस्टर' : 'Surety Register'}</Button>
            </>
          )}
          <Button size="sm" className="gap-2" onClick={() => { setForm(EMPTY_FORM); setIsAddOpen(true); }}>
            <Plus className="h-4 w-4" />{hi ? 'नया ऋण' : 'New Loan'}
          </Button>
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="bg-primary/10 border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल वितरित' : 'Total Disbursed'}</p>
            <p className="text-lg font-bold text-primary">{fmt(totalDisbursed)}</p>
          </CardContent>
        </Card>
        <Card className="bg-amber-50 border-amber-200 dark:bg-amber-900/20 dark:border-amber-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'बकाया राशि' : 'Outstanding'}</p>
            <p className="text-lg font-bold text-amber-700 dark:text-amber-300">{fmt(totalOutstanding)}</p>
          </CardContent>
        </Card>
        <Card className="bg-blue-50 border-blue-200 dark:bg-blue-900/20 dark:border-blue-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'सक्रिय ऋण' : 'Active Loans'}</p>
            <p className="text-2xl font-bold text-blue-700 dark:text-blue-300">{activeCount}</p>
          </CardContent>
        </Card>
        <Card className="bg-red-50 border-red-200 dark:bg-red-900/20 dark:border-red-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'अतिदेय' : 'Overdue'}</p>
            <p className="text-2xl font-bold text-red-700 dark:text-red-300">{overdueCount}</p>
          </CardContent>
        </Card>
      </div>

      {/* P3-2: loan-exposure ceiling alert */}
      {sec32Breach && (
        <div className="flex items-start gap-3 p-4 rounded-lg border-2 border-destructive bg-destructive/5">
          <AlertTriangle className="h-5 w-5 text-destructive mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-semibold text-destructive">
              {hi ? 'ऋण सीमा पार — स्वामित्व निधि के 10 गुना से अधिक' : 'Loan Limit Exceeded — above 10× owned funds'}
            </p>
            <p className="text-sm text-destructive/80 mt-0.5">
              {hi
                ? `बकाया ऋण (${fmt(totalOutstanding)}) शेयर कैपिटल + रिज़र्व (${fmt(sec32Limit.base)}) के 10 गुना (${fmt(sec32Limit.limit)}) से अधिक है।`
                : `Outstanding loans (${fmt(totalOutstanding)}) exceed 10× of Share Capital + Reserves (${fmt(sec32Limit.limit)}). Base: Share Capital ${fmt(sec32Limit.shareCapital)} + Reserves ${fmt(sec32Limit.reserves)}.`}
            </p>
          </div>
        </div>
      )}
      {sec32Limit.base > 0 && !sec32Breach && totalOutstanding > sec32Limit.limit * 0.8 && (
        <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 text-sm">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
          <span className="text-amber-800 dark:text-amber-300">
            {hi
              ? `सावधान: बकाया ऋण (${fmt(totalOutstanding)}) 10× स्वामित्व निधि की सीमा (${fmt(sec32Limit.limit)}) के 80% से अधिक हो गया है।`
              : `Caution: Outstanding loans (${fmt(totalOutstanding)}) have crossed 80% of the 10× owned-funds limit (${fmt(sec32Limit.limit)}).`}
          </span>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder={hi ? 'ऋण खोजें...' : 'Search loans...'} value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{hi ? 'सभी' : 'All'}</SelectItem>
            <SelectItem value="active">{hi ? 'सक्रिय' : 'Active'}</SelectItem>
            <SelectItem value="overdue">{hi ? 'बकाया' : 'Overdue'}</SelectItem>
            <SelectItem value="cleared">{hi ? 'चुकता' : 'Cleared'}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <Card className="shadow-card">
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{hi ? 'ऋण सं.' : 'Loan No.'}</TableHead>
                <TableHead>{hi ? 'सदस्य' : 'Member'}</TableHead>
                <TableHead>{hi ? 'प्रकार' : 'Type'}</TableHead>
                <TableHead>{hi ? 'उद्देश्य' : 'Purpose'}</TableHead>
                <TableHead className="text-right">{hi ? 'राशि' : 'Amount'}</TableHead>
                <TableHead className="text-right">{hi ? 'ब्याज%' : 'Rate%'}</TableHead>
                <TableHead className="text-right">{hi ? 'चुकाया' : 'Repaid'}</TableHead>
                <TableHead className="text-right">{hi ? 'बकाया' : 'Outstanding'}</TableHead>
                <TableHead>{hi ? 'देय तिथि' : 'Due Date'}</TableHead>
                <TableHead>{hi ? 'स्थिति' : 'Status'}</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={11} className="py-4">
                    {loans.length === 0 ? (
                      <EmptyState
                        icon={Landmark}
                        title={hi ? 'अभी कोई ऋण दर्ज नहीं' : 'No loans yet'}
                        description={hi ? 'सदस्यों को दिए गए ऋण यहाँ दिखेंगे। पहला ऋण दर्ज करके शुरू करें।' : 'Loans given to members appear here. Record the first one to begin.'}
                        actionLabel={hi ? 'नया ऋण दर्ज करें' : 'Record first loan'}
                        onAction={() => { setForm(EMPTY_FORM); setIsAddOpen(true); }}
                      />
                    ) : (
                      <div className="text-center text-muted-foreground py-6">
                        <Landmark className="h-8 w-8 mx-auto mb-2 opacity-30" />
                        {hi ? 'खोज से कोई ऋण नहीं मिला' : 'No loans match your search'}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map(l => {
                  const outstanding = loanOutstanding(l);
                  return (
                    <TableRow key={l.id} className="hover:bg-muted/30">
                      <TableCell className="font-mono text-sm">{l.loanNo}</TableCell>
                      <TableCell className="font-medium">{getMemberName(l.memberId)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{loanTypeLabel(l.loanType)}</TableCell>
                      <TableCell className="text-sm max-w-[120px] truncate">{l.purpose || '—'}</TableCell>
                      <TableCell className="text-right font-semibold">{fmt(l.amount)}</TableCell>
                      <TableCell className="text-right">{l.interestRate}%</TableCell>
                      <TableCell className="text-right text-green-600">{fmt(l.repaidAmount)}</TableCell>
                      <TableCell className="text-right font-semibold text-red-600">{fmt(outstanding)}</TableCell>
                      <TableCell className="text-sm">{l.dueDate}</TableCell>
                      <TableCell>{statusBadge(statusOf(l))}</TableCell>
                      <TableCell>
                        <div className="flex gap-1 items-center">
                          {outstanding > 0.005 && <LoanRepayButton loan={l} hi={hi} due={dueOf(l.id)} onRepay={recordRepayment} />}
                          {outstanding > 0.005 && (() => {
                            const share = loanShare(l);
                            return <WhatsAppShareButton kind="loan" iconOnly hi={hi} phone={share.phone} message={share.message} />;
                          })()}
                          <Button variant="ghost" size="icon" title={hi ? 'ऋण खाता-बही' : 'Loan ledger'} onClick={() => setLedgerLoan(l)}><BookOpen className="h-4 w-4" /></Button>
                          <Button variant="ghost" size="icon" onClick={() => openEdit(l)}><Edit className="h-4 w-4" /></Button>
                          <Button variant="ghost" size="icon" className="text-destructive" onClick={() => setDeleteId(l.id)}><Trash2 className="h-4 w-4" /></Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Surety register */}
      <Dialog open={suretyOpen} onOpenChange={setSuretyOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader><DialogTitle>{hi ? suretyTable.titleHi : suretyTable.title}</DialogTitle></DialogHeader>
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={suretyView === 'loan' ? 'default' : 'outline'} onClick={() => setSuretyView('loan')}>{hi ? 'ऋण-वार' : 'Loan-wise'}</Button>
              <Button size="sm" variant={suretyView === 'surety' ? 'default' : 'outline'} onClick={() => setSuretyView('surety')}>{hi ? 'ज़मानतदार-वार' : 'Surety-wise'}</Button>
              {suretyTable.rowsEn.length > 0 && (
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" className="gap-1" onClick={() => ledgerPdf(society, [suretyTable], 'SUR', suretyView === 'loan' ? 'Surety_Register' : 'Surety_Register_Suretywise')}><Download className="h-4 w-4" />PDF</Button>
                  <Button variant="outline" size="sm" className="gap-1" onClick={() => ledgerExcel([suretyTable], suretyView === 'loan' ? 'Surety_Register' : 'Surety_Register_Suretywise', 'Surety Register')}><FileSpreadsheet className="h-4 w-4" />Excel</Button>
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{!hi ? suretyTable.subtitle : suretyView === 'loan' ? `${suretyCounts.liveLoans} चालू ऋण · ${suretyCounts.withoutSurety} बिना ज़मानतदार` : `चालू ऋणों पर ${suretyCounts.sureties} ज़मानतदार`}</p>
            <div className="max-h-[50vh] overflow-auto border rounded-md">
              {suretyTable.rowsEn.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">{suretyView === 'loan' ? (hi ? 'कोई चालू ऋण नहीं है।' : 'There are no live loans.') : (hi ? 'किसी चालू ऋण पर ज़मानतदार दर्ज नहीं है। ऋण को संपादित करके ज़मानतदार जोड़ें।' : 'No surety is recorded on any live loan. Edit a loan to add its sureties.')}</p>
              ) : (
                <Table>
                  <TableHeader><TableRow>
                    {suretyTable.columns.map((c, i) => <TableHead key={i} className={`px-2 ${c.num ? 'text-right' : ''}`}>{hi ? c.hi : c.en}</TableHead>)}
                  </TableRow></TableHeader>
                  <TableBody>
                    {suretyTable.rowsEn.map((r, i) => (
                      <TableRow key={i}>
                        {r.map((v, j) => <TableCell key={j} className={`px-2 text-sm ${suretyTable.columns[j].num ? 'text-right' : ''}`}>{typeof v === 'number' && suretyTable.columns[j].num && suretyTable.columns[j].en !== 'Loans' ? fmt(v) : (v === '— no surety recorded —' ? <span className="text-destructive">{hi ? '— ज़मानतदार दर्ज नहीं —' : v}</span> : v === 'Non-member' ? (hi ? 'सदस्य नहीं' : v) : v)}</TableCell>)}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
            <ul className="text-[11px] text-muted-foreground list-disc pl-4 space-y-0.5">
              {suretyTable.notes.map((n, i) => <li key={i}>{hi ? n.hi : n.en}</li>)}
            </ul>
          </div>
        </DialogContent>
      </Dialog>

      {/* Add Dialog */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'नया ऋण जोड़ें' : 'Add New Loan'}</DialogTitle>
          </DialogHeader>
          <LoanForm form={form} setForm={setForm} hi={hi} members={lendableMembers} onSubmit={handleAdd} onCancel={() => { setIsAddOpen(false); setForm(EMPTY_FORM); }} />
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={!!editLoan} onOpenChange={open => !open && setEditLoan(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'ऋण संपादित करें' : 'Edit Loan'} — {editLoan?.loanNo}</DialogTitle>
          </DialogHeader>
          <LoanForm form={form} setForm={setForm} hi={hi} members={approvedMembers} onSubmit={handleEdit} onCancel={() => setEditLoan(null)} />
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      <AlertDialog open={!!deleteId} onOpenChange={open => !open && setDeleteId(null)}>
        <AlertDialogContent>
          {(() => {
            const loanToDelete = loans.find(l => l.id === deleteId);
            const repaid = loanToDelete?.repaidAmount || 0;
            const hasRepayments = repaid > 0;
            return (
              <>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {hasRepayments
                      ? (hi ? 'यह ऋण नहीं हटाया जा सकता' : 'This loan cannot be deleted')
                      : (hi ? 'ऋण हटाएं?' : 'Delete loan?')}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {hasRepayments
                      ? (hi
                          ? `इस ऋण की ₹${repaid.toLocaleString('en-IN')} चुकौती दर्ज हो चुकी है। पहले "वाउचर" पेज से उन चुकौती रसीदों को रद्द करें, फिर ऋण मिटाएँ — ताकि बही मेल खाती रहे।`
                          : `Repayments of ₹${repaid.toLocaleString('en-IN')} are recorded against this loan. Cancel those repayment receipts on the Vouchers page first, then delete the loan, so the books stay consistent.`)
                      : (hi
                          ? 'इस ऋण की disbursement प्रविष्टि बही से उलट दी जाएगी (soft-cancel — "हटाए गए वाउचर" में उपलब्ध रहेगी)।'
                          : 'This loan\'s disbursement entry will be reversed in the books (soft-cancelled — still available under Deleted Vouchers).')}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{hasRepayments ? (hi ? 'ठीक है' : 'OK') : (hi ? 'रद्द' : 'Cancel')}</AlertDialogCancel>
                  {!hasRepayments && (
                    <AlertDialogAction className="bg-destructive" onClick={() => { if (deleteId) { deleteLoan(deleteId); setDeleteId(null); toast({ title: hi ? 'हटाया गया' : 'Deleted' }); } }}>
                      {hi ? 'हटाएं' : 'Delete'}
                    </AlertDialogAction>
                  )}
                </AlertDialogFooter>
              </>
            );
          })()}
        </AlertDialogContent>
      </AlertDialog>

      <LedgerDialog table={ledgerTable} hi={hi} onClose={() => setLedgerLoan(null)}
        onPdf={() => ledgerTable && ledgerPdf(society, [ledgerTable], 'LNL', `Loan_Ledger_${ledgerLoan?.loanNo ?? ''}`)}
        onExcel={() => ledgerTable && ledgerExcel([ledgerTable], `Loan_Ledger_${ledgerLoan?.loanNo ?? ''}`, 'Loan Ledger')} />
    </div>
  );
};

function LoanRepayButton({ loan, hi, due, onRepay }: { loan: Loan; hi: boolean; due: LoanInterestDue; onRepay: (loan: Loan, total: number, interest: number, mode: 'cash' | 'bank', date: string) => void }) {
  const [open, setOpen] = useState(false);
  const [amt, setAmt] = useState('');
  const [interest, setInterest] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(() => todayStr());
  const total = Number(amt) || 0;
  const int = Number(interest) || 0;
  const principal = Math.max(0, total - int);
  const outstanding = loanOutstanding(loan);
  const overPrincipal = principal > outstanding + 0.005;

  return (
    <>
      <Button variant="outline" size="sm" className="h-8" onClick={() => setOpen(true)}>{hi ? 'चुकौती' : 'Repay'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{hi ? 'चुकौती दर्ज करें' : 'Record Repayment'} — {loan.loanNo}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{hi ? 'बकाया:' : 'Outstanding:'} <strong>{outstanding.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' })}</strong></p>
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
              {overPrincipal && <p className="text-xs text-destructive mt-1">{hi ? 'मूलधन बकाया से ज़्यादा है — अतिरिक्त राशि ब्याज में लिखें या चुकौती कम करें।' : 'Principal exceeds outstanding — enter the extra as interest or reduce the repayment.'}</p>}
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
              <Button disabled={!(total > 0) || int > total || overPrincipal} onClick={() => { onRepay(loan, total, int, mode, date); setOpen(false); setAmt(''); setInterest(''); }}>
                {hi ? 'सहेजें व पोस्ट करें' : 'Save & Post'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default LoanRegister;
