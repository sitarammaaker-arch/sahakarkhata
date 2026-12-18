import React, { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import { matchesVoucherQuery, pageOf } from '@/lib/voucherListView';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Link } from '@/components/LocalLink';
import { MemberPicker } from '@/components/MemberPicker';
import { BankAccountSelect } from '@/components/BankAccountSelect';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { trackEvent } from '@/lib/analytics';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { AccountPicker } from '@/components/AccountPicker';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { FileText, ArrowDownLeft, ArrowUpRight, RefreshCw, Save, X, Trash2, CheckCircle, EyeOff, Eye, Pencil, Printer, Zap, Settings2, ArrowLeft, ArrowLeftRight, Search, FileSpreadsheet, Download, HandCoins } from 'lucide-react';
import EmptyState from '@/components/EmptyState';
import BillWiseSettlement from '@/components/BillWiseSettlement';
import AdvanceAdjust from '@/components/AdvanceAdjust';
import { useConsumerData } from '@/contexts/ConsumerDataContext';
import { generateVoucherPDF, pdfNow } from '@/lib/pdfLazy';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { WhatsAppShareButton } from '@/components/WhatsAppShareButton';
import { canShareReceipt, receiptHead, receiptMessage } from '@/lib/whatsappShare';
import { allocBillNo, allocMethod } from '@/lib/billUtils';
import type { Voucher, VoucherType, VoucherLine, VoucherAttachment } from '@/types';
import { fetchAllPaged } from '@/lib/supabasePaging';
import { ATTACHMENT_ACCEPT, BILL_EXPECTED_TYPES, attachmentFileError, attachmentsByVoucher, formatBytes, vouchersWithoutBill } from '@/lib/voucherAttachments';
import { uploadVoucherAttachment, fetchBillStorageUsage } from '@/lib/voucherAttachmentsClient';
import { VoucherAttachmentsDialog } from '@/components/VoucherAttachmentsDialog';
import { Plus, Minus, Paperclip } from 'lucide-react';
import { VOUCHER_TEMPLATES, ACCOUNT_IDS, getBankAccountIds } from '@/lib/storage';
import { availableTemplates } from '@/lib/voucherTemplateAvailability';
import type { LedgerAccount } from '@/types';
import { validateVoucher } from '@/lib/validation';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { getVoucherLines } from '@/lib/voucherUtils';
import { cashInByParty, cashReceiptWarning, type CashReceiptWarning } from '@/lib/rules/cashReceiptLimit';
import { isEngineVoucher } from '@/lib/accounting/voucherImmutability';
import { isEditLocked } from '@/lib/voucherReversal';
import { ActivityTagSelect } from '@/components/ActivityTagSelect';
import { activityTag, activityOfTag } from '@/lib/reports/activityPL';
import { ACTIVITY_CATALOG, type Activity } from '@/lib/navigation/activities';

type EntryMode = 'aasan' | 'expert';

