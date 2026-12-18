import React, { useState, useMemo } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { ACCOUNT_IDS, getBankAccountIds } from '@/lib/storage';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AccountPicker } from '@/components/AccountPicker';
import { Textarea } from '@/components/ui/textarea';
import { Plus, Building2, Download, CreditCard, FileSpreadsheet } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { generateBankBookPDF } from '@/lib/pdfLazy';
import { selectableBankIds, bankBookZeroWarning } from '@/lib/reports/bankBookPick';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { bookWindow } from '@/lib/reports/bookWindow';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { PrintButton, PrintHeader } from '@/components/ReportPrint';

const BankBook: React.FC = () => {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const { accounts, addVoucher, addAccount, getBankBookEntries, society, matchesActiveBranch } = useData();
  const { toast } = useToast();

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [entryType, setEntryType] = useState<'deposit' | 'withdrawal'>('deposit');
  const [entryDate, setEntryDate] = useState(todayStr());
  const [otherAccount, setOtherAccount] = useState('');
  const [entryAmount, setEntryAmount] = useState('');
  const [entryNarration, setEntryNarration] = useState('');

  // Add-bank dialog state
  const [showAddBank, setShowAddBank] = useState(false);
  const [bankForm, setBankForm] = useState({ name: '', nameHi: '', opening: '0' });

  const allBankIds = useMemo(() => getBankAccountIds(accounts), [accounts]);
  // The head 3302 can be stored as a plain account; it is offered (and chosen by default) only when it holds money itself.
  const headAccount = accounts.find(a => a.id === ACCOUNT_IDS.BANK);
  const headHasMoney = allBankIds.includes(ACCOUNT_IDS.BANK) && ((headAccount?.openingBalance || 0) !== 0 || getBankBookEntries(undefined, undefined, ACCOUNT_IDS.BANK).length > 0);
  const bankIds = useMemo(() => selectableBankIds(allBankIds, ACCOUNT_IDS.BANK, headHasMoney), [allBankIds, headHasMoney]);
  const [selectedBank, setSelectedBank] = useState('');
  const activeBankId = (selectedBank && bankIds.includes(selectedBank) ? selectedBank : '') || bankIds[0] || ACCOUNT_IDS.BANK;

  const bankAccount = accounts.find(a => a.id === activeBankId);
  // A-05: account opening belongs to Head Office; a branch view must not show it. Closing = last
  // running balance of the book (ties to the book, not to a separate all-time lookup).
  const accountOpening = matchesActiveBranch(undefined) ? (bankAccount?.openingBalance || 0) : 0;
  const { opening: openingBalance, closing: bankBalance, window: entries } = bookWindow(
    getBankBookEntries(undefined, undefined, activeBankId), undefined, accountOpening);

  // Warn instead of printing a convincing zero when this account is empty but the other bank accounts hold money.
  const zeroWarn = bankBookZeroWarning({
    selectedOpening: openingBalance,
    selectedEntryCount: entries.length,
    otherBalances: bankIds.filter(id => id !== activeBankId).map(id => {
      const rows = getBankBookEntries(undefined, undefined, id);
      if (rows.length > 0) return rows[rows.length - 1].runningBalance;
      const acc = accounts.find(x => x.id === id);
      return acc ? (acc.openingBalanceType === 'debit' ? acc.openingBalance : -acc.openingBalance) : 0;
    }),
  });
  const zeroWarnText = zeroWarn.warn
    ? (language === 'hi'
      ? `इस बैंक खाते में कोई एंट्री या शेष नहीं है, जबकि दूसरे बैंक खातों में Rs. ${zeroWarn.otherTotal.toLocaleString('en-IN')} का शेष है — ऊपर से सही बैंक खाता चुनें।`
      : `This bank account has no entries or balance, while the other bank accounts hold Rs. ${zeroWarn.otherTotal.toLocaleString('en-IN')} — choose the right bank account above.`)
    : '';

  const fmt = (amount: number) =>
    new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(amount);

  const totalDeposits = entries.filter(e => e.type === 'deposit').reduce((s, e) => s + e.amount, 0);
  const totalWithdrawals = entries.filter(e => e.type === 'withdrawal').reduce((s, e) => s + e.amount, 0);


  const exportHeaders = ['Date', 'Voucher No.', 'Particulars', 'Receipt (Dr)', 'Payment (Cr)', 'Balance'];

  const buildExportRows = () => {
    const rows: (string | number | null)[][] = [];
    rows.push(['Opening', 'OB', 'Opening Balance', openingBalance, null, openingBalance]);
    entries.forEach(entry => {
      rows.push([
        fmtDate(entry.date),
        entry.voucherNo,
        entry.particulars,
        entry.type === 'deposit' ? entry.amount : null,
        entry.type === 'withdrawal' ? entry.amount : null,
        entry.runningBalance,
      ]);
    });
    rows.push(['Total', '', '', totalDeposits, totalWithdrawals, bankBalance]);
    return rows;
  };

  const handleCSV = () => {
    downloadCSV(exportHeaders, buildExportRows(), `bank-book-${society.financialYear}`);
  };

  const handleExcel = () => {
    downloadExcelSingle(exportHeaders, buildExportRows(), `bank-book-${society.financialYear}`, 'Bank Book');
  };

  const handleAddEntry = (e: React.FormEvent) => {
    e.preventDefault();
    if (!otherAccount || !entryAmount || Number(entryAmount) <= 0) {
      toast({ title: language === 'hi' ? 'कृपया सभी फ़ील्ड भरें' : 'Please fill all fields', variant: 'destructive' });
      return;
    }
    const v = addVoucher({
      type: entryType === 'deposit' ? 'receipt' : 'payment',
      date: entryDate,
      debitAccountId: entryType === 'deposit' ? activeBankId : otherAccount,
      creditAccountId: entryType === 'deposit' ? otherAccount : activeBankId,
      amount: Number(entryAmount),
      narration: entryNarration,
      origin: 'manual',   // ECR-11: user-created → subject to the approval matrix
      createdBy: user?.name || 'System',
    });
    // addVoucher refuses (permission / FY lock / expired plan) with an empty id — never claim "saved".
    if (!v?.id) {
      toast({ title: language === 'hi' ? 'एंट्री सेव नहीं हुई' : 'Entry NOT saved', description: language === 'hi' ? 'वाउचर नहीं बना — ऊपर वाला संदेश देखें (अनुमति / FY लॉक / प्लान)।' : 'No voucher was created — see the message above (permission / FY lock / plan).', variant: 'destructive', duration: 10000 });
      return;
    }
    toast({ title: language === 'hi' ? 'एंट्री सहेजी गई' : 'Entry saved' });
    setOtherAccount('');
    setEntryAmount('');
    setEntryNarration('');
    setIsDialogOpen(false);
  };

  // Add a new bank as a sub-account of the Bank group (3302) so it shows in the
  // Bank Book selector. Guards FY-lock (RULE 6).
  const handleAddBank = () => {
    if (society.fyLocked) {
      toast({
        title: language === 'hi' ? 'FY लॉक है' : 'FY Locked',
        description: language === 'hi' ? 'ऑडिट-लॉक के दौरान बदलाव नहीं कर सकते।' : 'Cannot modify while the Financial Year is audit-locked.',
        variant: 'destructive',
      });
      return;
    }
    if (!bankForm.name.trim()) {
      toast({ title: language === 'hi' ? 'बैंक का नाम आवश्यक है' : 'Bank name is required', variant: 'destructive' });
      return;
    }
    const acc = addAccount({
      name: bankForm.name.trim(),
      nameHi: bankForm.nameHi.trim() || bankForm.name.trim(),
      type: 'asset',
      openingBalance: parseFloat(bankForm.opening) || 0,
      openingBalanceType: 'debit',
      isSystem: false,
      parentId: ACCOUNT_IDS.BANK,
      subtype: 'cash_bank',
    });
    setSelectedBank(acc.id);
    setBankForm({ name: '', nameHi: '', opening: '0' });
    setShowAddBank(false);
    toast({ title: language === 'hi' ? 'बैंक खाता जोड़ा गया ✓' : 'Bank account added ✓', description: acc.name });
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <PrintHeader />
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Building2 className="h-7 w-7 text-info" />
            {t('bankBook')}
          </h1>
          <p className="text-muted-foreground">{language === 'hi' ? 'बैंक खाता लेनदेन का विवरण' : 'Bank account transactions record'}</p>
        </div>
        <div className="flex gap-2">
          <div className="flex gap-2 flex-wrap">
            <PrintButton />
            <Button variant="outline" size="sm" className="gap-2" onClick={() => generateBankBookPDF(entries, society, openingBalance, language, bankAccount?.name, zeroWarnText || undefined)}>
              <Download className="h-4 w-4" />PDF
            </Button>
            <Button variant="outline" size="sm" className="gap-2" onClick={handleExcel}>
              <FileSpreadsheet className="h-4 w-4" />Excel
            </Button>
            <Button variant="outline" size="sm" className="gap-2" onClick={handleCSV}>
              <FileSpreadsheet className="h-4 w-4" />CSV
            </Button>
          </div>
          <Dialog open={showAddBank} onOpenChange={setShowAddBank}>
            <DialogTrigger asChild>
              <Button variant="outline" className="gap-2"><CreditCard className="h-4 w-4" />{language === 'hi' ? 'नया बैंक' : 'Add Bank'}</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>{language === 'hi' ? 'नया बैंक खाता जोड़ें' : 'Add New Bank Account'}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'बैंक का नाम (English)' : 'Bank name (English)'} *</Label>
                  <Input value={bankForm.name} onChange={e => setBankForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. SBI — Main Branch" />
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'नाम (हिंदी)' : 'Name (Hindi)'}</Label>
                  <Input value={bankForm.nameHi} onChange={e => setBankForm(f => ({ ...f, nameHi: e.target.value }))} placeholder={language === 'hi' ? 'जैसे SBI — मुख्य शाखा' : 'e.g. SBI — main branch (in Hindi)'} />
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'ओपनिंग बैलेंस (₹)' : 'Opening Balance (₹)'}</Label>
                  <Input type="number" value={bankForm.opening} onChange={e => setBankForm(f => ({ ...f, opening: e.target.value }))} min="0" />
                  <p className="text-xs text-muted-foreground">{language === 'hi' ? 'खाता खोलते समय बैंक में मौजूद राशि (न हो तो 0)।' : 'Amount currently in the bank (0 if none).'}</p>
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setShowAddBank(false)}>{t('cancel')}</Button>
                  <Button onClick={handleAddBank}><Plus className="h-4 w-4 mr-1" />{language === 'hi' ? 'जोड़ें' : 'Add'}</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger asChild>
              <Button className="gap-2"><Plus className="h-4 w-4" />{language === 'hi' ? 'नई एंट्री' : 'New Entry'}</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>{language === 'hi' ? 'नई बैंक एंट्री' : 'New Bank Entry'}</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleAddEntry} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>{t('date')}</Label>
                    <Input type="date" value={entryDate} onChange={e => setEntryDate(e.target.value)} required />
                  </div>
                  <div className="space-y-2">
                    <Label>{language === 'hi' ? 'प्रकार' : 'Type'}</Label>
                    <Select value={entryType} onValueChange={(v) => setEntryType(v as 'deposit' | 'withdrawal')}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="deposit">{language === 'hi' ? 'जमा' : 'Deposit'}</SelectItem>
                        <SelectItem value="withdrawal">{language === 'hi' ? 'निकासी' : 'Withdrawal'}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{language === 'hi' ? 'दूसरा खाता' : 'Other Account'}</Label>
                  <AccountPicker allowCreate
                    value={otherAccount}
                    onChange={setOtherAccount}
                    excludeIds={[...allBankIds, ACCOUNT_IDS.CASH]}
                  />
                </div>
                <div className="space-y-2">
                  <Label>{t('amount')} (₹)</Label>
                  <Input type="number" value={entryAmount} onChange={e => setEntryAmount(e.target.value)} placeholder="0" min="1" required />
                </div>
                <div className="space-y-2">
                  <Label>{t('narration')}</Label>
                  <Textarea value={entryNarration} onChange={e => setEntryNarration(e.target.value)} placeholder={language === 'hi' ? 'विवरण लिखें...' : 'Enter details...'} />
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" type="button" onClick={() => setIsDialogOpen(false)}>{t('cancel')}</Button>
                  <Button type="submit">{t('save')}</Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {zeroWarnText && (
        <div role="alert" className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">{zeroWarnText}</div>
      )}

      {/* Bank Selector */}
      {bankIds.length > 1 && (
        <div className="flex items-center gap-3">
          <Label className="text-sm font-medium">{language === 'hi' ? 'बैंक खाता' : 'Bank Account'}:</Label>
          <select value={activeBankId} onChange={e => setSelectedBank(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm">
            {bankIds.map(bid => {
              const acc = accounts.find(a => a.id === bid);
              return <option key={bid} value={bid}>{acc?.name || bid}</option>;
            })}
          </select>
        </div>
      )}

      {/* Bank Card */}
      <Card className="ring-2 ring-primary">
        <CardContent className="pt-6">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <div className="h-12 w-12 rounded-lg bg-info/10 flex items-center justify-center">
                <CreditCard className="h-6 w-6 text-info" />
              </div>
              <div>
                <h3 className="font-semibold">{language === 'hi' ? (bankAccount?.nameHi || bankAccount?.name) : bankAccount?.name}</h3>
                <p className="text-sm text-muted-foreground">{society.name}</p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground">{t('balance')}</p>
              <p className="text-xl font-bold text-info">{fmt(bankBalance)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-success/10 border-success/20">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">{language === 'hi' ? 'कुल जमा' : 'Total Deposits'}</p>
            <p className="text-2xl font-bold text-success">{fmt(totalDeposits)}</p>
          </CardContent>
        </Card>
        <Card className="bg-destructive/10 border-destructive/20">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">{language === 'hi' ? 'कुल निकासी' : 'Total Withdrawals'}</p>
            <p className="text-2xl font-bold text-destructive">{fmt(totalWithdrawals)}</p>
          </CardContent>
        </Card>
        <Card className="bg-info/10 border-info/20">
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">{t('closingBalance')}</p>
            <p className="text-2xl font-bold text-info">{fmt(bankBalance)}</p>
          </CardContent>
        </Card>
      </div>

      <Card className="shadow-card">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-lg">{language === 'hi' ? 'बैंक बुक विवरण' : 'Bank Book Details'}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50">
                  <TableHead className="font-semibold">{t('date')}</TableHead>
                  <TableHead className="font-semibold">{t('voucherNo')}</TableHead>
                  <TableHead className="font-semibold">{t('particulars')}</TableHead>
                  <TableHead className="font-semibold text-right">{language === 'hi' ? 'जमा' : 'Deposit'}</TableHead>
                  <TableHead className="font-semibold text-right">{language === 'hi' ? 'निकासी' : 'Withdrawal'}</TableHead>
                  <TableHead className="font-semibold text-right">{t('balance')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="bg-muted/20">
                  <TableCell className="font-medium">{language === 'hi' ? 'प्रारंभ' : 'Opening'}</TableCell>
                  <TableCell><Badge variant="outline" className="font-mono text-xs">OB</Badge></TableCell>
                  <TableCell>{t('openingBalance')}</TableCell>
                  <TableCell className="text-right text-success font-semibold">{fmt(openingBalance)}</TableCell>
                  <TableCell />
                  <TableCell className="text-right font-bold">{fmt(openingBalance)}</TableCell>
                </TableRow>
                {entries.map(entry => (
                  <TableRow key={entry.id} className="hover:bg-muted/30">
                    <TableCell className="font-medium">{fmtDate(entry.date)}</TableCell>
                    <TableCell><Badge variant="outline" className="font-mono text-xs">{entry.voucherNo}</Badge></TableCell>
                    <TableCell>{entry.particulars}</TableCell>
                    <TableCell className="text-right">
                      {entry.type === 'deposit' && <span className="text-success font-semibold">{fmt(entry.amount)}</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      {entry.type === 'withdrawal' && <span className="text-destructive font-semibold">{fmt(entry.amount)}</span>}
                    </TableCell>
                    <TableCell className="text-right font-bold">{fmt(entry.runningBalance)}</TableCell>
                  </TableRow>
                ))}
                <TableRow className="bg-muted font-bold">
                  <TableCell colSpan={3} className="text-right">{t('total')}:</TableCell>
                  <TableCell className="text-right text-success">{fmt(totalDeposits)}</TableCell>
                  <TableCell className="text-right text-destructive">{fmt(totalWithdrawals)}</TableCell>
                  <TableCell className="text-right text-info">{fmt(bankBalance)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default BankBook;
