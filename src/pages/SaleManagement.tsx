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
import { computeStockMap } from '@/lib/stockUtils';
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
import { ShoppingCart, Plus, Trash2, Eye, Pencil, Search, FileSpreadsheet, Download, AlertTriangle, Printer } from 'lucide-react';
import { generateSaleInvoicePDF, pdfNow } from '@/lib/pdfLazy';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import { getBankAccountIds } from '@/lib/storage';
import { cn } from '@/lib/utils';
import { computeInvoiceTotals, autoRoundOff, MAX_ROUND_OFF } from '@/lib/invoiceTotals';
import { cashReceiptWarning, cashReceiptWarningText } from '@/lib/rules/cashReceiptLimit';
import { sameDayCashFromCustomer } from '@/lib/directBills';
import { toMinor, toRupees, mulMinor } from '@/lib/money';
import { useToast } from '@/hooks/use-toast';
import { WhatsAppShareButton } from '@/components/WhatsAppShareButton';
import { saleBillMessage } from '@/lib/whatsappShare';
import { useConsumerData } from '@/contexts/ConsumerDataContext';
import AdvanceOnBill from '@/components/AdvanceOnBill';
import { getOpenAdvances, offerAdvance } from '@/lib/advances';
import { getBillPaymentState, getBillReceivedMap, getBillStatus, getSaleReturnedMap, getVouchersByBill } from '@/lib/billUtils';
import type { SaleItem, PaymentMode } from '@/types';
import { useOpenOnNew } from '@/hooks/useOpenOnNew';
import CreditTermsField from '@/components/CreditTermsField';
import { societyStateCode, isInterState, taxHeadMismatch } from '@/lib/gstStates';

const TODAY = todayStr;   // a function: read when the form opens, not once when the app loads

