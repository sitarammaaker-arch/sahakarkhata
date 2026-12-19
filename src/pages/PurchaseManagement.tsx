import React, { useEffect, useState, useMemo, useRef } from 'react';
import { QuickItemDialog } from '@/components/QuickItemDialog';
import { QuickCreateMaster, allowedQuickKinds } from '@/components/QuickCreateMaster';
import { roleCanCreateMaster } from '@/lib/masterCreate';
import type { StockItem } from '@/types';
import { BankAccountSelect } from '@/components/BankAccountSelect';
import { MemberPicker } from '@/components/MemberPicker';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { useConsumerData } from '@/contexts/ConsumerDataContext';
import AdvanceOnBill from '@/components/AdvanceOnBill';
import { getOpenAdvances, offerAdvance } from '@/lib/advances';
import { getBillPaymentState, getPurchaseReturnedMap } from '@/lib/billUtils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { PackagePlus, Plus, Trash2, Eye, Pencil, Printer, Search, FileSpreadsheet, Download } from 'lucide-react';
import { generatePurchaseRecordPDF } from '@/lib/pdfLazy';
import { rcmTaxOutsideTotal } from '@/lib/rcm';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { getBankAccountIds } from '@/lib/storage';
import { cn } from '@/lib/utils';
import { computeInvoiceTotals, autoRoundOff, MAX_ROUND_OFF } from '@/lib/invoiceTotals';
import { toMinor, toRupees, mulMinor } from '@/lib/money';
import { useToast } from '@/hooks/use-toast';
import type { PurchaseItem, PaymentMode } from '@/types';
import { purchaseTdsAdvice } from '@/lib/tax/purchaseTdsAdvice';
import { supplierPan } from '@/lib/tax/purchaseTdsParty';
import { useOpenOnNew } from '@/hooks/useOpenOnNew';
import CreditTermsField from '@/components/CreditTermsField';
import { societyStateCode, isInterState, taxHeadMismatch } from '@/lib/gstStates';

const TODAY = todayStr;   // a function: read when the form opens, not once when the app loads

const fmt = (amount: number) =>
  new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(amount);

const EMPTY_ITEM = (): PurchaseItem => ({
  itemId: '',
  itemName: '',
  unit: '',
  qty: 1,
  rate: 0,
  amount: 0,
});

const paymentModeBadgeClass: Record<PaymentMode, string> = {
  cash: 'bg-green-100 text-green-800 border-green-200',
  bank: 'bg-blue-100 text-blue-800 border-blue-200',
  credit: 'bg-orange-100 text-orange-800 border-orange-200',
};

const paymentModeLabel: Record<PaymentMode, { hi: string; en: string }> = {
  cash: { hi: 'नकद', en: 'Cash' },
  bank: { hi: 'बैंक', en: 'Bank' },
  credit: { hi: 'उधार', en: 'Credit' },
};

