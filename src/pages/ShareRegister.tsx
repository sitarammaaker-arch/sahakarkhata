import { shareRefundOutstanding } from '@/lib/shares/refundPayable';
import React, { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Link } from '@/components/LocalLink';
import { ListPager, usePaged, useDebounced } from '@/components/ListPager';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { getVoucherLines } from '@/lib/voucherUtils';
import { downloadCSV } from '@/lib/exportUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BookMarked, Download, Search, Edit, Users, History } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { generateShareRegisterPDF, generateShareCertificatePDF } from '@/lib/pdfLazy';
import type { Member } from '@/types';
import type { ShareOpType } from '@/lib/shareOps';
import { premiumCap as sharePremiumCap, premiumAllowed as isSharePremiumAllowed } from '@/lib/sharePremium';
import { memberStatusLabel } from '@/lib/memberLifecycle';
import { shareCapWarning, canHoldShares, previousMarch31, refundLimitWarning, nomineeCountWarning, nomineeCountAfterEdit, syncPrimaryNominee, memberEditLink } from '@/lib/members/shareRules';
import { shareHeldTwoYears, transferTwoYearWarning, REFUND_BASE_ACCOUNTS } from '@/lib/members/legal';
import { isHaryana } from '@/lib/members/admission';
import { useAuth } from '@/contexts/AuthContext';
import { historicalShareGap } from '@/lib/members/historicalShareGap';
import { societyFyStart } from '@/lib/fyPeriod';

