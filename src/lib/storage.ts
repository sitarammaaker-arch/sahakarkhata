import type { Voucher, Member, LedgerAccount, SocietySettings, VoucherCounters, Loan, Asset, AuditObjection, StockItem, StockMovement, Sale, Purchase, Employee, SalaryRecord, VoucherType, Supplier, Customer, HousingFlat, MaintenanceBill, HousingChargeHead, HousingFundInvestment, HousingComplaint, HousingParking, HousingTransfer, HousingInsurance, HousingAmc, HousingDocument, HousingBuilding, DairyRateChart, MilkEntry, DairySettlement, DairyDispatch, DairyInputIssue, DairyDistribution, WorkOrder, MusterEntry, Worker, Department, DepartmentBill, WorkerAdvance, PfEsiRun, ConsumerPrice, PatronageRun, PurchaseOrder, SalesReturn, PurchaseReturn, BankReconciliationRecord, TdsEntry, TdsChallan, TdsChallanLink, TransportVehicle, TransportTrip, VehicleExpense } from '@/types';
import type { Farmer, ProcurementLot, ProcurementEvent, QualityTest, MoistureRecord, JForm, FinancialIntentRecord, PostingRequest, PostingRuleResult, FarmerSettlement, Crop, Variety, Season, Agency, ProcurementCentre, MSPRate, DeductionRule, QualitySpec, BardanaType, Arhtiya } from '@/lib/procurement';
import type { BardanaMovement } from '@/lib/marketing/bardana';
import { cacheOff } from '@/lib/firm/session';
import type { ProcurementDispatch, AgencyBill } from '@/lib/marketing/agencyBilling';
import type { DealerLicence, SchemeClaim } from '@/lib/marketing/dealerCompliance';
import type { Transporter, HiredTrip } from '@/lib/marketing/transport';
import { composeDocumentNumber, parseDocumentNumber } from './documentNumber';

// ── Voucher Template ──────────────────────────────────────────────────────────
export interface VoucherTemplate {
  id: string;
  label: string;       // English
  labelHi: string;     // Hindi
  icon: string;        // emoji
  type: VoucherType;
  debitAccountId: string;
  creditAccountId: string;
  category: 'receipt' | 'payment' | 'contra';
  /** UX-02: when set, the tile opens this screen instead of a plain voucher form — the money must move
   *  through a register that also moves the member's record (a bare voucher would leave them apart). */
  route?: string;
}

// 15 common cooperative society transactions
export const VOUCHER_TEMPLATES: VoucherTemplate[] = [
  // ── Receipt (Paisa Aaya) ──────────────────────────────────────────────────
  { id: 'share_cap',   label: 'Member Share Capital',  labelHi: 'सदस्य शेयर पूंजी',    icon: '👤', type: 'receipt', debitAccountId: '3301', creditAccountId: '1102', category: 'receipt', route: '/share-register' },
  { id: 'adm_fee',     label: 'Admission Fee',         labelHi: 'प्रवेश शुल्क',         icon: '🎟️', type: 'receipt', debitAccountId: '3301', creditAccountId: '4407', category: 'receipt' },
  { id: 'fert_sale',   label: 'Fertilizer/Seed Sale',  labelHi: 'उर्वरक/बीज बिक्री',   icon: '🌾', type: 'receipt', debitAccountId: '3301', creditAccountId: '4101', category: 'receipt' },
  { id: 'commission',  label: 'Commission Received',   labelHi: 'कमीशन/दामी आई',        icon: '💰', type: 'receipt', debitAccountId: '3301', creditAccountId: '4201', category: 'receipt' },
  { id: 'rent_in',     label: 'Rent Received',         labelHi: 'किराया मिला',           icon: '🏠', type: 'receipt', debitAccountId: '3301', creditAccountId: '4401', category: 'receipt' },
  { id: 'interest_in', label: 'Interest Received',     labelHi: 'ब्याज मिला',            icon: '📈', type: 'receipt', debitAccountId: '3301', creditAccountId: '4403', category: 'receipt' },
  { id: 'bank_wd',     label: 'Cash from Bank',        labelHi: 'बैंक से नकद निकाला',   icon: '🏦', type: 'contra', debitAccountId: '3301', creditAccountId: '3302', category: 'receipt' },
  // ── Payment (Paisa Gaya) ──────────────────────────────────────────────────
  { id: 'salary',      label: 'Salary Paid',           labelHi: 'वेतन दिया',             icon: '👨‍💼', type: 'payment', debitAccountId: '5201', creditAccountId: '3301', category: 'payment' },
  { id: 'wages',       label: 'Wages Paid',            labelHi: 'मजदूरी दी',             icon: '🔨', type: 'payment', debitAccountId: '5202', creditAccountId: '3301', category: 'payment' },
  { id: 'electricity', label: 'Electricity Bill',      labelHi: 'बिजली का बिल',          icon: '⚡', type: 'payment', debitAccountId: '5302', creditAccountId: '3301', category: 'payment' },
  { id: 'telephone',   label: 'Telephone Bill',        labelHi: 'फोन का बिल',            icon: '📞', type: 'payment', debitAccountId: '5304', creditAccountId: '3301', category: 'payment' },
  { id: 'repair',      label: 'Repair Expense',        labelHi: 'मरम्मत खर्च',           icon: '🔧', type: 'payment', debitAccountId: '5402', creditAccountId: '3301', category: 'payment' },
  { id: 'purchase',    label: 'Cash Purchase',         labelHi: 'नकद खरीदी',             icon: '🛒', type: 'payment', debitAccountId: '5101', creditAccountId: '3301', category: 'payment' },
  { id: 'bank_dep',    label: 'Cash to Bank',          labelHi: 'बैंक में नकद जमा',      icon: '🏦', type: 'contra', debitAccountId: '3302', creditAccountId: '3301', category: 'payment' },
  { id: 'audit_fee',   label: 'Audit Fee',             labelHi: 'लेखा परीक्षण शुल्क',    icon: '📋', type: 'payment', debitAccountId: '5306', creditAccountId: '3301', category: 'payment' },
];

const KEYS = {
  vouchers: 'sahayata_vouchers',
  members: 'sahayata_members',
  accounts: 'sahayata_accounts',
  society: 'sahayata_society',
  counters: 'sahayata_counters',
  auth: 'sahayata_auth',
  loans: 'sahayata_loans',
  assets: 'sahayata_assets',
  loanCounter: 'sahayata_loan_counter',
  assetCounter: 'sahayata_asset_counter',
  auditObjections: 'sahayata_audit_objections',
  objectionCounter: 'sahayata_objection_counter',
  stockItems: 'sahayata_stock_items',
  stockMovements: 'sahayata_stock_movements',
  itemCounter: 'sahayata_item_counter',
  sales: 'sahayata_sales',
  saleCounter: 'sahayata_sale_counter',
  purchases: 'sahayata_purchases',
  purchaseCounter: 'sahayata_purchase_counter',
  employees: 'sahayata_employees',
  empCounter: 'sahayata_emp_counter',
  salaryRecords: 'sahayata_salary_records',
  salaryCounter: 'sahayata_salary_counter',
  suppliers: 'sahayata_suppliers',
  supplierCounter: 'sahayata_supplier_counter',
  customers: 'sahayata_customers',
  customerCounter: 'sahayata_customer_counter',
  procurementFarmers: 'sahayata_procurement_farmers',
  procurementLots: 'sahayata_procurement_lots',
  procurementEvents: 'sahayata_procurement_events',
  procurementQualityTests: 'sahayata_procurement_quality_tests',
  procurementMoistureRecords: 'sahayata_procurement_moisture_records',
  procurementJForms: 'sahayata_procurement_jforms',
  procurementFinancialIntents: 'sahayata_procurement_financial_intents',
  procurementPostingRequests: 'sahayata_procurement_posting_requests',
  procurementPostingRuleResults: 'sahayata_procurement_posting_rule_results',
  procurementSettlements: 'sahayata_procurement_settlements',
  procurementCrops: 'sahayata_procurement_crops',
  procurementVarieties: 'sahayata_procurement_varieties',
  procurementSeasons: 'sahayata_procurement_seasons',
  procurementAgencies: 'sahayata_procurement_agencies',
  procurementCentres: 'sahayata_procurement_centres',
  procurementMspRates: 'sahayata_procurement_msp_rates',
  procurementDeductionRules: 'sahayata_procurement_deduction_rules',
  procurementQualitySpecs: 'sahayata_procurement_quality_specs',
  procurementBardanaTypes: 'sahayata_procurement_bardana_types',
  marketingTransporters: 'sahayata_marketing_transporters',
  procurementArhtiyas: 'sahayata_procurement_arhtiyas',
  procurementBardanaMovements: 'sahayata_procurement_bardana_movements',
  procurementDispatches: 'sahayata_procurement_dispatches',
  procurementAgencyBills: 'sahayata_procurement_agency_bills',
  dealerLicences: 'sahayata_dealer_licences',
  schemeClaims: 'sahayata_scheme_claims',
  hiredTrips: 'sahayata_hired_trips',
  transportVehicles: 'sahayata_transport_vehicles',
  transportTrips: 'sahayata_transport_trips',
  transportVehicleExpenses: 'sahayata_transport_vehicle_expenses',
  consumerPrices: 'sahayata_consumer_prices',
  consumerPatronageRuns: 'sahayata_consumer_patronage_runs',
  consumerPurchaseOrders: 'sahayata_consumer_purchase_orders',
  salesReturns: 'sahayata_sales_returns',
  purchaseReturns: 'sahayata_purchase_returns',
  bankReconciliations: 'sahayata_bank_reconciliations',
  tdsEntries: 'sahayata_tds_entries',
  tdsChallans: 'sahayata_tds_challans',
  tdsChallanLinks: 'sahayata_tds_challan_links',
  housingFlats: 'sahayata_housing_flats',
  maintenanceBills: 'sahayata_maintenance_bills',
  housingChargeHeads: 'sahayata_housing_charge_heads',
  housingFundInvestments: 'sahayata_housing_fund_investments',
  housingComplaints: 'sahayata_housing_complaints',
  housingParking: 'sahayata_housing_parking',
  housingTransfers: 'sahayata_housing_transfers',
  housingInsurance: 'sahayata_housing_insurance',
  housingAmc: 'sahayata_housing_amc',
  housingDocuments: 'sahayata_housing_documents',
  housingBuildings: 'sahayata_housing_buildings',
  dairyRateCharts: 'sahayata_dairy_rate_charts',
  milkEntries: 'sahayata_milk_entries',
  dairySettlements: 'sahayata_dairy_settlements',
  dairyDispatches: 'sahayata_dairy_dispatches',
  dairyInputIssues: 'sahayata_dairy_input_issues',
  dairyDistributions: 'sahayata_dairy_distributions',
  workOrders: 'sahayata_work_orders',
  musterEntries: 'sahayata_muster_entries',
  workers: 'sahayata_workers',
  departments: 'sahayata_departments',
  departmentBills: 'sahayata_department_bills',
  workerAdvances: 'sahayata_worker_advances',
  pfEsiRuns: 'sahayata_pf_esi_runs',
};

// ── Central account ID constants ─────────────────────────────────────────────
// Use these everywhere instead of hardcoded strings so a template change
// only needs updating here.
export const ACCOUNT_IDS = {
  CASH:      '3301',  // Cash in Hand
  BANK:      '3302',  // Bank Accounts (GROUP — sub-accounts are individual banks)
  SHARE_CAP: '1102',  // Individual Share Capital (member share capital)
  ADM_FEE:   '4407',  // Admission Fee (Income — P&L, audit C-3)
  TAX_CREDIT:'3307',  // TDS / TCS Receivable — income tax credited to US (26AS), an ASSET.
                      // TCS a seller collects from us lands here; TDS we deduct from others
                      // is the mirror image and goes to 2202 TDS Payable, a LIABILITY.
} as const;

/**
 * Get all bank account IDs (leaf accounts under the Bank Accounts group).
 * If 3302 is a group → returns its children.
 * If 3302 is a leaf → returns 3302 itself PLUS any sub-accounts hanging off it.
 *
 * A current chart ships 3302 as a GROUP with a "Bank Account (Main)" child (3302-01). A LEGACY chart
 * still has 3302 as a leaf that carries the bank history, with Bank Book's "Add Bank" children under it
 * — so a leaf 3302 must keep listing itself while also surfacing the new accounts. Same shape as
 * getCashBankIds in validation.ts, which already ignores isGroup here.
 */
export function getBankAccountIds(accounts: { id: string; parentId?: string; isGroup?: boolean; subtype?: string }[]): string[] {
  const bankGroup = accounts.find(a => a.id === ACCOUNT_IDS.BANK);
  const children = accounts.filter(a => !a.isGroup && a.parentId === ACCOUNT_IDS.BANK).map(a => a.id);
  if (bankGroup?.isGroup) {
    return children.length > 0 ? children : [ACCOUNT_IDS.BANK];
  }
  return [ACCOUNT_IDS.BANK, ...children];
}

/**
 * The bank account a posting should use when the caller named none. Real sub-accounts win: the head 3302
 * is stored as a plain (non-group) account on some societies, so getBankAccountIds()[0] would be the
 * head itself and the entry would land on the parent "Bank Accounts" instead of a bank. The head is the
 * default only when it has no sub-accounts.
 */
export function defaultBankAccountId(accounts: { id: string; parentId?: string; isGroup?: boolean; subtype?: string }[]): string {
  const children = accounts.filter(a => !a.isGroup && a.parentId === ACCOUNT_IDS.BANK).map(a => a.id);
  return children[0] || getBankAccountIds(accounts)[0] || ACCOUNT_IDS.BANK;
}

/** The catch-all postable head under each "party" group (migration 113 / the standard templates). */
export const DEFAULT_CHILD_IDS = {
  BANK: '3302-01',       // Bank Account (Main)
  CREDITORS: '2101-01',  // Sundry Creditors — General
  DEBTORS: '3303-01',    // Sundry Debtors — General (Maintenance Receivable — General in housing)
} as const;