// Searchable account combobox — type account name/id to filter
const Vouchers: React.FC = () => {
  const { t, language } = useLanguage();
  const { user, can } = useAuth();
  // ECR-06 17-role: gate affordances on the RBAC permission model, not a hardcoded legacy
  // role list — so operational roles (cashier, manager, …) can enter/edit vouchers while
  // viewer/boardMember stay read-only. Uses `update` (not `create`): the auditor family's
  // `create` is scoped to audit objections, so `update` keeps them read-only on financial
  // pages — byte-identical to the old hardcoded gate for all 4 legacy roles.
  const canEdit = can('update');    // create + edit + reverse (correction)
  const canDelete = can('delete');  // cancel — admin/societyAdmin/secretary only (restore is disabled)
  const { accounts, members, vouchers, sales, purchases, customers, suppliers, society, addVoucher, updateVoucher, cancelVoucher, reverseVoucher, setVoucherCheque, guardPageWrite, getTrialBalance, matchesActiveBranch, canEditVoucherActivity } = useData();
  const [submitForApproval, setSubmitForApproval] = useState(false);
  // UX-01: the maker-checker tick exists only where the society turned approval on. Elsewhere a ticked
  // box kept vouchers out of every report with an ordinary "saved" toast and nobody able to approve.
  const approvalOn = !!society.approvalRequired;
  const navigate = useNavigate();
  // CM-PACS activity-wise accounts: optional business-activity tag, stored in Voucher.costCentreId. Sticky
  // across entries (like the voucher type) so a run of shop vouchers needs one pick; shown next to Save.
  const [activity, setActivity] = useState<Activity | ''>('');
  const activityField = activity ? { costCentreId: activityTag(activity) } : {};
  const { toast } = useToast();

  // P1-4: Alert when any expense account develops an abnormal credit balance after a voucher save.
  // Uses a ref to track voucher count so the effect fires only when a new voucher is added (not on mount).
  const prevVoucherCountRef = useRef(vouchers.filter(v => !v.isDeleted).length);
  useEffect(() => {
    const activeCount = vouchers.filter(v => !v.isDeleted).length;
    if (activeCount <= prevVoucherCountRef.current) { prevVoucherCountRef.current = activeCount; return; }
    prevVoucherCountRef.current = activeCount;
    const tb = getTrialBalance();
    const abnormal = tb.filter(b => b.account.type === 'expense' && b.netBalance < 0);
    if (abnormal.length > 0) {
      const names = abnormal.map(b => b.account.name).join(', ');
      toast({
        title: language === 'hi' ? 'असामान्य शेष राशि चेतावनी' : 'Abnormal Balance Warning',
        description: language === 'hi'
          ? `इन व्यय खातों में क्रेडिट शेष आ गया है: ${names}। कृपया जांचें।`
          : `These expense accounts have an abnormal credit balance: ${names}. Please verify.`,
        variant: 'destructive',
      });
    }
  }, [vouchers]);

  const [activeTab, setActiveTab] = useState<'entry' | 'list'>('entry');
  const [entryMode, setEntryMode] = useState<EntryMode>(() => {
    return (localStorage.getItem('sahayata_entry_mode') as EntryMode) || 'aasan';
  });
  const [selectedTemplate, setSelectedTemplate] = useState<typeof VOUCHER_TEMPLATES[0] | null>(null);
  // Bill-wise settlement (Tally "Against Reference") opened inline within the voucher screen.
  const [billWiseMode, setBillWiseMode] = useState<'receive' | 'pay' | 'advance-in' | 'advance-out' | 'adjust' | null>(null);
  const { advanceAdjustments } = useConsumerData();
  const [adjustFor, setAdjustFor] = useState<{ side: 'sale' | 'purchase'; partyId: string } | undefined>();

  // Retired pages land here (2026-10-09). Compound Voucher: /compound-voucher and F4 now land
  // here as /vouchers?mode=expert&type=journal — the Expert form does everything it did (N Dr + N Cr lines) and more.
  const [searchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get('mode') === 'expert') {
      setEntryMode('expert');
      try { localStorage.setItem('sahayata_entry_mode', 'expert'); } catch { /* storage unavailable */ }
      setActiveTab('entry');
    }
    const t = searchParams.get('type');
    if (t === 'journal' || t === 'receipt' || t === 'payment' || t === 'contra') { setVoucherType(t); setActiveTab('entry'); }
    // Easy mode lists templates, not a type picker — bring the asked-for section (पैसा आया / पैसा गया) into view
    // ("＋ नई entry" → रसीद / भुगतान). In expert mode the element is absent and this is a no-op.
    if (t === 'receipt' || t === 'payment') setTimeout(() => document.getElementById(`tpl-${t}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    // /receive-payment and /make-payment were retired into this screen's bill-wise panel (same component):
    // they land here as ?billwise=receive|pay and open "ग्राहक से वसूली" / "आपूर्तिकर्ता को भुगतान" directly.
    const bw = searchParams.get('billwise');
    if (bw === 'receive' || bw === 'pay') { setActiveTab('entry'); setBillWiseMode(bw); }
    if (bw === 'advance-in' || bw === 'advance-out' || bw === 'adjust') { setActiveTab('entry'); setBillWiseMode(bw); }
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchMode = (mode: EntryMode) => {
    setEntryMode(mode);
    localStorage.setItem('sahayata_entry_mode', mode);
    setSelectedTemplate(null);
    handleClear();
  };

  const [voucherType, setVoucherType] = useState<VoucherType>('receipt');
  const [contraDir, setContraDir] = useState<'cash_to_bank' | 'bank_to_cash'>('cash_to_bank');
  const bankIds = useMemo(() => getBankAccountIds(accounts), [accounts]);
  // The cheque fields show only when the voucher touches a bank ledger (never for cash).
  const touchesBank = (...ids: (string | undefined)[]) => ids.some(id => !!id && bankIds.includes(id));
  const chequeFieldsFor = (show: boolean) => (show && (chequeNo.trim() || chequeDate) ? { chequeNo: chequeNo.trim() || undefined, chequeDate: chequeDate || undefined } : {});
  // Bills chosen while making the voucher (uploaded right after it saves).
  const billPicker = () => (
    <div className="space-y-1.5">
      <Label className="text-base font-semibold">{language === 'hi' ? 'बिल की कॉपी (वैकल्पिक)' : 'Bill copy (optional)'}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-input bg-background px-3 py-2 text-sm hover:bg-accent">
          <Paperclip className="h-4 w-4" />{language === 'hi' ? 'फ़ोटो / PDF चुनें' : 'Choose photo / PDF'}
          <input type="file" accept={ATTACHMENT_ACCEPT} multiple className="hidden"
            onChange={e => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              const good: File[] = [];
              for (const f of files) { const bad = attachmentFileError(f); if (bad) toast({ title: f.name, description: bad, variant: 'destructive' }); else good.push(f); }
              if (good.length) setPendingBills(p => [...p, ...good]);
            }} />
        </label>
        {pendingBills.map((f, i) => (
          <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs">
            {f.name.length > 24 ? `${f.name.slice(0, 22)}…` : f.name} · {formatBytes(f.size)}
            <button type="button" className="text-muted-foreground hover:text-destructive" aria-label={language === 'hi' ? 'हटाएँ' : 'Remove'}
              onClick={() => setPendingBills(p => p.filter((_, j) => j !== i))}>×</button>
          </span>
        ))}
      </div>
      {pendingBills.length > 0 && (
        <p className="text-xs text-muted-foreground">{language === 'hi' ? 'वाउचर सेव होते ही बिल जुड़ जाएगा; फ़ोटो अपने-आप छोटी हो जाती है।' : 'The bill is added as soon as the voucher saves; photos are shrunk automatically.'}</p>
      )}
    </div>
  );
  const chequeInputs = (no: string, setNo: (s: string) => void, date: string, setDate: (s: string) => void, compact = false) => (
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label className={compact ? '' : 'text-base font-semibold'}>{language === 'hi' ? 'Cheque / DD नं. (वैकल्पिक)' : 'Cheque / DD no. (optional)'}</Label>
        <Input value={no} onChange={e => setNo(e.target.value)} placeholder={language === 'hi' ? 'जैसे 004512' : 'e.g. 004512'} className={compact ? '' : 'h-11'} />
      </div>
      <div className="space-y-1.5">
        <Label className={compact ? '' : 'text-base font-semibold'}>{language === 'hi' ? 'Cheque की तारीख़' : 'Cheque date'}</Label>
        <Input type="date" value={date} onChange={e => setDate(e.target.value)} className={compact ? '' : 'h-11'} />
      </div>
    </div>
  );
  // Only the quick-entry templates whose accounts exist in THIS society's chart (the chart depends on the society type — e.g. no commission
  // income in PACS, no telephone in housing); showing the rest filled an empty / invalid account and said nothing.
  const usableTemplates = useMemo(() => availableTemplates(VOUCHER_TEMPLATES, accounts, bankIds, ACCOUNT_IDS.BANK), [accounts, bankIds]);
  const [contraBankId, setContraBankId] = useState('');
  // Easy templates hardcode the bank side to the '3302' Bank Accounts GROUP. When the society
  // has real bank child accounts, substitute the first one (a postable account, never a group)
  // so a cash↔bank contra never posts to a group; the simplified form lets the operator pick
  // WHICH bank among several. (Fixes: contra posted to a group + no bank choice in Easy mode.)
  const applyTemplate = (tmpl: typeof VOUCHER_TEMPLATES[0]) => {
    // UX-02: member share capital goes through the Share Register, which moves the member's shares AND
    // posts the voucher. A bare voucher credited 1102 with no member's shares moving (dividend later blocked).
    if (tmpl.route) {
      toast({
        title: language === 'hi' ? 'शेयर रजिस्टर से दर्ज करें' : 'Record it in the Share Register',
        description: language === 'hi'
          ? 'सदस्य की पंक्ति में "शेयर जोड़ें" दबाएँ — इससे सदस्य के शेयर और वाउचर दोनों एक साथ बनते हैं।'
          : 'Press "Add Shares" on the member\'s row — it records the member\'s shares and the voucher together.',
        duration: 10000,
      });
      navigate(tmpl.route);
      return;
    }
    const realBank = bankIds[0] || ACCOUNT_IDS.BANK;
    setSelectedTemplate(tmpl);
    setVoucherType(tmpl.type);
    setDebitAccount(tmpl.debitAccountId === ACCOUNT_IDS.BANK ? realBank : tmpl.debitAccountId);
    setCreditAccount(tmpl.creditAccountId === ACCOUNT_IDS.BANK ? realBank : tmpl.creditAccountId);
    setSavedVoucherNo(null);
  };
  // Which side of the selected template is the bank — drives the Easy-mode bank picker.
  const bankTplSide: 'debit' | 'credit' | null = !selectedTemplate ? null
    : selectedTemplate.debitAccountId === ACCOUNT_IDS.BANK ? 'debit'
    : selectedTemplate.creditAccountId === ACCOUNT_IDS.BANK ? 'credit' : null;
  const [voucherDate, setVoucherDate] = useState(todayStr());
  const [debitAccount, setDebitAccount] = useState('');
  const [creditAccount, setCreditAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [narration, setNarration] = useState('');
  // Migration 205: cheque / DD on a bank voucher (HAFED Proformas IV/1, IV/2) — feeds the Cheque Register.
  const [chequeNo, setChequeNo] = useState('');
  const [chequeDate, setChequeDate] = useState('');
  const [linkedMemberId, setLinkedMemberId] = useState('');
  const [voucherNoInput, setVoucherNoInput] = useState('');
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  // ECR-08: reversal reason dialog
  const [reverseId, setReverseId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [showCancelled, setShowCancelled] = useState(false);
  // Migration 207: bill copies kept with vouchers — loaded on this page only (no extra login read).
  const [attachments, setAttachments] = useState<VoucherAttachment[]>([]);
  const [attachFor, setAttachFor] = useState<string | null>(null);     // voucher id whose bills dialog is open
  const [pendingBills, setPendingBills] = useState<File[]>([]);        // chosen on the entry form, uploaded once it saves
  const [onlyNoBill, setOnlyNoBill] = useState(false);
  const pendingBillsRef = useRef<File[]>([]);
  pendingBillsRef.current = pendingBills;
  useEffect(() => {
    if (!user?.societyId) { setAttachments([]); return; }
    fetchAllPaged<VoucherAttachment>('voucher_attachments', user.societyId, ['uploadedAt', 'id']).then(
      ({ data, error }) => { if (!error && data) setAttachments(data as VoucherAttachment[]); },
      () => { /* table not there yet (migration 207) — the page works without bills */ },
    );
  }, [user?.societyId]);
  const billsByVoucher = useMemo(() => attachmentsByVoucher(attachments), [attachments]);
  // PERF-01: the list is searched and shown one page at a time (it used to render every voucher).
  const [listQuery, setListQuery] = useState('');
  const [listPage, setListPage] = useState(1);
  const deferredListQuery = useDeferredValue(listQuery);
  const [savedVoucherNo, setSavedVoucherNo] = useState<string | null>(null);
  // Usability audit P0-7: the form is cleared (and "saved" shown) only once the cloud confirms the save.
  // If the save fails, addVoucher rolls the row back + shows why, and everything typed stays in the form
  // so the user can simply press Save again. `saving` also blocks a double submit meanwhile.
  const [saving, setSaving] = useState(false);
  const saveOpts = (mode: string, title: { hi: string; en: string }) => {
    const safety = window.setTimeout(() => setSaving(false), 30000); // never leave the button stuck
    return {
      onSaved: (sv: Voucher) => {
        window.clearTimeout(safety);
        setSaving(false);
        setSavedVoucherNo(sv.voucherNo);
        // Bills chosen on the form go up now that the voucher exists (it is safe either way — a failed bill never
        // touches the voucher; it can be added again from the 📎 button).
        const bills = pendingBillsRef.current;
        if (bills.length && user?.societyId) {
          setPendingBills([]);
          void (async () => {
            let added = 0;
            let usage = await fetchBillStorageUsage();   // migration 208 — checked before each file (the server checks too)
            for (const file of bills) {
              const r = await uploadVoucherAttachment({ societyId: user.societyId!, voucherId: sv.id, file, by: user?.name, usage });
              if (r.ok) { setAttachments(a => [...a, r.row]); added++; if (usage) usage = { ...usage, used: usage.used + (r.row.sizeBytes || 0) }; }
              else toast({ title: `${file.name}: ${language === 'hi' ? 'बिल नहीं जुड़ा' : 'bill not added'}`, description: `${sv.voucherNo} — ${r.error} ${language === 'hi' ? '(वाउचर सुरक्षित है; सूची में 📎 से दोबारा जोड़ें)' : '(the voucher is safe; add it again from 📎 in the list)'}`, variant: 'destructive', duration: 12000 });
            }
            if (added) toast({ title: language === 'hi' ? `${added} बिल जुड़ा` : `${added} bill(s) added`, description: sv.voucherNo });
          })();
        }
        // UX-01: a pending voucher is NOT in the books yet — the toast must not read like a normal save.
        if (sv.approvalStatus === 'pending') {
          toast({
            title: language === 'hi' ? 'अनुमोदन हेतु भेजा गया' : 'Sent for approval',
            description: language === 'hi'
              ? `${sv.voucherNo} — मंज़ूरी मिलने तक यह किसी रिपोर्ट या बही में नहीं गिना जाएगा।`
              : `${sv.voucherNo} — it is not counted in any report or ledger until it is approved.`,
            duration: 10000,
          });
        } else {
          toast({ title: language === 'hi' ? title.hi : title.en, description: sv.voucherNo });
        }
        trackEvent('voucher_created', { type: sv.type, mode });
        setSubmitForApproval(false);   // UX-01: never sticky — each voucher is sent for approval on purpose
        // LIVE-01 (audit 2026-11-17): an Easy-mode tile stays open for the next voucher of a batch, so its accounts must
        // stay too — clearing them left a form that read "Dr Cash / Cr Interest" but answered "Select debit account"
        // (Easy mode has no account field) after every save.
        handleClear({ keepTemplateAccounts: mode === 'simple' });
      },
      onFailed: () => { window.clearTimeout(safety); setSaving(false); },
    };
  };
  // ── Admin-only bulk cancel ────────────────────────────────────────────────
  // Multi-select cancellation of vouchers. ADMIN role only (this is the most
  // destructive bulk op). Everything routes through the same guarded cancelVoucher
  // (soft-cancel + cascade + engine/linked/FY guards), never a hard delete, and is
  // capped so a stray "select all" can't nuke thousands at once.
  const isAdmin = user?.role === 'admin';
  const BULK_CANCEL_CAP = 50;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkReason, setBulkReason] = useState('');
  const [bulkConfirm, setBulkConfirm] = useState('');
  // Selection is meaningful only for the active list — clear it whenever the view flips.
  useEffect(() => { setSelectedIds(new Set()); }, [showCancelled]);

  // Multi-line expert mode state
  type LineEntry = { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: string; narration: string };
  const makeBlankLine = (type: 'Dr' | 'Cr'): LineEntry => ({ id: crypto.randomUUID(), accountId: '', type, amount: '', narration: '' });
  const [lines, setLines] = useState<LineEntry[]>(() => [makeBlankLine('Dr'), makeBlankLine('Cr')]);

  // Income-tax Act 2025 s.186 (ex-269ST): ₹2 lakh+ in cash from one person in a day / one transaction is barred.
  // A cash RECEIPT names its payer on the Cr side; warn (never block) — rule + sources in lib/rules/cashReceiptLimit.
  const cashWarning = useMemo((): CashReceiptWarning | null => {
    if (voucherType !== 'receipt') return null;
    const isCash = (id: string) => id === ACCOUNT_IDS.CASH || accounts.find(a => a.id === id)?.parentId === ACCOUNT_IDS.CASH;
    const isPayer = (id: string) => !bankIds.includes(id);
    const draft = entryMode === 'aasan' && selectedTemplate
      ? [{ accountId: debitAccount, type: 'Dr' as const, amount: Number(amount) || 0 }, { accountId: creditAccount, type: 'Cr' as const, amount: Number(amount) || 0 }]
      : lines.map(l => ({ accountId: l.accountId, type: l.type, amount: Number(l.amount) || 0 }));
    const mine = cashInByParty(draft.filter(l => l.type === 'Dr' || isPayer(l.accountId)), isCash);
    let worst: CashReceiptWarning | null = null;
    for (const [party, cash] of mine) {
      // Same-day cash already received from this payer: other live receipts + cash sales to the customer behind the account.
      const earlierVouchers = vouchers
        .filter(v => !v.isDeleted && v.date === voucherDate)
        .reduce((t, v) => t + (cashInByParty(getVoucherLines(v), isCash).get(party) || 0), 0);
      const custIds = new Set(customers.filter(c => c.accountId === party).map(c => c.id));
      const earlierSales = sales
        .filter(sl => !sl.isDeleted && sl.date === voucherDate && sl.paymentMode === 'cash' && sl.customerId && custIds.has(sl.customerId))
        .reduce((t, sl) => t + (Number(sl.grandTotal) || 0), 0);
      const w = cashReceiptWarning(voucherDate, cash, earlierVouchers + earlierSales);
      if (w && (!worst || w.total > worst.total)) worst = w;
    }
    return worst;
  }, [voucherType, entryMode, selectedTemplate, debitAccount, creditAccount, amount, lines, voucherDate, vouchers, sales, customers, accounts, bankIds]);
  const cashWarningText = cashWarning && (language === 'hi'
    ? `${cashWarning.single ? 'इस एक वाउचर में' : 'इस व्यक्ति से आज कुल'} नकद ₹${cashWarning.total.toLocaleString('en-IN')} — ₹${cashWarning.limit.toLocaleString('en-IN')} या अधिक नकद लेना मना है (${cashWarning.section})। बैंक / चेक / UPI से लें।`
    : `${cashWarning.single ? 'This one voucher takes' : 'Cash from this person today totals'} ₹${cashWarning.total.toLocaleString('en-IN')} in cash — receiving ₹${cashWarning.limit.toLocaleString('en-IN')} or more in cash is barred (${cashWarning.section}). Take it by bank / cheque / UPI.`);

  const drTotal = lines.filter(l => l.type === 'Dr').reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
  const crTotal = lines.filter(l => l.type === 'Cr').reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
  const lineDiff = Math.abs(drTotal - crTotal);
  const linesBalanced = drTotal > 0 && crTotal > 0 && lineDiff < 0.001;

  const handleAddLine = (type: 'Dr' | 'Cr') => setLines(prev => [...prev, makeBlankLine(type)]);
  const handleRemoveLine = (id: string) => setLines(prev => prev.filter(l => l.id !== id));
  const handleLineChange = (id: string, field: keyof LineEntry, value: string) =>
    setLines(prev => prev.map(l => l.id === id ? { ...l, [field]: value } : l));

  const handleClearLines = () => setLines([makeBlankLine('Dr'), makeBlankLine('Cr')]);

  // Edit state
  const [editId, setEditId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editType, setEditType] = useState<VoucherType>('receipt');
  const [editDebit, setEditDebit] = useState('');
  const [editCredit, setEditCredit] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editNarration, setEditNarration] = useState('');
  const [editChequeNo, setEditChequeNo] = useState('');
  const [editChequeDate, setEditChequeDate] = useState('');
  const [editMemberId, setEditMemberId] = useState('');
  // Editable only when canEditVoucherActivity(): the server's edit_voucher keeps an edited tag from migration
  // 127 on — before that it would show here and silently revert on refresh (RULE 1), so it stays read-only.
  // editActivityOrig: the tag as opened — the edit sends costCentreId only when it changed ('' clears it).
  const [editActivity, setEditActivity] = useState<Activity | ''>('');
  const [editActivityOrig, setEditActivityOrig] = useState<Activity | ''>('');
  const [editActivityLocked, setEditActivityLocked] = useState(true);
  const editActivityField = editActivity !== editActivityOrig ? { costCentreId: editActivity ? activityTag(editActivity) : '' } : {};
  const activityLabel = (a: Activity) => { const d = ACTIVITY_CATALOG.find(x => x.code === a); return d ? (language === 'hi' ? d.labelHi : d.label) : a; };
  // Compound (>2-line) edit — populated by openEdit only for multi-line vouchers, else [].
  const [editLines, setEditLines] = useState<LineEntry[]>([]);
  const editIsCompound = editLines.length > 0;
  const editDrTotal = editLines.filter(l => l.type === 'Dr').reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
  const editCrTotal = editLines.filter(l => l.type === 'Cr').reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
  const editLineDiff = Math.abs(editDrTotal - editCrTotal);
  const editLinesBalanced = editDrTotal > 0 && editCrTotal > 0 && editLineDiff < 0.001;
  const handleEditAddLine = (type: 'Dr' | 'Cr') => setEditLines(prev => [...prev, makeBlankLine(type)]);
  const handleEditRemoveLine = (id: string) => setEditLines(prev => prev.filter(l => l.id !== id));
  const handleEditLineChange = (id: string, field: keyof LineEntry, value: string) =>
    setEditLines(prev => prev.map(l => l.id === id ? { ...l, [field]: value } : l));

  // ── Print voucher PDF (A5, Tally-style narrative) ──────────────────────────
  // The customer behind a receipt: the cash sale's buyer, the bill-wise receipt's customer (refId), or the
  // customer whose sub-ledger the receipt credits (a manual receipt). Null when none of these.
  const linkedParty = (v: typeof vouchers[number]) => {
    const fromCustomer = (c: typeof customers[number]) => ({ name: c.legalName || c.name, phone: c.mobile || c.phone });
    if (v.refType === 'sale' && v.refId) {
      const sale = sales.find(s => s.id === v.refId);
      if (sale) {
        const cust = sale.customerId ? customers.find(c => c.id === sale.customerId) : undefined;
        return { name: cust?.legalName || cust?.name || sale.customerName, phone: cust?.mobile || cust?.phone || sale.customerPhone };
      }
    }
    if (v.refType === 'bill-receipt' && v.refId) {
      const cust = customers.find(c => c.id === v.refId);
      if (cust) return fromCustomer(cust);
    }
    const crIds = new Set(getVoucherLines(v).filter(l => l.type === 'Cr').map(l => l.accountId));
    const cust = customers.find(c => c.accountId && crIds.has(c.accountId));
    return cust ? fromCustomer(cust) : null;
  };

  // WhatsApp share (receipts): to the member, else the linked customer. Phone may be blank — WhatsApp then asks for the contact.
  const receiptShare = (v: typeof vouchers[number]) => {
    const member = v.memberId ? members.find(m => m.id === v.memberId) : undefined;
    const party = member ? { name: member.name, phone: member.phone } : linkedParty(v);
    // A customer's own sub-ledger isn't a "head" — the greeting already names them.
    const customerAccIds = new Set(customers.map(c => c.accountId).filter(Boolean));
    const crNames = getVoucherLines(v).filter(l => l.type === 'Cr' && !customerAccIds.has(l.accountId)).map(l => {
      const a = accounts.find(x => x.id === l.accountId);
      return a?.nameHi || a?.name;
    });
    const againstBills = v.refType === 'sale'
      ? [sales.find(s => s.id === v.refId)?.saleNo ?? '']
      : (v.billAllocations ?? []).filter(a => allocMethod(a) === 'against').map(allocBillNo);
    return {
      phone: party?.phone,
      message: receiptMessage({
        partyName: party?.name, societyName: society.nameHi || society.name,
        voucherNo: v.voucherNo, date: fmtDate(v.date), amount: v.amount,
        head: receiptHead(crNames), againstBills,
      }),
    };
  };

  const handlePrintVoucher = (voucherId: string, output: 'save' | 'file' = 'save'): File | void => {
    const v = vouchers.find(x => x.id === voucherId);
    if (!v) return;
    // If this voucher is linked to a sale/purchase, prefer the customer/supplier
    // name+address for the "from/to" narrative line.
    let partyName: string | undefined;
    let partyAddress: string | undefined;
    if (v.refType === 'sale' && v.refId) {
      const sale = sales.find(s => s.id === v.refId);
      if (sale) {
        const cust = sale.customerId ? customers.find(c => c.id === sale.customerId) : undefined;
        partyName = cust?.legalName || cust?.name || sale.customerName;
        partyAddress = [cust?.addressLine1 || cust?.address, cust?.city, cust?.state, cust?.pincode ? `PIN: ${cust.pincode}` : null].filter(Boolean).join(', ');
      }
    } else if (v.refType === 'purchase' && v.refId) {
      const purchase = purchases.find(p => p.id === v.refId);
      if (purchase) {
        const sup = purchase.supplierId ? suppliers.find(s => s.id === purchase.supplierId) : undefined;
        partyName = sup?.legalName || sup?.name || purchase.supplierName;
        partyAddress = [sup?.addressLine1 || sup?.address, sup?.city, sup?.state, sup?.pincode ? `PIN: ${sup.pincode}` : null].filter(Boolean).join(', ');
      }
    }
    try {
      const input: Parameters<typeof generateVoucherPDF>[0] = {
        voucher: {
          id: v.id,
          voucherNo: v.voucherNo,
          type: v.type,
          date: v.date,
          debitAccountId: v.debitAccountId,
          creditAccountId: v.creditAccountId,
          amount: v.amount,
          narration: v.narration,
          memberId: v.memberId,
          createdBy: v.createdBy,
          lines: v.lines,
        },
        accounts,
        members,
        partyName,
        partyAddress: partyAddress || undefined,
      };
      // PERF-02: the share path cannot await (Safari), so it uses the module the share menu preloaded.
      if (output === 'file') {
        const pdf = pdfNow();
        if (!pdf) throw new Error('PDF module not loaded yet');
        return pdf.generateVoucherPDF(input, society, { output });
      }
      void generateVoucherPDF(input, society, { output }).then((r) => {
        if (r !== null) toast({ title: `Voucher PDF: ${v.voucherNo}` });
      });
    } catch (err) {
      if (output === 'file') throw err;
      toast({ title: language === 'hi' ? 'PDF नहीं बना' : 'PDF generation failed', description: err instanceof Error ? err.message : String(err), variant: 'destructive' });
    }
  };

  const openEdit = (v: typeof vouchers[number]) => {
    if (v.refType === 'purchase') {
      toast({ title: language === 'hi' ? 'वाउचर यहाँ से edit नहीं होगा' : 'Cannot edit here', description: language === 'hi' ? 'Purchase Management से edit करें' : 'Edit from Purchase Management', variant: 'destructive' });
      return;
    }
    if (v.refType === 'sale') {
      toast({ title: language === 'hi' ? 'वाउचर यहाँ से edit नहीं होगा' : 'Cannot edit here', description: language === 'hi' ? 'Sale Management से edit करें' : 'Edit from Sale Management', variant: 'destructive' });
      return;
    }
    setEditId(v.id);
    setEditDate(v.date);
    setEditType(v.type);
    setEditDebit(v.debitAccountId);
    setEditCredit(v.creditAccountId);
    setEditAmount(String(v.amount));
    setEditNarration(v.narration || '');
    setEditChequeNo(v.chequeNo || '');
    setEditChequeDate(v.chequeDate || '');
    setEditMemberId(v.memberId || '');
    setEditActivity(activityOfTag(v.costCentreId) ?? '');
    setEditActivityOrig(activityOfTag(v.costCentreId) ?? '');
    // A non-activity cost centre in the same column is never overwritten from this picker.
    setEditActivityLocked(!canEditVoucherActivity() || (!!v.costCentreId && !activityOfTag(v.costCentreId)));
    // Multi-line (>2) voucher → edit its lines directly; a simple voucher clears this and uses the Dr/Cr/amount fields.
    const vLines = getVoucherLines(v);
    setEditLines(vLines.length > 2
      ? vLines.map(l => ({ id: l.id, accountId: l.accountId, type: l.type, amount: String(l.amount), narration: l.narration || '' }))
      : []);
  };

  const handleEditSave = () => {
    if (!editId) return;
    // Compound (>2-line) voucher: validate + save the full line set (single-entry form can't represent it).
    if (editIsCompound) {
      if (editLines.some(l => !l.accountId || !(parseFloat(l.amount) > 0))) {
        toast({ title: language === 'hi' ? 'सभी पंक्तियों में खाता और राशि भरें' : 'All lines must have an account and amount', variant: 'destructive' });
        return;
      }
      if (!editLinesBalanced) {
        toast({ title: language === 'hi' ? 'डेबिट और क्रेडिट का योग बराबर होना चाहिए' : 'Debit and Credit totals must be equal', variant: 'destructive' });
        return;
      }
      const vLines: VoucherLine[] = editLines.map(l => ({ id: l.id, accountId: l.accountId, type: l.type, amount: parseFloat(l.amount), narration: l.narration || undefined }));
      const ok = updateVoucher(editId, {
        type: editType,
        date: editDate,
        lines: vLines,
        debitAccountId: editLines.find(l => l.type === 'Dr')?.accountId || '',
        creditAccountId: editLines.find(l => l.type === 'Cr')?.accountId || '',
        amount: editDrTotal,
        narration: editNarration,
        memberId: editMemberId || undefined,
        ...editActivityField,
      });
      // A guard already surfaced the real reason on failure — don't mask it with a false success.
      if (!ok) return;
      if (touchesBank(...editLines.map(l => l.accountId))) setVoucherCheque(editId, editChequeNo, editChequeDate);
      toast({ title: language === 'hi' ? 'वाउचर अपडेट किया गया' : 'Voucher updated successfully' });
      setEditId(null);
      return;
    }
    const eResult = validateVoucher(editDebit, editCredit, editAmount, editDate, accounts, society, editType);
    if (!eResult.valid) {
      toast({ title: eResult.errors[0], variant: 'destructive' });
      return;
    }
    if (eResult.warnings.length > 0) {
      toast({ title: language === 'hi' ? 'चेतावनी' : 'Warning', description: eResult.warnings[0] });
    }
    const ok = updateVoucher(editId, {
      type: editType,
      date: editDate,
      debitAccountId: editDebit,
      creditAccountId: editCredit,
      amount: Number(editAmount),
      narration: editNarration,
      memberId: editMemberId || undefined,
      ...editActivityField,
    });
    // A guard (FY-lock / period-lock / approved→use-reversal / unbalanced / no-permission)
    // already showed the real reason — don't paper over it with a false "success".
    if (!ok) return;
    if (editType === 'contra' || touchesBank(editDebit, editCredit)) setVoucherCheque(editId, editChequeNo, editChequeDate);
    toast({ title: language === 'hi' ? 'वाउचर अपडेट किया गया' : 'Voucher updated successfully' });
    setEditId(null);
  };

  const voucherConfig = {
    receipt: {
      icon: ArrowDownLeft,
      bgColor: 'bg-success',
      label: language === 'hi' ? 'रसीद वाउचर' : 'Receipt Voucher',
      description: language === 'hi' ? 'नकद/बैंक रसीद के लिए' : 'For cash/bank receipts',
    },
    payment: {
      icon: ArrowUpRight,
      bgColor: 'bg-destructive',
      label: language === 'hi' ? 'भुगतान वाउचर' : 'Payment Voucher',
      description: language === 'hi' ? 'नकद/बैंक भुगतान के लिए' : 'For cash/bank payments',
    },
    journal: {
      icon: RefreshCw,
      bgColor: 'bg-info',
      label: language === 'hi' ? 'जर्नल वाउचर' : 'Journal Voucher',
      description: language === 'hi' ? 'समायोजन एंट्री के लिए' : 'For adjustment entries',
    },
    contra: {
      icon: ArrowLeftRight,
      bgColor: 'bg-purple-600',
      label: language === 'hi' ? 'कोंट्रा वाउचर' : 'Contra Voucher',
      description: language === 'hi' ? 'नकद ↔ बैंक हस्तांतरण के लिए' : 'For Cash ↔ Bank transfers',
    },
  };

  // Only receipt / payment / journal / contra have an entry config here; a template of any other type (sale,
  // purchase, notes) would have crashed on `.icon` — it falls back to the journal form.
  const currentVoucher = voucherConfig[voucherType as keyof typeof voucherConfig] ?? voucherConfig.journal;
  const VoucherIcon = currentVoucher.icon;

  // Expert mode multi-line submit (called from handleExpertSubmit)
  const handleExpertSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!linesBalanced) {
      toast({ title: language === 'hi' ? 'डेबिट और क्रेडिट का योग बराबर होना चाहिए' : 'Debit and Credit totals must be equal', variant: 'destructive' });
      return;
    }
    const emptyAcc = lines.find(l => !l.accountId || !(parseFloat(l.amount) > 0));
    if (emptyAcc) {
      toast({ title: language === 'hi' ? 'सभी पंक्तियों में खाता और राशि भरें' : 'All lines must have an account and amount', variant: 'destructive' });
      return;
    }
    const customNo = voucherNoInput.trim();
    if (customNo && vouchers.some(v => !v.isDeleted && v.voucherNo === customNo)) {
      toast({ title: language === 'hi' ? 'यह वाउचर नंबर पहले से मौजूद है' : 'Voucher number already exists', variant: 'destructive' });
      return;
    }
    const vLines: VoucherLine[] = lines.map(l => ({
      id: l.id,
      accountId: l.accountId,
      type: l.type,
      amount: parseFloat(l.amount),
      narration: l.narration || undefined,
    }));
    const drAccId = lines.find(l => l.type === 'Dr')?.accountId || '';
    const crAccId = lines.find(l => l.type === 'Cr')?.accountId || '';
    setSaving(true);
    const v = addVoucher({
      type: voucherType,
      date: voucherDate,
      lines: vLines,
      debitAccountId: drAccId,
      creditAccountId: crAccId,
      amount: drTotal,
      narration,
      memberId: linkedMemberId || undefined,
      createdBy: user?.name || 'System',
      voucherNo: customNo || undefined,
      approvalStatus: approvalOn && submitForApproval ? 'pending' : undefined,
      origin: 'manual',   // ECR-11: subject to the approval matrix (threshold / all-manual)
      ...activityField,
      ...chequeFieldsFor(touchesBank(...lines.map(l => l.accountId))),
    }, saveOpts('expert', { hi: 'वाउचर सहेजा गया', en: 'Voucher saved' }));
    // addVoucher refuses (permission / FY lock / plan) with an empty id and has already shown why — never claim "saved".
    if (!v?.id) { setSaving(false); return; }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // For Contra: auto-set Dr/Cr based on direction
    if (voucherType === 'contra') {
      const selectedBankForContra = contraBankId || bankIds[0] || ACCOUNT_IDS.BANK;
      const drAcc = contraDir === 'cash_to_bank' ? selectedBankForContra : ACCOUNT_IDS.CASH;
      const crAcc = contraDir === 'cash_to_bank' ? ACCOUNT_IDS.CASH : selectedBankForContra;
      setDebitAccount(drAcc);
      setCreditAccount(crAcc);
      if (!amount || Number(amount) <= 0) {
        toast({ title: language === 'hi' ? 'राशि दर्ज करें' : 'Enter amount', variant: 'destructive' });
        return;
      }
      const customNo = voucherNoInput.trim();
      setSaving(true);
      const v = addVoucher({
        type: 'contra',
        date: voucherDate,
        debitAccountId: drAcc,
        creditAccountId: crAcc,
        amount: Number(amount),
        narration,
        createdBy: user?.name || 'System',
        voucherNo: customNo || undefined,
        approvalStatus: approvalOn && submitForApproval ? 'pending' : undefined,
      origin: 'manual',   // ECR-11: subject to the approval matrix (threshold / all-manual)
        ...activityField,
        ...chequeFieldsFor(true),   // a contra always has a bank side (deposit / self-cheque withdrawal)
      }, saveOpts('contra', { hi: 'कोंट्रा वाउचर सहेजा गया', en: 'Contra Voucher saved' }));
      // addVoucher refuses (permission / FY lock / plan) with an empty id and has already shown why — never claim "saved".
      if (!v?.id) { setSaving(false); return; }
      return;
    }
    // ── Double-entry validation (6 rules) ────────────────────────────────────
    const vResult = validateVoucher(debitAccount, creditAccount, amount, voucherDate, accounts, society, voucherType);
    if (!vResult.valid) {
      toast({ title: vResult.errors[0], variant: 'destructive' });
      return;
    }
    if (vResult.warnings.length > 0) {
      toast({ title: language === 'hi' ? 'चेतावनी' : 'Warning', description: vResult.warnings[0] });
    }
    const customNo = voucherNoInput.trim();
    if (customNo && vouchers.some(v => !v.isDeleted && v.voucherNo === customNo)) {
      toast({ title: language === 'hi' ? 'यह वाउचर नंबर पहले से मौजूद है' : 'Voucher number already exists', variant: 'destructive' });
      return;
    }
    setSaving(true);
    const v = addVoucher({
      type: voucherType,
      date: voucherDate,
      debitAccountId: debitAccount,
      creditAccountId: creditAccount,
      amount: Number(amount),
      narration,
      memberId: linkedMemberId || undefined,
      createdBy: user?.name || 'System',
      voucherNo: customNo || undefined,
      approvalStatus: approvalOn && submitForApproval ? 'pending' : undefined,
      origin: 'manual',   // ECR-11: subject to the approval matrix (threshold / all-manual)
      ...activityField,
      ...chequeFieldsFor(touchesBank(debitAccount, creditAccount)),
    }, saveOpts('simple', { hi: 'वाउचर सहेजा गया', en: 'Voucher saved' }));
    // addVoucher refuses (permission / FY lock / plan) with an empty id and has already shown why — never claim "saved".
    if (!v?.id) { setSaving(false); return; }
  };

  // LIVE-02 (audit 2026-11-17): the server issues the official number when the voucher is saved (096). The field used to
  // show a local guess (RV/…/931, 932, 938 … on each opening) that never matched the saved number — a paper-register
  // user wrote the wrong one down. Now it says the number comes on save; the toast and the saved banner show the real one.
  const autoNoLabel = language === 'hi' ? 'सेव पर मिलेगा' : 'Auto on save';
  const autoNoHint = language === 'hi' ? 'वाउचर नंबर सेव होते ही सर्वर से मिलता है (सही, बिना छूटे क्रम में)। अपना नंबर लिखना हो तो यहाँ लिखें।' : 'The official number is issued by the server when the voucher is saved (in sequence, no gaps). Type here only to use your own number.';
  // keepTemplateAccounts: after an Easy-mode save the selected tile stays, and so do its Dr / Cr accounts (LIVE-01).
  // A click handler passes the event here — it has no such field, so every button still clears everything.
  const handleClear = (opts?: { keepTemplateAccounts?: boolean }) => {
    if (!opts?.keepTemplateAccounts) {
      setDebitAccount('');
      setCreditAccount('');
    }
    setAmount('');
    setNarration('');
    setChequeNo('');
    setChequeDate('');
    setPendingBills([]);
    setLinkedMemberId('');
    setVoucherNoInput('');
    setSavedVoucherNo(null);
    handleClearLines();
  };

  // ECR-17: honour the active branch — the Trial Balance / Day Book are branch-scoped, so the list
  // you drill into must be too, or the numbers contradict each other ('all' = no filter, as ever).
  // PERF-01: memoised — typing in the entry form no longer re-filters and re-sorts every voucher on each key.
  const branchVouchers = useMemo(() => vouchers.filter(v => matchesActiveBranch(v.branchId)), [vouchers, matchesActiveBranch]);
  const accountById = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);
  const sortedVouchers = useMemo(() => branchVouchers
    .filter(v => showCancelled ? v.isDeleted : !v.isDeleted)
    .filter(v => !onlyNoBill || (BILL_EXPECTED_TYPES.includes(v.type) && !billsByVoucher.get(v.id)?.length))
    .filter(v => !deferredListQuery.trim() || matchesVoucherQuery(v, deferredListQuery, getVoucherLines(v).map(l => accountById.get(l.accountId)?.name ?? '')))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [branchVouchers, showCancelled, deferredListQuery, accountById, onlyNoBill, billsByVoucher]);
  const noBillCount = useMemo(() => vouchersWithoutBill({ vouchers: branchVouchers, attachments }).length, [branchVouchers, attachments]);
  const { activeCount, cancelledCount } = useMemo(() => {
    let cancelled = 0;
    for (const v of branchVouchers) if (v.isDeleted) cancelled++;
    return { activeCount: branchVouchers.length - cancelled, cancelledCount: cancelled };
  }, [branchVouchers]);
  useEffect(() => { setListPage(1); }, [deferredListQuery, showCancelled, onlyNoBill]);
  const listSlice = pageOf(sortedVouchers, listPage);

  // A sale/purchase voucher still actively referenced by its parent CANNOT be cancelled
  // here — it must be deleted from Sale/Purchase Management so stock + sub-ledger reverse.
  const cancelTarget = cancelId ? vouchers.find(x => x.id === cancelId) : null;
  const cancelLinkedActive = !!cancelTarget && (
    (cancelTarget.refType === 'sale' && sales.find(s => s.id === cancelTarget.refId)?.voucherId === cancelTarget.id) ||
    (cancelTarget.refType === 'purchase' && purchases.find(p => p.id === cancelTarget.refId)?.voucherId === cancelTarget.id)
  );

  // ── Admin-only bulk cancel: which vouchers may be selected ─────────────────
  // Mirrors cancelVoucher's own refusals so only genuinely-cancellable rows get a
  // checkbox (no toast-spam from the guarded loop, and the count the user sees is honest).
  const bulkCancellable = (v: typeof vouchers[0]): boolean => {
    if (v.isDeleted || isEngineVoucher(v) || v.reversedBy) return false;
    if (v.refType === 'purchase' && purchases.find(p => p.id === v.refId)?.voucherId === v.id) return false;
    if (v.refType === 'sale' && sales.find(s => s.id === v.refId)?.voucherId === v.id) return false;
    return true;
  };
  const selectableVouchers = isAdmin && !showCancelled ? listSlice.rows.filter(bulkCancellable) : [];   // PERF-01: this page only
  const allSelected = selectableVouchers.length > 0 && selectableVouchers.every(v => selectedIds.has(v.id));
  const toggleOne = (id: string) => setSelectedIds(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelectedIds(prev => prev.size >= selectableVouchers.length && selectableVouchers.every(v => prev.has(v.id))
    ? new Set() : new Set(selectableVouchers.map(v => v.id)));
  const runBulkCancel = () => {
    const ids = Array.from(selectedIds);
    let ok = 0, skipped = 0;
    for (const id of ids) {
      if (cancelVoucher(id, bulkReason.trim(), user?.name || 'System')) ok++; else skipped++;
    }
    toast({
      title: language === 'hi' ? 'बल्क रद्द पूरा' : 'Bulk cancel done',
      description: language === 'hi'
        ? `${ok} वाउचर रद्द${skipped ? ` · ${skipped} छोड़े गए (system/linked)` : ''}. ये Cancelled सूची में दिखेंगे।`
        : `${ok} cancelled${skipped ? ` · ${skipped} skipped (system/linked)` : ''}. They are listed under Cancelled.`,
    });
    setSelectedIds(new Set());
    setBulkOpen(false); setBulkReason(''); setBulkConfirm('');
  };

  const typeBadgeClass = (type: VoucherType) => {
    if (type === 'receipt') return 'bg-success/20 text-success border-success/30';
    if (type === 'payment') return 'bg-destructive/20 text-destructive border-destructive/30';
    if (type === 'contra') return 'bg-purple-100 text-purple-700 border-purple-300 dark:bg-purple-900/30 dark:text-purple-300';
    return 'bg-info/20 text-info border-info/30';
  };

  const typeLabel = (type: VoucherType) => {
    if (type === 'receipt') return language === 'hi' ? 'रसीद' : 'Receipt';
    if (type === 'payment') return language === 'hi' ? 'भुगतान' : 'Payment';
    if (type === 'contra') return language === 'hi' ? 'कोंट्रा' : 'Contra';
    return language === 'hi' ? 'जर्नल' : 'Journal';
  };

  const handleCSV = () => {
    const getAccName = (id: string) => accounts.find(a => a.id === id)?.name || id;
    const getDr = (v: typeof vouchers[0]) => getVoucherLines(v).filter(l => l.type === 'Dr').map(l => getAccName(l.accountId)).join('; ');
    const getCr = (v: typeof vouchers[0]) => getVoucherLines(v).filter(l => l.type === 'Cr').map(l => getAccName(l.accountId)).join('; ');
    const headers = ['Voucher No', 'Date', 'Type', 'Debit Account', 'Credit Account', 'Amount', 'Narration'];
    const allVouchers = branchVouchers.filter(v => !v.isDeleted);
    const rows = allVouchers.map(v => [v.voucherNo || '', v.date, v.type, getDr(v), getCr(v), v.amount, v.narration || '']);
    downloadCSV(headers, rows, 'vouchers.csv');
  };
  const handleExcel = () => {
    const getAccName = (id: string) => accounts.find(a => a.id === id)?.name || id;
    const getDr = (v: typeof vouchers[0]) => getVoucherLines(v).filter(l => l.type === 'Dr').map(l => getAccName(l.accountId)).join('; ');
    const getCr = (v: typeof vouchers[0]) => getVoucherLines(v).filter(l => l.type === 'Cr').map(l => getAccName(l.accountId)).join('; ');
    const headers = ['Voucher No', 'Date', 'Type', 'Debit Account', 'Credit Account', 'Amount', 'Narration'];
    const allVouchers = branchVouchers.filter(v => !v.isDeleted);
    const rows = allVouchers.map(v => [v.voucherNo || '', v.date, v.type, getDr(v), getCr(v), v.amount, v.narration || '']);
    downloadExcelSingle(headers, rows, 'vouchers.xlsx', 'Vouchers');
  };

  // ── Bill-wise settlement (Tally "Against Reference") — shared by Aasan & Expert modes ──
  const billWiseTiles = (
    <div>
      <h3 className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-2">
        <HandCoins className="h-4 w-4 text-primary" />
        {language === 'hi' ? 'बिल-वार निपटान (Against Reference)' : 'Bill-wise Settlement (Against Reference)'}
      </h3>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
        <button
          onClick={() => setBillWiseMode('receive')}
          className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 border-transparent bg-success/5 hover:border-success/40 hover:bg-success/10 transition-all text-center"
        >
          <span className="text-3xl">🧾</span>
          <span className="text-sm font-medium text-foreground leading-tight">{language === 'hi' ? 'ग्राहक से वसूली' : 'Receive from Customer'}</span>
        </button>
        <button
          onClick={() => setBillWiseMode('pay')}
          className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 border-transparent bg-destructive/5 hover:border-destructive/30 hover:bg-destructive/10 transition-all text-center"
        >
          <span className="text-3xl">💵</span>
          <span className="text-sm font-medium text-foreground leading-tight">{language === 'hi' ? 'आपूर्तिकर्ता को भुगतान' : 'Pay Supplier'}</span>
        </button>
        {([
          ['advance-in', '📥', 'अग्रिम लिया (ग्राहक)', 'Advance received'],
          ['advance-out', '📤', 'अग्रिम दिया (आपूर्तिकर्ता)', 'Advance paid'],
          ['adjust', '🔗', 'अग्रिम बिल में लगाएँ / लौटाएँ', 'Apply / return an advance'],
        ] as const).map(([mode, icon, labelHi, labelEn]) => (
          <button key={mode} onClick={() => { setAdjustFor(undefined); setBillWiseMode(mode); }}
            className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 border-transparent bg-primary/5 hover:border-primary/30 hover:bg-primary/10 transition-all text-center">
            <span className="text-3xl">{icon}</span>
            <span className="text-sm font-medium text-foreground leading-tight">{language === 'hi' ? labelHi : labelEn}</span>
          </button>
        ))}
      </div>
    </div>
  );
  const billWisePanel = billWiseMode && (
    <div className="space-y-4">
      <Button variant="outline" size="sm" className="gap-2" onClick={() => setBillWiseMode(null)}>
        <ArrowLeft className="h-4 w-4" /> {language === 'hi' ? 'वापस' : 'Back'}
      </Button>
      {billWiseMode === 'adjust' ? <AdvanceAdjust initial={adjustFor} /> : <BillWiseSettlement key={billWiseMode} mode={billWiseMode === 'receive' || billWiseMode === 'advance-in' ? 'receive' : 'pay'} advanceOnly={billWiseMode === 'advance-in' || billWiseMode === 'advance-out'} onUseAdvance={partyId => { setAdjustFor({ side: billWiseMode === 'pay' ? 'purchase' : 'sale', partyId }); setBillWiseMode('adjust'); }} compact onDone={() => { setBillWiseMode(null); setActiveTab('list'); }} />}
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <FileText className="h-7 w-7 text-primary" />
            {t('vouchers')}
          </h1>
          <p className="text-muted-foreground">
            {language === 'hi' ? 'वाउचर एंट्री प्रणाली' : 'Voucher Entry System'}
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          {/* Mode Toggle */}
          <div className="flex rounded-lg border overflow-hidden">
            <button
              onClick={() => switchMode('aasan')}
              className={cn(
                'flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors',
                entryMode === 'aasan'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              <Zap className="h-3.5 w-3.5" />
              {language === 'hi' ? 'आसान' : 'Easy'}
            </button>
            <button
              onClick={() => switchMode('expert')}
              title={language === 'hi' ? 'कई नामे + कई जमा पंक्तियों वाला वाउचर (पहले "संयुक्त वाउचर")' : 'Multi-line voucher — many Dr + many Cr lines (formerly "Compound Voucher")'}
              className={cn(
                'flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors border-l',
                entryMode === 'expert'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {language === 'hi' ? 'विशेषज्ञ (कई पंक्तियाँ)' : 'Expert (multi-line)'}
            </button>
          </div>
          <Button variant={activeTab === 'entry' ? 'default' : 'outline'} onClick={() => setActiveTab('entry')}>
            {language === 'hi' ? 'नई एंट्री' : 'New Entry'}
          </Button>
          <Button variant={activeTab === 'list' ? 'default' : 'outline'} onClick={() => setActiveTab('list')}>
            {language === 'hi' ? 'सूची' : 'List'} ({activeCount})
          </Button>
          <Button size="sm" variant="outline" onClick={handleCSV} className="gap-1">
            <Download className="h-4 w-4" />
            CSV
          </Button>
          <Button size="sm" variant="outline" onClick={handleExcel} className="gap-1">
            <FileSpreadsheet className="h-4 w-4" />
            Excel
          </Button>
        </div>
      </div>

      {activeTab === 'entry' && (
        <>
          {savedVoucherNo && (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-success/10 border border-success/30 text-success">
              <CheckCircle className="h-5 w-5" />
              <span className="font-medium">
                {language === 'hi' ? 'वाउचर सफलतापूर्वक सहेजा गया:' : 'Voucher saved successfully:'} {savedVoucherNo}
              </span>
            </div>
          )}

          {billWisePanel}

          {/* ── AASAN MODE ── */}
          {entryMode === 'aasan' && !billWiseMode && (
            <div className="space-y-4">
              {!selectedTemplate && billWiseTiles}
              {!selectedTemplate ? (
                /* Template selection grid */
                <div className="space-y-4">
                  {/* Receipt templates */}
                  <div id="tpl-receipt" className="scroll-mt-20">
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-2">
                      <ArrowDownLeft className="h-4 w-4 text-success" />
                      {language === 'hi' ? 'पैसा आया (रसीद)' : 'Money Received (Receipt)'}
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {usableTemplates.filter(t => t.category === 'receipt').map(tmpl => (
                        <button
                          key={tmpl.id}
                          onClick={() => applyTemplate(tmpl)}
                          className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 border-transparent bg-success/5 hover:border-success/40 hover:bg-success/10 transition-all text-center"
                        >
                          <span className="text-3xl">{tmpl.icon}</span>
                          <span className="text-sm font-medium text-foreground leading-tight">
                            {language === 'hi' ? tmpl.labelHi : tmpl.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* Payment templates */}
                  <div id="tpl-payment" className="scroll-mt-20">
                    <h3 className="text-sm font-semibold text-muted-foreground mb-3 flex items-center gap-2">
                      <ArrowUpRight className="h-4 w-4 text-destructive" />
                      {language === 'hi' ? 'पैसा गया (भुगतान)' : 'Money Paid (Payment)'}
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {usableTemplates.filter(t => t.category === 'payment').map(tmpl => (
                        <button
                          key={tmpl.id}
                          onClick={() => applyTemplate(tmpl)}
                          className="flex flex-col items-center gap-2 p-4 rounded-xl border-2 border-transparent bg-destructive/5 hover:border-destructive/30 hover:bg-destructive/10 transition-all text-center"
                        >
                          <span className="text-3xl">{tmpl.icon}</span>
                          <span className="text-sm font-medium text-foreground leading-tight">
                            {language === 'hi' ? tmpl.labelHi : tmpl.label}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                /* Simplified entry form after template selected */
                <Card className="shadow-card">
                  <div className={cn('p-4 rounded-t-lg flex items-center justify-between text-white', selectedTemplate.category === 'receipt' ? 'bg-success' : 'bg-destructive')}>
                    <div className="flex items-center gap-3">
                      <span className="text-3xl">{selectedTemplate.icon}</span>
                      <div>
                        <h2 className="font-bold text-lg">
                          {language === 'hi' ? selectedTemplate.labelHi : selectedTemplate.label}
                        </h2>
                        <p className="text-sm text-white/80">
                          {(() => {
                            const dr = accounts.find(a => a.id === selectedTemplate.debitAccountId);
                            const cr = accounts.find(a => a.id === selectedTemplate.creditAccountId);
                            return `Dr: ${language === 'hi' ? (dr?.nameHi || dr?.name) : dr?.name} / Cr: ${language === 'hi' ? (cr?.nameHi || cr?.name) : cr?.name}`;
                          })()}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="text-right">
                        <p className="text-white/60 text-xs mb-1">{language === 'hi' ? 'वाउचर नं.' : 'Voucher No.'}</p>
                        <Input
                          value={voucherNoInput}
                          onChange={e => setVoucherNoInput(e.target.value)}
                          placeholder={autoNoLabel}
                          title={autoNoHint}
                          className="h-8 w-36 text-sm bg-white/20 border-white/30 text-white placeholder:text-white/50 text-right"
                        />
                      </div>
                      <button
                        onClick={() => { setSelectedTemplate(null); handleClear(); }}
                        className="p-1.5 rounded-lg bg-white/20 hover:bg-white/30 transition-colors ml-2"
                        title={language === 'hi' ? 'वापस जाएं' : 'Go back'}
                      >
                        <ArrowLeft className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <CardContent className="pt-6">
                    {/* Quick tiles post a plain voucher — say what they do NOT do (usability audit P1-3 / P1-2). */}
                    {(selectedTemplate.creditAccountId === '4101' || selectedTemplate.debitAccountId === '5101') && (
                      <div className="mb-4 p-3 rounded-lg border border-warning/50 bg-warning/10 text-sm">
                        {language === 'hi'
                          ? <>⚠ इस tile से सिर्फ़ रक़म दर्ज होती है — <b>न स्टॉक बदलता है, न GST जुड़ता है</b>। माल की बिक्री या खरीद हो तो <Link to={selectedTemplate.creditAccountId === '4101' ? '/sales' : '/purchases'} className="underline font-medium">{selectedTemplate.creditAccountId === '4101' ? '"बिक्री"' : '"खरीद"'} पेज</Link> से दर्ज करें, वरना समापन माल और व्यापार खाता गलत होंगे।</>
                          : <>⚠ This tile records the amount only — <b>no stock movement, no GST</b>. For goods, use the <Link to={selectedTemplate.creditAccountId === '4101' ? '/sales' : '/purchases'} className="underline font-medium">{selectedTemplate.creditAccountId === '4101' ? 'Sales' : 'Purchases'} page</Link>, or closing stock and the Trading Account will be wrong.</>}
                      </div>
                    )}
                    {selectedTemplate.id === 'salary' && (
                      <div className="mb-4 p-3 rounded-lg border border-warning/50 bg-warning/10 text-sm">
                        {language === 'hi'
                          ? <>⚠ इस महीने का वेतन <b>"वेतन"</b> या <b>"पेरोल"</b> पेज से प्रोसेस किया है तो यह tile न इस्तेमाल करें — वेतन दो बार दर्ज हो जाएगा। यह tile कटौतियाँ (PF/TDS) भी नहीं जोड़ती।</>
                          : <>⚠ If this month's salary was processed on the Salary or Payroll page, do not use this tile — it would be booked twice. This tile also adds no deductions (PF/TDS).</>}
                      </div>
                    )}
                    <form onSubmit={handleSubmit} className="space-y-5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label className="text-base font-semibold">{t('date')}</Label>
                          <Input type="date" value={voucherDate} onChange={(e) => setVoucherDate(e.target.value)} className="h-12 text-lg" required />
                          {voucherDate > todayStr() && (
                            <p className="text-xs text-warning">{language === 'hi' ? '⚠ यह आज के बाद की तारीख है — सही हो तभी सेव करें।' : '⚠ This date is after today — save only if that is intended.'}</p>
                          )}
                        </div>
                        <div className="space-y-2">
                          <Label className="text-base font-semibold">{t('amount')} (₹)</Label>
                          <Input
                            type="number" step="any"
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                            placeholder="0"
                            min="1"
                            className="h-12 text-2xl font-bold text-center"
                            required
                            autoFocus
                          />
                        </div>
                      </div>
                      {/* Bank picker for cash↔bank templates — choose WHICH bank (never post to the group). */}
                      {bankTplSide && bankIds.length >= 1 && (
                        <div className="space-y-2">
                          <Label className="text-base font-semibold">{language === 'hi' ? 'बैंक खाता' : 'Bank Account'}</Label>
                          <BankAccountSelect
                            value={bankTplSide === 'debit' ? debitAccount : creditAccount}
                            onChange={id => bankTplSide === 'debit' ? setDebitAccount(id) : setCreditAccount(id)}
                            className="h-12 w-full rounded-md border border-input bg-background px-3 text-lg"
                          />
                        </div>
                      )}
                      <div className="space-y-2">
                        <Label className="text-base font-semibold">{t('narration')} ({language === 'hi' ? 'वैकल्पिक' : 'Optional'})</Label>
                        <Input
                          value={narration}
                          onChange={(e) => setNarration(e.target.value)}
                          placeholder={language === 'hi' ? 'विवरण...' : 'Details...'}
                          className="h-11"
                        />
                      </div>
                      {touchesBank(debitAccount, creditAccount) && chequeInputs(chequeNo, setChequeNo, chequeDate, setChequeDate)}
                      {billPicker()}
                      {members.length > 0 && (
                        <div className="space-y-2">
                          <Label className="text-base font-semibold">
                            {language === 'hi' ? 'सदस्य से लिंक करें (वैकल्पिक)' : 'Link to Member (Optional)'}
                          </Label>
                          <MemberPicker value={linkedMemberId} onChange={setLinkedMemberId} />
                        </div>
                      )}
                      <ActivityTagSelect id="activityTag1" value={activity} onChange={setActivity} />
                      {approvalOn && (
                      <div className="flex items-center gap-2 pb-2">
                        <input
                          type="checkbox"
                          id="approvalChk1"
                          checked={submitForApproval}
                          onChange={e => setSubmitForApproval(e.target.checked)}
                          className="h-4 w-4 cursor-pointer"
                        />
                        <label htmlFor="approvalChk1" className="text-sm text-gray-600 cursor-pointer">
                          {language === 'hi' ? 'अनुमोदन हेतु भेजें (Maker-Checker)' : 'Submit for Approval (Maker-Checker)'}
                        </label>
                      </div>
                      )}
                      {cashWarningText && (
                        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">⚠️ {cashWarningText}</p>
                      )}
                      <div className="flex gap-3 pt-2 border-t">
                        <Button type="submit" size="lg" className="flex-1 h-12 text-lg gap-2" disabled={saving}>
                          <Save className="h-5 w-5" />
                          {saving ? (language === 'hi' ? 'सेव हो रहा है…' : 'Saving…') : approvalOn && submitForApproval ? (language === 'hi' ? 'अनुमोदन हेतु भेजें' : 'Submit for Approval') : t('save')}
                        </Button>
                        <Button type="button" variant="outline" size="lg" className="gap-2" onClick={() => { setSelectedTemplate(null); handleClear(); }}>
                          <X className="h-5 w-5" />
                          {language === 'hi' ? 'रद्द' : 'Cancel'}
                        </Button>
                      </div>
                    </form>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {/* ── EXPERT MODE ── */}
          {entryMode === 'expert' && !billWiseMode && (
          <div className="space-y-4">
          {billWiseTiles}
          <Tabs value={voucherType} onValueChange={(v) => { setVoucherType(v as VoucherType); setSavedVoucherNo(null); handleClear(); }}>
            <TabsList className="grid w-full grid-cols-4 max-w-xl">
              <TabsTrigger value="receipt" className="gap-1.5">
                <ArrowDownLeft className="h-4 w-4" />
                {language === 'hi' ? 'रसीद' : 'Receipt'}
              </TabsTrigger>
              <TabsTrigger value="payment" className="gap-1.5">
                <ArrowUpRight className="h-4 w-4" />
                {language === 'hi' ? 'भुगतान' : 'Payment'}
              </TabsTrigger>
              <TabsTrigger value="contra" className="gap-1.5">
                <ArrowLeftRight className="h-4 w-4" />
                {language === 'hi' ? 'कोंट्रा' : 'Contra'}
              </TabsTrigger>
              <TabsTrigger value="journal" className="gap-1.5">
                <RefreshCw className="h-4 w-4" />
                {language === 'hi' ? 'जर्नल' : 'Journal'}
              </TabsTrigger>
            </TabsList>

            <TabsContent value={voucherType} className="mt-6">
              <Card className="shadow-card">
                <div className={cn('p-4 rounded-t-lg flex items-center justify-between text-white', currentVoucher.bgColor)}>
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-lg bg-white/20 flex items-center justify-center">
                      <VoucherIcon className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="font-bold text-lg">{currentVoucher.label}</h2>
                      <p className="text-sm text-white/80">{currentVoucher.description}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-white/60 text-xs mb-1">{language === 'hi' ? 'वाउचर नं.' : 'Voucher No.'}</p>
                    <Input
                      value={voucherNoInput}
                      onChange={e => setVoucherNoInput(e.target.value)}
                      placeholder={autoNoLabel}
                      title={autoNoHint}
                      className="h-8 w-36 text-sm bg-white/20 border-white/30 text-white placeholder:text-white/50 text-right"
                    />
                  </div>
                </div>

                <CardContent className="pt-6">
                  <form onSubmit={voucherType === 'contra' ? handleSubmit : handleExpertSubmit} className="space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label className="text-base font-semibold">{t('date')}</Label>
                        <Input type="date" value={voucherDate} onChange={(e) => setVoucherDate(e.target.value)} className="h-12 text-lg" required />
                        {voucherDate > todayStr() && (
                          <p className="text-xs text-warning">{language === 'hi' ? '⚠ यह आज के बाद की तारीख है — सही हो तभी सेव करें।' : '⚠ This date is after today — save only if that is intended.'}</p>
                        )}
                      </div>
                      <div className="space-y-2">
                        <Label className="text-base font-semibold">{language === 'hi' ? 'वाउचर प्रकार' : 'Voucher Type'}</Label>
                        <div className="h-12 flex items-center">
                          <Badge className={cn('text-base px-4 py-2', currentVoucher.bgColor)}>{currentVoucher.label}</Badge>
                        </div>
                      </div>
                    </div>

                    {/* Contra: direction picker */}
                    {voucherType === 'contra' && (
                      <div className="space-y-3">
                        <Label className="text-base font-semibold">{language === 'hi' ? 'हस्तांतरण दिशा' : 'Transfer Direction'}</Label>
                        <div className="grid grid-cols-2 gap-3">
                          <button
                            type="button"
                            onClick={() => setContraDir('cash_to_bank')}
                            className={cn(
                              'flex flex-col items-center gap-2 p-4 rounded-xl border-2 transition-all text-center',
                              contraDir === 'cash_to_bank'
                                ? 'border-purple-500 bg-purple-50 dark:bg-purple-900/20'
                                : 'border-border hover:border-purple-300'
                            )}
                          >
                            <span className="text-2xl">💵→🏦</span>
                            <span className="text-sm font-semibold">{language === 'hi' ? 'नकद → बैंक में जमा' : 'Cash → Bank Deposit'}</span>
                            <span className="text-xs text-muted-foreground">Dr: Bank / Cr: Cash</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setContraDir('bank_to_cash')}
                            className={cn(
                              'flex flex-col items-center gap-2 p-4 rounded-xl border-2 transition-all text-center',
                              contraDir === 'bank_to_cash'
                                ? 'border-purple-500 bg-purple-50 dark:bg-purple-900/20'
                                : 'border-border hover:border-purple-300'
                            )}
                          >
                            <span className="text-2xl">🏦→💵</span>
                            <span className="text-sm font-semibold">{language === 'hi' ? 'बैंक से नकद निकाला' : 'Bank → Cash Withdrawal'}</span>
                            <span className="text-xs text-muted-foreground">Dr: Cash / Cr: Bank</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Contra bank selector — show whenever at least one bank ledger
                        exists, so the user can always see/choose which bank account the
                        transfer uses (not only when there are 2+ banks). */}
                    {voucherType === 'contra' && bankIds.length >= 1 && (
                      <div className="space-y-2">
                        <Label className="text-sm font-medium">{language === 'hi' ? 'बैंक खाता' : 'Bank Account'}</Label>
                        <BankAccountSelect
                          value={contraBankId || bankIds[0] || ACCOUNT_IDS.BANK}
                          onChange={setContraBankId}
                        />
                        {bankIds.length === 1 && (
                          <p className="text-xs text-muted-foreground">
                            {language === 'hi'
                              ? 'और बैंक खाता जोड़ने के लिए ऊपर की सूची में "+ नया बैंक खाता…" चुनें।'
                              : 'To add another bank account, choose "+ New bank account…" in the list above.'}
                          </p>
                        )}
                      </div>
                    )}

                    {/* ── Multi-line entry table (hidden for Contra) ── */}
                    {voucherType !== 'contra' && (
                      <div className="space-y-3">
                        <Label className="text-base font-semibold">{language === 'hi' ? 'नाम-जमा पंक्तियाँ' : 'Debit / Credit Lines'}</Label>
                        <div className="rounded-lg border overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead>
                              <tr className="bg-muted/40 border-b">
                                <th className="w-8 text-xs font-medium text-left px-3 py-2">#</th>
                                <th className="text-xs font-medium text-left px-3 py-2">{language === 'hi' ? 'खाता' : 'Account'}</th>
                                <th className="w-20 text-xs font-medium text-left px-3 py-2">Dr/Cr</th>
                                <th className="w-32 text-xs font-medium text-left px-3 py-2">{language === 'hi' ? 'राशि (₹)' : 'Amount (₹)'}</th>
                                <th className="text-xs font-medium text-left px-3 py-2">{language === 'hi' ? 'विवरण' : 'Narration'}</th>
                                <th className="w-8"></th>
                              </tr>
                            </thead>
                            <tbody>
                              {lines.map((line, idx) => (
                                <tr key={line.id} className={`border-b last:border-0 ${line.type === 'Dr' ? 'bg-blue-50/30' : 'bg-green-50/30'}`}>
                                  <td className="text-xs text-muted-foreground py-2 px-3">{idx + 1}</td>
                                  <td className="py-1 px-1 relative">
                                    <AccountPicker allowCreate
                                      value={line.accountId}
                                      onChange={id => handleLineChange(line.id, 'accountId', id)}
                                      triggerClassName="h-11"
                                    />
                                  </td>
                                  <td className="py-1 px-1">
                                    <Select value={line.type} onValueChange={v => handleLineChange(line.id, 'type', v)}>
                                      <SelectTrigger className="h-9 w-20">
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="Dr"><span className="font-bold text-blue-700">Dr</span></SelectItem>
                                        <SelectItem value="Cr"><span className="font-bold text-green-700">Cr</span></SelectItem>
                                      </SelectContent>
                                    </Select>
                                  </td>
                                  <td className="py-1 px-1">
                                    <Input
                                      type="number" step="any"
                                      value={line.amount}
                                      onChange={e => handleLineChange(line.id, 'amount', e.target.value)}
                                      placeholder="0"
                                      min="0"
                                      className="h-9 text-right font-mono"
                                    />
                                  </td>
                                  <td className="py-1 px-1">
                                    <Input
                                      value={line.narration}
                                      onChange={e => handleLineChange(line.id, 'narration', e.target.value)}
                                      placeholder={language === 'hi' ? 'विवरण...' : 'Note...'}
                                      className="h-9"
                                    />
                                  </td>
                                  <td className="py-1 px-1">
                                    {lines.length > 2 && (
                                      <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-destructive" onClick={() => handleRemoveLine(line.id)}>
                                        <Minus className="h-3.5 w-3.5" />
                                      </Button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {/* Add line buttons */}
                        <div className="flex gap-2">
                          <Button type="button" variant="outline" size="sm" className="gap-1.5 text-blue-700 border-blue-300" onClick={() => handleAddLine('Dr')}>
                            <Plus className="h-3.5 w-3.5" />
                            {language === 'hi' ? 'डेबिट पंक्ति जोड़ें' : 'Add Dr Line'}
                          </Button>
                          <Button type="button" variant="outline" size="sm" className="gap-1.5 text-green-700 border-green-300" onClick={() => handleAddLine('Cr')}>
                            <Plus className="h-3.5 w-3.5" />
                            {language === 'hi' ? 'क्रेडिट पंक्ति जोड़ें' : 'Add Cr Line'}
                          </Button>
                        </div>
                        {/* Balance indicator */}
                        <div className={cn(
                          'flex items-center justify-between rounded-lg px-4 py-2.5 text-sm font-medium',
                          linesBalanced ? 'bg-success/10 border border-success/30 text-success' : 'bg-amber-50 border border-amber-300 text-amber-700'
                        )}>
                          <div className="flex gap-4">
                            <span>{language === 'hi' ? 'नाम (Dr)' : 'Dr'}: <strong>₹{drTotal.toLocaleString('hi-IN')}</strong></span>
                            <span>{language === 'hi' ? 'जमा (Cr)' : 'Cr'}: <strong>₹{crTotal.toLocaleString('hi-IN')}</strong></span>
                          </div>
                          {linesBalanced
                            ? <span className="flex items-center gap-1">{language === 'hi' ? 'संतुलित' : 'Balanced'} ✓</span>
                            : <span>{language === 'hi' ? 'अंतर' : 'Diff'}: ₹{lineDiff.toLocaleString('hi-IN')}</span>
                          }
                        </div>
                      </div>
                    )}

                    {/* Contra still uses single amount */}
                    {voucherType === 'contra' && (
                    <div className="space-y-2">
                      <Label className="text-base font-semibold">{t('amount')} (₹)</Label>
                      <Input
                        type="number" step="any"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        placeholder="0"
                        min="1"
                        className="h-14 text-2xl font-bold text-center"
                        required
                      />
                      {amount && Number(amount) > 0 && (
                        <p className="text-sm text-muted-foreground text-center">
                          {new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(Number(amount))}
                        </p>
                      )}
                    </div>
                    )}

                    <div className="space-y-2">
                      <Label className="text-base font-semibold">{t('narration')}</Label>
                      <Textarea
                        value={narration}
                        onChange={(e) => setNarration(e.target.value)}
                        placeholder={language === 'hi' ? 'लेनदेन का विवरण लिखें...' : 'Enter transaction details...'}
                        className="min-h-20 text-base"
                      />
                    </div>
                    {(voucherType === 'contra' || touchesBank(debitAccount, creditAccount) || (entryMode === 'expert' && touchesBank(...lines.map(l => l.accountId))))
                      && chequeInputs(chequeNo, setChequeNo, chequeDate, setChequeDate)}
                    {billPicker()}

                    {members.length > 0 && (
                      <div className="space-y-2">
                        <Label className="text-base font-semibold">
                          {language === 'hi' ? 'सदस्य से लिंक करें (वैकल्पिक)' : 'Link to Member (Optional)'}
                        </Label>
                        <MemberPicker value={linkedMemberId} onChange={setLinkedMemberId} />
                        <p className="text-xs text-muted-foreground">
                          {language === 'hi' ? 'यह लेनदेन सदस्य के लेजर में दिखेगा' : 'This transaction will appear in the member\'s share ledger'}
                        </p>
                      </div>
                    )}

                    <ActivityTagSelect id="activityTag2" value={activity} onChange={setActivity} />
                    {approvalOn && (
                    <div className="flex items-center gap-2 pb-2">
                      <input
                        type="checkbox"
                        id="approvalChk2"
                        checked={submitForApproval}
                        onChange={e => setSubmitForApproval(e.target.checked)}
                        className="h-4 w-4 cursor-pointer"
                      />
                      <label htmlFor="approvalChk2" className="text-sm text-gray-600 cursor-pointer">
                        {language === 'hi' ? 'अनुमोदन हेतु भेजें (Maker-Checker)' : 'Submit for Approval (Maker-Checker)'}
                      </label>
                    </div>
                    )}
                    {cashWarningText && (
                      <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">⚠️ {cashWarningText}</p>
                    )}
                    {/* LIVE-06: say WHY Save is disabled instead of a silent grey button. */}
                    {!saving && voucherType !== 'contra' && !linesBalanced && (
                      <p className="text-sm text-muted-foreground" role="status">
                        {drTotal <= 0 || crTotal <= 0
                          ? (language === 'hi' ? 'सेव करने के लिए कम से कम एक Dr और एक Cr पंक्ति में खाता और रक़म भरें।' : 'To save, fill an account and amount in at least one Dr and one Cr line.')
                          : (language === 'hi' ? `सेव करने के लिए Dr और Cr बराबर करें — अभी ₹${lineDiff.toLocaleString('en-IN', { maximumFractionDigits: 2 })} का अंतर है।` : `To save, make Dr and Cr equal — they differ by ₹${lineDiff.toLocaleString('en-IN', { maximumFractionDigits: 2 })}.`)}
                      </p>
                    )}
                    <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t">
                      <Button type="submit" size="lg" className="flex-1 h-12 text-lg gap-2" disabled={saving || (voucherType !== 'contra' && !linesBalanced)}>
                        <Save className="h-5 w-5" />
                        {saving ? (language === 'hi' ? 'सेव हो रहा है…' : 'Saving…') : approvalOn && submitForApproval ? (language === 'hi' ? 'अनुमोदन हेतु भेजें' : 'Submit for Approval') : t('save')}
                      </Button>
                      <Button type="button" variant="outline" size="lg" className="gap-2" onClick={() => handleClear()}>
                        <X className="h-5 w-5" />
                        {language === 'hi' ? 'साफ़ करें' : 'Clear'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
          </div>
          )}
        </>
      )}

      {activeTab === 'list' && (
        <Card className="shadow-card">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-lg">
              {showCancelled
                ? (language === 'hi' ? `रद्द वाउचर (${cancelledCount})` : `Cancelled Vouchers (${cancelledCount})`)
                : (language === 'hi' ? `सभी वाउचर (${activeCount})` : `All Vouchers (${activeCount})`)}
            </CardTitle>
            {cancelledCount > 0 && (
              <Button variant="outline" size="sm" className="gap-2" onClick={() => setShowCancelled(s => !s)}>
                {showCancelled ? <><Eye className="h-4 w-4" />{language === 'hi' ? 'सक्रिय दिखाएं' : 'Show Active'}</> : <><EyeOff className="h-4 w-4" />{language === 'hi' ? `रद्द (${cancelledCount})` : `Cancelled (${cancelledCount})`}</>}
              </Button>
            )}
            {showCancelled && (
              // The cancelled-voucher audit register (who / when / why, date filter, PDF) — no longer a separate menu entry.
              <Link to="/deleted-vouchers" className="text-xs text-primary underline">{language === 'hi' ? 'रद्द वाउचर रजिस्टर (किसने, कब, क्यों) →' : 'Cancelled-voucher register (who, when, why) →'}</Link>
            )}
          </CardHeader>
          <CardContent>
            {/* Admin-only bulk-cancel action bar — appears once rows are selected */}
            {isAdmin && !showCancelled && selectedIds.size > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2.5">
                <span className="text-sm font-medium">
                  {language === 'hi' ? `${selectedIds.size} वाउचर चुने गए` : `${selectedIds.size} selected`}
                </span>
                {selectedIds.size > BULK_CANCEL_CAP && (
                  <span className="text-xs text-destructive font-medium">
                    {language === 'hi' ? `एक बार में अधिकतम ${BULK_CANCEL_CAP}` : `Max ${BULK_CANCEL_CAP} at a time`}
                  </span>
                )}
                <div className="ml-auto flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                    {language === 'hi' ? 'हटाएँ' : 'Clear'}
                  </Button>
                  <Button variant="destructive" size="sm" className="gap-2"
                    disabled={selectedIds.size === 0 || selectedIds.size > BULK_CANCEL_CAP}
                    onClick={() => { setBulkReason(''); setBulkConfirm(''); setBulkOpen(true); }}>
                    <Trash2 className="h-4 w-4" />
                    {language === 'hi' ? `चुने हुए रद्द करें (${selectedIds.size})` : `Cancel selected (${selectedIds.size})`}
                  </Button>
                </div>
              </div>
            )}
            {/* PERF-01: search across voucher no., narration, amount, date and account names */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-80">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input value={listQuery} onChange={e => setListQuery(e.target.value)} className="pl-8 h-9"
                  placeholder={language === 'hi' ? 'खोजें — वाउचर नं., विवरण, राशि, खाता…' : 'Search — voucher no., narration, amount, account…'}
                  aria-label={language === 'hi' ? 'वाउचर खोजें' : 'Search vouchers'} />
              </div>
              {listQuery.trim() && (
                <span className="text-xs text-muted-foreground">
                  {language === 'hi' ? `${sortedVouchers.length} वाउचर मिले` : `${sortedVouchers.length} found`}
                </span>
              )}
              {!showCancelled && (noBillCount > 0 || onlyNoBill) && (
                <Button variant={onlyNoBill ? 'default' : 'outline'} size="sm" className="h-9 gap-1" onClick={() => setOnlyNoBill(o => !o)}
                  title={language === 'hi' ? 'भुगतान / खरीद वाउचर जिनके साथ बिल की कॉपी नहीं है' : 'Payment / purchase vouchers with no bill copy'}>
                  <Paperclip className="h-4 w-4" />
                  {language === 'hi' ? `बिना बिल (${noBillCount})` : `No bill (${noBillCount})`}
                </Button>
              )}
            </div>
            {sortedVouchers.length === 0 ? (
              vouchers.filter(v => !v.isDeleted).length === 0 ? (
                <EmptyState
                  icon={FileText}
                  title={language === 'hi' ? 'अभी कोई वाउचर नहीं' : 'No vouchers yet'}
                  description={language === 'hi' ? "ऊपर 'पैसा आया (रसीद) / पैसा गया (भुगतान)' टेम्पलेट से अपना पहला वाउचर बनाएँ।" : "Use the 'Money in (Receipt) / Money out (Payment)' templates above to make your first voucher."}
                  actionLabel={language === 'hi' ? 'ऊपर जाएँ' : 'Go to entry'}
                  onAction={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                />
              ) : (
                <p className="text-center text-muted-foreground py-12">{language === 'hi' ? 'इस फ़िल्टर में कोई वाउचर नहीं' : 'No vouchers match this filter'}</p>
              )
            ) : (
              <div className="rounded-lg border overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/50">
                      {isAdmin && !showCancelled && (
                        <TableHead className="w-10">
                          <input type="checkbox" className="h-4 w-4 cursor-pointer align-middle"
                            checked={allSelected}
                            onChange={toggleAll}
                            title={language === 'hi' ? 'सभी चुनें' : 'Select all'}
                            disabled={selectableVouchers.length === 0} />
                        </TableHead>
                      )}
                      <TableHead className="font-semibold">{t('voucherNo')}</TableHead>
                      <TableHead className="font-semibold">{t('date')}</TableHead>
                      <TableHead className="font-semibold">{language === 'hi' ? 'प्रकार' : 'Type'}</TableHead>
                      <TableHead className="font-semibold">{language === 'hi' ? 'डेबिट खाता' : 'Debit A/c'}</TableHead>
                      <TableHead className="font-semibold">{language === 'hi' ? 'क्रेडिट खाता' : 'Credit A/c'}</TableHead>
                      <TableHead className="font-semibold text-right">{t('amount')}</TableHead>
                      <TableHead className="font-semibold">{t('narration')}</TableHead>
                      <TableHead className="font-semibold text-center">{language === 'hi' ? 'क्रिया' : 'Actions'}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {listSlice.rows.map(v => {
                      const drLines = getVoucherLines(v).filter(l => l.type === 'Dr');
                      const crLines = getVoucherLines(v).filter(l => l.type === 'Cr');
                      const debitAcc = accountById.get(drLines[0]?.accountId);
                      const creditAcc = accountById.get(crLines[0]?.accountId);
                      const cancelled = !!v.isDeleted;
                      // ECR-08: reversed / reversal / checker-approved entries are edit-locked (same rule as updateVoucher).
                      const editLocked = isEditLocked(v, !!society.approvalRequired);
                      return (
                        <TableRow key={v.id} className={cn('hover:bg-muted/30', cancelled && 'opacity-50 bg-red-50/30 dark:bg-red-900/10', selectedIds.has(v.id) && 'bg-destructive/5')}>
                          {isAdmin && !showCancelled && (
                            <TableCell className="w-10">
                              {bulkCancellable(v) ? (
                                <input type="checkbox" className="h-4 w-4 cursor-pointer align-middle"
                                  checked={selectedIds.has(v.id)}
                                  onChange={() => toggleOne(v.id)} />
                              ) : (
                                <span className="inline-block h-4 w-4" title={language === 'hi' ? 'System/linked — bulk में नहीं' : 'System/linked — not bulk-cancellable'} />
                              )}
                            </TableCell>
                          )}
                          <TableCell>
                            <Badge variant="outline" className={cn('font-mono text-xs', cancelled && 'line-through opacity-60')}>{v.voucherNo}</Badge>
                            {cancelled && <Badge variant="destructive" className="ml-1 text-xs py-0">{language === 'hi' ? 'रद्द' : 'Cancelled'}</Badge>}
                            {v.reversedBy && <Badge className="ml-1 text-xs py-0 bg-amber-100 text-amber-800 border-amber-300">{language === 'hi' ? 'उलटा गया' : 'Reversed'}</Badge>}
                            {v.reversalOf && <Badge className="ml-1 text-xs py-0 bg-blue-100 text-blue-800 border-blue-300">{language === 'hi' ? 'रिवर्सल' : 'Reversal'}</Badge>}
                            {/* UX-01: a pending voucher is counted nowhere until approved — say so on the row. */}
                            {!cancelled && v.approvalStatus === 'pending' && <Badge data-testid="voucher-pending-badge" className="ml-1 text-xs py-0 bg-orange-100 text-orange-800 border-orange-300" title={language === 'hi' ? 'मंज़ूरी तक किताबों में नहीं गिना जाता' : 'Not counted in the books until approved'}>{language === 'hi' ? 'लंबित' : 'Pending'}</Badge>}
                            {!cancelled && v.approvalStatus === 'rejected' && <Badge variant="destructive" className="ml-1 text-xs py-0">{language === 'hi' ? 'अस्वीकृत' : 'Rejected'}</Badge>}
                          </TableCell>
                          <TableCell className={cn('font-medium', cancelled && 'line-through')}>
                            {fmtDate(v.date)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={typeBadgeClass(v.type)}>
                              {typeLabel(v.type)}
                            </Badge>
                          </TableCell>
                          <TableCell className={cn('text-sm', cancelled && 'line-through')}>
                            {language === 'hi' ? (debitAcc?.nameHi || debitAcc?.name) : debitAcc?.name}
                          </TableCell>
                          <TableCell className={cn('text-sm', cancelled && 'line-through')}>
                            {language === 'hi' ? (creditAcc?.nameHi || creditAcc?.name) : creditAcc?.name}
                          </TableCell>
                          <TableCell className={cn('text-right font-semibold', cancelled && 'line-through')}>
                            {new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(v.amount)}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground max-w-32 truncate">
                            {cancelled ? <span className="text-destructive text-xs">{v.deletedReason || 'Cancelled'}</span> : v.narration}
                          </TableCell>
                          <TableCell className="text-center">
                            <div className="flex items-center justify-center gap-1">
                              <Button variant="ghost" size="icon" className="h-9 w-9 text-green-600 hover:bg-green-50"
                                title={language === 'hi' ? 'Voucher PDF' : 'Voucher PDF'}
                                onClick={() => handlePrintVoucher(v.id)}>
                                <Printer className="h-4 w-4" />
                              </Button>
                              {(() => {
                                const n = billsByVoucher.get(v.id)?.length ?? 0;
                                return (
                                  <Button variant="ghost" size="sm" className={cn('h-9 px-2 gap-0.5', n ? 'text-blue-700' : 'text-muted-foreground')}
                                    title={language === 'hi' ? (n ? `बिल की कॉपी (${n})` : 'बिल की कॉपी जोड़ें') : (n ? `Bill copies (${n})` : 'Add bill copy')}
                                    aria-label={language === 'hi' ? 'बिल की कॉपी' : 'Bill copies'}
                                    onClick={() => setAttachFor(v.id)}>
                                    <Paperclip className="h-4 w-4" />{n > 0 && <span className="text-xs">{n}</span>}
                                  </Button>
                                );
                              })()}
                              {canShareReceipt(v) && (() => {
                                const share = receiptShare(v);
                                return <WhatsAppShareButton kind="receipt" iconOnly hi={language === 'hi'} phone={share.phone} message={share.message}
                                  getPdf={() => handlePrintVoucher(v.id, 'file')} />;
                              })()}
                              {canEdit && !cancelled && !editLocked && (
                                <Button variant="ghost" size="icon" className="h-9 w-9 text-primary hover:bg-primary/10"
                                  title={language === 'hi' ? 'संपादित करें' : 'Edit'}
                                  onClick={() => openEdit(v)}>
                                  <Pencil className="h-4 w-4" />
                                </Button>
                              )}
                              {canEdit && !cancelled && !v.reversedBy && !v.reversalOf && (
                                <Button variant="ghost" size="icon" className="h-9 w-9 text-amber-600 hover:bg-amber-50"
                                  title={language === 'hi' ? 'रिवर्स करें (Reversal voucher बनेगा)' : 'Reverse (posts a reversal voucher)'}
                                  onClick={() => { setReverseId(v.id); setReverseReason(''); }}>
                                  <ArrowLeftRight className="h-4 w-4" />
                                </Button>
                              )}
                              {canDelete && !cancelled && (
                                <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive hover:text-destructive hover:bg-destructive/10"
                                  aria-label={language === 'hi' ? 'वाउचर रद्द करें' : 'Cancel voucher'} title={language === 'hi' ? 'वाउचर रद्द करें' : 'Cancel voucher'}
                                  onClick={() => { setCancelId(v.id); setCancelReason(''); }}>
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {listSlice.pages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-sm">
                    <span className="text-muted-foreground">
                      {language === 'hi'
                        ? `${listSlice.total} में से ${listSlice.from}–${listSlice.to}`
                        : `${listSlice.from}–${listSlice.to} of ${listSlice.total}`}
                    </span>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" disabled={listSlice.page <= 1} onClick={() => setListPage(listSlice.page - 1)}>
                        {language === 'hi' ? '← पिछला' : '← Prev'}
                      </Button>
                      <span className="tabular-nums">{listSlice.page} / {listSlice.pages}</span>
                      <Button variant="outline" size="sm" disabled={listSlice.page >= listSlice.pages} onClick={() => setListPage(listSlice.page + 1)}>
                        {language === 'hi' ? 'अगला →' : 'Next →'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Edit Voucher Dialog */}
      <Dialog open={!!editId} onOpenChange={open => !open && setEditId(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-5 w-5 text-primary" />
              {language === 'hi' ? 'वाउचर संपादित करें' : 'Edit Voucher'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>{t('date')}</Label>
                <Input type="date" value={editDate} onChange={e => setEditDate(e.target.value)} className="h-9" />
              </div>
              <div className="space-y-1.5">
                <Label>{language === 'hi' ? 'वाउचर प्रकार' : 'Voucher Type'}</Label>
                <Select value={editType} onValueChange={v => setEditType(v as VoucherType)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="receipt">{language === 'hi' ? 'रसीद' : 'Receipt'}</SelectItem>
                    <SelectItem value="payment">{language === 'hi' ? 'भुगतान' : 'Payment'}</SelectItem>
                    <SelectItem value="journal">{language === 'hi' ? 'जर्नल' : 'Journal'}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {!editIsCompound && (
              <>
                <div className="space-y-1.5">
                  <Label><span className="text-destructive font-bold">Dr.</span> {language === 'hi' ? 'नाम खाता' : 'Debit Account'}</Label>
                  <AccountPicker allowCreate value={editDebit} onChange={setEditDebit} triggerClassName="h-9" />
                </div>
                <div className="space-y-1.5">
                  <Label><span className="text-success font-bold">Cr.</span> {language === 'hi' ? 'जमा खाता' : 'Credit Account'}</Label>
                  <AccountPicker allowCreate value={editCredit} onChange={setEditCredit} triggerClassName="h-9" />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('amount')} (₹)</Label>
                  <Input type="number" step="any" value={editAmount} onChange={e => setEditAmount(e.target.value)} min="1" className="h-10 text-lg font-bold text-center" />
                </div>
              </>
            )}
            {editIsCompound && (
              <div className="space-y-3">
                <Label className="text-sm font-semibold">{language === 'hi' ? 'नाम-जमा पंक्तियाँ (Compound)' : 'Debit / Credit Lines (Compound)'}</Label>
                <div className="rounded-lg border overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-muted/40 border-b">
                        <th className="text-xs font-medium text-left px-2 py-2">{language === 'hi' ? 'खाता' : 'Account'}</th>
                        <th className="w-16 text-xs font-medium text-left px-1 py-2">Dr/Cr</th>
                        <th className="w-28 text-xs font-medium text-left px-1 py-2">{language === 'hi' ? 'राशि' : 'Amount'}</th>
                        <th className="w-8"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {editLines.map(line => (
                        <tr key={line.id} className={`border-b last:border-0 ${line.type === 'Dr' ? 'bg-blue-50/30' : 'bg-green-50/30'}`}>
                          <td className="py-1 px-1"><AccountPicker allowCreate value={line.accountId} onChange={id => handleEditLineChange(line.id, 'accountId', id)} triggerClassName="h-9" /></td>
                          <td className="py-1 px-1">
                            <Select value={line.type} onValueChange={v => handleEditLineChange(line.id, 'type', v)}>
                              <SelectTrigger className="h-9 w-16"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="Dr"><span className="font-bold text-blue-700">Dr</span></SelectItem>
                                <SelectItem value="Cr"><span className="font-bold text-green-700">Cr</span></SelectItem>
                              </SelectContent>
                            </Select>
                          </td>
                          <td className="py-1 px-1"><Input type="number" step="any" value={line.amount} onChange={e => handleEditLineChange(line.id, 'amount', e.target.value)} min="0" className="h-9 text-right font-mono" /></td>
                          <td className="py-1 px-1">
                            {editLines.length > 2 && (
                              <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-destructive" onClick={() => handleEditRemoveLine(line.id)}>
                                <Minus className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" className="gap-1.5 text-blue-700 border-blue-300" onClick={() => handleEditAddLine('Dr')}>
                    <Plus className="h-3.5 w-3.5" />{language === 'hi' ? 'डेबिट पंक्ति' : 'Add Dr'}
                  </Button>
                  <Button type="button" variant="outline" size="sm" className="gap-1.5 text-green-700 border-green-300" onClick={() => handleEditAddLine('Cr')}>
                    <Plus className="h-3.5 w-3.5" />{language === 'hi' ? 'क्रेडिट पंक्ति' : 'Add Cr'}
                  </Button>
                </div>
                <div className={cn('flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium',
                  editLinesBalanced ? 'bg-success/10 border border-success/30 text-success' : 'bg-amber-50 border border-amber-300 text-amber-700')}>
                  <div className="flex gap-4">
                    <span>Dr: <strong>₹{editDrTotal.toLocaleString('hi-IN')}</strong></span>
                    <span>Cr: <strong>₹{editCrTotal.toLocaleString('hi-IN')}</strong></span>
                  </div>
                  {editLinesBalanced
                    ? <span>{language === 'hi' ? 'संतुलित' : 'Balanced'} ✓</span>
                    : <span>{language === 'hi' ? 'अंतर' : 'Diff'}: ₹{editLineDiff.toLocaleString('hi-IN')}</span>}
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label>{t('narration')}</Label>
              <Textarea value={editNarration} onChange={e => setEditNarration(e.target.value)} rows={2} placeholder={language === 'hi' ? 'विवरण...' : 'Narration...'} />
              {(editType === 'contra' || (editIsCompound ? touchesBank(...editLines.map(l => l.accountId)) : touchesBank(editDebit, editCredit)))
                && <div className="pt-2">{chequeInputs(editChequeNo, setEditChequeNo, editChequeDate, setEditChequeDate, true)}</div>}
              {editId && (
                <Button type="button" variant="outline" size="sm" className="mt-2 gap-1" onClick={() => setAttachFor(editId)}>
                  <Paperclip className="h-4 w-4" />{language === 'hi' ? `बिल की कॉपी (${billsByVoucher.get(editId)?.length ?? 0})` : `Bill copies (${billsByVoucher.get(editId)?.length ?? 0})`}
                </Button>
              )}
              {editActivityLocked && editActivity && (
                <p className="text-sm text-muted-foreground">
                  {language === 'hi' ? 'गतिविधि: ' : 'Activity: '}<span className="font-medium text-foreground">{activityLabel(editActivity)}</span>
                  {language === 'hi' ? ' — अभी edit में नहीं बदलती (सर्वर अपडेट बाकी)।' : ' — not editable yet (server update pending).'}
                </p>
              )}
            </div>
            {!editActivityLocked && (
              <ActivityTagSelect id="activityTagEdit" value={editActivity} onChange={setEditActivity} />
            )}
            {members.length > 0 && (
              <div className="space-y-1.5">
                <Label>{language === 'hi' ? 'सदस्य (वैकल्पिक)' : 'Member (Optional)'}</Label>
                <Select value={editMemberId || '__none__'} onValueChange={v => setEditMemberId(v === '__none__' ? '' : v)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{language === 'hi' ? 'कोई नहीं' : 'None'}</SelectItem>
                    {members.map(m => <SelectItem key={m.id} value={m.id}>{m.memberId} — {m.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditId(null)} className="gap-1.5">
              <X className="h-4 w-4" />{language === 'hi' ? 'रद्द' : 'Cancel'}
            </Button>
            <Button size="sm" onClick={handleEditSave} className="gap-1.5">
              <Save className="h-4 w-4" />{language === 'hi' ? 'सहेजें' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!cancelId} onOpenChange={open => !open && setCancelId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{language === 'hi' ? 'वाउचर रद्द करें?' : 'Cancel Voucher?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {/* LIVE-03: say WHICH voucher — number, date, amount, narration — before it is cancelled. */}
              {(() => { const cv = vouchers.find(v => v.id === cancelId); return cv ? (
                <span className="block mb-2 rounded-md border bg-muted/40 px-3 py-2 text-foreground">
                  <span className="font-mono font-semibold">{cv.voucherNo}</span>{' · '}{fmtDate(cv.date)}{' · '}<span className="font-semibold">₹{Number(cv.amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  {cv.narration ? <span className="block text-xs text-muted-foreground mt-0.5">{cv.narration}</span> : null}
                </span>
              ) : null; })()}
              {language === 'hi'
                ? 'यह वाउचर रद्द (cancelled) किया जाएगा। यह लेखांकन से हट जाएगा लेकिन ऑडिट रिकॉर्ड में रहेगा।'
                : 'This voucher will be marked as cancelled. It will be excluded from accounts but remain in audit records.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* Warning for purchase/sale linked vouchers — only show "go to module" when the
              parent record actually points to THIS voucher. If it points elsewhere (or
              parent doesn't exist), this is a duplicate/orphan and is safe to cancel here. */}
          {cancelId && (() => {
            const v = vouchers.find(x => x.id === cancelId);
            const paidBills = advanceAdjustments.filter(a => !a.isDeleted && a.voucherId === cancelId);
            if (paidBills.length > 0) return (
              <div className="mx-4 mb-2 p-3 bg-orange-50 border border-orange-300 rounded text-sm text-orange-800">
                ⚠️ {language === 'hi'
                  ? `इस अग्रिम से ये बिल चुके हैं: ${paidBills.map(a => a.billNo).join(', ')}। रद्द करने पर ये फिर बकाया दिखेंगे।`
                  : `This advance paid these bills: ${paidBills.map(a => a.billNo).join(', ')}. If you cancel it, they will show as due again.`}
              </div>
            );
            if (v?.refType === 'purchase') {
              const parent = purchases.find(p => p.id === v.refId);
              const isActive = parent && parent.voucherId === v.id;
              if (isActive) return (
                <div className="mx-4 mb-2 p-3 bg-orange-50 border border-orange-300 rounded text-sm text-orange-800">
                  ⚠️ <strong>{language === 'hi' ? 'चेतावनी:' : 'Warning:'}</strong>{' '}
                  {language === 'hi'
                    ? 'यह वाउचर Purchase Management से बना है — इसे यहाँ रद्द नहीं किया जा सकता। Purchase Management → Purchase List से delete करें (तभी stock भी सही रहेगा)।'
                    : 'This voucher was created by Purchase Management — it cannot be cancelled here. Delete it from Purchase Management → Purchase List (so stock stays correct).'}
                </div>
              );
              return (
                <div className="mx-4 mb-2 p-3 bg-blue-50 border border-blue-300 rounded text-sm text-blue-800">
                  ℹ️ <strong>{language === 'hi' ? 'Orphan/Duplicate:' : 'Orphan/Duplicate:'}</strong>{' '}
                  {language === 'hi'
                    ? 'यह purchase voucher है पर इसका parent purchase अब इसे reference नहीं करता (duplicate/orphan है)। यहाँ से safely cancel कर सकते हैं।'
                    : 'This is a purchase voucher whose parent purchase no longer references it (duplicate/orphan). It is safe to cancel here.'}
                </div>
              );
            }
            if (v?.refType === 'sale') {
              const parent = sales.find(s => s.id === v.refId);
              const isActive = parent && parent.voucherId === v.id;
              if (isActive) return (
                <div className="mx-4 mb-2 p-3 bg-orange-50 border border-orange-300 rounded text-sm text-orange-800">
                  ⚠️ <strong>{language === 'hi' ? 'चेतावनी:' : 'Warning:'}</strong>{' '}
                  {language === 'hi'
                    ? 'यह वाउचर Sale Management से बना है — इसे यहाँ रद्द नहीं किया जा सकता। Sale Management → Sale List से delete करें (तभी stock वापस आएगी)।'
                    : 'This voucher was created by Sale Management — it cannot be cancelled here. Delete it from Sale Management → Sale List (so stock is restored).'}
                </div>
              );
              return (
                <div className="mx-4 mb-2 p-3 bg-blue-50 border border-blue-300 rounded text-sm text-blue-800">
                  ℹ️ <strong>{language === 'hi' ? 'Orphan/Duplicate:' : 'Orphan/Duplicate:'}</strong>{' '}
                  {language === 'hi'
                    ? 'यह sale voucher है पर इसका parent sale अब इसे reference नहीं करता (duplicate/orphan है)। यहाँ से safely cancel कर सकते हैं।'
                    : 'This is a sale voucher whose parent sale no longer references it (duplicate/orphan). It is safe to cancel here.'}
                </div>
              );
            }
            return null;
          })()}
          <div className="px-4 pb-2">
            <Label className="text-sm font-medium">{language === 'hi' ? 'रद्द करने का कारण *' : 'Cancellation Reason *'}</Label>
            <Textarea
              className="mt-1"
              rows={2}
              placeholder={language === 'hi' ? 'कारण लिखें...' : 'Enter reason...'}
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setCancelId(null)}>{language === 'hi' ? 'वापस' : 'Back'}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                if (cancelId && cancelReason.trim()) {
                  const ok = cancelVoucher(cancelId, cancelReason.trim(), user?.name || 'System');
                  if (ok) toast({ title: language === 'hi' ? 'वाउचर रद्द किया गया' : 'Voucher cancelled' });
                  setCancelId(null);
                }
              }}
              disabled={!cancelReason.trim() || cancelLinkedActive}
            >
              {language === 'hi' ? 'रद्द करें' : 'Cancel Voucher'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Admin-only bulk cancel — reason + typed confirmation */}
      <AlertDialog open={bulkOpen} onOpenChange={open => { if (!open) { setBulkOpen(false); setBulkConfirm(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-destructive">
              {language === 'hi' ? `${selectedIds.size} वाउचर रद्द करें?` : `Cancel ${selectedIds.size} vouchers?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {language === 'hi'
                ? 'चुने हुए सभी वाउचर soft-cancel होंगे (उनकी entries/stock/sale सहित)। ये Cancelled सूची में दिखेंगे (hard-delete नहीं होता), पर वापस restore नहीं होंगे — ग़लती हो तो नया वाउचर बनाएँ।'
                : 'All selected vouchers will be soft-cancelled (with their entries/stock/sale). They stay visible in the Cancelled list (nothing is hard-deleted) but cannot be restored — post a new voucher instead.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-4 pb-2 space-y-3">
            <div>
              <Label className="text-sm font-medium">{language === 'hi' ? 'रद्द करने का कारण *' : 'Cancellation Reason *'}</Label>
              <Textarea className="mt-1" rows={2}
                placeholder={language === 'hi' ? 'कारण लिखें...' : 'Enter reason...'}
                value={bulkReason} onChange={e => setBulkReason(e.target.value)} />
            </div>
            <div>
              <Label className="text-sm font-medium">
                {language === 'hi' ? 'पुष्टि हेतु "CANCEL" लिखें *' : 'Type "CANCEL" to confirm *'}
              </Label>
              <Input className="mt-1" value={bulkConfirm} onChange={e => setBulkConfirm(e.target.value)} placeholder="CANCEL" />
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setBulkOpen(false); setBulkConfirm(''); }}>{language === 'hi' ? 'वापस' : 'Back'}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={!bulkReason.trim() || bulkConfirm.trim().toUpperCase() !== 'CANCEL' || selectedIds.size === 0 || selectedIds.size > BULK_CANCEL_CAP}
              onClick={runBulkCancel}>
              {language === 'hi' ? `हाँ, ${selectedIds.size} रद्द करें` : `Yes, cancel ${selectedIds.size}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ECR-08: Reverse voucher (posts a linked contra reversal) */}
      <AlertDialog open={!!reverseId} onOpenChange={open => !open && setReverseId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{language === 'hi' ? 'वाउचर रिवर्स करें?' : 'Reverse Voucher?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {language === 'hi'
                ? 'इस वाउचर को edit करने के बजाय एक Reversal voucher (उल्टी Dr/Cr entry) पोस्ट होगा। मूल और reversal दोनों ledger में रहेंगे (net zero) — audit के लिए दोनों दिखेंगे।'
                : 'Instead of editing, a Reversal voucher (contra Dr/Cr entry) will be posted. Both the original and the reversal stay in the ledger (net zero) — audit-visible.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-4 pb-2">
            <Label className="text-sm font-medium">{language === 'hi' ? 'रिवर्स करने का कारण *' : 'Reversal Reason *'}</Label>
            <Textarea
              className="mt-1"
              rows={2}
              placeholder={language === 'hi' ? 'कारण लिखें...' : 'Enter reason...'}
              value={reverseReason}
              onChange={e => setReverseReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setReverseId(null)}>{language === 'hi' ? 'वापस' : 'Back'}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-amber-600 text-white hover:bg-amber-700"
              onClick={() => {
                if (reverseId && reverseReason.trim()) {
                  reverseVoucher(reverseId, reverseReason.trim());
                  setReverseId(null);
                }
              }}
              disabled={!reverseReason.trim()}
            >
              {language === 'hi' ? 'रिवर्स करें' : 'Reverse'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Migration 207: bill copies of one voucher */}
      <VoucherAttachmentsDialog
        voucher={attachFor ? (vouchers.find(x => x.id === attachFor) ?? null) : null}
        attachments={attachFor ? (billsByVoucher.get(attachFor) ?? []) : []}
        societyId={user?.societyId || ''}
        userName={user?.name}
        hi={language === 'hi'}
        guardWrite={date => guardPageWrite('update', date)}
        onAdded={row => setAttachments(a => [...a, row])}
        onRemoved={id => setAttachments(a => a.map(x => (x.id === id ? { ...x, isDeleted: true } : x)))}
        onClose={() => setAttachFor(null)}
      />
    </div>
  );
};

export default Vouchers;
