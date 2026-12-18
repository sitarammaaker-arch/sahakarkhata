import { todayStr } from '@/lib/dateUtils';
import React, { useState, useRef } from 'react';
import { loadXlsx } from '@/lib/exportUtils';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { logAudit } from '@/lib/auditLog';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import {
  Download, Upload, CheckCircle2, XCircle, AlertTriangle,
  FileSpreadsheet, Users, BookOpen, ArrowRight, Info, FileText
} from 'lucide-react';
import { LedgerAccount, Member, VoucherType } from '@/types';
import { mapImportedOpenings, openingWarnings, accountImportOpeningCheck, type ImportedOpeningRow, type OpeningWarnings } from '@/lib/openingBalances';
import { fyStartFromLabel } from '@/lib/fyPeriod';
import { planJoiningReceipts, summariseJoiningPlans, joiningKindLabel, type JoiningReceiptPlan } from '@/lib/members/joiningReceipts';
import { getBankAccountIds, defaultBankAccountId } from '@/lib/storage';
import {
  accountsTemplate, membersTemplate, openingBalancesTemplate, vouchersTemplate, parseCSV,
  validateAccountRow, resolveParentGroup, validateMemberRow, validateObRow, validateVoucherRow, type RowError,
  parseImportNumber,
} from '@/lib/importTemplates';
import { matchImportAccount } from '@/lib/importAccountMatch';
import { createBulkTally } from '@/lib/import/bulkTally';

// ─── Types ────────────────────────────────────────────────────────────────────

type RowStatus = 'ok' | 'error' | 'warning';

interface PreviewRow {
  rowNum: number;
  status: RowStatus;
  errors: RowError[];
  data: Record<string, string>;
}

// ─── File Parser (CSV + Excel) ────────────────────────────────────────────────

function parseFileToRows(file: File): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const isExcel = /\.(xlsx|xls)$/i.test(file.name);
    if (isExcel) {
      const reader = new FileReader();
      reader.onload = async ev => {
        try {
          const buffer = ev.target?.result as ArrayBuffer;
          const XLSX = await loadXlsx();   // PERF-02: SheetJS loads on the first Excel file, not with the page
          const wb = XLSX.read(buffer, { type: 'array' });
          const ws = wb.Sheets[wb.SheetNames[0]];
          const raw = XLSX.utils.sheet_to_json<(string | number)[]>(ws, { header: 1, defval: '' });
          resolve(raw.map(r => r.map(c => String(c ?? '').trim())));
        } catch (err) { reject(err); }
      };
      reader.readAsArrayBuffer(file);
    } else {
      const reader = new FileReader();
      reader.onload = ev => resolve(parseCSV(ev.target?.result as string));
      reader.readAsText(file, 'UTF-8');
    }
  });
}

// ─── Template Generators ──────────────────────────────────────────────────────

