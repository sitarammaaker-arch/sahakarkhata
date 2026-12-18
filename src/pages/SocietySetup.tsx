import React, { useState, useEffect, useMemo } from 'react';
import { Link } from '@/components/LocalLink';
import { asDayCount, DAY_COUNT_OPTIONS, type DayCountBasis } from '@/lib/interestDayCount';
import { resolveDepositLiabilityAccount } from '@/lib/depositEngine';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { trackEvent } from '@/lib/analytics';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Settings, Building2, Calendar, Wallet, Save, History, HardDrive, Download, Upload, AlertTriangle, Plus, Trash2, Lock, Unlock, FastForward, CheckCircle2, Warehouse } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { getVoucherLines } from '@/lib/voucherUtils';
import { unlockAction } from '@/lib/dualControlUnlock';
import { NotificationChannelsCard } from '@/components/settings/NotificationChannelsCard';
import { YearCloseCard } from '@/components/fy/YearCloseCard';
import { SOCIETY_TYPES, INDIAN_STATES } from '@/lib/constants';
import { presetsForState, presetChoice, resolveTypeChoice, typeChoiceOf, type SocietyVariant } from '@/lib/societyPresets';
import { ucasReserveMinPct } from '@/lib/rules/ucas';
import { fullChartForType } from '@/lib/storage';
import { resolveCapabilities } from '@/lib/navigation';
import type { SocietyType, VoucherType } from '@/types';
import { accountCode } from '@/lib/accountCode';
import { fyStartFromLabel, societyFyStart } from '@/lib/fyPeriod';
import { fmtDate } from '@/lib/dateUtils';
import { confirmAction, promptAction } from '@/lib/confirmAction';
import { reportStatus } from '@/lib/reports/reportStatus';
import { supabase } from '@/lib/supabase';

