import { todayStr } from '@/lib/dateUtils';
import { useMemo, useState } from 'react';
import { Link } from '@/components/LocalLink';
import { useData } from '@/contexts/DataContext';
import { useLabourData } from '@/contexts/LabourDataContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { Badge } from '@/components/ui/badge';
import { getBankAccountIds } from '@/lib/storage';
import { UserCheck, Pencil, Trash2, IndianRupee } from 'lucide-react';
import type { MusterEntry } from '@/types';
import EntityExportButton from '@/components/export/EntityExportButton';
import { confirmAction } from '@/lib/confirmAction';

const thisMonth = () => todayStr().slice(0, 7); // current YYYY-MM

export default function MusterRoll() {
  const { workOrders, members, accounts, musterEntries, addMusterEntry, updateMusterEntry, deleteMusterEntry, payWages } = useData();
  const { workers } = useLabourData();
  const { language } = useLanguage();
  const { toast } = useToast();
  const hi = language === 'hi';
  const money = (n: number) => `₹${(n || 0).toLocaleString('en-IN')}`;
  const bankIds = getBankAccountIds(accounts);
  const bankAccounts = accounts.filter(a => bankIds.includes(a.id));

  const openOrders = workOrders.filter(w => !w.isDeleted);
  const activeWorkers = workers.filter(w => !w.isDeleted && w.status === 'active');
  // Resolve a labourer's name: a Worker Master worker first, then a legacy member ref
  // (older muster entries stored a member id before Worker Master existed).
  const memberName = (id: string) =>
    workers.find(w => w.id === id)?.name || members.find(m => m.id === id)?.name || (hi ? 'अज्ञात श्रमिक' : 'Unknown worker');
  const orderLabel = (id: string) => { const w = openOrders.find(o => o.id === id); return w ? `${w.workOrderNo} · ${w.clientName}` : (hi ? 'अज्ञात कार्य आदेश' : 'Unknown order'); };

  // Filters / context for the muster sheet
  const [workOrderId, setWorkOrderId] = useState(openOrders[0]?.id || '');
  const [period, setPeriod] = useState(thisMonth);

  // Work basis: wage = qty × rate; only the labels/units change.
  const BASIS: { id: 'daily' | 'piece' | 'hourly'; en: string; hi: string }[] = [
    { id: 'daily', en: 'Daily', hi: 'दैनिक' }, { id: 'piece', en: 'Piece / Units', hi: 'नग / मात्रा' }, { id: 'hourly', en: 'Hourly', hi: 'घंटा' },
  ];
  const qtyLabel = (b?: string) => b === 'piece' ? (hi ? 'मात्रा (नग)' : 'Units') : b === 'hourly' ? (hi ? 'घंटे' : 'Hours') : (hi ? 'दिन' : 'Days');
  const rateLabel = (b?: string) => b === 'piece' ? (hi ? 'प्रति-नग दर (₹)' : 'Rate/unit (₹)') : b === 'hourly' ? (hi ? 'प्रति-घंटा दर (₹)' : 'Rate/hour (₹)') : (hi ? 'दैनिक मज़दूरी (₹)' : 'Daily wage (₹)');
  const unitWord = (b?: string) => b === 'piece' ? (hi ? 'नग' : 'units') : b === 'hourly' ? (hi ? 'घंटे' : 'hrs') : (hi ? 'दिन' : 'days');

  // Add-row form
  const [memberId, setMemberId] = useState('');
  const [daysWorked, setDaysWorked] = useState('');
  const [dailyWage, setDailyWage] = useState('');
  const [basis, setBasis] = useState<'daily' | 'piece' | 'hourly'>('daily');

  // Edit dialog
  const [editOpen, setEditOpen] = useState(false);
  const [editId, setEditId] = useState('');
  const [eMember, setEMember] = useState('');
  const [eDays, setEDays] = useState('');
  const [eWage, setEWage] = useState('');
  const [eBasis, setEBasis] = useState<'daily' | 'piece' | 'hourly'>('daily');

  // Pay-wages dialog
  const [payOpen, setPayOpen] = useState(false);
  const [payMode, setPayMode] = useState<'cash' | 'bank'>('cash');
  const [payBankId, setPayBankId] = useState('');
  const [payDate, setPayDate] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payRemarks, setPayRemarks] = useState('');
  // Per-labourer allocation: { [entryId]: { selected, amount } } — supports partial / instalment.
  const [alloc, setAlloc] = useState<Record<string, { selected: boolean; amount: string }>>({});

  const rows = useMemo(
    () => musterEntries.filter(m => !m.isDeleted && m.workOrderId === workOrderId && m.period === period),
    [musterEntries, workOrderId, period],
  );
  const wageOf = (r: MusterEntry) => (r.daysWorked || 0) * (r.dailyWage || 0);
  const outstandingOf = (r: MusterEntry) => +(wageOf(r) - (r.paidAmount || 0)).toFixed(2);
  const totalWage = rows.reduce((s, r) => s + wageOf(r), 0);
  const totalDays = rows.reduce((s, r) => s + (r.daysWorked || 0), 0);
  const unpaidRows = rows.filter(r => !r.paid);
  const unpaidTotal = unpaidRows.reduce((s, r) => s + outstandingOf(r), 0);

  const selectedAllocations = unpaidRows
    .filter(r => alloc[r.id]?.selected)
    .map(r => ({ entryId: r.id, amount: Math.min(Number(alloc[r.id]?.amount) || 0, outstandingOf(r)) }))
    .filter(a => a.amount > 0);
  const selectedTotal = +selectedAllocations.reduce((s, a) => s + a.amount, 0).toFixed(2);

  const openPay = () => {
    setPayMode('cash'); setPayBankId(bankAccounts[0]?.id || '');
    setPayDate(todayStr()); setPayRef(''); setPayRemarks('');
    const init: Record<string, { selected: boolean; amount: string }> = {};
    unpaidRows.forEach(r => { init[r.id] = { selected: true, amount: String(outstandingOf(r)) }; });
    setAlloc(init);
    setPayOpen(true);
  };

  const confirmPay = () => {
    if (selectedAllocations.length === 0) { toast({ title: hi ? 'कोई श्रमिक/राशि चुनी नहीं' : 'Select at least one labourer & amount', variant: 'destructive' }); return; }
    const v = payWages({ workOrderId, period, mode: payMode, bankAccountId: payMode === 'bank' ? (payBankId || undefined) : undefined, date: payDate, reference: payRef.trim() || undefined, remarks: payRemarks.trim() || undefined, allocations: selectedAllocations });
    if (v.id) setPayOpen(false);
  };

  const addRow = () => {
    if (!workOrderId) { toast({ title: hi ? 'पहले कार्य आदेश चुनें' : 'Select a work order first', variant: 'destructive' }); return; }
    if (!memberId) { toast({ title: hi ? 'श्रमिक चुनें' : 'Select a worker', variant: 'destructive' }); return; }
    if (rows.some(r => r.memberId === memberId)) { toast({ title: hi ? 'इस श्रमिक की हाज़िरी पहले से दर्ज है' : 'This worker is already recorded for this sheet', variant: 'destructive' }); return; }
    const d = Number(daysWorked); const w = Number(dailyWage);
    if (!(d > 0)) { toast({ title: hi ? `${qtyLabel(basis)} दर्ज करें` : `Enter ${qtyLabel(basis).toLowerCase()}`, variant: 'destructive' }); return; }
    if (!(w >= 0)) { toast({ title: hi ? 'दर दर्ज करें' : 'Enter rate', variant: 'destructive' }); return; }
    const entry = addMusterEntry({ workOrderId, period, memberId, daysWorked: d, dailyWage: w, workBasis: basis });
    if (entry.id) { toast({ title: hi ? 'हाज़िरी जोड़ी गई' : 'Attendance added', description: `${memberName(memberId)} · ${d} ${unitWord(basis)}` }); setMemberId(''); setDaysWorked(''); setDailyWage(''); setBasis('daily'); }
  };

  const openEdit = (m: MusterEntry) => { setEditId(m.id); setEMember(m.memberId); setEDays(String(m.daysWorked)); setEWage(String(m.dailyWage)); setEBasis(m.workBasis || 'daily'); setEditOpen(true); };

  const saveEdit = () => {
    const d = Number(eDays); const w = Number(eWage);
    if (!(d > 0)) { toast({ title: hi ? `${qtyLabel(eBasis)} दर्ज करें` : `Enter ${qtyLabel(eBasis).toLowerCase()}`, variant: 'destructive' }); return; }
    if (!(w >= 0)) { toast({ title: hi ? 'दर दर्ज करें' : 'Enter rate', variant: 'destructive' }); return; }
    updateMusterEntry(editId, { memberId: eMember, daysWorked: d, dailyWage: w, workBasis: eBasis });
    toast({ title: hi ? 'अपडेट हुआ' : 'Updated' });
    setEditOpen(false);
  };

  const remove = async (m: MusterEntry) => {
    if (!await confirmAction(hi ? `${memberName(m.memberId)} की हाज़िरी हटाएँ?` : `Delete attendance for ${memberName(m.memberId)}?`)) return;
    deleteMusterEntry(m.id);
    toast({ title: hi ? 'हाज़िरी हटाई गई' : 'Attendance deleted' });
  };

  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6 space-y-6">
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
          <UserCheck className="h-6 w-6 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">{hi ? 'मस्टर रोल / हाज़िरी' : 'Muster Roll'}</h1>
          <p className="text-sm text-muted-foreground">{hi ? 'कार्य आदेश व महीने के अनुसार श्रमिक हाज़िरी व मज़दूरी-आधार दर्ज करें' : 'Record labourer attendance & wage basis by work order and month'}</p>
        </div>
        {/* T-19: this register had no export at all (audit gap EXP-10). The
            Export Registry decides whether it renders, which columns leave, and whether
            the audit row was written before any bytes did. */}
        <div className="ml-auto flex items-center gap-2">
          {/* The printable statutory register of this data lives on its own page (kept, 2026-10-09) — linked here. */}
          <Link to="/wage-register" className="text-sm text-primary underline">{hi ? 'वेतन रजिस्टर (प्रिंट)' : 'Wage Register (print)'}</Link>
          <EntityExportButton entityKey="muster_entry" />
        </div>
      </div>

      {openOrders.length === 0 && (
        <Card><CardContent className="py-6 text-sm text-muted-foreground">
          {hi ? 'पहले कोई कार्य आदेश बनाएँ — मस्टर रोल कार्य आदेश के विरुद्ध दर्ज होता है।' : 'Create a work order first — the muster roll is recorded against a work order.'}
        </CardContent></Card>
      )}

      {/* Sheet context */}
      <Card>
        <CardHeader><CardTitle className="text-base">{hi ? 'मस्टर शीट' : 'Muster Sheet'}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>{hi ? 'कार्य आदेश' : 'Work Order'}</Label>
              <Select value={workOrderId} onValueChange={setWorkOrderId}>
                <SelectTrigger><SelectValue placeholder={hi ? 'चुनें' : 'Select'} /></SelectTrigger>
                <SelectContent>{openOrders.map(w => <SelectItem key={w.id} value={w.id}>{w.workOrderNo} · {w.clientName}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{hi ? 'महीना' : 'Month'}</Label>
              <Input type="month" value={period} onChange={e => setPeriod(e.target.value)} />
            </div>
          </div>

          {/* Add-row */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end border-t pt-4">
            <div className="space-y-2 sm:col-span-2">
              <Label>{hi ? 'श्रमिक' : 'Worker (labourer)'}</Label>
              <Select value={memberId} onValueChange={v => { setMemberId(v); const w = activeWorkers.find(x => x.id === v); if (w?.defaultDailyWage != null && !dailyWage) setDailyWage(String(w.defaultDailyWage)); }}>
                <SelectTrigger><SelectValue placeholder={hi ? 'श्रमिक चुनें' : 'Select worker'} /></SelectTrigger>
                <SelectContent>
                  {activeWorkers.length === 0
                    ? <div className="px-2 py-1.5 text-sm text-muted-foreground">{hi ? 'पहले श्रमिक मास्टर में श्रमिक जोड़ें' : 'Add workers in Worker Master first'}</div>
                    : activeWorkers.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{hi ? 'कार्य-आधार' : 'Work basis'}</Label>
              <Select value={basis} onValueChange={v => setBasis(v as 'daily' | 'piece' | 'hourly')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{BASIS.map(b => <SelectItem key={b.id} value={b.id}>{hi ? b.hi : b.en}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{qtyLabel(basis)}</Label>
              <Input type="number" min={0} value={daysWorked} onChange={e => setDaysWorked(e.target.value)} placeholder="0" />
            </div>
            <div className="space-y-2">
              <Label>{rateLabel(basis)}</Label>
              <Input type="number" min={0} value={dailyWage} onChange={e => setDailyWage(e.target.value)} placeholder="0" />
            </div>
          </div>
          <Button onClick={addRow} className="w-full" disabled={openOrders.length === 0}>{hi ? 'हाज़िरी जोड़ें' : 'Add Attendance'}</Button>
        </CardContent>
      </Card>

      {/* Sheet rows */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center justify-between flex-wrap gap-2">
            <span>{hi ? 'हाज़िरी' : 'Attendance'} — {workOrderId ? orderLabel(workOrderId) : '—'} · {period}</span>
            {rows.length > 0 && <span className="text-sm font-normal text-muted-foreground">{rows.length} {hi ? 'श्रमिक' : 'labourers'} · {totalDays} {hi ? 'दिन' : 'days'} · {hi ? 'कुल मज़दूरी' : 'total wages'} {money(totalWage)}</span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rows.length === 0 && <p className="text-sm text-muted-foreground">{hi ? 'इस शीट में अभी कोई हाज़िरी नहीं।' : 'No attendance recorded in this sheet yet.'}</p>}
          {rows.map(m => (
            <div key={m.id} className="flex items-center justify-between rounded-lg border p-3 text-sm gap-3">
              <div className="min-w-0">
                <div className="font-medium flex items-center gap-2">
                  {memberName(m.memberId)}
                  {m.paid && <Badge variant="secondary">{hi ? 'भुगतान हुआ' : 'Paid'}</Badge>}
                  {!m.paid && (m.paidAmount || 0) > 0 && <Badge variant="outline">{hi ? 'आंशिक' : 'Partial'}</Badge>}
                </div>
                <div className="text-muted-foreground">
                  {m.daysWorked} {unitWord(m.workBasis)} × {money(m.dailyWage)} = <span className="font-medium text-foreground">{money(wageOf(m))}</span>
                  {(m.paidAmount || 0) > 0 && !m.paid && <span> · {hi ? 'चुकाया' : 'paid'} {money(m.paidAmount || 0)} · {hi ? 'बकाया' : 'due'} {money(outstandingOf(m))}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {!m.paid && !(m.paidAmount && m.paidAmount > 0) && <Button size="sm" variant="ghost" onClick={() => openEdit(m)}><Pencil className="h-4 w-4" /></Button>}
                {!m.paid && !(m.paidAmount && m.paidAmount > 0) && <Button size="sm" variant="ghost" onClick={() => remove(m)}><Trash2 className="h-4 w-4 text-destructive" /></Button>}
              </div>
            </div>
          ))}
          {unpaidRows.length > 0 && (
            <div className="space-y-2 border-t pt-3">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="text-sm text-muted-foreground">{hi ? 'देय (अभुगतान)' : 'Payable (unpaid)'}: <span className="font-semibold text-foreground">{money(unpaidTotal)}</span> · {unpaidRows.length} {hi ? 'श्रमिक' : 'labourers'}</span>
                <Button size="sm" onClick={openPay}><IndianRupee className="h-4 w-4 mr-1" />{hi ? 'मज़दूरी भुगतान करें' : 'Pay Wages'}</Button>
              </div>
              <p className="text-xs text-muted-foreground">{hi ? 'अभुगतान मज़दूरी स्वतः “देय मज़दूरी” (देयता) के रूप में खातों में दर्ज है — Balance Sheet व I&E में दिखेगी।' : 'Unpaid wages are auto-booked as a “Wages Payable” liability — visible in Balance Sheet & I&E.'}</p>
            </div>
          )}
          {rows.length > 0 && unpaidRows.length === 0 && (
            <p className="text-xs text-muted-foreground pt-2">{hi ? 'इस शीट की सारी मज़दूरी चुकाई जा चुकी है।' : 'All wages for this sheet are paid.'}</p>
          )}
        </CardContent>
      </Card>

      {/* Edit dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{hi ? 'हाज़िरी संपादित करें' : 'Edit Attendance'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>{hi ? 'श्रमिक' : 'Worker'}</Label>
              <Select value={eMember} onValueChange={setEMember}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {/* keep the existing ref selectable even if it is a legacy member not in the worker list */}
                  {eMember && !activeWorkers.some(w => w.id === eMember) && <SelectItem value={eMember}>{memberName(eMember)}</SelectItem>}
                  {activeWorkers.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{hi ? 'कार्य-आधार' : 'Work basis'}</Label>
              <Select value={eBasis} onValueChange={v => setEBasis(v as 'daily' | 'piece' | 'hourly')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{BASIS.map(b => <SelectItem key={b.id} value={b.id}>{hi ? b.hi : b.en}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>{qtyLabel(eBasis)}</Label><Input type="number" min={0} value={eDays} onChange={e => setEDays(e.target.value)} /></div>
              <div className="space-y-1.5"><Label>{rateLabel(eBasis)}</Label><Input type="number" min={0} value={eWage} onChange={e => setEWage(e.target.value)} /></div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
            <Button onClick={saveEdit}>{hi ? 'सेव करें' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pay-wages dialog */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{hi ? 'मज़दूरी भुगतान' : 'Pay Wages'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg bg-muted p-3 text-sm space-y-2">
              <div>{hi ? 'कार्य आदेश' : 'Work order'}: <span className="font-medium">{workOrderId ? orderLabel(workOrderId) : '—'}</span> · {period}</div>
              <div className="font-medium">{hi ? 'श्रमिक व भुगतान-राशि चुनें (आंशिक भी संभव)' : 'Select labourers & amounts (partial allowed)'}</div>
              <div className="space-y-2 max-h-52 overflow-auto pr-1">
                {unpaidRows.map(r => {
                  const a = alloc[r.id] || { selected: false, amount: '0' };
                  const out = outstandingOf(r);
                  return (
                    <div key={r.id} className="flex items-center gap-2">
                      <input type="checkbox" className="h-4 w-4 shrink-0" checked={a.selected}
                        onChange={e => setAlloc(p => ({ ...p, [r.id]: { ...a, selected: e.target.checked } }))} />
                      <span className="flex-1 min-w-0 truncate">{memberName(r.memberId)} <span className="text-muted-foreground">· {hi ? 'बकाया' : 'due'} {money(out)}</span></span>
                      <Input type="number" min={0} max={out} className="w-24 h-8 shrink-0" value={a.amount} disabled={!a.selected}
                        onChange={e => setAlloc(p => ({ ...p, [r.id]: { ...a, amount: e.target.value } }))} />
                    </div>
                  );
                })}
              </div>
              <div className="text-right">{hi ? 'कुल चयनित' : 'Selected total'}: <span className="font-semibold">{money(selectedTotal)}</span></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{hi ? 'भुगतान माध्यम' : 'Mode'}</Label>
                <Select value={payMode} onValueChange={v => setPayMode(v as 'cash' | 'bank')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">{hi ? 'नकद' : 'Cash'}</SelectItem>
                    <SelectItem value="bank">{hi ? 'बैंक' : 'Bank'}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label>{hi ? 'तिथि' : 'Date'}</Label><Input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} /></div>
            </div>
            {payMode === 'bank' && (
              <div className="space-y-1.5">
                <Label>{hi ? 'बैंक खाता' : 'Bank account'}</Label>
                <Select value={payBankId} onValueChange={setPayBankId}>
                  <SelectTrigger><SelectValue placeholder={hi ? 'चुनें' : 'Select'} /></SelectTrigger>
                  <SelectContent>{bankAccounts.map(a => <SelectItem key={a.id} value={a.id}>{hi ? (a.nameHi || a.name) : a.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5"><Label>{hi ? 'संदर्भ (वैकल्पिक)' : 'Reference (optional)'}</Label><Input value={payRef} onChange={e => setPayRef(e.target.value)} /></div>
            <div className="space-y-1.5"><Label>{hi ? 'टिप्पणी (वैकल्पिक)' : 'Remarks (optional)'}</Label><Input value={payRemarks} onChange={e => setPayRemarks(e.target.value)} /></div>
            <p className="text-xs text-muted-foreground">
              {hi ? 'लेखा प्रविष्टि: नाम ' : 'Entry: Dr '}
              {(() => {
                const selRows = unpaidRows.filter(r => alloc[r.id]?.selected);
                const anyAccrued = selRows.some(r => r.accrued);
                const anyDirect = selRows.some(r => !r.accrued);
                if (anyAccrued && anyDirect) return hi ? 'देय मज़दूरी (2109) + मज़दूरी (5202)' : 'Wages Payable (2109) + Wages (5202)';
                if (anyDirect) return hi ? 'मज़दूरी (5202)' : 'Wages (5202)';
                return hi ? 'देय मज़दूरी (2109)' : 'Wages Payable (2109)';
              })()}
              {hi ? ' / जमा ' : ' / Cr '}{payMode === 'cash' ? (hi ? 'नकद' : 'Cash') : (hi ? 'बैंक' : 'Bank')}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
            <Button onClick={confirmPay} disabled={selectedTotal <= 0}>{hi ? `भुगतान करें (${money(selectedTotal)})` : `Pay (${money(selectedTotal)})`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