const fmt = (amount: number) =>
  new Intl.NumberFormat('hi-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(amount);

const EMPTY_ITEM = (): SaleItem => ({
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

const SaleManagement: React.FC = () => {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const { sales, stockItems, reconciledStockMovements, customers, members, accounts, addSale, updateSale, deleteSale, addStockItem, society, matchesActiveBranch } = useData();
  // Available qty is ALWAYS movement-based (RULE 2), reconciled to live docs (RULE 3). Never read
  // stockItem.currentStock here — that cache drifts when a purchase voucher is edited/deleted and
  // caused the "sale shows 120 but stock report shows 0" bug.
  const stockMap = useMemo(() => computeStockMap(stockItems, reconciledStockMovements), [stockItems, reconciledStockMovements]);
  const { toast } = useToast();
  const { salesReturns, billVouchers, applyAdvance } = useConsumerData();

  // ── New Sale form state ───────────────────────────────────────────────────
  const [saleDate, setSaleDate] = useState(TODAY);
  const [customerId, setCustomerId] = useState('');
  // Sale to a member (सदस्य को बिक्री): the member / non-member turnover report reads it (Income-tax Act 2025 s.149).
  const [memberId, setMemberId] = useState('');
  const [partyCreateOpen, setPartyCreateOpen] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [items, setItems] = useState<SaleItem[]>([EMPTY_ITEM()]);
  const [discount, setDiscount] = useState<number>(0);
  // Round off to the rupee (115): ON by default; '' = automatic, a typed value overrides (clamped ±0.99).
  const [roundOffOn, setRoundOffOn] = useState(true);
  const [roundOffManual, setRoundOffManual] = useState('');
  const [cgstPct, setCgstPct] = useState<number>(0);
  const [sgstPct, setSgstPct] = useState<number>(0);
  const [igstPct, setIgstPct] = useState<number>(0);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [bankAccountId, setBankAccountId] = useState<string>('');   // which bank, when mode = 'bank'
  const [creditDays, setCreditDays] = useState('');
  const creditDaysTouched = useRef(false);   // the party's default fills it until someone types
  // A credit bill starts with the customer's usual credit days.
  useEffect(() => {
    if (paymentMode !== 'credit' || creditDaysTouched.current) return;
    const days = customers.find(c => c.id === customerId)?.creditDays;
    setCreditDays(days ? String(days) : '');
  }, [paymentMode, customerId, customers]);
  const [narration, setNarration] = useState('');
  const [savedSaleNo, setSavedSaleNo] = useState<string | null>(null);
  // The saved sale's id: its number is read from the list, so the server-issued number shows once restamped.
  const [savedSaleId, setSavedSaleId] = useState<string | null>(null);
  const shownSaleNo = (savedSaleId && sales.find(s => s.id === savedSaleId)?.saleNo) || savedSaleNo;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'new-sale' | 'sale-list'>('new-sale');
  useOpenOnNew(() => setActiveTab('new-sale'));   // ＋ नई entry → बिक्री बिल

  // ── Sale List filter state ────────────────────────────────────────────────
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterMode, setFilterMode] = useState<PaymentMode | 'all'>('all');

  // ── Dialog / AlertDialog state ───────────────────────────────────────────
  const [viewSale, setViewSale] = useState<typeof sales[number] | null>(null);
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
      rate: newItem.saleRate,
    });
    toast({ title: language === 'hi' ? `"${newItem.name}" जोड़ा गया` : `"${newItem.name}" added to inventory` });
  };

  // ── Derived totals ────────────────────────────────────────────────────────
  const totalAmount  = items.reduce((s, i) => s + i.amount, 0);
  // T-02: net / GST / grand-total born exact in integer paise (shared with PurchaseManagement).
  const preRound = computeInvoiceTotals({ items, discount, cgstPct, sgstPct, igstPct });
  const wantedRoundOff = !roundOffOn ? 0 : roundOffManual.trim() !== '' ? Number(roundOffManual) || 0 : autoRoundOff(preRound.totalBeforeRoundOff);
  const { netAmount, cgstAmount, sgstAmount, igstAmount, taxAmount, grandTotal, roundOff } =
    computeInvoiceTotals({ items, discount, cgstPct, sgstPct, igstPct, roundOff: wantedRoundOff });
  // An advance this party holds, offered on a NEW bill (an existing one is settled from Vouchers → अग्रिम बिल में लगाएँ).
  const [advanceText, setAdvanceText] = useState<string | null>(null);
  useEffect(() => setAdvanceText(null), [customerId]);
  const advanceOffer = useMemo(
    () => (customerId && !editingId && !memberId ? offerAdvance(getOpenAdvances(billVouchers, 'sale', customerId), grandTotal, advanceText) : null),
    [billVouchers, customerId, editingId, memberId, grandTotal, advanceText],
  );
  const payFromAdvance = paymentMode === 'credit' && !!advanceOffer && advanceOffer.left > 0;
  // Income-tax Act 2025 s.186 (ex-269ST): ₹2 lakh+ in cash from one person in a day / one bill is barred.
  // WARN only (never block) — lib/rules/cashReceiptLimit carries the dated, sourced rule.
  const cashWarning = paymentMode === 'cash'
    ? cashReceiptWarning(saleDate, grandTotal, sameDayCashFromCustomer(sales, customerId || undefined, saleDate, editingId ?? undefined))
    : null;

  // ── Item row helpers ──────────────────────────────────────────────────────
  const updateItem = (index: number, patch: Partial<SaleItem>) => {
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
      rate: stock.saleRate,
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
    setSaleDate(TODAY);
    setCustomerId('');
    setMemberId('');
    setCustomerName('');
    setCustomerPhone('');
    setItems([EMPTY_ITEM()]);
    setDiscount(0);
    setRoundOffOn(true); setRoundOffManual('');
    setCgstPct(0); setSgstPct(0); setIgstPct(0);
    setPaymentMode('cash');
    setBankAccountId('');
    setNarration('');
    setAdvanceText(null);
    setEditingId(null);
  };

  // ── Load sale into form for editing ───────────────────────────────────────
  const handleEdit = (sale: typeof sales[number]) => {
    setEditingId(sale.id);
    setSaleDate(sale.date);
    setCustomerId(sale.customerId || '');
    setMemberId(sale.memberId || '');
    setCustomerName(sale.customerName);
    setCustomerPhone(sale.customerPhone || '');
    setItems(sale.items.length ? sale.items.map(it => ({ ...it })) : [EMPTY_ITEM()]);
    setDiscount(sale.discount || 0);
    // An old bill (no round off) is edited as it was — never re-rounded behind the user's back.
    setRoundOffOn((sale.roundOff ?? 0) !== 0); setRoundOffManual('');
    setCgstPct(sale.cgstPct || 0);
    setSgstPct(sale.sgstPct || 0);
    setIgstPct(sale.igstPct || 0);
    setPaymentMode(sale.paymentMode);
    setCreditDays(sale.creditDays ? String(sale.creditDays) : '');
    creditDaysTouched.current = true;
    setBankAccountId(sale.bankAccountId || '');
    setNarration(sale.narration || '');
    setSavedSaleNo(null);
    setSavedSaleId(null);
    setActiveTab('new-sale');
  };

  // ── Save sale (create or update) ──────────────────────────────────────────
  const handleSave = () => {
    if (!customerName.trim()) {
      toast({
        title: language === 'hi' ? 'कृपया ग्राहक चुनें' : 'Please select a customer',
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

    // ⛔ HARD STOP: a sale can NEVER exceed available stock (and a 0-stock item can't be
    // sold at all — available 0 means any qty > 0 is blocked). This is what let the earlier
    // "sold 90 but only 85 in stock" happen. While editing, the qty being "given back"
    // (original sale reverted) is added back to availability so a valid edit isn't blocked.
    const original = editingId ? sales.find(s => s.id === editingId) : null;
    const overSold = validItems.filter(i => {
      const si = stockItems.find(s => s.id === i.itemId);
      if (!si) return false;
      const originalQty = original?.items.find(it => it.itemId === i.itemId)?.qty || 0;
      const effectiveAvailable = (stockMap[i.itemId] ?? 0) + originalQty;
      return i.qty > effectiveAvailable;
    });
    if (overSold.length > 0) {
      const names = overSold.map(i => {
        const originalQty = original?.items.find(it => it.itemId === i.itemId)?.qty || 0;
        const effectiveAvailable = (stockMap[i.itemId] ?? 0) + originalQty;
        return `${i.itemName} (${language === 'hi' ? 'उपलब्ध' : 'avail'}: ${effectiveAvailable}, ${language === 'hi' ? 'बिक्री' : 'selling'}: ${i.qty})`;
      }).join(', ');
      toast({
        title: language === 'hi' ? 'स्टॉक से अधिक बिक्री नहीं हो सकती' : 'Cannot sell more than available stock',
        description: (language === 'hi'
          ? 'इन वस्तुओं की मात्रा उपलब्ध स्टॉक से अधिक है — पहले खरीद/स्टॉक जोड़ें: '
          : 'These exceed available stock — add purchase/stock first: ') + names,
        variant: 'destructive',
      });
      return; // block the sale
    }

    // ⛔ HSN/SAC conditional-mandatory (Slice 3): only when GST is actually charged on
    // this invoice. GST law requires an HSN/SAC on a GST invoice; a non-GST sale is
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
        return; // block the sale
      }
    }

    const payload = {
      date: saleDate,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim() || undefined,
      customerId: customerId || undefined,
      // Sent on every save, edits included: an edit replaces the whole row, so leaving it out would wipe the tag.
      memberId: memberId || undefined,
      items: validItems,
      totalAmount,
      discount,
      netAmount,
      cgstPct, sgstPct, igstPct,
      cgstAmount, sgstAmount, igstAmount,
      taxAmount, grandTotal, roundOff,
      paymentMode,
      bankAccountId: paymentMode === 'bank' ? (bankAccountId || undefined) : undefined,
      creditDays: paymentMode === 'credit' ? (Math.floor(Number(creditDays)) || null) : null,
      narration: narration.trim(),
      createdBy: user?.name ?? 'Unknown',
    };

    try {
      if (editingId) {
        const updated = updateSale(editingId, payload);
        if (updated) {
          setSavedSaleNo(updated.saleNo);
          setSavedSaleId(null);
          toast({
            title: language === 'hi'
              ? `बिक्री अपडेट हुई: ${updated.saleNo}`
              : `Sale updated: ${updated.saleNo}`,
          });
          resetForm();
          setActiveTab('sale-list');
        }
      } else {
        // The bill first; the advance only once the bill is in the cloud. If that is refused the bill stays, unpaid.
        const fromAdvance = payFromAdvance && advanceOffer ? advanceOffer.amount : 0;
        const newSale = addSale(payload, fromAdvance > 0 ? {
          onSaved: async ({ id, docNo }) => {
            const done = await applyAdvance({
              side: 'sale', partyId: customerId, bills: [{ billId: id, amount: fromAdvance }],
              failTitle: language === 'hi' ? `बिल ${docNo} सहेजा गया, पर अग्रिम नहीं लगा` : `Bill ${docNo} is saved, but the advance was not applied`,
            });
            if (done) toast({ title: language === 'hi' ? `✅ बिल ${docNo} सहेजा गया` : `✅ Bill ${docNo} saved`, description: language === 'hi' ? `₹${fromAdvance.toLocaleString('en-IN')} अग्रिम से लगा।` : `₹${fromAdvance.toLocaleString('en-IN')} paid from the advance.` });
          },
        } : undefined);
        setSavedSaleNo(newSale.saleNo);
        setSavedSaleId(newSale.id || null);
        // Posting service: the server issues the number after this returns — DataContext toasts it then.
        // ARCH-03: the "saved" toast comes from the server save (with the official number), never from here.
        resetForm();
      }
    } catch (err) {
      toast({
        title: language === 'hi' ? 'बिक्री पोस्ट नहीं हुई' : 'Sale not posted',
        description: err instanceof Error ? err.message : undefined,
        variant: 'destructive',
        duration: 10000,
      });
    }
  };

  // ── Delete sale ───────────────────────────────────────────────────────────
  const handleDelete = () => {
    if (!deleteId) return;
    const done = deleteSale(deleteId);   // H4: false = refused (lock / permission / live return) — the context already toasted why
    setDeleteId(null);
    if (done) toast({ title: language === 'hi' ? 'बिक्री हटाई गई' : 'Sale deleted' });
  };

  // ── Download Invoice PDF ──────────────────────────────────────────────────
  // Bill-wise receipts applied per sale — the same map Bills Outstanding reads (RULE 2).
  const billSettled = useMemo(() => getBillReceivedMap(billVouchers), [billVouchers]);
  const billReturned = useMemo(() => getSaleReturnedMap(salesReturns), [salesReturns]);

  const vouchersByBill = useMemo(() => getVouchersByBill(billVouchers), [billVouchers]);

  // What a credit bill prints about its payment. Not for member store credit (recovered through Member Credit).
  const salePaymentState = (sale: typeof sales[number]) => sale.paymentMode === 'credit' && !sale.memberId
    ? getBillPaymentState({ id: sale.id, date: sale.date, total: sale.grandTotal ?? sale.netAmount ?? 0 }, vouchersByBill.get(sale.id) ?? [], billReturned[sale.id] || 0)
    : undefined;

  // WhatsApp share: to the linked customer, else the walk-in phone, else the member buyer.
  const saleShare = (sale: typeof sales[number]) => {
    const customer = sale.customerId ? customers.find(c => c.id === sale.customerId) : undefined;
    const member = sale.memberId ? members.find(m => m.id === sale.memberId) : undefined;
    // A member's store-credit sale is recovered through Member Credit, not bill-wise — its balance isn't known here.
    const balance = sale.paymentMode === 'credit' && !sale.memberId
      ? getBillStatus(sale, billSettled[sale.id] || 0, billReturned[sale.id] || 0).balance : undefined;
    const fromAdvance = salePaymentState(sale)?.kind === 'paid-advance';
    return {
      phone: customer?.mobile || customer?.phone || sale.customerPhone || member?.phone,
      message: saleBillMessage({
        customerName: customer?.legalName || customer?.name || sale.customerName || member?.name,
        societyName: society.nameHi || society.name,
        saleNo: sale.saleNo, date: fmtDate(sale.date), grandTotal: sale.grandTotal || sale.netAmount,
        paymentMode: sale.paymentMode, itemCount: sale.items.length, balance, fromAdvance,
      }),
    };
  };

  const handleDownloadInvoice = (sale: typeof sales[number], output: 'save' | 'file' = 'save'): File | void => {
    const customer = sale.customerId ? customers.find(c => c.id === sale.customerId) : undefined;
    // Build invoice input — fallback to embedded sale.customerName/Phone if no linked customer
    const invoiceCustomer = customer ? {
      legalName: customer.legalName || customer.name,
      name: customer.name,
      tradeName: customer.tradeName,
      mailingName: customer.mailingName,
      customerType: customer.customerType,
      addressLine1: customer.addressLine1 || customer.address,
      addressLine2: customer.addressLine2,
      address: customer.address,
      city: customer.city,
      state: customer.state,
      pincode: customer.pincode,
      country: customer.country,
      mobile: customer.mobile || customer.phone,
      phone: customer.phone,
      email: customer.email,
      gstin: customer.gstin || customer.gstNo,
      gstNo: customer.gstNo,
      pan: customer.pan,
      placeOfSupply: customer.placeOfSupply,
      contactPerson: customer.contactPerson,
    } : {
      name: sale.customerName,
      legalName: sale.customerName,
      phone: sale.customerPhone,
      mobile: sale.customerPhone,
    };
    // Enrich items with HSN from stockItems where available
    const enrichedItems = sale.items.map(it => ({
      itemName: it.itemName,
      unit: it.unit,
      qty: it.qty,
      rate: it.rate,
      amount: it.amount,
      hsn: stockItems.find(s => s.id === it.itemId)?.hsnCode,
    }));
    try {
      const input: Parameters<typeof generateSaleInvoicePDF>[0] = {
        saleNo: sale.saleNo,
        date: sale.date,
        customer: invoiceCustomer,
        items: enrichedItems,
        totalAmount: sale.totalAmount,
        discount: sale.discount || 0,
        roundOff: sale.roundOff || 0,
        netAmount: sale.netAmount,
        cgstPct: sale.cgstPct || 0,
        sgstPct: sale.sgstPct || 0,
        igstPct: sale.igstPct || 0,
        cgstAmount: sale.cgstAmount || 0,
        sgstAmount: sale.sgstAmount || 0,
        igstAmount: sale.igstAmount || 0,
        taxAmount: sale.taxAmount || 0,
        grandTotal: sale.grandTotal || sale.netAmount,
        paymentMode: sale.paymentMode,
        paymentStatus: salePaymentState(sale),
        creditDays: sale.creditDays,
        dueDate: sale.dueDate,
        lateFeeRule: sale.lateFeeRule,
        narration: sale.narration,
      };
      // PERF-02: the share path cannot await (Safari), so it uses the module the share menu preloaded.
      if (output === 'file') {
        const pdf = pdfNow();
        if (!pdf) throw new Error('PDF module not loaded yet');
        return pdf.generateSaleInvoicePDF(input, society, { output });
      }
      void generateSaleInvoicePDF(input, society, { output }).then((r) => {
        if (r !== null) toast({ title: language === 'hi' ? `Invoice download: ${sale.saleNo}` : `Invoice downloaded: ${sale.saleNo}` });
      });
    } catch (err) {
      if (output === 'file') throw err;
      toast({
        title: language === 'hi' ? 'PDF नहीं बना' : 'Could not generate PDF',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      });
    }
  };

  // ── Filtered sales ────────────────────────────────────────────────────────
  const filteredSales = useMemo(() => {
    return sales.filter(s => {
      if (!matchesActiveBranch(s.branchId)) return false;   // ECR-17: same branch scope as the Sale Register (RULE 2)
      if (filterFrom && s.date < filterFrom) return false;
      if (filterTo && s.date > filterTo) return false;
      if (filterCustomer && !s.customerName.toLowerCase().includes(filterCustomer.toLowerCase())) return false;
      if (filterMode !== 'all' && s.paymentMode !== filterMode) return false;
      return true;
    });
  }, [sales, filterFrom, filterTo, filterCustomer, filterMode, matchesActiveBranch]);

  const handleCSV = () => {
    const headers = ['Sale No', 'Date', 'Customer', 'Phone', 'Items', 'Net Amount', 'Payment Mode'];
    const rows = filteredSales.map(s => [s.saleNo || '', s.date, s.customerName || '', s.customerPhone || '', s.items?.length || 0, s.netAmount || 0, s.paymentMode || '']);
    downloadCSV(headers, rows, 'sales.csv');
  };
  const handleExcel = () => {
    const headers = ['Sale No', 'Date', 'Customer', 'Phone', 'Items', 'Net Amount', 'Payment Mode'];
    const rows = filteredSales.map(s => [s.saleNo || '', s.date, s.customerName || '', s.customerPhone || '', s.items?.length || 0, s.netAmount || 0, s.paymentMode || '']);
    downloadExcelSingle(headers, rows, 'sales.xlsx', 'Sales');
  };

  // ── Summary stats ─────────────────────────────────────────────────────────
  const totalCount = filteredSales.length;
  // Bill amounts (GST + round off included) — the Sale Register's total. These cards summed netAmount (the
  // taxable value BEFORE GST), so "कुल राशि" here never matched the register (RULE 2).
  const billAmt = (x: { grandTotal?: number; netAmount: number }) => x.grandTotal ?? x.netAmount;
  const totalNet = filteredSales.reduce((s, sale) => s + billAmt(sale), 0);
  const cashTotal = filteredSales.filter(s => s.paymentMode === 'cash').reduce((s, sale) => s + billAmt(sale), 0);
  const creditTotal = filteredSales.filter(s => s.paymentMode === 'credit').reduce((s, sale) => s + billAmt(sale), 0);

  return (
    <div className="p-4 space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="p-2 bg-blue-100 rounded-lg">
          <ShoppingCart className="h-6 w-6 text-blue-700" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            {language === 'hi' ? 'बिक्री प्रबंधन' : 'Sale Management'}
          </h1>
          <p className="text-sm text-gray-500">{society.name}</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'new-sale' | 'sale-list')}>
        <TabsList className="grid w-full max-w-sm grid-cols-2">
          <TabsTrigger value="new-sale">
            {editingId
              ? (language === 'hi' ? 'बिक्री संपादन' : 'Edit Sale')
              : (language === 'hi' ? 'नई बिक्री' : 'New Sale')}
          </TabsTrigger>
          <TabsTrigger value="sale-list">
            {language === 'hi' ? 'बिक्री सूची' : 'Sale List'}
          </TabsTrigger>
        </TabsList>

        {/* ── Tab 1: New Sale Entry ─────────────────────────────────────── */}
        <TabsContent value="new-sale" className="space-y-4 mt-4">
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
          {shownSaleNo && (
            <div className="flex items-center gap-3 p-3 bg-green-50 border border-green-200 rounded-lg">
              <span className="text-green-700 font-medium">
                {language === 'hi'
                  ? `बिक्री सफलतापूर्वक सहेजी गई — ${shownSaleNo}`
                  : `Sale saved successfully — ${shownSaleNo}`}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-green-700"
                onClick={() => { setSavedSaleNo(null); setSavedSaleId(null); }}
              >
                ×
              </Button>
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {language === 'hi' ? 'बिक्री विवरण' : 'Sale Details'}
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'तिथि' : 'Date'}</Label>
                <Input
                  type="date"
                  value={saleDate}
                  onChange={e => setSaleDate(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>
                  {language === 'hi' ? 'ग्राहक' : 'Customer'}
                  <span className="text-red-500 ml-1">*</span>
                </Label>
                <Select
                  value={customerId || (customerName === 'Cash' ? '__cash__' : '')}
                  onValueChange={val => {
                    if (val === '__new_party__') { setPartyCreateOpen(true); return; }
                    if (val === '__cash__') {
                      setCustomerId('');
                      setCustomerName('Cash');
                      setCustomerPhone('');
                    } else {
                      const cus = customers.find(c => c.id === val);
                      setCustomerId(val);
                      setCustomerName(cus?.name || '');
                      setCustomerPhone(cus?.phone || '');
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={language === 'hi' ? 'ग्राहक चुनें' : 'Select customer'} />
                  </SelectTrigger>
                  <SelectContent>
                    {allowedQuickKinds(user?.role, ['customer']).length > 0 && (
                      <SelectItem value="__new_party__" className="text-primary font-medium">{language === 'hi' ? '+ नया ग्राहक जोड़ें…' : '+ Add new customer…'}</SelectItem>
                    )}
                    <SelectItem value="__cash__">
                      {language === 'hi' ? '💵 नकद ग्राहक' : '💵 Cash Customer'}
                    </SelectItem>
                    {customers.filter(c => c.isActive).map(c => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{language === 'hi' ? 'फोन' : 'Phone'}</Label>
                <Input
                  value={customerPhone}
                  readOnly
                  placeholder={language === 'hi' ? 'स्वतः भरेगा' : 'Auto-filled'}
                  className="bg-muted/50"
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>{language === 'hi' ? 'सदस्य को बिक्री? (वैकल्पिक)' : 'Sold to a member? (optional)'}</Label>
                <MemberPicker value={memberId} onChange={setMemberId} triggerClassName="h-10"
                  noneLabel={language === 'hi' ? 'नहीं — गैर-सदस्य' : 'No — non-member'} />
                <p className="text-xs text-muted-foreground">
                  {language === 'hi'
                    ? 'सदस्य चुनने पर यह बिक्री "सदस्य / गैर-सदस्य कारोबार" report में सदस्यों के खाते में गिनी जाएगी।'
                    : 'With a member chosen, this sale counts under members in the "Member / non-member turnover" report.'}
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
                    <TableHead className="w-20">{language === 'hi' ? 'स्टॉक' : 'Stock'}</TableHead>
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
                        {(() => {
                          const avail = stockMap[item.itemId] ?? 0;
                          const insufficient = item.itemId && item.qty > avail;
                          return item.itemId ? (
                            <Badge variant="outline" className={cn('text-xs font-mono', insufficient ? 'border-destructive text-destructive bg-destructive/10' : 'border-success text-success bg-success/10')}>
                              {avail}
                            </Badge>
                          ) : <span className="text-xs text-muted-foreground">—</span>;
                        })()}
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const avail = stockMap[item.itemId] ?? 0;
                          const insufficient = item.itemId && item.qty > avail;
                          return (
                            <div className="flex items-center gap-1">
                              <Input
                                type="number"
                                min={1}
                                value={item.qty}
                                onChange={e => updateItem(index, { qty: Math.max(0, Number(e.target.value)) })}
                                className={cn('w-20', insufficient && 'border-destructive')}
                              />
                              {insufficient && <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />}
                            </div>
                          );
                        })()}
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
                  {language === 'hi' ? 'राशि एवं GST विवरण' : 'Amount & GST'}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span>{language === 'hi' ? 'उप-योग' : 'Subtotal'}</span>
                  <span>{fmt(totalAmount)}</span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span title={language === 'hi' ? 'GST से पहले घटती है — कर-योग्य राशि कम होती है' : 'Before GST — reduces the taxable value'}>{language === 'hi' ? 'व्यापार छूट (₹)' : 'Trade Discount (₹)'}</span>
                  <Input type="number" min={0} value={discount} onChange={e => setDiscount(Math.max(0, Number(e.target.value)))} className="w-28 h-7 text-right" />
                </div>
                <div className="flex justify-between font-medium border-t pt-1">
                  <span>{language === 'hi' ? 'कर योग्य राशि' : 'Taxable Amount'}</span>
                  <span>{fmt(netAmount)}</span>
                </div>
                <div className="border-t pt-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">CGST %</span>
                    <Input type="number" min={0} max={14} step={0.5} value={cgstPct} onChange={e => setCgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right" />
                    <span className="w-24 text-right text-blue-600">{cgstAmount > 0 ? fmt(cgstAmount) : '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">SGST %</span>
                    <Input type="number" min={0} max={14} step={0.5} value={sgstPct} onChange={e => setSgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right" />
                    <span className="w-24 text-right text-blue-600">{sgstAmount > 0 ? fmt(sgstAmount) : '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">IGST %</span>
                    <Input type="number" min={0} max={28} step={0.5} value={igstPct} onChange={e => setIgstPct(Math.max(0, Number(e.target.value)))} className="w-20 h-7 text-right" />
                    <span className="w-24 text-right text-blue-600">{igstAmount > 0 ? fmt(igstAmount) : '—'}</span>
                  </div>
                </div>
                {/* RPT-09: the tax head must follow the place of supply — CGST+SGST within the state, IGST across states. */}
                {(() => {
                  const sc = societyStateCode(society);
                  const party = customers.find(c => c.id === customerId);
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
                {taxAmount > 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground border-t pt-1">
                    <span>{language === 'hi' ? 'कुल GST' : 'Total GST'}</span>
                    <span className="text-blue-600">{fmt(taxAmount)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 border-t pt-1">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                    <input type="checkbox" checked={roundOffOn} onChange={e => { setRoundOffOn(e.target.checked); setRoundOffManual(''); }} />
                    {language === 'hi' ? 'राउंड ऑफ (पूरे रुपये तक)' : 'Round off (to the rupee)'}
                  </label>
                  {roundOffOn ? (
                    <Input type="number" step={0.01} min={-MAX_ROUND_OFF} max={MAX_ROUND_OFF}
                      value={roundOffManual.trim() !== '' ? roundOffManual : String(roundOff)}
                      onChange={e => setRoundOffManual(e.target.value)}
                      title={language === 'hi' ? `अपने-आप भरता है; ±${MAX_ROUND_OFF} तक बदल सकते हैं` : `Automatic; you may change it within ±${MAX_ROUND_OFF}`}
                      className="w-24 h-7 text-right" />
                  ) : <span className="text-xs text-muted-foreground">—</span>}
                </div>
                <div className="flex justify-between font-bold text-base border-t pt-2">
                  <span>{language === 'hi' ? 'कुल देय राशि' : 'Grand Total'}</span>
                  <span className="text-green-700">{fmt(grandTotal)}</span>
                </div>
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
                {cashWarning && (
                  <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2">
                    ⚠️ {cashReceiptWarningText(cashWarning, language === 'hi')}
                  </p>
                )}
                {advanceOffer && (
                  <AdvanceOnBill side="sale" offer={advanceOffer} billTotal={grandTotal} credit={paymentMode === 'credit'} text={advanceText} onText={setAdvanceText}
                    onUseCredit={() => { setPaymentMode('credit'); setAdvanceText(null); }} hi={language === 'hi'} />
                )}
                {paymentMode === 'credit' && (
                  <CreditTermsField value={creditDays} billDate={saleDate} hi={language === 'hi'} onChange={v => { creditDaysTouched.current = true; setCreditDays(v); }} />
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

          <div className="flex justify-end">
            {editingId && (
              <Button variant="outline" onClick={resetForm} className="mr-2">
                {language === 'hi' ? 'रद्द करें' : 'Cancel'}
              </Button>
            )}
            <Button onClick={handleSave} className="px-8">
              {editingId
                ? (language === 'hi' ? 'अपडेट करें' : 'Update Sale')
                : (language === 'hi' ? 'बिक्री सहेजें' : 'Save Sale')}
            </Button>
          </div>
        </TabsContent>

        {/* ── Tab 2: Sale List ──────────────────────────────────────────── */}
        <TabsContent value="sale-list" className="space-y-4 mt-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'कुल बिक्री' : 'Total Sales'}</p>
                <p className="text-2xl font-bold text-blue-700">{totalCount}</p>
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
                <p className="text-xs text-gray-500">{language === 'hi' ? 'नकद बिक्री' : 'Cash Sales'}</p>
                <p className="text-xl font-bold text-green-700">{fmt(cashTotal)}</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-gray-500">{language === 'hi' ? 'उधार बिक्री' : 'Credit Sales'}</p>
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
                  <Label>{language === 'hi' ? 'ग्राहक खोजें' : 'Search Customer'}</Label>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
                    <Input
                      className="pl-8"
                      value={filterCustomer}
                      onChange={e => setFilterCustomer(e.target.value)}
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
                    <TableHead>{language === 'hi' ? 'बिक्री नं.' : 'Sale No.'}</TableHead>
                    <TableHead>{language === 'hi' ? 'तिथि' : 'Date'}</TableHead>
                    <TableHead>{language === 'hi' ? 'ग्राहक' : 'Customer'}</TableHead>
                    <TableHead className="text-center">{language === 'hi' ? 'वस्तुएं' : 'Items'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'शुद्ध राशि' : 'Net Amount'}</TableHead>
                    <TableHead>{language === 'hi' ? 'भुगतान' : 'Payment'}</TableHead>
                    <TableHead className="text-right">{language === 'hi' ? 'कार्य' : 'Actions'}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSales.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-8 text-gray-400">
                        {language === 'hi' ? 'कोई डेटा नहीं' : 'No data available'}
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredSales
                      .slice()
                      .sort((a, b) => b.date.localeCompare(a.date))
                      .map(sale => (
                        <TableRow key={sale.id}>
                          <TableCell className="font-mono text-sm">{sale.saleNo}</TableCell>
                          <TableCell>{fmtDate(sale.date)}</TableCell>
                          <TableCell>
                            <div>{sale.customerName}</div>
                            {sale.customerPhone && (
                              <div className="text-xs text-gray-400">{sale.customerPhone}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-center">{sale.items.length}</TableCell>
                          <TableCell className="text-right font-semibold">{fmt(sale.netAmount)}</TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={cn(paymentModeBadgeClass[sale.paymentMode])}
                            >
                              {paymentModeLabel[sale.paymentMode][language]}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-1 justify-end">
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setViewSale(sale)}
                                title={language === 'hi' ? 'देखें' : 'View'}
                              >
                                <Eye className="h-4 w-4 text-blue-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleDownloadInvoice(sale)}
                                title={language === 'hi' ? 'Invoice PDF' : 'Invoice PDF'}
                              >
                                <Printer className="h-4 w-4 text-green-600" />
                              </Button>
                              {(() => {
                                const share = saleShare(sale);
                                return <WhatsAppShareButton kind="sale" iconOnly hi={language === 'hi'} phone={share.phone} message={share.message}
                                  getPdf={() => handleDownloadInvoice(sale, 'file')} />;
                              })()}
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleEdit(sale)}
                                title={language === 'hi' ? 'संपादन' : 'Edit'}
                              >
                                <Pencil className="h-4 w-4 text-amber-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeleteId(sale.id)}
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

      {/* ── View Sale Dialog ──────────────────────────────────────────────── */}
      <Dialog open={!!viewSale} onOpenChange={() => setViewSale(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {language === 'hi' ? 'बिक्री विवरण' : 'Sale Details'} — {viewSale?.saleNo}
            </DialogTitle>
          </DialogHeader>
          {viewSale && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'तिथि' : 'Date'}</p>
                  <p className="font-medium">{fmtDate(viewSale.date)}</p>
                </div>
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'ग्राहक' : 'Customer'}</p>
                  <p className="font-medium">{viewSale.customerName}</p>
                </div>
                {viewSale.customerPhone && (
                  <div>
                    <p className="text-gray-500">{language === 'hi' ? 'फोन' : 'Phone'}</p>
                    <p className="font-medium">{viewSale.customerPhone}</p>
                  </div>
                )}
                <div>
                  <p className="text-gray-500">{language === 'hi' ? 'भुगतान विधि' : 'Payment'}</p>
                  <Badge variant="outline" className={cn(paymentModeBadgeClass[viewSale.paymentMode])}>
                    {paymentModeLabel[viewSale.paymentMode][language]}
                  </Badge>
                </div>
                {viewSale.narration && (
                  <div className="col-span-2">
                    <p className="text-gray-500">{language === 'hi' ? 'नोट' : 'Narration'}</p>
                    <p className="font-medium">{viewSale.narration}</p>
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
                  {viewSale.items.map((item, i) => (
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

              <div className="space-y-1 text-sm border-t pt-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">{language === 'hi' ? 'उप-योग' : 'Subtotal'}</span>
                  <span>{fmt(viewSale.totalAmount)}</span>
                </div>
                {viewSale.discount > 0 && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">{language === 'hi' ? 'व्यापार छूट' : 'Trade Discount'}</span>
                    <span className="text-red-600">- {fmt(viewSale.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-medium border-t pt-1">
                  <span>{language === 'hi' ? 'कर योग्य राशि' : 'Taxable Amount'}</span>
                  <span>{fmt(viewSale.netAmount)}</span>
                </div>
                {(viewSale.cgstAmount > 0) && (
                  <div className="flex justify-between text-blue-600">
                    <span>CGST ({viewSale.cgstPct}%)</span>
                    <span>{fmt(viewSale.cgstAmount)}</span>
                  </div>
                )}
                {(viewSale.sgstAmount > 0) && (
                  <div className="flex justify-between text-blue-600">
                    <span>SGST ({viewSale.sgstPct}%)</span>
                    <span>{fmt(viewSale.sgstAmount)}</span>
                  </div>
                )}
                {(viewSale.igstAmount > 0) && (
                  <div className="flex justify-between text-blue-600">
                    <span>IGST ({viewSale.igstPct}%)</span>
                    <span>{fmt(viewSale.igstAmount)}</span>
                  </div>
                )}
                {(viewSale.taxAmount > 0) && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{language === 'hi' ? 'कुल GST' : 'Total GST'}</span>
                    <span className="text-blue-600">{fmt(viewSale.taxAmount)}</span>
                  </div>
                )}
                {(viewSale.roundOff ?? 0) !== 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{language === 'hi' ? 'राउंड ऑफ' : 'Round off'}</span>
                    <span>{(viewSale.roundOff ?? 0) > 0 ? '+' : '−'} {fmt(Math.abs(viewSale.roundOff ?? 0))}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-base border-t pt-2">
                  <span>{language === 'hi' ? 'कुल देय राशि' : 'Grand Total'}</span>
                  <span className="text-green-700">{fmt(viewSale.grandTotal ?? viewSale.netAmount)}</span>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => handleDownloadInvoice(viewSale)}
                  className="gap-2"
                >
                  <Printer className="h-4 w-4" />
                  {language === 'hi' ? 'Invoice PDF Download' : 'Download Invoice PDF'}
                </Button>
                {(() => {
                  const share = saleShare(viewSale);
                  return <WhatsAppShareButton kind="sale" hi={language === 'hi'} phone={share.phone} message={share.message}
                    getPdf={() => handleDownloadInvoice(viewSale, 'file')} className="h-10 gap-2" />;
                })()}
                <Button
                  variant="outline"
                  onClick={() => { const s = viewSale; setViewSale(null); handleEdit(s); }}
                  className="gap-2"
                >
                  <Pencil className="h-4 w-4" />
                  {language === 'hi' ? 'इस बिक्री को संपादित करें' : 'Edit this Sale'}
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
                ? 'इस बिक्री का बही-वाउचर (और GST वाउचर) उलट दिया जाएगा और घटाया गया स्टॉक वापस जोड़ दिया जाएगा। वाउचर "हटाए गए वाउचर" में सुरक्षित रहेगा (स्थायी रूप से नहीं मिटता)।'
                : "This sale's ledger voucher (and any GST vouchers) will be reversed and the stock it reduced will be added back. The voucher is kept under Deleted Vouchers (not permanently erased)."}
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

      {/* Inline customer create — selected only once the customer AND its ledger are saved. */}
      <QuickCreateMaster open={partyCreateOpen} onOpenChange={setPartyCreateOpen} kinds={['customer']}
        onCreated={(c) => { setCustomerId(c.recordId || ''); setCustomerName(c.name); setCustomerPhone(''); }} />
      {/* ── Quick Add New Item (with Sales/Purchase A/c) ─────────────────── */}
      {canCreateItem && <QuickItemDialog open={quickAddOpen} onOpenChange={setQuickAddOpen} mode="sale" onCreated={handleQuickAdded} />}
    </div>
  );
};

export default SaleManagement;
