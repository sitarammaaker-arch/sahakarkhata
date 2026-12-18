/**
 * अग्रिम बिल में लगाएँ — set a party's advance against its open bills, undo it, or record the money returned.
 * Customers and suppliers. Setting an advance against a bill posts nothing (both sit in the same party account);
 * returning it posts an ordinary cash / bank voucher. All figures come from billVouchers (lib/advances).
 */
import React, { useMemo, useState } from 'react';
import { CheckCircle2, Undo2, Wand2 } from 'lucide-react';
import { BankAccountSelect } from '@/components/BankAccountSelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useConsumerData } from '@/contexts/ConsumerDataContext';
import { useData } from '@/contexts/DataContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useToast } from '@/hooks/use-toast';
import { getOpenAdvances, type BillSide } from '@/lib/advances';
import { getOpenBills, getOpenPurchaseBills, getPurchaseReturnedMap, getSaleReturnedMap } from '@/lib/billUtils';
import { confirmAction } from '@/lib/confirmAction';
import { fmtDate, todayStr } from '@/lib/dateUtils';

const money = (n: number) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (s: string | undefined) => Math.round((parseFloat(s ?? '') || 0) * 100) / 100;

const AdvanceAdjust: React.FC<{ initial?: { side: BillSide; partyId: string } }> = ({ initial }) => {
  const { customers, suppliers, sales, purchases, society } = useData();
  const { billVouchers, salesReturns, purchaseReturns, advanceAdjustments, applyAdvance, removeAdvanceAdjustment, refundAdvance } = useConsumerData();
  const { language } = useLanguage();
  const hi = language === 'hi';
  const { toast } = useToast();

  const [side, setSide] = useState<BillSide>(initial?.side ?? 'sale');
  const [partyId, setPartyId] = useState(initial?.partyId ?? '');
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [refund, setRefund] = useState('');
  const [refundDate, setRefundDate] = useState(todayStr());
  const [refundMode, setRefundMode] = useState<'cash' | 'bank'>('bank');
  const [bankId, setBankId] = useState('');
  const [refundNote, setRefundNote] = useState('');

  const clear = () => { setAlloc({}); setRefund(''); setRefundNote(''); };
  const isSale = side === 'sale';

  // Only parties that hold an advance, or had one applied (so it can be undone).
  const parties = useMemo(() => {
    const applied = new Set(advanceAdjustments.filter(a => !a.isDeleted && a.side === side).map(a => a.partyId));
    return (isSale ? customers : suppliers)
      .map(p => ({ id: p.id, name: p.name, left: getOpenAdvances(billVouchers, side, p.id).reduce((s, a) => s + a.left, 0) }))
      .filter(p => p.left > 0 || applied.has(p.id))
      .sort((a, b) => b.left - a.left || a.name.localeCompare(b.name));
  }, [isSale, side, customers, suppliers, billVouchers, advanceAdjustments]);

  const advances = useMemo(() => (partyId ? getOpenAdvances(billVouchers, side, partyId) : []), [billVouchers, side, partyId]);
  const left = Math.round(advances.reduce((s, a) => s + a.left, 0) * 100) / 100;

  const bills = useMemo(() => {
    if (!partyId) return [];
    if (isSale) {
      return getOpenBills(sales, billVouchers, partyId, getSaleReturnedMap(salesReturns))
        .filter(b => !b.sale.memberId && !b.sale.isDeleted).map(b => ({ id: b.sale.id, no: b.sale.saleNo, date: b.sale.date, balance: b.balance }));
    }
    return getOpenPurchaseBills(purchases, billVouchers, partyId, getPurchaseReturnedMap(purchaseReturns))
      .filter(b => !b.purchase.isDeleted).map(b => ({ id: b.purchase.id, no: b.purchase.purchaseNo, date: b.purchase.date, balance: b.balance }));
  }, [partyId, isSale, sales, purchases, billVouchers, salesReturns, purchaseReturns]);

  const history = useMemo(
    () => advanceAdjustments.filter(a => !a.isDeleted && a.side === side && a.partyId === partyId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [advanceAdjustments, side, partyId],
  );
  const voucherNo = (id: string) => billVouchers.find(v => v.id === id)?.voucherNo ?? '—';

  const total = Math.round(bills.reduce((s, b) => s + num(alloc[b.id]), 0) * 100) / 100;
  const overBill = bills.some(b => num(alloc[b.id]) > b.balance);
  const locked = !!society.fyLocked;

  const split = () => {
    let rest = left;
    const next: Record<string, string> = {};
    for (const b of bills) {
      const give = Math.round(Math.min(rest, b.balance) * 100) / 100;
      if (give > 0) next[b.id] = String(give);
      rest = Math.round((rest - give) * 100) / 100;
    }
    setAlloc(next);
  };

  const submit = async () => {
    setBusy(true);
    const ok = await applyAdvance({ side, partyId, bills: bills.map(b => ({ billId: b.id, amount: num(alloc[b.id]) })) });
    setBusy(false);
    if (!ok) return;
    setAlloc({});
    toast({ title: hi ? '✅ अग्रिम बिल में लग गया' : '✅ Advance applied', description: hi ? `${money(total)} — कोई नया बैंक वाउचर नहीं बना।` : `${money(total)} — no new bank voucher was made.` });
  };

  const remove = async (id: string, label: string) => {
    if (!(await confirmAction({
      title: hi ? 'समायोजन हटाएँ?' : 'Remove this adjustment?',
      description: hi ? `${label} — रकम फिर से अग्रिम बनेगी और बिल बकाया दिखेगा।` : `${label} — the amount becomes an advance again and the bill shows as due.`,
      confirmLabel: hi ? 'हटाएँ' : 'Remove',
    }))) return;
    setBusy(true);
    if (await removeAdvanceAdjustment(id, 'user')) toast({ title: hi ? 'समायोजन हटाया गया' : 'Adjustment removed' });
    setBusy(false);
  };

  const giveBack = () => {
    if (refundMode === 'bank' && !bankId) { toast({ title: hi ? 'बैंक चुनें' : 'Select bank', variant: 'destructive' }); return; }
    const amount = num(refund);
    const v = refundAdvance({ side, partyId, amount, date: refundDate, mode: refundMode, bankAccountId: bankId || undefined, narration: refundNote });
    if (!v) return;
    clear();
    if (v.approvalStatus === 'pending') toast({ title: hi ? '⏳ अनुमोदन के लिए भेजा गया' : '⏳ Sent for approval', description: hi ? 'तब तक यह रकम अग्रिम में से रुकी रहेगी।' : 'Until then this amount is held from the advance.', duration: 10000 });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{hi ? 'अग्रिम बिल में लगाएँ' : 'Set an advance against bills'}</CardTitle>
          <CardDescription>{hi ? 'पहले से लिया या दिया पैसा बिल में लगता है। बैंक में दोबारा एंट्री नहीं होती।' : 'Money already received or paid goes against the bill. Nothing is posted to the bank again.'}</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label>{hi ? 'किसका अग्रिम' : 'Whose advance'}</Label>
            <div className="flex gap-2">
              {(['sale', 'purchase'] as const).map(s => (
                <Button key={s} type="button" size="sm" variant={side === s ? 'default' : 'outline'} aria-pressed={side === s} onClick={() => { setSide(s); setPartyId(''); clear(); }}>
                  {s === 'sale' ? (hi ? 'ग्राहक' : 'Customer') : (hi ? 'आपूर्तिकर्ता' : 'Supplier')}
                </Button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="advance-party">{isSale ? (hi ? 'ग्राहक' : 'Customer') : (hi ? 'आपूर्तिकर्ता' : 'Supplier')}</Label>
            <Select value={partyId} onValueChange={v => { setPartyId(v); clear(); }}>
              <SelectTrigger id="advance-party"><SelectValue placeholder={hi ? 'चुनें…' : 'Select…'} /></SelectTrigger>
              <SelectContent>
                {parties.length === 0 && <div className="px-3 py-2 text-sm text-muted-foreground">{hi ? 'किसी का अग्रिम दर्ज नहीं है' : 'No advance recorded'}</div>}
                {parties.map(p => <SelectItem key={p.id} value={p.id}>{p.name} — {money(p.left)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {partyId && (
        <>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">{hi ? 'उपलब्ध अग्रिम' : 'Advance available'}: <span className="text-primary tabular-nums">{money(left)}</span></CardTitle>
              <CardDescription>{advances.map(a => `${a.voucher.voucherNo} · ${fmtDate(a.voucher.date)} · ${money(a.left)}`).join('  |  ') || (hi ? 'कुछ बाकी नहीं' : 'Nothing left')}</CardDescription>
            </CardHeader>
            {left > 0 && (
              <CardContent className="space-y-4">
                {bills.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{hi ? 'इस पार्टी का कोई बकाया उधार बिल नहीं है। बिल बनने पर यहाँ दिखेगा।' : 'This party has no open credit bill. It will show here once a bill is made.'}</p>
                ) : (
                  <>
                    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={split}><Wand2 className="h-4 w-4" />{hi ? 'पुराने बिल पहले बाँटें' : 'Split oldest-first'}</Button>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader><TableRow>
                          <TableHead>{hi ? 'बिल नं' : 'Bill No'}</TableHead>
                          <TableHead>{hi ? 'दिनांक' : 'Date'}</TableHead>
                          <TableHead className="text-right">{hi ? 'बकाया' : 'Balance'}</TableHead>
                          <TableHead className="text-right w-40">{hi ? 'अग्रिम से' : 'From advance'}</TableHead>
                        </TableRow></TableHeader>
                        <TableBody>
                          {bills.map(b => (
                            <TableRow key={b.id}>
                              <TableCell className="font-medium">{b.no}</TableCell>
                              <TableCell>{fmtDate(b.date)}</TableCell>
                              <TableCell className="text-right tabular-nums">{money(b.balance)}</TableCell>
                              <TableCell><Input type="number" inputMode="decimal" min={0} className="h-9 text-right" aria-label={`${b.no} ${hi ? 'अग्रिम से' : 'from advance'}`} value={alloc[b.id] ?? ''} onChange={e => setAlloc(p => ({ ...p, [b.id]: e.target.value }))} placeholder="0" /></TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                    {(overBill || total > left) && (
                      <p role="alert" className="text-sm text-destructive">{overBill ? (hi ? 'किसी बिल में रकम उसके बकाया से ज़्यादा है।' : 'An amount is more than its bill still owes.') : (hi ? 'कुल रकम उपलब्ध अग्रिम से ज़्यादा है।' : 'The total is more than the advance available.')}</p>
                    )}
                    <div className="flex items-center justify-end gap-4">
                      <span className="text-sm">{hi ? 'कुल' : 'Total'}: <span className="font-bold tabular-nums">{money(total)}</span></span>
                      <Button className="gap-2" disabled={busy || locked || total <= 0 || overBill || total > left} onClick={submit}><CheckCircle2 className="h-4 w-4" />{hi ? 'बिल में लगाएँ' : 'Apply to bills'}</Button>
                    </div>
                  </>
                )}
              </CardContent>
            )}
          </Card>

          {history.length > 0 && (
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-base">{hi ? 'लगाए गए अग्रिम' : 'Advances applied'}</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {history.map(a => (
                  <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                    <span>{voucherNo(a.voucherId)} → {hi ? 'बिल' : 'bill'} <span className="font-medium">{a.billNo}</span> · <span className="tabular-nums font-semibold">{money(a.amount)}</span>
                      <span className="block text-xs text-muted-foreground">{fmtDate(a.createdAt.slice(0, 10))}{a.createdBy ? ` · ${a.createdBy}` : ''}</span></span>
                    <Button variant="outline" size="sm" disabled={busy || locked} onClick={() => remove(a.id, `${a.billNo ?? ''} · ${money(a.amount)}`)}>{hi ? 'हटाएँ' : 'Remove'}</Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {left > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">{isSale ? (hi ? 'अग्रिम वापस किया' : 'Advance returned to customer') : (hi ? 'अग्रिम वापस मिला' : 'Advance received back')}</CardTitle>
                <CardDescription>{hi ? 'ऑर्डर रद्द हो या पैसा बच जाए तब भरें। इससे नकद/बैंक का असली वाउचर बनेगा।' : 'For a cancelled order or money left over. This posts a real cash / bank voucher.'}</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="adv-refund">{hi ? 'रकम' : 'Amount'}</Label><Input id="adv-refund" type="number" inputMode="decimal" min={0} value={refund} onChange={e => setRefund(e.target.value)} placeholder="0.00" /></div>
                <div className="space-y-1"><Label htmlFor="adv-refund-date">{hi ? 'दिनांक' : 'Date'}</Label><Input id="adv-refund-date" type="date" value={refundDate} onChange={e => setRefundDate(e.target.value)} /></div>
                <div className="space-y-1">
                  <Label>{hi ? 'माध्यम' : 'Mode'}</Label>
                  <div className="flex gap-2">
                    {(['bank', 'cash'] as const).map(m => <Button key={m} type="button" size="sm" variant={refundMode === m ? 'default' : 'outline'} aria-pressed={refundMode === m} onClick={() => setRefundMode(m)}>{m === 'cash' ? (hi ? 'नकद' : 'Cash') : (hi ? 'बैंक' : 'Bank')}</Button>)}
                  </div>
                </div>
                {refundMode === 'bank' && <div className="space-y-1"><Label>{hi ? 'बैंक खाता' : 'Bank account'}</Label><BankAccountSelect value={bankId} onChange={setBankId} placeholder={hi ? 'चुनें' : 'Select'} /></div>}
                <div className="space-y-1 sm:col-span-2"><Label htmlFor="adv-refund-note">{hi ? 'टिप्पणी (वैकल्पिक)' : 'Narration (optional)'}</Label><Input id="adv-refund-note" value={refundNote} onChange={e => setRefundNote(e.target.value)} placeholder={hi ? 'जैसे: ऑर्डर रद्द, UTR नं.' : 'e.g. order cancelled, UTR no.'} /></div>
                <div className="sm:col-span-2 flex justify-end">
                  <Button variant="outline" className="gap-2" disabled={locked || num(refund) <= 0 || num(refund) > left || !refundDate} onClick={giveBack}><Undo2 className="h-4 w-4" />{hi ? 'वापसी दर्ज करें' : 'Record refund'}</Button>
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
};

export default AdvanceAdjust;
