import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { isRoutableItemAccount } from '@/lib/itemAccountRouting';
import { LicenceExpiryBanner } from '@/components/marketing/LicenceExpiryBanner';
import { Link } from '@/components/LocalLink';
import { toUqc, unitLabel, unitOptions } from '@/lib/units';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { computeStockMap, computeStockValue, computeStockCostRate } from '@/lib/stockUtils';
import { toMinor, toRupees } from '@/lib/money';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { LinkedDeleteDialog } from '@/components/LinkedDeleteDialog';
import { HsnPicker } from '@/components/HsnPicker';
import type { EntityLink } from '@/types';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Boxes, Plus, Pencil, Trash2, Search, PackageMinus, PackagePlus, ScanLine, X, FileSpreadsheet, Download, RotateCcw, BookOpen } from 'lucide-react';
import { LedgerDialog } from '@/components/registers/LedgerDialog';
import { stockRegister } from '@/lib/registers/subsidiaryLedgers';
import { stockRegisterTable, stockSummaryTable } from '@/lib/registers/ledgerTables';
import { ledgerExcel, ledgerPdf } from '@/lib/registers/ledgerExport';
import EmptyState from '@/components/EmptyState';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import type { StockItem, StockMovement, LedgerAccount, StockAdjustmentReason } from '@/types';
import { DECREASE_REASONS, INCREASE_REASONS, reasonLabel, validateAdjustment, shortageAmount } from '@/lib/godownShortage';
import { useOpenOnNew } from '@/hooks/useOpenOnNew';

// ─── Unit definitions ──────────────────────────────────────────────────────────

// Units = the GST UQC codes (lib/units, sourced from the IRP master). A unit is stored as its code ('KGS'); an old
// item's 'kg' / an import's 'M.T' is read through toUqc, so nothing stored has to change.
type UnitKey = string;
const UNIT_GROUPS = unitOptions();

// ─── Movement type badge class ──────────────────────────────────────────────────

const MOVEMENT_BADGE: Record<StockMovement['type'], string> = {
  purchase: 'bg-green-100 text-green-700 border-green-200',
  sale: 'bg-orange-100 text-orange-700 border-orange-200',
  adjustment: 'bg-blue-100 text-blue-700 border-blue-200',
};

// ─── Empty forms ────────────────────────────────────────────────────────────────

const EMPTY_ITEM_FORM = {
  name: '',
  nameHi: '',
  unit: 'KGS' as UnitKey,
  openingStock: '',
  purchaseRate: '',
  saleRate: '',
  isActive: true,
  barcodeValue: '',
  stockGroup: '',
  salesAccountId: '',     // empty → '4101' default at posting time
  purchaseAccountId: '',  // empty → '5101' default at posting time
  hsnCode: '',            // optional at creation; required on GST invoice / GSTR-1
  sacCode: '',
  gstRate: '',            // '' = unset; suggested from the picked HSN/SAC code
};

const EMPTY_ADJUSTMENT_FORM = {
  itemId: '',
  qty: '',
  narration: '',
  reason: '' as StockAdjustmentReason | '',
  person: '',
  date: todayStr(),
};

// ─── Stock Group Field (with Add New mode) ──────────────────────────────────────