const SocietySetup: React.FC = () => {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const { toast } = useToast();
  const { society, societyCapabilities, updateSociety, closeFinancialYear, accounts, vouchers, updateAccount, addAccount, deleteAccount, resetAccounts, getAccountBalance, getTrialBalance, getProfitLoss, getReceiptsPayments } = useData();

  // ECR-07: period-lock date input (back-dating prevention)
  const [periodLockInput, setPeriodLockInput] = useState(society.periodLockDate || '');
  // LIVE-09: the earliest live voucher date — a lock date before it blocks nothing.
  const earliestVoucherDate = useMemo(() => vouchers.reduce<string | null>((min, v) => (!v.isDeleted && v.date && (!min || v.date < min) ? v.date : min), null), [vouchers]);
  // Is the lock stopping anything? Not when it is older than every voucher (LIVE-09) — or, with no voucher yet, than the year.
  const periodLockEffective = !!society.periodLockDate && society.periodLockDate >= (earliestVoucherDate ?? societyFyStart(society) ?? '');
  // The year-end steps are offered only after 31 March of the current year.
  const { yearEnded, fyEnd } = reportStatus(society);
  // How many active admins there are decides who can undo a year lock: with one, that admin alone (with a reason);
  // with two or more, a different admin approves. Unknown (not loaded / refused) ⇒ the two-admin flow.
  const [activeAdmins, setActiveAdmins] = useState<number | undefined>(undefined);
  useEffect(() => {
    const sid = user?.societyId;
    if (!sid || user?.role !== 'admin') return;
    let live = true;
    supabase.from('society_users').select('id').eq('society_id', sid).eq('role', 'admin').eq('is_active', true)
      .then(({ data, error }) => { if (live && !error && data) setActiveAdmins(data.length); }, () => { /* stays unknown */ });
    return () => { live = false; };
  }, [user?.societyId, user?.role]);
  // T-23: the board resolution that authorizes the FY close (only used when the tenant requires it).
  const [brRef, setBrRef] = useState('');
  const [brDate, setBrDate] = useState('');
  const [brBy, setBrBy] = useState('');
  const handleSetPeriodLock = () => {
    if (!periodLockInput) return;
    updateSociety({ periodLockDate: periodLockInput, periodLockBy: 'Admin' });
    toast({ title: language === 'hi' ? 'अवधि लॉक की गई' : 'Period Locked', description: language === 'hi' ? `${periodLockInput} तक की सभी एंट्रियां अब लॉक हैं।` : `All entries up to ${periodLockInput} are now locked.` });
  };
  const handleClearPeriodLock = () => {
    updateSociety({ periodLockDate: undefined, periodLockBy: undefined });
    setPeriodLockInput('');
    toast({ title: language === 'hi' ? 'अवधि लॉक हटाई गई' : 'Period Lock Cleared', description: language === 'hi' ? 'अब पिछली अवधि में भी एंट्री हो सकती है।' : 'Back-dated entries are allowed again.' });
  };

  // ECR-11: approval matrix config (threshold + all-manual toggle)
  const [approvalThresholdInput, setApprovalThresholdInput] = useState(String(society.approvalThresholdAmount ?? ''));
  const saveApprovalThreshold = () => {
    updateSociety({ approvalThresholdAmount: approvalThresholdInput === '' ? undefined : Number(approvalThresholdInput) });
    toast({ title: language === 'hi' ? 'अनुमोदन सीमा सहेजी' : 'Approval threshold saved' });
  };
  // NABARD RFP §16.1.2: interest year basis (loans, KCC, SB).
  const saveDayCount = (v: DayCountBasis) => {
    updateSociety({ interestDayCount: v });
    toast({ title: language === 'hi' ? 'ब्याज का वर्ष-आधार सहेजा' : 'Interest year basis saved' });
  };
  // Compulsory (thrift) deposit: may a member withdraw while the account is open? A bye-law matter, so the society
  // decides. Shown only where the chart has the compulsory-deposit head. The toast waits for the cloud: if the
  // database has no such column yet (migration 171), the switch is put back and the user is told.
  const hasCompulsoryDeposit = !!resolveDepositLiabilityAccount('CD', accounts);
  const saveCdWithdrawal = (allow: boolean) => {
    const hiL = language === 'hi';
    updateSociety({ compulsoryDepositWithdrawal: allow }, {
      onSaved: (dropped) => {
        if (dropped.includes('compulsoryDepositWithdrawal')) {
          // Do not leave the screen showing a switch the database never took. Only one message shows at a time and
          // the settings save shows its own, so ours goes out after that second save has answered.
          const say = () => toast({ title: hiL ? 'यह सेटिंग सेव नहीं हुई' : 'This setting was not saved', description: hiL ? 'डेटाबेस में इसका खाना अभी नहीं है — Supabase में migration 171 चलानी बाकी है। निकासी पहले की तरह बंद है।' : 'The database has no column for it yet — migration 171 has not been run in Supabase. Withdrawals stay off, as before.', variant: 'destructive', duration: 15000 });
          updateSociety({ compulsoryDepositWithdrawal: false }, { onSaved: say, onFailed: say });
          return;
        }
        toast({ title: allow ? (hiL ? 'अनिवार्य जमा से निकासी चालू की गई' : 'Withdrawals from compulsory deposit turned on') : (hiL ? 'अनिवार्य जमा से निकासी बंद की गई' : 'Withdrawals from compulsory deposit turned off') });
      },
    });
  };
  // ECR-20: godown storage-loss norm %
  const [storageLossNormInput, setStorageLossNormInput] = useState(String(society.storageLossNormPct ?? ''));
  const saveStorageLossNorm = () => {
    updateSociety({ storageLossNormPct: storageLossNormInput === '' ? undefined : Number(storageLossNormInput) });
    toast({ title: language === 'hi' ? 'भंडारण-हानि norm सहेजा' : 'Storage-loss norm saved' });
  };
  const toggleApprovalRequired = () => {
    const next = !society.approvalRequired;
    updateSociety({ approvalRequired: next });
    toast({ title: next ? (language === 'hi' ? 'हर manual वाउचर अनुमोदन-आवश्यक' : 'All manual vouchers need approval') : (language === 'hi' ? 'सभी-manual अनुमोदन बंद' : 'All-manual approval off') });
  };
  // ECR-11: per-type approval rule — toggle a voucher type that always needs approval.
  const APPROVAL_VOUCHER_TYPES: { value: VoucherType; label: string }[] = [
    { value: 'receipt', label: language === 'hi' ? 'रसीद' : 'Receipt' },
    { value: 'payment', label: language === 'hi' ? 'भुगतान' : 'Payment' },
    { value: 'journal', label: language === 'hi' ? 'जर्नल' : 'Journal' },
    { value: 'contra', label: language === 'hi' ? 'कॉन्ट्रा' : 'Contra' },
    { value: 'purchase', label: language === 'hi' ? 'खरीद' : 'Purchase' },
    { value: 'sale', label: language === 'hi' ? 'बिक्री' : 'Sale' },
    { value: 'debit_note', label: language === 'hi' ? 'डेबिट नोट' : 'Debit Note' },
    { value: 'credit_note', label: language === 'hi' ? 'क्रेडिट नोट' : 'Credit Note' },
  ];
  const toggleApprovalType = (type: VoucherType) => {
    const cur = society.approvalVoucherTypes ?? [];
    const next = cur.includes(type) ? cur.filter(t => t !== type) : [...cur, type];
    updateSociety({ approvalVoucherTypes: next.length ? next : undefined });
    toast({ title: language === 'hi' ? 'प्रकार-वार अनुमोदन नियम सहेजा' : 'Per-type approval rule saved' });
  };

  // Basic info form state
  const [form, setForm] = useState({
    name: society.name,
    nameHi: society.nameHi,
    shortName: society.shortName || '',
    shortNameHi: society.shortNameHi || '',
    registrationNo: society.registrationNo,
    address: society.address,
    district: society.district,
    state: society.state,
    pinCode: society.pinCode,
    phone: society.phone,
    email: society.email,
    societyType: society.societyType || 'marketing_processing',
    // Migration 126: a state preset's name (Haryana CM-PACS); the legal type above is what rules read.
    societyVariant: (society.societyVariant ?? null) as SocietyVariant | null,
    // Statutory reserve minimum from the UCAS rule SSOT (T-16), not a local literal — national
    // default resolves to 25% (value-identical to the prior hardcoded fallback).
    reserveFundPct: society.reserveFundPct ?? ucasReserveMinPct({ asOf: new Date().toISOString() }),
    maintenanceGstEnabled: society.maintenanceGstEnabled ?? false,
    maintenanceGstRate: society.maintenanceGstRate ?? 18,
    gstin: society.gstin || '',
    tan: society.tan || '',
    entityPan: society.entityPan || '',
    aato: society.aato ?? 0,
    bankName: society.bankName || '',
    bankAccountNo: society.bankAccountNo || '',
    bankIfsc: society.bankIfsc || '',
    bankBranch: society.bankBranch || '',
    upiId: society.upiId || '',
    // Stage C (migration 125): recorded with proof — never inferred from the name or the society type.
    liabilityType: (society.liabilityType || '') as '' | 'limited' | 'unlimited',
    liabilityEvidence: society.liabilityEvidence || '',
    producerSociety: society.producerSociety ?? false,
    producerEvidence: society.producerEvidence || '',
  });

  // T-14 (ADR-0002): gate the maintenance-GST block on the `housing` CAPABILITY, not the type literal.
  // Resolved from the FORM's (possibly unsaved) type so the block reacts to the dropdown as before —
  // empty-diff for default templates (only 'housing' entitles 'housing'), but now correct if a
  // society is ever granted housing without being typed 'housing'. Modules never branch on type.
  const formDoesHousing = useMemo(
    () => resolveCapabilities((form.societyType as SocietyType) || 'other', societyCapabilities).has('housing'),
    [form.societyType, societyCapabilities],
  );

  // Financial year form state
  // The FY start is never chosen separately: it is 1 April of the FY label (societyFyStart). The old
  // "वर्ष प्रारंभ" select wrote the word 'april' / 'january' into financialYearStart, which broke every
  // date compare against it; 'january' was never supported anywhere (labels are 'YYYY-YY', FY end is 31 March).
  const [fyForm, setFyForm] = useState({
    financialYear: society.financialYear,
  });
  const fyFormStart = societyFyStart({ financialYear: fyForm.financialYear, financialYearStart: society.financialYearStart });

  // Opening balances: one entry per account
  const [obForm, setObForm] = useState<Record<string, string>>({});

  // Previous year balances
  const [pyForm, setPyForm] = useState<Record<string, string>>({});
  const [pyYear, setPyYear] = useState(society.previousFinancialYear || '');

  useEffect(() => {
    const init: Record<string, string> = {};
    accounts.forEach(a => { init[a.id] = String(a.openingBalance); });
    setObForm(init);
    const pyInit: Record<string, string> = {};
    accounts.forEach(a => { pyInit[a.id] = String(society.previousYearBalances?.[a.id] ?? ''); });
    setPyForm(pyInit);
  }, [accounts, society.previousYearBalances]);

  const handleSaveBasic = () => {
    const hiL = language === 'hi';
    // Stage C: a liability type / producer status is accepted only with its proof (certificate or registered bye-laws).
    if (form.liabilityType && !form.liabilityEvidence.trim()) {
      toast({ title: hiL ? 'दायित्व-प्रकार का प्रमाण लिखें' : 'Add the proof of the liability type', description: hiL ? 'पंजीकरण प्रमाणपत्र या पंजीकृत उपनियम का संदर्भ (संख्या/तिथि/उपनियम क्रमांक)।' : 'Registration certificate or registered bye-law reference.', variant: 'destructive' });
      return;
    }
    if (form.producerSociety && !form.producerEvidence.trim()) {
      toast({ title: hiL ? 'Producer समिति का प्रमाण लिखें' : 'Add the proof of producer status', description: hiL ? 'धारा 2(p) की परिभाषा और पंजीकरण/उपनियम के उद्देश्य का संदर्भ।' : 'Act s.2(p) and the registration / bye-law objects reference.', variant: 'destructive' });
      return;
    }
    const { liabilityType, ...rest } = form;
    // F1: "saved" only once the cloud save really landed (refusal / failure already toast red).
    updateSociety({ ...rest, liabilityType: liabilityType || undefined, liabilityEvidence: form.liabilityEvidence.trim() || undefined, producerEvidence: form.producerEvidence.trim() || undefined }, { onSaved: () => {
      toast({
        title: language === 'hi' ? 'सहेजा गया' : 'Saved',
        description: language === 'hi' ? 'समिति विवरण अपडेट हो गया' : 'Society details updated successfully',
      });
      trackEvent('society_setup_saved', { tab: 'basic' });
    } });
  };

  const handleSaveFY = () => {
    // YE-08: once the books have entries, changing the year label here was an ungated rollover — no snapshot, no server
    // year, and (with the rollover's fyLocked:false) a way for one admin to step around the two-admin unlock. It now only
    // sets the starting year of a society with no vouchers; afterwards the year moves only through "नया वर्ष शुरू करें".
    if (fyForm.financialYear !== society.financialYear && vouchers.some(v => !v.isDeleted)) {
      toast({ title: language === 'hi' ? 'वित्तीय वर्ष यहाँ से नहीं बदलेगा' : 'The financial year does not change here', description: language === 'hi' ? 'इस समिति में एंट्री हो चुकी हैं। नया वर्ष "नया वर्ष शुरू करें" (rollover) से शुरू करें — वह पिछले वर्ष का snapshot बचाता है और server पर वर्ष खोलता है।' : 'This society already has entries. Start the new year with "Start new year" (rollover) — it keeps the previous year\'s snapshot and opens the year on the server.', variant: 'destructive', duration: 12000 });
      setFyForm(f => ({ ...f, financialYear: society.financialYear }));
      return;
    }
    const financialYearStart = fyStartFromLabel(fyForm.financialYear);
    if (!financialYearStart) {
      toast({ title: language === 'hi' ? 'वित्तीय वर्ष चुनें' : 'Choose the financial year', description: language === 'hi' ? 'वित्तीय वर्ष 2026-27 जैसा होना चाहिए।' : 'The financial year must look like 2026-27.', variant: 'destructive' });
      return;
    }
    updateSociety({ financialYear: fyForm.financialYear, financialYearStart }, { onSaved: () => toast({
      title: language === 'hi' ? 'सहेजा गया' : 'Saved',
      description: language === 'hi' ? 'वित्तीय वर्ष अपडेट हो गया' : 'Financial year updated',
    }) });
  };

  // ECR-07 dual-control: locking is single-admin; UNLOCKING needs a request by one
  // admin and approval by a different admin.
  // T-23: the close now goes through closeFinancialYear — which, when the tenant requires it,
  // demands a recorded board resolution. Flag off ⇒ it locks exactly as before.
  const handleLockFY = async () => {
    // One click used to lock the whole society — ask first, and say what undoing it takes.
    if (!(await confirmAction({
      title: language === 'hi' ? `वित्तीय वर्ष ${society.financialYear} लॉक करें?` : `Lock FY ${society.financialYear}?`,
      description: language === 'hi'
        ? 'लॉक के बाद समिति में कोई एंट्री या बदलाव नहीं होगा, जब तक नया वर्ष शुरू न करें। ' + (activeAdmins === 1 ? 'लॉक खोलने के लिए कारण लिखना होगा, जो रिकॉर्ड में दर्ज होगा।' : 'लॉक खोलने के लिए किसी दूसरे admin की मंज़ूरी चाहिए।')
        : 'After locking, the society takes no entries or changes until you start the new year. ' + (activeAdmins === 1 ? 'Unlocking needs a written reason, which is kept on record.' : 'Unlocking needs approval from a different admin.'),
      confirmLabel: language === 'hi' ? 'हाँ, लॉक करें' : 'Yes, lock',
    }))) return;
    const locked = closeFinancialYear({
      attestation: society.fyCloseAuthorityRequired
        ? { kind: 'board_resolution', reference: brRef.trim(), date: brDate, authorizedBy: brBy.trim() }
        : undefined,
    });
    if (!locked) return;   // refused — closeFinancialYear already explained why
    toast({ title: language === 'hi' ? `FY ${society.financialYear} लॉक किया गया` : `FY ${society.financialYear} Locked`, description: language === 'hi' ? 'अब इस वर्ष में कोई नई एंट्री नहीं हो सकती।' : 'No new vouchers can be added to this financial year.' });
  };
  // One-admin society: nobody else can approve, so this admin unlocks with a reason. The server re-counts the admins,
  // unlocks and writes the audit row in one transaction (migration 209) — the screen changes only after it answers.
  const [unlocking, setUnlocking] = useState(false);
  const handleSelfUnlock = async () => {
    const hiL = language === 'hi';
    const reason = await promptAction({
      title: hiL ? `वित्तीय वर्ष ${society.financialYear} का लॉक खोलें?` : `Unlock FY ${society.financialYear}?`,
      description: hiL ? 'समिति में एक ही admin है, इसलिए दूसरे की मंज़ूरी नहीं चाहिए। कारण और आपका नाम ऑडिट रिकॉर्ड में दर्ज होगा।' : 'The society has only one admin, so no second approval is needed. The reason and your name go on the audit record.',
      label: hiL ? 'कारण (कम से कम 5 अक्षर)' : 'Reason (at least 5 characters)',
      requireValue: true,
      confirmLabel: hiL ? 'लॉक खोलें' : 'Unlock',
    });
    if (reason === null) return;
    if (reason.trim().length < 5) {
      toast({ title: hiL ? 'कारण थोड़ा और लिखें' : 'Write a fuller reason', description: hiL ? 'लॉक नहीं खुला — कम से कम 5 अक्षर का कारण चाहिए।' : 'Not unlocked — the reason needs at least 5 characters.', variant: 'destructive', duration: 10000 });
      return;
    }
    setUnlocking(true);
    let msg: string | null;
    try {
      const { error } = await supabase.rpc('unlock_fy_single_admin', { p_reason: reason.trim() });
      msg = error ? error.message : null;
    } catch (e) {
      msg = e instanceof Error ? e.message : 'network';
    }
    setUnlocking(false);
    if (msg !== null && !/unlock_fy:not_locked/.test(msg)) {   // already unlocked on the server ⇒ just bring the screen in step
      if (/second_admin_exists/.test(msg)) setActiveAdmins(2);
      toast({
        title: hiL ? 'लॉक नहीं खुला' : 'Not unlocked',
        description: /second_admin_exists/.test(msg)
          ? (hiL ? 'समिति में अब एक से ज़्यादा चालू admin हैं — "अनलॉक अनुरोध" करें, दूसरा admin मंज़ूर करेगा।' : 'The society now has more than one active admin — request the unlock and let the other admin approve it.')
          : (hiL ? `सर्वर ने लॉक नहीं खोला, कुछ नहीं बदला। (${msg})` : `The server did not unlock the year; nothing changed. (${msg})`),
        variant: 'destructive', duration: 12000,
      });
      return;
    }
    updateSociety({ fyLocked: false, fyLockedAt: undefined, fyLockedBy: undefined, fyUnlockRequestedBy: undefined, fyUnlockRequestedAt: undefined }, {
      onSaved: () => toast({ title: hiL ? 'वित्तीय वर्ष अनलॉक किया गया' : 'Financial Year Unlocked', description: hiL ? 'अब नई एंट्रियां हो सकती हैं। कारण ऑडिट रिकॉर्ड में दर्ज है।' : 'New entries are allowed again. The reason is on the audit record.' }),
    });
  };
  const handleRequestUnlock = () => {
    updateSociety({ fyUnlockRequestedBy: user?.email || '', fyUnlockRequestedAt: new Date().toISOString().split('T')[0] });
    toast({ title: language === 'hi' ? 'अनलॉक अनुरोध दर्ज' : 'Unlock requested', description: language === 'hi' ? 'किसी दूसरे admin की मंज़ूरी के बाद FY अनलॉक होगा।' : 'A different admin must approve before the FY unlocks.' });
  };
  const handleApproveUnlock = () => {
    updateSociety({ fyLocked: false, fyLockedAt: undefined, fyLockedBy: undefined, fyUnlockRequestedBy: undefined, fyUnlockRequestedAt: undefined });
    toast({ title: language === 'hi' ? 'वित्तीय वर्ष अनलॉक किया गया' : 'Financial Year Unlocked', description: language === 'hi' ? 'दूसरे admin ने मंज़ूरी दी — अब नई एंट्रियां हो सकती हैं।' : 'Approved by a second admin — new entries are now allowed.' });
  };
  const handleCancelUnlock = () => {
    updateSociety({ fyUnlockRequestedBy: undefined, fyUnlockRequestedAt: undefined });
    toast({ title: language === 'hi' ? 'अनलॉक अनुरोध रद्द' : 'Unlock request cancelled' });
  };

  const handleSaveOB = () => {
    accounts.forEach(a => {
      const val = parseFloat(obForm[a.id] || '0');
      if (!isNaN(val) && val !== a.openingBalance) {
        updateAccount(a.id, { openingBalance: val });
      }
    });
    toast({
      title: language === 'hi' ? 'सहेजा गया' : 'Saved',
      description: language === 'hi' ? 'ओपनिंग बैलेंस अपडेट हो गया' : 'Opening balances updated',
    });
  };

  const handleSavePY = () => {
    const balances: Record<string, number> = {};
    accounts.filter(a => !a.isGroup).forEach(a => {
      const val = parseFloat(pyForm[a.id] || '0');
      if (!isNaN(val) && val !== 0) balances[a.id] = val;
    });
    updateSociety({ previousFinancialYear: pyYear, previousYearBalances: balances }, { onSaved: () =>
      toast({ title: language === 'hi' ? 'सहेजा गया' : 'Saved', description: language === 'hi' ? 'पिछले वर्ष की शेष राशि सहेजी गई' : 'Previous year balances saved' }) });
  };

  const handleFillFromCurrentClosing = () => {
    const filled: Record<string, string> = {};
    accounts.filter(a => !a.isGroup).forEach(a => {
      const bal = getAccountBalance(a.id);
      if (bal !== 0) filled[a.id] = String(Math.round(Math.abs(bal) * 100) / 100);
    });
    setPyForm(prev => ({ ...prev, ...filled }));
    toast({
      title: language === 'hi' ? 'वर्तमान वर्ष शेष भरा गया' : 'Filled from current year closing',
      description: language === 'hi' ? 'कृपया समीक्षा करें और सहेजें' : 'Please review and save',
    });
  };

  // --- Reset COA to Template (4-layer security) ---
  const [resetCoaOpen, setResetCoaOpen] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const activeVoucherCount = vouchers.filter(v => !v.isDeleted).length;
  const isAdmin = user?.role === 'admin';

  const handleResetCoaClick = () => {
    // Security 1: Admin-only
    if (!isAdmin) {
      toast({ title: language === 'hi' ? 'केवल Admin ही COA रीसेट कर सकता है' : 'Only Admin can reset COA', variant: 'destructive' });
      return;
    }
    // Security 2: Block if vouchers exist
    if (activeVoucherCount > 0) {
      toast({
        title: language === 'hi' ? 'COA रीसेट नहीं हो सकता' : 'Cannot Reset COA',
        description: language === 'hi'
          ? `${activeVoucherCount} वाउचर मौजूद हैं। पहले सभी वाउचर हटाएं या नई समिति बनाएं।`
          : `${activeVoucherCount} vouchers exist. Delete all vouchers first or register a new society.`,
        variant: 'destructive',
      });
      return;
    }
    setResetConfirmText('');
    setResetCoaOpen(true);
  };

  const handleResetCoa = async () => {
    // Security 3: Type-to-confirm
    if (resetConfirmText.trim().toLowerCase() !== society.name.trim().toLowerCase()) {
      toast({ title: language === 'hi' ? 'समिति का नाम सही नहीं है' : 'Society name does not match', variant: 'destructive' });
      return;
    }
    // Security 4: Auto-backup before reset
    try {
      const backupData = { accounts, society, timestamp: new Date().toISOString(), reason: 'pre-reset-backup' };
      const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `backup-before-reset-${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch { /* backup download failed — proceed anyway */ }

    const type = form.societyType || society.societyType || 'marketing_processing';
    const template = fullChartForType(type);
    // resetAccounts toasts its own refusal / failure; announce success only when the cloud has the
    // whole template (M1-4a — no false-success toast).
    const ok = await resetAccounts(template);
    if (!ok) return;
    setResetCoaOpen(false);
    setResetConfirmText('');
    toast({
      title: language === 'hi' ? 'खाता संरचना रीसेट हो गई' : 'COA Reset to Template',
      description: language === 'hi'
        ? `${template.length} खाते लोड किए गए — ${SOCIETY_TYPES.find(t => t.value === type)?.labelHi || type}`
        : `${template.length} accounts loaded — ${SOCIETY_TYPES.find(t => t.value === type)?.label || type}`,
    });
  };

  // --- P5-1: New FY Rollover Wizard ---
  const [rolloverOpen, setRolloverOpen] = useState(false);

  // Un-appropriated surplus = net surplus − everything already moved out of Net Surplus
  // (1208) this FY to any reserve/fund/dividend/bonus. A positive value at rollover means
  // the surplus would carry forward un-appropriated (a bye-law concern) — warn, don't block.
  const unAppropriatedSurplus = useMemo(() => {
    let netProfit = 0;
    try { netProfit = getProfitLoss().netProfit || 0; } catch { netProfit = 0; }
    if (netProfit <= 0) return 0;
    const appropriated = vouchers
      .filter(v => !(v as { isDeleted?: boolean }).isDeleted && v.narration?.includes(society.financialYear))
      .reduce((sum, v) => {
        const lines = getVoucherLines(v);
        if (!lines.some(l => l.accountId === '1208' && l.type === 'Dr')) return sum;
        return sum + lines.filter(l => l.type === 'Cr' && l.accountId !== '1208').reduce((s, l) => s + l.amount, 0);
      }, 0);
    return Math.round((netProfit - appropriated) * 100) / 100;
  }, [getProfitLoss, vouchers, society.financialYear]);

  const handleRolloverFY = () => {
    const prevFY = society.financialYear;
    const [startYY, endYY] = society.financialYear.split('-');
    const newFY = `${parseInt(startYY) + 1}-${String(parseInt(endYY) + 1).slice(-2)}`;

    // Snapshot BS closing balances → previousYearBalances
    const tb = getTrialBalance();
    const bsBalances: Record<string, number> = {};
    tb.filter(b => (b.account.type === 'asset' || b.account.type === 'equity' || b.account.type === 'liability') && !b.account.isGroup)
      .forEach(b => { if (Math.abs(b.netBalance) > 0.01) bsBalances[b.account.id] = b.netBalance; });

    // Snapshot I&E → previousYearIE
    const { incomeItems, expenseItems, totalIncome, totalExpenses, netProfit } = getProfitLoss();
    const prevIE = { incomeItems, expenseItems, totalIncome, totalExpenses, netProfit };

    // Snapshot R&P → previousYearRP
    const rpData = getReceiptsPayments();
    const prevRP = {
      openingCash: rpData.openingCash, openingBank: rpData.openingBank,
      receipts: rpData.receipts.map(r => ({ accountName: r.accountName, accountNameHi: r.accountNameHi || r.accountName, amount: r.amount })),
      payments: rpData.payments.map(p => ({ accountName: p.accountName, accountNameHi: p.accountNameHi || p.accountName, amount: p.amount })),
      closingCash: rpData.closingCash, closingBank: rpData.closingBank,
      totalReceipts: rpData.receipts.reduce((s, r) => s + r.amount, 0),
      totalPayments: rpData.payments.reduce((s, p) => s + p.amount, 0),
    };

    updateSociety({
      previousFinancialYear: society.financialYear,
      previousYearBalances: bsBalances,
      previousYearIE: prevIE,
      previousYearRP: prevRP,
      financialYear: newFY,
      fyLocked: false,
      fyLockedAt: undefined,
      fyLockedBy: undefined,
    }, {
      // Announce only what the cloud accepted: the server may refuse a rollover (migration 090 — e.g. the
      // previous year is still 'closing'); updateSociety then rolls back and shows the reason itself.
      onSaved: () => toast({
        title: language === 'hi' ? `वित्त वर्ष ${newFY} प्रारंभ हुआ` : `Rolled over to FY ${newFY}`,
        description: language === 'hi'
          ? `पिछला वर्ष ${prevFY} अब "closing" है — close होने तक उसमें भी entry हो सकती है। नई entries ${newFY} में करें।`
          : `${prevFY} is now closing (late entries allowed until it is closed). Start entries for ${newFY}.`,
      }),
    });

    setRolloverOpen(false);
  };

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [newAccForm, setNewAccForm] = useState({ name: '', nameHi: '', type: 'asset' as 'asset' | 'liability' | 'income' | 'expense', openingBalance: '0', openingBalanceType: 'debit' as 'debit' | 'credit' });

  const handleAddAccount = () => {
    if (!newAccForm.name.trim()) {
      toast({ title: language === 'hi' ? 'नाम आवश्यक है' : 'Name is required', variant: 'destructive' });
      return;
    }
    addAccount({
      name: newAccForm.name.trim(),
      nameHi: newAccForm.nameHi.trim() || newAccForm.name.trim(),
      type: newAccForm.type,
      openingBalance: parseFloat(newAccForm.openingBalance) || 0,
      openingBalanceType: newAccForm.openingBalanceType,
      isSystem: false,
    });
    setNewAccForm({ name: '', nameHi: '', type: 'asset', openingBalance: '0', openingBalanceType: 'debit' });
    setShowAddAccount(false);
    toast({ title: language === 'hi' ? 'खाता जोड़ा गया' : 'Account added' });
  };

  const handleDeleteAccount = async (id: string, name: string) => {
    if (!await confirmAction(language === 'hi' ? `"${name}" खाता हटाएं?` : `Delete account "${name}"?`)) return;
    // deleteAccount bails with its own toast on a guard — only announce a delete that started.
    if (deleteAccount(id)) toast({ title: language === 'hi' ? 'खाता हटाया गया' : 'Account deleted' });
  };

  // Leaf accounts only (no group headers) for balance entry
  const leafAccounts = accounts.filter(a => !a.isGroup);
  const assetAccounts = leafAccounts.filter(a => a.type === 'asset');
  const liabilityAccounts = leafAccounts.filter(a => a.type === 'liability');
  const incomeAccounts = leafAccounts.filter(a => a.type === 'income');
  const expenseAccounts = leafAccounts.filter(a => a.type === 'expense');

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Settings className="h-7 w-7 text-primary" />
            {t('societySetup')}
          </h1>
          <p className="text-muted-foreground">
            {language === 'hi' ? 'समिति का मास्टर विवरण व सेटिंग्स' : 'Society master details and settings'}
          </p>
        </div>
      </div>

      <Tabs defaultValue="basic">
        <TabsList className="grid w-full grid-cols-3 sm:grid-cols-5 max-w-3xl h-auto gap-1">
          <TabsTrigger value="basic" className="gap-2">
            <Building2 className="h-4 w-4" />
            {language === 'hi' ? 'मूल विवरण' : 'Basic Info'}
          </TabsTrigger>
          <TabsTrigger value="financial" className="gap-2">
            <Calendar className="h-4 w-4" />
            {language === 'hi' ? 'वित्तीय वर्ष' : 'Financial Year'}
          </TabsTrigger>
          <TabsTrigger value="opening" className="gap-1 text-xs sm:text-sm">
            <Wallet className="h-4 w-4" />
            {language === 'hi' ? 'ओपनिंग बैलेंस' : 'Opening Balance'}
          </TabsTrigger>
          <TabsTrigger value="prevyear" className="gap-1 text-xs sm:text-sm">
            <History className="h-4 w-4" />
            {language === 'hi' ? 'पिछला वर्ष' : 'Prev. Year'}
          </TabsTrigger>
          <TabsTrigger value="backup" className="gap-1 text-xs sm:text-sm">
            <HardDrive className="h-4 w-4" />
            {language === 'hi' ? 'बैकअप' : 'Backup'}
          </TabsTrigger>
        </TabsList>

        {/* Basic Information */}
        <TabsContent value="basic" className="mt-6">
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>{language === 'hi' ? 'समिति का विवरण' : 'Society Details'}</CardTitle>
              <CardDescription>
                {language === 'hi' ? 'समिति का पंजीकृत नाम और पता भरें' : 'Enter registered name and address'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'समिति का नाम (हिंदी)' : 'Society Name (Hindi)'} *</Label>
                  <Input
                    value={form.nameHi}
                    onChange={e => setForm(f => ({ ...f, nameHi: e.target.value }))}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'समिति का नाम (English)' : 'Society Name (English)'} *</Label>
                  <Input
                    value={form.name}
                    onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                    className="h-11"
                  />
                </div>
              </div>

              {/* Short Name for mobile header display */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label>
                    {language === 'hi' ? 'संक्षिप्त नाम (हिंदी) — मोबाइल हेडर' : 'Short Name (Hindi) — Mobile Header'}
                    <span className="ml-1 text-xs text-muted-foreground">{language === 'hi' ? '(वैकल्पिक)' : '(optional)'}</span>
                  </Label>
                  <Input
                    value={form.shortNameHi}
                    onChange={e => setForm(f => ({ ...f, shortNameHi: e.target.value }))}
                    placeholder={language === 'hi' ? 'जैसे: सीएमएस रानियाँ' : 'e.g. CMS Rania'}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label>
                    {language === 'hi' ? 'संक्षिप्त नाम (English) — मोबाइल हेडर' : 'Short Name (English) — Mobile Header'}
                    <span className="ml-1 text-xs text-muted-foreground">{language === 'hi' ? '(वैकल्पिक)' : '(optional)'}</span>
                  </Label>
                  <Input
                    value={form.shortName}
                    onChange={e => setForm(f => ({ ...f, shortName: e.target.value }))}
                    placeholder={language === 'hi' ? 'जैसे: CMS Rania' : 'e.g. CMS Rania'}
                    className="h-11"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground -mt-2">
                {language === 'hi'
                  ? '💡 संक्षिप्त नाम मोबाइल header में दिखेगा। PDF/रिपोर्ट में पूरा नाम ही दिखेगा। खाली रहने पर पूरा नाम truncate होकर दिखेगा।'
                  : '💡 Short name appears in mobile header. Full name is used in PDFs/reports. If blank, full name is shown truncated.'}
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label>{t('registrationNo')} *</Label>
                  <Input
                    value={form.registrationNo}
                    onChange={e => setForm(f => ({ ...f, registrationNo: e.target.value }))}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'समिति का प्रकार' : 'Society Type'}</Label>
                  <Select
                    value={typeChoiceOf(form.societyType as SocietyType, form.societyVariant)}
                    onValueChange={v => {
                      const r = resolveTypeChoice(v);
                      setForm(f => ({ ...f, societyType: r.societyType, societyVariant: r.societyVariant, ...(r.state ? { state: r.state } : {}) }));
                    }}
                  >
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {SOCIETY_TYPES.filter(t => t.value !== 'other').map(t => (
                        <SelectItem key={t.value} value={t.value}>{language === 'hi' ? t.labelHi : t.label}</SelectItem>
                      ))}
                      {presetsForState(form.state).map(p => (
                        <SelectItem key={p.variant} value={presetChoice(p.variant)}>{language === 'hi' ? p.labelHi : p.label}</SelectItem>
                      ))}
                      <SelectItem value="other">{language === 'hi' ? 'अन्य' : 'Other'}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Stage C (migration 125): liability type + producer status, each with its proof */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 rounded-md border p-4">
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'दायित्व का प्रकार' : 'Liability type'}</Label>
                  <Select value={form.liabilityType || 'unset'} onValueChange={v => setForm(f => ({ ...f, liabilityType: (v === 'unset' ? '' : v) as '' | 'limited' | 'unlimited' }))}>
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unset">{language === 'hi' ? 'दर्ज नहीं' : 'Not recorded'}</SelectItem>
                      <SelectItem value="limited">{language === 'hi' ? 'सीमित दायित्व (Limited)' : 'Limited liability'}</SelectItem>
                      <SelectItem value="unlimited">{language === 'hi' ? 'असीमित दायित्व (Unlimited)' : 'Unlimited liability'}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input value={form.liabilityEvidence} onChange={e => setForm(f => ({ ...f, liabilityEvidence: e.target.value }))} className="h-11"
                    placeholder={language === 'hi' ? 'प्रमाण: पंजीकरण प्रमाणपत्र सं./तिथि या उपनियम क्रमांक' : 'Proof: registration certificate no./date or bye-law clause'} />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'त्यागपत्र/शेयर वापसी (नियम 18) और मृत्यु पर शेयर (धारा 23) इसी से तय होते हैं। नाम में "Ltd." होने से अपने-आप नहीं माना जाता।' : 'Withdrawal / share refund (r.18) and shares on death (s.23) depend on it. Never assumed from "Ltd." in the name.'}</p>
                </div>
                <div className="space-y-2">
                  <Label className="flex items-center gap-2">
                    <input type="checkbox" checked={form.producerSociety} onChange={e => setForm(f => ({ ...f, producerSociety: e.target.checked }))} />
                    {language === 'hi' ? 'Producer समिति (धारा 2(p))' : 'Producer society (s.2(p))'}
                  </Label>
                  <Input value={form.producerEvidence} onChange={e => setForm(f => ({ ...f, producerEvidence: e.target.value }))} className="h-11" disabled={!form.producerSociety}
                    placeholder={language === 'hi' ? 'प्रमाण: पंजीकरण / उपनियम के उद्देश्य का संदर्भ' : 'Proof: registration / bye-law objects reference'} />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'धारा 2(p): सदस्यों की सामूहिक संपत्ति के रूप में वस्तुओं का उत्पादन व निपटान (श्रम का सामूहिक निपटान भी)। Dairy/Marketing नाम से अपने-आप नहीं माना जाता — पंजीकरण से जाँचकर ही टिक करें। इससे नियम 17 की 1-माह सीमा और धारा 114(1)(c) की अपील लागू नहीं होती।' : 's.2(p): producing and disposing of goods as collective property (incl. collective disposal of labour). Not assumed from a dairy/marketing name — tick only after checking the registration. r.17 and s.114(1)(c) then do not apply.'}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                <div className="space-y-2">
                  <Label>GSTIN</Label>
                  <Input value={form.gstin} onChange={e => setForm(f => ({ ...f, gstin: e.target.value.toUpperCase() }))} placeholder="22AAAAA0000A1Z5" maxLength={15} className="h-11 font-mono" />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'GST पहचान संख्या (15 अंक)' : 'GST Identification Number (15 chars)'}</p>
                </div>
                <div className="space-y-2">
                  <Label>TAN</Label>
                  <Input value={form.tan} onChange={e => setForm(f => ({ ...f, tan: e.target.value.toUpperCase() }))} placeholder="AAAA11111A" maxLength={10} className="h-11 font-mono" />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'कर कटौती खाता संख्या' : 'Tax Deduction Account No.'}</p>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'समिति PAN' : 'Society PAN'}</Label>
                  <Input value={form.entityPan} onChange={e => setForm(f => ({ ...f, entityPan: e.target.value.toUpperCase() }))} placeholder="ABCDE1234F" maxLength={10} className="h-11 font-mono" />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'स्थायी खाता संख्या' : 'Permanent Account Number'}</p>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'वार्षिक कुल टर्नओवर (AATO, ₹)' : 'Aggregate Turnover (AATO, ₹)'}</Label>
                  <Input
                    type="number"
                    min={0}
                    value={form.aato}
                    onChange={e => setForm(f => ({ ...f, aato: Number(e.target.value) || 0 }))}
                    placeholder="0"
                    className="h-11"
                  />
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi'
                      ? 'पिछले वित्तीय वर्ष का कुल टर्नओवर — ₹5 करोड़ से अधिक पर 6-अंकी HSN अनिवार्य (वरना 4-अंकी)।'
                      : "Preceding FY's aggregate turnover — above ₹5 cr requires 6-digit HSN (else 4-digit)."}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'रिज़र्व फंड (%)' : 'Reserve Fund %'}</Label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={form.reserveFundPct}
                    onChange={e => setForm(f => ({ ...f, reserveFundPct: Number(e.target.value) }))}
                    className="h-11"
                  />
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi' ? 'सुझाव: 25% (वैकल्पिक — आवंटन के समय बदला जा सकता है)' : 'Suggested 25% (optional — can be changed at appropriation time)'}
                  </p>
                </div>
                {formDoesHousing && (
                  <>
                    <div className="space-y-2">
                      <Label>{language === 'hi' ? 'रखरखाव पर GST' : 'GST on Maintenance'}</Label>
                      <Select value={form.maintenanceGstEnabled ? 'yes' : 'no'} onValueChange={v => setForm(f => ({ ...f, maintenanceGstEnabled: v === 'yes' }))}>
                        <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="no">{language === 'hi' ? 'नहीं' : 'No'}</SelectItem>
                          <SelectItem value="yes">{language === 'hi' ? 'हाँ, लागू करें' : 'Yes, apply'}</SelectItem>
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        {language === 'hi' ? 'CA की सलाह पर चालू करें — GST तभी लगता है जब प्रति-सदस्य रखरखाव ₹7,500/माह से अधिक AND समिति का टर्नओवर ₹20 लाख से अधिक हो।' : 'Enable on your CA’s advice — GST applies only if per-member maintenance exceeds ₹7,500/month AND society turnover exceeds ₹20 lakh.'}
                      </p>
                    </div>
                    {form.maintenanceGstEnabled && (
                      <div className="space-y-2">
                        <Label>{language === 'hi' ? 'GST दर (%)' : 'GST Rate (%)'}</Label>
                        <Input type="number" min={0} max={28} value={form.maintenanceGstRate} onChange={e => setForm(f => ({ ...f, maintenanceGstRate: Number(e.target.value) }))} className="h-11" />
                        <p className="text-xs text-muted-foreground">{language === 'hi' ? 'सामान्यतः 18%. कर योग्य मदें Charge Heads में "GST लागू" से चुनें।' : 'Usually 18%. Mark taxable heads with "GST applicable" in Charge Heads.'}</p>
                      </div>
                    )}
                  </>
                )}
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'खाता संरचना रीसेट' : 'Reset COA'}</Label>
                  <Button variant="outline" className="h-11 w-full border-destructive text-destructive hover:bg-destructive/10" onClick={handleResetCoaClick}>
                    {language === 'hi' ? 'COA टेम्पलेट से रीसेट करें' : 'Reset COA to Template'}
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi' ? 'चयनित समिति प्रकार के अनुसार सभी खाते रीसेट करें' : 'Reset all accounts based on selected society type'}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <Label>{t('address')} *</Label>
                <Textarea
                  value={form.address}
                  onChange={e => setForm(f => ({ ...f, address: e.target.value }))}
                  className="min-h-20"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'जिला' : 'District'}</Label>
                  <Input
                    value={form.district}
                    onChange={e => setForm(f => ({ ...f, district: e.target.value }))}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'राज्य' : 'State'}</Label>
                  <Select value={form.state} onValueChange={v => setForm(f => ({ ...f, state: v, ...(f.societyVariant && !presetsForState(v).some(p => p.variant === f.societyVariant) ? { societyVariant: null } : {}) }))}>
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {INDIAN_STATES.map(s => (
                        <SelectItem key={s.value} value={s.value}>{language === 'hi' ? s.labelHi : s.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'पिन कोड' : 'PIN Code'}</Label>
                  <Input
                    value={form.pinCode}
                    onChange={e => setForm(f => ({ ...f, pinCode: e.target.value }))}
                    className="h-11"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label>{t('phone')}</Label>
                  <Input
                    value={form.phone}
                    onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label>{t('email')}</Label>
                  <Input
                    type="email"
                    value={form.email}
                    onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                    className="h-11"
                  />
                </div>
              </div>

              {/* Bank account — printed on sale invoices/bills */}
              <div className="pt-4 border-t">
                <div className="flex items-center gap-2 mb-1">
                  <Wallet className="h-4 w-4 text-primary" />
                  <h3 className="font-semibold">{language === 'hi' ? 'बैंक खाता विवरण' : 'Bank Account Details'}</h3>
                </div>
                <p className="text-xs text-muted-foreground mb-4">
                  {language === 'hi'
                    ? 'ये विवरण बिक्री बिल / इनवॉइस पर छपते हैं ताकि ग्राहक सीधे भुगतान कर सके। खाता संख्या भरने पर ही बिल पर बैंक ब्लॉक दिखेगा।'
                    : 'These details are printed on sale bills / invoices so customers can pay directly. The bank block appears on the bill only when an account number is entered.'}
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'बैंक का नाम' : 'Bank Name'}</Label>
                    <Input
                      value={form.bankName}
                      onChange={e => setForm(f => ({ ...f, bankName: e.target.value }))}
                      placeholder={language === 'hi' ? 'जैसे: पंजाब नेशनल बैंक' : 'e.g. Punjab National Bank'}
                      className="h-11"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'खाता संख्या' : 'Account Number'}</Label>
                    <Input
                      value={form.bankAccountNo}
                      onChange={e => setForm(f => ({ ...f, bankAccountNo: e.target.value }))}
                      placeholder="0000000000000"
                      className="h-11 font-mono"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>IFSC</Label>
                    <Input
                      value={form.bankIfsc}
                      onChange={e => setForm(f => ({ ...f, bankIfsc: e.target.value.toUpperCase() }))}
                      placeholder="PUNB0000000"
                      maxLength={11}
                      className="h-11 font-mono"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'शाखा' : 'Branch'}</Label>
                    <Input
                      value={form.bankBranch}
                      onChange={e => setForm(f => ({ ...f, bankBranch: e.target.value }))}
                      placeholder={language === 'hi' ? 'शाखा का नाम' : 'Branch name'}
                      className="h-11"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'UPI आईडी (Scan-to-Pay QR)' : 'UPI ID (Scan-to-Pay QR)'}</Label>
                    <Input
                      value={form.upiId}
                      onChange={e => setForm(f => ({ ...f, upiId: e.target.value.trim() }))}
                      placeholder="society@okhdfcbank"
                      className="h-11 font-mono"
                    />
                    <p className="text-xs text-muted-foreground">
                      {language === 'hi'
                        ? 'भरने पर बिल पर "Scan to Pay" QR छपेगा — ग्राहक स्कैन करके सीधे UPI से भुगतान कर सकता है।'
                        : 'When set, a "Scan to Pay" QR is printed on the bill so customers can pay via UPI.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <Button onClick={handleSaveBasic} className="gap-2">
                  <Save className="h-4 w-4" />
                  {t('save')}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Financial Year */}
        <TabsContent value="financial" className="mt-6">
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>{t('financialYear')}</CardTitle>
              <CardDescription>
                {language === 'hi' ? 'वित्तीय वर्ष की सेटिंग्स' : 'Financial year settings'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'चालू वित्तीय वर्ष' : 'Current Financial Year'}</Label>
                  <Select
                    value={fyForm.financialYear}
                    onValueChange={v => setFyForm(f => ({ ...f, financialYear: v }))}
                  >
                    <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {(() => {
                        const now = new Date();
                        const curYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
                        const options: string[] = [];
                        for (let y = curYear + 1; y >= curYear - 5; y--) {
                          options.push(`${y}-${String(y + 1).slice(-2)}`);
                        }
                        const currentFY = `${curYear}-${String(curYear + 1).slice(-2)}`;
                        return options.map(fy => (
                          <SelectItem key={fy} value={fy}>{fy}{fy === currentFY ? ' (Current)' : ''}</SelectItem>
                        ));
                      })()}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'वर्ष प्रारंभ' : 'Year Start'}</Label>
                  <div className="h-11 px-3 flex items-center rounded-md border bg-muted text-sm" data-testid="fy-start-display">
                    {fyFormStart ? fmtDate(fyFormStart) : '—'}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi' ? 'वित्तीय वर्ष हमेशा 1 अप्रैल से 31 मार्च तक — चुने गए वर्ष से अपने-आप।' : 'The financial year always runs 1 April – 31 March, taken from the year chosen.'}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-lg bg-yellow-50 border border-yellow-200">
                <p className="text-sm text-yellow-700 font-medium">
                  ⚠️ {language === 'hi'
                    ? 'वित्तीय वर्ष बदलने से वाउचर नंबरिंग रीसेट होगी'
                    : 'Changing financial year will reset voucher numbering'}
                </p>
              </div>

              <div className="flex justify-end">
                <Button onClick={handleSaveFY} className="gap-2">
                  <Save className="h-4 w-4" />
                  {t('save')}
                </Button>
              </div>

              {/* Year-end steps: lock → roll over → close. Shown only once the year is over (a red lock button all year confused
                  every society), or whenever the year IS locked — the lock and its unlock button must never be hidden. */}
              <div className="mt-6" data-testid="year-end-section">
                <div className="flex items-center gap-2 font-semibold">
                  <Calendar className="h-4 w-4 text-muted-foreground" />
                  {language === 'hi' ? 'साल समाप्ति' : 'Year-end'}
                </div>
                {!yearEnded && !society.fyLocked && (
                  <p className="text-sm text-muted-foreground mt-1">
                    {language === 'hi'
                      ? `अभी कुछ नहीं करना है।${fyEnd ? ` वर्ष लॉक करने और नया वर्ष शुरू करने के कदम ${fmtDate(fyEnd)} के बाद यहाँ दिखेंगे।` : ''}`
                      : `Nothing to do now.${fyEnd ? ` The steps to lock the year and start the new one appear here after ${fmtDate(fyEnd)}.` : ''}`}
                  </p>
                )}
                {(yearEnded || society.fyLocked) && (
                  <div className={`mt-3 p-4 rounded-lg border-2 ${society.fyLocked ? 'border-destructive bg-destructive/5' : 'border-amber-300 bg-amber-50 dark:bg-amber-900/20'}`}>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2 font-semibold">
                          {society.fyLocked ? <Lock className="h-4 w-4 text-destructive" /> : <Unlock className="h-4 w-4 text-amber-600" />}
                          <span className={society.fyLocked ? 'text-destructive' : 'text-amber-800 dark:text-amber-300'}>
                            {society.fyLocked
                              ? (language === 'hi' ? 'वर्ष लॉक है (ऑडिट लॉक)' : 'Year locked (audit lock)')
                              : (language === 'hi' ? 'कदम 1 — ऑडिट पूरा, वर्ष लॉक करें' : 'Step 1 — audit done, lock the year')}
                          </span>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">
                          {society.fyLocked
                            ? (language === 'hi'
                              ? `वित्तीय वर्ष ${society.financialYear} लॉक है। कोई नई एंट्री नहीं हो सकती। लॉक: ${society.fyLockedAt || ''}`
                              : `FY ${society.financialYear} is locked. No new entries allowed. Locked on: ${society.fyLockedAt || ''}`)
                            : (language === 'hi'
                              ? 'ऑडिट पूरा होने के बाद ही लॉक करें। लॉक रहते समिति में कोई एंट्री या बदलाव नहीं होगा — किसी भी तारीख़ का।'
                              : 'Lock only after the audit is complete. While locked, the society takes no entries or changes of any date.')}
                        </p>
                        {/* T-23: the board resolution that authorized the close — the audit link (CL-7). */}
                        {society.fyLocked && society.fyCloseAuthority && (
                          <p className="text-xs text-muted-foreground mt-1">
                            {language === 'hi' ? 'प्राधिकार: ' : 'Authority: '}{society.fyCloseAuthority}
                          </p>
                        )}
                        {/* T-23: this tenant requires a recorded board resolution to close the year. */}
                        {!society.fyLocked && society.fyCloseAuthorityRequired && (
                          <div className="mt-2">
                            <p className="text-xs font-medium mb-1">{language === 'hi' ? 'बोर्ड संकल्प (आवश्यक)' : 'Board resolution (required)'}</p>
                            <div className="flex flex-wrap gap-2">
                              <Input value={brRef} onChange={(e) => setBrRef(e.target.value)} placeholder={language === 'hi' ? 'संकल्प क्रमांक' : 'Resolution no.'} className="h-8 w-44" />
                              <Input type="date" value={brDate} onChange={(e) => setBrDate(e.target.value)} className="h-8 w-40" />
                              <Input value={brBy} onChange={(e) => setBrBy(e.target.value)} placeholder={language === 'hi' ? 'अधिकृत निकाय' : 'Authorized by'} className="h-8 w-44" />
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-2 flex-shrink-0">
                        {!society.fyLocked ? (
                          <Button
                            variant="destructive" size="sm" className="gap-2" onClick={handleLockFY}
                            disabled={!!society.fyCloseAuthorityRequired && !(brRef.trim() && brDate && brBy.trim())}
                          >
                            <Lock className="h-4 w-4" />{language === 'hi' ? 'FY लॉक करें' : 'Lock FY'}
                          </Button>
                        ) : (() => {
                          const act = unlockAction({ locked: true, requestedBy: society.fyUnlockRequestedBy, activeAdmins }, user?.email || '');
                          if (act === 'self') return (
                            <Button variant="outline" size="sm" className="gap-2" onClick={handleSelfUnlock} disabled={unlocking}>
                              <Unlock className="h-4 w-4" />{language === 'hi' ? 'लॉक खोलें' : 'Unlock'}
                            </Button>
                          );
                          if (act === 'request') return (
                            <Button variant="outline" size="sm" className="gap-2" onClick={handleRequestUnlock}>
                              <Unlock className="h-4 w-4" />{language === 'hi' ? 'अनलॉक अनुरोध करें' : 'Request unlock'}
                            </Button>
                          );
                          if (act === 'awaiting') return (
                            <div className="text-right space-y-1">
                              <p className="text-xs text-amber-700 dark:text-amber-400 max-w-[220px]">
                                {language === 'hi' ? 'आपने अनलॉक अनुरोध किया है — किसी दूसरे admin की मंज़ूरी बाकी है।' : 'You requested unlock — waiting for a different admin to approve.'}
                              </p>
                              <Button variant="ghost" size="sm" onClick={handleCancelUnlock}>{language === 'hi' ? 'अनुरोध रद्द करें' : 'Cancel request'}</Button>
                            </div>
                          );
                          return (
                            <div className="text-right space-y-1">
                              <p className="text-xs text-muted-foreground max-w-[220px]">
                                {language === 'hi' ? `अनलॉक अनुरोध: ${society.fyUnlockRequestedBy}` : `Unlock requested by ${society.fyUnlockRequestedBy}`}
                              </p>
                              <div className="flex gap-2 justify-end">
                                <Button variant="ghost" size="sm" onClick={handleCancelUnlock}>{language === 'hi' ? 'रद्द' : 'Cancel'}</Button>
                                <Button variant="outline" size="sm" className="gap-2" onClick={handleApproveUnlock}>
                                  <Unlock className="h-4 w-4" />{language === 'hi' ? 'अनलॉक मंज़ूर करें' : 'Approve unlock'}
                                </Button>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </div>
                )}
                {yearEnded && (
                  <div className={`mt-3 p-4 rounded-lg border-2 ${society.fyLocked ? 'border-success/40 bg-success/5' : 'border-muted bg-muted/30'}`}>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2 font-semibold">
                          <FastForward className={`h-4 w-4 ${society.fyLocked ? 'text-success' : 'text-muted-foreground'}`} />
                          <span className={society.fyLocked ? 'text-success' : 'text-muted-foreground'}>
                            {language === 'hi' ? 'कदम 2 — नए वित्त वर्ष में जाएं' : 'Step 2 — Roll Over to New Financial Year'}
                          </span>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">
                          {society.fyLocked
                            ? (language === 'hi'
                              ? `वित्त वर्ष ${society.financialYear} लॉक है। सभी शेष राशियां सहेज कर ${society.financialYear.split('-')[0] ? `${parseInt(society.financialYear.split('-')[0]) + 1}-${String(parseInt(society.financialYear.split('-')[1]) + 1).slice(-2)}` : '?'} प्रारंभ करें।`
                              : `FY ${society.financialYear} is locked and ready for rollover. Closing balances will be saved as previous year data.`)
                            : (language === 'hi'
                              ? 'नए वित्त वर्ष में जाने के लिए पहले FY को ऑडिट लॉक करें।'
                              : 'Lock the FY (after audit) before rolling over to the next financial year.')}
                        </p>
                        {society.fyLocked && (
                          <div className="mt-2 space-y-1">
                            {[
                              language === 'hi' ? `BS शेष → पिछले वर्ष की शेष राशि (${society.financialYear})` : `BS closing balances saved as previous year (${society.financialYear})`,
                              language === 'hi' ? 'आय-व्यय खाता डेटा → तुलना हेतु सहेजा जाएगा' : 'I&E data saved for year-on-year comparison',
                              language === 'hi' ? 'रसीद-भुगतान डेटा → तुलना हेतु सहेजा जाएगा' : 'R&P data saved for comparison column',
                              language === 'hi' ? 'FY लॉक हटेगा — नई एंट्रियां संभव होंगी' : 'FY lock cleared — new entries allowed in new year',
                            ].map((item, i) => (
                              <div key={i} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
                                {item}
                              </div>
                            ))}
                            {unAppropriatedSurplus > 1 && (
                              <div className="flex items-start gap-1.5 text-xs text-amber-700 mt-1">
                                <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                                {language === 'hi'
                                  ? `₹${unAppropriatedSurplus.toLocaleString('en-IN')} सरप्लस अभी आवंटित नहीं — पहले "फंड आवंटन" में पोस्ट करें।`
                                  : `Rs. ${unAppropriatedSurplus.toLocaleString('en-IN')} surplus not yet appropriated — post it in "Fund Appropriation" first.`}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <Button
                        variant="default"
                        size="sm"
                        className="gap-2 flex-shrink-0"
                        disabled={!society.fyLocked}
                        onClick={() => setRolloverOpen(true)}
                      >
                        <FastForward className="h-4 w-4" />
                        {language === 'hi' ? 'रोलओवर करें' : 'Roll Over'}
                      </Button>
                    </div>
                  </div>
                )}
                {/* Step 3: lists only a year already rolled over ('closing'), so it needs no date check of its own. */}
                <YearCloseCard />
              </div>

              {/* ECR-11: Approval rules (maker-checker matrix) */}
              <div className="mt-6 p-4 rounded-lg border-2 border-primary/30 bg-primary/5">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-[220px]">
                    <div className="flex items-center gap-2 font-semibold text-primary">
                      <CheckCircle2 className="h-4 w-4" />
                      {language === 'hi' ? 'अनुमोदन नियम (Maker-Checker)' : 'Approval Rules (Maker-Checker)'}
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">
                      {language === 'hi'
                        ? 'manual वाउचर तभी अनुमोदन हेतु रुकते हैं जब ये नियम लागू हों। ऑटो/सिस्टम वाउचर कभी नहीं रुकते।'
                        : 'Manual vouchers are held for approval only when these rules match. Auto/system vouchers are never held.'}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Button variant={society.approvalRequired ? 'default' : 'outline'} size="sm" onClick={toggleApprovalRequired}>
                      {society.approvalRequired
                        ? (language === 'hi' ? 'हर manual वाउचर: चालू' : 'Every manual voucher: ON')
                        : (language === 'hi' ? 'हर manual वाउचर: बंद' : 'Every manual voucher: OFF')}
                    </Button>
                    <div className="flex items-end gap-2">
                      <div>
                        <Label className="text-xs">{language === 'hi' ? 'सीमा राशि ≥ (₹)' : 'Threshold ≥ (₹)'}</Label>
                        <Input type="number" min="0" value={approvalThresholdInput} onChange={e => setApprovalThresholdInput(e.target.value)} className="w-32 h-9 mt-1" placeholder="0" />
                      </div>
                      <Button variant="outline" size="sm" className="h-9" onClick={saveApprovalThreshold}>{language === 'hi' ? 'सहेजें' : 'Save'}</Button>
                    </div>
                  </div>
                  {/* ECR-11: per-type approval rules — types held regardless of amount */}
                  <div className="basis-full mt-2">
                    <Label className="text-xs">{language === 'hi' ? 'ये वाउचर प्रकार हमेशा अनुमोदन चाहिए (राशि चाहे कुछ भी हो)' : 'These voucher types always need approval (any amount)'}</Label>
                    <div className="flex flex-wrap gap-2 mt-1">
                      {APPROVAL_VOUCHER_TYPES.map(t => {
                        const on = (society.approvalVoucherTypes ?? []).includes(t.value);
                        return (
                          <Button key={t.value} type="button" variant={on ? 'default' : 'outline'} size="sm" className="h-8" onClick={() => toggleApprovalType(t.value)}>
                            {t.label}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* NABARD RFP §16.1.2: interest year basis */}
              <div className="mt-6 p-4 rounded-lg border-2 border-primary/30 bg-primary/5">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-[220px] max-w-xl">
                    <div className="font-semibold text-primary">{language === 'hi' ? 'ब्याज का वर्ष-आधार (day count)' : 'Interest year basis (day count)'}</div>
                    <p className="text-sm text-muted-foreground mt-1">
                      {language === 'hi'
                        ? 'ऋण, KCC और बचत (SB) ब्याज में साल कितने दिन का माना जाए — आपकी समिति / बैंक की नीति के अनुसार। पहले से पोस्ट हुआ ब्याज नहीं बदलता; अगली गणना से लागू।'
                        : 'How many days a year has for loan, KCC and SB interest — per your society / bank policy. Interest already posted does not change; applies from the next calculation.'}
                    </p>
                  </div>
                  <select value={asDayCount(society.interestDayCount)} onChange={e => saveDayCount(e.target.value as DayCountBasis)} className="h-9 rounded-md border border-input bg-background px-2 text-sm">
                    {DAY_COUNT_OPTIONS.map(o => <option key={o.value} value={o.value}>{language === 'hi' ? o.labelHi : o.label}</option>)}
                  </select>
                </div>
              </div>

              {/* Compulsory (thrift) deposit — withdrawal while the account is open */}
              {hasCompulsoryDeposit && (
                <div className="mt-6 p-4 rounded-lg border-2 border-primary/30 bg-primary/5">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="min-w-[220px] max-w-xl">
                      <div className="font-semibold text-primary">{language === 'hi' ? 'अनिवार्य जमा से निकासी' : 'Withdrawal from compulsory deposit'}</div>
                      <p className="text-sm text-muted-foreground mt-1">
                        {language === 'hi'
                          ? 'सदस्य अपना अनिवार्य (थ्रिफ्ट) जमा खाता चालू रहते निकासी कर सके या नहीं — अपनी उपविधि के अनुसार चुनें। "बंद" रहने पर रकम केवल खाता बंद करने पर लौटती है। बदलाव आगे की निकासी पर लागू होता है; पहले दर्ज एंट्री नहीं बदलतीं।'
                          : 'Whether a member may withdraw from a compulsory (thrift) deposit while the account is open — choose per your bye-laws. When off, the money is paid back only on closing the account. Applies to withdrawals from now on; entries already posted do not change.'}
                      </p>
                    </div>
                    <select value={society.compulsoryDepositWithdrawal === true ? 'on' : 'off'} onChange={e => saveCdWithdrawal(e.target.value === 'on')} className="h-9 rounded-md border border-input bg-background px-2 text-sm">
                      <option value="off">{language === 'hi' ? 'बंद — केवल खाता बंद करने पर' : 'Off — only on closing the account'}</option>
                      <option value="on">{language === 'hi' ? 'चालू — निकासी की जा सकती है' : 'On — withdrawals allowed'}</option>
                    </select>
                  </div>
                </div>
              )}

              {/* ECR-20: godown storage-loss norm */}
              <div className="mt-6 p-4 rounded-lg border-2 border-primary/30 bg-primary/5">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div className="min-w-[220px]">
                    <div className="flex items-center gap-2 font-semibold text-primary">
                      <Warehouse className="h-4 w-4" />
                      {language === 'hi' ? 'भंडारण-हानि norm' : 'Storage-loss Norm'}
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">
                      {language === 'hi'
                        ? 'गोदाम में अनुमत हानि (driage/shrinkage) %. इससे अधिक हानि वाले items गोदाम पेज पर flag होंगे।'
                        : 'Permitted godown loss (driage/shrinkage) %. Items exceeding it are flagged on the Godowns page.'}
                    </p>
                  </div>
                  <div className="flex items-end gap-2">
                    <div>
                      <Label className="text-xs">{language === 'hi' ? 'norm %' : 'Norm %'}</Label>
                      <Input type="number" min="0" step="0.1" value={storageLossNormInput} onChange={e => setStorageLossNormInput(e.target.value)} className="w-28 h-9 mt-1" placeholder="0" />
                    </div>
                    <Button variant="outline" size="sm" className="h-9" onClick={saveStorageLossNorm}>{language === 'hi' ? 'सहेजें' : 'Save'}</Button>
                  </div>
                </div>
              </div>

              {/* Advanced: the optional back-dating lock. Closed by default; an active lock is named on the closed line. */}
              <details className="mt-6 rounded-lg border p-4" data-testid="setup-advanced">
                <summary className="cursor-pointer text-sm font-medium text-muted-foreground">
                  {language === 'hi' ? 'Advanced — वैकल्पिक सेटिंग' : 'Advanced — optional settings'}
                  {periodLockEffective && (
                    <span className="ml-2 text-destructive">
                      {language === 'hi' ? `(${fmtDate(society.periodLockDate!)} तक की अवधि लॉक है)` : `(period locked up to ${fmtDate(society.periodLockDate!)})`}
                    </span>
                  )}
                </summary>
                {/* ECR-07: Period Lock (back-dating prevention) */}
                <div className={`mt-6 p-4 rounded-lg border-2 ${society.periodLockDate ? 'border-destructive/60 bg-destructive/5' : 'border-muted bg-muted/30'}`}>
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="min-w-[220px]">
                      <div className="flex items-center gap-2 font-semibold">
                        {society.periodLockDate ? <Lock className="h-4 w-4 text-destructive" /> : <Unlock className="h-4 w-4 text-muted-foreground" />}
                        <span className={society.periodLockDate ? 'text-destructive' : 'text-muted-foreground'}>
                          {language === 'hi' ? 'अवधि लॉक (बैक-डेटिंग रोक)' : 'Period Lock (back-dating)'}
                        </span>
                      </div>
                      <p className="text-sm text-muted-foreground mt-1">
                        {society.periodLockDate
                          ? (language === 'hi'
                            ? `${society.periodLockDate} तक की अवधि लॉक है — उस तारीख या उससे पहले की वाउचर add/edit नहीं हो सकती।`
                            : `Period up to ${society.periodLockDate} is locked — vouchers dated on/before it cannot be added or edited.`)
                          : (language === 'hi'
                            ? 'किसी माह/अवधि के audit के बाद उस तारीख तक lock करें ताकि उसमें back-dated entry न हो सके।'
                            : 'Lock everything up to a date (e.g. after a month is audited) so no back-dated entries can slip in.')}
                      </p>
                      {/* LIVE-09: a lock date older than every voucher (e.g. 2000-04-01) blocks nothing — say so instead of
                          presenting it like a decision someone made about real entries. */}
                      {society.periodLockDate && earliestVoucherDate && society.periodLockDate < earliestVoucherDate && (
                        <p className="text-xs text-amber-700 mt-1">
                          {language === 'hi'
                            ? `ध्यान दें: यह तारीख आपके सबसे पहले वाउचर (${earliestVoucherDate}) से भी पहले की है — इस lock से अभी कोई entry नहीं रुकती। चाहें तो सही तारीख डालें या "अनलॉक" करें।`
                            : `Note: this date is before your earliest voucher (${earliestVoucherDate}) — the lock does not stop any entry yet. Set the real date, or unlock.`}
                        </p>
                      )}
                    </div>
                    <div className="flex items-end gap-2">
                      <Input
                        type="date"
                        value={periodLockInput}
                        onChange={e => setPeriodLockInput(e.target.value)}
                        className="w-40 h-9"
                      />
                      <Button variant="destructive" size="sm" className="gap-2" onClick={handleSetPeriodLock} disabled={!periodLockInput}>
                        <Lock className="h-4 w-4" />{language === 'hi' ? 'लॉक करें' : 'Lock'}
                      </Button>
                      {society.periodLockDate && (
                        <Button variant="outline" size="sm" className="gap-2" onClick={handleClearPeriodLock}>
                          <Unlock className="h-4 w-4" />{language === 'hi' ? 'हटाएं' : 'Clear'}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </details>
              <NotificationChannelsCard />
            </CardContent>
          </Card>
        </TabsContent>

        {/* Opening Balances */}
        <TabsContent value="opening" className="mt-6">
          <Card className="shadow-card">
            <CardHeader>
              <div className="flex items-start justify-between">
                <div>
                  <CardTitle>{t('openingBalance')}</CardTitle>
                  <CardDescription>
                    {language === 'hi'
                      ? 'वित्तीय वर्ष के प्रारंभ में प्रत्येक खाते की शेष राशि'
                      : 'Opening balance for each account at start of financial year'}
                  </CardDescription>
                </div>
                <Button size="sm" className="gap-2 shrink-0" onClick={() => setShowAddAccount(true)}>
                  <Plus className="h-4 w-4" />
                  {language === 'hi' ? 'नया खाता' : 'Add Account'}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              {[
                { label: language === 'hi' ? 'संपत्ति खाते' : 'Asset Accounts', list: assetAccounts },
                { label: language === 'hi' ? 'लायबिलिटी खाते' : 'Liability Accounts', list: liabilityAccounts },
                { label: language === 'hi' ? 'आय खाते' : 'Income Accounts', list: incomeAccounts },
                { label: language === 'hi' ? 'व्यय खाते' : 'Expense Accounts', list: expenseAccounts },
              ].map(group => group.list.length > 0 && (
                <div key={group.label}>
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase mb-3">{group.label}</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {group.list.map(acc => (
                      <div key={acc.id} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <Label className="text-sm">{language === 'hi' ? (acc.nameHi || acc.name) : acc.name}</Label>
                          {!acc.isSystem && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-destructive hover:text-destructive"
                              onClick={() => handleDeleteAccount(acc.id, language === 'hi' ? (acc.nameHi || acc.name) : acc.name)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <Input
                            type="number"
                            value={obForm[acc.id] ?? '0'}
                            onChange={e => setObForm(f => ({ ...f, [acc.id]: e.target.value }))}
                            className="h-10"
                          />
                          <Select
                            value={acc.openingBalanceType}
                            onValueChange={v => updateAccount(acc.id, { openingBalanceType: v as 'debit' | 'credit' })}
                          >
                            <SelectTrigger className="h-10 w-28"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="debit">Dr</SelectItem>
                              <SelectItem value="credit">Cr</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              <div className="flex justify-end">
                <Button onClick={handleSaveOB} className="gap-2">
                  <Save className="h-4 w-4" />
                  {t('save')}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Add Account Dialog */}
          <Dialog open={showAddAccount} onOpenChange={setShowAddAccount}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>{language === 'hi' ? 'नया खाता जोड़ें' : 'Add New Account'}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'नाम (English)' : 'Name (English)'} *</Label>
                    <Input value={newAccForm.name} onChange={e => setNewAccForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Loan Fund" />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'नाम (हिंदी)' : 'Name (Hindi)'}</Label>
                    <Input value={newAccForm.nameHi} onChange={e => setNewAccForm(f => ({ ...f, nameHi: e.target.value }))} placeholder="e.g. ऋण फंड" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'प्रकार' : 'Account Type'}</Label>
                  <Select value={newAccForm.type} onValueChange={v => setNewAccForm(f => ({ ...f, type: v as typeof f.type }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="asset">{language === 'hi' ? 'संपत्ति' : 'Asset'}</SelectItem>
                      <SelectItem value="liability">{language === 'hi' ? 'लायबिलिटी' : 'Liability'}</SelectItem>
                      <SelectItem value="income">{language === 'hi' ? 'आय' : 'Income'}</SelectItem>
                      <SelectItem value="expense">{language === 'hi' ? 'व्यय' : 'Expense'}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'ओपनिंग बैलेंस' : 'Opening Balance'}</Label>
                    <Input type="number" value={newAccForm.openingBalance} onChange={e => setNewAccForm(f => ({ ...f, openingBalance: e.target.value }))} min="0" />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'Dr / Cr' : 'Balance Type'}</Label>
                    <Select value={newAccForm.openingBalanceType} onValueChange={v => setNewAccForm(f => ({ ...f, openingBalanceType: v as 'debit' | 'credit' }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="debit">Debit (Dr)</SelectItem>
                        <SelectItem value="credit">Credit (Cr)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setShowAddAccount(false)}>{t('cancel')}</Button>
                  <Button onClick={handleAddAccount}><Plus className="h-4 w-4 mr-1" />{language === 'hi' ? 'जोड़ें' : 'Add'}</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        </TabsContent>

        {/* Previous Year Balances */}
        <TabsContent value="prevyear" className="mt-6">
          <Card className="shadow-card">
            <CardHeader>
              <div className="flex items-start justify-between flex-wrap gap-2">
                <div>
                  <CardTitle>{language === 'hi' ? 'पिछले वर्ष की शेष राशि' : 'Previous Year Closing Balances'}</CardTitle>
                  <CardDescription className="mt-1">
                    {language === 'hi'
                      ? 'बैलेंस शीट में पिछले वर्ष के आंकड़े दर्ज करें (कानूनी तुलनात्मक कॉलम के लिए)'
                      : 'Enter previous year closing figures for the Balance Sheet comparison column (statutory requirement)'}
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2 text-blue-700 border-blue-300 hover:bg-blue-50"
                  onClick={handleFillFromCurrentClosing}
                  title={language === 'hi' ? 'वर्तमान वर्ष के क्लोज़िंग बैलेंस से भरें' : 'Pre-fill from current year closing balances'}
                >
                  <History className="h-4 w-4" />
                  {language === 'hi' ? 'वर्तमान शेष से भरें' : 'Fill from Current Closing'}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2 max-w-xs">
                <Label>{language === 'hi' ? 'पिछला वित्तीय वर्ष' : 'Previous Financial Year'}</Label>
                <Input
                  placeholder="2023-24"
                  value={pyYear}
                  onChange={e => setPyYear(e.target.value)}
                />
              </div>

              {[
                { label: language === 'hi' ? 'संपत्ति खाते' : 'Asset Accounts', list: assetAccounts },
                { label: language === 'hi' ? 'लायबिलिटी खाते' : 'Liability Accounts', list: liabilityAccounts },
                { label: language === 'hi' ? 'आय खाते' : 'Income Accounts', list: incomeAccounts },
                { label: language === 'hi' ? 'व्यय खाते' : 'Expense Accounts', list: expenseAccounts },
              ].map(group => group.list.length > 0 && (
                <div key={group.label}>
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase mb-3">{group.label}</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {group.list.map(acc => (
                      <div key={acc.id} className="space-y-1">
                        <Label className="text-sm flex items-center gap-1.5">
                          <span className={`text-xs px-1.5 py-0.5 rounded font-mono ${
                            acc.openingBalanceType === 'debit'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-orange-50 text-orange-700'
                          }`}>
                            {acc.openingBalanceType === 'debit' ? 'Dr' : 'Cr'}
                          </span>
                          <span className="truncate">{language === 'hi' ? (acc.nameHi || acc.name) : acc.name}</span>
                          <span className="text-gray-400 text-xs ml-auto">#{accountCode(acc) || '—'}</span>
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          step={0.01}
                          placeholder="0"
                          value={pyForm[acc.id] ?? ''}
                          onChange={e => setPyForm(f => ({ ...f, [acc.id]: e.target.value }))}
                          className="h-9"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}

              <div className="flex justify-end">
                <Button onClick={handleSavePY} className="gap-2">
                  <Save className="h-4 w-4" />
                  {t('save')}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        {/* UX-06: the real backup lives on its own pages. This tab used to download eleven browser
            (localStorage) keys — no sales, purchases, stock or deposits — and called it "बैकअप तैयार",
            and its "restore" wrote those keys back over the browser's copy. Both are gone. */}
        <TabsContent value="backup" className="mt-6">
          <Card className="shadow-card" data-testid="setup-backup-links">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Download className="h-5 w-5 text-primary" />
                {language === 'hi' ? 'बैकअप और restore' : 'Backup and restore'}
              </CardTitle>
              <CardDescription>
                {language === 'hi'
                  ? 'पूरा बैकअप (.slbak) सर्वर के डेटा से बनता है — हर वाउचर, सदस्य, बिक्री, खरीद, स्टॉक और जमा सहित। सर्वर हर घंटे भी अपने-आप बैकअप लेता है।'
                  : 'A full backup (.slbak) is built from the server data — every voucher, member, sale, purchase, stock and deposit. The server also takes one automatically every hour.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col sm:flex-row gap-3">
              <Button asChild className="gap-2"><Link to="/backup-restore"><Download className="h-4 w-4" />{language === 'hi' ? 'बैकअप बनाएँ / डाउनलोड करें' : 'Create / download a backup'}</Link></Button>
              <Button asChild variant="outline" className="gap-2"><Link to="/restore-center"><Upload className="h-4 w-4" />{language === 'hi' ? 'बैकअप से restore (Restore Center)' : 'Restore from a backup (Restore Center)'}</Link></Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Reset COA Confirmation Dialog — with type-to-confirm + auto-backup */}
      <AlertDialog open={resetCoaOpen} onOpenChange={o => { setResetCoaOpen(o); if (!o) setResetConfirmText(''); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-destructive flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              {language === 'hi' ? 'खाता संरचना रीसेट करें?' : 'Reset Chart of Accounts?'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm">
                <p className="font-medium text-destructive">
                  {language === 'hi'
                    ? 'यह सभी मौजूदा खातों को हटाकर डिफॉल्ट टेम्पलेट लोड करेगा। यह क्रिया पूर्ववत नहीं की जा सकती।'
                    : 'This will DELETE all existing accounts and load the default template. This action CANNOT be undone.'}
                </p>
                <p className="text-muted-foreground">
                  {language === 'hi'
                    ? 'रीसेट से पहले एक बैकअप फ़ाइल स्वचालित रूप से डाउनलोड होगी।'
                    : 'A backup file will be automatically downloaded before reset.'}
                </p>
                <div className="space-y-2 pt-2">
                  <Label className="text-foreground font-medium">
                    {language === 'hi'
                      ? `पुष्टि के लिए समिति का नाम टाइप करें: "${society.name}"`
                      : `Type society name to confirm: "${society.name}"`}
                  </Label>
                  <Input
                    value={resetConfirmText}
                    onChange={e => setResetConfirmText(e.target.value)}
                    placeholder={society.name}
                    className="border-destructive"
                  />
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{language === 'hi' ? 'रद्द करें' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleResetCoa}
              disabled={resetConfirmText.trim().toLowerCase() !== society.name.trim().toLowerCase()}
              className="bg-destructive hover:bg-destructive/90 text-white disabled:opacity-50"
            >
              {language === 'hi' ? 'रीसेट करें' : 'Reset COA'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* P5-1: FY Rollover Confirmation Dialog */}
      <AlertDialog open={rolloverOpen} onOpenChange={setRolloverOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {language === 'hi' ? `वित्त वर्ष ${society.financialYear} से रोलओवर करें?` : `Roll Over from FY ${society.financialYear}?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm">
                <p>
                  {language === 'hi'
                    ? `यह क्रिया निम्न कार्य करेगी:`
                    : `This action will:`}
                </p>
                <ul className="space-y-1.5 text-muted-foreground">
                  {[
                    language === 'hi' ? `वर्तमान बैलेंस शीट शेष → पिछले वर्ष (${society.financialYear}) डेटा में सहेजेगा` : `Save current Balance Sheet closing balances as ${society.financialYear} previous year data`,
                    language === 'hi' ? `आय-व्यय और रसीद-भुगतान → तुलना के लिए सहेजेगा` : `Save I&E and R&P figures for year-on-year comparison columns`,
                    language === 'hi' ? `वित्त वर्ष ${parseInt(society.financialYear.split('-')[0]) + 1}-${String(parseInt(society.financialYear.split('-')[1]) + 1).slice(-2)} शुरू करेगा` : `Switch to FY ${parseInt(society.financialYear.split('-')[0]) + 1}-${String(parseInt(society.financialYear.split('-')[1]) + 1).slice(-2)}`,
                    language === 'hi' ? `FY ऑडिट लॉक हटाएगा — नई एंट्रियां संभव होंगी` : `Clear the audit lock — new entries allowed in the new year`,
                  ].map((item, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="h-4 w-4 text-success mt-0.5 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
                {unAppropriatedSurplus > 1 && (
                  <div className="flex items-start gap-2 p-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>
                      {language === 'hi'
                        ? `₹${unAppropriatedSurplus.toLocaleString('en-IN')} सरप्लस अभी रिज़र्व/शिक्षा फंड या डिविडेंड में आवंटित नहीं हुआ — रोलओवर के बाद यह बिना-आवंटित आगे चला जाएगा। पहले "फंड आवंटन" में पोस्ट करना उचित है (उपनियमों अनुसार अनुशंसित; अनिवार्य नहीं)।`
                        : `Rs. ${unAppropriatedSurplus.toLocaleString('en-IN')} of surplus has not been appropriated to reserve/education funds or dividend — after rollover it carries forward un-appropriated. Consider posting it in "Fund Appropriation" first (recommended per bye-laws; not mandatory).`}
                    </span>
                  </div>
                )}
                <p className="font-medium text-foreground">
                  {language === 'hi'
                    ? 'यह क्रिया पूर्ववत नहीं की जा सकती। क्या आप निश्चित हैं?'
                    : 'This cannot be undone. Are you sure you want to proceed?'}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{language === 'hi' ? 'रद्द करें' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction onClick={handleRolloverFY} className="bg-success hover:bg-success/90 text-white">
              <FastForward className="h-4 w-4 mr-2" />
              {language === 'hi' ? 'रोलओवर करें' : 'Roll Over Now'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default SocietySetup;