const PurchaseManagement: React.FC = () => {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const { purchases, stockItems, suppliers, accounts, addPurchase, updatePurchase, deletePurchase, addStockItem, society, matchesActiveBranch } = useData();
  const { purchaseReturns, billVouchers, applyAdvance } = useConsumerData();
  const { toast } = useToast();

  // ── New Purchase form state ───────────────────────────────────────────────
  const [purchaseDate, setPurchaseDate] = useState(TODAY);
  const [supplierId, setSupplierId] = useState('');
  // Purchase from a member (सदस्य से खरीद, migration 202): the member / non-member turnover report reads it
  // (members' produce — Income-tax Act 2025 s.149; HAFED Accounts Manual heads 31.10 / 31.11).
  const [memberId, setMemberId] = useState('');
  const [partyCreateOpen, setPartyCreateOpen] = useState(false);
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierBillNo, setSupplierBillNo] = useState('');    // supplier's own invoice/bill no.
  const [supplierBillDate, setSupplierBillDate] = useState(''); // date printed on that bill
  const [items, setItems] = useState<PurchaseItem[]>([EMPTY_ITEM()]);
  const [discount, setDiscount] = useState<number>(0);
  // 115: cash discount AFTER GST (Cr 4499 — GST / ITC / TDS unchanged) + round off to the rupee (ON by default;
  // '' = automatic, a typed value overrides, clamped ±0.99).
  const [cashDiscount, setCashDiscount] = useState<number>(0);
  const [roundOffOn, setRoundOffOn] = useState(true);
  const [roundOffManual, setRoundOffManual] = useState('');
  // GST / TDS / TCS rates (%)
  const [cgstPct, setCgstPct] = useState<number>(0);
  const [sgstPct, setSgstPct] = useState<number>(0);
  const [igstPct, setIgstPct] = useState<number>(0);
  const [tdsPct, setTdsPct] = useState<number>(0);
  const [tcsPct, setTcsPct] = useState<number>(0);
  const [rcmApplicable, setRcmApplicable] = useState<boolean>(false); // ECR-22: reverse charge
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [creditDays, setCreditDays] = useState('');
  const creditDaysTouched = useRef(false);   // the party's default fills it until someone types
  // A credit bill starts with the supplier's usual credit days.
  useEffect(() => {
    if (paymentMode !== 'credit' || creditDaysTouched.current) return;
    const days = suppliers.find(s => s.id === supplierId)?.creditDays;
    setCreditDays(days ? String(days) : '');
  }, [paymentMode, supplierId, suppliers]);
  const [bankAccountId, setBankAccountId] = useState<string>('');   // which bank, when mode = 'bank'
  const [narration, setNarration] = useState('');
  const [savedPurchaseNo, setSavedPurchaseNo] = useState<string | null>(null);
  // The saved purchase's id: its number is read from the list, so the server-issued number shows once restamped.
  const [savedPurchaseId, setSavedPurchaseId] = useState<string | null>(null);
  const shownPurchaseNo = (savedPurchaseId && purchases.find(p => p.id === savedPurchaseId)?.purchaseNo) || savedPurchaseNo;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'new-purchase' | 'purchase-list'>('new-purchase');
  useOpenOnNew(() => setActiveTab('new-purchase'));   // ＋ नई entry → खरीद बिल

  // ── Purchase List filter state ────────────────────────────────────────────
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterSupplier, setFilterSupplier] = useState('');
  const [filterMode, setFilterMode] = useState<PaymentMode | 'all'>('all');

  // ── Dialog / AlertDialog state ───────────────────────────────────────────
  const [viewPurchase, setViewPurchase] = useState<typeof purchases[number] | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // ── Quick Add New Item dialog ─────────────────────────────────────────────
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddRowIndex, setQuickAddRowIndex] = useState<number>(0);
  // Inline item create (2026-10-08): QuickItemDialog makes the item WITH its Sales/Purchase A/c (an item
  // without them cannot be billed) and hands it back only once it is saved in the cloud.
  const canCreateItem = roleCanCreateMaster(user?.role, 'inventory');
  const openQuickAdd = (index: number) => { setQuickAddRowIndex(index); setQuickAddOpen(true); };
  const handleQuickAdded = (newItem: StockItem) => {
    updateItem(quickAddRowIndex, {
      itemId: newItem.id,
      itemName: language === 'hi' ? (newItem.nameHi || newItem.name) : newItem.name,
      unit: newItem.unit,
      rate: newItem.purchaseRate,
    });
    toast({ title: language === 'hi' ? `"${newItem.name}" जोड़ा गया` : `"${newItem.name}" added to inventory` });
  };

  // ── Derived totals ────────────────────────────────────────────────────────
  const totalAmount = items.reduce((s, i) => s + i.amount, 0);
  // T-02: net / GST / TDS / TCS / grand-total born exact in integer paise (shared with SaleManagement).
  const preRound = computeInvoiceTotals({ items, discount, cgstPct, sgstPct, igstPct, tdsPct, tcsPct, cashDiscount, rcm: rcmApplicable });
  const wantedRoundOff = !roundOffOn ? 0 : roundOffManual.trim() !== '' ? Number(roundOffManual) || 0 : autoRoundOff(preRound.totalBeforeRoundOff);
  const { netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, tdsAmount, tcsAmount, grandTotal, roundOff, cashDiscount: cashDiscountApplied } =
    computeInvoiceTotals({ items, discount, cgstPct, sgstPct, igstPct, tdsPct, tcsPct, cashDiscount, roundOff: wantedRoundOff, rcm: rcmApplicable });
  // An advance this party holds, offered on a NEW bill (an existing one is settled from Vouchers → अग्रिम बिल में लगाएँ).
  const [advanceText, setAdvanceText] = useState<string | null>(null);
  useEffect(() => setAdvanceText(null), [supplierId]);
  const advanceOffer = useMemo(
    () => (supplierId && !editingId ? offerAdvance(getOpenAdvances(billVouchers, 'purchase', supplierId), grandTotal, advanceText) : null),
    [billVouchers, supplierId, editingId, grandTotal, advanceText],
  );
  const payFromAdvance = paymentMode === 'credit' && !!advanceOffer && advanceOffer.left > 0;

  // Phase-2 D3: 194Q ADVICE from the sourced TDS engine — this FY's purchases from the supplier
  // (this bill included) against the threshold. Never changes the bill; the TDS % stays the user's.
  const tdsAdvice = useMemo(() => purchaseTdsAdvice({
    supplierSection: suppliers.find(s => s.id === supplierId)?.tdsSection,
    supplierId: supplierId || undefined,
    supplierPan: supplierId ? supplierPan(suppliers.find(s => s.id === supplierId)) : undefined,   // RPT-14
    bill: { id: editingId ?? undefined, date: purchaseDate, netAmount },
    purchases: purchases as unknown as { id?: string; supplierId?: string; date: string; netAmount: number; isDeleted?: boolean }[],
  }), [suppliers, supplierId, editingId, purchaseDate, netAmount, purchases]);

  // ── Item row helpers ──────────────────────────────────────────────────────
  const updateItem = (index: number, patch: Partial<PurchaseItem>) => {
    setItems(prev => {
      const next = prev.map((item, i) => {
        if (i !== index) return item;
        const merged = { ...item, ...patch };
        merged.amount = toRupees(mulMinor(toMinor(Number(merged.rate) || 0), Number(merged.qty) || 0).minor); // T-02: qty × rate born exact
        return merged;
      });
      return next;
    });
  };

  const handleItemSelect = (index: number, itemId: string) => {
    const stock = stockItems.find(s => s.id === itemId);
    if (!stock) return;
    updateItem(index, {
      itemId: stock.id,
      itemName: language === 'hi' ? (stock.nameHi || stock.name) : stock.name,
      unit: stock.unit,
      rate: stock.purchaseRate,
      qty: items[index].qty,
    });
  };

  const addItemRow = () => setItems(prev => [...prev, EMPTY_ITEM()]);

  const removeItemRow = (index: number) => {
    if (items.length === 1) return;
    setItems(prev => prev.filter((_, i) => i !== index));
  };

  // ── Reset form helper ─────────────────────────────────────────────────────
  const resetForm = () => {
    setCreditDays('');
    creditDaysTouched.current = false;
    setPurchaseDate(TODAY);
    setSupplierId('');
    setMemberId('');
    setSupplierName('');
    setSupplierPhone('');
    setSupplierBillNo('');
    setSupplierBillDate('');
    setItems([EMPTY_ITEM()]);
    setDiscount(0);
    setCashDiscount(0); setRoundOffOn(true); setRoundOffManual('');
    setCgstPct(0); setSgstPct(0); setIgstPct(0); setTdsPct(0); setTcsPct(0); setRcmApplicable(false);
    setPaymentMode('cash');
    setBankAccountId('');
    setNarration('');
    setAdvanceText(null);
    setEditingId(null);
  };

  // ── Load purchase into form for editing ──────────────────────────────────
  const handleEdit = (purchase: typeof purchases[number]) => {
    setEditingId(purchase.id);
    setPurchaseDate(purchase.date);
    setSupplierId(purchase.supplierId || '');
    setMemberId(purchase.memberId || '');
    setSupplierName(purchase.supplierName);
    setSupplierPhone(purchase.supplierPhone || '');
    setSupplierBillNo(purchase.supplierBillNo || '');
    setSupplierBillDate(purchase.supplierBillDate || '');
    setItems(purchase.items.length ? purchase.items.map(it => ({ ...it })) : [EMPTY_ITEM()]);
    setDiscount(purchase.discount || 0);
    setCashDiscount(purchase.cashDiscount || 0);
    // An old bill (no round off) is edited as it was — never re-rounded behind the user's back.
    setRoundOffOn((purchase.roundOff ?? 0) !== 0); setRoundOffManual('');
    setCgstPct(purchase.cgstPct || 0);
    setSgstPct(purchase.sgstPct || 0);
    setIgstPct(purchase.igstPct || 0);
    setTdsPct(purchase.tdsPct || 0);
    setTcsPct(purchase.tcsPct || 0);
    setRcmApplicable(!!purchase.rcmApplicable);
    setPaymentMode(purchase.paymentMode);
    setCreditDays(purchase.creditDays ? String(purchase.creditDays) : '');
    creditDaysTouched.current = true;
    setBankAccountId(purchase.bankAccountId || '');
    setNarration(purchase.narration || '');
    setSavedPurchaseNo(null);
    setSavedPurchaseId(null);
    setActiveTab('new-purchase');
  };

  // ── Save purchase (create or update) ──────────────────────────────────────
  const handleSave = () => {
    if (!supplierName.trim()) {
      toast({
        title: language === 'hi' ? 'कृपया आपूर्तिकर्ता चुनें' : 'Please select a supplier',
        variant: 'destructive',
      });
      return;
    }
    if (payFromAdvance && advanceOffer?.error) {
      toast({ title: language === 'hi' ? 'अग्रिम की रकम ठीक करें' : 'Correct the advance amount', description: advanceOffer.error === 'bill' ? (language === 'hi' ? 'रकम बिल से ज़्यादा है।' : 'It is more than the bill.') : (language === 'hi' ? 'रकम उपलब्ध अग्रिम से ज़्यादा है।' : 'It is more than the advance available.'), variant: 'destructive' });
      return;
    }
    const validItems = items.filter(i => i.itemId && i.qty > 0 && i.rate >= 0);
    if (validItems.length === 0) {
      toast({
        title: language === 'hi' ? 'कृपया कम से कम एक वस्तु जोड़ें' : 'Please add at least one item',
        variant: 'destructive',
      });
      return;
    }

    // ⛔ HSN/SAC conditional-mandatory (Slice 3): only when GST is actually charged on
    // this invoice. GST law requires an HSN/SAC on a GST invoice; a non-GST purchase is
    // unaffected. Blocks here (before posting) instead of silently emitting no HSN.
    const invoiceHasGst = cgstPct > 0 || sgstPct > 0 || igstPct > 0;
    if (invoiceHasGst) {
      const missingHsn = validItems.filter(i => {
        const si = stockItems.find(s => s.id === i.itemId);
        return si && !si.hsnCode && !si.sacCode;
      });
      if (missingHsn.length > 0) {
        const names = missingHsn.map(i => i.itemName).join(', ');
        toast({
          title: language === 'hi' ? 'HSN/SAC कोड आवश्यक है' : 'HSN/SAC code required',
          description: language === 'hi'
            ? `GST बिल के लिए इन वस्तुओं का HSN/SAC कोड ज़रूरी है — पहले इन्वेंटरी में उस वस्तु पर सेट करें: ${names}`
            : `A GST invoice needs an HSN/SAC code for these items — set it on the item in Inventory first: ${names}`,
          variant: 'destructive',
          duration: 12000,
        });
        return; // block the purchase
      }
    }

    // Soft duplicate check: same supplier already has a purchase with this exact bill no.
    // We warn but never block — a genuine re-billing or correction must still save (RULE 1).
    const billNo = supplierBillNo.trim();
    const duplicateBill = !!billNo && purchases.some(p =>
      !(p as { isDeleted?: boolean }).isDeleted &&
      p.id !== editingId &&
      (supplierId ? p.supplierId === supplierId : p.supplierName === supplierName.trim()) &&
      (p.supplierBillNo || '').trim().toLowerCase() === billNo.toLowerCase()
    );

    const payload = {
      date: purchaseDate,
      supplierName: supplierName.trim(),
      supplierPhone: supplierPhone.trim() || undefined,
      supplierId: supplierId || undefined,
      // Sent on every save, edits included: an edit replaces the whole row, so leaving it out would wipe the tag.
      memberId: memberId || undefined,
      supplierBillNo: billNo || undefined,
      supplierBillDate: supplierBillDate || undefined,
      items: validItems,
      totalAmount,
      discount,
      netAmount,
      cgstPct, sgstPct, igstPct, tdsPct, tcsPct,
      cgstAmount, sgstAmount, igstAmount, tdsAmount, tcsAmount,
      taxAmount, grandTotal, cashDiscount: cashDiscountApplied, roundOff,
      rcmApplicable,
      paymentMode,
      bankAccountId: paymentMode === 'bank' ? (bankAccountId || undefined) : undefined,
      creditDays: paymentMode === 'credit' ? (Math.floor(Number(creditDays)) || null) : null,
      narration: narration.trim(),
      createdBy: user?.name ?? 'Unknown',
    };

    try {
      if (editingId) {
        const updated = updatePurchase(editingId, payload);
        if (updated) {
          setSavedPurchaseNo(updated.purchaseNo);
          setSavedPurchaseId(null);
          toast({
            title: language === 'hi'
              ? `खरीद अपडेट हुई: ${updated.purchaseNo}`
              : `Purchase updated: ${updated.purchaseNo}`,
          });
          if (duplicateBill) {
            toast({
              title: language === 'hi' ? '⚠️ यह बिल नंबर पहले से मौजूद है' : '⚠️ Bill number already exists',
              description: language === 'hi'
                ? `इसी आपूर्तिकर्ता का बिल "${billNo}" पहले भी दर्ज है — फिर भी सहेज दिया गया।`
                : `Bill "${billNo}" from this supplier is already recorded — saved anyway.`,
              duration: 8000,
            });
          }
          resetForm();
          setActiveTab('purchase-list');
        }
      } else {
        // The bill first; the advance only once the bill is in the cloud. If that is refused the bill stays, unpaid.
        const fromAdvance = payFromAdvance && advanceOffer ? advanceOffer.amount : 0;
        const newPurchase = addPurchase(payload, fromAdvance > 0 ? {
          onSaved: async ({ id, docNo }) => {
            const done = await applyAdvance({
              side: 'purchase', partyId: supplierId, bills: [{ billId: id, amount: fromAdvance }],
              failTitle: language === 'hi' ? `बिल ${docNo} सहेजा गया, पर अग्रिम नहीं लगा` : `Bill ${docNo} is saved, but the advance was not applied`,
            });
            if (done) toast({ title: language === 'hi' ? `✅ बिल ${docNo} सहेजा गया` : `✅ Bill ${docNo} saved`, description: language === 'hi' ? `₹${fromAdvance.toLocaleString('en-IN')} अग्रिम से लगा।` : `₹${fromAdvance.toLocaleString('en-IN')} paid from the advance.` });
          },
        } : undefined);
        setSavedPurchaseNo(newPurchase.purchaseNo);
        setSavedPurchaseId(newPurchase.id || null);
        // Posting service: the server issues the number after this returns — DataContext toasts it then.
        // ARCH-03: the "saved" toast comes from the server save (with the official number), never from here.
        if (duplicateBill) {
          toast({
            title: language === 'hi' ? '⚠️ यह बिल नंबर पहले से मौजूद है' : '⚠️ Bill number already exists',
            description: language === 'hi'
              ? `इसी आपूर्तिकर्ता का बिल "${billNo}" पहले भी दर्ज है — फिर भी सहेज दिया गया।`
              : `Bill "${billNo}" from this supplier is already recorded — saved anyway.`,
            duration: 8000,
          });
        }
        resetForm();
      }
    } catch (err) {
      toast({
        title: language === 'hi' ? 'खरीद पोस्ट नहीं हुई' : 'Purchase not posted',
        description: err instanceof Error ? err.message : undefined,
        variant: 'destructive',
        duration: 10000,
      });
    }
  };

  // ── Delete purchase ───────────────────────────────────────────────────────
  const handleDelete = () => {
    if (!deleteId) return;
    const done = deletePurchase(deleteId);   // H4: false = refused (lock / permission / live return) — the context already toasted why
    setDeleteId(null);
    if (done) toast({ title: language === 'hi' ? 'खरीद हटाई गई' : 'Purchase deleted' });
  };

  // ── Download Purchase Record PDF (internal) ───────────────────────────────
  const handleDownloadRecord = (purchase: typeof purchases[number]) => {
    const supplier = purchase.supplierId ? suppliers.find(s => s.id === purchase.supplierId) : undefined;
    const recordSupplier = supplier ? {
      legalName: supplier.legalName || supplier.name,
      name: supplier.name,
      tradeName: supplier.tradeName,
      supplierType: supplier.supplierType,
      addressLine1: supplier.addressLine1 || supplier.address,
      addressLine2: supplier.addressLine2,
      address: supplier.address,
      city: supplier.city,
      state: supplier.state,
      pincode: supplier.pincode,
      country: supplier.country,
      mobile: supplier.mobile || supplier.phone,
      phone: supplier.phone,
      email: supplier.email,
      gstin: supplier.gstin || supplier.gstNo,
      gstNo: supplier.gstNo,
      pan: supplier.pan,
      placeOfSupply: supplier.placeOfSupply,
      contactPerson: supplier.contactPerson,
      bankName: supplier.bankName,
      accountNo: supplier.accountNo,
      ifsc: supplier.ifsc,
      branch: supplier.branch,
      upiId: supplier.upiId,
      tdsSection: supplier.tdsSection,
    } : {
      name: purchase.supplierName,
      legalName: purchase.supplierName,
      phone: purchase.supplierPhone,
      mobile: purchase.supplierPhone,
    };
    const enrichedItems = purchase.items.map(it => ({
      itemName: it.itemName,
      unit: it.unit,
      qty: it.qty,
      rate: it.rate,
      amount: it.amount,
      hsn: stockItems.find(s => s.id === it.itemId)?.hsnCode,
    }));
    try {
      // PERF-02: the PDF library loads on this click; the message waits for the file.
      void generatePurchaseRecordPDF({
        rcmApplicable: rcmTaxOutsideTotal(purchase),
        purchaseNo: purchase.purchaseNo,
        date: purchase.date,
        supplierBillNo: purchase.supplierBillNo,
        supplierBillDate: purchase.supplierBillDate,
        supplier: recordSupplier,
        items: enrichedItems,
        totalAmount: purchase.totalAmount,
        discount: purchase.discount || 0,
        cashDiscount: purchase.cashDiscount || 0,
        roundOff: purchase.roundOff || 0,
        netAmount: purchase.netAmount,
        cgstPct: purchase.cgstPct || 0,
        sgstPct: purchase.sgstPct || 0,
        igstPct: purchase.igstPct || 0,
        tdsPct: purchase.tdsPct || 0,
        tcsPct: purchase.tcsPct || 0,
        cgstAmount: purchase.cgstAmount || 0,
        sgstAmount: purchase.sgstAmount || 0,
        igstAmount: purchase.igstAmount || 0,
        tdsAmount: purchase.tdsAmount || 0,
        tcsAmount: purchase.tcsAmount || 0,
        taxAmount: purchase.taxAmount || 0,
        grandTotal: purchase.grandTotal || purchase.netAmount,
        paymentMode: purchase.paymentMode,
        paymentStatus: purchase.paymentMode === 'credit'
          ? getBillPaymentState({ id: purchase.id, date: purchase.date, total: purchase.grandTotal ?? purchase.netAmount ?? 0 }, billVouchers, getPurchaseReturnedMap(purchaseReturns)[purchase.id] || 0)
          : undefined,
        creditDays: purchase.creditDays,
        dueDate: purchase.dueDate,
        narration: purchase.narration,
      }, society).then((r) => { if (r !== null) toast({ title: `Purchase Record: ${purchase.purchaseNo}` }); });
    } catch (err) {
      toast({
        title: language === 'hi' ? 'PDF नहीं बना' : 'Could not generate PDF',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      });
    }
  };

  // ── Filtered purchases ────────────────────────────────────────────────────
  const filteredPurchases = useMemo(() => {
    return purchases.filter(p => {
      if (!matchesActiveBranch(p.branchId)) return false;   // ECR-17: same branch scope as the Purchase Register (RULE 2)
      if (filterFrom && p.date < filterFrom) return false;
      if (filterTo && p.date > filterTo) return false;
      if (filterSupplier && !p.supplierName.toLowerCase().includes(filterSupplier.toLowerCase())) return false;
      if (filterMode !== 'all' && p.paymentMode !== filterMode) return false;
      return true;
    });
  }, [purchases, filterFrom, filterTo, filterSupplier, filterMode, matchesActiveBranch]);

  const handleCSV = () => {
    const headers = ['Purchase No', 'Bill No', 'Bill Date', 'Date', 'Supplier', 'Phone', 'Items', 'Net Amount', 'Payment Mode'];
    const rows = filteredPurchases.map(p => [p.purchaseNo || '', p.supplierBillNo || '', p.supplierBillDate || '', p.date, p.supplierName || '', p.supplierPhone || '', p.items?.length || 0, p.netAmount || 0, p.paymentMode || '']);
    downloadCSV(headers, rows, 'purchases.csv');
  };
  const handleExcel = () => {
    const headers = ['Purchase No', 'Bill No', 'Bill Date', 'Date', 'Supplier', 'Phone', 'Items', 'Net Amount', 'Payment Mode'];
    const rows = filteredPurchases.map(p => [p.purchaseNo || '', p.supplierBillNo || '', p.supplierBillDate || '', p.date, p.supplierName || '', p.supplierPhone || '', p.items?.length || 0, p.netAmount || 0, p.paymentMode || '']);
    downloadExcelSingle(headers, rows, 'purchases.xlsx', 'Purchases');
  };

  // ── Summary stats ─────────────────────────────────────────────────────────
  const totalCount = filteredPurchases.length;
  // Bill amounts (GST, TDS/TCS, cash discount, round off applied) — the Purchase Register's total. These cards
  // summed netAmount (the taxable value), so "कुल राशि" here never matched the register (RULE 2).
  const billAmt = (x: { grandTotal?: number; netAmount: number }) => x.grandTotal ?? x.netAmount;
  const totalNet = filteredPurchases.reduce((s, p) => s + billAmt(p), 0);
  const cashTotal = filteredPurchases.filter(p => p.paymentMode === 'cash').reduce((s, p) => s + billAmt(p), 0);
  const creditTotal = filteredPurchases.filter(p => p.paymentMode === 'credit').reduce((s, p) => s + billAmt(p), 0);

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="p-2 bg-purple-100 rounded-lg">
          <PackagePlus className="h-6 w-6 text-purple-700" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            {language === 'hi' ? 'खरीद प्रबंधन' : 'Purchase Management'}
          </h1>
          <p className="text-sm text-gray-500">{society.name}</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'new-purchase' | 'purchase-list')}>
        <TabsList className="grid w-full max-w-sm grid-cols-2">
          <TabsTrigger value="new-purchase">
            {editingId
              ? (language === 'hi' ? 'खरीद संपादन' : 'Edit Purchase')
              : (language === 'hi' ? 'नई खरीद' : 'New Purchase')}
          </TabsTrigger>
          <TabsTrigger value="purchase-list">
            {language === 'hi' ? 'खरीद सूची' : 'Purchase List'}
          </TabsTrigger>
        </TabsList>

        {/* ── Tab 1: New Purchase Entry ─────────────────────────────────── */}
        <TabsContent value="new-purchase" className="space-y-4 mt-4">
          {editingId && (
            <div className="flex items-center gap-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
              <Pencil className="h-4 w-4 text-amber-700" />
              <span className="text-amber-800 font-medium text-sm">
                {language === 'hi'
                  ? `संपादन मोड — पुरानी एंट्री बदली जाएगी, स्टॉक एडजस्ट होगा`
                  : `Editing mode — original entry will be replaced, stock will be re-adjusted`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-amber-700"
                onClick={() => { resetForm(); }}
              >
                {language === 'hi' ? 'रद्द करें' : 'Cancel Edit'}
              </Button>
            </div>
          )}
          {shownPurchaseNo && (
            <div className="flex items-center gap-3 p-3 bg-green-50 border border-green-200 rounded-lg">
              <span className="text-green-700 font-medium">
                {language === 'hi'
                  ? `खरीद सफलतापूर्वक सहेजी गई — ${shownPurchaseNo}`
                  : `Purchase saved successfully — ${shownPurchaseNo}`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-green-700"
                onClick={() => { setSavedPurchaseNo(null); setSavedPurchaseId(null); }}
              >
                ×
              </Button>
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {language === 'hi' ? 'खरीद विवरण' : 'Purchase Details'}
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'तिथि' : 'Date'}</Label>
                <Input
                  type="date"
                  value={purchaseDate}
                  onChange={e => setPurchaseDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>
                  {language === 'hi' ? 'आपूर्तिकर्ता' : 'Supplier'}
                  <span className="text-red-500 ml-1">*</span>
                </Label>
                <Select
                  value={supplierId}
                  onValueChange={val => {
                    if (val === '__new_party__') { setPartyCreateOpen(true); return; }
                    setSupplierId(val);
                    const sup = suppliers.find(s => s.id === val);
                    setSupplierName(sup?.name || '');
                    setSupplierPhone(sup?.phone || '');
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={language === 'hi' ? 'आपूर्तिकर्ता चुनें' : 'Select supplier'} />
                  </SelectTrigger>
                  <SelectContent>
                    {allowedQuickKinds(user?.role, ['supplier']).length > 0 && (
                      <SelectItem value="__new_party__" className="text-primary font-medium">{language === 'hi' ? '+ नया आपूर्तिकर्ता जोड़ें…' : '+ Add new supplier…'}</SelectItem>
                    )}
                    {suppliers.filter(s => s.isActive).map(s => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                    {suppliers.filter(s => s.isActive).length === 0 && (
                      <SelectItem value="__none__" disabled>
                        {language === 'hi' ? 'कोई आपूर्तिकर्ता नहीं — पहले जोड़ें' : 'No suppliers — add first'}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'फोन' : 'Phone'}</Label>
                <Input
                  value={supplierPhone}
                  readOnly
                  placeholder={language === 'hi' ? 'स्वतः भरेगा' : 'Auto-filled'}
                  className="bg-muted/50"
                />
              </div>
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'बिल / इनवॉइस नं. (आपूर्तिकर्ता का)' : 'Bill / Invoice No. (supplier’s)'}</Label>
                <Input
                  value={supplierBillNo}
                  onChange={e => setSupplierBillNo(e.target.value)}
                  placeholder={language === 'hi' ? 'जैसे INV-2026/154' : 'e.g. INV-2026/154'}
                />
              </div>
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'बिल तिथि' : 'Bill Date'}</Label>
                <Input
                  type="date"
                  value={supplierBillDate}
                  onChange={e => setSupplierBillDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'सदस्य से खरीद? (वैकल्पिक)' : 'Bought from a member? (optional)'}</Label>
                <MemberPicker value={memberId} onChange={setMemberId} triggerClassName="h-10"
                  noneLabel={language === 'hi' ? 'नहीं — गैर-सदस्य' : 'No — non-member'} />
                <p className="text-xs text-muted-foreground">
                  {language === 'hi' ? '"सदस्य / गैर-सदस्य कारोबार" report में गिनी जाएगी।' : 'Counted in the "Member / non-member turnover" report.'}
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Items */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between py-3">
              <CardTitle className="text-base">
                {language === 'hi' ? 'वस्तुएं' : 'Items'}
              </CardTitle>
              <Button size="sm" variant="outline" onClick={addItemRow}>
                <Plus className="h-4 w-4 mr-1" />
                {language === 'hi' ? 'पंक्ति जोड़ें' : 'Add Row'}
              </Button>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-48">{language === 'hi' ? 'वस्तु' : 'Item'}</TableHead>
                    <TableHead className="w-20">{language === 'hi' ? 'इकाई' : 'Unit'}</TableHead>
                    <TableHead className="w-24">{language === 'hi' ? 'मात्रा' : 'Qty'}</TableHead>
                    <TableHead className="w-28">{language === 'hi' ? 'दर (₹)' : 'Rate (₹)'}</TableHead>
                    <TableHead className="w-28">{language === 'hi' ? 'राशि (₹)' : 'Amount (₹)'}</TableHead>
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item, index) => (
                    <TableRow key={index}>
                      <TableCell>
                        <div className="flex gap-1 items-center">
                          <Select
                            value={item.itemId}
                            onValueChange={val => { if (val === '__new_item__') { openQuickAdd(index); return; } handleItemSelect(index, val); }}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder={language === 'hi' ? 'वस्तु चुनें' : 'Select item'} />
                            </SelectTrigger>
                            <SelectContent>
                              {canCreateItem && <SelectItem value="__new_item__" className="text-primary font-medium">{language === 'hi' ? '+ नई वस्तु जोड़ें…' : '+ Add new item…'}</SelectItem>}
                              {stockItems.filter(s => s.isActive).map(s => (
                                <SelectItem key={s.id} value={s.id}>
                                  {language === 'hi' ? (s.nameHi || s.name) : s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {canCreateItem && <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="shrink-0 text-green-600 border-green-300 hover:bg-green-50"
                            title={language === 'hi' ? 'नया आइटम जोड़ें' : 'Add new item'}
                            onClick={() => openQuickAdd(index)}
                          >
                            <Plus className="h-4 w-4" />
                          </Button>}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Input value={item.unit} readOnly className="bg-gray-50 w-20" />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          min={1}
                          value={item.qty}
                          onChange={e => updateItem(index, { qty: Math.max(0, Number(e.target.value)) })}
                          className="w-24"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          min={0}
                          step={0.01}
                          value={item.rate}
                          onChange={e => updateItem(index, { rate: Math.max(0, Number(e.target.value)) })}
                          className="w-28"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          value={item.amount.toFixed(2)}
                          readOnly
                          className="bg-gray-50 w-28"
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-red-500 hover:text-red-700"
                          data-unsaved-row
                          onClick={() => removeItemRow(index)}
                          disabled={items.length === 1}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Totals + Payment */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  {language === 'hi' ? 'राशि व कर विवरण' : 'Amount & Tax Summary'}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {/* Subtotal */}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{language === 'hi' ? 'उप-योग' : 'Subtotal'}</span>
                  <span>{fmt(totalAmount)}</span>
                </div>
                {/* Discount */}
                <div className="flex items-center justify-between gap-4">
                  <span className="text-muted-foreground" title={language === 'hi' ? 'GST से पहले घटती है — कर-योग्य राशि और GST कम होते हैं' : 'Before GST — reduces the taxable value and the GST'}>{language === 'hi' ? 'व्यापार छूट (₹) — GST से पहले' : 'Trade Discount (₹) — before GST'}</span>
                  <Input type="number" min={0} value={discount} onChange={e => setDiscount(Math.max(0, Number(e.target.value)))} className="w-28 h-7 text-right text-sm" />
                </div>
                {/* Taxable */}
                <div className="flex justify-between border-t pt-1">
                  <span className="font-medium">{language === 'hi' ? 'कर योग्य राशि' : 'Taxable Amount'}</span>
                  <span className="font-medium">{fmt(netAmount)}</span>
                </div>

                {/* GST Section */}
                <div className="bg-blue-50 dark:bg-blue-950/30 rounded-lg p-3 space-y-2 mt-1">
                  <p className="font-semibold text-blue-700 dark:text-blue-300 text-xs uppercase tracking-wide">GST (Input Tax Credit)</p>
                  {/* CGST */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-20">CGST %</span>
                    <Input type="number" min={0} max={28} step={0.5} value={cgstPct} onChange={e => setCgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right text-sm" />
                    <span className="w-24 text-right text-muted-foreground">{fmt(cgstAmount)}</span>
                  </div>
                  {/* SGST */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-20">SGST %</span>
                    <Input type="number" min={0} max={28} step={0.5} value={sgstPct} onChange={e => setSgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right text-sm" />
                    <span className="w-24 text-right text-muted-foreground">{fmt(sgstAmount)}</span>
                  </div>
                  {/* IGST */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-20">IGST %</span>
                    <Input type="number" min={0} max={28} step={0.5} value={igstPct} onChange={e => setIgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right text-sm" />
                    <span className="w-24 text-right text-muted-foreground">{fmt(igstAmount)}</span>
                  </div>
                {/* RPT-09: the tax head must follow the place of supply — CGST+SGST within the state, IGST across states. */}
                {(() => {
                  const sc = societyStateCode(society);
                  const party = suppliers.find(x => x.id === supplierId);
                  const inter = isInterState(sc, party?.gstin || party?.gstNo, party?.state || party?.placeOfSupply);
                  if (!sc || !party || !taxHeadMismatch(inter, { cgst: cgstPct, sgst: sgstPct, igst: igstPct })) return null;
                  return (
                    <p className="text-xs font-medium text-red-700">
                      {language === 'hi'
                        ? (inter ? '⚠ यह पार्टी दूसरे राज्य की है — IGST लगना चाहिए, CGST/SGST नहीं।' : '⚠ यह पार्टी इसी राज्य की है — CGST + SGST लगना चाहिए, IGST नहीं।')
                        : (inter ? '⚠ This party is in another state — charge IGST, not CGST/SGST.' : '⚠ This party is in the same state — charge CGST + SGST, not IGST.')}
                    </p>
                  );
                })()}
                  {/* ECR-22: Reverse Charge Mechanism */}
                  <label className="flex items-center gap-2 pt-1 text-sm cursor-pointer">
                    <input type="checkbox" checked={rcmApplicable} onChange={e => setRcmApplicable(e.target.checked)} className="h-4 w-4" />
                    <span>{language === 'hi' ? 'रिवर्स चार्ज (RCM) लागू — GST सरकार को देय, आपूर्तिकर्ता को नहीं' : 'Reverse Charge (RCM) — GST is paid to the government, not the supplier'}</span>
                  </label>
                  {taxAmount > 0 && (
                    <div className="flex justify-between border-t border-blue-200 pt-1 font-medium text-blue-700 dark:text-blue-300">
                      <span>{language === 'hi' ? 'कुल GST' : 'Total GST'}</span>
                      <span>{fmt(taxAmount)}</span>
                    </div>
                  )}
                </div>

                {/* TDS Section — WE deduct; the supplier gets paid less */}
                <div className="bg-orange-50 dark:bg-orange-950/30 rounded-lg p-3 space-y-2">
                  <p className="font-semibold text-orange-700 dark:text-orange-300 text-xs uppercase tracking-wide">
                    TDS {language === 'hi' ? 'कटौती — हम काटते हैं (घटेगा)' : 'Deduction — we deduct (reduces)'}
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-20">TDS %</span>
                    <Input type="number" min={0} max={30} step={0.1} value={tdsPct} onChange={e => setTdsPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right text-sm" />
                    {/* Always show a figure. This read '—' at zero while every GST row read ₹0.00,
                        so an empty form looked like the field was dead — a real society burned half
                        an hour on it before sending a screenshot. */}
                    <span className="w-24 text-right text-destructive font-medium">{tdsAmount > 0 ? `(${fmt(tdsAmount)})` : fmt(0)}</span>
                  </div>
                  {tdsAdvice.kind !== 'none' && (
                    <div className="text-xs rounded border border-orange-200 bg-white/70 dark:bg-transparent p-2 space-y-1" data-testid="tds-194q-advice">
                      <p className="font-medium">{language === 'hi' ? 'धारा 194Q — सुझाव (बिल नहीं बदलता)' : 'Section 194Q — advice (does not change the bill)'}</p>
                      {tdsAdvice.kind === 'refused' && <p>{tdsAdvice.reason}</p>}
                      {tdsAdvice.kind === 'below' && <p>{tdsAdvice.explain}</p>}
                      {tdsAdvice.kind === 'above' && (
                        <p>
                          {tdsAdvice.explain}{' '}
                          {language === 'hi'
                            ? `इस बिल का हिस्सा: ${fmt(tdsAdvice.billTdsMinor / 100)} (बिल का लगभग ${tdsAdvice.billTdsPct}%)।`
                            : `This bill's share: ${fmt(tdsAdvice.billTdsMinor / 100)} (≈ ${tdsAdvice.billTdsPct}% of the bill).`}
                        </p>
                      )}
                      {tdsAdvice.kind === 'above' && tdsAdvice.noPan && (
                        <p className="font-medium text-red-700">
                          {language === 'hi'
                            ? `⚠ इस आपूर्तिकर्ता का मान्य PAN नहीं है — TDS ${tdsAdvice.noPan.ratePct}% की ऊँची दर से कटेगा: इस बिल का हिस्सा ${fmt(tdsAdvice.noPan.billTdsMinor / 100)}। आपूर्तिकर्ता में PAN भरें।`
                            : `⚠ This supplier has no valid PAN — TDS is due at the higher ${tdsAdvice.noPan.ratePct}%: this bill's share ${fmt(tdsAdvice.noPan.billTdsMinor / 100)}. Add the PAN on the supplier.`}
                          <span className="block text-xs font-normal opacity-80">{tdsAdvice.noPan.cite}</span>
                        </p>
                      )}
                      {(tdsAdvice.kind === 'below' || tdsAdvice.kind === 'above') && tdsAdvice.caveats.map(c => (
                        <p key={c} className="text-amber-700">⚠ {c}</p>
                      ))}
                    </div>
                  )}
                </div>

                {/* TCS Section — the SELLER collects; the bill goes UP. Forest-depot timber, scrap,
                    minerals etc. carry this. Never the same field as TDS: opposite sign, opposite ledger. */}
                <div className="bg-emerald-50 dark:bg-emerald-950/30 rounded-lg p-3 space-y-2">
                  <p className="font-semibold text-emerald-700 dark:text-emerald-300 text-xs uppercase tracking-wide">
                    TCS {language === 'hi' ? 'आयकर — विक्रेता वसूलता है (जुड़ेगा)' : 'Income tax — seller collects (adds)'}
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="w-20">TCS %</span>
                    <Input type="number" min={0} max={30} step={0.1} value={tcsPct} onChange={e => setTcsPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right text-sm" />
                    <span className="w-24 text-right text-emerald-700 dark:text-emerald-300 font-medium">{fmt(tcsAmount)}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi'
                      ? 'बिल पर "I.T." लिखा हो और रकम में जुड़ा हो — तो यहाँ भरें, TDS में नहीं।'
                      : 'If the bill shows "I.T." ADDED to the total, it belongs here — not in TDS.'}
                  </p>
                </div>

                {/* Cash discount (after GST) + round off */}
                <div className="flex items-center justify-between gap-4 border-t pt-1">
                  <span className="text-muted-foreground" title={language === 'hi' ? 'GST के बाद घटती है — GST, ITC और TDS नहीं बदलते; "प्राप्त छूट" (आय) में जाती है' : 'After GST — GST, ITC and TDS are unchanged; booked to Discount Received (income)'}>{language === 'hi' ? 'नकद छूट (₹) — GST के बाद' : 'Cash Discount (₹) — after GST'}</span>
                  <Input type="number" min={0} value={cashDiscount} onChange={e => setCashDiscount(Math.max(0, Number(e.target.value)))} className="w-28 h-7 text-right text-sm" />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                    <input type="checkbox" checked={roundOffOn} onChange={e => { setRoundOffOn(e.target.checked); setRoundOffManual(''); }} />
                    {language === 'hi' ? 'राउंड ऑफ (पूरे रुपये तक)' : 'Round off (to the rupee)'}
                  </label>
                  {roundOffOn ? (
                    <Input type="number" step={0.01} min={-MAX_ROUND_OFF} max={MAX_ROUND_OFF}
                      value={roundOffManual.trim() !== '' ? roundOffManual : String(roundOff)}
                      onChange={e => setRoundOffManual(e.target.value)}
                      title={language === 'hi' ? `अपने-आप भरता है; ±${MAX_ROUND_OFF} तक बदल सकते हैं` : `Automatic; you may change it within ±${MAX_ROUND_OFF}`}
                      className="w-24 h-7 text-right text-sm" />
                  ) : <span className="text-xs text-muted-foreground">—</span>}
                </div>

                {/* Grand Total */}
                <div className="flex justify-between font-bold text-base border-t-2 pt-2 text-primary">
                  <span>{language === 'hi' ? 'कुल देय राशि' : 'Grand Total'}</span>
                  <span>{fmt(grandTotal)}</span>
                </div>
                {taxAmount > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {rcmApplicable
                      ? (language === 'hi'
                        ? `* रिवर्स चार्ज: GST ${fmt(taxAmount)} ${supplierName || 'आपूर्तिकर्ता'} को नहीं, सरकार को देय है — इसलिए ऊपर की कुल राशि में नहीं जुड़ा। प्रविष्टि: नाम Input GST / जमा "Reverse Charge GST Payable (RCM)"। चालान भरने पर: नाम RCM देय / जमा बैंक।`
                        : `* Reverse charge: GST ${fmt(taxAmount)} is owed to the government, not to ${supplierName || 'the supplier'} — so it is not in the total above. Entry: Dr Input GST / Cr "Reverse Charge GST Payable (RCM)". On paying the challan: Dr RCM payable / Cr Bank.`)
                      : (language === 'hi'
                        ? `* GST की प्रविष्टि इसी वाउचर में बनेगी (Dr Input GST / Cr ${supplierName || 'आपूर्तिकर्ता'})`
                        : `* The GST entry is part of this voucher (Dr Input GST / Cr ${supplierName || 'Supplier'})`)}
                  </p>
                )}
                {tdsAmount > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi'
                      ? `* TDS के लिए अलग जर्नल एंट्री स्वतः बनेगी (Dr ${supplierName || 'आपूर्तिकर्ता'} / Cr TDS देय)`
                      : `* Separate journal entry will be auto-created for TDS (Dr ${supplierName || 'Supplier'} / Cr TDS Payable)`}
                  </p>
                )}
                {tcsAmount > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {language === 'hi'
                      ? `* TCS आपका आयकर क्रेडिट है — "प्राप्य TDS / TCS" खाते में जाएगा (Dr), देय में नहीं`
                      : `* TCS is your income-tax credit — booked to "TDS / TCS Receivable" (Dr), not to a payable`}
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  {language === 'hi' ? 'भुगतान विधि' : 'Payment Mode'}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex gap-2 flex-wrap">
                  {(['cash', 'bank', 'credit'] as PaymentMode[]).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPaymentMode(mode)}
                      className={cn(
                        'px-4 py-2 rounded-full text-sm font-medium border transition-colors',
                        paymentMode === mode
                          ? paymentModeBadgeClass[mode] + ' border-current font-semibold'
                          : 'border-gray-200 text-gray-600 hover:bg-gray-50'
                      )}
                    >
                      {paymentModeLabel[mode][language]}
                    </button>
                  ))}
                </div>
                {advanceOffer && (
                  <AdvanceOnBill side="purchase" offer={advanceOffer} billTotal={grandTotal} credit={paymentMode === 'credit'} text={advanceText} onText={setAdvanceText}
                    onUseCredit={() => { setPaymentMode('credit'); setAdvanceText(null); }} hi={language === 'hi'} />
                )}
                {paymentMode === 'credit' && (
                  <CreditTermsField value={creditDays} billDate={purchaseDate} hi={language === 'hi'} onChange={v => { creditDaysTouched.current = true; setCreditDays(v); }} />
                )}
                {paymentMode === 'bank' && (
                  <div className="space-y-1">
                    <Label>{language === 'hi' ? 'बैंक खाता' : 'Bank Account'}</Label>
                    <BankAccountSelect value={bankAccountId} onChange={setBankAccountId} placeholder={language === 'hi' ? 'बैंक चुनें' : 'Select bank'} />
                  </div>
                )}
                <div className="space-y-1">
                  <Label>{language === 'hi' ? 'नोट (वैकल्पिक)' : 'Narration (Optional)'}</Label>
                  <Textarea
                    value={narration}
                    onChange={e => setNarration(e.target.value)}
                    rows={2}
                    placeholder={language === 'hi' ? 'नोट लिखें...' : 'Enter narration...'}
                  />
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="flex justify-end gap-2">
            {editingId && (
              <Button variant="outline" onClick={resetForm}>
                {language === 'hi' ? 'रद्द करें' : 'Cancel'}
              </Button>
            )}
            <Button onClick={handleSave} className="px-8">
              {editingId
                ? (language === 'hi' ? 'अपडेट करें' : 'Update Purchase')
                : (language === 'hi' ? 'खरीद सहेजें' : 'Save Purchase')}
            </Button>
          </div>
        </TabsContent>

        {/* ── Tab 2: Purchase List ──────────────────────────────────────── */}
        <TabsContent value="purchase-list" className="space-y-4 mt-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'कुल खरीद' : 'Total Purchases'}</p>
                <p className="text-2xl font-bold text-purple-700">{totalCount}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'कुल राशि' : 'Total Amount'}</p>
                <p className="text-xl font-bold text-gray-900">{fmt(totalNet)}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'नकद खरीद' : 'Cash Purchases'}</p>
                <p className="text-xl font-bold text-green-700">{fmt(cashTotal)}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'उधार खरीद' : 'Credit Purchases'}</p>
                <p className="text-xl font-bold text-orange-700">{fmt(creditTotal)}</p>
              </CardContent>
            </Card>
          </div>

          {/* Filters */}
          <Card>
            <CardContent className="pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <Label>{language === 'hi' ? 'तिथि से' : 'From Date'}</Label>
                  <Input type="date" value={filterFrom} onChange={e => setFilterFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>{language === 'hi' ? 'तिथि तक' : 'To Date'}</Label>
                  <Input type="date" value={filterTo} onChange={e => setFilterTo(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>{language === 'hi' ? 'आपूर्तिकर्ता खोजें' : 'Search Supplier'}</Label>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                    <Input
                      className="pl-8"
                      value={filterSupplier}
                      onChange={e => setFilterSupplier(e.target.value)}
                      placeholder={language === 'hi' ? 'नाम...' : 'Name...'}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>{language === 'hi' ? 'भुगतान विधि' : 'Payment Mode'}</Label>
                  <Select value={filterMode} onValueChange={(v) => setFilterMode(v as PaymentMode | 'all')}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{language === 'hi' ? 'सभी' : 'All'}</SelectItem>
                      <SelectItem value="cash">{paymentModeLabel.cash[language]}</SelectItem>
                      <SelectItem value="bank">{paymentModeLabel.bank[language]}</SelectItem>
                      <SelectItem value="credit">{paymentModeLabel.credit[language]}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Export buttons */}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" className="gap-1" onClick={handleExcel}>
              <FileSpreadsheet className="h-4 w-4" />
              {language === 'hi' ? 'Excel' : 'Excel'}
            </Button>
            <Button size="sm" variant="outline" className="gap-1" onClick={handleCSV}>
              <Download className="h-4 w-4" />
              CSV
            </Button>
          </div>

          {/* Table */}
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{language === 'hi' ? 'खरीद नं.' : 'Purchase No.'}</TableHead>
                    <TableHead>{language === 'hi' ? 'तिथि' : 'Date'}</TableHead>
                    <TableHead>{language === 'hi' ? 'आपूर्तिकर्ता' : 'Supplier'}</TableHead>
                    <TableHead className="text-center">{language === 'hi' ? 'वस्तुएं' : 'Items'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'शुद्ध राशि' : 'Net Amount'}</TableHead>
                    <TableHead>{language === 'hi' ? 'भुगतान' : 'Payment'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'कार्य' : 'Actions'}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredPurchases.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-8 text-gray-400">
                        {language === 'hi' ? 'कोई डेटा नहीं' : 'No data available'}
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredPurchases
                      .slice()
                      .sort((a, b) => b.date.localeCompare(a.date))
                      .map(purchase => (
                        <TableRow key={purchase.id}>
                          <TableCell className="font-mono text-sm">
                            {purchase.purchaseNo}
                            {purchase.supplierBillNo && (
                              <div className="text-xs text-gray-400 font-sans">
                                {language === 'hi' ? 'बिल: ' : 'Bill: '}{purchase.supplierBillNo}
                              </div>
                            )}
                          </TableCell>
                          <TableCell>{fmtDate(purchase.date)}</TableCell>
                          <TableCell>
                            <div>{purchase.supplierName}</div>
                            {purchase.supplierPhone && (
                              <div className="text-xs text-gray-400">{purchase.supplierPhone}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-center">{purchase.items.length}</TableCell>
                          <TableCell className="text-right font-semibold">{fmt(purchase.netAmount)}</TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={cn(paymentModeBadgeClass[purchase.paymentMode])}
                            >
                              {paymentModeLabel[purchase.paymentMode][language]}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-1 justify-end">
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setViewPurchase(purchase)}
                                title={language === 'hi' ? 'देखें' : 'View'}
                              >
                                <Eye className="h-4 w-4 text-blue-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleDownloadRecord(purchase)}
                                title={language === 'hi' ? 'Purchase Record PDF' : 'Purchase Record PDF'}
                              >
                                <Printer className="h-4 w-4 text-green-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleEdit(purchase)}
                                title={language === 'hi' ? 'संपादन' : 'Edit'}
                              >
                                <Pencil className="h-4 w-4 text-amber-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeleteId(purchase.id)}
                                title={language === 'hi' ? 'हटाएं' : 'Delete'}
                              >
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ── View Purchase Dialog ──────────────────────────────────────────── */}
      <Dialog open={!!viewPurchase} onOpenChange={() => setViewPurchase(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {language === 'hi' ? 'खरीद विवरण' : 'Purchase Details'} — {viewPurchase?.purchaseNo}
            </DialogTitle>
          </DialogHeader>
          {viewPurchase && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'तिथि' : 'Date'}</p>
                  <p className="font-medium">{fmtDate(viewPurchase.date)}</p>
                </div>
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'आपूर्तिकर्ता' : 'Supplier'}</p>
                  <p className="font-medium">{viewPurchase.supplierName}</p>
                </div>
                {viewPurchase.supplierBillNo && (
                  <div>
                    <p className="text-gray-500">{language === 'hi' ? 'बिल / इनवॉइस नं.' : 'Bill / Invoice No.'}</p>
                    <p className="font-medium">{viewPurchase.supplierBillNo}</p>
                  </div>
                )}
                {viewPurchase.supplierBillDate && (
                  <div>
                    <p className="text-gray-500">{language === 'hi' ? 'बिल तिथि' : 'Bill Date'}</p>
                    <p className="font-medium">{fmtDate(viewPurchase.supplierBillDate)}</p>
                  </div>
                )}
                {viewPurchase.supplierPhone && (
                  <div>
                    <p className="text-gray-500">{language === 'hi' ? 'फोन' : 'Phone'}</p>
                    <p className="font-medium">{viewPurchase.supplierPhone}</p>
                  </div>
                )}
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'भुगतान विधि' : 'Payment'}</p>
                  <Badge variant="outline" className={cn(paymentModeBadgeClass[viewPurchase.paymentMode])}>
                    {paymentModeLabel[viewPurchase.paymentMode][language]}
                  </Badge>
                </div>
                {viewPurchase.narration && (
                  <div className="col-span-2">
                    <p className="text-gray-500">{language === 'hi' ? 'नोट' : 'Narration'}</p>
                    <p className="font-medium">{viewPurchase.narration}</p>
                  </div>
                )}
              </div>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>{language === 'hi' ? 'वस्तु' : 'Item'}</TableHead>
                    <TableHead>{language === 'hi' ? 'इकाई' : 'Unit'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'मात्रा' : 'Qty'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'दर' : 'Rate'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'राशि' : 'Amount'}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {viewPurchase.items.map((item, i) => (
                    <TableRow key={i}>
                      <TableCell>{i + 1}</TableCell>
                      <TableCell>{item.itemName}</TableCell>
                      <TableCell>{item.unit}</TableCell>
                      <TableCell className="text-right">{item.qty}</TableCell>
                      <TableCell className="text-right">{fmt(item.rate)}</TableCell>
                      <TableCell className="text-right">{fmt(item.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <div className="space-y-1 text-sm text-right border-t pt-2">
                <div className="flex justify-between">
                  <span>{language === 'hi' ? 'उप-योग' : 'Subtotal'}</span>
                  <span>{fmt(viewPurchase.totalAmount)}</span>
                </div>
                {(viewPurchase.discount || 0) > 0 && (
                  <div className="flex justify-between">
                    <span>{language === 'hi' ? 'व्यापार छूट' : 'Trade Discount'}</span>
                    <span className="text-red-600">- {fmt(viewPurchase.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>{language === 'hi' ? 'कर योग्य राशि' : 'Taxable Amount'}</span>
                  <span className="font-semibold">{fmt(viewPurchase.netAmount)}</span>
                </div>
                {/* GST Input Tax Credit */}
                {((viewPurchase.cgstAmount || 0) > 0 || (viewPurchase.sgstAmount || 0) > 0 || (viewPurchase.igstAmount || 0) > 0) && (
                  <div className="rounded-md bg-blue-50 border border-blue-200 p-2 space-y-1 text-left">
                    <p className="text-xs font-bold text-blue-700 uppercase tracking-wide mb-1">
                      {language === 'hi' ? 'GST (इनपुट टैक्स क्रेडिट)' : 'GST (INPUT TAX CREDIT)'}
                    </p>
                    {(viewPurchase.cgstAmount || 0) > 0 && (
                      <div className="flex justify-between text-blue-700">
                        <span>CGST ({viewPurchase.cgstPct || 0}%)</span>
                        <span>{fmt(viewPurchase.cgstAmount!)}</span>
                      </div>
                    )}
                    {(viewPurchase.sgstAmount || 0) > 0 && (
                      <div className="flex justify-between text-blue-700">
                        <span>SGST ({viewPurchase.sgstPct || 0}%)</span>
                        <span>{fmt(viewPurchase.sgstAmount!)}</span>
                      </div>
                    )}
                    {(viewPurchase.igstAmount || 0) > 0 && (
                      <div className="flex justify-between text-blue-700">
                        <span>IGST ({viewPurchase.igstPct || 0}%)</span>
                        <span>{fmt(viewPurchase.igstAmount!)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-semibold border-t border-blue-200 pt-1 text-blue-800">
                      <span>{language === 'hi' ? 'कुल GST' : 'Total GST'}</span>
                      <span>{fmt(viewPurchase.taxAmount || 0)}</span>
                    </div>
                  </div>
                )}
                {rcmTaxOutsideTotal(viewPurchase) && (
                  <p className="text-xs text-left text-muted-foreground">
                    {language === 'hi'
                      ? `रिवर्स चार्ज (RCM): ऊपर का GST ${fmt(viewPurchase.taxAmount || 0)} सरकार को देय है, आपूर्तिकर्ता को नहीं — कुल राशि में शामिल नहीं।`
                      : `Reverse charge (RCM): the GST above (${fmt(viewPurchase.taxAmount || 0)}) is owed to the government, not the supplier — it is not in the total.`}
                  </p>
                )}
                {/* TDS Deduction */}
                {(viewPurchase.tdsAmount || 0) > 0 && (
                  <div className="rounded-md bg-orange-50 border border-orange-200 p-2 space-y-1 text-left">
                    <p className="text-xs font-bold text-orange-700 uppercase tracking-wide mb-1">
                      {language === 'hi' ? 'TDS कटौती' : 'TDS DEDUCTION'}
                    </p>
                    <div className="flex justify-between text-orange-700">
                      <span>TDS ({viewPurchase.tdsPct || 0}%)</span>
                      <span className="text-red-600">- {fmt(viewPurchase.tdsAmount!)}</span>
                    </div>
                  </div>
                )}
                {/* TCS collected by the seller — shown as an addition, mirroring the bill */}
                {(viewPurchase.tcsAmount || 0) > 0 && (
                  <div className="rounded-md bg-emerald-50 border border-emerald-200 p-2 space-y-1 text-left">
                    <p className="text-xs font-bold text-emerald-700 uppercase tracking-wide mb-1">
                      {language === 'hi' ? 'TCS (आयकर — विक्रेता द्वारा वसूल)' : 'TCS (income tax — collected by seller)'}
                    </p>
                    <div className="flex justify-between text-emerald-700">
                      <span>TCS ({viewPurchase.tcsPct || 0}%)</span>
                      <span>+ {fmt(viewPurchase.tcsAmount!)}</span>
                    </div>
                  </div>
                )}
                {(viewPurchase.cashDiscount || 0) > 0 && (
                  <div className="flex justify-between text-sm">
                    <span>{language === 'hi' ? 'नकद छूट (GST के बाद)' : 'Cash Discount (after GST)'}</span>
                    <span className="text-red-600">- {fmt(viewPurchase.cashDiscount!)}</span>
                  </div>
                )}
                {(viewPurchase.roundOff ?? 0) !== 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{language === 'hi' ? 'राउंड ऑफ' : 'Round off'}</span>
                    <span>{(viewPurchase.roundOff ?? 0) > 0 ? '+' : '−'} {fmt(Math.abs(viewPurchase.roundOff ?? 0))}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-base border-t-2 pt-2">
                  <span>{language === 'hi' ? 'कुल राशि (Grand Total)' : 'Grand Total'}</span>
                  <span className="text-primary">{fmt(viewPurchase.grandTotal || viewPurchase.netAmount)}</span>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <Button
                  variant="outline"
                  onClick={() => { const p = viewPurchase; setViewPurchase(null); handleEdit(p); }}
                  className="gap-2"
                >
                  <Pencil className="h-4 w-4" />
                  {language === 'hi' ? 'इस खरीद को संपादित करें' : 'Edit this Purchase'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Delete Confirm AlertDialog ────────────────────────────────────── */}
      <AlertDialog open={!!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {language === 'hi' ? 'क्या आप वाकई हटाना चाहते हैं?' : 'Are you sure you want to delete?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {language === 'hi'
                ? 'इस खरीद का बही-वाउचर (और GST/TDS वाउचर) उलट दिया जाएगा और जोड़ा गया स्टॉक वापस घटा दिया जाएगा। वाउचर "हटाए गए वाउचर" में सुरक्षित रहेगा (स्थायी रूप से नहीं मिटता)।'
                : "This purchase's ledger voucher (and any GST/TDS vouchers) will be reversed and the stock it added will be rolled back. The voucher is kept under Deleted Vouchers (not permanently erased)."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{language === 'hi' ? 'रद्द करें' : 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-red-600 hover:bg-red-700">
              {language === 'hi' ? 'हटाएं' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Inline supplier create — selected only once the supplier AND its ledger are saved. */}
      <QuickCreateMaster open={partyCreateOpen} onOpenChange={setPartyCreateOpen} kinds={['supplier']}
        onCreated={(c) => { setSupplierId(c.recordId || ''); setSupplierName(c.name); setSupplierPhone(''); }} />
      {/* ── Quick Add New Item (with Sales/Purchase A/c) ─────────────────── */}
      {canCreateItem && <QuickItemDialog open={quickAddOpen} onOpenChange={setQuickAddOpen} mode="purchase" onCreated={handleQuickAdded} />}
    </div>
  );
};

export default PurchaseManagement;