const ShareRegister: React.FC = () => {
  const { language } = useLanguage();
  const { members, updateMember, refundShareCapital, approveShareRefund, payShareRefund, purchaseShareCapital, transferShareCapital, shareOperation, getMemberShareReconciliation, getMemberLedger, society, updateSociety, vouchers, getTrialBalance } = useData();
  const { toast } = useToast();
  // Member-audit M1 (D7): share actions post vouchers → `create`; register edits → `update`. The page used to show
  // every button to every role that could open it.
  const { can } = useAuth();
  const canPost = can('create');
  const canEdit = can('update');

  // Stage D: opened from a member's edit form as /share-register?q=<member no.>; debounced over long registers.
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get('q') || '');
  const q = useDebounced(search).toLowerCase();
  const [premiumCapInput, setPremiumCapInput] = useState(String(society.maxSharePremiumPercent ?? ''));   // ECR-16 MS-11
  const [editMember, setEditMember] = useState<Member | null>(null);
  const [form, setForm] = useState({ shareCertNo: '', shareCount: '', shareFaceValue: '', nomineeName: '', nomineeRelation: '', nomineePhone: '' });

  const hi = language === 'hi';
  const fmt = (n: number) => new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);

  const approvedMembers = useMemo(() => members.filter(m => !m.approvalStatus || m.approvalStatus === 'approved'), [members]);
  const filtered = useMemo(() => approvedMembers.filter(m =>
    m.name.toLowerCase().includes(q) ||
    m.memberId.toLowerCase().includes(q)
  ), [approvedMembers, q]);
  // Stage D: one page of rows at a time — the per-row ledger reconciliation runs for 50 rows, not all of them.
  const paged = usePaged(filtered, q);

  const totalShares = approvedMembers.reduce((s, m) => s + (m.shareCount || 0), 0);
  // M3: what the statutory share warnings need — total capital (s.6), and for r.18(3) the paid-up share capital
  // EXCLUDING Government contributions (stage C: 1102 individual + 1103 institutional; 1101 Government left out) on the
  // previous 31 March + the refunds since then. These are HARYANA sections — other states get no such warning.
  const shareRules: ShareRuleCtx = {
    haryana: isHaryana(society.state),
    totalCapital: approvedMembers.reduce((s, m) => s + (m.shareCapital || 0), 0),
    // s.22 per share, oldest first (stage C): the amount of this member's shares held two years on the transfer date.
    heldTwoYears: (memberId: string, date: string) => shareHeldTwoYears(getMemberLedger(memberId), date),
    refundCheck: (date: string, amount: number) => {
      const base = previousMarch31(date);
      const tb = getTrialBalance(base);
      const paidUp = REFUND_BASE_ACCOUNTS.reduce((sum, id) => { const row = tb.find(b => b.account.id === id); return sum + (row ? Math.max(0, -(row.netBalance || 0)) : 0); }, 0);
      const refunded = shareTxns.filter(t => t.type === 'refund' && t.date > base && t.date <= date).reduce((s, t) => s + t.amountOut, 0);
      return refundLimitWarning({ paidUpOnBaseDate: paidUp, refundedThisYear: refunded, thisRefund: amount, baseDate: base });
    },
  };
  const totalCapital = approvedMembers.reduce((s, m) => s + m.shareCapital, 0);
  const withNominee = approvedMembers.filter(m => m.nomineeName).length;

  // ── Share TRANSACTION register — every voucher touching Share Capital 1102,
  //    classified structurally (the 9999 suspense leg marks a member-to-member
  //    transfer): issue/purchase (Cr 1102), refund (Dr 1102), transfer in/out.
  const [txnMemberId, setTxnMemberId] = useState('all');
  type ShareTxnType = 'issue' | 'refund' | 'transfer-in' | 'transfer-out';
  const shareTxns = useMemo(() => {
    const rows: { id: string; date: string; voucherNo: string; memberId?: string; memberName: string; type: ShareTxnType; amountIn: number; amountOut: number; narration: string }[] = [];
    for (const v of vouchers) {
      if (v.isDeleted) continue;
      const lines = getVoucherLines(v);
      const cr = lines.filter(l => l.accountId === '1102' && l.type === 'Cr').reduce((s, l) => s + l.amount, 0);
      const dr = lines.filter(l => l.accountId === '1102' && l.type === 'Dr').reduce((s, l) => s + l.amount, 0);
      if (cr === 0 && dr === 0) continue;
      const viaSuspense = lines.some(l => l.accountId === '9999');
      const type: ShareTxnType = cr > 0 ? (viaSuspense ? 'transfer-in' : 'issue') : (viaSuspense ? 'transfer-out' : 'refund');
      const member = members.find(m => m.id === v.memberId);
      rows.push({
        id: v.id, date: v.date, voucherNo: v.voucherNo || '', memberId: v.memberId,
        memberName: member?.name || '—', type, amountIn: cr, amountOut: dr, narration: v.narration || '',
      });
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date) || a.voucherNo.localeCompare(b.voucherNo, undefined, { numeric: true }));
  }, [vouchers, members]);
  const filteredTxns = useMemo(
    () => txnMemberId === 'all' ? shareTxns : shareTxns.filter(t => t.memberId === txnMemberId),
    [shareTxns, txnMemberId],
  );
  const txnTotalIn = filteredTxns.reduce((s, t) => s + t.amountIn, 0);
  const txnTotalOut = filteredTxns.reduce((s, t) => s + t.amountOut, 0);

  const TXN_LABEL: Record<ShareTxnType, { hi: string; en: string; cls: string }> = {
    issue: { hi: 'निर्गम/खरीद', en: 'Issue/Purchase', cls: 'bg-green-100 text-green-800 border-green-200' },
    refund: { hi: 'वापसी', en: 'Refund', cls: 'bg-red-100 text-red-800 border-red-200' },
    'transfer-in': { hi: 'स्थानांतरण प्राप्त', en: 'Transfer In', cls: 'bg-blue-100 text-blue-800 border-blue-200' },
    'transfer-out': { hi: 'स्थानांतरण भेजा', en: 'Transfer Out', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  };

  const exportTxnCsv = () =>
    downloadCSV(
      ['Date', 'Voucher No', 'Member', 'Type', 'In (Cr)', 'Out (Dr)', 'Narration'],
      filteredTxns.map(t => [t.date, t.voucherNo, t.memberName, TXN_LABEL[t.type].en, t.amountIn, t.amountOut, t.narration]),
      'share-transactions',
    );

  const openEdit = (m: Member) => {
    setEditMember(m);
    setForm({
      shareCertNo: m.shareCertNo || '',
      shareCount: String(m.shareCount || ''),
      shareFaceValue: String(m.shareFaceValue || ''),
      nomineeName: m.nomineeName || '',
      nomineeRelation: m.nomineeRelation || '',
      nomineePhone: m.nomineePhone || '',
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMember) return;
    // Only non-financial fields are editable here. shareCount/shareFaceValue are
    // deliberately NOT written: changing the member's share scalar without a voucher
    // makes it drift from the ledger control (the "बेमेल" badge). Share quantity/value
    // changes must go through Add Shares / Transfer / Refund / Ops, which post vouchers.
    // Re-audit leftovers: nominees[]'s primary entry follows the flat fields; r.21 count warned (never blocking).
    const nominees = syncPrimaryNominee(editMember.nominees, { name: form.nomineeName, relation: form.nomineeRelation, phone: form.nomineePhone });
    const applied = updateMember(editMember.id, {
      shareCertNo: form.shareCertNo,
      nomineeName: form.nomineeName,
      nomineeRelation: form.nomineeRelation,
      nomineePhone: form.nomineePhone,
      ...(nominees ? { nominees } : {}),
    }, { onSaved: () => toast({ title: hi ? 'अपडेट किया गया' : 'Updated successfully' }) });
    if (!applied) return;
    const nomWarn = nomineeCountWarning(nomineeCountAfterEdit(editMember.nominees, form.nomineeName), editMember.shareCount);
    if (nomWarn) toast({ title: hi ? 'नामांकन जाँचें' : 'Check nomination', description: nomWarn, duration: 10000 });
    setEditMember(null);
  };

  // MEM-01: old members (joined before this FY) carry their share capital in the register by rule, with no receipt —
  // it belongs in the opening balance of 1102. Say so, with the amount, when the books at FY start do not hold it.
  const fyStartIso = societyFyStart(society);
  const shareGap = useMemo(() => {
    if (!fyStartIso) return null;
    const dayBefore = new Date(new Date(fyStartIso + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
    const row = getTrialBalance(dayBefore).find(b => b.account.id === '1102');
    return historicalShareGap(members, society.financialYear, row ? -(row.netBalance || 0) : 0);
  }, [members, society, fyStartIso, getTrialBalance]);

  return (
    <div className="space-y-6 animate-fade-in">
      {shareGap && shareGap.gap > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="historical-share-gap">
          <p className="font-semibold">
            {hi ? `पुराने सदस्यों की ₹${shareGap.gap.toLocaleString('en-IN')} शेयर पूँजी बही में नहीं है` : `₹${shareGap.gap.toLocaleString('en-IN')} of old members' share capital is not in the ledger`}
          </p>
          <p>
            {hi
              ? `इस वित्तीय वर्ष से पहले जुड़े ${shareGap.members} सदस्यों की शेयर पूँजी ₹${shareGap.registerAmount.toLocaleString('en-IN')} है, पर वर्ष की शुरुआत में शेयर पूँजी (1102) खाते में ₹${shareGap.ledgerAtFyStart.toLocaleString('en-IN')} ही है। नियम के अनुसार पुराने सदस्यों की रसीद नहीं बनती — यह राशि opening balance में भरनी होती है, नहीं तो लाभांश ग़लत आधार पर बनेगा।`
              : `${shareGap.members} members who joined before this financial year hold ₹${shareGap.registerAmount.toLocaleString('en-IN')} of share capital, but Share Capital (1102) holds only ₹${shareGap.ledgerAtFyStart.toLocaleString('en-IN')} at the start of the year. By rule old members get no receipt — this amount belongs in the opening balance, or the dividend is computed on the wrong base.`}
          </p>
          <Link to="/opening-balances" className="underline font-medium">{hi ? 'Opening Balances में 1102 भरें →' : 'Enter 1102 in Opening Balances →'}</Link>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <BookMarked className="h-7 w-7 text-primary" />
            {hi ? 'शेयर रजिस्टर' : 'Share Register'}
          </h1>
          <p className="text-muted-foreground">
            {hi ? 'सदस्यों का शेयर कैपिटल एवं नामांकन विवरण' : 'Member share capital & nominee details'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-2" onClick={() => generateShareRegisterPDF(approvedMembers, society)}>
            <Download className="h-4 w-4" />PDF
          </Button>
        </div>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className="bg-primary/10 border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल सदस्य' : 'Total Members'}</p>
            <p className="text-2xl font-bold text-primary">{approvedMembers.length}</p>
          </CardContent>
        </Card>
        <Card className="bg-success/10 border-success/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल शेयर कैपिटल' : 'Total Share Capital'}</p>
            <p className="text-xl font-bold text-success">{fmt(totalCapital)}</p>
          </CardContent>
        </Card>
        <Card className="bg-amber-50 border-amber-200 dark:bg-amber-900/20 dark:border-amber-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल शेयर' : 'Total Shares'}</p>
            <p className="text-2xl font-bold text-amber-700 dark:text-amber-300">{totalShares}</p>
          </CardContent>
        </Card>
        <Card className="bg-blue-50 border-blue-200 dark:bg-blue-900/20 dark:border-blue-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'नामांकित' : 'With Nominee'}</p>
            <p className="text-2xl font-bold text-blue-700 dark:text-blue-300">{withNominee}/{approvedMembers.length}</p>
          </CardContent>
        </Card>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder={hi ? 'सदस्य खोजें...' : 'Search members...'}
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* ECR-16 (MS-11): share-transfer premium cap policy */}
      <div className="flex items-center gap-2 flex-wrap rounded-md border bg-muted/30 px-3 py-2">
        <Label className="text-xs whitespace-nowrap">{hi ? 'अधिकतम ट्रांसफर प्रीमियम %' : 'Max transfer premium %'}</Label>
        <Input type="number" min="0" max="100" value={premiumCapInput} onChange={e => setPremiumCapInput(e.target.value)} className="h-8 w-24" placeholder="0" />
        <Button size="sm" variant="outline" className="h-8" disabled={!canEdit}
          onClick={() => updateSociety({ maxSharePremiumPercent: premiumCapInput === '' ? undefined : Number(premiumCapInput) }, {
            // The toast waits for the cloud (it said "saved" even when the save failed — member-area stage A).
            onSaved: () => toast({ title: hi ? 'प्रीमियम सीमा सहेजी' : 'Premium cap saved' }),
          })}>
          {hi ? 'सहेजें' : 'Save'}
        </Button>
        <span className="text-[11px] text-muted-foreground">{hi ? '0 या खाली = प्रीमियम की अनुमति नहीं (अंकित मूल्य पर ट्रांसफर)।' : '0 or empty = no premium allowed (transfers at face value).'}</span>
      </div>

      {/* Register Table */}
      <Card className="shadow-card">
        <CardHeader className="border-b text-center py-4">
          <CardTitle className="text-lg">{hi ? 'शेयर रजिस्टर' : 'Share Register'}</CardTitle>
          <p className="text-sm text-muted-foreground">{hi ? (society.nameHi || society.name) : society.name}</p>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">{hi ? 'सदस्य ID' : 'Member ID'}</TableHead>
                <TableHead>{hi ? 'नाम' : 'Name'}</TableHead>
                <TableHead>{hi ? 'पिता/पति' : 'Father/Husband'}</TableHead>
                <TableHead className="whitespace-nowrap">{hi ? 'प्रमाणपत्र सं.' : 'Cert. No.'}</TableHead>
                <TableHead className="text-right whitespace-nowrap">{hi ? 'शेयर संख्या' : 'Shares'}</TableHead>
                <TableHead className="text-right whitespace-nowrap">{hi ? 'मूल्य/शेयर' : 'Face Value'}</TableHead>
                <TableHead className="text-right whitespace-nowrap">{hi ? 'कुल कैपिटल' : 'Total Capital'}</TableHead>
                <TableHead>{hi ? 'नामांकित' : 'Nominee'}</TableHead>
                <TableHead>{hi ? 'संबंध' : 'Relation'}</TableHead>
                <TableHead>{hi ? 'स्थिति' : 'Status'}</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={11} className="text-center text-muted-foreground py-8">
                    <Users className="h-8 w-8 mx-auto mb-2 opacity-30" />
                    {hi ? 'कोई सदस्य नहीं मिला' : 'No members found'}
                  </TableCell>
                </TableRow>
              ) : (
                paged.rows.map((m, i) => (
                  <TableRow key={m.id} className="hover:bg-muted/30">
                    <TableCell className="font-mono text-sm">{m.memberId}</TableCell>
                    <TableCell className="font-medium">{m.name}</TableCell>
                    <TableCell className="text-muted-foreground">{m.fatherName || '-'}</TableCell>
                    <TableCell className="font-mono">{m.shareCertNo || <span className="text-muted-foreground/50">—</span>}</TableCell>
                    <TableCell className="text-right">{m.shareCount ?? <span className="text-muted-foreground/50">—</span>}</TableCell>
                    <TableCell className="text-right">{m.shareFaceValue ? fmt(m.shareFaceValue) : <span className="text-muted-foreground/50">—</span>}</TableCell>
                    <TableCell className="text-right font-semibold">
                      {fmt(m.shareCapital)}
                      {(() => {
                        const rec = getMemberShareReconciliation(m.id);
                        return rec && !rec.reconciled ? (
                          <Badge variant="destructive" className="ml-1 text-[10px] py-0" title={hi ? `बही: ${fmt(rec.controlBalance)} · अंतर ${fmt(rec.difference)}` : `Ledger: ${fmt(rec.controlBalance)} · diff ${fmt(rec.difference)}`}>
                            {hi ? 'बेमेल' : 'drift'}
                          </Badge>
                        ) : null;
                      })()}
                    </TableCell>
                    <TableCell>{m.nomineeName || <span className="text-muted-foreground/50">—</span>}</TableCell>
                    <TableCell className="text-muted-foreground">{m.nomineeRelation || <span className="text-muted-foreground/50">—</span>}</TableCell>
                    <TableCell>
                      <Badge variant={m.status === 'active' ? 'default' : 'secondary'}>
                        {memberStatusLabel(m.status, hi)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1 items-center">
                        {canPost && <>
                          {canHoldShares(m) && <ShareTxnButton member={m} hi={hi} kind="purchase" onSubmit={purchaseShareCapital} rules={shareRules} />}
                          {m.shareCapital > 0 && <ShareTxnButton member={m} hi={hi} kind="refund" onSubmit={refundShareCapital} rules={shareRules} />}
                          <ShareRefundPayableButtons member={m} hi={hi} outstanding={shareRefundOutstanding(vouchers, m.id)} onApprove={approveShareRefund} onPay={payShareRefund} rules={shareRules} />
                          {m.shareCapital > 0 && <TransferShareButton member={m} members={approvedMembers} hi={hi} maxPremiumPct={society.maxSharePremiumPercent ?? 0} onTransfer={transferShareCapital} rules={shareRules} />}
                          <ShareOpButton member={m} hi={hi} onSubmit={shareOperation} />
                        </>}
                        {m.shareCertNo && m.shareCertStatus !== 'cancelled' && (
                          <Button variant="ghost" size="icon" onClick={() => generateShareCertificatePDF(m, society)} title={hi ? 'शेयर प्रमाणपत्र (PDF)' : 'Share certificate (PDF)'} aria-label={hi ? 'शेयर प्रमाणपत्र' : 'Share certificate'}>
                            <Download className="h-4 w-4" />
                          </Button>
                        )}
                        {canEdit && <Button variant="ghost" size="icon" onClick={() => openEdit(m)} aria-label={hi ? 'संपादित करें' : 'Edit'}>
                          <Edit className="h-4 w-4" />
                        </Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <ListPager {...paged} hi={hi} />
        </CardContent>
      </Card>

      {/* ── Share Transaction Register — chronological issue/refund/transfer log ── */}
      <Card>
        <CardHeader className="py-3">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle className="text-base flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              {hi ? 'शेयर लेन-देन रजिस्टर' : 'Share Transaction Register'}
              <Badge variant="secondary">{filteredTxns.length}</Badge>
            </CardTitle>
            <div className="ml-auto flex items-center gap-2">
              <select value={txnMemberId} onChange={e => setTxnMemberId(e.target.value)}
                className="h-8 w-44 rounded-md border border-input bg-background px-2 text-xs">
                <option value="all">{hi ? '— सभी सदस्य —' : '— All members —'}</option>
                {approvedMembers.map(m => <option key={m.id} value={m.id}>{m.memberId} · {m.name}</option>)}
              </select>
              <Button variant="outline" size="sm" className="gap-1" onClick={exportTxnCsv} disabled={filteredTxns.length === 0}>
                <Download className="h-4 w-4" />CSV
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{hi ? 'तिथि' : 'Date'}</TableHead>
                <TableHead>{hi ? 'वाउचर नं.' : 'Voucher No.'}</TableHead>
                <TableHead>{hi ? 'सदस्य' : 'Member'}</TableHead>
                <TableHead>{hi ? 'प्रकार' : 'Type'}</TableHead>
                <TableHead className="text-right">{hi ? 'जमा (₹)' : 'In (₹)'}</TableHead>
                <TableHead className="text-right">{hi ? 'नामे (₹)' : 'Out (₹)'}</TableHead>
                <TableHead>{hi ? 'विवरण' : 'Narration'}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTxns.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                    {hi ? 'कोई शेयर लेन-देन नहीं (नए वाउचर यहाँ स्वतः दिखेंगे)' : 'No share transactions yet (new vouchers appear here automatically)'}
                  </TableCell>
                </TableRow>
              ) : (
                <>
                  {filteredTxns.map(t => (
                    <TableRow key={t.id}>
                      <TableCell className="text-sm whitespace-nowrap">{fmtDate(t.date)}</TableCell>
                      <TableCell className="font-mono text-xs">{t.voucherNo || '—'}</TableCell>
                      <TableCell className="text-sm">{t.memberName}</TableCell>
                      <TableCell><Badge variant="outline" className={`text-[10px] ${TXN_LABEL[t.type].cls}`}>{hi ? TXN_LABEL[t.type].hi : TXN_LABEL[t.type].en}</Badge></TableCell>
                      <TableCell className="text-right font-mono text-green-700">{t.amountIn > 0 ? fmt(t.amountIn) : ''}</TableCell>
                      <TableCell className="text-right font-mono text-red-600">{t.amountOut > 0 ? fmt(t.amountOut) : ''}</TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[220px] truncate">{t.narration}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/50 font-bold">
                    <TableCell colSpan={4}>{hi ? 'कुल' : 'Total'}</TableCell>
                    <TableCell className="text-right font-mono text-green-700">{fmt(txnTotalIn)}</TableCell>
                    <TableCell className="text-right font-mono text-red-600">{fmt(txnTotalOut)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{hi ? 'शुद्ध' : 'Net'}: {fmt(txnTotalIn - txnTotalOut)}</TableCell>
                  </TableRow>
                </>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Edit Dialog */}
      <Dialog open={!!editMember} onOpenChange={open => !open && setEditMember(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{hi ? 'शेयर विवरण संपादित करें' : 'Edit Share Details'} — {editMember?.name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label>{hi ? 'प्रमाणपत्र सं.' : 'Share Cert. No.'}</Label>
                <Input value={form.shareCertNo} onChange={e => setForm(f => ({ ...f, shareCertNo: e.target.value }))} placeholder="SC-001" />
              </div>
              <div className="space-y-1">
                <Label>{hi ? 'शेयर संख्या' : 'No. of Shares'}</Label>
                <Input type="number" min="0" value={form.shareCount} placeholder="10" disabled readOnly />
              </div>
              <div className="space-y-1">
                <Label>{hi ? 'मूल्य/शेयर (₹)' : 'Face Value (₹)'}</Label>
                <Input type="number" min="0" value={form.shareFaceValue} placeholder="100" disabled readOnly />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground -mt-2">
              {hi
                ? 'शेयर संख्या/मूल्य यहाँ से नहीं बदलते — नीचे "शेयर जोड़ें / वापसी / संचालन" से बदलें, ताकि बदलाव बही में दर्ज हो और शेष मेल खाता रहे।'
                : 'Share count/value can\'t be changed here — use Add Shares / Refund / Ops below so the change posts to the ledger and the balance stays reconciled.'}
            </p>
            <div className="border-t pt-3">
              <p className="text-sm font-semibold mb-3">{hi ? 'नामांकन विवरण' : 'Nominee Details'}</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{hi ? 'नामांकित का नाम' : 'Nominee Name'}</Label>
                  <Input value={form.nomineeName} onChange={e => setForm(f => ({ ...f, nomineeName: e.target.value }))} placeholder={hi ? 'पूरा नाम' : 'Full name'} />
                </div>
                <div className="space-y-1">
                  <Label>{hi ? 'संबंध' : 'Relation'}</Label>
                  <Select value={form.nomineeRelation} onValueChange={v => setForm(f => ({ ...f, nomineeRelation: v }))}>
                    <SelectTrigger><SelectValue placeholder={hi ? 'चुनें' : 'Select'} /></SelectTrigger>
                    <SelectContent>
                      {['Spouse', 'Son', 'Daughter', 'Father', 'Mother', 'Brother', 'Sister', 'Other'].map(r => (
                        <SelectItem key={r} value={r}>{r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="mt-3 space-y-1">
                <Label>{hi ? 'नामांकित फोन' : 'Nominee Phone'}</Label>
                <Input value={form.nomineePhone} onChange={e => setForm(f => ({ ...f, nomineePhone: e.target.value }))} placeholder="9876543210" />
              </div>
              {/* Re-audit leftovers: the same r.21 check as the Members form, and a way to the full nomination there. */}
              {editMember && nomineeCountWarning(nomineeCountAfterEdit(editMember.nominees, form.nomineeName), editMember.shareCount) && (
                <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">⚠ {nomineeCountWarning(nomineeCountAfterEdit(editMember.nominees, form.nomineeName), editMember.shareCount)}</p>
              )}
              {editMember && (
                <Link to={memberEditLink(editMember.id)} className="mt-2 inline-block text-xs text-primary underline">
                  {hi ? 'पूरा नामांकन बदलें' : 'Edit full nomination'} →
                </Link>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setEditMember(null)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button type="submit">{hi ? 'सहेजें' : 'Save'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

// M3: statutory share warnings (Haryana Act s.6 / s.22, Rules r.18(3)) — shown, never blocking.
interface ShareRuleCtx { haryana: boolean; totalCapital: number; heldTwoYears: (memberId: string, date: string) => number; refundCheck: (date: string, amount: number) => string | null }
function RuleWarning({ text }: { text: string | null }) {
  const { language } = useLanguage();
  if (!text) return null;
  return <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">⚠ {text} <span className="block opacity-80">{language === 'hi' ? 'फिर भी दर्ज कर सकते हैं — कारण narration / प्रस्ताव में लिखें।' : 'You can still record it — write the reason in the narration / resolution.'}</span></p>;
}

function ShareTxnButton({ member, hi, kind, onSubmit, rules }: { member: Member; hi: boolean; kind: 'purchase' | 'refund'; onSubmit: (memberId: string, amount: number, mode: 'cash' | 'bank', date: string) => void; rules: ShareRuleCtx }) {
  const [open, setOpen] = useState(false);
  const [amt, setAmt] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(() => todayStr());
  const val = Number(amt) || 0;
  const isRefund = kind === 'refund';
  const cap = member.shareCapital || 0;
  const overCap = isRefund && val > cap;
  const fmtC = (n: number) => n.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' });
  const btnLabel = isRefund ? (hi ? 'वापसी' : 'Refund') : (hi ? 'शेयर जोड़ें' : 'Add Shares');
  const warning = !(val > 0) || !rules.haryana ? null : isRefund ? rules.refundCheck(date, val) : shareCapWarning(cap + val, rules.totalCapital + val);
  const title = isRefund ? (hi ? 'शेयर पूँजी वापसी' : 'Refund Share Capital') : (hi ? 'अतिरिक्त शेयर पूँजी' : 'Additional Share Capital');
  const help = isRefund
    ? (hi ? 'Dr शेयर पूँजी / Cr नकद-बैंक — मूल रसीद अपरिवर्तित रहेगी।' : 'Posts Dr Share Capital / Cr Cash-Bank; the original receipt stays intact.')
    : (hi ? 'Dr नकद-बैंक / Cr शेयर पूँजी — नई दिनांकित रसीद।' : 'Posts Dr Cash-Bank / Cr Share Capital; a new dated receipt.');

  return (
    <>
      <Button variant="outline" size="sm" className="h-8" onClick={() => setOpen(true)}>{btnLabel}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{title} — {member.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{hi ? 'वर्तमान शेयर पूँजी:' : 'Current share capital:'} <strong>{fmtC(cap)}</strong></p>
            <div>
              <Label>{isRefund ? (hi ? 'वापसी राशि' : 'Refund Amount') : (hi ? 'राशि' : 'Amount')}</Label>
              <Input type="number" value={amt} onChange={e => setAmt(e.target.value)} {...(isRefund ? { max: cap } : {})} />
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
            <p className="text-[11px] text-muted-foreground">{help}</p>
            <RuleWarning text={warning} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button disabled={!(val > 0) || overCap} onClick={() => { onSubmit(member.id, val, mode, date); setOpen(false); setAmt(''); }}>
                {isRefund ? (hi ? 'वापसी दर्ज करें' : 'Post Refund') : (hi ? 'शेयर जोड़ें' : 'Add Shares')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// Two-step refund: the committee approves (share capital moves to a payable), the society pays later.
function ShareRefundPayableButtons({ member, hi, outstanding, onApprove, onPay, rules }: {
  member: Member; hi: boolean; outstanding: number; rules: ShareRuleCtx;
  onApprove: (memberId: string, amount: number, date: string, resolution: string) => boolean;
  onPay: (memberId: string, amount: number, mode: 'cash' | 'bank', date: string) => boolean;
}) {
  const [open, setOpen] = useState<null | 'approve' | 'pay'>(null);
  const [amt, setAmt] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [resolution, setResolution] = useState('');
  const [date, setDate] = useState(() => todayStr());
  const val = Number(amt) || 0;
  const cap = member.shareCapital || 0;
  const fmtC = (n: number) => n.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' });
  const approving = open === 'approve';
  const limit = approving ? cap : outstanding;
  const close = () => { setOpen(null); setAmt(''); setResolution(''); };
  const warning = approving && val > 0 && rules.haryana ? rules.refundCheck(date, val) : null;
  const submit = () => {
    const done = approving ? onApprove(member.id, val, date, resolution) : onPay(member.id, val, mode, date);
    if (done) close();
  };
  return (
    <>
      {cap > 0 && <Button variant="outline" size="sm" className="h-8" onClick={() => setOpen('approve')}>{hi ? 'वापसी स्वीकृत' : 'Approve refund'}</Button>}
      {outstanding > 0 && <Button variant="outline" size="sm" className="h-8" onClick={() => { setAmt(String(outstanding)); setOpen('pay'); }}>{hi ? `देय भुगतान (${fmtC(outstanding)})` : `Pay refund (${fmtC(outstanding)})`}</Button>}
      <Dialog open={open !== null} onOpenChange={o => { if (!o) close(); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{approving ? (hi ? 'शेयर वापसी स्वीकृति' : 'Approve Share Refund') : (hi ? 'स्वीकृत शेयर वापसी का भुगतान' : 'Pay Approved Share Refund')} — {member.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {approving ? (hi ? 'वर्तमान शेयर पूँजी:' : 'Current share capital:') : (hi ? 'स्वीकृत, अभी देय:' : 'Approved, still payable:')} <strong>{fmtC(limit)}</strong>
            </p>
            <div>
              <Label>{hi ? 'राशि' : 'Amount'}</Label>
              <Input type="number" value={amt} max={limit} onChange={e => setAmt(e.target.value)} />
            </div>
            {approving ? (
              <div>
                <Label>{hi ? 'समिति प्रस्ताव संख्या / संदर्भ' : 'Committee resolution no. / reference'}</Label>
                <Input value={resolution} onChange={e => setResolution(e.target.value)} />
              </div>
            ) : (
              <div>
                <Label>{hi ? 'भुगतान विधि' : 'Payment mode'}</Label>
                <select value={mode} onChange={e => setMode(e.target.value as 'cash' | 'bank')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
                  <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
                </select>
              </div>
            )}
            <div>
              <Label>{hi ? 'तिथि' : 'Date'}</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {approving
                ? (hi ? 'Dr शेयर पूँजी / Cr शेयर वापसी देय — पैसा अभी नहीं जाता; भुगतान बाद में अलग से।' : 'Posts Dr Share Capital / Cr Share Refund Payable; the payment is a separate later step.')
                : (hi ? 'Dr शेयर वापसी देय / Cr नकद-बैंक।' : 'Posts Dr Share Refund Payable / Cr Cash-Bank.')}
            </p>
            <RuleWarning text={warning} />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button disabled={!(val > 0) || val > limit || (approving && resolution.trim().length < 2)} onClick={submit}>
                {approving ? (hi ? 'स्वीकृत करें' : 'Approve') : (hi ? 'भुगतान दर्ज करें' : 'Post Payment')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ECR-16 / MS-02: forfeit / surrender / redeem / bonus share operations.
function ShareOpButton({ member, hi, onSubmit }: { member: Member; hi: boolean; onSubmit: (memberId: string, type: ShareOpType, amount: number, opts?: { mode?: 'cash' | 'bank'; reserveAccountId?: string; date?: string; reason?: string }) => boolean }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<ShareOpType>('bonus');
  const [amt, setAmt] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(() => todayStr());
  const val = Number(amt) || 0;
  const cap = member.shareCapital || 0;
  const isDecrease = type !== 'bonus';
  const usesCash = type === 'redeem' || type === 'surrender';
  const overCap = isDecrease && val > cap;
  const fmtC = (n: number) => n.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' });
  const LABELS: Record<ShareOpType, { hi: string; en: string }> = {
    bonus: { hi: 'बोनस शेयर', en: 'Bonus' },
    forfeit: { hi: 'जब्त (Forfeit)', en: 'Forfeit' },
    redeem: { hi: 'भुनाना (Redeem)', en: 'Redeem' },
    surrender: { hi: 'अभ्यर्पण (Surrender)', en: 'Surrender' },
  };
  return (
    <>
      <Button variant="outline" size="sm" className="h-8" onClick={() => setOpen(true)}>{hi ? 'संचालन' : 'Ops'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{hi ? 'शेयर संचालन' : 'Share Operation'} — {member.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{hi ? 'वर्तमान शेयर पूँजी:' : 'Current share capital:'} <strong>{fmtC(cap)}</strong></p>
            <div>
              <Label>{hi ? 'संचालन प्रकार' : 'Operation'}</Label>
              <Select value={type} onValueChange={v => setType(v as ShareOpType)}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(LABELS) as ShareOpType[]).map(k => (
                    <SelectItem key={k} value={k}>{hi ? LABELS[k].hi : LABELS[k].en}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>{hi ? 'राशि (₹)' : 'Amount (₹)'}</Label>
              <Input type="number" value={amt} onChange={e => setAmt(e.target.value)} {...(isDecrease ? { max: cap } : {})} />
              {overCap && <p className="text-[11px] text-destructive mt-1">{hi ? 'राशि शेयर पूँजी से ज़्यादा नहीं हो सकती' : 'Amount cannot exceed share capital'}</p>}
            </div>
            {usesCash && (
              <div>
                <Label>{hi ? 'भुगतान विधि' : 'Payout mode'}</Label>
                <select value={mode} onChange={e => setMode(e.target.value as 'cash' | 'bank')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
                  <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
                </select>
              </div>
            )}
            <div>
              <Label>{hi ? 'कारण' : 'Reason'}</Label>
              <Input value={reason} onChange={e => setReason(e.target.value)} placeholder={hi ? 'वैकल्पिक' : 'optional'} />
            </div>
            <div>
              <Label>{hi ? 'तिथि' : 'Date'}</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {type === 'bonus' && (hi ? 'Dr संचय / Cr शेयर पूँजी — शेयर पूँजी बढ़ेगी (कोई नकद नहीं)।' : 'Dr Reserve / Cr Share Capital — increases capital (no cash).')}
              {type === 'forfeit' && (hi ? 'Dr शेयर पूँजी / Cr संचय — जब्त, कोई नकद नहीं।' : 'Dr Share Capital / Cr Reserve — forfeited, no cash.')}
              {usesCash && (hi ? 'Dr शेयर पूँजी / Cr नकद-बैंक — शेयर पूँजी घटेगी।' : 'Dr Share Capital / Cr Cash-Bank — reduces capital.')}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button disabled={!(val > 0) || overCap} onClick={() => {
                if (onSubmit(member.id, type, val, { mode, date, reason: reason.trim() || undefined })) { setOpen(false); setAmt(''); setReason(''); }
              }}>{hi ? 'दर्ज करें' : 'Post'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function TransferShareButton({ member, members, hi, maxPremiumPct, onTransfer, rules }: { member: Member; members: Member[]; hi: boolean; maxPremiumPct: number; onTransfer: (fromId: string, toId: string, amount: number, date: string, premium?: number, opts?: { mode?: 'cash' | 'bank'; reserveAccountId?: string }) => void; rules: ShareRuleCtx }) {
  const [open, setOpen] = useState(false);
  const [toId, setToId] = useState('');
  const [amt, setAmt] = useState('');
  const [premium, setPremium] = useState('');
  const [mode, setMode] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(() => todayStr());
  const val = Number(amt) || 0;
  const prem = Number(premium) || 0;
  const cap = member.shareCapital || 0;
  const premiumCap = sharePremiumCap(val, maxPremiumPct);   // ECR-16 MS-11
  const overPremium = !isSharePremiumAllowed(prem, val, maxPremiumPct);
  // M3: shares go only to a live (active / inactive, approved) member — never to a resigned, expelled or deceased one.
  const recipients = members.filter(m => m.id !== member.id && canHoldShares(m));
  const recipient = recipients.find(m => m.id === toId);
  const warnings = (rules.haryana ? [
    val > 0 ? transferTwoYearWarning(val, rules.heldTwoYears(member.id, date)) : null,
    val > 0 && recipient ? shareCapWarning((recipient.shareCapital || 0) + val, rules.totalCapital) : null,
  ] : []).filter(Boolean) as string[];
  const fmtC = (n: number) => n.toLocaleString('hi-IN', { style: 'currency', currency: 'INR' });

  return (
    <>
      <Button variant="outline" size="sm" className="h-8" onClick={() => setOpen(true)}>{hi ? 'स्थानांतरण' : 'Transfer'}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{hi ? 'शेयर स्थानांतरण' : 'Transfer Shares'} — {member.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{hi ? 'उपलब्ध शेयर पूँजी:' : 'Available share capital:'} <strong>{fmtC(cap)}</strong></p>
            <div>
              <Label>{hi ? 'किसे स्थानांतरित करें' : 'Transfer to'}</Label>
              <select value={toId} onChange={e => setToId(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                <option value="">{hi ? '— सदस्य चुनें —' : '— Select member —'}</option>
                {recipients.map(m => <option key={m.id} value={m.id}>{m.memberId} · {m.name}</option>)}
              </select>
            </div>
            <div>
              <Label>{hi ? 'राशि (अंकित मूल्य)' : 'Amount (face value)'}</Label>
              <Input type="number" value={amt} onChange={e => setAmt(e.target.value)} max={cap} />
            </div>
            {maxPremiumPct > 0 ? (
              <>
                <div>
                  <Label>{hi ? `प्रीमियम (अधिकतम ${maxPremiumPct}% = ${fmtC(premiumCap)})` : `Premium (max ${maxPremiumPct}% = ${fmtC(premiumCap)})`}</Label>
                  <Input type="number" value={premium} onChange={e => setPremium(e.target.value)} max={premiumCap} placeholder="0" />
                  {overPremium && <p className="text-[11px] text-destructive mt-1">{hi ? 'प्रीमियम सीमा से अधिक' : 'Premium exceeds cap'}</p>}
                </div>
                {prem > 0 && (
                  <div>
                    <Label>{hi ? 'प्रीमियम विधि' : 'Premium mode'}</Label>
                    <select value={mode} onChange={e => setMode(e.target.value as 'cash' | 'bank')} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                      <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
                      <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
                    </select>
                  </div>
                )}
              </>
            ) : (
              <p className="text-[11px] text-muted-foreground">{hi ? 'इस समिति में ट्रांसफर प्रीमियम की अनुमति नहीं (ऊपर "Max transfer premium %" सेट करें)।' : 'Transfer premium not allowed (set "Max transfer premium %" above).'}</p>
            )}
            <div>
              <Label>{hi ? 'तिथि' : 'Date'}</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <p className="text-[11px] text-muted-foreground">{hi ? 'अंकित मूल्य सदस्यों के बीच स्थानांतरित; प्रीमियम समिति के संचय में (Dr नकद-बैंक / Cr संचय)।' : 'Face value moves between members; premium goes to the society reserve (Dr Cash-Bank / Cr Reserve).'}</p>
            {warnings.map(w => <RuleWarning key={w} text={w} />)}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>{hi ? 'रद्द' : 'Cancel'}</Button>
              <Button disabled={!toId || !(val > 0) || val > cap || overPremium} onClick={() => { onTransfer(member.id, toId, val, date, prem, { mode }); setOpen(false); setAmt(''); setPremium(''); setToId(''); }}>
                {hi ? 'स्थानांतरित करें' : 'Transfer'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default ShareRegister;