/**
 * Where an UNSPECIFIED party posts (a sale with no customer, a purchase with no supplier, an unlinked
 * flat). 2101 Sundry Creditors and 3303 Sundry Debtors are GROUPS in a current chart — every supplier /
 * customer ledger hangs under them, and a group can't be posted to — so the fallback is the group's
 * dedicated catch-all child. A society still on the legacy chart (the head is a ledger) keeps posting to
 * the head itself, so nothing already booked moves. NEVER "the first child": the children of these
 * groups are individual parties, and an unspecified sale must not land on some customer's account.
 * If a current chart has no catch-all (it was deleted) the group id comes back and addVoucher refuses it
 * with the "choose a ledger under it" message rather than guessing.
 */
function partyFallback(accounts: { id: string; parentId?: string; isGroup?: boolean }[], headId: string, childId: string): string {
  const head = accounts.find(a => a.id === headId);
  if (!head?.isGroup) return headId;
  const child = accounts.find(a => a.id === childId && !a.isGroup && a.parentId === headId);
  return child ? child.id : headId;
}
export const defaultDebtorsAccountId = (accounts: { id: string; parentId?: string; isGroup?: boolean }[]): string =>
  partyFallback(accounts, '3303', DEFAULT_CHILD_IDS.DEBTORS);
export const defaultCreditorsAccountId = (accounts: { id: string; parentId?: string; isGroup?: boolean }[]): string =>
  partyFallback(accounts, '2101', DEFAULT_CHILD_IDS.CREDITORS);

/** Check if an account ID is a bank account (direct or sub-account of 3302) */
export function isBankAccount(accountId: string, accounts: { id: string; parentId?: string; isGroup?: boolean }[]): boolean {
  if (accountId === ACCOUNT_IDS.BANK) return true;
  const acc = accounts.find(a => a.id === accountId);
  return acc?.parentId === ACCOUNT_IDS.BANK && !acc?.isGroup;
}

