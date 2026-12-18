import { todayStr } from '@/lib/dateUtils';
import React, { useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Plus, Download, Search, Edit, Trash2, Package, RefreshCw, CheckCircle, Banknote, AlertTriangle, Clock } from 'lucide-react';
import EmptyState from '@/components/EmptyState';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { generateAssetRegisterPDF } from '@/lib/pdfLazy';
import type { Asset, AssetCategory, AssetStatus } from '@/types';
import { standardDepreciationRate, assetRateDeviations } from '@/lib/depreciationRateMaster';
import { capexPendingAssets } from '@/lib/capexApproval';
import { calcSLMDepreciation, calcWDVDepreciation, DEP_ACCOUNTS } from '@/lib/depreciation';
import { disposalGainAccountId } from '@/lib/assetDisposal';
import { resolveAssetHeads, missingAssetHeadsText, type AssetHeadKind } from '@/lib/assetHeads';

const CATEGORIES: AssetCategory[] = ['Land', 'Building', 'Furniture', 'Equipment', 'Vehicle', 'Computer', 'Other'];

const EMPTY_FORM = {
  name: '',
  category: 'Furniture' as AssetCategory,
  purchaseDate: todayStr(),
  cost: '',
  depreciationRate: String(standardDepreciationRate('Furniture')),   // ECR-15: default from rate master
  depreciationMethod: 'SLM' as 'SLM' | 'WDV',
  usefulLife: '',
  residualValue: '',
  location: '',
  description: '',
  status: 'active' as AssetStatus,
  disposalDate: '',
  saleProceeds: '',
  capitalize: false,                       // ECR-15: post acquisition voucher (new purchase)
  capitalizeMode: 'cash' as 'cash' | 'bank',
};

interface AssetFormProps {
  form: typeof EMPTY_FORM;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY_FORM>>;
  hi: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
  showCapitalize?: boolean;
}