const StockGroupField: React.FC<{
  value: string;
  onChange: (v: string) => void;
  existingGroups: string[];
  hi: boolean;
}> = ({ value, onChange, existingGroups, hi }) => {
  const [isNewMode, setIsNewMode] = useState(false);

  if (existingGroups.length === 0 || isNewMode) {
    return (
      <div className="space-y-2">
        <Label>{hi ? 'माल समूह / श्रेणी' : 'Stock Group / Category'}</Label>
        <div className="flex gap-2">
          <Input
            value={value}
            onChange={e => onChange(e.target.value)}
            placeholder={hi ? 'नया समूह नाम लिखें' : 'Type new group name'}
            autoFocus={isNewMode}
          />
          {existingGroups.length > 0 && (
            <button
              type="button"
              onClick={() => { setIsNewMode(false); onChange(''); }}
              className="text-xs text-muted-foreground hover:text-foreground whitespace-nowrap px-2 border rounded"
            >
              {hi ? '← वापस' : '← Back'}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <Label>{hi ? 'माल समूह / श्रेणी' : 'Stock Group / Category'}</Label>
      <select
        value={value}
        onChange={e => {
          if (e.target.value === '__new__') {
            setIsNewMode(true);
            onChange('');
          } else {
            onChange(e.target.value);
          }
        }}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="">{hi ? '— समूह चुनें —' : '— Select Group —'}</option>
        {existingGroups.map(g => (
          <option key={g} value={g}>{g}</option>
        ))}
        <option value="__new__">{hi ? '+ नया समूह जोड़ें' : '+ Add New Group'}</option>
      </select>
    </div>
  );
};

// ─── ItemForm component (outside Inventory to prevent remount on re-render) ────

interface ItemFormProps {
  itemForm: typeof EMPTY_ITEM_FORM;
  setItemForm: (v: typeof EMPTY_ITEM_FORM | ((prev: typeof EMPTY_ITEM_FORM) => typeof EMPTY_ITEM_FORM)) => void;
  hi: boolean;
  onSubmit: () => void;
  submitLabel: string;
  onCancel: () => void;
  existingGroups?: string[];
  salesAccounts?: { id: string; name: string; nameHi: string }[];
  purchaseAccounts?: { id: string; name: string; nameHi: string }[];
  onRequestCreateAccount?: (kind: 'sales' | 'purchase') => void;
}

const ItemForm: React.FC<ItemFormProps> = ({ itemForm, setItemForm, hi, onSubmit, submitLabel, onCancel, existingGroups = [], salesAccounts = [], purchaseAccounts = [], onRequestCreateAccount }) => (
  <form onSubmit={e => e.preventDefault()} className="space-y-4">
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div className="space-y-2">
        <Label>
          {hi ? 'नाम (अंग्रेजी)' : 'Name (English)'} <span className="text-destructive">*</span>
        </Label>
        <Input
          value={itemForm.name}
          onChange={e => setItemForm(f => ({ ...f, name: e.target.value }))}
          placeholder="e.g. Wheat"
          required
        />
      </div>
      <div className="space-y-2">
        <Label>{hi ? 'नाम (हिंदी)' : 'Name (Hindi)'}</Label>
        <Input
          value={itemForm.nameHi}
          onChange={e => setItemForm(f => ({ ...f, nameHi: e.target.value }))}
          placeholder={hi ? 'जैसे गेहूं' : 'e.g. गेहूं'}
        />
      </div>
    </div>
    <div className="space-y-2">
      <Label>
        {hi ? 'इकाई' : 'Unit'} <span className="text-destructive">*</span>
      </Label>
      <Select
        value={itemForm.unit}
        onValueChange={val => setItemForm(f => ({ ...f, unit: val as UnitKey }))}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-h-80">
          <SelectGroup>
            <SelectLabel>{hi ? 'आम इकाइयाँ' : 'Common units'}</SelectLabel>
            {UNIT_GROUPS.common.map(u => <SelectItem key={u.code} value={u.code}>{hi ? `${u.hi} (${u.code})` : `${u.en} (${u.code})`}</SelectItem>)}
          </SelectGroup>
          <SelectGroup>
            <SelectLabel>{hi ? 'सभी GST इकाइयाँ (UQC)' : 'All GST units (UQC)'}</SelectLabel>
            {UNIT_GROUPS.rest.map(u => <SelectItem key={u.code} value={u.code}>{hi ? `${u.hi} (${u.code})` : `${u.en} (${u.code})`}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div className="space-y-2">
        <Label>{hi ? 'प्रारंभिक स्टॉक' : 'Opening Stock'}</Label>
        <Input
          type="number"
          min="0"
          value={itemForm.openingStock}
          onChange={e => setItemForm(f => ({ ...f, openingStock: e.target.value }))}
          placeholder="0"
        />
      </div>
      <div className="space-y-2">
        <Label>
          {hi ? 'खरीद दर (₹)' : 'Purchase Rate (₹)'} <span className="text-destructive">*</span>
        </Label>
        <Input
          type="number"
          min="0"
          value={itemForm.purchaseRate}
          onChange={e => setItemForm(f => ({ ...f, purchaseRate: e.target.value }))}
          placeholder="0"
        />
      </div>
      <div className="space-y-2">
        <Label>{hi ? 'बिक्री दर (₹)' : 'Sale Rate (₹)'}</Label>
        <Input
          type="number"
          min="0"
          value={itemForm.saleRate}
          onChange={e => setItemForm(f => ({ ...f, saleRate: e.target.value }))}
          placeholder="0"
        />
      </div>
    </div>
    <StockGroupField
      value={itemForm.stockGroup}
      onChange={v => setItemForm(f => ({ ...f, stockGroup: v }))}
      existingGroups={existingGroups}
      hi={hi}
    />

    {/* Sales / Purchase ledger account routing — controls which TB / Trading A/c line
        this item posts to. Default ('— Auto —') = '4101' / '5101'. */}
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg border bg-blue-50/40 dark:bg-blue-950/20">
      <div className="space-y-2">
        <Label className="text-xs font-semibold uppercase text-blue-900 dark:text-blue-200">
          {hi ? 'बिक्री खाता' : 'Sales A/c'}
          <span className="ml-2 text-[10px] font-normal text-red-600">{hi ? 'आवश्यक *' : 'Required *'}</span>
        </Label>
        <select
          value={itemForm.salesAccountId || ''}
          onChange={e => {
            const v = e.target.value;
            if (v === '__create__') { onRequestCreateAccount?.('sales'); return; }
            setItemForm(f => ({ ...f, salesAccountId: v }));
          }}
          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{hi ? '— बिक्री खाता चुनें —' : '— Select Sales A/c —'}</option>
          {salesAccounts.map(a => (
            <option key={a.id} value={a.id}>{a.id.length <= 6 ? `${a.id} — ` : ''}{hi ? (a.nameHi || a.name) : a.name}</option>
          ))}
          <option value="__create__">{hi ? '+ नया बिक्री खाता बनाएँ…' : '+ Create new Sales A/c…'}</option>
        </select>
      </div>
      <div className="space-y-2">
        <Label className="text-xs font-semibold uppercase text-blue-900 dark:text-blue-200">
          {hi ? 'खरीद खाता' : 'Purchase A/c'}
          <span className="ml-2 text-[10px] font-normal text-red-600">{hi ? 'आवश्यक *' : 'Required *'}</span>
        </Label>
        <select
          value={itemForm.purchaseAccountId || ''}
          onChange={e => {
            const v = e.target.value;
            if (v === '__create__') { onRequestCreateAccount?.('purchase'); return; }
            setItemForm(f => ({ ...f, purchaseAccountId: v }));
          }}
          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{hi ? '— खरीद खाता चुनें —' : '— Select Purchase A/c —'}</option>
          {purchaseAccounts.map(a => (
            <option key={a.id} value={a.id}>{a.id.length <= 6 ? `${a.id} — ` : ''}{hi ? (a.nameHi || a.name) : a.name}</option>
          ))}
          <option value="__create__">{hi ? '+ नया खरीद खाता बनाएँ…' : '+ Create new Purchase A/c…'}</option>
        </select>
      </div>
      <p className="sm:col-span-2 text-[11px] text-blue-800/80 dark:text-blue-200/80">
        {hi
          ? 'हर वस्तु को उसका बिक्री खाता और खरीद खाता (group) देना अनिवार्य है — जैसे "गेहूँ" → बिक्री 4103 / खरीद 5112। इसी से वह सही समूह में दिखती है और गतिविधि-वार व्यापार खाता (NCDC अनुलग्नक V) बनता है। बिना खाते वाली वस्तु की बिक्री/खरीद पोस्ट नहीं होगी।'
          : 'Assigning both a Sales A/c and a Purchase A/c (group) to every item is mandatory — e.g. "Wheat" → Sales 4103 / Purchase 5112 — so it shows under the right group and feeds activity-wise Trading Accounts (NCDC Annexure V). Sales or purchases of an item without the relevant A/c will be blocked.'}
      </p>
    </div>

    <HsnPicker
      value={{ hsnCode: itemForm.hsnCode, sacCode: itemForm.sacCode, gstRate: itemForm.gstRate }}
      onChange={patch => setItemForm(f => ({ ...f, ...patch }))}
      hi={hi}
    />

    <div className="space-y-2">
      <Label>{hi ? 'बारकोड / EAN' : 'Barcode / EAN'}</Label>
      <Input
        value={itemForm.barcodeValue}
        onChange={e => setItemForm(f => ({ ...f, barcodeValue: e.target.value }))}
        placeholder="e.g. 8901234567890"
      />
    </div>
    <div className="flex items-center gap-3">
      <Switch
        id="item-active"
        checked={itemForm.isActive}
        onCheckedChange={val => setItemForm(f => ({ ...f, isActive: val }))}
      />
      <Label htmlFor="item-active">{hi ? 'सक्रिय' : 'Active'}</Label>
    </div>

    <div className="flex gap-2 justify-end pt-2">
      <Button variant="outline" type="button" onClick={onCancel}>
        {hi ? 'रद्द करें' : 'Cancel'}
      </Button>
      <Button type="button" onClick={onSubmit}>{submitLabel}</Button>
    </div>
  </form>
);

// ─── Barcode scan modal ────────────────────────────────────────────────────────
interface BarcodeScanModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  hi: boolean;
}
const BarcodeScanModal: React.FC<BarcodeScanModalProps> = ({ open, onClose, onDetected, hi }) => {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const rafRef = React.useRef<number>(0);
  const [supported] = React.useState(() => 'BarcodeDetector' in window);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (!open || !supported) return;
    let detector: any;
    (async () => {
      try {
        detector = new (window as any).BarcodeDetector({ formats: ['ean_13', 'ean_8', 'code_128', 'qr_code', 'upc_a', 'upc_e', 'code_39'] });
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
        const scan = async () => {
          if (!videoRef.current) return;
          try {
            const results = await detector.detect(videoRef.current);
            if (results.length > 0) { onDetected(results[0].rawValue); return; }
          } catch { /* ignore frame errors */ }
          rafRef.current = requestAnimationFrame(scan);
        };
        rafRef.current = requestAnimationFrame(scan);
      } catch (e: any) { setError(e.message || 'Camera error'); }
    })();
    return () => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, [open, supported, onDetected]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl w-full max-w-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <span className="font-semibold text-sm flex items-center gap-2">
            <ScanLine className="h-4 w-4" />
            {hi ? 'बारकोड स्कैन करें' : 'Scan Barcode'}
          </span>
          <button onClick={onClose}><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4">
          {!supported ? (
            <p className="text-sm text-red-600">{hi ? 'यह ब्राउज़र बारकोड स्कैनिंग का समर्थन नहीं करता। Chrome 83+ उपयोग करें।' : 'BarcodeDetector not supported. Use Chrome 83+ or Edge.'}</p>
          ) : error ? (
            <p className="text-sm text-red-600">{error}</p>
          ) : (
            <>
              <video ref={videoRef} className="w-full rounded aspect-video bg-black object-cover" muted playsInline />
              <p className="text-xs text-muted-foreground mt-2 text-center">{hi ? 'कैमरे को बारकोड पर रखें' : 'Point camera at barcode to scan'}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// ─── Component ─────────────────────────────────────────────────────────────────

// ── Inline "create new Sales/Purchase ledger" with an optional new sub-group ───
// Posting always goes to a LEDGER (leaf); the group/sub-group is only for report
// hierarchy (group -> sub-group -> ledger), matching Tally's Ledger-under-Group model.
const AccountCreateDialog: React.FC<{
  open: boolean;
  kind: 'sales' | 'purchase';
  accounts: LedgerAccount[];
  addAccount: (data: Omit<LedgerAccount, 'id'>) => LedgerAccount;
  onSelect: (id: string) => void;
  onClose: () => void;
  hi: boolean;
}> = ({ open, kind, accounts, addAccount, onSelect, onClose, hi }) => {
  const rootId = kind === 'sales' ? '4100' : '5100';
  const acctType: LedgerAccount['type'] = kind === 'sales' ? 'income' : 'expense';
  const obType: 'credit' | 'debit' = kind === 'sales' ? 'credit' : 'debit';
  const subtype = kind === 'sales' ? 'trading_income' : 'direct_expense';

  const [name, setName] = useState('');
  const [parentId, setParentId] = useState(rootId);
  const [newSubgroup, setNewSubgroup] = useState('');

  useEffect(() => {
    if (open) { setName(''); setParentId(rootId); setNewSubgroup(''); }
  }, [open, rootId]);

  // All GROUPS in the subtree (root + sub-groups, any depth) for the parent picker.
  const groups = useMemo(() => {
    const out: { id: string; label: string }[] = [];
    const root = accounts.find(a => a.id === rootId);
    if (root) out.push({ id: root.id, label: (hi && root.nameHi) ? (root.nameHi || root.name) : root.name });
    const walk = (pid: string, depth: number) => {
      accounts.filter(a => a.parentId === pid && a.isGroup).forEach(a => {
        out.push({ id: a.id, label: `${'— '.repeat(depth)}${(hi && a.nameHi) ? (a.nameHi || a.name) : a.name}` });
        walk(a.id, depth + 1);
      });
    };
    walk(rootId, 1);
    return out;
  }, [accounts, rootId, hi]);

  const handleCreate = () => {
    if (!name.trim()) return;
    let targetParent = parentId;
    if (newSubgroup.trim()) {
      const grp = addAccount({
        name: newSubgroup.trim(), nameHi: newSubgroup.trim(), type: acctType,
        openingBalance: 0, openingBalanceType: obType, isGroup: true, parentId,
      });
      targetParent = grp.id;
    }
    const ledger = addAccount({
      name: name.trim(), nameHi: name.trim(), type: acctType,
      openingBalance: 0, openingBalanceType: obType, isGroup: false, parentId: targetParent, subtype,
    });
    onSelect(ledger.id);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {kind === 'sales' ? (hi ? 'नया बिक्री खाता' : 'New Sales A/c') : (hi ? 'नया खरीद खाता' : 'New Purchase A/c')}
          </DialogTitle>
          <DialogDescription>
            {hi
              ? 'पोस्टिंग खाते (ledger) में होगी; समूह केवल रिपोर्ट की व्यवस्था के लिए है।'
              : 'Posting goes to the ledger; the group is only for report grouping.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>{hi ? 'खाते का नाम' : 'Account name'} *</Label>
            <Input value={name} onChange={e => setName(e.target.value)}
              placeholder={hi ? 'जैसे: सरसों तेल बिक्री' : 'e.g. Mustard Oil Sales'} autoFocus />
          </div>
          <div className="space-y-1">
            <Label>{hi ? 'किस समूह में रखें' : 'Place under group'}</Label>
            <select value={parentId} onChange={e => setParentId(e.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
              {groups.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">
              {hi ? 'या ऊपर चुने समूह के अंदर नया उप-समूह बनाएँ (वैकल्पिक)' : 'Or create a new sub-group inside the selected group (optional)'}
            </Label>
            <Input value={newSubgroup} onChange={e => setNewSubgroup(e.target.value)}
              placeholder={hi ? 'नए उप-समूह का नाम' : 'New sub-group name'} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
            <Button onClick={handleCreate} disabled={!name.trim()}>{hi ? 'बनाएँ' : 'Create'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

const Inventory: React.FC = () => {
  const { language } = useLanguage();
  const {
    stockItems,
    stockMovements,
    reconciledStockMovements,
    accounts,
    addStockItem,
    updateStockItem,
    deleteStockItem,
    addStockMovement,
    recordStockShortage,
    employees,
    getEntityLinks,
    addAccount,
    society,
  } = useData();
  const [adjSaving, setAdjSaving] = useState(false);
  // Stock Register: item-wise inward / outward / balance from the SAME reconciled movements the
  // quantity column uses (RULE 2) — so the register's closing equals the Inventory figure.
  const registerTableOf = (it: StockItem) => stockRegisterTable(stockRegister(it, reconciledStockMovements), { itemCode: it.itemCode, name: it.name, unit: it.unit });
  const [registerItem, setRegisterItem] = useState<StockItem | null>(null);
  const registerTable = registerItem ? registerTableOf(registerItem) : null;
  // "All items" export = ONE summary table (one row per item, rate + value) — not one page per item.
  const allItemsSummary = () => [stockSummaryTable(
    stockItems.filter(i => i.isActive).map(it => ({ itemCode: it.itemCode, name: it.name, unit: it.unit, register: stockRegister(it, reconciledStockMovements) })),
    u => toUqc(u))];

  // Sales income accounts (parent 4100) and Purchases/Direct-expense accounts (parent 5100).
  // Shown in the per-item A/c dropdowns so user can route each stock item to its own ledger
  // line in Trial Balance / Trading A/c / I&E (e.g. Sugar → 4103, Fertilizer → 4101).
  // All leaf (postable) accounts ANYWHERE under a parent group (recursive), so
  // manually-created sub-accounts / sub-groups also appear in the dropdowns.
  const leafAccountsUnder = useCallback((rootId: string) => {
    const out: typeof accounts = [];
    const walk = (pid: string) => {
      accounts.filter(a => (a.parentId || '') === pid).forEach(a => {
        // Batch C: never offer 5150 "Closing Stock (Trading A/c)" — cost routed there left both statements.
        if (a.isGroup) walk(a.id); else if (isRoutableItemAccount(a)) out.push(a);
      });
    };
    walk(rootId);
    return out;
  }, [accounts]);

  const salesAccounts = useMemo(
    () => leafAccountsUnder('4100').map(a => ({ id: a.id, name: a.name, nameHi: a.nameHi })),
    [leafAccountsUnder],
  );
  const purchaseAccounts = useMemo(
    () => leafAccountsUnder('5100').map(a => ({ id: a.id, name: a.name, nameHi: a.nameHi })),
    [leafAccountsUnder],
  );

  // Which "+ create new account" dialog is open (triggered by the item dropdowns).
  const [creatorKind, setCreatorKind] = useState<'sales' | 'purchase' | null>(null);
  const { toast } = useToast();
  const hi = language === 'hi';

  // Item tab state
  const [itemSearch, setItemSearch] = useState('');
  const [unitFilter, setUnitFilter] = useState<'all' | UnitKey>('all');
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);
  const [showActiveOnly, setShowActiveOnly] = useState(false);
  const [isItemAddOpen, setIsItemAddOpen] = useState(false);
  useOpenOnNew(() => openAddItem());   // ＋ नई entry → माल
  const [editItem, setEditItem] = useState<StockItem | null>(null);
  const editItemRef = useRef<StockItem | null>(null);
  const [deleteGuard, setDeleteGuard] = useState<{ open: boolean; id: string; name: string; links: EntityLink[] }>({ open: false, id: '', name: '', links: [] });
  const [itemForm, setItemForm] = useState(EMPTY_ITEM_FORM);

  // Unique stock groups for dropdown (deduplicated, sorted)
  const existingGroups = useMemo(() => {
    const groups = new Set<string>();
    stockItems.forEach(item => { if (item.stockGroup && item.stockGroup !== 'General') groups.add(item.stockGroup); });
    return [...groups].sort();
  }, [stockItems]);

  // ── Stock Group Management ──────────────────────────────────────────────────
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<{ old: string; new: string } | null>(null);

  const handleRenameGroup = (oldName: string, newName: string) => {
    if (!newName.trim() || newName.trim() === oldName) return;
    const trimmed = newName.trim();
    // Check duplicate
    if (existingGroups.includes(trimmed)) {
      toast({ title: hi ? 'यह समूह पहले से मौजूद है' : 'This group already exists', variant: 'destructive' });
      return;
    }
    // Update all items in old group
    let count = 0;
    stockItems.forEach(item => {
      if (item.stockGroup === oldName) {
        updateStockItem(item.id, { stockGroup: trimmed });
        count++;
      }
    });
    toast({ title: hi ? `समूह का नाम बदला: ${count} वस्तुएं` : `Group renamed: ${count} items updated` });
    setEditingGroup(null);
  };

  const handleDeleteGroup = (groupName: string) => {
    let count = 0;
    stockItems.forEach(item => {
      if (item.stockGroup === groupName) {
        updateStockItem(item.id, { stockGroup: 'General' });
        count++;
      }
    });
    toast({ title: hi ? `समूह हटाया: ${count} वस्तुएं "General" में चली गईं` : `Group deleted: ${count} items moved to "General"` });
  };

  // Group-wise item counts
  const groupCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    stockItems.forEach(item => {
      const g = item.stockGroup || 'General';
      counts[g] = (counts[g] || 0) + 1;
    });
    return counts;
  }, [stockItems]);
  const itemFormRef = useRef(EMPTY_ITEM_FORM);
  const setItemFormWithRef = useCallback((updater: typeof EMPTY_ITEM_FORM | ((prev: typeof EMPTY_ITEM_FORM) => typeof EMPTY_ITEM_FORM)) => {
    setItemForm(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      itemFormRef.current = next;
      return next;
    });
  }, []);

  // ── Slice 2: group → item HSN/SAC/GST inheritance ───────────────────────────
  // A stock group's HSN is defined by convention — its existing items. Return the
  // group's most-common HSN/SAC code + GST rate so a new item can inherit it (a
  // 500-item society sets HSN once per group). Item can still override.
  const groupHsnDefault = useCallback((group: string): Partial<typeof EMPTY_ITEM_FORM> | null => {
    const g = group.trim();
    if (!g) return null;
    const sibs = stockItems.filter(s => (s.stockGroup || '') === g && (s.hsnCode || s.sacCode));
    if (sibs.length === 0) return null;
    // Most-common code (mode) wins; ties resolve to the first seen.
    const freq = new Map<string, { count: number; item: StockItem }>();
    for (const s of sibs) {
      const key = s.hsnCode ? `H:${s.hsnCode}` : `S:${s.sacCode}`;
      const cur = freq.get(key);
      if (cur) cur.count++; else freq.set(key, { count: 1, item: s });
    }
    let best: { count: number; item: StockItem } | null = null;
    for (const v of freq.values()) if (!best || v.count > best.count) best = v;
    if (!best) return null;
    const it = best.item;
    return {
      hsnCode: it.hsnCode || '',
      sacCode: it.sacCode || '',
      gstRate: it.gstRate != null ? String(it.gstRate) : '',
    };
  }, [stockItems]);

  // Apply inheritance while ADDING a new item: when the group changes and no HSN/SAC
  // has been entered yet, prefill from the group default (once — the empty-guard stops
  // re-fire and never overwrites a code the user chose).
  useEffect(() => {
    if (!isItemAddOpen) return;
    if (itemForm.hsnCode || itemForm.sacCode) return;
    const def = groupHsnDefault(itemForm.stockGroup);
    if (def && (def.hsnCode || def.sacCode)) {
      setItemFormWithRef(f => ({ ...f, ...def }));
      toast({
        title: hi ? 'HSN समूह से लिया गया' : 'HSN inherited from group',
        description: hi
          ? `"${itemForm.stockGroup}" समूह की सामान्य HSN/GST भर दी — ज़रूरत हो तो बदलें।`
          : `Filled this group's usual HSN/GST — change it if needed.`,
        duration: 5000,
      });
    }
  }, [itemForm.stockGroup, isItemAddOpen, itemForm.hsnCode, itemForm.sacCode, groupHsnDefault, setItemFormWithRef, hi, toast]);

  // Movement tab state
  const [movDateFrom, setMovDateFrom] = useState('');
  const [movDateTo, setMovDateTo] = useState('');
  const [movItemFilter, setMovItemFilter] = useState('all');
  const [movTypeFilter, setMovTypeFilter] = useState<'all' | StockMovement['type']>('all');
  const [isAdjustOpen, setIsAdjustOpen] = useState(false);
  const [adjForm, setAdjForm] = useState(EMPTY_ADJUSTMENT_FORM);

  // Formatters
  const fmt = (amount: number) =>
    new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(amount);


  // Compute current stock from movements (openingStock + purchases - sales/adjustments)
  // This is the authoritative quantity — same formula as Stock Valuation uses.
  const computedStockMap = useMemo(() => computeStockMap(stockItems, reconciledStockMovements), [stockItems, reconciledStockMovements]);

  // Derived data
  // Value at weighted-average COST from movements (RULE 2) — same as Stock Valuation /
  // Trading A/c / Balance Sheet — NOT the stale purchaseRate field (0 for some items).
  // ACTIVE items only — the same set as Stock Valuation / Closing Stock / Trading A/c (RULE 2); an inactive item that
  // still held stock made this card disagree with the closing stock in the books.
  const totalStockValue = stockItems.filter(item => item.isActive).reduce(
    (sum, item) => sum + computeStockValue(item, reconciledStockMovements),
    0,
  );
  const lowStockCount = stockItems.filter(item => item.isActive && (computedStockMap[item.id] ?? 0) < 5).length;

  const filteredItems = stockItems.filter(item => {
    const matchSearch =
      item.name.toLowerCase().includes(itemSearch.toLowerCase()) ||
      (item.nameHi && item.nameHi.includes(itemSearch)) ||
      item.itemCode.toLowerCase().includes(itemSearch.toLowerCase()) ||
      (item.barcodeValue && item.barcodeValue.includes(itemSearch));
    const matchUnit = unitFilter === 'all' || toUqc(item.unit) === unitFilter;
    const matchActive = !showActiveOnly || item.isActive;
    return matchSearch && matchUnit && matchActive;
  });

  const filteredMovements = stockMovements.filter(mov => {
    const matchItem = movItemFilter === 'all' || mov.itemId === movItemFilter;
    const matchType = movTypeFilter === 'all' || mov.type === movTypeFilter;
    const matchFrom = !movDateFrom || mov.date >= movDateFrom;
    const matchTo = !movDateTo || mov.date <= movDateTo;
    return matchItem && matchType && matchFrom && matchTo;
  });

  // Helpers
  const getUnitLabel = (unit: string) => unitLabel(unit, hi);

  const getMovTypeLabel = (type: StockMovement['type']) => {
    if (type === 'purchase') return hi ? 'खरीद' : 'Purchase';
    if (type === 'sale') return hi ? 'बिक्री' : 'Sale';
    return hi ? 'समायोजन' : 'Adjustment';
  };

  const getItemName = (itemId: string) => {
    const item = stockItems.find(i => i.id === itemId);
    return item ? (hi && item.nameHi ? (item.nameHi || item.name) : item.name) : '—';
  };

  // Item CRUD handlers
  const resetItemForm = () => { itemFormRef.current = EMPTY_ITEM_FORM; setItemForm(EMPTY_ITEM_FORM); };

  const openAddItem = () => {
    resetItemForm();
    setIsItemAddOpen(true);
  };

  const openEditItem = (item: StockItem) => {
    editItemRef.current = item;
    setEditItem(item);
    setItemFormWithRef({
      name: item.name,
      nameHi: item.nameHi || '',
      unit: item.unit ? toUqc(item.unit) : 'KGS',   // an old 'kg' opens as KGS and is saved as the code
      openingStock: String(item.openingStock ?? ''),
      purchaseRate: String(item.purchaseRate ?? ''),
      saleRate: String(item.saleRate ?? ''),
      isActive: item.isActive ?? true,
      barcodeValue: item.barcodeValue || '',
      stockGroup: item.stockGroup || '',
      salesAccountId: item.salesAccountId || '',
      purchaseAccountId: item.purchaseAccountId || '',
      hsnCode: item.hsnCode || '',
      sacCode: item.sacCode || '',
      gstRate: item.gstRate != null ? String(item.gstRate) : '',
    });
  };

  const handleAddItem = () => {
    if (!itemForm.name.trim() || !itemForm.unit) {
      toast({
        title: hi ? 'कृपया आवश्यक फ़ील्ड भरें' : 'Please fill required fields',
        variant: 'destructive',
      });
      return;
    }
    if (!itemForm.salesAccountId) {
      toast({
        title: hi ? 'बिक्री खाता आवश्यक है' : 'Sales A/c required',
        description: hi
          ? 'हर वस्तु को एक बिक्री खाता (group) देना अनिवार्य है — तभी उसकी बिक्री सही समूह में जाएगी।'
          : 'Every item must be assigned a Sales A/c (group) so its sales post to the correct group.',
        variant: 'destructive',
      });
      return;
    }
    if (!itemForm.purchaseAccountId) {
      toast({
        title: hi ? 'खरीद खाता आवश्यक है' : 'Purchase A/c required',
        description: hi
          ? 'हर वस्तु को एक खरीद खाता (group) देना अनिवार्य है — तभी उसकी खरीद सही समूह में जाएगी।'
          : 'Every item must be assigned a Purchase A/c (group) so its purchases post to the correct group.',
        variant: 'destructive',
      });
      return;
    }
    addStockItem({
      name: itemForm.name.trim(),
      nameHi: itemForm.nameHi.trim(),
      unit: itemForm.unit,
      openingStock: Number(itemForm.openingStock) || 0,
      currentStock: Number(itemForm.openingStock) || 0,
      purchaseRate: Number(itemForm.purchaseRate) || 0,
      saleRate: Number(itemForm.saleRate) || 0,
      isActive: itemForm.isActive,
      ...(itemForm.barcodeValue.trim() ? { barcodeValue: itemForm.barcodeValue.trim() } : {}),
      ...(itemForm.stockGroup.trim() ? { stockGroup: itemForm.stockGroup.trim() } : {}),
      ...(itemForm.salesAccountId ? { salesAccountId: itemForm.salesAccountId } : {}),
      ...(itemForm.purchaseAccountId ? { purchaseAccountId: itemForm.purchaseAccountId } : {}),
      ...(itemForm.hsnCode.trim() ? { hsnCode: itemForm.hsnCode.trim() } : {}),
      ...(itemForm.sacCode.trim() ? { sacCode: itemForm.sacCode.trim() } : {}),
      ...(itemForm.gstRate !== '' ? { gstRate: Number(itemForm.gstRate) || 0 } : {}),
    });
    toast({ title: hi ? 'वस्तु जोड़ी गई' : 'Item added successfully' });
    resetItemForm();
    setIsItemAddOpen(false);
  };

  const handleEditItem = useCallback(() => {
    const item = editItemRef.current;
    if (!item) { console.warn('handleEditItem: no editItem in ref'); return; }
    if (!itemFormRef.current.name.trim()) {
      toast({ title: hi ? 'नाम आवश्यक है' : 'Name is required', variant: 'destructive' });
      return;
    }
    if (!itemFormRef.current.salesAccountId) {
      toast({
        title: hi ? 'बिक्री खाता आवश्यक है' : 'Sales A/c required',
        description: hi
          ? 'हर वस्तु को एक बिक्री खाता (group) देना अनिवार्य है।'
          : 'Every item must be assigned a Sales A/c (group).',
        variant: 'destructive',
      });
      return;
    }
    if (!itemFormRef.current.purchaseAccountId) {
      toast({
        title: hi ? 'खरीद खाता आवश्यक है' : 'Purchase A/c required',
        description: hi
          ? 'हर वस्तु को एक खरीद खाता (group) देना अनिवार्य है।'
          : 'Every item must be assigned a Purchase A/c (group).',
        variant: 'destructive',
      });
      return;
    }
    const f = itemFormRef.current;
    updateStockItem(item.id, {
      name: f.name.trim(),
      nameHi: f.nameHi.trim(),
      unit: f.unit,
      openingStock: Number(f.openingStock) || 0,
      purchaseRate: Number(f.purchaseRate) || 0,
      saleRate: Number(f.saleRate) || 0,
      isActive: f.isActive,
      barcodeValue: f.barcodeValue.trim() || undefined,
      stockGroup: f.stockGroup.trim() || undefined,
      salesAccountId: f.salesAccountId || undefined,
      purchaseAccountId: f.purchaseAccountId || undefined,
      // Send trimmed strings (not undefined) so clearing an HSN/SAC persists to null too.
      hsnCode: f.hsnCode.trim(),
      sacCode: f.sacCode.trim(),
      gstRate: f.gstRate !== '' ? (Number(f.gstRate) || 0) : undefined,
    });
    toast({ title: hi ? 'वस्तु अपडेट की गई' : 'Item updated successfully' });
    editItemRef.current = null;
    setEditItem(null);
    resetItemForm();
  }, [updateStockItem, toast, hi]);

  const handleDeleteItemClick = (item: StockItem) => {
    const links = getEntityLinks('stockItem', item.id);
    setDeleteGuard({ open: true, id: item.id, name: `${item.name} (${item.itemCode})`, links });
  };

  // Adjustment handler
  const handleAdjustment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjForm.itemId || !adjForm.qty) {
      toast({
        title: hi ? 'वस्तु और मात्रा आवश्यक है' : 'Item and quantity are required',
        variant: 'destructive',
      });
      return;
    }
    const qty = Number(adjForm.qty);
    const item = stockItems.find(i => i.id === adjForm.itemId);
    if (!item) return;
    // Value the adjustment at current weighted-average cost (RULE 2), not the stale
    // purchaseRate field — so an adjustment doesn't dilute the item's stock value to 0.
    const adjRate = computeStockCostRate(item, reconciledStockMovements);
    const reason = adjForm.reason || undefined;
    const invalid = validateAdjustment({ qty, reason, person: adjForm.person, rate: adjRate }, hi);
    if (invalid) { toast({ title: invalid, variant: 'destructive' }); return; }
    if (reason === 'shortageRecoverable') {
      // HAFED 10.20: the voucher (Dr person / Cr Sales by Shortage) is saved first; the stock falls once it is in.
      setAdjSaving(true);
      const started = recordStockShortage({
        itemId: item.id, qty, rate: adjRate, date: adjForm.date, person: adjForm.person, narration: adjForm.narration || undefined,
        onDone: ok => { setAdjSaving(false); if (ok) { setAdjForm(EMPTY_ADJUSTMENT_FORM); setIsAdjustOpen(false); } },
      });
      if (!started) setAdjSaving(false);
      return;
    }
    addStockMovement({
      reason,
      date: adjForm.date,
      itemId: adjForm.itemId,
      type: 'adjustment',
      // Keep the SIGN: a negative qty must DECREASE stock. The canonical formula
      // (computeStock) keys increase/decrease off the stored sign — Math.abs() here
      // turned every "-5" decrease into a "+5" increase, overstating closing stock.
      qty,
      rate: adjRate,
      amount: Math.abs(qty) * adjRate,
      referenceNo: '',
      narration: adjForm.narration || reasonLabel(reason, hi),
    });
    // currentStock is recomputed authoritatively inside addStockMovement (from
    // openingStock + all movements, RULE 2) — no separate incremental update here,
    // which would re-introduce drift by adding to a possibly-stale cached value.
    toast({ title: hi ? 'समायोजन किया गया' : 'Adjustment recorded' });
    setAdjForm(EMPTY_ADJUSTMENT_FORM);
    setIsAdjustOpen(false);
  };

  // Stock Value is at weighted-average COST (RULE 2), so it is not "qty × master purchase rate" when
  // purchases came in at different prices — and an average like 1283.333… leaked into the export
  // unrounded (10266.666666…). Export the average cost rate as its own column, label the master rate
  // as such, and round money to paise.
  const r2 = (n: number) => toRupees(toMinor(n));
  const exportHeaders = ['Item Code', 'Name', 'Name (Hindi)', 'Unit', 'Opening Stock', 'Current Stock', 'Purchase Rate (Master)', 'Avg Cost Rate', 'Sale Rate', 'Stock Value (at Avg Cost)', 'Status', 'Barcode'];
  const exportRows = () => filteredItems.map(i => {
    const cs = computedStockMap[i.id] ?? 0;
    return [i.itemCode || '', i.name, i.nameHi || '', i.unit || '', i.openingStock || 0, cs,
      i.purchaseRate || 0, r2(computeStockCostRate(i, reconciledStockMovements)), i.saleRate || 0,
      r2(computeStockValue(i, reconciledStockMovements)), i.isActive ? 'Active' : 'Inactive', i.barcodeValue || ''];
  });
  const handleCSV = () => downloadCSV(exportHeaders, exportRows(), 'inventory.csv');
  const handleExcel = () => downloadExcelSingle(exportHeaders, exportRows(), 'inventory.xlsx', 'Inventory');

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <Boxes className="h-7 w-7 text-accent" />
          {hi ? 'माल भंडार' : 'Inventory'}
        </h1>
        <p className="text-muted-foreground text-sm">
          {hi ? 'स्टॉक वस्तुओं और आवाजाही का प्रबंधन' : 'Manage stock items and movements'}
        </p>
      </div>
      {/* E1: FCO authorisation / Form O expiring or lapsed — selling then contravenes the Order. */}
      <LicenceExpiryBanner hi={hi} />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-primary/10 border-primary/20">
          <CardContent className="pt-5">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-primary/20 flex items-center justify-center">
                <Boxes className="h-5 w-5 text-primary" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{hi ? 'कुल वस्तुएं' : 'Total Items'}</p>
                <p className="text-2xl font-bold">{stockItems.length}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="bg-green-50 border-green-200">
          <CardContent className="pt-5">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-green-100 flex items-center justify-center">
                <PackagePlus className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  {hi ? 'कुल स्टॉक मूल्य' : 'Total Stock Value'}
                </p>
                <p className="text-xl font-bold text-green-700">{fmt(totalStockValue)}</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className={cn('border', lowStockCount > 0 ? 'bg-red-50 border-red-200' : 'bg-muted/30')}>
          <CardContent className="pt-5">
            <div className="flex items-center gap-3">
              <div className={cn('h-10 w-10 rounded-lg flex items-center justify-center', lowStockCount > 0 ? 'bg-red-100' : 'bg-muted')}>
                <PackageMinus className={cn('h-5 w-5', lowStockCount > 0 ? 'text-red-600' : 'text-muted-foreground')} />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  {hi ? 'कम स्टॉक (<5)' : 'Low Stock (<5)'}
                </p>
                <p className={cn('text-2xl font-bold', lowStockCount > 0 ? 'text-red-700' : '')}>
                  {lowStockCount}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <Tabs defaultValue="items">
        <TabsList className="mb-4">
          <TabsTrigger value="items">
            {hi ? 'स्टॉक वस्तुएं' : 'Stock Items'}
          </TabsTrigger>
          <TabsTrigger value="movements">
            {hi ? 'स्टॉक आवाजाही' : 'Stock Movements'}
          </TabsTrigger>
        </TabsList>

        {/* ── TAB 1: Stock Items ── */}
        <TabsContent value="items" className="space-y-4">
          {/* Filter bar */}
          <Card>
            <CardContent className="pt-5">
              <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                <div className="relative flex-1 flex gap-2">
                  <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder={hi ? 'नाम, कोड या बारकोड से खोजें...' : 'Search by name, code or barcode...'}
                    value={itemSearch}
                    onChange={e => setItemSearch(e.target.value)}
                    className="pl-10"
                  />
                  </div>
                  <Button variant="outline" size="icon" title={hi ? 'बारकोड स्कैन करें' : 'Scan Barcode'} onClick={() => setShowBarcodeScanner(true)}>
                    <ScanLine className="h-4 w-4" />
                  </Button>
                </div>
                <Select
                  value={unitFilter}
                  onValueChange={val => setUnitFilter(val as 'all' | UnitKey)}
                >
                  <SelectTrigger className="w-full sm:w-44">
                    <SelectValue placeholder={hi ? 'इकाई फ़िल्टर' : 'Filter by unit'} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{hi ? 'सभी इकाइयां' : 'All Units'}</SelectItem>
                    {[...UNIT_GROUPS.common, ...UNIT_GROUPS.rest].map(u => (
                      <SelectItem key={u.code} value={u.code}>{hi ? `${u.hi} (${u.code})` : `${u.en} (${u.code})`}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-2">
                  <Switch
                    id="active-toggle"
                    checked={showActiveOnly}
                    onCheckedChange={setShowActiveOnly}
                  />
                  <Label htmlFor="active-toggle" className="text-sm cursor-pointer">
                    {hi ? 'केवल सक्रिय' : 'Active only'}
                  </Label>
                </div>
                <Button variant="outline" className="gap-2 shrink-0" onClick={() => setGroupDialogOpen(true)}>
                  <Boxes className="h-4 w-4" />
                  {hi ? 'समूह प्रबंधन' : 'Manage Groups'}
                </Button>
                <Button className="gap-2 shrink-0" onClick={openAddItem}>
                  <Plus className="h-4 w-4" />
                  {hi ? 'नई वस्तु' : 'Add Item'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Items Table */}
          <Card className="shadow-card">
            <CardHeader>
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-lg">
                  {hi ? 'वस्तु सूची' : 'Item List'}
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    ({filteredItems.length} {hi ? 'वस्तुएं' : 'items'})
                  </span>
                </CardTitle>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="gap-1" onClick={handleExcel}>
                    <FileSpreadsheet className="h-4 w-4" />
                    Excel
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1" onClick={handleCSV}>
                    <Download className="h-4 w-4" />
                    CSV
                  </Button>
                  {stockItems.length > 0 && (
                    <>
                      <Link to="/stock-valuation" className="text-xs text-primary underline self-center">{hi ? 'स्टॉक मूल्यांकन →' : 'Stock valuation →'}</Link>
                      <Button size="sm" variant="outline" className="gap-1" onClick={() => ledgerPdf(society, allItemsSummary(), 'STR', 'Stock_Register')}><BookOpen className="h-4 w-4" />{hi ? 'स्टॉक रजिस्टर PDF' : 'Stock Register PDF'}</Button>
                      <Button size="sm" variant="outline" className="gap-1" onClick={() => ledgerExcel(allItemsSummary(), 'Stock_Register', 'Stock Register')}><FileSpreadsheet className="h-4 w-4" />{hi ? 'स्टॉक रजिस्टर Excel' : 'Stock Register Excel'}</Button>
                    </>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {filteredItems.length === 0 ? (
                stockItems.length === 0 ? (
                  <EmptyState
                    icon={Boxes}
                    title={hi ? 'अभी कोई स्टॉक वस्तु नहीं' : 'No stock items yet'}
                    description={hi ? 'बिक्री/खरीद में इस्तेमाल होने वाली वस्तुएँ यहाँ दिखेंगी। पहली वस्तु जोड़कर शुरू करें।' : 'Items used in sales/purchases appear here. Add your first item to begin.'}
                    actionLabel={hi ? 'नई वस्तु जोड़ें' : 'Add first item'}
                    onAction={openAddItem}
                  />
                ) : (
                  <p className="text-center text-muted-foreground py-12">
                    {hi ? 'खोज से कोई वस्तु नहीं मिली' : 'No items match your search'}
                  </p>
                )
              ) : (
                <div className="rounded-lg border overflow-hidden overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/50">
                        <TableHead className="font-semibold">{hi ? 'कोड' : 'Item Code'}</TableHead>
                        <TableHead className="font-semibold">{hi ? 'नाम' : 'Name'}</TableHead>
                        <TableHead className="font-semibold">{hi ? 'इकाई' : 'Unit'}</TableHead>
                        <TableHead className="font-semibold text-right">
                          {hi ? 'प्रारंभिक स्टॉक' : 'Opening Stock'}
                        </TableHead>
                        <TableHead className="font-semibold text-right">
                          {hi ? 'वर्तमान स्टॉक' : 'Current Stock'}
                        </TableHead>
                        <TableHead className="font-semibold text-right">
                          <span title={hi ? 'सभी खरीदों की भारित औसत लागत — स्टॉक मूल्य इसी से बनता है' : 'Weighted-average cost of all purchases — stock value uses this'}>
                            {hi ? 'औसत लागत दर' : 'Avg Cost Rate'}
                          </span>
                        </TableHead>
                        <TableHead className="font-semibold text-right">
                          {hi ? 'बिक्री दर' : 'Sale Rate'}
                        </TableHead>
                        <TableHead className="font-semibold text-right">
                          {hi ? 'स्टॉक मूल्य' : 'Stock Value'}
                        </TableHead>
                        <TableHead className="font-semibold text-center">
                          {hi ? 'स्थिति' : 'Status'}
                        </TableHead>
                        <TableHead className="font-semibold text-center">
                          {hi ? 'क्रियाएं' : 'Actions'}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredItems.map(item => {
                        const effectiveStock = computedStockMap[item.id] ?? 0;
                        // Weighted-average cost rate so the row is self-consistent (rate × qty = value)
                        // and matches Stock Valuation / Trading A/c even when purchaseRate is 0/unset.
                        const costRate = computeStockCostRate(item, reconciledStockMovements);
                        const stockValue = effectiveStock * costRate;
                        const isLow = effectiveStock < 5;
                        return (
                          <TableRow key={item.id} className="hover:bg-muted/30">
                            <TableCell>
                              <Badge variant="outline" className="font-mono text-xs">
                                {item.itemCode}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div>
                                <p className="font-medium">{item.name}</p>
                                {item.nameHi && (
                                  <p className="text-xs text-muted-foreground">{item.nameHi}</p>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">
                              {getUnitLabel(item.unit)}
                            </TableCell>
                            <TableCell className="text-right">{item.openingStock ?? 0}</TableCell>
                            <TableCell className="text-right">
                              <span
                                className={cn(
                                  'font-semibold',
                                  isLow ? 'text-red-600' : 'text-foreground',
                                )}
                              >
                                {effectiveStock}
                                {isLow && (
                                  <span className="ml-1 text-xs text-red-500">
                                    {hi ? '(कम)' : '(Low)'}
                                  </span>
                                )}
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              {fmt(costRate)}
                              {/* The average differs from the master rate when purchases came in at different prices. */}
                              {(item.purchaseRate ?? 0) > 0 && Math.abs(costRate - (item.purchaseRate ?? 0)) >= 0.005 && (
                                <span className="block text-[11px] text-muted-foreground">
                                  {hi ? 'सूची दर' : 'Master'} {fmt(item.purchaseRate ?? 0)}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">{fmt(item.saleRate ?? 0)}</TableCell>
                            <TableCell className="text-right font-semibold">
                              {fmt(stockValue)}
                            </TableCell>
                            <TableCell className="text-center">
                              <Badge
                                variant={item.isActive ? 'default' : 'secondary'}
                                className={item.isActive ? 'bg-green-500 text-white text-xs' : 'text-xs'}
                              >
                                {item.isActive
                                  ? (hi ? 'सक्रिय' : 'Active')
                                  : (hi ? 'निष्क्रिय' : 'Inactive')}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-center gap-1">
                                {!item.isActive && (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-green-600 hover:text-green-700 hover:bg-green-50"
                                    onClick={() => { updateStockItem(item.id, { isActive: true }); toast({ title: hi ? 'वस्तु सक्रिय की गई' : 'Item reactivated' }); }}
                                    title={hi ? 'पुनः सक्रिय करें' : 'Reactivate'}
                                  >
                                    <RotateCcw className="h-4 w-4" />
                                  </Button>
                                )}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  onClick={() => setRegisterItem(item)}
                                  title={hi ? 'स्टॉक रजिस्टर' : 'Stock register'}
                                >
                                  <BookOpen className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  onClick={() => openEditItem(item)}
                                  title={hi ? 'संपादित करें' : 'Edit'}
                                >
                                  <Pencil className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                                  onClick={() => handleDeleteItemClick(item)}
                                  title={hi ? 'हटाएं' : 'Delete'}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── TAB 2: Stock Movements ── */}
        <TabsContent value="movements" className="space-y-4">
          {/* Movement filters */}
          <Card>
            <CardContent className="pt-5">
              <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center flex-wrap">
                <div className="flex gap-2 items-center">
                  <Label className="shrink-0 text-sm">{hi ? 'तिथि से' : 'From'}</Label>
                  <Input
                    type="date"
                    value={movDateFrom}
                    onChange={e => setMovDateFrom(e.target.value)}
                    className="w-36"
                  />
                </div>
                <div className="flex gap-2 items-center">
                  <Label className="shrink-0 text-sm">{hi ? 'तिथि तक' : 'To'}</Label>
                  <Input
                    type="date"
                    value={movDateTo}
                    onChange={e => setMovDateTo(e.target.value)}
                    className="w-36"
                  />
                </div>
                <Select value={movItemFilter} onValueChange={setMovItemFilter}>
                  <SelectTrigger className="w-full sm:w-44">
                    <SelectValue placeholder={hi ? 'वस्तु चुनें' : 'Select item'} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{hi ? 'सभी वस्तुएं' : 'All Items'}</SelectItem>
                    {stockItems.map(item => (
                      <SelectItem key={item.id} value={item.id}>
                        {hi && item.nameHi ? (item.nameHi || item.name) : item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={movTypeFilter}
                  onValueChange={val => setMovTypeFilter(val as 'all' | StockMovement['type'])}
                >
                  <SelectTrigger className="w-full sm:w-40">
                    <SelectValue placeholder={hi ? 'प्रकार चुनें' : 'Type'} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{hi ? 'सभी प्रकार' : 'All Types'}</SelectItem>
                    <SelectItem value="purchase">{hi ? 'खरीद' : 'Purchase'}</SelectItem>
                    <SelectItem value="sale">{hi ? 'बिक्री' : 'Sale'}</SelectItem>
                    <SelectItem value="adjustment">{hi ? 'समायोजन' : 'Adjustment'}</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  className="gap-2 shrink-0 ml-auto"
                  onClick={() => {
                    setAdjForm(EMPTY_ADJUSTMENT_FORM);
                    setIsAdjustOpen(true);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  {hi ? 'मैनुअल समायोजन' : 'Manual Adjustment'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Movements Table */}
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle className="text-lg">
                {hi ? 'स्टॉक आवाजाही' : 'Stock Movements'}
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  ({filteredMovements.length} {hi ? 'एंट्रियां' : 'entries'})
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {filteredMovements.length === 0 ? (
                <p className="text-center text-muted-foreground py-12">
                  {hi ? 'कोई डेटा नहीं' : 'No data available'}
                </p>
              ) : (
                <div className="rounded-lg border overflow-hidden overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/50">
                        <TableHead className="font-semibold">{hi ? 'तिथि' : 'Date'}</TableHead>
                        <TableHead className="font-semibold">{hi ? 'संदर्भ नं.' : 'Reference'}</TableHead>
                        <TableHead className="font-semibold">{hi ? 'वस्तु' : 'Item Name'}</TableHead>
                        <TableHead className="font-semibold text-center">{hi ? 'प्रकार' : 'Type'}</TableHead>
                        <TableHead className="font-semibold text-right">{hi ? 'मात्रा' : 'Qty'}</TableHead>
                        <TableHead className="font-semibold text-right">{hi ? 'दर' : 'Rate'}</TableHead>
                        <TableHead className="font-semibold text-right">{hi ? 'राशि' : 'Amount'}</TableHead>
                        <TableHead className="font-semibold">{hi ? 'विवरण' : 'Narration'}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredMovements.map(mov => (
                        <TableRow key={mov.id} className="hover:bg-muted/30">
                          <TableCell className="whitespace-nowrap text-sm">
                            {fmtDate(mov.date)}
                          </TableCell>
                          <TableCell>
                            {mov.referenceNo ? (
                              <Badge variant="outline" className="font-mono text-xs">
                                {mov.referenceNo}
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground text-xs">—</span>
                            )}
                          </TableCell>
                          <TableCell className="font-medium">{getItemName(mov.itemId)}</TableCell>
                          <TableCell className="text-center">
                            <Badge
                              variant="outline"
                              className={cn('text-xs', MOVEMENT_BADGE[mov.type])}
                            >
                              {getMovTypeLabel(mov.type)}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right font-semibold">{mov.qty}</TableCell>
                          <TableCell className="text-right">{fmt(mov.rate ?? 0)}</TableCell>
                          <TableCell className="text-right font-semibold">{fmt(mov.amount ?? 0)}</TableCell>
                          <TableCell className="text-sm text-muted-foreground max-w-[160px] truncate">
                            {mov.narration || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Add Item Dialog */}
      <Dialog
        open={isItemAddOpen}
        onOpenChange={o => {
          setIsItemAddOpen(o);
          if (!o) resetItemForm();
        }}
      >
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'नई स्टॉक वस्तु जोड़ें' : 'Add New Stock Item'}</DialogTitle>
            <DialogDescription>
              {hi ? 'वस्तु का विवरण भरें' : 'Fill in the item details'}
            </DialogDescription>
          </DialogHeader>
          <ItemForm
            itemForm={itemForm}
            setItemForm={setItemFormWithRef}
            hi={hi}
            onSubmit={handleAddItem}
            submitLabel={hi ? 'सहेजें' : 'Save'}
            onCancel={() => {
              setIsItemAddOpen(false);
              resetItemForm();
            }}
            existingGroups={existingGroups}
            salesAccounts={salesAccounts}
            purchaseAccounts={purchaseAccounts}
            onRequestCreateAccount={setCreatorKind}
          />
        </DialogContent>
      </Dialog>

      {/* Edit Item Dialog */}
      <Dialog
        open={!!editItem}
        onOpenChange={o => {
          if (!o) {
            setEditItem(null);
            resetItemForm();
          }
        }}
      >
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hi ? 'वस्तु संपादित करें' : 'Edit Stock Item'}</DialogTitle>
            <DialogDescription>
              {hi ? 'वस्तु का विवरण अपडेट करें' : 'Update item details'}
            </DialogDescription>
          </DialogHeader>
          <ItemForm
            itemForm={itemForm}
            setItemForm={setItemFormWithRef}
            hi={hi}
            onSubmit={handleEditItem}
            submitLabel={hi ? 'अपडेट करें' : 'Update'}
            onCancel={() => {
              setEditItem(null);
              resetItemForm();
            }}
            existingGroups={existingGroups}
            salesAccounts={salesAccounts}
            purchaseAccounts={purchaseAccounts}
            onRequestCreateAccount={setCreatorKind}
          />
        </DialogContent>
      </Dialog>

      {/* Inline create Sales/Purchase ledger (+ optional new sub-group) */}
      <AccountCreateDialog
        open={creatorKind !== null}
        kind={creatorKind ?? 'sales'}
        accounts={accounts}
        addAccount={addAccount}
        hi={hi}
        onClose={() => setCreatorKind(null)}
        onSelect={(id) => setItemFormWithRef(f => ({
          ...f,
          [creatorKind === 'purchase' ? 'purchaseAccountId' : 'salesAccountId']: id,
        }))}
      />

      {/* Manual Adjustment Dialog */}
      <Dialog
        open={isAdjustOpen}
        onOpenChange={o => {
          setIsAdjustOpen(o);
          if (!o) setAdjForm(EMPTY_ADJUSTMENT_FORM);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{hi ? 'मैनुअल स्टॉक समायोजन' : 'Manual Stock Adjustment'}</DialogTitle>
            <DialogDescription>
              {hi
                ? 'सकारात्मक मात्रा = स्टॉक बढ़ाएं, नकारात्मक = घटाएं'
                : 'Positive qty = increase stock, Negative = decrease'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAdjustment} className="space-y-4">
            <div className="space-y-2">
              <Label>
                {hi ? 'वस्तु चुनें' : 'Select Item'} <span className="text-destructive">*</span>
              </Label>
              <Select
                value={adjForm.itemId}
                onValueChange={val => setAdjForm(f => ({ ...f, itemId: val }))}
              >
                <SelectTrigger>
                  <SelectValue placeholder={hi ? 'वस्तु चुनें' : 'Choose item'} />
                </SelectTrigger>
                <SelectContent>
                  {stockItems.map(item => (
                    <SelectItem key={item.id} value={item.id}>
                      {hi && item.nameHi ? (item.nameHi || item.name) : item.name} ({item.itemCode})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>{hi ? 'तिथि' : 'Date'}</Label>
                <Input
                  type="date"
                  value={adjForm.date}
                  onChange={e => setAdjForm(f => ({ ...f, date: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label>
                  {hi ? 'मात्रा (+/-)' : 'Quantity (+/-)'} <span className="text-destructive">*</span>
                </Label>
                <Input
                  type="number"
                  value={adjForm.qty}
                  onChange={e => setAdjForm(f => ({ ...f, qty: e.target.value }))}
                  placeholder={hi ? 'जैसे 10 या -5' : 'e.g. 10 or -5'}
                  required
                />
              </div>
            </div>
            {(() => {
              // HAFED 9.19 / 10.20: why the stock changed. Only "shortage — recoverable" posts a voucher.
              const q = Number(adjForm.qty);
              const options = q < 0 ? DECREASE_REASONS : q > 0 ? INCREASE_REASONS : [];
              const adjItem = stockItems.find(i => i.id === adjForm.itemId);
              const rate = adjItem ? computeStockCostRate(adjItem, reconciledStockMovements) : 0;
              return (
                <>
                  <div className="space-y-2">
                    <Label>{hi ? 'कारण' : 'Reason'} <span className="text-destructive">*</span></Label>
                    <Select
                      value={adjForm.reason && options.includes(adjForm.reason) ? adjForm.reason : ''}
                      onValueChange={val => setAdjForm(f => ({ ...f, reason: val as StockAdjustmentReason }))}
                      disabled={!options.length}
                    >
                      <SelectTrigger data-testid="adj-reason">
                        <SelectValue placeholder={options.length ? (hi ? 'कारण चुनें' : 'Choose a reason') : (hi ? 'पहले मात्रा (+/-) भरें' : 'Enter the quantity (+/-) first')} />
                      </SelectTrigger>
                      <SelectContent>
                        {options.map(r => <SelectItem key={r} value={r}>{reasonLabel(r, hi)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  {adjForm.reason === 'shortageRecoverable' && q < 0 && (
                    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:bg-amber-950/30">
                      <Label>{hi ? 'जिससे वसूली होगी (कर्मचारी / व्यक्ति)' : 'Recoverable from (employee / person)'} <span className="text-destructive">*</span></Label>
                      <Input
                        list="adj-person-list"
                        value={adjForm.person}
                        onChange={e => setAdjForm(f => ({ ...f, person: e.target.value }))}
                        placeholder={hi ? 'नाम चुनें या लिखें' : 'Pick or type a name'}
                      />
                      <datalist id="adj-person-list">
                        {employees.filter(e => e.status === 'active').map(e => <option key={e.id} value={e.name}>{e.designation}</option>)}
                      </datalist>
                      <p className="text-xs text-muted-foreground">
                        {hi
                          ? `वाउचर बनेगा: नाम "${adjForm.person || '…'}" (स्टॉक घटत वसूली योग्य) Dr / घटत से बिक्री Cr — ₹${shortageAmount(q, rate).toFixed(2)} (औसत लागत ₹${rate.toFixed(2)})। सकल लाभ नहीं बदलेगा; बकाया Balance Sheet में दिखेगा।`
                          : `Voucher: "${adjForm.person || '…'}" (Shortage Recoverable) Dr / Sales by Shortage Cr — ₹${shortageAmount(q, rate).toFixed(2)} (average cost ₹${rate.toFixed(2)}). Gross profit does not change; the dues show on the Balance Sheet.`}
                      </p>
                    </div>
                  )}
                </>
              );
            })()}
            <div className="space-y-2">
              <Label>{hi ? 'विवरण' : 'Narration'}</Label>
              <Input
                value={adjForm.narration}
                onChange={e => setAdjForm(f => ({ ...f, narration: e.target.value }))}
                placeholder={hi ? 'समायोजन का कारण...' : 'Reason for adjustment...'}
              />
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <Button
                variant="outline"
                type="button"
                onClick={() => {
                  setIsAdjustOpen(false);
                  setAdjForm(EMPTY_ADJUSTMENT_FORM);
                }}
              >
                {hi ? 'रद्द करें' : 'Cancel'}
              </Button>
              <Button type="submit" disabled={adjSaving}>{adjSaving ? (hi ? 'सेव हो रहा है…' : 'Saving…') : (hi ? 'सहेजें' : 'Save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Guard */}
      <LinkedDeleteDialog
        open={deleteGuard.open}
        onOpenChange={o => setDeleteGuard(g => ({ ...g, open: o }))}
        entityName={deleteGuard.name}
        links={deleteGuard.links}
        language={hi ? 'hi' : 'en'}
        onConfirmDelete={() => {
          if (deleteGuard.id) {
            deleteStockItem(deleteGuard.id);
            toast({ title: hi ? 'वस्तु हटाई गई' : 'Item deleted' });
          }
        }}
      />

      {/* Manage Groups Dialog */}
      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{hi ? 'माल समूह प्रबंधन' : 'Manage Stock Groups'}</DialogTitle>
            <DialogDescription>
              {hi ? 'समूह का नाम बदलें या हटाएं। हटाने पर वस्तुएं "General" में चली जाएंगी।' : 'Rename or delete groups. Deleting moves items to "General".'}
            </DialogDescription>
          </DialogHeader>
          {existingGroups.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">
              {hi ? 'कोई समूह नहीं बना है। वस्तु जोड़ते समय समूह बनाएं।' : 'No groups created yet. Create groups when adding items.'}
            </p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {existingGroups.map(group => (
                <div key={group} className="flex items-center gap-2 p-2 border rounded-lg hover:bg-muted/50">
                  {editingGroup?.old === group ? (
                    <>
                      <Input
                        value={editingGroup.new}
                        onChange={e => setEditingGroup({ old: group, new: e.target.value })}
                        className="h-8 text-sm flex-1"
                        autoFocus
                        onKeyDown={e => { if (e.key === 'Enter') handleRenameGroup(group, editingGroup.new); if (e.key === 'Escape') setEditingGroup(null); }}
                      />
                      <Button size="sm" variant="default" className="h-8 px-3" onClick={() => handleRenameGroup(group, editingGroup.new)}>
                        {hi ? 'सहेजें' : 'Save'}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => setEditingGroup(null)}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="flex-1 text-sm font-medium">{group}</span>
                      <Badge variant="secondary" className="text-xs">{groupCounts[group] || 0} {hi ? 'वस्तुएं' : 'items'}</Badge>
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingGroup({ old: group, new: group })}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => handleDeleteGroup(group)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Barcode scanner modal */}
      <BarcodeScanModal
        open={showBarcodeScanner}
        hi={hi}
        onClose={() => setShowBarcodeScanner(false)}
        onDetected={code => {
          setShowBarcodeScanner(false);
          setItemSearch(code);
          toast({ title: hi ? `बारकोड मिला: ${code}` : `Barcode detected: ${code}` });
        }}
      />

      <LedgerDialog table={registerTable} hi={hi} onClose={() => setRegisterItem(null)}
        onPdf={() => registerTable && ledgerPdf(society, [registerTable], 'STR', `Stock_Register_${registerItem?.itemCode || registerItem?.name || ''}`)}
        onExcel={() => registerTable && ledgerExcel([registerTable], `Stock_Register_${registerItem?.itemCode || registerItem?.name || ''}`, 'Stock Register')} />
    </div>
  );
};

export default Inventory;