// ── CMSSociety (Marketing cum Processing Society) Chart of Accounts ──────────
// 136 accounts — verified against ICAI NCE GN 2023 + Haryana Cooperative Societies Act 1984
// isGroup = true  → header/parent account, no direct transactions
// isSystem = true → critical account, cannot be deleted
export const CMS_SOCIETY_ACCOUNTS: LedgerAccount[] = [
  // ── Capital & Funds (Equity) ────────────────────────────────────────────
  { id: '1000', name: 'Capital & Funds',            nameHi: 'पूंजी एवं निधियाँ',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '1100', name: 'Share Capital',              nameHi: 'शेयर पूंजी',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1101', name: 'Govt Share Capital',         nameHi: 'सरकारी शेयर पूंजी',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1102', name: 'Individual Share Capital',   nameHi: 'व्यक्तिगत शेयर पूंजी',     type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1103', name: 'PACS Share Capital',         nameHi: 'पैक्स शेयर पूंजी',         type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1200', name: 'Reserves & Surplus',         nameHi: 'संचय एवं अधिशेष',          type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1201', name: 'Statutory Reserve Fund',      nameHi: 'वैधानिक संचय निधि',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1202', name: 'Building Fund',              nameHi: 'भवन निधि',                 type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1203', name: 'Education Fund',             nameHi: 'शिक्षा निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1204', name: 'Risk Fund',                  nameHi: 'जोखिम निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1205', name: 'Bad Debt Fund',              nameHi: 'अशोध्य ऋण निधि',           type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1206', name: 'Depreciation Fund',          nameHi: 'ह्रास निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1207', name: 'Welfare Fund',               nameHi: 'कल्याण निधि',              type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1208', name: 'Net Surplus / (Deficit)',     nameHi: 'शुद्ध अधिशेष / (घाटा)',    type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'surplus' },
  { id: '1209', name: 'Price Stabilization Fund',   nameHi: 'मूल्य स्थिरता निधि',       type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1210', name: 'Social / Cooperative Dev Fund', nameHi: 'सहकारी विकास निधि',    type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1211', name: 'Dividend Distribution',      nameHi: 'लाभांश वितरण',             type: 'equity',    openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },

  // ── Liabilities ──────────────────────────────────────────────────────────
  { id: '2000', name: 'Liabilities',                nameHi: 'दायित्व',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '2100', name: 'Current Liabilities',        nameHi: 'चालू दायित्व',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2101', name: 'Sundry Creditors',           nameHi: 'विविध लेनदार',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true, parentId: '2100', subtype: 'current_liability' },
  { id: '2101-01', name: 'Sundry Creditors — General', nameHi: 'विविध लेनदार — सामान्य',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true, isGroup: false, parentId: '2101', subtype: 'current_liability' },
  { id: '2102', name: 'Expenses Payable',           nameHi: 'देय व्यय',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2103', name: 'Salary Payable',             nameHi: 'देय वेतन',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2104', name: 'Dividend Payable',           nameHi: 'देय लाभांश',               type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2105', name: 'MSP Payable to Farmers',     nameHi: 'किसानों को देय MSP',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2106', name: 'Member Payable',             nameHi: 'सदस्य देय',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2107', name: 'Member Deposits',            nameHi: 'सदस्य जमाराशि',            type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2111', name: 'Share Refund Payable',        nameHi: 'शेयर वापसी देय',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2108', name: 'Fixed Deposits from Members',nameHi: 'सदस्य सावधि जमा',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2200', name: 'Statutory Liabilities',      nameHi: 'वैधानिक दायित्व',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2201', name: 'GST Payable',                nameHi: 'देय GST',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2202', name: 'TDS Payable',                nameHi: 'देय TDS',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2203', name: 'EPF Payable',                nameHi: 'देय EPF',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2204', name: 'ESI Payable',                nameHi: 'देय ESI',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2205', name: 'HRDF Payable',               nameHi: 'देय HRDF',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2206', name: 'Income Tax Payable',         nameHi: 'देय आयकर',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2207', name: 'Professional Tax Payable',   nameHi: 'देय व्यावसायिक कर',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2296', name: 'Market Fee Payable',         nameHi: 'देय मंडी शुल्क',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2208', name: 'Interest Payable',           nameHi: 'देय ब्याज',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2209', name: 'Audit Fee Payable',          nameHi: 'देय लेखा परीक्षण शुल्क',   type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2210', name: 'Advance from Members',       nameHi: 'सदस्यों से अग्रिम',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2300', name: 'Loans',                      nameHi: 'ऋण',                       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2301', name: 'Bank OD',                    nameHi: 'बैंक अधिविकर्ष',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2302', name: 'Secured Loan',               nameHi: 'सुरक्षित ऋण',              type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2303', name: 'Unsecured Loan',             nameHi: 'असुरक्षित ऋण',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2304', name: 'Loan from DCCB/NABARD',      nameHi: 'DCCB/नाबार्ड से ऋण',       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2305', name: 'KCC / Crop Loan (DCCB)',     nameHi: 'KCC / फसल ऋण (DCCB)',      type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },

  // ── Assets ───────────────────────────────────────────────────────────────
  { id: '3000', name: 'Assets',                     nameHi: 'संपत्तियाँ',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '3100', name: 'Fixed Assets',               nameHi: 'स्थायी संपत्तियाँ',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3101', name: 'Land',                       nameHi: 'भूमि',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3102', name: 'Building',                   nameHi: 'भवन',                      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3103', name: 'Furniture',                  nameHi: 'फर्नीचर',                   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3104', name: 'Vehicle',                    nameHi: 'वाहन',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3105', name: 'Plant & Machinery',          nameHi: 'संयंत्र एवं मशीनरी',       type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3106', name: 'Office Equipment',           nameHi: 'कार्यालय उपकरण',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3107', name: 'Computer / IT Equipment',   nameHi: 'कंप्यूटर / IT उपकरण',      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3108', name: 'Accum. Dep. - Building',     nameHi: 'संचित ह्रास - भवन',         type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3109', name: 'Accum. Dep. - Furniture',    nameHi: 'संचित ह्रास - फर्नीचर',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3110', name: 'Accum. Dep. - Vehicle',      nameHi: 'संचित ह्रास - वाहन',        type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3111', name: 'Accum. Dep. - Plant',        nameHi: 'संचित ह्रास - संयंत्र',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3112', name: 'Accum. Dep. - Office Equip', nameHi: 'संचित ह्रास - उपकरण',       type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3200', name: 'Investments',                nameHi: 'निवेश',                    type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3201', name: 'Federation Share',           nameHi: 'फेडरेशन शेयर',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3202', name: 'IFFCO Share',                nameHi: 'इफको शेयर',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3203', name: 'KRIBHCO Share',              nameHi: 'कृभको शेयर',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3204', name: 'NCEL/NCOL Shares',           nameHi: 'NCEL/NCOL शेयर',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3205', name: 'FDR',                        nameHi: 'सावधि जमा (FDR)',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3206', name: 'Security Deposits',          nameHi: 'सुरक्षा जमा',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3207', name: 'NSC / Post Office Deposits', nameHi: 'NSC / डाकघर जमा',          type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3208', name: 'Cooperative Society Shares', nameHi: 'सहकारी समिति शेयर',        type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3300', name: 'Current Assets',             nameHi: 'चालू संपत्तियाँ',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true,  parentId: '3000' },
  { id: '3301', name: 'Cash in Hand',               nameHi: 'हाथ में नकद',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: false, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302', name: 'Bank Accounts',              nameHi: 'बैंक खाते',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302-01', name: 'Bank Account (Main)',      nameHi: 'बैंक खाता (मुख्य)',               type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3302', subtype: 'cash_bank' },
  { id: '3303', name: 'Sundry Debtors',             nameHi: 'विविध देनदार',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true, parentId: '3300', subtype: 'current_asset' },
  { id: '3303-01', name: 'Sundry Debtors — General', nameHi: 'विविध देनदार — सामान्य',          type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: true, isGroup: false, parentId: '3303', subtype: 'current_asset' },
  { id: '3304', name: 'Loans & Advances',           nameHi: 'ऋण एवं अग्रिम',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3305', name: 'Subsidy Receivable',         nameHi: 'प्राप्य अनुदान',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3306', name: 'Rent Receivable',            nameHi: 'प्राप्य किराया',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3307', name: 'TDS / TCS Receivable',       nameHi: 'प्राप्य TDS / TCS',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3308', name: 'MSP Receivable',             nameHi: 'प्राप्य MSP',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3309', name: 'Member Receivable',          nameHi: 'सदस्य प्राप्य',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3310', name: 'GST Input Credit (ITC)',     nameHi: 'GST इनपुट क्रेडिट (ITC)',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3311', name: 'Prepaid Expenses',           nameHi: 'अग्रिम व्यय',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3312', name: 'Interest Receivable',        nameHi: 'प्राप्य ब्याज',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3313', name: 'Member Loan Interest Rec.',  nameHi: 'सदस्य ऋण ब्याज प्राप्य',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3314', name: 'Commission Receivable',      nameHi: 'प्राप्य कमीशन',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3315', name: 'Advance to Employees',       nameHi: 'कर्मचारियों को अग्रिम',     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3316', name: 'Stock in Transit',           nameHi: 'पारगमन में माल',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3400', name: 'Inventory',                  nameHi: 'माल-सूची',                 type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3401', name: 'Raw Material',               nameHi: 'कच्चा माल',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3402', name: 'Finished Goods',             nameHi: 'तैयार माल',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3403', name: 'Trading Goods',              nameHi: 'व्यापारिक माल',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3404', name: 'Consumables',                nameHi: 'उपभोग्य सामग्री',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3405', name: 'Work in Progress',           nameHi: 'निर्माणाधीन कार्य',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3406', name: 'Packing Material',           nameHi: 'पैकिंग सामग्री',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },

  // ── Income ───────────────────────────────────────────────────────────────
  { id: '4000', name: 'Income',                     nameHi: 'आय',                       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '4100', name: 'Trading Income',             nameHi: 'व्यापारिक आय',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4101', name: 'Fertilizer Sales',           nameHi: 'उर्वरक बिक्री',            type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4102', name: 'Seed Sales',                 nameHi: 'बीज बिक्री',               type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4103', name: 'Consumer Goods Sales',       nameHi: 'उपभोक्ता वस्तु बिक्री',    type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4200', name: 'Commission Income',          nameHi: 'कमीशन आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4201', name: 'Dami Income',                nameHi: 'दामी आय',                  type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  // 4202 Market Fee and 4204 HRDF are NOT income heads (removed 2026-11-11, migration 155): both are levies the
  // society collects and passes on — market fee to the Market Committee, the rural development fee to the HRDF
  // Board (Haryana Rural Development Act 1986 s.5(3): "the burden of fee ... is not intended to be put on the
  // dealer"; DFPD cost sheet: "Statutory Charges"). They are held in 2296 Market Fee Payable / 2205 HRDF Payable.
  { id: '4203', name: 'Labor Charges',              nameHi: 'श्रम प्रभार आय',           type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4205', name: 'Society Commission',         nameHi: 'समिति कमीशन',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4206', name: 'Procurement Commission',     nameHi: 'खरीद कमीशन',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4207', name: 'Storage / Cold Storage Income', nameHi: 'गोदाम / शीत भंडार आय', type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4208', name: 'Service Charges',            nameHi: 'सेवा प्रभार',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4300', name: 'Scheme Income',              nameHi: 'योजना आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4301', name: 'Anganwadi',                  nameHi: 'आंगनवाड़ी आय',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4302', name: 'MDM',                        nameHi: 'मध्याह्न भोजन आय',         type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4303', name: 'Govt Subsidy',               nameHi: 'सरकारी अनुदान',            type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4304', name: 'PM Kisan / DBT Income',     nameHi: 'पीएम किसान / DBT आय',      type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4305', name: 'FPO / Farmer Group Income', nameHi: 'FPO / कृषक समूह आय',       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4400', name: 'Other Income',               nameHi: 'अन्य आय',                  type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4401', name: 'Rent Income',                        nameHi: 'किराया आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4402', name: 'Transport Income',                   nameHi: 'परिवहन आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4403', name: 'Interest',                   nameHi: 'ब्याज आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4404', name: 'Dividend',                   nameHi: 'लाभांश आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4405', name: 'Misc',                       nameHi: 'विविध आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4408', name: 'Interest on Member Loans',  nameHi: 'सदस्य ऋण पर ब्याज',        type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4409', name: 'Bad Debt Recovery',          nameHi: 'अशोध्य ऋण वसूली',          type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4410', name: 'Profit on Sale of Assets',  nameHi: 'संपत्ति बिक्री पर लाभ',    type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4406', name: 'Patronage Rebate (Appropriation)', nameHi: 'संरक्षण छूट (अधिशेष वितरण)', type: 'equity', openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '4407', name: 'Admission Fee',              nameHi: 'प्रवेश शुल्क',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },

  // ── Expenses ─────────────────────────────────────────────────────────────
  { id: '5000', name: 'Expenses',                   nameHi: 'व्यय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '5100', name: 'Direct Expenses',            nameHi: 'प्रत्यक्ष व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5101', name: 'Purchase',                   nameHi: 'क्रय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5102', name: 'Labor',                      nameHi: 'श्रम व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5103', name: 'Transport Expense',                   nameHi: 'परिवहन व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5104', name: 'Market Charges',             nameHi: 'मंडी शुल्क व्यय',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5105', name: 'Trading Expense',            nameHi: 'व्यापारिक व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5106', name: 'Processing Expense',         nameHi: 'प्रसंस्करण व्यय',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5107', name: 'Packing',                    nameHi: 'पैकिंग व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5108', name: 'Wastage',                    nameHi: 'बर्बादी व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5200', name: 'Employee Expenses',          nameHi: 'कर्मचारी व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5201', name: 'Salary',                     nameHi: 'वेतन',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5202', name: 'Wages',                      nameHi: 'मजदूरी',                   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5203', name: 'PF',                         nameHi: 'भविष्य निधि (PF)',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5204', name: 'ESI',                        nameHi: 'कर्मचारी बीमा (ESI)',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5205', name: 'Staff Welfare',              nameHi: 'कर्मचारी कल्याण',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5206', name: 'Gratuity Provision',         nameHi: 'उपदान प्रावधान',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5207', name: 'Employee Bonus',             nameHi: 'कर्मचारी बोनस',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5208', name: 'HRA / DA Allowance',         nameHi: 'HRA / DA भत्ता',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5300', name: 'Admin Expenses',             nameHi: 'प्रशासनिक व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5301', name: 'Office',                     nameHi: 'कार्यालय व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5302', name: 'Electricity',                nameHi: 'बिजली व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5303', name: 'Printing',                   nameHi: 'मुद्रण व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5304', name: 'Telephone',                  nameHi: 'दूरभाष व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5305', name: 'Legal',                      nameHi: 'कानूनी व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5306', name: 'Audit',                      nameHi: 'लेखा परीक्षण व्यय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5307', name: 'Software',                   nameHi: 'सॉफ्टवेयर व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5308', name: 'Rent Expense',                        nameHi: 'किराया व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5309', name: 'Travelling Expenses',        nameHi: 'यात्रा व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5310', name: 'Meeting / AGM Expenses',     nameHi: 'बैठक / AGM व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5311', name: 'Education Fund Contribution (Appropriation)', nameHi: 'शिक्षा निधि अंशदान (अधिशेष वितरण)', type: 'equity', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '5312', name: 'Advertisement',              nameHi: 'विज्ञापन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5313', name: 'Postage / Courier',          nameHi: 'डाक / कूरियर व्यय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5314', name: 'Bank Charges',               nameHi: 'बैंक प्रभार',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5315', name: 'Filing / Registration Fees', nameHi: 'दाखिल / पंजीकरण शुल्क',    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5400', name: 'Operational Expenses',       nameHi: 'परिचालन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5401', name: 'Vehicle Expenses',                     nameHi: 'वाहन व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5402', name: 'Repair',                     nameHi: 'मरम्मत व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5403', name: 'Insurance',                  nameHi: 'बीमा व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5404', name: 'Bad Debt Written Off',       nameHi: 'अशोध्य ऋण अपलेखन',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5405', name: 'Donation / CSR',             nameHi: 'दान / CSR व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5406', name: 'Loss on Sale of Assets',     nameHi: 'संपत्ति बिक्री पर हानि',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5407', name: 'Prior Period Adjustments',   nameHi: 'पूर्व अवधि समायोजन',        type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5500', name: 'Depreciation',               nameHi: 'ह्रास',                    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5501', name: 'Dep. - Building',                    nameHi: 'भवन ह्रास',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5502', name: 'Dep. - Furniture',                   nameHi: 'फर्नीचर ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5503', name: 'Dep. - Vehicle',                     nameHi: 'वाहन ह्रास',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5504', name: 'Dep. - Plant',                       nameHi: 'संयंत्र ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5505', name: 'Dep. - Computer / Office Equip',     nameHi: 'कंप्यूटर / उपकरण ह्रास',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5600', name: 'Statutory Expenses',         nameHi: 'वैधानिक व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5601', name: 'GST',                        nameHi: 'GST व्यय',                 type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5602', name: 'Professional Tax / Local Levies', nameHi: 'व्यावसायिक कर / स्थानीय शुल्क', type: 'expense', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5603', name: 'Income Tax',                 nameHi: 'आयकर व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5604', name: 'Interest on Borrowings',     nameHi: 'उधार पर ब्याज व्यय',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5605', name: 'Penalty / Fine',             nameHi: 'जुर्माना / दंड व्यय',      type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },

  // ── Suspense ─────────────────────────────────────────────────────────────
  { id: '9999', name: 'Suspense Account',           nameHi: 'संदिग्ध खाता',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'suspense' },
];

// ── PACS (Primary Agricultural Credit Society) Chart of Accounts ─────────────
// Focus: credit operations, member loans, interest income, NABARD/DCCB borrowings
export const PACS_SOCIETY_ACCOUNTS: LedgerAccount[] = [
  // ── Capital & Funds (same as CMS) ─────────────────────────────────────────
  { id: '1000', name: 'Capital & Funds',            nameHi: 'पूंजी एवं निधियाँ',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '1100', name: 'Share Capital',              nameHi: 'शेयर पूंजी',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1101', name: 'Govt Share Capital',         nameHi: 'सरकारी शेयर पूंजी',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1102', name: 'Individual Share Capital',   nameHi: 'व्यक्तिगत शेयर पूंजी',     type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1103', name: 'PACS Share Capital',         nameHi: 'पैक्स शेयर पूंजी',         type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1200', name: 'Reserves & Surplus',         nameHi: 'संचय एवं अधिशेष',          type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1201', name: 'Statutory Reserve Fund',     nameHi: 'वैधानिक संचय निधि',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1202', name: 'Building Fund',              nameHi: 'भवन निधि',                 type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1203', name: 'Education Fund',             nameHi: 'शिक्षा निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1204', name: 'Risk Fund',                  nameHi: 'जोखिम निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1205', name: 'Bad Debt Fund',              nameHi: 'अशोध्य ऋण निधि',           type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1206', name: 'Depreciation Fund',          nameHi: 'ह्रास निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1207', name: 'Welfare Fund',               nameHi: 'कल्याण निधि',              type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1208', name: 'Net Surplus / (Deficit)',    nameHi: 'शुद्ध अधिशेष / (घाटा)',    type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'surplus' },
  { id: '1209', name: 'Agricultural Dev Fund',      nameHi: 'कृषि विकास निधि',           type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '4407', name: 'Admission Fee',              nameHi: 'प्रवेश शुल्क',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },

  // ── Liabilities ──────────────────────────────────────────────────────────
  { id: '2000', name: 'Liabilities',                nameHi: 'दायित्व',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '2100', name: 'Current Liabilities',        nameHi: 'चालू दायित्व',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2101', name: 'Sundry Creditors',           nameHi: 'विविध लेनदार',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true, parentId: '2100', subtype: 'current_liability' },
  { id: '2101-01', name: 'Sundry Creditors — General', nameHi: 'विविध लेनदार — सामान्य',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true, isGroup: false, parentId: '2101', subtype: 'current_liability' },
  { id: '2102', name: 'Expenses Payable',           nameHi: 'देय व्यय',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2103', name: 'Salary Payable',             nameHi: 'देय वेतन',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2104', name: 'Dividend Payable',           nameHi: 'देय लाभांश',               type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2107', name: 'Member Savings Deposits',    nameHi: 'सदस्य बचत जमाराशि',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2111', name: 'Share Refund Payable',        nameHi: 'शेयर वापसी देय',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2108', name: 'Fixed Deposits from Members',nameHi: 'सदस्य सावधि जमा',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2208', name: 'Interest Payable',           nameHi: 'देय ब्याज',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2209', name: 'Audit Fee Payable',          nameHi: 'देय लेखा परीक्षण शुल्क',   type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2200', name: 'Statutory Liabilities',      nameHi: 'वैधानिक दायित्व',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2202', name: 'TDS Payable',                nameHi: 'देय TDS',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2201', name: 'GST Payable',                nameHi: 'देय GST',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2203', name: 'EPF Payable',                nameHi: 'देय EPF',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2206', name: 'Income Tax Payable',         nameHi: 'देय आयकर',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2300', name: 'Borrowings',                 nameHi: 'उधार',                     type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2301', name: 'Bank OD',                    nameHi: 'बैंक अधिविकर्ष',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2304', name: 'Loan from DCCB/NABARD',      nameHi: 'DCCB/नाबार्ड से ऋण',       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2305', name: 'KCC / Crop Loan (DCCB)',     nameHi: 'KCC / फसल ऋण (DCCB)',      type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2306', name: 'SCB / Refinance Loan',       nameHi: 'SCB / पुनर्वित्त ऋण',      type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },

  // ── Assets ───────────────────────────────────────────────────────────────
  { id: '3000', name: 'Assets',                     nameHi: 'संपत्तियाँ',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '3100', name: 'Fixed Assets',               nameHi: 'स्थायी संपत्तियाँ',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3101', name: 'Land',                       nameHi: 'भूमि',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3102', name: 'Building',                   nameHi: 'भवन',                      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3103', name: 'Furniture',                  nameHi: 'फर्नीचर',                   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3104', name: 'Vehicle',                    nameHi: 'वाहन',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3105', name: 'Plant & Machinery',          nameHi: 'संयंत्र एवं मशीनरी',       type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3106', name: 'Office Equipment',           nameHi: 'कार्यालय उपकरण',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3107', name: 'Computer / IT Equipment',   nameHi: 'कंप्यूटर / IT उपकरण',      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3108', name: 'Accum. Dep. - Building',     nameHi: 'संचित ह्रास - भवन',         type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3109', name: 'Accum. Dep. - Furniture',    nameHi: 'संचित ह्रास - फर्नीचर',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3112', name: 'Accum. Dep. - Office Equip', nameHi: 'संचित ह्रास - उपकरण',       type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3200', name: 'Investments',                nameHi: 'निवेश',                    type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3205', name: 'FDR',                        nameHi: 'सावधि जमा (FDR)',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3206', name: 'Security Deposits',          nameHi: 'सुरक्षा जमा',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3208', name: 'DCCB / SCB Shares',          nameHi: 'DCCB / SCB शेयर',          type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  // ── Loan Portfolio (KEY for PACS) ─────────────────────────────────────────
  { id: '3300', name: 'Current Assets',             nameHi: 'चालू संपत्तियाँ',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true,  parentId: '3000' },
  { id: '3301', name: 'Cash in Hand',               nameHi: 'हाथ में नकद',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: false, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302', name: 'Bank Accounts',              nameHi: 'बैंक खाते',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302-01', name: 'Bank Account (Main)',      nameHi: 'बैंक खाता (मुख्य)',               type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3302', subtype: 'cash_bank' },
  { id: '3303', name: 'Short-term Loans (KCC)',      nameHi: 'अल्पकालीन ऋण (KCC)',       type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3304', name: 'Medium-term Loans',          nameHi: 'मध्यकालीन ऋण',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3305', name: 'Long-term Loans',            nameHi: 'दीर्घकालीन ऋण',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3307', name: 'TDS / TCS Receivable',       nameHi: 'प्राप्य TDS / TCS',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3310', name: 'GST Input Credit (ITC)',     nameHi: 'GST इनपुट क्रेडिट (ITC)',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3311', name: 'Prepaid Expenses',           nameHi: 'अग्रिम व्यय',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3312', name: 'Interest Receivable on Loans',nameHi: 'ऋण पर प्राप्य ब्याज',     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3315', name: 'Advance to Employees',       nameHi: 'कर्मचारियों को अग्रिम',     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3316', name: 'Overdue / NPA Loans',        nameHi: 'बकाया / NPA ऋण',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  // PACS trading heads (NABARD CAS Trading A/c: fertiliser / seed sales; purchases) — the sale/purchase defaults 4101/5101 must exist (RULE 4).
  { id: '3400', name: 'Inventory',                  nameHi: 'माल-सूची',                 type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3403', name: 'Trading Goods',              nameHi: 'व्यापारिक माल',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },

  // ── Income (credit-focused) ───────────────────────────────────────────────
  { id: '4000', name: 'Income',                     nameHi: 'आय',                       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '4100', name: 'Trading Income',             nameHi: 'व्यापारिक आय',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4101', name: 'Fertilizer Sales',           nameHi: 'उर्वरक बिक्री',            type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4102', name: 'Seed Sales',                 nameHi: 'बीज बिक्री',               type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4400', name: 'Interest & Other Income',    nameHi: 'ब्याज एवं अन्य आय',        type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4408', name: 'Interest on Member Loans',  nameHi: 'सदस्य ऋण पर ब्याज',        type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4403', name: 'Interest on Investments',   nameHi: 'निवेश पर ब्याज',           type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4404', name: 'Dividend',                   nameHi: 'लाभांश आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4200', name: 'Commission / Service Income',nameHi: 'कमीशन / सेवा आय',          type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4205', name: 'Society Commission',         nameHi: 'समिति कमीशन',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4208', name: 'Service Charges',            nameHi: 'सेवा प्रभार',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4300', name: 'Scheme Income',              nameHi: 'योजना आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4303', name: 'Govt Subsidy / NABARD Grant',nameHi: 'सरकारी अनुदान / नाबार्ड', type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4304', name: 'PM Kisan / DBT Income',     nameHi: 'पीएम किसान / DBT आय',      type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4405', name: 'Misc Income',                nameHi: 'विविध आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4409', name: 'Bad Debt Recovery',          nameHi: 'अशोध्य ऋण वसूली',          type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },

  // ── Expenses ─────────────────────────────────────────────────────────────
  { id: '5000', name: 'Expenses',                   nameHi: 'व्यय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '5100', name: 'Direct Expenses',            nameHi: 'प्रत्यक्ष व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5101', name: 'Purchase',                   nameHi: 'क्रय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5200', name: 'Employee Expenses',          nameHi: 'कर्मचारी व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5201', name: 'Salary',                     nameHi: 'वेतन',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5202', name: 'Wages',                      nameHi: 'मजदूरी',                   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5203', name: 'PF',                         nameHi: 'भविष्य निधि (PF)',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5204', name: 'ESI',                        nameHi: 'कर्मचारी बीमा (ESI)',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5205', name: 'Staff Welfare',              nameHi: 'कर्मचारी कल्याण',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5208', name: 'HRA / DA Allowance',         nameHi: 'HRA / DA भत्ता',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5300', name: 'Admin Expenses',             nameHi: 'प्रशासनिक व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5301', name: 'Office',                     nameHi: 'कार्यालय व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5302', name: 'Electricity',                nameHi: 'बिजली व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5303', name: 'Printing',                   nameHi: 'मुद्रण व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5304', name: 'Telephone',                  nameHi: 'दूरभाष व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5305', name: 'Legal',                      nameHi: 'कानूनी व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5306', name: 'Audit',                      nameHi: 'लेखा परीक्षण व्यय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5308', name: 'Rent Expense',                        nameHi: 'किराया व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5309', name: 'Travelling Expenses',        nameHi: 'यात्रा व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5310', name: 'Meeting / AGM Expenses',     nameHi: 'बैठक / AGM व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5311', name: 'Education Fund Contribution (Appropriation)', nameHi: 'शिक्षा निधि अंशदान (अधिशेष वितरण)', type: 'equity', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '5314', name: 'Bank Charges',               nameHi: 'बैंक प्रभार',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5400', name: 'Operational Expenses',       nameHi: 'परिचालन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5402', name: 'Repair',                     nameHi: 'मरम्मत व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5403', name: 'Insurance',                  nameHi: 'बीमा व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5404', name: 'Bad Debt Written Off',       nameHi: 'अशोध्य ऋण अपलेखन',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5500', name: 'Depreciation',               nameHi: 'ह्रास',                    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5501', name: 'Dep. - Building',                    nameHi: 'भवन ह्रास',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5502', name: 'Dep. - Furniture',                   nameHi: 'फर्नीचर ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5503', name: 'Dep. - Vehicle',             nameHi: 'वाहन ह्रास',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5504', name: 'Dep. - Plant',                       nameHi: 'संयंत्र ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5505', name: 'Dep. - Computer / Office Equip',     nameHi: 'कंप्यूटर / उपकरण ह्रास',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5600', name: 'Statutory Expenses',         nameHi: 'वैधानिक व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5602', name: 'Professional Tax / Levies', nameHi: 'व्यावसायिक कर / शुल्क',    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5603', name: 'Income Tax',                 nameHi: 'आयकर व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5604', name: 'Interest on Borrowings',     nameHi: 'उधार पर ब्याज व्यय',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5605', name: 'Penalty / Fine',             nameHi: 'जुर्माना / दंड व्यय',      type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },

  // ── Suspense ─────────────────────────────────────────────────────────────
  { id: '9999', name: 'Suspense Account',           nameHi: 'संदिग्ध खाता',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'suspense' },
];

// ── Consumer Cooperative Society Chart of Accounts ────────────────────────────
// Focus: retail trading, purchase/sales, stock management, consumer goods
export const CONSUMER_SOCIETY_ACCOUNTS: LedgerAccount[] = [
  // ── Capital & Funds ───────────────────────────────────────────────────────
  { id: '1000', name: 'Capital & Funds',            nameHi: 'पूंजी एवं निधियाँ',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '1100', name: 'Share Capital',              nameHi: 'शेयर पूंजी',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1101', name: 'Govt Share Capital',         nameHi: 'सरकारी शेयर पूंजी',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1102', name: 'Individual Share Capital',   nameHi: 'व्यक्तिगत शेयर पूंजी',     type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: false, parentId: '1100', subtype: 'share_capital' },
  { id: '1200', name: 'Reserves & Surplus',         nameHi: 'संचय एवं अधिशेष',          type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true,  parentId: '1000' },
  { id: '1201', name: 'Statutory Reserve Fund',     nameHi: 'वैधानिक संचय निधि',        type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1202', name: 'Building Fund',              nameHi: 'भवन निधि',                 type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1203', name: 'Education Fund',             nameHi: 'शिक्षा निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1204', name: 'Risk Fund',                  nameHi: 'जोखिम निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1205', name: 'Bad Debt Fund',              nameHi: 'अशोध्य ऋण निधि',           type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1206', name: 'Depreciation Fund',          nameHi: 'ह्रास निधि',               type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1207', name: 'Welfare Fund',               nameHi: 'कल्याण निधि',              type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1208', name: 'Net Surplus / (Deficit)',    nameHi: 'शुद्ध अधिशेष / (घाटा)',    type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'surplus' },
  { id: '1209', name: 'Price Stabilization Fund',  nameHi: 'मूल्य स्थिरता निधि',       type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '4407', name: 'Admission Fee',              nameHi: 'प्रवेश शुल्क',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },

  // ── Liabilities ──────────────────────────────────────────────────────────
  { id: '2000', name: 'Liabilities',                nameHi: 'दायित्व',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '2100', name: 'Current Liabilities',        nameHi: 'चालू दायित्व',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2101', name: 'Sundry Creditors',           nameHi: 'विविध लेनदार',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true, parentId: '2100', subtype: 'current_liability' },
  { id: '2101-01', name: 'Sundry Creditors — General', nameHi: 'विविध लेनदार — सामान्य',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: true, isGroup: false, parentId: '2101', subtype: 'current_liability' },
  { id: '2102', name: 'Expenses Payable',           nameHi: 'देय व्यय',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2103', name: 'Salary Payable',             nameHi: 'देय वेतन',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2104', name: 'Dividend Payable',           nameHi: 'देय लाभांश',               type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2106', name: 'Member Payable',             nameHi: 'सदस्य देय',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2107', name: 'Member Deposits',            nameHi: 'सदस्य जमाराशि',            type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2111', name: 'Share Refund Payable',        nameHi: 'शेयर वापसी देय',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2108', name: 'Fixed Deposits from Members',nameHi: 'सदस्य सावधि जमा',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2208', name: 'Interest Payable',           nameHi: 'देय ब्याज',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2209', name: 'Audit Fee Payable',          nameHi: 'देय लेखा परीक्षण शुल्क',   type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2200', name: 'Statutory Liabilities',      nameHi: 'वैधानिक दायित्व',          type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2201', name: 'GST Payable',                nameHi: 'देय GST',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2202', name: 'TDS Payable',                nameHi: 'देय TDS',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2203', name: 'EPF Payable',                nameHi: 'देय EPF',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2206', name: 'Income Tax Payable',         nameHi: 'देय आयकर',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2300', name: 'Loans',                      nameHi: 'ऋण',                       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '2000' },
  { id: '2301', name: 'Bank OD',                    nameHi: 'बैंक अधिविकर्ष',           type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2302', name: 'Secured Loan',               nameHi: 'सुरक्षित ऋण',              type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2304', name: 'Loan from DCCB/NABARD',      nameHi: 'DCCB/नाबार्ड से ऋण',       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },

  // ── Assets ───────────────────────────────────────────────────────────────
  { id: '3000', name: 'Assets',                     nameHi: 'संपत्तियाँ',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '3100', name: 'Fixed Assets',               nameHi: 'स्थायी संपत्तियाँ',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3101', name: 'Land',                       nameHi: 'भूमि',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3102', name: 'Building',                   nameHi: 'भवन',                      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3103', name: 'Furniture',                  nameHi: 'फर्नीचर',                   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3104', name: 'Vehicle',                    nameHi: 'वाहन',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3105', name: 'Cold Storage / Refrigeration',nameHi: 'शीत भंडार / रेफ्रिजरेशन', type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3106', name: 'Office Equipment',           nameHi: 'कार्यालय उपकरण',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3107', name: 'Computer / IT Equipment',   nameHi: 'कंप्यूटर / IT उपकरण',      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3108', name: 'Accum. Dep. - Building',     nameHi: 'संचित ह्रास - भवन',         type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3109', name: 'Accum. Dep. - Furniture',    nameHi: 'संचित ह्रास - फर्नीचर',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3110', name: 'Accum. Dep. - Vehicle',      nameHi: 'संचित ह्रास - वाहन',        type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3112', name: 'Accum. Dep. - Office Equip', nameHi: 'संचित ह्रास - उपकरण',       type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3200', name: 'Investments',                nameHi: 'निवेश',                    type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3205', name: 'FDR',                        nameHi: 'सावधि जमा (FDR)',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3206', name: 'Security Deposits',          nameHi: 'सुरक्षा जमा',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3208', name: 'Cooperative Society Shares', nameHi: 'सहकारी समिति शेयर',        type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3300', name: 'Current Assets',             nameHi: 'चालू संपत्तियाँ',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true,  parentId: '3000' },
  { id: '3301', name: 'Cash in Hand',               nameHi: 'हाथ में नकद',              type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: false, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302', name: 'Bank Accounts',              nameHi: 'बैंक खाते',                type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true, parentId: '3300', subtype: 'cash_bank' },
  { id: '3302-01', name: 'Bank Account (Main)',      nameHi: 'बैंक खाता (मुख्य)',               type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3302', subtype: 'cash_bank' },
  { id: '3303', name: 'Sundry Debtors',             nameHi: 'विविध देनदार',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true, parentId: '3300', subtype: 'current_asset' },
  { id: '3303-01', name: 'Sundry Debtors — General', nameHi: 'विविध देनदार — सामान्य',          type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: true, isGroup: false, parentId: '3303', subtype: 'current_asset' },
  { id: '3304', name: 'Loans & Advances',           nameHi: 'ऋण एवं अग्रिम',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3307', name: 'TDS / TCS Receivable',       nameHi: 'प्राप्य TDS / TCS',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3310', name: 'GST Input Credit (ITC)',     nameHi: 'GST इनपुट क्रेडिट (ITC)',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3311', name: 'Prepaid Expenses',           nameHi: 'अग्रिम व्यय',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3315', name: 'Advance to Employees',       nameHi: 'कर्मचारियों को अग्रिम',     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3316', name: 'Stock in Transit',           nameHi: 'पारगमन में माल',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  // ── Inventory (important for consumer) ───────────────────────────────────
  { id: '3400', name: 'Inventory',                  nameHi: 'माल-सूची',                 type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '3401', name: 'Grocery / Food Items',       nameHi: 'किराना / खाद्य सामग्री',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3402', name: 'Cloth / Readymade',          nameHi: 'कपड़ा / रेडीमेड',          type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3403', name: 'Consumer Durables / FMCG',  nameHi: 'उपभोक्ता वस्तु / FMCG',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3404', name: 'Medicines / Pharmaceuticals',nameHi: 'दवाइयाँ / औषधि',           type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3405', name: 'Agricultural Inputs',        nameHi: 'कृषि आदान (बीज/उर्वरक)',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '3406', name: 'Other Trading Stock',        nameHi: 'अन्य व्यापारिक माल',       type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },

  // ── Income (retail-focused) ───────────────────────────────────────────────
  { id: '4000', name: 'Income',                     nameHi: 'आय',                       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: true  },
  { id: '4100', name: 'Trading / Sales Income',     nameHi: 'व्यापारिक / बिक्री आय',   type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4101', name: 'Grocery Sales',              nameHi: 'किराना बिक्री',            type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4102', name: 'Cloth / Readymade Sales',    nameHi: 'कपड़ा बिक्री',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4103', name: 'FMCG / Consumer Goods Sales',nameHi: 'FMCG / उपभोक्ता वस्तु',   type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4104', name: 'Medicine Sales',             nameHi: 'दवाई बिक्री',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4105', name: 'Agri Input Sales',           nameHi: 'कृषि आदान बिक्री',         type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4200', name: 'Commission Income',          nameHi: 'कमीशन आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4205', name: 'Society Commission',         nameHi: 'समिति कमीशन',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4207', name: 'Storage Income',             nameHi: 'भंडारण आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4208', name: 'Service Charges',            nameHi: 'सेवा प्रभार',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4400', name: 'Other Income',               nameHi: 'अन्य आय',                  type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4401', name: 'Rent Income',                        nameHi: 'किराया आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4403', name: 'Interest',                   nameHi: 'ब्याज आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4404', name: 'Dividend',                   nameHi: 'लाभांश आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4405', name: 'Misc',                       nameHi: 'विविध आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },

  // ── Expenses ─────────────────────────────────────────────────────────────
  { id: '5000', name: 'Expenses',                   nameHi: 'व्यय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: true,  isGroup: true  },
  { id: '5100', name: 'Direct Expenses',            nameHi: 'प्रत्यक्ष व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5101', name: 'Purchase',                   nameHi: 'क्रय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5102', name: 'Labor / Loading-Unloading',  nameHi: 'श्रम / लोडिंग-अनलोडिंग',  type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5103', name: 'Transport / Freight',        nameHi: 'परिवहन / माल भाड़ा',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5107', name: 'Packing',                    nameHi: 'पैकिंग व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5108', name: 'Wastage / Shortage',         nameHi: 'बर्बादी / कमी व्यय',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5200', name: 'Employee Expenses',          nameHi: 'कर्मचारी व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5201', name: 'Salary',                     nameHi: 'वेतन',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5202', name: 'Wages',                      nameHi: 'मजदूरी',                   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5203', name: 'PF',                         nameHi: 'भविष्य निधि (PF)',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5204', name: 'ESI',                        nameHi: 'कर्मचारी बीमा (ESI)',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5205', name: 'Staff Welfare',              nameHi: 'कर्मचारी कल्याण',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5208', name: 'HRA / DA Allowance',         nameHi: 'HRA / DA भत्ता',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5300', name: 'Admin Expenses',             nameHi: 'प्रशासनिक व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5301', name: 'Office',                     nameHi: 'कार्यालय व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5302', name: 'Electricity',                nameHi: 'बिजली व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5303', name: 'Printing',                   nameHi: 'मुद्रण व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5304', name: 'Telephone',                  nameHi: 'दूरभाष व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5305', name: 'Legal',                      nameHi: 'कानूनी व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5306', name: 'Audit',                      nameHi: 'लेखा परीक्षण व्यय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5308', name: 'Rent Expense',                        nameHi: 'किराया व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5309', name: 'Travelling Expenses',        nameHi: 'यात्रा व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5310', name: 'Meeting / AGM Expenses',     nameHi: 'बैठक / AGM व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5311', name: 'Education Fund Contribution (Appropriation)', nameHi: 'शिक्षा निधि अंशदान (अधिशेष वितरण)', type: 'equity', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '5312', name: 'Advertisement',              nameHi: 'विज्ञापन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5314', name: 'Bank Charges',               nameHi: 'बैंक प्रभार',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5400', name: 'Operational Expenses',       nameHi: 'परिचालन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5401', name: 'Vehicle Expenses',                     nameHi: 'वाहन व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5402', name: 'Repair',                     nameHi: 'मरम्मत व्यय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5403', name: 'Insurance',                  nameHi: 'बीमा व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5404', name: 'Bad Debt Written Off',       nameHi: 'अशोध्य ऋण अपलेखन',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5500', name: 'Depreciation',               nameHi: 'ह्रास',                    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5501', name: 'Dep. - Building',                    nameHi: 'भवन ह्रास',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5502', name: 'Dep. - Furniture',                   nameHi: 'फर्नीचर ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5503', name: 'Dep. - Vehicle',                     nameHi: 'वाहन ह्रास',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5504', name: 'Dep. - Plant',                       nameHi: 'संयंत्र ह्रास',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5505', name: 'Dep. - Computer / Office Equip',     nameHi: 'कंप्यूटर / उपकरण ह्रास',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  { id: '5600', name: 'Statutory Expenses',         nameHi: 'वैधानिक व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5601', name: 'GST',                        nameHi: 'GST व्यय',                 type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5602', name: 'Professional Tax / Levies', nameHi: 'व्यावसायिक कर / शुल्क',    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5603', name: 'Income Tax',                 nameHi: 'आयकर व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5604', name: 'Interest on Borrowings',     nameHi: 'उधार पर ब्याज व्यय',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5605', name: 'Penalty / Fine',             nameHi: 'जुर्माना / दंड व्यय',      type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },

  // ── Suspense ─────────────────────────────────────────────────────────────
  { id: '9999', name: 'Suspense Account',           nameHi: 'संदिग्ध खाता',             type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'suspense' },
];

import { DAIRY_SOCIETY_ACCOUNTS } from './templates/dairy';
import { HOUSING_SOCIETY_ACCOUNTS } from './templates/housing';
import { SUGAR_SOCIETY_ACCOUNTS } from './templates/sugar';
import { TRANSPORT_EXTRA_ACCOUNTS } from './templates/transport';
import { THRIFT_CREDIT_EXTRA_ACCOUNTS } from './templates/credit';

// Template map: societyType → accounts array
// CMS chart + the transport heads. PURE-annotated so esbuild can still tree-shake the templates out of
// bundles that import storage.ts for other things (the /ask Edge bundle) — a bare spread here pulled all of them in.
const TRANSPORT_SOCIETY_ACCOUNTS: LedgerAccount[] = /* @__PURE__ */ CMS_SOCIETY_ACCOUNTS.concat(TRANSPORT_EXTRA_ACCOUNTS);
// Thrift & Credit: CMS chart + the compulsory-deposit head (templates/credit.ts). PURE-annotated for the same
// tree-shaking reason. A Credit society (no compulsory deposit) uses the CMS chart as it is.
const THRIFT_CREDIT_SOCIETY_ACCOUNTS: LedgerAccount[] = /* @__PURE__ */ CMS_SOCIETY_ACCOUNTS.concat(THRIFT_CREDIT_EXTRA_ACCOUNTS);

export const SOCIETY_TEMPLATES: Record<string, LedgerAccount[]> = {
  marketing_processing: CMS_SOCIETY_ACCOUNTS,
  pacs:                 PACS_SOCIETY_ACCOUNTS,
  consumer:             CONSUMER_SOCIETY_ACCOUNTS,
  dairy:                DAIRY_SOCIETY_ACCOUNTS,
  housing:              HOUSING_SOCIETY_ACCOUNTS,
  sugar:                SUGAR_SOCIETY_ACCOUNTS,
  labour:               CMS_SOCIETY_ACCOUNTS,
  transport:            TRANSPORT_SOCIETY_ACCOUNTS,
  credit:               CMS_SOCIETY_ACCOUNTS,
  thrift_credit:        THRIFT_CREDIT_SOCIETY_ACCOUNTS,
  other:                CMS_SOCIETY_ACCOUNTS,
};

// Fallback for societies that have no template (use CMS as default)
export const DEFAULT_ACCOUNTS = CMS_SOCIETY_ACCOUNTS;

/**
 * The chart a NEW or RESET society is seeded with: the standard chart of its type PLUS the shared extras
 * (ACCOUNTS_TO_ADD — purchase / sales heads, Closing Stock, Wages Payable …) that every chart needs.
 * Seeding the bare template left those extras to migrateAccounts, which merges them into LOCAL state only
 * (RM-01: the load path never writes) — so the screen showed a complete chart that the database did not
 * hold, and the first voucher on e.g. 5150 / 5110 was refused by the server as account_not_found
 * (Rania, 2026-10-07: 16 such accounts; 13 of 31 societies, 58 rows). Seed this instead and the screen and
 * the database start identical. Same merge rule as the load path, so nothing is added twice.
 */
export function fullChartForType(type: string | undefined | null): LedgerAccount[] {
  const tpl = (type && SOCIETY_TEMPLATES[type]) || SOCIETY_TEMPLATES['marketing_processing'];
  return migrateAccounts(tpl.map(a => ({ ...a }))).accounts;
}

// ── Account Migration (v2 → v3) ───────────────────────────────────────────────
// Applies to existing societies: renames, reclassifies, and adds missing accounts
// Idempotent — safe to run on every app load
const ACCOUNT_PATCHES: Record<string, Partial<LedgerAccount>> = {
  '1201': { name: 'Statutory Reserve Fund',         nameHi: 'वैधानिक संचय निधि' },
  '1208': { name: 'Net Surplus / (Deficit)',          nameHi: 'शुद्ध अधिशेष / (घाटा)' },
  // Audit C-4: Patronage Rebate is a member surplus-distribution (appropriation),
  // NOT an operating expense. Move out of the 5400 expense tree into Reserves &
  // Appropriations (1200) with debit nature — same treatment as Dividend
  // Distribution (1211). Keeps it out of P&L opex; shows as a deduction of surplus.
  '4406': { type: 'equity',  openingBalanceType: 'debit',  parentId: '1200', subtype: 'reserve', name: 'Patronage Rebate (Appropriation)', nameHi: 'संरक्षण छूट (अधिशेष वितरण)' },
  // Audit C-3: Admission Fee is income per NCDC Annexure III (P&L Cr line), not a
  // capital reserve. Move into Other Income (4400) so it flows through I&E. Any
  // transfer to Statutory Reserve is done via a separate appropriation journal.
  '4407': { type: 'income',  openingBalanceType: 'credit', parentId: '4400', subtype: 'other_income', isSystem: false, name: 'Admission Fee', nameHi: 'प्रवेश शुल्क' },
  '5602': { name: 'Professional Tax / Local Levies', nameHi: 'व्यावसायिक कर / स्थानीय शुल्क' },
  // 2026-11-11: the education fund contribution is a share of the year's PROFIT, not a cost of earning it —
  // Haryana Co-operative Societies Act 1984 s.87(1)(b) ("of the profits is carried to the co-operative education
  // fund"); MSCS Act s.63(1)(b) ("credit annually one per cent. of net profit"). Same treatment as 4406 above
  // and 1211 Dividend Distribution. No society had posted to it (prod, 2026-11-11), so no past figure moves.
  // Persisted by migration 155. Applied only to the head of this name (ACCOUNT_PATCH_ONLY_IF_NAME).
  '5311': { type: 'equity',  openingBalanceType: 'debit',  parentId: '1200', subtype: 'reserve', name: 'Education Fund Contribution (Appropriation)', nameHi: 'शिक्षा निधि अंशदान (अधिशेष वितरण)' },
};

/** A patch that applies only while the account still carries one of these names (a chart may reuse the code). */
const ACCOUNT_PATCH_ONLY_IF_NAME: Record<string, readonly string[]> = {
  '5311': ['Education Fund Contribution', 'Education Fund Contribution (Appropriation)'],
};
/**
 * Names that two or three ledgers of the SAME shipped chart carried (2026-11-12 chart audit, F-23): "Building"
 * the asset and "Building" the depreciation head, "Rent" income and "Rent" expense, … A user is stopped from
 * creating a second ledger with an existing name (Ledger Heads), yet the standard charts shipped them — and
 * anything that finds a ledger by name (the importers) could pick the wrong one. The asset keeps its name; the
 * expense / income head takes a name that says what it is (the "Dep. - X" form the dairy / housing / sugar
 * charts already use). NAME ONLY — id, type, parent and every amount stay. Applied on load to a head that still
 * carries the old name and type; persisted by migration 163 (scripts/gen-migration-163.mjs).
 */
export const ACCOUNT_RENAMES_163: ReadonlyArray<{ id: string; from: string; type: LedgerAccount['type']; to: string }> = [
  { id: '5501', from: 'Building', type: 'expense', to: 'Dep. - Building' },
  { id: '5502', from: 'Furniture', type: 'expense', to: 'Dep. - Furniture' },
  { id: '5503', from: 'Vehicle', type: 'expense', to: 'Dep. - Vehicle' },
  { id: '5504', from: 'Plant', type: 'expense', to: 'Dep. - Plant' },
  { id: '5505', from: 'Computer / Office Equip', type: 'expense', to: 'Dep. - Computer / Office Equip' },
  { id: '5401', from: 'Vehicle', type: 'expense', to: 'Vehicle Expenses' },
  { id: '4401', from: 'Rent', type: 'income', to: 'Rent Income' },
  { id: '5308', from: 'Rent', type: 'expense', to: 'Rent Expense' },
  { id: '4402', from: 'Transport', type: 'income', to: 'Transport Income' },
  { id: '5103', from: 'Transport', type: 'expense', to: 'Transport Expense' },
];
/** The rename for this account, when it still carries the old name and type. */
const renameFor = (acc: LedgerAccount) =>
  ACCOUNT_RENAMES_163.find((r) => r.id === acc.id && r.type === acc.type && acc.name.trim() === r.from);

const patchFor = (acc: LedgerAccount): Partial<LedgerAccount> | undefined => {
  const rename = renameFor(acc);
  if (rename) return { name: rename.to };
  const patch = ACCOUNT_PATCHES[acc.id];
  if (!patch) return undefined;
  const names = ACCOUNT_PATCH_ONLY_IF_NAME[acc.id];
  return !names || names.includes(acc.name.trim()) ? patch : undefined;
};

export const ACCOUNTS_TO_ADD: LedgerAccount[] = [
  // ── G1/G2 (CAS mapping, 2026-09-27): the PACS chart lacked the trading groups/heads that sales
  // and purchases default to (4101 / 5101) and that 4104-4108, 5110-5116, 3406 hang under, and a
  // Vehicle asset for its 3110 accumulated depreciation. Every other chart already has these ids.
  // Parent groups some charts lack while ACCOUNTS_TO_ADD hangs heads under them (consumer/housing:
  // 4304/4305 → 4300; sugar: 4207/4208 → 4200). Skip-by-id keeps every chart's own group.
  { id: '4200', name: 'Commission Income',          nameHi: 'कमीशन आय',                type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4300', name: 'Scheme Income',              nameHi: 'योजना आय',                 type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '3104', name: 'Vehicle',                    nameHi: 'वाहन',                     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3400', name: 'Inventory',                  nameHi: 'माल-सूची',                 type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '3000' },
  { id: '4100', name: 'Trading Income',             nameHi: 'व्यापारिक आय',             type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: true,  parentId: '4000' },
  { id: '4101', name: 'Fertilizer Sales',           nameHi: 'उर्वरक बिक्री',            type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4102', name: 'Seed Sales',                 nameHi: 'बीज बिक्री',               type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '5100', name: 'Direct Expenses',            nameHi: 'प्रत्यक्ष व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: true,  parentId: '5000' },
  { id: '5101', name: 'Purchase',                   nameHi: 'क्रय',                     type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '2107', name: 'Member Deposits',            nameHi: 'सदस्य जमाराशि',            type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'deposit' },
  { id: '2109', name: 'Wages Payable',              nameHi: 'देय मज़दूरी',              type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '3307', name: 'TDS / TCS Receivable',       nameHi: 'प्राप्य TDS / TCS',         type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '2203', name: 'EPF Payable',                nameHi: 'देय EPF',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2204', name: 'ESI Payable',                nameHi: 'देय ESI',                  type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '5203', name: 'PF',                         nameHi: 'भविष्य निधि (PF)',          type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5204', name: 'ESI',                        nameHi: 'कर्मचारी बीमा (ESI)',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5209', name: 'EPF EDLI & Admin Charges',   nameHi: 'EPF EDLI व प्रशासनिक प्रभार', type: 'expense',  openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '2205', name: 'HRDF Payable',               nameHi: 'देय HRDF',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '3108', name: 'Accum. Dep. - Building',     nameHi: 'संचित ह्रास - भवन',         type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3109', name: 'Accum. Dep. - Furniture',    nameHi: 'संचित ह्रास - फर्नीचर',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3110', name: 'Accum. Dep. - Vehicle',      nameHi: 'संचित ह्रास - वाहन',        type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3111', name: 'Accum. Dep. - Plant',        nameHi: 'संचित ह्रास - संयंत्र',     type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3112', name: 'Accum. Dep. - Office Equip', nameHi: 'संचित ह्रास - उपकरण',       type: 'asset',     openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '3100', subtype: 'accumulated_dep' },
  { id: '3310', name: 'GST Input Credit (ITC)',     nameHi: 'GST इनपुट क्रेडिट (ITC)',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3311', name: 'Prepaid Expenses',           nameHi: 'अग्रिम व्यय',               type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '5308', name: 'Rent',                       nameHi: 'किराया व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5309', name: 'Travelling Expenses',        nameHi: 'यात्रा व्यय',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5310', name: 'Meeting / AGM Expenses',     nameHi: 'बैठक / AGM व्यय',           type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5311', name: 'Education Fund Contribution',nameHi: 'शिक्षा निधि अंशदान',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5505', name: 'Computer / Office Equip',    nameHi: 'कंप्यूटर / उपकरण ह्रास',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5500', subtype: 'depreciation_expense' },
  // ── Phase 2 additions ────────────────────────────────────────────────────
  { id: '1209', name: 'Price Stabilization Fund',   nameHi: 'मूल्य स्थिरता निधि',       type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1210', name: 'Social / Cooperative Dev Fund', nameHi: 'सहकारी विकास निधि',    type: 'equity',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1211', name: 'Dividend Distribution',      nameHi: 'लाभांश वितरण',             type: 'equity',    openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '2206', name: 'Income Tax Payable',         nameHi: 'देय आयकर',                 type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2207', name: 'Professional Tax Payable',   nameHi: 'देय व्यावसायिक कर',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2208', name: 'Interest Payable',           nameHi: 'देय ब्याज',                type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2209', name: 'Audit Fee Payable',          nameHi: 'देय लेखा परीक्षण शुल्क',   type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2210', name: 'Advance from Members',       nameHi: 'सदस्यों से अग्रिम',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2211', name: 'Overdue Interest Reserve',   nameHi: 'अतिदेय ब्याज संचय',        type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2304', name: 'Loan from DCCB/NABARD',      nameHi: 'DCCB/नाबार्ड से ऋण',       type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '2305', name: 'KCC / Crop Loan (DCCB)',     nameHi: 'KCC / फसल ऋण (DCCB)',      type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2300', subtype: 'long_term_loan' },
  { id: '3107', name: 'Computer / IT Equipment',   nameHi: 'कंप्यूटर / IT उपकरण',      type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3100', subtype: 'fixed_asset' },
  { id: '3207', name: 'NSC / Post Office Deposits', nameHi: 'NSC / डाकघर जमा',          type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3208', name: 'Cooperative Society Shares', nameHi: 'सहकारी समिति शेयर',        type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3200', subtype: 'investment' },
  { id: '3312', name: 'Interest Receivable',        nameHi: 'प्राप्य ब्याज',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3313', name: 'Member Loan Interest Rec.',  nameHi: 'सदस्य ऋण ब्याज प्राप्य',   type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3314', name: 'Commission Receivable',      nameHi: 'प्राप्य कमीशन',             type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3315', name: 'Advance to Employees',       nameHi: 'कर्मचारियों को अग्रिम',     type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3316', name: 'Stock in Transit',           nameHi: 'पारगमन में माल',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3406', name: 'Packing Material',           nameHi: 'पैकिंग सामग्री',            type: 'asset',     openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '3400', subtype: 'inventory' },
  { id: '4207', name: 'Storage / Cold Storage Income', nameHi: 'गोदाम / शीत भंडार आय', type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4208', name: 'Service Charges',            nameHi: 'सेवा प्रभार',              type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4200', subtype: 'commission_income' },
  { id: '4304', name: 'PM Kisan / DBT Income',     nameHi: 'पीएम किसान / DBT आय',      type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4305', name: 'FPO / Farmer Group Income', nameHi: 'FPO / कृषक समूह आय',       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4300', subtype: 'scheme_income' },
  { id: '4408', name: 'Interest on Member Loans',  nameHi: 'सदस्य ऋण पर ब्याज',        type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4409', name: 'Bad Debt Recovery',          nameHi: 'अशोध्य ऋण वसूली',          type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '4410', name: 'Profit on Sale of Assets',  nameHi: 'संपत्ति बिक्री पर लाभ',    type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'other_income' },
  { id: '5206', name: 'Gratuity Provision',         nameHi: 'उपदान प्रावधान',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5207', name: 'Employee Bonus',             nameHi: 'कर्मचारी बोनस',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5208', name: 'HRA / DA Allowance',         nameHi: 'HRA / DA भत्ता',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
  { id: '5312', name: 'Advertisement',              nameHi: 'विज्ञापन व्यय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5313', name: 'Postage / Courier',          nameHi: 'डाक / कूरियर व्यय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5314', name: 'Bank Charges',               nameHi: 'बैंक प्रभार',               type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5315', name: 'Filing / Registration Fees', nameHi: 'दाखिल / पंजीकरण शुल्क',    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5300', subtype: 'admin_expense' },
  { id: '5404', name: 'Bad Debt Written Off',       nameHi: 'अशोध्य ऋण अपलेखन',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5405', name: 'Donation / CSR',             nameHi: 'दान / CSR व्यय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5406', name: 'Loss on Sale of Assets',     nameHi: 'संपत्ति बिक्री पर हानि',   type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5407', name: 'Prior Period Adjustments',   nameHi: 'पूर्व अवधि समायोजन',        type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
  { id: '5603', name: 'Income Tax',                 nameHi: 'आयकर व्यय',                type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5604', name: 'Interest on Borrowings',     nameHi: 'उधार पर ब्याज व्यय',       type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  { id: '5605', name: 'Penalty / Fine',             nameHi: 'जुर्माना / दंड व्यय',      type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5600', subtype: 'statutory_expense' },
  // ── Audit C-5: activity-wise Sales (4100) & Purchase (5100) GL heads ──────────
  // NCDC Annexure V mandates separate Trading Accounts per activity. These give a
  // dedicated Sales head and a matching Purchase head per commodity so per-item
  // routing (StockItem.salesAccountId / purchaseAccountId, RULE 4) can post each
  // activity to its own ledger. isSystem:false — a society may delete the ones it
  // does not trade in. Purchases keep subtype 'direct_expense' so the Trading A/c
  // and audit schedules continue to treat them as Dr-side trading costs.
  { id: '4104', name: 'Pesticides Sales',           nameHi: 'कीटनाशक बिक्री',           type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4105', name: 'Animal Feed Sales',          nameHi: 'पशु आहार बिक्री',          type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4106', name: 'Agricultural Implements Sales', nameHi: 'कृषि यंत्र बिक्री',     type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4107', name: 'PDS / Ration Goods Sales',   nameHi: 'सार्वजनिक वितरण बिक्री',   type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '4108', name: 'Govt Procurement Sales',     nameHi: 'सरकारी खरीद बिक्री',       type: 'income',    openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4100', subtype: 'trading_income' },
  { id: '5110', name: 'Fertilizer Purchase',        nameHi: 'उर्वरक क्रय',              type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5111', name: 'Seed Purchase',              nameHi: 'बीज क्रय',                 type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5112', name: 'Consumer Goods Purchase',    nameHi: 'उपभोक्ता वस्तु क्रय',      type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5113', name: 'Pesticides Purchase',        nameHi: 'कीटनाशक क्रय',             type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5114', name: 'Animal Feed Purchase',       nameHi: 'पशु आहार क्रय',            type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5115', name: 'PDS / Ration Goods Purchase', nameHi: 'सार्वजनिक वितरण क्रय',    type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  { id: '5116', name: 'Govt Procurement Purchase',  nameHi: 'सरकारी खरीद क्रय',         type: 'expense',   openingBalance: 0, openingBalanceType: 'debit',  isSystem: false, isGroup: false, parentId: '5100', subtype: 'direct_expense' },
  // Audit C-8: dedicated Closing-Stock contra. The year-end closing-stock journal
  // posts Dr 3403 (asset) / Cr 5150 — a SEPARATE Trading-A/c credit — instead of
  // reversing Purchases (5101), so 5101 stays GROSS per NCDC Annexure II. Lives in
  // the 5100 trading group (credit-nature) so getProfitLoss auto-excludes it; the
  // Trading A/c reads closing stock from the 3403 asset, not from this account.
  { id: '5150', name: 'Closing Stock (Trading A/c)', nameHi: 'समापन माल (व्यापार खाता)', type: 'expense',   openingBalance: 0, openingBalanceType: 'credit', isSystem: true,  isGroup: false, parentId: '5100', subtype: 'closing_stock' },
];

/**
 * Accounts added AFTER migration 114 was applied (its SQL is generated from ACCOUNTS_TO_ADD and already ran,
 * so that list must not grow). Persisted for existing societies by migration 115 (scripts/gen-migration-115.mjs);
 * merged on screen and into fullChartForType exactly like ACCOUNTS_TO_ADD. Codes at the END of their range:
 * user-created accounts get the next free code from the START of a range (#706), so 4499 / 5499 stay clear
 * (prod 2026-10-08: free in all 31 societies; 4411 was taken in one, 5408 is the sugar chart's SAM head).
 */
export const ACCOUNTS_TO_ADD_115: LedgerAccount[] = [
  { id: '4499', name: 'Discount Received', nameHi: 'प्राप्त छूट', type: 'income', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '4400', subtype: 'discount_received' },
  { id: '5499', name: 'Round Off', nameHi: 'राउंड ऑफ', type: 'expense', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '5400', subtype: 'round_off' },
];

/**
 * Payable heads the 2026-11-11 comparison with the official texts found missing (reports/…सरकारी मिलान).
 * ADDITIVE ONLY: no existing account is renamed, retyped or moved, so no report figure changes until a
 * society posts to one of these. Persisted for existing societies by migration 154
 * (scripts/gen-migration-154.mjs). Codes at the END of their range, as for 115.
 *   2196 — the education fund is held outside the society (Haryana Act 1984 s.87(1)(b); MSCS Act s.63(1)(b)),
 *          so the share of profit set aside for it is owed until deposited.
 *   2197 / 2198 — the credit side of 5206 Gratuity Provision and 5207 Employee Bonus, which had none.
 *   2297 — tax payable on reverse charge must be shown apart from ordinary output tax (CGST Rules r.56(1), (4)).
 *   2296 — market fee is collected for the Market Committee, like HRDF (2205) for the HRDF Board; only for a
 *          chart that has the 4202 "Market Fee" head (see ACCOUNTS_TO_ADD_154_REQUIRES).
 */
export const ACCOUNTS_TO_ADD_154: LedgerAccount[] = [
  { id: '2196', name: 'Education Fund Payable', nameHi: 'देय शिक्षा निधि अंशदान', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2197', name: 'Provision for Gratuity', nameHi: 'उपदान प्रावधान (देय)', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  // Named so the dairy resolver's 'Bonus Payable' / 'देय बोनस' hint (the PRODUCERS' patronage bonus, 2106) never matches it.
  { id: '2198', name: 'Outstanding Employee Bonus', nameHi: 'बकाया कर्मचारी बोनस', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2296', name: 'Market Fee Payable', nameHi: 'देय मंडी शुल्क', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  // Named so the 'gst.output.combined' role matcher (/^gst payable|देय gst/, the ordinary output-tax account 2201) never matches it.
  { id: '2297', name: 'Reverse Charge GST Payable (RCM)', nameHi: 'रिवर्स चार्ज GST देय (RCM)', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
];

/**
 * Head-wise GST ledgers (RM-17, migration 156 — scripts/gen-migration-156.mjs). ADDITIVE ONLY: the combined
 * 2201 "GST Payable" and 3310 "GST Input Credit (ITC)" stay as they are, with their balances and history;
 * new GST postings go to these (the one rule: lib/accounting/gstLedgers).
 *   WHY: credit of central tax cannot be used against State tax and vice versa (CGST Act s.49(5)), and the
 *   accounts must show output tax and input credit separately (s.35; CGST Rules r.56) — one combined ledger
 *   on each side cannot.
 * Named "Output X" / "Input X" so the role matchers pick them up as gst.output.* / gst.input.* and the
 * combined-ledger matchers (/^gst payable|देय gst/, /gst input credit|itc/) never do.
 */
export const ACCOUNTS_TO_ADD_156: LedgerAccount[] = [
  { id: '2291', name: 'Output CGST', nameHi: 'आउटपुट CGST', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2292', name: 'Output SGST', nameHi: 'आउटपुट SGST', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '2293', name: 'Output IGST', nameHi: 'आउटपुट IGST', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '3391', name: 'Input CGST', nameHi: 'इनपुट CGST', type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3392', name: 'Input SGST', nameHi: 'इनपुट SGST', type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
  { id: '3393', name: 'Input IGST', nameHi: 'इनपुट IGST', type: 'asset', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '3300', subtype: 'current_asset' },
];

/**
 * PACS only (migration 157, scripts/gen-migration-157.mjs): heads NABARD's Common Accounting System for PACS
 * names and the PACS chart lacked. Additive — nothing existing is renamed, retyped or moved.
 *   1298 Capital Reserve — "Capital Reserve ... may arise on account of ... Profit on sale of capital asset"
 *        (CAS Annexure VI Part 2 para 6(i); Manual 8.4.7). A PACS books a disposal gain here (assetDisposal.ts).
 *   1297 / 2199 — CAS Balance Sheet "Grants and other Funds": "Subsidies meant for Society" is a fund,
 *        "Subsidy meant for members" is "in the nature of Outside liability" (Annexure IV; Manual Ch.2 Note (ii)).
 *   2195 / 2194 / 5498 — provisions are "made from P&L Account" (CAS Ch.I para 5(l)): standard-asset provision
 *        under liabilities, NPA provision netted against loans (Annexure IV), charged at Annexure III item 15.
 *        CAS states no rates ("as per norms"), so the app only gives the heads; it computes nothing.
 * Added only to a chart that has the PACS-only 4303 head (ACCOUNTS_TO_ADD_157_REQUIRES).
 */
export const ACCOUNTS_TO_ADD_157: LedgerAccount[] = [
  { id: '1297', name: 'Subsidy for Society (Capital Grant)', nameHi: 'समिति हेतु अनुदान (पूँजीगत)', type: 'equity', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '1298', name: 'Capital Reserve', nameHi: 'पूँजी संचय', type: 'equity', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '1200', subtype: 'reserve' },
  { id: '2194', name: 'Provision for NPAs', nameHi: 'NPA प्रावधान', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2195', name: 'Provision for Standard Assets', nameHi: 'मानक परिसंपत्ति प्रावधान', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '2199', name: 'Subsidy held for Members', nameHi: 'सदस्यों हेतु अनुदान (देय)', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2100', subtype: 'current_liability' },
  { id: '5498', name: 'Loan Loss Provisions', nameHi: 'ऋण हानि प्रावधान', type: 'expense', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '5400', subtype: 'operational_expense' },
];
const PACS_MARKER = { id: '4303', name: 'Govt Subsidy / NABARD Grant' } as const;
/** Every ACCOUNTS_TO_ADD_157 head is added ONLY to a chart holding the PACS-only 4303 head (same id AND name). */
// A plain literal (not built with Object.fromEntries): a call at module top level stops esbuild tree-shaking this
// list out of bundles that import storage.ts for other things (the /ask Edge bundle).
export const ACCOUNTS_TO_ADD_157_REQUIRES: Record<string, { id: string; name: string }> = {
  '1297': PACS_MARKER, '1298': PACS_MARKER, '2194': PACS_MARKER, '2195': PACS_MARKER, '2199': PACS_MARKER, '5498': PACS_MARKER,
};

/** An ACCOUNTS_TO_ADD_154 head that is added ONLY to a chart already holding this account (same id AND name). */
export const ACCOUNTS_TO_ADD_154_REQUIRES: Record<string, { id: string; name: string }> = {
  '2296': { id: '4202', name: 'Market Fee' },
};

/**
 * Added with migration 155 (scripts/gen-migration-155.mjs), additive like 154: the Haryana Labour Welfare Fund
 * contribution (hrylabour.gov.in: an employee share deducted from wages plus an employer share, paid to the
 * Board). Whether a given society is a covered establishment is for the society to settle — the heads only
 * give the deduction and the employer's share a place, separate from the voluntary 5205 Staff Welfare.
 */
export const ACCOUNTS_TO_ADD_155: LedgerAccount[] = [
  { id: '2295', name: 'Labour Welfare Fund Payable', nameHi: 'देय श्रम कल्याण निधि', type: 'liability', openingBalance: 0, openingBalanceType: 'credit', isSystem: false, isGroup: false, parentId: '2200', subtype: 'statutory_liability' },
  { id: '5299', name: 'Labour Welfare Fund Contribution', nameHi: 'श्रम कल्याण निधि अंशदान', type: 'expense', openingBalance: 0, openingBalanceType: 'debit', isSystem: false, isGroup: false, parentId: '5200', subtype: 'employee_expense' },
];

/**
 * Migration 155 also RECLASSIFIES or REMOVES heads that the official texts show were misclassified. Kept here
 * so the SQL is generated from the same definitions the app uses (scripts/gen-migration-155.mjs).
 *   reclass — the row keeps its id (so anything pointing at it still resolves) and takes the new classification.
 *   remove  — an income head with no valid use; deleted only where nothing was ever posted to or linked with it.
 */
export const CHART_CORRECTIONS_155 = {
  reclass: [
    // Same values as ACCOUNT_PATCHES['5311'] — the app already shows it this way on every load.
    { id: '5311', whenName: 'Education Fund Contribution', whenType: 'expense', onlyIfUnused: false,
      to: { type: 'equity', parentId: '1200', subtype: 'reserve', openingBalanceType: 'debit', name: 'Education Fund Contribution (Appropriation)', nameHi: 'शिक्षा निधि अंशदान (अधिशेष वितरण)' } },
  ],
  remove: [
    { id: '4202', whenName: 'Market Fee', whenType: 'income' },
    { id: '4204', whenName: 'HRDF', whenType: 'income' },
  ],
} as const;

export function migrateAccounts(existing: LedgerAccount[]): { accounts: LedgerAccount[]; changed: boolean; newlyAdded: LedgerAccount[] } {
  let changed = false;
  const newlyAdded: LedgerAccount[] = [];

  // Step 1: Apply patches to existing accounts (local only — NOT synced back to Supabase)
  // A rename is skipped when another ledger of the same type already carries the new name (the society made
  // its own "Rent Expense") — the rename must never CREATE a duplicate name. Migration 163 has the same guard.
  const nameTaken = new Set(existing.map(a => `${a.name.trim().toLowerCase()}|${a.type}`));
  const patched = existing.map(acc => {
    const patch = patchFor(acc);
    if (!patch) return acc;
    if (renameFor(acc) && nameTaken.has(`${String(patch.name).trim().toLowerCase()}|${acc.type}`)) return acc;
    changed = true;
    return { ...acc, ...patch } as LedgerAccount;
  });

  // Step 2: Add missing accounts. Skip if the CODE already exists OR a head with the
  // SAME name+type already exists — otherwise a template account (e.g. "Cooperative
  // Society Shares" at 3202) + an ACCOUNTS_TO_ADD copy at 3208 create a duplicate head.
  const existingIds = new Set(patched.map(a => a.id));
  const existingNameType = new Set(patched.map(a => `${a.name.trim().toLowerCase()}|${a.type}`));
  for (const listed of [...ACCOUNTS_TO_ADD, ...ACCOUNTS_TO_ADD_115, ...ACCOUNTS_TO_ADD_154, ...ACCOUNTS_TO_ADD_155, ...ACCOUNTS_TO_ADD_156, ...ACCOUNTS_TO_ADD_157]) {
    if (existingIds.has(listed.id)) continue;
    if (existingNameType.has(`${listed.name.trim().toLowerCase()}|${listed.type}`)) continue;
    const needs = ACCOUNTS_TO_ADD_154_REQUIRES[listed.id] ?? ACCOUNTS_TO_ADD_157_REQUIRES[listed.id];
    if (needs && !patched.some(a => a.id === needs.id && a.name.trim().toLowerCase() === needs.name.toLowerCase())) continue;
    // A head merged here gets its patch too (5311 comes from ACCOUNTS_TO_ADD for charts whose template lacks it).
    const patch = patchFor(listed);
    const newAcc = patch ? ({ ...listed, ...patch } as LedgerAccount) : listed;
    patched.push(newAcc);
    newlyAdded.push(newAcc);
    existingNameType.add(`${newAcc.name.trim().toLowerCase()}|${newAcc.type}`);
    changed = true;
  }

  return { accounts: patched, changed, newlyAdded };
}

export const DEFAULT_SOCIETY: SocietySettings = {
  name: 'Gram Seva Cooperative Marketing Society',
  nameHi: 'ग्राम सेवा सहकारी विपणन समिति',
  registrationNo: 'COOP/2024/12345',
  address: 'ग्राम पंचायत भवन, मुख्य बाज़ार, तहसील - सदर',
  district: 'XYZ',
  state: 'mp',
  pinCode: '123456',
  phone: '0755-1234567',
  email: 'gramseva@example.com',
  financialYear: '2024-25',
  financialYearStart: '2024-04-01',
  societyType: 'marketing_processing',
};

function get<T>(key: string, defaultValue: T): T {
  // 211: these keys carry no society id. A firm user moves between societies in one browser, so their books are never
  // read from here nor left here (a tab still showing society A could write A's copy after B was opened).
  if (cacheOff()) return defaultValue;
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : defaultValue;
  } catch {
    return defaultValue;
  }
}

// ARCH-01 (audit 2026-11-17): the full voucher / member / account arrays are mirrored here. Past the browser's ~5 MB
// quota setItem THROWS — inside the load's try (fresh cloud data replaced by the stale cache, entry blocked, a message
// blaming the network) or inside a React state updater (white screen). The cache is a convenience, never the truth:
// a write that does not fit is dropped, and the now-stale copy of that key is removed so it is never read back.
const quotaWarned = new Set<string>();
function set<T>(key: string, value: T): void {
  if (cacheOff()) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    try { localStorage.removeItem(key); } catch { /* storage unavailable — nothing to clean */ }
    if (!quotaWarned.has(key)) {
      quotaWarned.add(key);
      console.warn(`[storage] "${key}" not cached locally (${e instanceof Error ? e.name : 'error'}) — the app keeps working from the cloud.`);
    }
  }
}

export const getVouchers = (): Voucher[] => get(KEYS.vouchers, []);
export const setVouchers = (v: Voucher[]): void => set(KEYS.vouchers, v);

export const getMembers = (): Member[] => get(KEYS.members, []);
export const setMembers = (m: Member[]): void => set(KEYS.members, m);
// Procurement Phase 1.0 — local repository for farmers / lots / append-only events
export const getProcurementFarmers = (): Farmer[] => get(KEYS.procurementFarmers, []);
export const setProcurementFarmers = (f: Farmer[]): void => set(KEYS.procurementFarmers, f);
export const getProcurementCrops = (): Crop[] => get(KEYS.procurementCrops, []);
export const setProcurementCrops = (c: Crop[]): void => set(KEYS.procurementCrops, c);
export const getProcurementVarieties = (): Variety[] => get(KEYS.procurementVarieties, []);
export const setProcurementVarieties = (v: Variety[]): void => set(KEYS.procurementVarieties, v);
export const getProcurementSeasons = (): Season[] => get(KEYS.procurementSeasons, []);
export const setProcurementSeasons = (s: Season[]): void => set(KEYS.procurementSeasons, s);
export const getProcurementAgencies = (): Agency[] => get(KEYS.procurementAgencies, []);
export const setProcurementAgencies = (a: Agency[]): void => set(KEYS.procurementAgencies, a);
export const getProcurementCentres = (): ProcurementCentre[] => get(KEYS.procurementCentres, []);
export const setProcurementCentres = (c: ProcurementCentre[]): void => set(KEYS.procurementCentres, c);
export const getProcurementMspRates = (): MSPRate[] => get(KEYS.procurementMspRates, []);
export const setProcurementMspRates = (r: MSPRate[]): void => set(KEYS.procurementMspRates, r);
export const getConsumerPrices = (): ConsumerPrice[] => get(KEYS.consumerPrices, []);
export const setConsumerPrices = (p: ConsumerPrice[]): void => set(KEYS.consumerPrices, p);
export const getConsumerPatronageRuns = (): PatronageRun[] => get(KEYS.consumerPatronageRuns, []);
export const setConsumerPatronageRuns = (r: PatronageRun[]): void => set(KEYS.consumerPatronageRuns, r);
export const getConsumerPurchaseOrders = (): PurchaseOrder[] => get(KEYS.consumerPurchaseOrders, []);
export const setConsumerPurchaseOrders = (p: PurchaseOrder[]): void => set(KEYS.consumerPurchaseOrders, p);
export const getSalesReturns = (): SalesReturn[] => get(KEYS.salesReturns, []);
export const setSalesReturns = (r: SalesReturn[]): void => set(KEYS.salesReturns, r);
export const getPurchaseReturns = (): PurchaseReturn[] => get(KEYS.purchaseReturns, []);
export const setPurchaseReturns = (r: PurchaseReturn[]): void => set(KEYS.purchaseReturns, r);
export const getBankReconciliations = (): BankReconciliationRecord[] => get(KEYS.bankReconciliations, []);
export const setBankReconciliations = (r: BankReconciliationRecord[]): void => set(KEYS.bankReconciliations, r);
export const getTdsEntries = (): TdsEntry[] => get(KEYS.tdsEntries, []);
export const setTdsEntries = (r: TdsEntry[]): void => set(KEYS.tdsEntries, r);
export const getTdsChallans = (): TdsChallan[] => get(KEYS.tdsChallans, []);
export const setTdsChallans = (r: TdsChallan[]): void => set(KEYS.tdsChallans, r);
export const getTdsChallanLinks = (): TdsChallanLink[] => get(KEYS.tdsChallanLinks, []);
export const setTdsChallanLinks = (r: TdsChallanLink[]): void => set(KEYS.tdsChallanLinks, r);
export const getProcurementDeductionRules = (): DeductionRule[] => get(KEYS.procurementDeductionRules, []);
export const setProcurementDeductionRules = (r: DeductionRule[]): void => set(KEYS.procurementDeductionRules, r);
export const getProcurementQualitySpecs = (): QualitySpec[] => get(KEYS.procurementQualitySpecs, []);
export const setProcurementQualitySpecs = (s: QualitySpec[]): void => set(KEYS.procurementQualitySpecs, s);
export const getProcurementBardanaTypes = (): BardanaType[] => get(KEYS.procurementBardanaTypes, []);
export const setProcurementBardanaTypes = (b: BardanaType[]): void => set(KEYS.procurementBardanaTypes, b);
export const getMarketingTransporters = (): Transporter[] => get(KEYS.marketingTransporters, []);
export const setMarketingTransporters = (t: Transporter[]): void => set(KEYS.marketingTransporters, t);
export const getProcurementArhtiyas = (): Arhtiya[] => get(KEYS.procurementArhtiyas, []);
export const setProcurementArhtiyas = (a: Arhtiya[]): void => set(KEYS.procurementArhtiyas, a);
export const getProcurementBardanaMovements = (): BardanaMovement[] => get(KEYS.procurementBardanaMovements, []);
export const setProcurementBardanaMovements = (m: BardanaMovement[]): void => set(KEYS.procurementBardanaMovements, m);
export const getProcurementDispatches = (): ProcurementDispatch[] => get(KEYS.procurementDispatches, []);
export const setProcurementDispatches = (d: ProcurementDispatch[]): void => set(KEYS.procurementDispatches, d);
export const getProcurementAgencyBills = (): AgencyBill[] => get(KEYS.procurementAgencyBills, []);
export const setProcurementAgencyBills = (b: AgencyBill[]): void => set(KEYS.procurementAgencyBills, b);
export const getDealerLicences = (): DealerLicence[] => get(KEYS.dealerLicences, []);
export const setDealerLicences = (l: DealerLicence[]): void => set(KEYS.dealerLicences, l);
export const getSchemeClaims = (): SchemeClaim[] => get(KEYS.schemeClaims, []);
export const setSchemeClaims = (c: SchemeClaim[]): void => set(KEYS.schemeClaims, c);
export const getHiredTrips = (): HiredTrip[] => get(KEYS.hiredTrips, []);
export const setHiredTrips = (t: HiredTrip[]): void => set(KEYS.hiredTrips, t);
export const getProcurementLots = (): ProcurementLot[] => get(KEYS.procurementLots, []);
export const setProcurementLots = (l: ProcurementLot[]): void => set(KEYS.procurementLots, l);
export const getProcurementEvents = (): ProcurementEvent[] => get(KEYS.procurementEvents, []);
export const setProcurementEvents = (e: ProcurementEvent[]): void => set(KEYS.procurementEvents, e);
export const getProcurementQualityTests = (): QualityTest[] => get(KEYS.procurementQualityTests, []);
export const setProcurementQualityTests = (q: QualityTest[]): void => set(KEYS.procurementQualityTests, q);
export const getProcurementMoistureRecords = (): MoistureRecord[] => get(KEYS.procurementMoistureRecords, []);
export const setProcurementMoistureRecords = (m: MoistureRecord[]): void => set(KEYS.procurementMoistureRecords, m);
export const getProcurementJForms = (): JForm[] => get(KEYS.procurementJForms, []);
export const setProcurementJForms = (j: JForm[]): void => set(KEYS.procurementJForms, j);
export const getProcurementFinancialIntents = (): FinancialIntentRecord[] => get(KEYS.procurementFinancialIntents, []);
export const setProcurementFinancialIntents = (i: FinancialIntentRecord[]): void => set(KEYS.procurementFinancialIntents, i);
export const getProcurementPostingRequests = (): PostingRequest[] => get(KEYS.procurementPostingRequests, []);
export const setProcurementPostingRequests = (p: PostingRequest[]): void => set(KEYS.procurementPostingRequests, p);
export const getProcurementPostingRuleResults = (): PostingRuleResult[] => get(KEYS.procurementPostingRuleResults, []);
export const setProcurementPostingRuleResults = (r: PostingRuleResult[]): void => set(KEYS.procurementPostingRuleResults, r);
export const getProcurementSettlements = (): FarmerSettlement[] => get(KEYS.procurementSettlements, []);
export const setProcurementSettlements = (s: FarmerSettlement[]): void => set(KEYS.procurementSettlements, s);
export const getHousingFlats = (): HousingFlat[] => get(KEYS.housingFlats, []);
export const setHousingFlats = (f: HousingFlat[]): void => set(KEYS.housingFlats, f);
export const getMaintenanceBills = (): MaintenanceBill[] => get(KEYS.maintenanceBills, []);
export const setMaintenanceBills = (b: MaintenanceBill[]): void => set(KEYS.maintenanceBills, b);
export const getHousingChargeHeads = (): HousingChargeHead[] => get(KEYS.housingChargeHeads, []);
export const setHousingChargeHeads = (h: HousingChargeHead[]): void => set(KEYS.housingChargeHeads, h);
export const getHousingFundInvestments = (): HousingFundInvestment[] => get(KEYS.housingFundInvestments, []);
export const setHousingFundInvestments = (i: HousingFundInvestment[]): void => set(KEYS.housingFundInvestments, i);
export const getHousingComplaints = (): HousingComplaint[] => get(KEYS.housingComplaints, []);
export const setHousingComplaints = (c: HousingComplaint[]): void => set(KEYS.housingComplaints, c);
export const getHousingParking = (): HousingParking[] => get(KEYS.housingParking, []);
export const setHousingParking = (p: HousingParking[]): void => set(KEYS.housingParking, p);
export const getHousingTransfers = (): HousingTransfer[] => get(KEYS.housingTransfers, []);
export const setHousingTransfers = (t: HousingTransfer[]): void => set(KEYS.housingTransfers, t);
export const getHousingInsurance = (): HousingInsurance[] => get(KEYS.housingInsurance, []);
export const setHousingInsurance = (i: HousingInsurance[]): void => set(KEYS.housingInsurance, i);
export const getHousingAmc = (): HousingAmc[] => get(KEYS.housingAmc, []);
export const setHousingAmc = (a: HousingAmc[]): void => set(KEYS.housingAmc, a);
export const getHousingDocuments = (): HousingDocument[] => get(KEYS.housingDocuments, []);
export const setHousingDocuments = (d: HousingDocument[]): void => set(KEYS.housingDocuments, d);
export const getHousingBuildings = (): HousingBuilding[] => get(KEYS.housingBuildings, []);
export const setHousingBuildings = (b: HousingBuilding[]): void => set(KEYS.housingBuildings, b);

export const getDairyRateCharts = (): DairyRateChart[] => get(KEYS.dairyRateCharts, []);
export const setDairyRateCharts = (c: DairyRateChart[]): void => set(KEYS.dairyRateCharts, c);

export const getMilkEntries = (): MilkEntry[] => get(KEYS.milkEntries, []);
export const setMilkEntries = (e: MilkEntry[]): void => set(KEYS.milkEntries, e);

export const getDairySettlements = (): DairySettlement[] => get(KEYS.dairySettlements, []);
export const setDairySettlements = (s: DairySettlement[]): void => set(KEYS.dairySettlements, s);

export const getDairyDispatches = (): DairyDispatch[] => get(KEYS.dairyDispatches, []);
export const setDairyDispatches = (d: DairyDispatch[]): void => set(KEYS.dairyDispatches, d);

export const getDairyInputIssues = (): DairyInputIssue[] => get(KEYS.dairyInputIssues, []);
export const setDairyInputIssues = (i: DairyInputIssue[]): void => set(KEYS.dairyInputIssues, i);

export const getDairyDistributions = (): DairyDistribution[] => get(KEYS.dairyDistributions, []);
export const setDairyDistributions = (d: DairyDistribution[]): void => set(KEYS.dairyDistributions, d);
export const getWorkOrders = (): WorkOrder[] => get(KEYS.workOrders, []);
export const setWorkOrders = (w: WorkOrder[]): void => set(KEYS.workOrders, w);
export const getMusterEntries = (): MusterEntry[] => get(KEYS.musterEntries, []);
export const setMusterEntries = (m: MusterEntry[]): void => set(KEYS.musterEntries, m);
export const getWorkers = (): Worker[] => get(KEYS.workers, []);
export const setWorkers = (w: Worker[]): void => set(KEYS.workers, w);
export const getDepartments = (): Department[] => get(KEYS.departments, []);
export const setDepartments = (d: Department[]): void => set(KEYS.departments, d);
export const getDepartmentBills = (): DepartmentBill[] => get(KEYS.departmentBills, []);
export const setDepartmentBills = (b: DepartmentBill[]): void => set(KEYS.departmentBills, b);
export const getWorkerAdvances = (): WorkerAdvance[] => get(KEYS.workerAdvances, []);
export const setWorkerAdvances = (a: WorkerAdvance[]): void => set(KEYS.workerAdvances, a);
export const getPfEsiRuns = (): PfEsiRun[] => get(KEYS.pfEsiRuns, []);
export const setPfEsiRuns = (r: PfEsiRun[]): void => set(KEYS.pfEsiRuns, r);
export const getTransportVehicles = (): TransportVehicle[] => get(KEYS.transportVehicles, []);
export const setTransportVehicles = (v: TransportVehicle[]): void => set(KEYS.transportVehicles, v);
export const getTransportTrips = (): TransportTrip[] => get(KEYS.transportTrips, []);
export const setTransportTrips = (t: TransportTrip[]): void => set(KEYS.transportTrips, t);
export const getVehicleExpenses = (): VehicleExpense[] => get(KEYS.transportVehicleExpenses, []);
export const setVehicleExpenses = (e: VehicleExpense[]): void => set(KEYS.transportVehicleExpenses, e);

export const getAccounts = (): LedgerAccount[] => {
  const stored = get<LedgerAccount[] | null>(KEYS.accounts, null);
  if (!stored) { set(KEYS.accounts, DEFAULT_ACCOUNTS); return DEFAULT_ACCOUNTS; }
  return stored;
};
export const setAccounts = (a: LedgerAccount[]): void => set(KEYS.accounts, a);

export const getSociety = (): SocietySettings => {
  const stored = get<SocietySettings | null>(KEYS.society, null);
  if (!stored) { set(KEYS.society, DEFAULT_SOCIETY); return DEFAULT_SOCIETY; }
  return stored;
};
export const setSociety = (s: SocietySettings): void => set(KEYS.society, s);

export const getCounters = (): VoucherCounters => get(KEYS.counters, { receipt: 0, payment: 0, journal: 0 });
export const setCounters = (c: VoucherCounters): void => set(KEYS.counters, c);

// Persistent per-type-per-FY counter key prefix (avoids race conditions + O(n) scans)
const VCTR_PREFIX = 'sahayata_vctr_';

export const getNextVoucherNo = (
  type: VoucherType,
  financialYear: string,
  existingVouchers: { voucherNo?: string }[] = []
): string => {
  const prefix = type === 'receipt' ? 'RV' : type === 'payment' ? 'PV' : type === 'contra' ? 'CV' : 'JV';
  const ctrKey = `${VCTR_PREFIX}${type}_${financialYear}`;
  const storedCtr = get<number | null>(ctrKey, null);

  let next: number;
  if (storedCtr === null) {
    // First use for this type+FY — bootstrap from existing vouchers to avoid duplicates.
    // Parse via the canonical document-number authority (T-03) rather than an inline regex, so the
    // number's shape is defined in exactly one place (documentNumber.ts).
    const nums = existingVouchers
      .map(v => parseDocumentNumber(v.voucherNo ?? ''))
      .filter((p): p is NonNullable<typeof p> => p != null && p.prefix === prefix && p.fy === financialYear)
      .map(p => p.seq);
    next = nums.length > 0 ? Math.max(...nums) + 1 : 1;
  } else {
    next = storedCtr + 1;
  }

  set(ctrKey, next);
  // Format via the canonical composer (T-03) — the single source of the number's shape.
  return composeDocumentNumber(prefix, financialYear, next);
};

export const getLoans = (): Loan[] => get(KEYS.loans, []);
export const setLoans = (l: Loan[]): void => set(KEYS.loans, l);

export const getAssets = (): Asset[] => get(KEYS.assets, []);
export const setAssets = (a: Asset[]): void => set(KEYS.assets, a);

export const getNextLoanNo = (financialYear: string): string => {
  const current = get<number>(KEYS.loanCounter, 0) + 1;
  set(KEYS.loanCounter, current);
  return `L/${financialYear}/${String(current).padStart(3, '0')}`;
};

export const getNextAssetNo = (): string => {
  const current = get<number>(KEYS.assetCounter, 0) + 1;
  set(KEYS.assetCounter, current);
  return `AST/${String(current).padStart(4, '0')}`;
};

export const getAuditObjections = (): AuditObjection[] => get(KEYS.auditObjections, []);
export const setAuditObjections = (a: AuditObjection[]): void => set(KEYS.auditObjections, a);

export const getNextObjectionNo = (auditYear: string): string => {
  const current = get<number>(KEYS.objectionCounter, 0) + 1;
  set(KEYS.objectionCounter, current);
  return `AUD/${auditYear}/${String(current).padStart(3, '0')}`;
};

// The session helpers live in ./authSession (a tiny module the entry chunk can import without pulling in
// this whole file). Re-exported so every existing `from '@/lib/storage'` import keeps working.
export { getAuthSession, setAuthSession } from './authSession';

// ── Inventory ────────────────────────────────────────────────────────────────
export const getStockItems = (): StockItem[] => get(KEYS.stockItems, []);
export const setStockItems = (items: StockItem[]): void => set(KEYS.stockItems, items);
export const getStockMovements = (): StockMovement[] => get(KEYS.stockMovements, []);
export const setStockMovements = (m: StockMovement[]): void => set(KEYS.stockMovements, m);
export const getNextItemCode = (): string => {
  const current = get<number>(KEYS.itemCounter, 0) + 1;
  set(KEYS.itemCounter, current);
  return `ITM/${String(current).padStart(3, '0')}`;
};

// ── Sale ─────────────────────────────────────────────────────────────────────
export const getSales = (): Sale[] => get(KEYS.sales, []);
export const setSales = (s: Sale[]): void => set(KEYS.sales, s);
export const getNextSaleNo = (financialYear: string): string => {
  const current = get<number>(KEYS.saleCounter, 0) + 1;
  set(KEYS.saleCounter, current);
  return `SL/${financialYear}/${String(current).padStart(3, '0')}`;
};

// ── Purchase ──────────────────────────────────────────────────────────────────
export const getPurchases = (): Purchase[] => get(KEYS.purchases, []);
export const setPurchases = (p: Purchase[]): void => set(KEYS.purchases, p);
export const getNextPurchaseNo = (financialYear: string): string => {
  const current = get<number>(KEYS.purchaseCounter, 0) + 1;
  set(KEYS.purchaseCounter, current);
  return `PUR/${financialYear}/${String(current).padStart(3, '0')}`;
};

// ── Salary ────────────────────────────────────────────────────────────────────
export const getEmployees = (): Employee[] => get(KEYS.employees, []);
export const setEmployees = (e: Employee[]): void => set(KEYS.employees, e);
export const getSalaryRecords = (): SalaryRecord[] => get(KEYS.salaryRecords, []);
export const setSalaryRecords = (s: SalaryRecord[]): void => set(KEYS.salaryRecords, s);
export const getNextEmpNo = (): string => {
  const current = get<number>(KEYS.empCounter, 0) + 1;
  set(KEYS.empCounter, current);
  return `EMP/${String(current).padStart(3, '0')}`;
};
export const getNextSalarySlipNo = (financialYear: string): string => {
  const current = get<number>(KEYS.salaryCounter, 0) + 1;
  set(KEYS.salaryCounter, current);
  return `SAL/${financialYear}/${String(current).padStart(3, '0')}`;
};

// ── Suppliers ─────────────────────────────────────────────────────────────────
export const getSuppliers = (): Supplier[] => get(KEYS.suppliers, []);
export const setSuppliers = (s: Supplier[]): void => set(KEYS.suppliers, s);
export const getNextSupplierCode = (): string => {
  const current = get<number>(KEYS.supplierCounter, 0) + 1;
  set(KEYS.supplierCounter, current);
  return `SUP/${String(current).padStart(3, '0')}`;
};

// ── Customers ─────────────────────────────────────────────────────────────────
export const getCustomers = (): Customer[] => get(KEYS.customers, []);
export const setCustomers = (c: Customer[]): void => set(KEYS.customers, c);
export const getNextCustomerCode = (): string => {
  const current = get<number>(KEYS.customerCounter, 0) + 1;
  set(KEYS.customerCounter, current);
  return `CUS/${String(current).padStart(3, '0')}`;
};