const AssetForm: React.FC<AssetFormProps> = ({ form, setForm, hi, onSubmit, onCancel, showCapitalize }) => (
  <form onSubmit={onSubmit} className="space-y-4">
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1 col-span-2">
        <Label>{hi ? 'संपत्ति का नाम *' : 'Asset Name *'}</Label>
        <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder={hi ? 'जैसे: अलमारी, जीप आदि' : 'e.g. Steel Almirah, Jeep'} />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'श्रेणी' : 'Category'}</Label>
        <Select value={form.category} onValueChange={v => setForm(f => ({ ...f, category: v as AssetCategory, depreciationRate: String(standardDepreciationRate(v as AssetCategory)) }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {CATEGORIES.map(c => <SelectItem key={c} value={c}>{hi ? { Land: 'भूमि', Building: 'भवन', Furniture: 'फर्नीचर', Equipment: 'उपकरण', Vehicle: 'वाहन', Computer: 'कंप्यूटर', Other: 'अन्य' }[c] : c}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'स्थान' : 'Location'}</Label>
        <Input value={form.location} onChange={e => setForm(f => ({ ...f, location: e.target.value }))} placeholder={hi ? 'कार्यालय/गोदाम' : 'Office/Godown'} />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'क्रय तिथि *' : 'Purchase Date *'}</Label>
        <Input type="date" value={form.purchaseDate} onChange={e => setForm(f => ({ ...f, purchaseDate: e.target.value }))} />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'लागत (₹) *' : 'Cost (₹) *'}</Label>
        <Input type="number" min="0" value={form.cost} onChange={e => setForm(f => ({ ...f, cost: e.target.value }))} placeholder="25000" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'ह्रास दर (%)' : 'Dep. Rate (%)'}</Label>
        <Input type="number" step="0.01" min="0" max="100" value={form.depreciationRate} onChange={e => setForm(f => ({ ...f, depreciationRate: e.target.value }))} placeholder="10" />
        <p className="text-[11px] text-muted-foreground">{hi ? `मानक (${form.category}): ${standardDepreciationRate(form.category)}%` : `Standard (${form.category}): ${standardDepreciationRate(form.category)}%`}</p>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'ह्रास पद्धति' : 'Dep. Method'}</Label>
        <Select value={form.depreciationMethod} onValueChange={v => setForm(f => ({ ...f, depreciationMethod: v as 'SLM' | 'WDV' }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="SLM">SLM {hi ? '(सीधी रेखा)' : '(Straight Line)'}</SelectItem>
            <SelectItem value="WDV">WDV {hi ? '(घटती शेष)' : '(Written Down Value)'}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'उपयोगी जीवन (वर्ष)' : 'Useful Life (Years)'}</Label>
        <Input type="number" min="0" value={form.usefulLife} onChange={e => setForm(f => ({ ...f, usefulLife: e.target.value }))} placeholder="10" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'सैल्वेज वैल्यू (₹)' : 'Residual Value (₹)'}</Label>
        <Input type="number" min="0" value={form.residualValue} onChange={e => setForm(f => ({ ...f, residualValue: e.target.value }))} placeholder="0" />
      </div>
      <div className="space-y-1">
        <Label>{hi ? 'स्थिति' : 'Status'}</Label>
        <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v as AssetStatus }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">{hi ? 'सक्रिय' : 'Active'}</SelectItem>
            <SelectItem value="disposed">{hi ? 'निपटाया गया' : 'Disposed'}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {form.status === 'disposed' && (
        <>
          <div className="space-y-1">
            <Label>{hi ? 'निपटान तिथि' : 'Disposal Date'}</Label>
            <Input type="date" value={form.disposalDate} onChange={e => setForm(f => ({ ...f, disposalDate: e.target.value }))} />
          </div>
          <div className="space-y-1">
            <Label>{hi ? 'बिक्री राशि (₹)' : 'Sale Proceeds (₹)'}</Label>
            <Input type="number" min="0" value={form.saleProceeds} onChange={e => setForm(f => ({ ...f, saleProceeds: e.target.value }))} placeholder="0" />
          </div>
        </>
      )}
      <div className="space-y-1 col-span-2">
        <Label>{hi ? 'विवरण' : 'Description'}</Label>
        <Textarea rows={2} value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder={hi ? 'अतिरिक्त विवरण...' : 'Additional details...'} />
      </div>
    </div>

    {showCapitalize && (
      <div className="rounded-md border p-3 bg-muted/30 space-y-2">
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={form.capitalize} onChange={e => setForm(f => ({ ...f, capitalize: e.target.checked }))} className="h-4 w-4" />
          <span>{hi ? 'यह नई खरीद है — बही में capitalize करें (Dr संपत्ति / Cr नकद-बैंक)' : 'New purchase — capitalize to the ledger (Dr Asset / Cr Cash-Bank)'}</span>
        </label>
        {form.capitalize && (
          <div className="flex items-center gap-2 pl-6">
            <span className="text-xs text-muted-foreground">{hi ? 'भुगतान विधि' : 'Paid via'}:</span>
            <select value={form.capitalizeMode} onChange={e => setForm(f => ({ ...f, capitalizeMode: e.target.value as 'cash' | 'bank' }))} className="h-8 rounded-md border border-input bg-background px-2 text-sm">
              <option value="cash">{hi ? 'नकद' : 'Cash'}</option>
              <option value="bank">{hi ? 'बैंक' : 'Bank'}</option>
            </select>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">{hi ? 'पुरानी/opening संपत्ति के लिए unchecked रखें (सिर्फ़ रजिस्टर, कोई वाउचर नहीं)।' : 'Leave unchecked for opening/historical assets (register only, no voucher).'}</p>
      </div>
    )}

    <div className="flex justify-end gap-2 pt-2">
      <Button type="button" variant="outline" onClick={onCancel}>{hi ? 'रद्द' : 'Cancel'}</Button>
      <Button type="submit">{hi ? 'सहेजें' : 'Save'}</Button>
    </div>
  </form>
);

const AssetRegister: React.FC = () => {
  const { language } = useLanguage();
  const { assets, addAsset, updateAsset, disposeAsset, deleteAsset, postDepreciation, addVoucher, accounts, vouchers, society, getAssetRegisterReconciliation } = useData();
  const { toast } = useToast();
  const hi = language === 'hi';

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editAsset, setEditAsset] = useState<Asset | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  // ECR-15: dispose dialog
  const [disposeTarget, setDisposeTarget] = useState<Asset | null>(null);
  const [disposeProceeds, setDisposeProceeds] = useState('');
  const [disposeMode, setDisposeMode] = useState<'cash' | 'bank'>('cash');
  const [disposeDate, setDisposeDate] = useState(todayStr());
  const [form, setForm] = useState(EMPTY_FORM);
  const [isPosting, setIsPosting] = useState(false);

  const currentFY = society.financialYear;

  const fmt = (n: number) => new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);

  // Accumulated depreciation across all FYs up to and including currentFY
  const calcAccumDep = (asset: Asset): number => {
    if (!asset.depreciationRate || !DEP_ACCOUNTS[asset.category]) return 0;
    const fyParts = currentFY.split('-');
    if (fyParts.length !== 2) return 0;
    const fyStartYear = parseInt(fyParts[0]);
    const purchaseYear = new Date(asset.purchaseDate).getFullYear();
    const purchaseMonth = new Date(asset.purchaseDate).getMonth(); // 0-indexed
    // Earliest FY is the one containing the purchase date
    const firstFYStart = purchaseMonth >= 3 ? purchaseYear : purchaseYear - 1;
    let totalDep = 0;
    for (let yr = firstFYStart; yr <= fyStartYear; yr++) {
      const fy = `${yr}-${String(yr + 1).slice(-2)}`;
      const dep = asset.depreciationMethod === 'WDV'
        ? calcWDVDepreciation(asset, fy, totalDep)
        : calcSLMDepreciation(asset, fy);
      totalDep += dep;
      if (totalDep >= asset.cost) { totalDep = asset.cost; break; }
    }
    return Math.round(totalDep * 100) / 100;
  };

  const calcBookValue = (asset: Asset): number => Math.max(0, asset.cost - calcAccumDep(asset));

  // Depreciation for the current financial year only
  const calcCurrentFYDep = (asset: Asset): number => {
    if (!asset.depreciationRate || !DEP_ACCOUNTS[asset.category]) return 0;
    const fyParts = currentFY.split('-');
    if (fyParts.length !== 2) return 0;
    const fyStartYear = parseInt(fyParts[0]);
    // Prior FYs accumulated dep (WDV needs this)
    let priorDep = 0;
    if (asset.depreciationMethod === 'WDV') {
      const purchaseYear = new Date(asset.purchaseDate).getFullYear();
      const purchaseMonth = new Date(asset.purchaseDate).getMonth();
      const firstFYStart = purchaseMonth >= 3 ? purchaseYear : purchaseYear - 1;
      for (let yr = firstFYStart; yr < fyStartYear; yr++) {
        const fy = `${yr}-${String(yr + 1).slice(-2)}`;
        priorDep += calcWDVDepreciation(asset, fy, priorDep);
        if (priorDep >= asset.cost) { priorDep = asset.cost; break; }
      }
    }
    return asset.depreciationMethod === 'WDV'
      ? calcWDVDepreciation(asset, currentFY, priorDep)
      : calcSLMDepreciation(asset, currentFY);
  };

  const filtered = assets.filter(a => {
    const matchSearch = a.name.toLowerCase().includes(search.toLowerCase()) || a.assetNo.toLowerCase().includes(search.toLowerCase());
    const matchCat = catFilter === 'all' || a.category === catFilter;
    return matchSearch && matchCat;
  });

  const totalCost = assets.reduce((s, a) => s + a.cost, 0);
  const totalBookValue = assets.reduce((s, a) => s + calcBookValue(a), 0);
  const totalDepreciation = totalCost - totalBookValue;
  const activeCount = assets.filter(a => a.status === 'active').length;

  const handlePostDepreciation = () => {
    setIsPosting(true);
    setTimeout(() => {
      const result = postDepreciation();
      setIsPosting(false);
      if (result.posted === 0) {
        toast({ title: hi ? 'कोई ह्रास नहीं जोड़ा गया' : 'No depreciation posted', description: hi ? `${result.skipped} संपत्तियां छोड़ी गईं (पहले से पोस्ट/शून्य दर/भूमि)` : `${result.skipped} assets skipped (already posted / zero rate / Land)` });
      } else {
        toast({ title: hi ? `ह्रास पोस्ट हुआ — ${result.posted} संपत्तियां` : `Depreciation posted — ${result.posted} asset(s)`, description: hi ? `वित्तीय वर्ष ${currentFY} के लिए जर्नल एंट्रियां बनाई गईं` : `Journal entries created for FY ${currentFY}` });
      }
    }, 100);
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name || !form.cost || !form.purchaseDate) {
      toast({ title: hi ? 'कृपया आवश्यक फ़ील्ड भरें' : 'Please fill required fields', variant: 'destructive' });
      return;
    }
    addAsset({
      name: form.name,
      category: form.category,
      purchaseDate: form.purchaseDate,
      cost: Number(form.cost),
      depreciationRate: Number(form.depreciationRate) || 0,
      depreciationMethod: form.depreciationMethod,
      usefulLife: Number(form.usefulLife) || undefined,
      residualValue: Number(form.residualValue) || 0,
      location: form.location,
      description: form.description,
      status: form.status,
    }, { capitalize: form.capitalize, mode: form.capitalizeMode });
    toast({ title: hi ? 'संपत्ति जोड़ी गई' : 'Asset added' });
    setForm(EMPTY_FORM);
    setIsAddOpen(false);
  };

  const handleEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAsset) return;

    const wasActive = editAsset.status === 'active';
    const nowDisposed = form.status === 'disposed';

    updateAsset(editAsset.id, {
      name: form.name,
      category: form.category,
      purchaseDate: form.purchaseDate,
      cost: Number(form.cost),
      depreciationRate: Number(form.depreciationRate) || 0,
      depreciationMethod: form.depreciationMethod,
      usefulLife: Number(form.usefulLife) || undefined,
      residualValue: Number(form.residualValue) || 0,
      location: form.location,
      description: form.description,
      status: form.status,
      disposalDate: form.disposalDate || undefined,
      saleProceeds: Number(form.saleProceeds) || 0,
    });

    // C2/C3: Post disposal journal when asset changes from active → disposed
    if (wasActive && nowDisposed && addVoucher) {
      const cost = Number(form.cost);
      const proceeds = Number(form.saleProceeds) || 0;
      const accumDep = calcAccumDep(editAsset);
      const bookValue = Math.max(0, cost - accumDep);
      const profitLoss = proceeds - bookValue;
      // This chart's own ledgers for the category (lib/assetHeads) — the conventional ids mean other heads in the
      // dairy / housing / sugar charts. Unresolved ⇒ no journal, and the user is told which ledger to create.
      const heads = resolveAssetHeads(editAsset.category, accounts);
      const assetAccountId = heads.costId;
      const depAcc = DEP_ACCOUNTS[editAsset.category] && (accumDep <= 0 || heads.accumId) ? { accumId: heads.accumId ?? '' } : null;
      if (DEP_ACCOUNTS[editAsset.category] && (!assetAccountId || !depAcc)) {
        const missing: AssetHeadKind[] = [...(!assetAccountId ? ['cost' as const] : []), ...(!depAcc ? ['accumDep' as const] : [])];
        toast({
          title: hi ? 'निपटान की entry नहीं बनी' : 'Disposal journal not posted',
          description: hi
            ? `इस chart में ये खाते नहीं हैं — ${missingAssetHeadsText(editAsset.category, missing, true)}। Ledger Heads में बनाकर निपटान की journal entry हाथ से करें।`
            : `This chart has no ledger for — ${missingAssetHeadsText(editAsset.category, missing, false)}. Create it in Ledger Heads and post the disposal journal by hand.`,
          variant: 'destructive', duration: 12000,
        });
      }

      if (depAcc && assetAccountId) {
        const lines: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number }[] = [];
        const lid = () => crypto.randomUUID?.() || Math.random().toString(36).slice(2, 10);

        // Dr Accumulated Depreciation (reverse)
        if (accumDep > 0) lines.push({ id: lid(), accountId: depAcc.accumId, type: 'Dr', amount: accumDep });
        // Dr Cash/Bank (sale proceeds)
        if (proceeds > 0) lines.push({ id: lid(), accountId: '3301', type: 'Dr', amount: proceeds });
        // Dr Loss on Sale (if loss)
        if (profitLoss < 0) lines.push({ id: lid(), accountId: '5406', type: 'Dr', amount: Math.abs(profitLoss) });
        // Cr Fixed Asset (remove from books at cost)
        lines.push({ id: lid(), accountId: assetAccountId, type: 'Cr', amount: cost });
        // Cr Profit on Sale (if profit)
        // A PACS credits its Capital Reserve (NABARD CAS); every other chart 4410 — see disposalGainAccountId.
        if (profitLoss > 0) lines.push({ id: lid(), accountId: disposalGainAccountId(accounts), type: 'Cr', amount: profitLoss });

        const dv = addVoucher({
          type: 'journal',
          date: form.disposalDate || todayStr(),
          debitAccountId: lines.find(l => l.type === 'Dr')?.accountId || '',
          creditAccountId: lines.find(l => l.type === 'Cr')?.accountId || '',
          amount: cost,
          narration: `Asset Disposal: ${editAsset.name} (${editAsset.assetNo}) — ${profitLoss >= 0 ? 'Profit' : 'Loss'} Rs. ${Math.abs(profitLoss).toFixed(2)}`,
          lines,
          createdBy: 'System',
        });
        if (!dv?.id) {
          // RULE 1: no disposal journal ⇒ the asset must not show as disposed — put it back.
          updateAsset(editAsset.id, { status: editAsset.status, disposalDate: editAsset.disposalDate, saleProceeds: editAsset.saleProceeds });
          toast({ title: hi ? 'निपटान पोस्ट नहीं हुआ' : 'Disposal NOT posted', description: hi ? 'वाउचर नहीं बना — ऊपर वाला संदेश देखें (अनुमति / FY लॉक / प्लान)। संपत्ति पहले जैसी (सक्रिय) रखी गई।' : 'No voucher was created — see the message above (permission / FY lock / plan). The asset was kept as it was.', variant: 'destructive', duration: 10000 });
          setEditAsset(null);
          return;
        }

        toast({
          title: hi ? 'निपटान जर्नल पोस्ट किया गया' : 'Disposal journal posted',
          description: hi
            ? `${profitLoss >= 0 ? 'लाभ' : 'हानि'}: Rs. ${Math.abs(profitLoss).toFixed(2)}`
            : `${profitLoss >= 0 ? 'Profit' : 'Loss'} on sale: Rs. ${Math.abs(profitLoss).toFixed(2)}`,
        });
      }
    }

    toast({ title: hi ? 'संपत्ति अपडेट की गई' : 'Asset updated' });
    setEditAsset(null);
  };

  const openEdit = (a: Asset) => {
    setEditAsset(a);
    setForm({
      name: a.name,
      category: a.category,
      purchaseDate: a.purchaseDate,
      cost: String(a.cost),
      depreciationRate: String(a.depreciationRate),
      depreciationMethod: a.depreciationMethod ?? 'SLM',
      usefulLife: a.usefulLife ? String(a.usefulLife) : '',
      residualValue: a.residualValue ? String(a.residualValue) : '',
      location: a.location,
      description: a.description,
      status: a.status,
      disposalDate: a.disposalDate || '',
      saleProceeds: a.saleProceeds ? String(a.saleProceeds) : '',
      // Editing an existing asset never re-posts an acquisition voucher (that is for new purchases),
      // so these stay at their off defaults — also completes the form shape (EMPTY_FORM parity).
      capitalize: false,
      capitalizeMode: 'cash' as 'cash' | 'bank',
    });
  };

  const catLabel: Record<AssetCategory, string> = {
    Land: hi ? 'भूमि' : 'Land',
    Building: hi ? 'भवन' : 'Building',
    Furniture: hi ? 'फर्नीचर' : 'Furniture',
    Equipment: hi ? 'उपकरण' : 'Equipment',
    Vehicle: hi ? 'वाहन' : 'Vehicle',
    Computer: hi ? 'कंप्यूटर' : 'Computer',
    Other: hi ? 'अन्य' : 'Other',
  };

  const assetRecon = getAssetRegisterReconciliation();   // ECR-05: register cost vs fixed-asset ledger
  const rateDeviations = assetRateDeviations(assets);     // ECR-15: assets off the standard depreciation rate
  // ECR-15: acquisitions whose voucher is still pending maker-checker approval (not yet in the ledger).
  const pendingVoucherIds = new Set(vouchers.filter(v => !v.isDeleted && v.approvalStatus === 'pending').map(v => v.id));
  const capexPending = capexPendingAssets(assets, pendingVoucherIds);
  const capexPendingIds = new Set(capexPending.map(a => a.id));

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Package className="h-7 w-7 text-primary" />
            {hi ? 'संपत्ति रजिस्टर' : 'Asset Register'}
          </h1>
          <p className="text-muted-foreground">{hi ? 'स्थायी संपत्तियां एवं ह्रास का विवरण (SLM पद्धति)' : 'Fixed assets & depreciation record (SLM method)'}</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button variant="outline" size="sm" className="gap-2" onClick={() => generateAssetRegisterPDF(assets, society)}>
            <Download className="h-4 w-4" />PDF
          </Button>
          <Button variant="outline" size="sm" className="gap-2 text-amber-700 border-amber-400 hover:bg-amber-50" onClick={handlePostDepreciation} disabled={isPosting}>
            <RefreshCw className={`h-4 w-4 ${isPosting ? 'animate-spin' : ''}`} />
            {hi ? `ह्रास पोस्ट करें (${currentFY})` : `Post Dep. (${currentFY})`}
          </Button>
          <Button size="sm" className="gap-2" onClick={() => { setForm(EMPTY_FORM); setIsAddOpen(true); }}>
            <Plus className="h-4 w-4" />{hi ? 'नई संपत्ति' : 'Add Asset'}
          </Button>
        </div>
      </div>

      {/* ECR-05: Register ↔ Ledger reconciliation banner */}
      <Card className={assetRecon.reconciled ? 'bg-success/10 border-success/20' : 'bg-destructive/10 border-destructive/30'}>
        <CardContent className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          {assetRecon.reconciled
            ? <span className="flex items-center gap-2 font-medium text-green-700"><CheckCircle className="h-4 w-4" />{hi ? 'रजिस्टर ↔ लेजर मिलान सही' : 'Register ↔ Ledger reconciled'}</span>
            : <span className="flex items-center gap-2 font-medium text-destructive"><AlertTriangle className="h-4 w-4" />{hi ? `रजिस्टर ↔ लेजर में अंतर: ${fmt(assetRecon.difference)}` : `Register ↔ Ledger drift: ${fmt(assetRecon.difference)}`}</span>}
          <span className="text-muted-foreground">{hi ? 'रजिस्टर लागत' : 'Register cost'}: <span className="font-medium text-foreground">{fmt(assetRecon.registerTotal)}</span></span>
          <span className="text-muted-foreground">{hi ? 'स्थायी-संपत्ति लेजर' : 'Fixed-asset ledger'}: <span className="font-medium text-foreground">{fmt(assetRecon.controlBalance)}</span></span>
          {rateDeviations.length > 0 && (
            <span className="flex items-center gap-1.5 text-amber-700" title={rateDeviations.map(d => (hi ? `${d.name}: ${d.rate}% (मानक ${d.standard}%)` : `${d.name}: ${d.rate}% (standard ${d.standard}%)`)).join('\n')}>
              <AlertTriangle className="h-3.5 w-3.5" />{hi ? `${rateDeviations.length} संपत्ति गैर-मानक ह्रास दर पर` : `${rateDeviations.length} asset(s) on a non-standard rate`}
            </span>
          )}
          {capexPending.length > 0 && (
            <span className="flex items-center gap-1.5 text-blue-700" title={hi ? 'इनका अधिग्रहण वाउचर अनुमोदन की प्रतीक्षा में है — अनुमोदन पर लेजर में पूँजीकृत होगा।' : 'Their acquisition voucher awaits approval — capitalized to the ledger on approval.'}>
              <Clock className="h-3.5 w-3.5" />{hi ? `${capexPending.length} अधिग्रहण capex-अनुमोदन की प्रतीक्षा में` : `${capexPending.length} acquisition(s) awaiting capex approval`}
            </span>
          )}
        </CardContent>
      </Card>

      {/* Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="bg-primary/10 border-primary/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल संपत्तियां' : 'Total Assets'}</p>
            <p className="text-2xl font-bold text-primary">{activeCount}</p>
          </CardContent>
        </Card>
        <Card className="bg-success/10 border-success/20">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल लागत' : 'Total Cost'}</p>
            <p className="text-lg font-bold text-success">{fmt(totalCost)}</p>
          </CardContent>
        </Card>
        <Card className="bg-amber-50 border-amber-200 dark:bg-amber-900/20 dark:border-amber-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'कुल ह्रास' : 'Total Depreciation'}</p>
            <p className="text-lg font-bold text-amber-700 dark:text-amber-300">{fmt(totalDepreciation)}</p>
          </CardContent>
        </Card>
        <Card className="bg-blue-50 border-blue-200 dark:bg-blue-900/20 dark:border-blue-700">
          <CardContent className="pt-4 pb-4">
            <p className="text-xs text-muted-foreground">{hi ? 'पुस्तक मूल्य' : 'Book Value'}</p>
            <p className="text-lg font-bold text-blue-700 dark:text-blue-300">{fmt(totalBookValue)}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder={hi ? 'संपत्ति खोजें...' : 'Search assets...'} value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={catFilter} onValueChange={setCatFilter}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{hi ? 'सभी श्रेणी' : 'All Categories'}</SelectItem>
            {CATEGORIES.map(c => <SelectItem key={c} value={c}>{catLabel[c]}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <Card className="shadow-card">
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{hi ? 'सं.' : 'No.'}</TableHead>
                <TableHead>{hi ? 'संपत्ति' : 'Asset'}</TableHead>
                <TableHead>{hi ? 'श्रेणी' : 'Category'}</TableHead>
                <TableHead>{hi ? 'पद्धति' : 'Method'}</TableHead>
                <TableHead>{hi ? 'क्रय तिथि' : 'Purchase Date'}</TableHead>
                <TableHead className="text-right">{hi ? 'लागत' : 'Cost'}</TableHead>
                <TableHead className="text-right">{hi ? 'ह्रास%' : 'Dep%'}</TableHead>
                <TableHead className="text-right">{hi ? `${currentFY} ह्रास` : `${currentFY} Dep.`}</TableHead>
                <TableHead className="text-right">{hi ? 'कुल ह्रास' : 'Acc. Dep.'}</TableHead>
                <TableHead className="text-right">{hi ? 'पुस्तक मूल्य' : 'Book Value'}</TableHead>
                <TableHead>{hi ? 'स्थिति' : 'Status'}</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} className="py-4">
                    {assets.length === 0 ? (
                      <EmptyState
                        icon={Package}
                        title={hi ? 'अभी कोई संपत्ति दर्ज नहीं' : 'No assets yet'}
                        description={hi ? 'भवन, फर्नीचर, वाहन जैसी स्थायी संपत्तियाँ यहाँ दिखेंगी। पहली संपत्ति जोड़कर शुरू करें।' : 'Fixed assets like buildings, furniture and vehicles appear here. Add the first one to begin.'}
                        actionLabel={hi ? 'नई संपत्ति जोड़ें' : 'Add first asset'}
                        onAction={() => { setForm(EMPTY_FORM); setIsAddOpen(true); }}
                      />
                    ) : (
                      <div className="text-center text-muted-foreground py-6">
                        <Package className="h-8 w-8 mx-auto mb-2 opacity-30" />
                        {hi ? 'खोज से कोई संपत्ति नहीं मिली' : 'No assets match your search'}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map(a => {
                  const accumDep   = calcAccumDep(a);
                  const bookValue  = Math.max(0, a.cost - accumDep);
                  const curFYDep   = calcCurrentFYDep(a);
                  const isPostedFY = a.depreciationPostedFY?.includes(currentFY);
                  return (
                    <TableRow key={a.id} className="hover:bg-muted/30">
                      <TableCell className="font-mono text-sm">{a.assetNo}</TableCell>
                      <TableCell>
                        <div className="font-medium flex items-center gap-1.5">{a.name}
                          {capexPendingIds.has(a.id) && (
                            <span className="inline-flex items-center gap-1 rounded bg-blue-100 text-blue-700 text-[10px] px-1.5 py-0.5" title={hi ? 'अधिग्रहण वाउचर अनुमोदन की प्रतीक्षा में' : 'Acquisition voucher awaiting approval'}>
                              <Clock className="h-3 w-3" />{hi ? 'capex लंबित' : 'capex pending'}
                            </span>
                          )}
                        </div>
                        {a.description && <div className="text-xs text-muted-foreground">{a.description}</div>}
                      </TableCell>
                      <TableCell>{catLabel[a.category]}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs font-mono">
                          {a.depreciationMethod ?? 'SLM'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{a.purchaseDate}</TableCell>
                      <TableCell className="text-right font-semibold">{fmt(a.cost)}</TableCell>
                      <TableCell className="text-right">{a.depreciationRate}%</TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          {curFYDep > 0 ? (
                            <>
                              <span className={isPostedFY ? 'text-green-600 font-medium' : 'text-amber-600'}>{fmt(curFYDep)}</span>
                              {isPostedFY && <CheckCircle className="h-3 w-3 text-green-600" />}
                            </>
                          ) : <span className="text-muted-foreground">—</span>}
                        </div>
                      </TableCell>
                      <TableCell className="text-right text-amber-600">{fmt(accumDep)}</TableCell>
                      <TableCell className="text-right font-bold text-blue-600 dark:text-blue-400">{fmt(bookValue)}</TableCell>
                      <TableCell>
                        <Badge variant={a.status === 'active' ? 'default' : 'secondary'}>
                          {a.status === 'active' ? (hi ? 'सक्रिय' : 'Active') : (hi ? 'निपटाया' : 'Disposed')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          {a.status === 'active' && (
                            <Button variant="ghost" size="icon" className="text-emerald-700 hover:bg-emerald-50" title={hi ? 'निपटान (बिक्री/scrap)' : 'Dispose (sell/scrap)'}
                              onClick={() => { setDisposeTarget(a); setDisposeProceeds(''); setDisposeMode('cash'); setDisposeDate(todayStr()); }}>
                              <Banknote className="h-4 w-4" />
                            </Button>
                          )}
                          <Button variant="ghost" size="icon" onClick={() => openEdit(a)}><Edit className="h-4 w-4" /></Button>
                          <Button variant="ghost" size="icon" className="text-destructive" onClick={() => setDeleteId(a.id)}><Trash2 className="h-4 w-4" /></Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
              {filtered.length > 0 && (
                <TableRow className="bg-muted/50 font-semibold">
                  <TableCell colSpan={5}>{hi ? 'कुल' : 'Total'}</TableCell>
                  <TableCell className="text-right">{fmt(filtered.reduce((s, a) => s + a.cost, 0))}</TableCell>
                  <TableCell></TableCell>
                  <TableCell className="text-right text-amber-600">{fmt(filtered.reduce((s, a) => s + calcCurrentFYDep(a), 0))}</TableCell>
                  <TableCell className="text-right text-amber-600">{fmt(filtered.reduce((s, a) => s + calcAccumDep(a), 0))}</TableCell>
                  <TableCell className="text-right text-blue-600">{fmt(filtered.reduce((s, a) => s + calcBookValue(a), 0))}</TableCell>
                  <TableCell colSpan={2}></TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Add Dialog */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'नई संपत्ति जोड़ें' : 'Add New Asset'}</DialogTitle>
          </DialogHeader>
          <AssetForm form={form} setForm={setForm} hi={hi} onSubmit={handleAdd} onCancel={() => { setIsAddOpen(false); setForm(EMPTY_FORM); }} showCapitalize />
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={!!editAsset} onOpenChange={open => !open && setEditAsset(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'संपत्ति संपादित करें' : 'Edit Asset'} — {editAsset?.assetNo}</DialogTitle>
          </DialogHeader>
          <AssetForm form={form} setForm={setForm} hi={hi} onSubmit={handleEdit} onCancel={() => setEditAsset(null)} />
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      <AlertDialog open={!!deleteId} onOpenChange={open => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{hi ? 'संपत्ति हटाएं?' : 'Delete asset?'}</AlertDialogTitle>
            <AlertDialogDescription>{hi ? 'यह कार्य वापस नहीं किया जा सकता।' : 'This action cannot be undone.'}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{hi ? 'रद्द' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive" onClick={() => { if (deleteId) { deleteAsset(deleteId); setDeleteId(null); toast({ title: hi ? 'हटाई गई' : 'Deleted' }); } }}>
              {hi ? 'हटाएं' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ECR-15: Dispose (sell/scrap) dialog */}
      <Dialog open={!!disposeTarget} onOpenChange={o => { if (!o) setDisposeTarget(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>{hi ? 'संपत्ति निपटान' : 'Dispose Asset'} — {disposeTarget?.assetNo}</DialogTitle></DialogHeader>
          {disposeTarget && (() => {
            const accumDep = calcAccumDep(disposeTarget);
            const wdv = Math.max(0, disposeTarget.cost - accumDep);
            const proceeds = Number(disposeProceeds) || 0;
            const gainLoss = proceeds - wdv;
            return (
              <div className="space-y-3">
                <div className="text-sm space-y-1 rounded-md bg-muted/40 p-2">
                  <div className="flex justify-between"><span className="text-muted-foreground">{hi ? 'लागत' : 'Cost'}</span><span>{fmt(disposeTarget.cost)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">{hi ? 'संचित ह्रास' : 'Accum. dep.'}</span><span>{fmt(accumDep)}</span></div>
                  <div className="flex justify-between font-medium"><span>{hi ? 'बही मूल्य (WDV)' : 'Book value (WDV)'}</span><span>{fmt(wdv)}</span></div>
                </div>
                <div>
                  <Label className="text-xs">{hi ? 'बिक्री राशि (scrap के लिए 0)' : 'Sale proceeds (0 for scrap)'}</Label>
                  <Input type="number" min="0" className="mt-1" value={disposeProceeds} onChange={e => setDisposeProceeds(e.target.value)} placeholder="0" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">{hi ? 'विधि' : 'Mode'}</Label>
                    <Select value={disposeMode} onValueChange={v => setDisposeMode(v as 'cash' | 'bank')}>
                      <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="cash">{hi ? 'नकद' : 'Cash'}</SelectItem><SelectItem value="bank">{hi ? 'बैंक' : 'Bank'}</SelectItem></SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">{hi ? 'तिथि' : 'Date'}</Label>
                    <Input type="date" className="mt-1" value={disposeDate} onChange={e => setDisposeDate(e.target.value)} />
                  </div>
                </div>
                <div className={`text-sm font-medium ${gainLoss >= 0 ? 'text-emerald-600' : 'text-destructive'}`}>
                  {gainLoss >= 0 ? (hi ? 'अनुमानित लाभ' : 'Estimated profit') : (hi ? 'अनुमानित हानि' : 'Estimated loss')}: {fmt(Math.abs(gainLoss))}
                </div>
                <p className="text-[11px] text-muted-foreground">{hi ? 'Dr नकद-बैंक + Dr संचित ह्रास; Cr संपत्ति; लाभ/हानि P&L में।' : 'Dr Cash-Bank + Dr Accum-Dep; Cr Asset; gain/loss to P&L.'}</p>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setDisposeTarget(null)}>{hi ? 'रद्द' : 'Cancel'}</Button>
                  <Button onClick={() => { if (disposeAsset(disposeTarget.id, { saleProceeds: proceeds, mode: disposeMode, date: disposeDate })) setDisposeTarget(null); }}>
                    {hi ? 'निपटान करें' : 'Dispose'}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AssetRegister;