function downloadTemplate(filename: string, content: string) {
  const bom = '\uFEFF';
  const blob = new Blob([bom + content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function downloadExcelTemplate(filename: string, csvContent: string) {
  const XLSX = await loadXlsx();   // PERF-02
  const rows = csvContent.split('\n').map(r => r.split(','));
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Data');
  XLSX.writeFile(wb, filename);
}

// ─── Main Component ───────────────────────────────────────────────────────────

const UniversalImporter: React.FC = () => {
  const { accounts, members, vouchers, addAccount, addMember, addVoucher, updateAccount, society } = useData();
  // FY start from the LABEL ('2026-27' → 2026-04-01) — the same source the old/new member rule uses. The stored
  // financialYearStart is the word 'april' on 8 of 32 prod societies (2026-10-20): compared as a string it put
  // every voucher row 'outside the FY' and printed '(april)' in the member rule.
  const fyStartIso = fyStartFromLabel(society.financialYear) || (/^\d{4}-\d{2}-\d{2}$/.test(society.financialYearStart || '') ? society.financialYearStart : '');
  const { user } = useAuth();
  const { toast } = useToast();
  const { language } = useLanguage();
  const hi = language === 'hi';
  const L = (h: string, e: string) => (hi ? h : e);

  // Accounts tab state
  const [accountPreview, setAccountPreview] = useState<PreviewRow[] | null>(null);
  const [accountImporting, setAccountImporting] = useState(false);
  const accountFileRef = useRef<HTMLInputElement>(null);

  // Members tab state
  const [memberPreview, setMemberPreview] = useState<PreviewRow[] | null>(null);
  const [memberImporting, setMemberImporting] = useState(false);
  const memberFileRef = useRef<HTMLInputElement>(null);

  // Opening Balances tab state
  const [obPreview, setObPreview] = useState<PreviewRow[] | null>(null);
  const [obImporting, setObImporting] = useState(false);
  const obFileRef = useRef<HTMLInputElement>(null);

  // Vouchers tab state
  const [voucherPreview, setVoucherPreview] = useState<PreviewRow[] | null>(null);
  const [voucherImporting, setVoucherImporting] = useState(false);
  const voucherFileRef = useRef<HTMLInputElement>(null);

  // ── Parse helpers ──

  function buildPreviewFromParsed(
    rows: string[][],
    headers: string[],
    validate: (row: Record<string, string>, rowNum: number) => RowError[]
  ): PreviewRow[] {
    // Skip header row(s): first row is headers, second row is Hindi hints
    const dataRows = rows.slice(2);
    return dataRows.map((cells, i) => {
      const rowNum = i + 3;
      const row: Record<string, string> = {};
      headers.forEach((h, idx) => { row[h] = (cells[idx] || '').trim(); });
      const errors = validate(row, rowNum);
      return {
        rowNum,
        status: (errors.length > 0 ? 'error' : 'ok') as RowStatus,
        errors,
        data: row,
      };
    }).filter(r => {
      // skip completely empty rows
      return Object.values(r.data).some(v => v !== '');
    });
  }

  // ── Accounts ──

  async function handleAccountFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseFileToRows(file);
      if (parsed.length < 3) {
        toast({ title: L('File खाली है', 'File is empty'), description: L('कम से कम 1 data row होनी चाहिए', 'There must be at least 1 data row'), variant: 'destructive' });
        return;
      }
      const headers = parsed[0].map(h => h.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z_]/g, ''));
      setAccountPreview(buildPreviewFromParsed(parsed, headers, (row, rowNum) => validateAccountRow(row, rowNum, accounts)));
    } catch { toast({ title: 'File parse error', description: L('Valid CSV या Excel file upload करें', 'Upload a valid CSV or Excel file'), variant: 'destructive' }); }
    e.target.value = '';
  }

  function handleAccountImport() {
    if (!accountPreview) return;

    // RULE 6 — `addAccount` bails silently when the FY is locked, so without this the
    // loop below would report "N imported" while nothing was written. Stop, and say so.
    if (society.fyLocked) {
      toast({
        title: 'FY Locked',
        description: L('वित्तीय वर्ष audit-locked है — accounts import नहीं हो सकते।', 'The financial year is audit-locked — accounts cannot be imported.'),
        variant: 'destructive',
      });
      return;
    }

    const validRows = accountPreview.filter(r => r.status === 'ok');
    if (validRows.length === 0) {
      toast({ title: L('Import नहीं हो सकता', 'Cannot import'), description: L('सभी rows में errors हैं। पहले CSV fix करें।', 'Every row has errors. Fix the CSV first.'), variant: 'destructive' });
      return;
    }
    setAccountImporting(true);
    // Count from the CLOUD result (RULE 1): the old loop said "N imported" before any save had
    // answered, so a failed write still read as success. addAccount reports onSaved / onFailed.
    const toSave = validRows.filter(row => {
      const name = row.data.account_name.trim();
      return !accounts.some(a => a.name.toLowerCase() === name.toLowerCase());
    });
    const skipped = validRows.length - toSave.length;
    // A skipped (already existing) account's opening is NOT applied — say so, with names (2026-10-11).
    const droppedOpenings = validRows
      .filter(row => !toSave.includes(row) && (parseImportNumber(row.data.opening_balance) || 0) > 0)
      .map(row => row.data.account_name.trim());
    const droppedNote = droppedOpenings.length > 0
      ? (hi
        ? ` इनमें ${droppedOpenings.length} की opening नहीं लगी (खाता पहले से था): ${droppedOpenings.slice(0, 5).join(', ')}${droppedOpenings.length > 5 ? ' …' : ''} — इन्हें "Opening Balances" import या पेज से भरें।`
        : ` ${droppedOpenings.length} of them got no opening (the account already existed): ${droppedOpenings.slice(0, 5).join(', ')}${droppedOpenings.length > 5 ? ' …' : ''} — fill these via the "Opening Balances" import or page.`)
      : '';
    let saved = 0, failed = 0;
    const settle = () => {
      if (saved + failed < toSave.length) return;
      setAccountImporting(false);
      setAccountPreview(null);
      if (failed > 0) {
        toast({
          title: hi ? `${saved} खाते सेव हुए, ${failed} सेव नहीं हुए` : `${saved} accounts saved, ${failed} not saved`,
          description: hi
            ? `जो सेव नहीं हुए, वे सूची में नहीं जोड़े गए — फ़ाइल दोबारा import करें (पहले से बने खाते अपने-आप skip होंगे)।${skipped > 0 ? ` ${skipped} पहले से मौजूद थे।` : ''}${droppedNote}`
            : `The unsaved ones were not added to the list — import the file again (accounts already created are skipped).${skipped > 0 ? ` ${skipped} already existed.` : ''}${droppedNote}`,
          variant: 'destructive', duration: 12000,
        });
      } else {
        toast({
          title: hi ? `${saved} खाते import हुए` : `${saved} accounts imported`,
          description: skipped > 0
            ? (hi ? `${skipped} खाते पहले से मौजूद थे, skip किए गए।${droppedNote}` : `${skipped} accounts already existed and were skipped.${droppedNote}`)
            : L('सभी खाते क्लाउड में सेव हो गए', 'All accounts saved to the cloud'),
          ...(droppedOpenings.length > 0 ? { variant: 'destructive' as const, duration: 15000 } : {}),
        });
      }
    };
    if (toSave.length === 0) { saved = 0; settle(); return; }
    for (const row of toSave) {
      const id = addAccount({
        name: row.data.account_name.trim(),
        nameHi: row.data.account_name.trim(),
        type: row.data.account_type.toLowerCase() as LedgerAccount['type'],
        parentId: resolveParentGroup(row.data, accounts).parentId ?? undefined,
        openingBalance: parseImportNumber(row.data.opening_balance) || 0,
        openingBalanceType: row.data.balance_type.toLowerCase() as 'debit' | 'credit',
        isSystem: false,
      }, {
        onSaved: () => { saved++; settle(); },
        onFailed: () => { failed++; settle(); },
      });
      void id;
    }
  }

  // ── Members ──

  async function handleMemberFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseFileToRows(file);
      if (parsed.length < 3) {
        toast({ title: L('File खाली है', 'File is empty'), description: L('कम से कम 1 data row होनी चाहिए', 'There must be at least 1 data row'), variant: 'destructive' });
        return;
      }
      const headers = parsed[0].map(h => h.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z_]/g, ''));
      // Old / new member per row — from the SAME plan handleMemberImport posts (RULE 2), so the preview
      // never promises a receipt the import will not make.
      const planOpts = { financialYear: society.financialYear, today: todayStr(), bankAccountId: defaultBankAccountId(accounts) || null };
      setMemberPreview(buildPreviewFromParsed(parsed, headers, validateMemberRow).map(r => {
        if (r.status !== 'ok') return r;
        const plan = planJoiningReceipts({
          name: r.data.name || '', joinDate: r.data.join_date,
          shareCapital: parseImportNumber(r.data.share_capital) || 0, admissionFee: parseImportNumber(r.data.admission_fee) || 0,
          paymentMode: (['cash', 'cheque', 'online'].includes((r.data.payment_mode || '').toLowerCase()) ? r.data.payment_mode.toLowerCase() : undefined) as 'cash' | 'cheque' | 'online' | undefined,
        }, planOpts);
        return { ...r, data: { ...r.data, join_kind: joiningKindLabel(plan, r.data.join_date, society.financialYear) } };
      }));
    } catch { toast({ title: 'File parse error', description: L('Valid CSV या Excel file upload करें', 'Upload a valid CSV or Excel file'), variant: 'destructive' }); }
    e.target.value = '';
  }

  function handleMemberImport() {
    if (!memberPreview) return;

    // RULE 6 — `addMember` bails silently when the FY is locked (via guardFYLocked), so
    // without this the loop would fire a toast per row AND report "N imported" while nothing
    // was written. Stop once, honestly, before the loop.
    if (society.fyLocked) {
      toast({
        title: 'FY Locked',
        description: L('वित्तीय वर्ष audit-locked है — members import नहीं हो सकते।', 'The financial year is audit-locked — members cannot be imported.'),
        variant: 'destructive',
      });
      return;
    }

    const validRows = memberPreview.filter(r => r.status === 'ok');
    if (validRows.length === 0) {
      toast({ title: L('Import नहीं हो सकता', 'Cannot import'), description: L('सभी rows में errors हैं। पहले CSV fix करें।', 'Every row has errors. Fix the CSV first.'), variant: 'destructive' });
      return;
    }
    setMemberImporting(true);
    // ARCH-08: the summary waits for the cloud — one handle per member, counted when its save answers (RULE 1).
    let skipped = 0;
    // Same rule addMember applies per member (joiningReceipts) — collected for ONE summary instead of a toast per row.
    const plans: JoiningReceiptPlan[] = [];
    const planOpts = { financialYear: society.financialYear, today: todayStr(), bankAccountId: defaultBankAccountId(accounts) || null };
    // Member-audit M1 (D6): a member number already in the society OR earlier in this same file is skipped —
    // `members` is a snapshot from before the loop, so in-file repeats used to slip through as two members.
    const seen = new Set(members.map(m => m.memberId.trim().toLowerCase()));
    let repeatedInFile = 0;
    const tally = createBulkTally(({ saved: imported, failed }) => finishMemberImport(imported, failed));
    for (const row of validRows) {
      const mid = row.data.member_id.trim();
      const key = mid.toLowerCase();
      if (seen.has(key)) {
        if (members.some(m => m.memberId.trim().toLowerCase() === key)) skipped++; else repeatedInFile++;
        continue;
      }
      seen.add(key);
      const memberData: Omit<Member, 'id'> = {
        memberId: mid,
        name: row.data.name.trim(),
        fatherName: row.data.father_name?.trim() || '',
        address: row.data.address?.trim() || '',
        phone: row.data.phone?.trim() || '',
        shareCapital: parseImportNumber(row.data.share_capital) || 0,
        admissionFee: parseImportNumber(row.data.admission_fee) || 0,
        memberType: ((['nominal', 'associate'] as string[]).includes(row.data.member_type?.toLowerCase()) ? row.data.member_type.toLowerCase() : 'member') as Member['memberType'],
        joinDate: row.data.join_date?.trim() || todayStr(),
        status: (row.data.status?.toLowerCase() === 'inactive' ? 'inactive' : 'active') as Member['status'],
        shareCount: parseImportNumber(row.data.share_count) || undefined,
        shareFaceValue: parseImportNumber(row.data.share_face_value) || undefined,
        nomineeName: row.data.nominee_name?.trim() || undefined,
        nomineeRelation: row.data.nominee_relation?.trim() || undefined,
        nomineePhone: row.data.nominee_phone?.trim() || undefined,
        age: parseInt(row.data.age) || undefined,
        occupation: row.data.occupation?.trim() || undefined,
        caste: (['General', 'Backward Class', 'Schedule Caste', 'Schedule Tribe'].includes(row.data.caste?.trim()) ? row.data.caste.trim() : undefined) as Member['caste'],
        postOffice: row.data.post_office?.trim() || undefined,
        tehsil: row.data.tehsil?.trim() || undefined,
        district: row.data.district?.trim() || undefined,
        state: row.data.state?.trim() || undefined,
        pinCode: row.data.pin_code?.trim() || undefined,
        paymentMode: (['cash', 'cheque', 'online'].includes(row.data.payment_mode?.toLowerCase()) ? row.data.payment_mode.toLowerCase() : undefined) as Member['paymentMode'],
        nomineeFatherName: row.data.nominee_father_name?.trim() || undefined,
        nomineeAge: parseInt(row.data.nominee_age) || undefined,
        nomineeOccupation: row.data.nominee_occupation?.trim() || undefined,
        nomineeAddress: row.data.nominee_address?.trim() || undefined,
        nomineeShares: parseInt(row.data.nominee_shares) || undefined,
      };
      const h = tally.item();
      const plan = planJoiningReceipts(memberData, planOpts);
      const m = addMember(memberData, { quiet: true, onSaved: () => { plans.push(plan); h.ok(); }, onFailed: h.fail });
      if (!m?.id) h.fail();   // refused before any save (FY lock / offline) — counted, never "imported"
    }
    tally.close();
    function finishMemberImport(imported: number, failed: number) {
    setMemberImporting(false);
    setMemberPreview(null);
    const sum = summariseJoiningPlans(plans);
    // D4: one audit row for the whole import (addMember is quiet here, so no row per member).
    if (imported > 0 && user?.societyId) {
      logAudit({ entityType: 'member', entityId: 'bulk', action: 'create', reason: `Member import: ${imported} added, ${skipped} already existed, ${repeatedInFile} repeated in the file` },
        { societyId: user.societyId, actor: { name: user.name, email: user.email, role: user.role } });
    }
    const notes = [
      skipped > 0 ? (hi ? `${skipped} सदस्य पहले से थे (वही सदस्य संख्या) — छोड़े गए` : `${skipped} members already existed (same member number) — skipped`) : '',
      repeatedInFile > 0 ? (hi ? `${repeatedInFile} पंक्तियों में सदस्य संख्या फ़ाइल में दोबारा आई — पहली ही ली गई` : `${repeatedInFile} rows repeated a member number in the file — only the first was taken`) : '',
      failed > 0 ? (hi ? `${failed} सदस्य सेव नहीं हुए — फ़ाइल दोबारा import करें, जो सेव हो चुके वे अपने-आप छूट जाएँगे` : `${failed} members were not saved — import the file again; the ones already saved are skipped`) : '',
    ].filter(Boolean);
    toast({
      title: failed > 0
        ? (hi ? `${imported} सदस्य सेव हुए, ${failed} सेव नहीं हुए` : `${imported} members saved, ${failed} not saved`)
        : (hi ? `${imported} Members Import हुए` : `${imported} members imported`),
      description: notes.length ? notes.join(' · ') : L('सभी members क्लाउड में सेव हो गए', 'All members saved to the cloud'),
      ...(failed > 0 ? { variant: 'destructive' as const, duration: 12000 } : {}),
    });
    if (sum.historicalMembers > 0) {
      // Old members get no cash receipt — their share belongs in the opening balances (joiningReceipts).
      toast({
        title: hi ? `${sum.historicalMembers} पुराने सदस्य — नकद रसीद नहीं बनी` : `${sum.historicalMembers} earlier members — no cash receipt made`,
        description: hi
          ? `ये सदस्य इस वित्तीय वर्ष से पहले जुड़े थे। इनकी शेयर पूँजी ₹${sum.historicalShare}${sum.historicalAdmission ? ` (प्रवेश शुल्क ₹${sum.historicalAdmission})` : ''} opening balance में शामिल करें (शेयर पूँजी 1102)। (Joined before this FY — carry these amounts in the opening balances.)`
          : `These members joined before this financial year. Include their share capital ₹${sum.historicalShare}${sum.historicalAdmission ? ` (admission fee ₹${sum.historicalAdmission})` : ''} in the opening balances (Share Capital 1102).`,
        duration: 15000,
      });
    }
    }
  }

  // ── Opening Balances ──

  async function handleObFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseFileToRows(file);
      if (parsed.length < 3) {
        toast({ title: L('File खाली है', 'File is empty'), description: L('कम से कम 1 data row होनी चाहिए', 'There must be at least 1 data row'), variant: 'destructive' });
        return;
      }
      const headers = parsed[0].map(h => h.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z_]/g, ''));
      setObPreview(buildPreviewFromParsed(parsed, headers, (row, rowNum) => validateObRow(row, accounts, rowNum)));
    } catch { toast({ title: 'File parse error', description: L('Valid CSV या Excel file upload करें', 'Upload a valid CSV or Excel file'), variant: 'destructive' }); }
    e.target.value = '';
  }

  /**
   * T-04: opening balances now persist to Supabase via `updateAccount`, exactly as the
   * Opening Balances page does. They used to be written to a `sahayata_opening_balances`
   * localStorage key that NOTHING ever read — the import reported success and the data
   * was discarded. `updateAccount` carries the RULE 1 contract (optimistic update, roll
   * back + destructive toast on cloud failure) and the RULE 6 FY-lock guard.
   */
  function handleObImport() {
    if (!obPreview) return;

    // RULE 6 — check here too. `updateAccount` bails silently when the FY is locked,
    // which would let us report "N imported" while nothing was written.
    if (society.fyLocked) {
      toast({
        title: 'FY Locked',
        description: L('वित्तीय वर्ष audit-locked है — opening balances import नहीं हो सकते।', 'The financial year is audit-locked — opening balances cannot be imported.'),
        variant: 'destructive',
      });
      return;
    }

    const validRows = obPreview.filter(r => r.status === 'ok');
    if (validRows.length === 0) {
      toast({ title: L('Import नहीं हो सकता', 'Cannot import'), description: L('सभी rows में errors हैं।', 'Every row has errors.'), variant: 'destructive' });
      return;
    }

    setObImporting(true);
    const { entries, unmatched } = mapImportedOpenings(
      validRows.map(r => r.data as unknown as ImportedOpeningRow),
      accounts
    );

    // ARCH-08: the summary waits until every opening's cloud save has answered (RULE 1).
    const tally = createBulkTally(({ saved, failed }) => finishObImport(saved, failed));
    for (const entry of entries) {
      const h = tally.item();
      const started = updateAccount(entry.accountId, { openingBalance: entry.amount, openingBalanceType: entry.type }, { onSaved: h.ok, onFailed: h.fail });
      if (!started) h.fail();
    }
    tally.close();
    function finishObImport(saved: number, failed: number) {
    setObImporting(false);
    setObPreview(null);

    // Never silently drop a row (P7). Validation already blocks unknown accounts, so
    // `unmatched` here means the chart changed between preview and commit.
    if (unmatched.length > 0) {
      toast({
        title: hi ? `${unmatched.length} rows skip हुईं` : `${unmatched.length} rows skipped`,
        description: hi
          ? `ये accounts अब नहीं मिले: ${unmatched.slice(0, 3).join(', ')}${unmatched.length > 3 ? '…' : ''}. दोबारा preview करें।`
          : `These accounts were not found any more: ${unmatched.slice(0, 3).join(', ')}${unmatched.length > 3 ? '…' : ''}. Preview again.`,
        variant: 'destructive',
        duration: 12000,
      });
    }
    toast(failed > 0
      ? {
        title: hi ? `${saved} Opening Balances सेव हुए, ${failed} सेव नहीं हुए` : `${saved} opening balances saved, ${failed} not saved`,
        description: L('जो सेव नहीं हुए वे पुराने मान पर लौट गए — फ़ाइल दोबारा import करें।', 'The unsaved ones went back to their old value — import the file again.'),
        variant: 'destructive' as const, duration: 12000,
      }
      : {
        title: hi ? `${saved} Opening Balances Set हुए` : `${saved} opening balances set`,
        description: L('सभी क्लाउड में सेव हो गए। Opening Balances page से verify करें।', 'All saved to the cloud. Verify on the Opening Balances page.'),
      });
    }
  }

  // ── Vouchers (bulk) ──

  async function handleVoucherFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseFileToRows(file);
      if (parsed.length < 3) {
        toast({ title: L('File खाली है', 'File is empty'), description: L('कम से कम 1 data row होनी चाहिए', 'There must be at least 1 data row'), variant: 'destructive' });
        return;
      }
      const headers = parsed[0].map(h => h.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z_]/g, ''));
      const fyStart = fyStartIso;
      const fyEnd = `20${society.financialYear.split('-')[1]}-03-31`;
      setVoucherPreview(buildPreviewFromParsed(parsed, headers, (row, rowNum) => validateVoucherRow(row, accounts, fyStart, fyEnd, rowNum)));
    } catch { toast({ title: 'File parse error', description: L('Valid CSV या Excel file upload करें', 'Upload a valid CSV or Excel file'), variant: 'destructive' }); }
    e.target.value = '';
  }

  function handleVoucherImport() {
    if (!voucherPreview) return;
    if (society.fyLocked) {
      toast({ title: 'FY Locked', description: L('वित्त वर्ष audit-locked है — नई entries नहीं जोड़ी जा सकतीं।', 'The financial year is audit-locked — new entries cannot be added.'), variant: 'destructive' });
      return;
    }
    const validRows = voucherPreview.filter(r => r.status === 'ok');
    if (validRows.length === 0) {
      toast({ title: L('Import नहीं हो सकता', 'Cannot import'), description: L('सभी rows में errors हैं। पहले file fix करें।', 'Every row has errors. Fix the file first.'), variant: 'destructive' });
      return;
    }
    setVoucherImporting(true);
    // Idempotency: skip rows whose `reference` was already bulk-imported (re-uploading
    // the same file won't double-post). `seen` also dedupes repeats WITHIN this file.
    const seen = new Set(vouchers.filter(v => v.refType === 'bulk-import' && v.refId).map(v => v.refId!));
    // ARCH-08: "N imported" only once every voucher's cloud save has answered (RULE 1). Rows refused before a save
    // (no matching ledger, FY lock, imbalance) count as failed straight away.
    let skipped = 0;
    const tally = createBulkTally(({ saved, failed }) => finishVoucherImport(saved, failed));
    for (const row of validRows) {
      const ref = (row.data.reference || '').trim();
      const hasRef = ref !== '' && !ref.startsWith('(');
      if (hasRef && seen.has(ref)) { skipped++; continue; }
      // Same rule as the preview (lib/importAccountMatch): a code, or a name exactly one ledger carries — never
      // "the first ledger with that name" (a rent PAYMENT used to land on the Rent INCOME head).
      const drM = matchImportAccount(row.data.debit_account, accounts);
      const crM = matchImportAccount(row.data.credit_account, accounts);
      const dr = drM.status === 'ok' ? drM.account : undefined;
      const cr = crM.status === 'ok' ? crM.account : undefined;
      if (!dr || !cr) { tally.item().fail(); continue; }
      const h = tally.item();
      const v = addVoucher({
        type: row.data.type.toLowerCase() as VoucherType,
        date: row.data.date.trim(),
        debitAccountId: dr.id,
        creditAccountId: cr.id,
        amount: parseImportNumber(row.data.amount) || 0,
        narration: (row.data.narration || '').trim(),
        createdBy: user?.name || 'Bulk Import',
        ...(hasRef ? { refType: 'bulk-import', refId: ref } : {}),
      }, { onSaved: h.ok, onFailed: h.fail });
      if (!v.id) { h.fail(); continue; } // FY-lock / imbalance guard returned a dummy
      if (hasRef) seen.add(ref);
    }
    tally.close();
    function finishVoucherImport(imported: number, failed: number) {
    setVoucherImporting(false);
    setVoucherPreview(null);
    const parts = [];
    if (skipped) parts.push(hi ? `${skipped} पहले से import थे (skip)` : `${skipped} already imported (skipped)`);
    if (failed) parts.push(hi ? `${failed} fail हुए` : `${failed} failed`);
    toast({
      title: hi ? `${imported} वाउचर Import हुए` : `${imported} vouchers imported`,
      description: parts.length ? parts.join(' · ') : L('सभी वाउचर क्लाउड में सेव हो गए। Vouchers / Day Book से verify करें।', 'All vouchers saved to the cloud. Verify from Vouchers / Day Book.'),
      ...(failed > 0 ? { variant: 'destructive' as const, duration: 12000 } : {}),
    });
    }
  }

  // ── Opening checks shown under a preview, BEFORE import (2026-10-11) ──
  const OpeningWarnCard: React.FC<{ w: OpeningWarnings; dropped?: string[] }> = ({ w, dropped = [] }) => {
    if (!w.wrongSide.length && !w.plHeads.length && !dropped.length) return null;
    const list = (xs: string[]) => xs.slice(0, 6).join(', ') + (xs.length > 6 ? ` … (+${xs.length - 6})` : '');
    return (
      <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-xs space-y-1.5">
        {w.wrongSide.length > 0 && (hi
            ? <p><b>⚠️ {w.wrongSide.length} rows की opening उलटी तरफ़ है</b> (देनदारी/पूँजी Dr में या संपत्ति Cr में, कुल ₹{w.wrongSide.reduce((t, r) => t + r.amount, 0).toLocaleString('hi-IN')}) — ज़्यादातर यह file में Dr/Cr की गलती होती है: {list(w.wrongSide.map(r => r.name))}</p>
            : <p><b>⚠️ {w.wrongSide.length} rows have the opening on the wrong side</b> (liability/capital as Dr or asset as Cr, total ₹{w.wrongSide.reduce((t, r) => t + r.amount, 0).toLocaleString('en-IN')}) — usually a Dr/Cr mistake in the file: {list(w.wrongSide.map(r => r.name))}</p>
        )}
        {w.plHeads.length > 0 && (hi
            ? <p><b>ℹ️ {w.plHeads.length} आय/व्यय खातों पर opening है</b> — यह तभी सही है जब समिति बीच साल से शुरू कर रही हो: {list(w.plHeads.map(r => r.name))}</p>
            : <p><b>ℹ️ {w.plHeads.length} income/expense accounts have an opening</b> — this is right only if the society starts mid-year: {list(w.plHeads.map(r => r.name))}</p>
        )}
        {dropped.length > 0 && (hi
            ? <p><b>⚠️ {dropped.length} खाते पहले से मौजूद हैं — इनकी opening नहीं लगेगी</b> (खाता skip होगा): {list(dropped)}। इन्हें "Opening Balances" import से भरें।</p>
            : <p><b>⚠️ {dropped.length} accounts already exist — their opening will not be applied</b> (the account is skipped): {list(dropped)}. Fill these via the "Opening Balances" import.</p>
        )}
      </div>
    );
  };
  const accountOpeningCheck = accountPreview ? accountImportOpeningCheck(accountPreview.filter(r => r.status === 'ok').map(r => r.data), accounts) : null;
  const obOpeningCheck = obPreview ? (() => {
    const { entries } = mapImportedOpenings(obPreview.filter(r => r.status === 'ok').map(r => r.data as unknown as ImportedOpeningRow), accounts);
    return openingWarnings(entries, accounts);
  })() : null;

  // ── Preview Table Component ──

  const PreviewTable: React.FC<{
    preview: PreviewRow[];
    columns: string[];
    labels: Record<string, string>;
  }> = ({ preview, columns, labels }) => {
    const okCount = preview.filter(r => r.status === 'ok').length;
    const errCount = preview.filter(r => r.status === 'error').length;

    return (
      <div className="space-y-3">
        {/* Summary bar */}
        <div className="flex gap-3 flex-wrap">
          <Badge variant="outline" className="gap-1 text-green-700 border-green-300 bg-green-50">
            <CheckCircle2 className="h-3 w-3" /> {okCount} {L('rows तैयार', 'rows ready')}
          </Badge>
          {errCount > 0 && (
            <Badge variant="outline" className="gap-1 text-red-700 border-red-300 bg-red-50">
              <XCircle className="h-3 w-3" /> {errCount} {L('rows में error', 'rows with errors')}
            </Badge>
          )}
          {errCount > 0 && (
            <p className="text-xs text-muted-foreground self-center">
              {L('Error वाली rows skip होंगी। CSV fix करके दोबारा upload करें।', 'Rows with errors will be skipped. Fix the CSV and upload again.')}
            </p>
          )}
        </div>

        {/* Errors list */}
        {errCount > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-1 max-h-40 overflow-y-auto">
            {preview.filter(r => r.status === 'error').flatMap(r => r.errors).map((err, i) => (
              <p key={i} className="text-xs text-red-700 flex gap-1">
                <XCircle className="h-3 w-3 mt-0.5 flex-shrink-0" />
                {err.message}
              </p>
            ))}
          </div>
        )}

        {/* Data table */}
        <div className="overflow-x-auto border rounded-lg">
          <table className="text-xs w-full">
            <thead className="bg-muted">
              <tr>
                <th className="p-2 text-left font-medium w-8">#</th>
                <th className="p-2 text-left font-medium w-16">Status</th>
                {columns.map(c => (
                  <th key={c} className="p-2 text-left font-medium">{labels[c] || c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.map(row => (
                <tr
                  key={row.rowNum}
                  className={row.status === 'error' ? 'bg-red-50' : 'bg-white hover:bg-gray-50'}
                >
                  <td className="p-2 text-muted-foreground">{row.rowNum}</td>
                  <td className="p-2">
                    {row.status === 'ok'
                      ? <CheckCircle2 className="h-4 w-4 text-green-600" />
                      : <XCircle className="h-4 w-4 text-red-500" />}
                  </td>
                  {columns.map(c => (
                    <td key={c} className="p-2 max-w-[180px] truncate" title={row.data[c]}>
                      {row.data[c] || <span className="text-muted-foreground italic">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  // ── Step indicator ──
  const StepBadge: React.FC<{ n: number; label: string }> = ({ n, label }) => (
    <div className="flex items-center gap-2 text-sm">
      <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs font-bold flex-shrink-0">{n}</span>
      <span>{label}</span>
    </div>
  );

  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Upload className="h-6 w-6 text-primary" />
          Universal Importer
        </h1>
        <p className="text-muted-foreground mt-1">
          {L('दूसरे software से data import करें — CSV या Excel (.xlsx) template, preview और Hindi error messages के साथ', 'Import data from other software — CSV or Excel (.xlsx) templates, with a preview and clear error messages')}
        </p>
      </div>

      {/* How it works */}
      <Card className="bg-blue-50 border-blue-200">
        <CardContent className="pt-4 pb-3">
          <p className="text-sm font-semibold text-blue-800 mb-3 flex items-center gap-1">
            <Info className="h-4 w-4" /> {L('कैसे काम करता है?', 'How does it work?')}
          </p>
          <div className="flex flex-wrap gap-4">
            <StepBadge n={1} label={L('Template Download करें', 'Download the template')} />
            <ArrowRight className="h-4 w-4 text-blue-400 self-center hidden sm:block" />
            <StepBadge n={2} label={L('Data भरें / पुराने software से export करके columns match करें', 'Fill in the data / export from the old software and match the columns')} />
            <ArrowRight className="h-4 w-4 text-blue-400 self-center hidden sm:block" />
            <StepBadge n={3} label={L('CSV या Excel Upload करें — Preview देखें — Confirm करके Import करें', 'Upload the CSV or Excel — check the preview — confirm to import')} />
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="accounts">
        <TabsList className="grid grid-cols-4 w-full max-w-2xl">
          <TabsTrigger value="accounts" className="gap-1">
            <BookOpen className="h-4 w-4" /> Accounts
          </TabsTrigger>
          <TabsTrigger value="members" className="gap-1">
            <Users className="h-4 w-4" /> Members
          </TabsTrigger>
          <TabsTrigger value="opening" className="gap-1">
            <FileSpreadsheet className="h-4 w-4" /> Opening Bal.
          </TabsTrigger>
          <TabsTrigger value="vouchers" className="gap-1">
            <FileText className="h-4 w-4" /> Vouchers
          </TabsTrigger>
        </TabsList>

        {/* ── Tab 1: Accounts Master ── */}
        <TabsContent value="accounts" className="space-y-4 mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Accounts Master Import</CardTitle>
              <CardDescription>
                {L('Chart of Accounts / Ledger Heads — नए accounts bulk में add करें।', 'Chart of Accounts / Ledger Heads — add new accounts in bulk.')}{' '}
                {L('System accounts (Cash, Bank, Share Capital आदि) पहले से exist करते हैं।', 'System accounts (Cash, Bank, Share Capital etc.) already exist.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Step 1 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">1</span>
                  {L('Template Download करें', 'Download the template')}
                </p>
                <p className="text-xs text-muted-foreground ml-7">
                  {L('नीचे दिए template में example rows और Hindi hints पहले से भरे हैं।', 'The template below already has example rows and Hindi hints.')}{' '}
                  {L('Example rows delete करके अपना data भरें।', 'Delete the example rows and fill in your data.')}
                </p>
                <div className="ml-7 flex gap-2 flex-wrap">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => downloadExcelTemplate('accounts_template.xlsx', accountsTemplate())}
                  >
                    <Download className="h-4 w-4" />
                    {L('Excel (.xlsx) Download करें', 'Download Excel (.xlsx)')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 text-muted-foreground"
                    onClick={() => downloadTemplate('accounts_template.csv', accountsTemplate())}
                  >
                    <Download className="h-4 w-4" />
                    {L('CSV Download करें', 'Download CSV')}
                  </Button>
                </div>
              </div>

              {/* Template format info */}
              <div className="ml-7 bg-muted rounded-lg p-3 text-xs space-y-1">
                <p className="font-medium mb-1">Template Columns:</p>
                <p><span className="font-medium text-primary">account_name</span> — {L('Account का नाम (जैसे: Cash in Hand, Bank - SBI)', 'Account name (e.g. Cash in Hand, Bank - SBI)')}</p>
                <p><span className="font-medium text-primary">account_type</span> — <span className="text-green-700">Asset</span> / <span className="text-orange-600">Liability</span> / <span className="text-purple-600">Equity</span> / <span className="text-blue-600">Income</span> / <span className="text-red-600">Expense</span></p>
                <p><span className="font-medium text-primary">opening_balance</span> — {L('शुरुआती राशि (सिर्फ numbers, जैसे: 50000)', 'Opening amount (numbers only, e.g. 50000)')}</p>
                <p><span className="font-medium text-primary">balance_type</span> — <span className="text-green-700">Debit</span> (Asset/Expense) / <span className="text-orange-600">Credit</span> (Liability/Income)</p>
                <p><span className="font-medium text-primary">parent_group</span> — {L('(वैकल्पिक) किस समूह के नीचे खाता जाए — समूह का नाम या कोड (जैसे: Bank Accounts, 2300, Admin Expenses)। खाली छोड़ें तो प्रकार का सामान्य समूह लगेगा। समूह खाते के प्रकार का ही होना चाहिए।', '(optional) The group the account goes under — group name or code (e.g. Bank Accounts, 2300, Admin Expenses). Left blank, the usual group for the type is used. The group must be of the same type as the account.')}</p>
                {hi
                  ? <p className="pl-4 text-amber-800">⚠️ बैंक खाता हमेशा <b>Bank Accounts</b> समूह में डालें — किसी और समूह (जैसे Current Assets) में डालने पर वह Bank Book, बैंक-चुनाव और Bank Reconciliation में नहीं दिखेगा। बैंक/संस्था से लिया ऋण <b>2300</b> (Loans / Borrowings) में डालें।</p>
                  : <p className="pl-4 text-amber-800">⚠️ Always put a bank account under the <b>Bank Accounts</b> group — under any other group (e.g. Current Assets) it will not show in the Bank Book, the bank picker or Bank Reconciliation. Put a loan taken from a bank/institution under <b>2300</b> (Loans / Borrowings).</p>}
              </div>

              {/* Step 2 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">2</span>
                  {L('CSV Upload करें', 'Upload CSV')}
                </p>
                <div className="ml-7">
                  <input
                    ref={accountFileRef}
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={handleAccountFile}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => accountFileRef.current?.click()}
                  >
                    <Upload className="h-4 w-4" />
                    {L('CSV / Excel File चुनें', 'Choose a CSV / Excel file')}
                  </Button>
                </div>
              </div>

              {/* Step 3: Preview */}
              {accountPreview && (
                <div className="space-y-3">
                  <p className="text-sm font-medium flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">3</span>
                    {L('Preview — confirm करके Import करें', 'Preview — confirm to import')}
                  </p>
                  <div className="ml-7 space-y-3">
                    <PreviewTable
                      preview={accountPreview}
                      columns={['account_name', 'account_type', 'opening_balance', 'balance_type', 'parent_group']}
                      labels={{
                        account_name: 'Account Name',
                        account_type: 'Type',
                        opening_balance: 'Opening Bal.',
                        balance_type: 'Dr/Cr',
                        parent_group: L('समूह (Group)', 'Group'),
                      }}
                    />
                    {accountOpeningCheck && <OpeningWarnCard w={accountOpeningCheck.warnings} dropped={accountOpeningCheck.dropped} />}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="gap-2"
                        disabled={accountImporting || accountPreview.filter(r => r.status === 'ok').length === 0}
                        onClick={handleAccountImport}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {accountPreview.filter(r => r.status === 'ok').length} {L('Accounts Import करें', 'accounts — import')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAccountPreview(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Tab 2: Members Master ── */}
        <TabsContent value="members" className="space-y-4 mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Members Master Import</CardTitle>
              <CardDescription>
                {L('सदस्यों का data bulk में add करें। Same Member ID वाले records skip होंगे।', 'Add member data in bulk. Records with the same Member ID are skipped.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Step 1 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">1</span>
                  {L('Template Download करें', 'Download the template')}
                </p>
                <div className="ml-7 flex gap-2 flex-wrap">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => downloadExcelTemplate('members_template.xlsx', membersTemplate(fyStartIso))}
                  >
                    <Download className="h-4 w-4" />
                    {L('Excel (.xlsx) Download करें', 'Download Excel (.xlsx)')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 text-muted-foreground"
                    onClick={() => downloadTemplate('members_template.csv', membersTemplate(fyStartIso))}
                  >
                    <Download className="h-4 w-4" />
                    {L('CSV Download करें', 'Download CSV')}
                  </Button>
                </div>
              </div>

              {/* Template format info */}
              <div className="ml-7 bg-muted rounded-lg p-3 text-xs space-y-1">
                <p className="font-medium mb-1">Required Columns:</p>
                <p><span className="font-medium text-primary">member_id</span> — {L('Unique सदस्य क्रमांक (जैसे: M001, M002)', 'Unique member number (e.g. M001, M002)')}</p>
                <p><span className="font-medium text-primary">name</span> — {L('सदस्य का पूरा नाम', 'Full name of the member')}</p>
                <p><span className="font-medium text-primary">father_name</span> — {L('पिता/पति का नाम', 'Father/husband name')}</p>
                <p><span className="font-medium text-primary">member_type</span> — <span className="text-green-700">member</span> / <span className="text-orange-600">nominal</span></p>
                <p><span className="font-medium text-primary">join_date</span> — {L('ज़रूरी, Format: YYYY-MM-DD (जैसे: 2022-04-01)।', 'Required, format: YYYY-MM-DD (e.g. 2022-04-01).')} <b>{L('इसी से तय होता है कि सदस्य पुराना है या नया:', 'This decides whether the member is earlier or new:')}</b></p>
                {hi
                  ? <p className="pl-4">• वित्त वर्ष {society.financialYear} शुरू होने ({fyStartIso}) से <b>पहले</b> की तारीख़ = <b>पुराना सदस्य</b> — कोई रसीद नहीं बनती; उसकी शेयर पूँजी / प्रवेश शुल्क opening balance (शेयर पूँजी 1102) में डालें।</p>
                  : <p className="pl-4">• A date <b>before</b> FY {society.financialYear} starts ({fyStartIso}) = <b>earlier member</b> — no receipt is made; put their share capital / admission fee in the opening balance (Share Capital 1102).</p>}
                {hi
                  ? <p className="pl-4">• इसी वित्त वर्ष की तारीख़ = <b>नया सदस्य</b> — शेयर पूँजी व प्रवेश शुल्क की रसीद बनती है (payment_mode cash → नकद, cheque/online → बैंक)।</p>
                  : <p className="pl-4">• A date in this financial year = <b>new member</b> — a receipt is made for share capital and admission fee (payment_mode cash → cash, cheque/online → bank).</p>}
                <p className="pl-4 text-muted-foreground">{L('Template में M001, M002 पुराने और M003 नए सदस्य का उदाहरण है। Preview में हर row पर "पुराना / नया" दिखेगा।', 'The template has M001, M002 as earlier and M003 as a new member. The preview shows "पुराना / नया" (earlier / new) on every row.')}</p>
                <p><span className="font-medium text-primary">status</span> — <span className="text-green-700">active</span> / <span className="text-orange-600">inactive</span></p>
                <p><span className="font-medium text-primary">share_capital</span> — {L('शेयर पूंजी (numbers only)', 'Share capital (numbers only)')}</p>
                <p className="text-muted-foreground mt-1">Optional — Personal: age, occupation, caste (General/Backward Class/Schedule Caste/Schedule Tribe)</p>
                <p className="text-muted-foreground">Optional — Address: address, post_office, tehsil, district, state, pin_code, phone</p>
                <p className="text-muted-foreground">Optional — Finance: admission_fee, payment_mode (cash/cheque/online), share_count, share_face_value</p>
                <p className="text-muted-foreground">Optional — Nominee: nominee_name, nominee_father_name, nominee_relation, nominee_age, nominee_occupation, nominee_address, nominee_shares, nominee_phone</p>
              </div>

              {/* Step 2 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">2</span>
                  {L('CSV Upload करें', 'Upload CSV')}
                </p>
                <div className="ml-7">
                  <input
                    ref={memberFileRef}
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={handleMemberFile}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => memberFileRef.current?.click()}
                  >
                    <Upload className="h-4 w-4" />
                    {L('CSV / Excel File चुनें', 'Choose a CSV / Excel file')}
                  </Button>
                </div>
              </div>

              {/* Step 3: Preview */}
              {memberPreview && (
                <div className="space-y-3">
                  <p className="text-sm font-medium flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">3</span>
                    {L('Preview — confirm करके Import करें', 'Preview — confirm to import')}
                  </p>
                  <div className="ml-7 space-y-3">
                    <PreviewTable
                      preview={memberPreview}
                      columns={['member_id', 'name', 'father_name', 'join_date', 'join_kind', 'member_type', 'share_capital']}
                      labels={{
                        member_id: 'Member ID',
                        name: L('नाम', 'Name'),
                        father_name: L('पिता का नाम', 'Father name'),
                        age: L('आयु', 'Age'),
                        caste: L('वर्ग', 'Category'),
                        district: L('जिला', 'District'),
                        member_type: 'Type',
                        share_capital: 'Share Capital',
                        join_date: L('जुड़ने की तिथि', 'Join date'),
                        join_kind: L('पुराना / नया', 'Earlier / new'),
                      }}
                    />
                    {(() => {
                      const ok = memberPreview.filter(r => r.status === 'ok');
                      const old = ok.filter(r => (r.data.join_kind || '').startsWith('पुराना')).length;
                      return ok.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          {hi
                            ? <>{old} पुराने सदस्य (रसीद नहीं — शेयर opening balance में डालें) · {ok.length - old} नए सदस्य (रसीद बनेगी)</>
                            : <>{old} earlier members (no receipt — put the share in the opening balance) · {ok.length - old} new members (a receipt will be made)</>}
                        </p>
                      );
                    })()}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="gap-2"
                        disabled={memberImporting || memberPreview.filter(r => r.status === 'ok').length === 0}
                        onClick={handleMemberImport}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {memberPreview.filter(r => r.status === 'ok').length} {L('Members Import करें', 'members — import')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setMemberPreview(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Tab 3: Opening Balances ── */}
        <TabsContent value="opening" className="space-y-4 mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Opening Balances Import</CardTitle>
              <CardDescription>
                {L('पिछले साल का closing balance / शुरुआती शेष set करें।', 'Set last year\'s closing balance / opening balance.')}{' '}
                {L('Account का नाम बिल्कुल वैसा होना चाहिए जैसा system में Ledger Heads में है।', 'The account name must match exactly how it is in Ledger Heads.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">

              {/* Warning */}
              <div className="flex gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="text-xs text-amber-800 space-y-1">
                  <p className="font-medium">Important:</p>
                  {hi
                    ? <p>Opening Balance import करने से पहले सुनिश्चित करें कि सभी accounts <strong>Ledger Heads</strong> में बन चुके हैं।</p>
                    : <p>Before importing opening balances, make sure every account already exists in <strong>Ledger Heads</strong>.</p>}
                  <p>{L('अगर account_name exactly match नहीं करेगा तो row skip होगी।', 'If account_name does not match exactly, the row is skipped.')}</p>
                  <p>{L('Same account की existing opening balance overwrite होगी।', 'The existing opening balance of the same account is overwritten.')}</p>
                </div>
              </div>

              {/* Step 1 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">1</span>
                  {L('Template Download करें', 'Download the template')}
                </p>
                <div className="ml-7 flex gap-2 flex-wrap">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => downloadExcelTemplate('opening_balances_template.xlsx', openingBalancesTemplate())}
                  >
                    <Download className="h-4 w-4" />
                    {L('Excel (.xlsx) Download करें', 'Download Excel (.xlsx)')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 text-muted-foreground"
                    onClick={() => downloadTemplate('opening_balances_template.csv', openingBalancesTemplate())}
                  >
                    <Download className="h-4 w-4" />
                    {L('CSV Download करें', 'Download CSV')}
                  </Button>
                </div>
              </div>

              {/* Template format info */}
              <div className="ml-7 bg-muted rounded-lg p-3 text-xs space-y-1">
                <p className="font-medium mb-1">Template Columns:</p>
                <p><span className="font-medium text-primary">account_name</span> — {L('System में exact नाम (जैसे: Cash in Hand, Share Capital)', 'Exact name in the system (e.g. Cash in Hand, Share Capital)')}</p>
                <p><span className="font-medium text-primary">opening_balance</span> — {L('राशि (numbers only, जैसे: 50000)', 'Amount (numbers only, e.g. 50000)')}</p>
                <p><span className="font-medium text-primary">balance_type</span> — <span className="text-green-700">Debit</span> / <span className="text-orange-600">Credit</span></p>
                <p className="text-muted-foreground mt-1">{L('Tip: Ledger Heads page से account names copy करें ताकि exact match हो।', 'Tip: copy account names from the Ledger Heads page so they match exactly.')}</p>
              </div>

              {/* Step 2 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">2</span>
                  {L('CSV Upload करें', 'Upload CSV')}
                </p>
                <div className="ml-7">
                  <input
                    ref={obFileRef}
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    className="hidden"
                    onChange={handleObFile}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => obFileRef.current?.click()}
                  >
                    <Upload className="h-4 w-4" />
                    {L('CSV / Excel File चुनें', 'Choose a CSV / Excel file')}
                  </Button>
                </div>
              </div>

              {/* Step 3: Preview */}
              {obPreview && (
                <div className="space-y-3">
                  <p className="text-sm font-medium flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">3</span>
                    {L('Preview — confirm करके Import करें', 'Preview — confirm to import')}
                  </p>
                  <div className="ml-7 space-y-3">
                    <PreviewTable
                      preview={obPreview}
                      columns={['account_name', 'opening_balance', 'balance_type']}
                      labels={{
                        account_name: 'Account Name',
                        opening_balance: 'Opening Balance',
                        balance_type: 'Dr/Cr',
                      }}
                    />
                    {obOpeningCheck && <OpeningWarnCard w={obOpeningCheck} />}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="gap-2"
                        disabled={obImporting || obPreview.filter(r => r.status === 'ok').length === 0}
                        onClick={handleObImport}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {obPreview.filter(r => r.status === 'ok').length} {L('Opening Balances Set करें', 'opening balances — set')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setObPreview(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Tab 4: Vouchers (bulk transactions) ── */}
        <TabsContent value="vouchers" className="space-y-4 mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Bulk Voucher Import</CardTitle>
              <CardDescription>
                {L('एक ही तरह के बहुत सारे वाउचर एक साथ डालें — जैसे MSP खरीद के हज़ारों वाउचर।', 'Enter many vouchers of one kind together — e.g. thousands of MSP purchase vouchers.')}{' '}
                {L('हर पंक्ति = एक वाउचर (एक Debit, एक Credit). Accounts पहले से बने होने चाहिए।', 'Each row = one voucher (one Debit, one Credit). The accounts must already exist.')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Step 1 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">1</span>
                  {L('Template Download करें', 'Download the template')}
                </p>
                <div className="ml-7 flex gap-2 flex-wrap">
                  <Button variant="outline" size="sm" className="gap-2"
                    onClick={() => downloadExcelTemplate('vouchers_template.xlsx', vouchersTemplate(fyStartIso))}>
                    <Download className="h-4 w-4" /> {L('Excel (.xlsx) Download करें', 'Download Excel (.xlsx)')}
                  </Button>
                  <Button variant="outline" size="sm" className="gap-2 text-muted-foreground"
                    onClick={() => downloadTemplate('vouchers_template.csv', vouchersTemplate(fyStartIso))}>
                    <Download className="h-4 w-4" /> {L('CSV Download करें', 'Download CSV')}
                  </Button>
                </div>
              </div>

              {/* Template format info */}
              <div className="ml-7 bg-muted rounded-lg p-3 text-xs space-y-1">
                <p className="font-medium mb-1">Template Columns:</p>
                <p><span className="font-medium text-primary">date</span> — YYYY-MM-DD {L('(चालू वित्त वर्ष के भीतर)', '(within the current financial year)')}</p>
                <p><span className="font-medium text-primary">type</span> — receipt / payment / journal / contra / sale / purchase</p>
                <p><span className="font-medium text-primary">debit_account</span> · <span className="font-medium text-primary">credit_account</span> — {L('System में मौजूद', 'The')} <strong>exact</strong> {L('नाम (Ledger Heads से लें)', 'name in the system (take it from Ledger Heads)')}</p>
                <p><span className="font-medium text-primary">amount</span> — {L('राशि (numbers only); हर वाउचर अपने-आप balanced (Dr = Cr)', 'Amount (numbers only); every voucher is balanced automatically (Dr = Cr)')}</p>
                <p><span className="font-medium text-primary">narration</span> — {L('विवरण (जैसे किसान का नाम)', 'Description (e.g. the farmer name)')} · <span className="font-medium text-primary">reference</span> — {L('बाहरी ref (गेट-पास नं)', 'External ref (gate-pass no.)')}</p>
                <p className="text-orange-700 mt-1">⚠️ {L('same', 'Uploading the same')} <strong>reference</strong> {L('दोबारा upload करने पर वह वाउचर skip होगा (duplicate नहीं बनेगा)।', 'again skips that voucher (no duplicate is made).')}</p>
              </div>

              {/* Step 2 */}
              <div className="space-y-2">
                <p className="text-sm font-medium flex items-center gap-2">
                  <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">2</span>
                  {L('CSV / Excel Upload करें', 'Upload CSV / Excel')}
                </p>
                <div className="ml-7">
                  <input ref={voucherFileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={handleVoucherFile} />
                  <Button variant="outline" size="sm" className="gap-2" onClick={() => voucherFileRef.current?.click()}>
                    <Upload className="h-4 w-4" /> {L('CSV / Excel File चुनें', 'Choose a CSV / Excel file')}
                  </Button>
                </div>
              </div>

              {/* Step 3: Preview */}
              {voucherPreview && (
                <div className="space-y-3">
                  <p className="text-sm font-medium flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs">3</span>
                    {L('Preview — confirm करके Import करें', 'Preview — confirm to import')}
                  </p>
                  <div className="ml-7 space-y-3">
                    <PreviewTable
                      preview={voucherPreview}
                      columns={['date', 'type', 'debit_account', 'credit_account', 'amount', 'narration', 'reference']}
                      labels={{
                        date: 'Date', type: 'Type', debit_account: 'Debit', credit_account: 'Credit',
                        amount: 'Amount', narration: 'Narration', reference: 'Ref',
                      }}
                    />
                    <div className="flex gap-2">
                      <Button size="sm" className="gap-2"
                        disabled={voucherImporting || voucherPreview.filter(r => r.status === 'ok').length === 0}
                        onClick={handleVoucherImport}>
                        <CheckCircle2 className="h-4 w-4" />
                        {voucherImporting ? L('Import हो रहा है…', 'Importing…') : `${voucherPreview.filter(r => r.status === 'ok').length} ${L('वाउचर Import करें', 'vouchers — import')}`}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setVoucherPreview(null)}>Cancel</Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default UniversalImporter;
