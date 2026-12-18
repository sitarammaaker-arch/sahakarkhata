export type VoucherType = 'receipt' | 'payment' | 'journal' | 'contra' | 'purchase' | 'sale' | 'debit_note' | 'credit_note';

export interface VoucherLine {
  id: string;
  accountId: string;
  type: 'Dr' | 'Cr';
  amount: number;
  narration?: string;
  /** X-5: a wage-payment Dr line names the muster entry it paid, so a cancel can give that worker's amount back. */
  musterEntryId?: string;
}
// ECR-06 S3: the assignable society roles — the 4 legacy names plus the 12 mapped 17-role
// names (Blueprint TASK3.3). superAdmin is platform-only and readOnly is assigned as the
// legacy 'viewer' string (see roleAccess.ts) — neither appears here.
export type UserRole =
  | 'admin' | 'accountant' | 'viewer' | 'auditor'
  | 'manager' | 'secretary' | 'cashier' | 'storeKeeper' | 'procurementOfficer'
  | 'salesOperator' | 'internalAuditor' | 'externalCA' | 'boardMember' | 'chairman'
  | 'employee' | 'dataEntry';
export type AccountType = 'asset' | 'liability' | 'income' | 'expense' | 'equity';
// ECR-16: member lifecycle. 'active'/'inactive' kept for backward-compat; resigned/
// expelled/deceased are the exit states (all !== 'active' ⇒ auto-excluded from dividend
// & active counts). Deceased is terminal (shares pass to nominee via a separate flow).
// 'disqualified' (stage C, Rules 1989 r.14(2)): deemed to have ceased from the date the disqualification was incurred.
export type MemberStatus = 'active' | 'inactive' | 'resigned' | 'expelled' | 'deceased' | 'disqualified';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type CasteCategory = 'General' | 'Backward Class' | 'Schedule Caste' | 'Schedule Tribe';

export interface VoucherEditSnapshot {
  editedAt: string;
  editedBy: string;
  before: {
    type?: VoucherType;
    date?: string;
    debitAccountId?: string;
    creditAccountId?: string;
    amount?: number;
    narration?: string;
    costCentreId?: string;
  };
}

/** Who created a voucher: a user (manual) or the Financial Event Engine (system-owned). */
export type VoucherOrigin = 'manual' | 'engine' | 'auto';

// ── Branch (ECR-17 multi-branch) ─────────────────────────────────────────────
export interface Branch {
  id: string;
  name: string;
  code?: string;
  isHeadOffice?: boolean;   // exactly one per society; unbranched legacy records map here
  address?: string;
  isActive?: boolean;
  createdAt: string;
}

export interface Voucher {
  id: string;
  voucherNo: string;
  type: VoucherType;
  branchId?: string;  // ECR-17: the branch this voucher belongs to (unset = Head Office)
  date: string;
  debitAccountId: string;
  creditAccountId: string;
  amount: number;
  narration: string;
  memberId?: string;
  createdAt: string;
  createdBy: string;
  // Soft-delete fields (audit trail)
  isDeleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
  deletedReason?: string;
  // Edit audit trail
  editHistory?: VoucherEditSnapshot[];
  // Bank reconciliation
  isCleared?: boolean;
  clearedDate?: string;
  // Compound voucher grouping — multiple rows share same groupId
  groupId?: string;
  // Maker-Checker approval workflow
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvalRemarks?: string;
  approvedBy?: string;
  approvedAt?: string;
  // Migration 205: cheque / DD on a bank voucher (HAFED Proformas IV/1, IV/2). Saved in their own patch.
  chequeNo?: string;
  chequeDate?: string;
  // Multi-line voucher support (Phase 1 — Path B)
  lines?: VoucherLine[];
  refType?: string;   // e.g. 'sale', 'purchase', 'bill-receipt'
  refId?: string;     // reference to parent sale/purchase id
  // Bill-wise settlement: a receipt allocated against specific sale invoices
  billAllocations?: BillAllocation[];
  // Phase-0 immutable engine-voucher boundary: system-owned vouchers are reversal-only.
  origin?: VoucherOrigin;   // undefined / 'manual' = user voucher; 'engine' = system-owned (immutable)
  reversalOf?: string;      // if this voucher is a reversal, the original engine voucher id
  reversedBy?: string;      // if this engine voucher was reversed, the reversal voucher id
  // Optional accounting DIMENSION (additive, never affects Dr/Cr or existing reports).
  // Labour tags vouchers by work order / cost centre for per-work-order cost & profit.
  // Other society types leave these null and adopt later without migration.
  workOrderId?: string;
  costCentreId?: string;
}

/** Tally "Method of Adjustment": settle a specific bill, or hold as advance / on-account. */
export type BillMethod = 'against' | 'advance' | 'on-account' | 'refund';

/**
 * One allocation line of a bill-wise receipt/payment voucher.
 * - method 'against'  → applies `amount` to the bill identified by billId/saleId.
 * - method 'advance' | 'on-account' → unallocated credit held on the party (no bill id).
 * - method 'refund' → on an 'advance-refund' voucher: returns `amount` of the advance voucher `sourceVoucherId`.
 *
 * `saleId`/`saleNo` are kept for back-compat with already-saved sales receipts;
 * `billId`/`billNo` are the generic form (a sale OR purchase id). Use the helpers in
 * lib/billUtils (allocBillId / allocMethod) rather than reading these directly.
 */
export interface BillAllocation {
  saleId?: string;
  saleNo?: string;
  billId?: string;
  billNo?: string;
  amount: number;
  method?: BillMethod;
  sourceVoucherId?: string;
}

/** Migration 210: part of an advance voucher set against a later bill. Written only by the server; no ledger effect. */
export interface BillAdvanceAdjustment {
  id: string;
  side: 'sale' | 'purchase';
  partyId: string;
  voucherId: string;
  billId: string;
  billNo?: string;
  amount: number;
  createdBy?: string;
  createdAt: string;
  isDeleted?: boolean;
  deletedAt?: string | null;
  deletedBy?: string | null;
  deletedReason?: string | null;
}

export type ObjectionStatus = 'pending' | 'partial' | 'rectified';
export type ObjectionCategory = 'cash' | 'stock' | 'loan' | 'accounts' | 'compliance' | 'other';

export interface AuditObjection {
  id: string;
  objectionNo: string;
  auditYear: string;
  paraNo: string;
  category: ObjectionCategory;
  objection: string;
  amountInvolved: number;
  dueDate: string;
  actionTaken: string;
  rectifiedDate: string;
  status: ObjectionStatus;
  remarks: string;
  createdAt: string;
  isDeleted?: boolean;   // P0 #2 soft-delete: archived objection (retained in DB, hidden from app)
}

export interface MemberLedgerEntry {
  id: string;
  date: string;
  voucherNo: string;
  particulars: string;
  credit: number;
  debit: number;
  balance: number;
}

// M6: 'associate' — Haryana Act s.18: no share in assets / profits (s.18(2)), no vote (s.20 proviso (b)).
export type MemberType = 'member' | 'nominal' | 'associate';

// ECR-16: member KYC verification lifecycle.
export type KycStatus = 'pending' | 'verified' | 'rejected';

// ECR-16: share-certificate lifecycle (issued → reissued on loss/damage → cancelled).
export type ShareCertStatus = 'issued' | 'reissued' | 'cancelled';

// ECR-16: a member may nominate MULTIPLE nominees, each with a share of benefits (%).
export interface Nominee {
  id: string;
  name: string;
  relation: string;
  phone?: string;
  sharePercent: number;   // share of benefits (%); across nominees must not exceed 100
  // Nominee unification: `role: 'primary'` marks the member's main nominee — the one the
  // statutory forms (Form-1 / nomination form / share certificate) print. It is derived
  // from, and dual-written back to, the legacy flat nominee fields, so PDFs keep working
  // unchanged. `role` is deterministic (no name-matching heuristic), so existing data —
  // whose nominees[] carry no role and are all treated as additional — is never lost.
  role?: 'primary' | 'additional';
  fatherName?: string;
  age?: number;
  occupation?: string;
  address?: string;
  shares?: number;
}

export interface Member {
  id: string;
  memberId: string;
  name: string;
  fatherName: string;
  address: string;
  phone: string;
  shareCapital: number;
  admissionFee: number;
  memberType: MemberType;
  joinDate: string;
  status: MemberStatus;
  statusReason?: string;      // ECR-16: why the last lifecycle change (resigned/expelled/deceased/reactivated)
  statusChangedAt?: string;   // ECR-16: ISO date of the last lifecycle change (M4: the EFFECTIVE date — r.22(c) date of ceasing)
  statusResolutionNo?: string;    // M4 (migration 117): resolution behind the change — r.19 GM resolution for expulsion, Board for withdrawal
  statusResolutionDate?: string;  // M4 (migration 117): date of that resolution
  /** Stage C (migration 125): the facts behind a cessation — r.14(2) ground + proof, r.19 GM count, r.18 withdrawal. */
  statusDetails?: Record<string, unknown>;
  creditLimit?: number;   // Consumer C3 — max member-store credit outstanding (0/undefined = no cap; POS warns, never blocks)
  // Share Register fields
  shareCertNo?: string;
  shareCount?: number;
  shareFaceValue?: number;
  shareCertStatus?: ShareCertStatus;   // ECR-16: certificate lifecycle
  shareCertIssuedAt?: string;          // ECR-16: ISO date of last issue/reissue
  shareCertReason?: string;            // ECR-16: reason for reissue/cancel
  // KYC (ECR-16). aadhaar/pan are PII — displayed masked, redacted in the audit log.
  aadhaar?: string;
  pan?: string;
  kycStatus?: KycStatus;   // undefined = not started
  // Nominee fields (legacy single nominee — kept for backward-compat)
  nominees?: Nominee[];   // ECR-16: multiple nominees with share %
  nomineeName?: string;
  nomineeRelation?: string;
  nomineePhone?: string;
  // Application form fields
  approvalStatus?: ApprovalStatus;
  // Member-audit M2 (admission, 2026-10-16; migration 116 — step-2 columns). Haryana Rules r.17: decide within one
  // month and give reasons for a refusal; r.22(b): the register's date of entry = admissionDate (joinDate follows it).
  applicationDate?: string;          // date the application reached the society (the r.17 / s.16 clock starts here)
  admissionDate?: string;            // date the committee admitted the member
  admissionResolutionNo?: string;    // committee resolution no. that admitted the member
  admissionResolutionDate?: string;  // date of that resolution
  rejectionReason?: string;          // r.17: reason communicated to a refused applicant
  decidedAt?: string;                // date the application was approved / rejected
  age?: number;
  // M5 (migration 118, step-2): Haryana Act s.28(1) committee reservation needs the women count; DOB keeps the age current.
  gender?: 'female' | 'male' | 'other';
  dateOfBirth?: string;
  // M6 (migration 119): Act s.40 proviso — a primary society member's photograph and a correspondence address
  // besides the permanent one (`address`). The photo lives in the private 'member-photos' bucket.
  correspondenceAddress?: string;
  photoPath?: string;
  occupation?: string;
  caste?: CasteCategory;
  tehsil?: string;
  district?: string;
  state?: string;
  pinCode?: string;
  postOffice?: string;
  paymentMode?: 'cash' | 'cheque' | 'online';
  nomineeAge?: number;
  nomineeOccupation?: string;
  nomineeAddress?: string;
  nomineeShares?: number;
  nomineeFatherName?: string;
  isDeleted?: boolean;             // P0 #2 soft-delete: archived member (retained in DB, hidden from app)
  branchId?: string;               // ECR-17 Phase 4: branch this member is registered at (unset = head office)
}

// Housing cooperative — a building / wing / tower master (for multi-tower societies).
export interface HousingBuilding {
  id: string;
  name: string;               // e.g. "Tower A" / "Wing B"
  address?: string;
  floors?: number;
  totalUnits?: number;
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing cooperative — a flat/unit in the society, optionally linked to an owner member.
export interface HousingFlat {
  id: string;
  flatNo: string;
  buildingId?: string;        // optional link to a HousingBuilding (multi-tower societies)
  blockNo?: string;
  floor?: string;             // floor / level (e.g. "Ground", "3")
  unitType?: string;          // 1BHK / 2BHK / 3BHK / Shop / Office / Other
  memberId?: string;          // owner (link to Member); optional for vacant/unsold
  associateMemberId?: string; // associate / joint member (housing-specific)
  ownerType?: 'owner' | 'tenant';   // legacy; kept in sync from `occupancy` (L9 back-compat)
  occupancy?: 'self' | 'rented' | 'vacant';  // physical status; drives non-occupancy charges (H2)
  receivableAccountId?: string;  // owner-member's receivable sub-ledger (leaf under 3303); '' → uses 3303 control
  chargeOverrides?: Record<string, number>;  // per-head amount override (by chargeHeadId); 0 = head not applicable
  // Share certificate & nomination are properties of the FLAT (holder = current owner); the cert
  // follows the flat on transfer, and the nominee is per-unit (R3).
  shareCertNo?: string;
  shareCount?: number;
  shareFaceValue?: number;
  nomineeName?: string;
  nomineeRelation?: string;
  nomineePhone?: string;
  area?: number;              // sq ft
  monthlyMaintenance: number;
  registrationDate?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing cooperative — a maintenance bill (one per flat per period); posts a receivable voucher.
export interface MaintenanceBill {
  id: string;
  billNo: string;             // descriptive, collision-free, e.g. "2026-07/A-101"
  flatId: string;
  flatNo: string;            // snapshot for display
  memberId?: string;         // owner at billing time
  period: string;            // "YYYY-MM"
  date: string;              // voucher date
  amount: number;
  voucherId?: string;        // the receivable voucher (Dr receivable / Cr charge-head accounts)
  receivableAccountId?: string;  // account the demand debited; collection credits the same (defaults to 3303)
  lines?: MaintenanceBillLine[];  // per-charge-head breakdown (H2b); absent → single-head legacy bill
  paidAmount: number;        // advanced by Collection (next delivery); 0 at billing
  status: 'unpaid' | 'partial' | 'paid';
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — a society-wide maintenance charge head; produces one line on every bill (by basis).
export interface HousingChargeHead {
  id: string;
  code?: string;
  nameHi: string;
  nameEn: string;
  accountId: string;          // target ledger: income (41xx) / fund (1202,1204) / pass-through (2207)
  isFund?: boolean;           // true → credited to a fund/reserve (corpus), NOT I&E income
  gstable?: boolean;          // true → included in the GST taxable base (R2a)
  kind?: 'service' | 'non_occupancy' | 'fund' | 'pass_through';  // for NOC cap check (R2c)
  basis: 'fixed' | 'per_sqft';
  rate: number;               // ₹ per flat (fixed) or ₹ per sq ft (per_sqft)
  order?: number;
  isActive?: boolean;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — one computed charge line on a maintenance bill (snapshotted for display/PDF).
export interface MaintenanceBillLine {
  chargeHeadId: string;
  name: string;
  accountId: string;
  isFund?: boolean;
  gstable?: boolean;
  amount: number;
}

// Housing — an investment (FDR/bond) that earmarks a reserve fund's corpus. Posting moves cash
// into the investment asset (Dr investment / Cr bank); the fund account itself is unchanged.
export interface HousingFundInvestment {
  id: string;
  fundAccountId: string;        // the reserve fund it backs (e.g. 1202 Sinking Fund)
  investmentAccountId: string;  // the asset account it sits in (e.g. 3201 FDR)
  instrument?: string;          // FDR / Bond / RD …
  institution?: string;         // bank / institution
  amount: number;
  date: string;
  maturityDate?: string;
  interestRate?: number;        // % p.a.
  voucherId?: string;           // Dr investment / Cr bank
  redemptionVoucherId?: string; // Dr bank / Cr investment (on redeem)
  status: 'active' | 'redeemed';
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — a resident complaint / grievance (operational, non-financial).
export interface HousingComplaint {
  id: string;
  complaintNo: string;
  flatId?: string;
  flatNo?: string;
  memberId?: string;
  category?: string;          // plumbing / electrical / lift / security / common-area / other
  title: string;
  description?: string;
  raisedDate: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  resolution?: string;
  resolvedDate?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — a parking slot allotment (billing is via a charge head; this is the register).
export interface HousingParking {
  id: string;
  slotNo: string;
  flatId?: string;
  flatNo?: string;
  memberId?: string;
  vehicleType?: 'car' | 'two_wheeler' | 'other';
  vehicleNo?: string;
  monthlyCharge?: number;     // informational
  status: 'allotted' | 'vacant';
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — an insurance policy register entry (operational; expiry tracking).
export interface HousingInsurance {
  id: string;
  policyNo: string;
  insurer?: string;
  coverageType?: string;      // building / fire / asset / liability / other
  sumInsured?: number;
  premium?: number;
  startDate?: string;
  expiryDate?: string;
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — an AMC / vendor maintenance contract (lift, pump, security…) with renewal tracking.
export interface HousingAmc {
  id: string;
  contractNo: string;
  vendor?: string;
  equipment?: string;         // lift / pump / generator / cctv / fire / housekeeping / other
  amount?: number;
  startDate?: string;
  expiryDate?: string;
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — a legal / statutory document (NOC, occupancy certificate, legal notice…) register entry.
export interface HousingDocument {
  id: string;
  docType?: string;        // noc / occupancy_cert / completion_cert / legal_notice / agreement / other
  title: string;
  reference?: string;      // document / reference number
  authority?: string;      // issuing authority / counterparty
  date?: string;
  expiryDate?: string;
  status?: 'valid' | 'pending' | 'expired';
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Housing — a flat ownership transfer (reassigns the owner; may post transfer fee + premium).
export interface HousingTransfer {
  id: string;
  flatId: string;
  flatNo?: string;
  fromMemberId?: string;
  toMemberId: string;
  date: string;
  transferFee?: number;       // → 4201 Transfer Fee (income)
  premium?: number;           // → 1202 Sinking Fund (corpus), per common bye-law practice
  voucherId?: string;
  transferType?: 'sale' | 'nominee' | 'legal_heir';  // governance record of the transfer basis (R3)
  resolutionNo?: string;      // committee/AGM resolution authorising the transfer (governance trail)
  resolutionDate?: string;
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — a work order / labour contract the society has taken up.
export interface WorkOrder {
  id: string;
  workOrderNo: string;
  clientName: string;          // kept in sync with the linked department's name (display + legacy)
  departmentId?: string;       // links to the Department / Principal-Employer master
  description?: string;
  contractValue: number;
  startDate?: string;
  endDate?: string;
  status: 'open' | 'completed' | 'closed';
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — a muster-roll entry (one per labourer per work order per period).
// Wage is always derived as quantity × rate (daysWorked × dailyWage); the basis only changes
// what the quantity/rate mean (days, piece/units, or hours).
export type WorkBasis = 'daily' | 'piece' | 'hourly';
export interface MusterEntry {
  id: string;
  workOrderId: string;
  period: string;            // "YYYY-MM"
  memberId: string;          // labourer (worker / member)
  daysWorked: number;        // quantity: days (daily) / units (piece) / hours (hourly)
  dailyWage: number;         // rate per the chosen basis
  workBasis?: WorkBasis;     // default 'daily'
  paid?: boolean;            // fully paid (paidAmount >= wage); locks the row
  paidAmount?: number;       // cumulative amount paid (supports partial / instalment payment)
  paymentVoucherId?: string; // links to the most recent wage-payment voucher
  accrued?: boolean;         // wage liability booked (Dr 5202 / Cr 2109); set by accrueWages
  accrualVoucherId?: string; // links to the accrual journal voucher
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — a worker (the society's labour pool). A worker may be a society
// member, a non-member, or an external contract worker. Master data only (no accounting).
export type WorkerType = 'member' | 'non_member' | 'contract';
export type WorkerCategory = 'skilled' | 'semi_skilled' | 'unskilled' | 'operator' | 'helper' | 'supervisor';
export interface Worker {
  id: string;
  workerCode: string;
  name: string;
  workerType: WorkerType;
  memberId?: string;          // linked Member id when workerType === 'member'
  category: WorkerCategory;
  phone?: string;
  defaultDailyWage?: number;  // default rate; can be overridden per muster entry
  idProofType?: 'aadhaar' | 'pan' | 'voter' | 'other';
  idProofNo?: string;
  // Statutory identifiers & payout details (CLRA Form XIII / EPF / ESI / NEFT). All optional.
  uan?: string;               // EPF Universal Account Number (12-digit)
  esiIp?: string;             // ESI Insurance / IP number
  pan?: string;               // PAN (TDS on wages, if applicable)
  aadhaar?: string;           // Aadhaar (stored as entered; displayed masked)
  bankAccountNo?: string;     // for NEFT/bank wage payout
  ifsc?: string;
  dateOfBirth?: string;       // "YYYY-MM-DD"
  gender?: 'male' | 'female' | 'other';
  fatherHusbandName?: string; // CLRA Form XIII column
  joiningDate?: string;       // date of employment ("YYYY-MM-DD")
  permanentAddress?: string;
  status: 'active' | 'inactive';
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — the department / principal employer / client that awards work
// orders. A debtor: the society raises running bills against it (receivable sub-ledger
// auto-created under 3303 Sundry Debtors, reusing the Customer pattern).
export type DepartmentType = 'govt_department' | 'principal_employer' | 'private_client';
export interface Department {
  id: string;
  departmentCode: string;
  name: string;
  departmentType: DepartmentType;
  accountId: string;          // auto-created receivable sub-ledger (parent 3303)
  contactPerson?: string;
  phone?: string;
  address?: string;
  gstin?: string;
  tdsApplicable?: boolean;    // govt/principal employers deduct TDS on our bills (used in billing)
  openingBalance?: number;
  status: 'active' | 'inactive';
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — a bill raised on a department/employer for work done (income side).
// At creation: Dr department receivable / Cr 4203 Labour Charges (income), tagged workOrderId.
// Collection reduces the receivable (partial allowed).
// Labour cooperative — an advance paid to a worker (asset 3304), recovered over time.
export interface WorkerAdvance {
  id: string;
  advanceNo: string;
  workerId: string;
  date: string;
  amount: number;            // advance given
  recovered: number;         // cumulative recovered
  status: 'open' | 'cleared';
  mode: 'cash' | 'bank';
  voucherId?: string;        // the advance-payment voucher
  narration?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// Labour cooperative — a monthly EPF/ESI processing run (computed from that month's muster wages).
export interface PfEsiRun {
  id: string;
  period: string;            // "YYYY-MM"
  grossWages: number;        // total muster wages for the month (basis)
  epfEmployee: number;
  epfEmployer: number;        // employer EPF 12% (EPF 3.67% + EPS 8.33%)
  epfAdminEdli?: number;      // employer EDLI 0.5% + admin 0.5% (the extra 1%)
  esiEmployee: number;
  esiEmployer: number;
  status: 'posted' | 'deposited';
  voucherId?: string;        // the liability-posting voucher
  depositVoucherId?: string; // the deposit (challan) voucher
  createdAt: string;
  isDeleted?: boolean;
}

export type DeptBillType = 'running' | 'final';
export interface DepartmentBill {
  id: string;
  billNo: string;
  departmentId: string;
  workOrderId?: string;       // dimension — enables per-work-order income/profit
  billType: DeptBillType;
  date: string;
  amount: number;             // gross billed = income recognised
  paidAmount: number;         // collected so far
  status: 'unpaid' | 'partial' | 'paid';
  voucherId?: string;         // the bill (income-recognition) voucher
  narration?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// ── Transport operations (transport society / CM-PACS transport activity) ──────────────────
// A vehicle the society owns; trips and vehicle expenses are documents that each post ONE voucher
// (refType 'transport.trip' / 'transport.expense', refId = document id). That document IS the
// vehicle tag — no voucher column carries it (src/lib/transport/vehicleProfit.ts).
export type VehicleType = 'truck' | 'tractor' | 'tanker' | 'pickup' | 'bus' | 'other';
export interface TransportVehicle {
  id: string;
  regNo: string;               // registration number, e.g. HR-12-AB-1234
  vehicleType: VehicleType;
  capacity?: string;           // free text: "10 टन", "42 सीट"
  assetId?: string;            // optional link to the Asset Register row (category 'Vehicle')
  insuranceExpiry?: string;    // YYYY-MM-DD
  permitExpiry?: string;
  fitnessExpiry?: string;
  pucExpiry?: string;
  status: 'active' | 'inactive';
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

export interface TransportTrip {
  id: string;
  tripNo: string;              // TRP/0001
  date: string;
  vehicleId: string;
  customerId: string;          // Customer master — receivable sub-ledger = customer.accountId
  fromPlace: string;
  toPlace: string;
  freight: number;             // → 4501 Freight Income
  loading?: number;            // → 4503 Loading / Unloading Charges
  detention?: number;          // → 4504 Detention / Waiting Charges
  amount: number;              // freight + loading + detention = the customer's receivable
  paidAmount: number;
  status: 'unpaid' | 'partial' | 'paid';
  voucherId?: string;          // the trip (income-recognition) voucher
  collectionVoucherIds?: string[]; // its receipt vouchers — owned by the trip (cancelled only through it)
  narration?: string;
  isDeleted?: boolean;
  createdAt: string;
}

export interface VehicleExpense {
  id: string;
  expenseNo: string;           // VEX/0001
  date: string;
  vehicleId: string;
  accountId: string;           // expense head (5701 Diesel … 5708)
  amount: number;
  mode: 'cash' | 'bank';
  bankAccountId?: string;
  voucherId?: string;
  narration?: string;
  isDeleted?: boolean;
  createdAt: string;
}

export type LoanType = 'short-term' | 'medium-term' | 'long-term';
export type LoanStatus = 'active' | 'cleared' | 'overdue';

/** A person standing surety (guarantor) for a loan: another member (memberId), or someone outside the society (name). */
export interface LoanSurety {
  memberId?: string;   // members.id when the surety is a member
  name: string;        // the outside surety's name; for a member it may be empty (resolved from the member)
  phone?: string;
  address?: string;
}

export interface Loan {
  id: string;
  loanNo: string;
  memberId: string;
  loanType: LoanType;
  purpose: string;
  amount: number;
  interestRate: number;
  disbursementDate: string;
  dueDate: string;
  repaidAmount: number;
  status: LoanStatus;
  security: string;
  createdAt: string;
  isDeleted?: boolean;   // ECR-02 / RULE-5: soft-delete — retain the loan register row for audit, hide from the app.
  voucherId?: string;    // P0-3 (L3): id of the auto-generated disbursement voucher, so deleteLoan cancels exactly it instead of a fragile narration-substring match.
  sureties?: LoanSurety[];   // late-added jsonb column (migration 169) — saved in step 2, never in the base upsert (RULE 1).
  /** Monthly PRINCIPAL instalment fixed for this loan (interest is charged on top). Unset / 0 = not fixed: the
   *  recovery list then derives equal instalments over the loan's term. Late-added column (migration 170), step 2. */
  monthlyInstallment?: number | null;
}

// ── Deposits (Core for Credit/PACS) — SB / FD / RD / Pigmy / Compulsory ────────
// CD = compulsory (thrift) deposit: a fixed monthly contribution every member makes under the bye-laws, kept in
// its own liability head and paid back only when the account is closed (lib/compulsoryDeposit.ts).
export type DepositType = 'SB' | 'FD' | 'RD' | 'PIGMY' | 'CD';
export type DepositTxnType = 'open' | 'deposit' | 'withdraw' | 'interest' | 'closure';
export type DepositStatus = 'active' | 'closed' | 'matured';

// A member deposit account (a liability the society owes the member). The FD/RD/Pigmy
// fields are nullable so later product slices reuse this shape without a schema change.
export interface DepositAccount {
  id: string;
  accountNo: string;
  memberId: string;
  depositType: DepositType;
  openDate: string;
  balance: number;
  interestRate?: number;       // p.a. — used from the interest slice onward
  maturityDate?: string;       // FD/RD
  installmentAmount?: number;  // RD/Pigmy
  agent?: string;              // Pigmy — the daily-collection agent
  status: DepositStatus;
  createdAt: string;
}

// ECR-13: a compliance calendar item marked as filed/done.
export interface ComplianceFiling {
  id: string;
  itemId: string;      // the compliance item id (e.g. "tds-2024-04", "24q-q1-2024")
  filedAt: string;     // ISO date
  filedBy?: string;
  note?: string;
}

export interface DepositTransaction {
  id: string;
  depositAccountId: string;
  date: string;
  txnType: DepositTxnType;
  amount: number;
  mode: 'cash' | 'bank';
  voucherId?: string;
  balanceAfter: number;
  createdAt: string;
}

// ── Dairy / Milk society — daily collection register + member payout ──────────
export type MilkShift = 'morning' | 'evening';
export type MilkQualityDecision = 'accepted' | 'accepted_cut' | 'rejected';
export interface MilkEntry {
  id: string;
  date: string;          // YYYY-MM-DD
  shift: MilkShift;
  memberId: string;      // → Member.id
  memberName: string;    // denormalised for the payout sheet
  qty: number;           // litres
  fat: number;           // fat %
  snf: number;           // SNF %
  rate: number;          // ₹ per litre (from the rate chart or entered; no union rate hardcoded)
  amount: number;        // qty × rate
  createdAt: string;
  // ── D2 (additive; existing rows leave these null) ──
  centreId?: string;         // → collection centre (D2b master)
  clr?: number;              // Corrected Lactometer Reading (informational)
  water?: number;            // added-water % (informational)
  qualityDecision?: MilkQualityDecision;
  rateChartId?: string;      // the DairyRateChart used to price this entry (audit)
  source?: 'manual' | 'amcs' | 'analyzer';  // how the reading was captured (future AMCS/analyzer)
}

/**
 * Dairy milk pricing — a Fat + SNF two-axis rate chart (Anand / union pattern).
 * Effective-dated & immutable-by-convention: a rate revision is a NEW chart with a later
 * effectiveFrom, so historical cycles re-price against the chart that was in force. The
 * pricing engine (src/lib/dairy/pricing.ts) resolves rate = matrix[fatBand][snfBand].
 */
export interface DairyRateBand {
  min: number;           // inclusive lower bound
  max: number;           // exclusive upper bound
}
export interface DairyRateChart {
  id: string;
  name: string;
  basis: 'fat_snf';      // D1 supports the two-axis Fat+SNF table; other bases are additive later
  effectiveFrom: string; // YYYY-MM-DD — the chart applies to collections on/after this date
  season?: string;       // optional label (e.g. 'flush' / 'lean')
  fatBands: DairyRateBand[];   // rows — fat % bands
  snfBands: DairyRateBand[];   // cols — SNF % bands
  matrix: number[][];    // matrix[fatIndex][snfIndex] = ₹ per litre
  isDeleted?: boolean;
  createdAt: string;
}

/**
 * Dairy farmer settlement (D3) — the per-member, per-cycle payout document and SSOT for the
 * amounts (procurement-settlement PATTERN, but a periodic aggregation of milk entries, not a
 * 1:1 lot anchor). gross = the member's accepted milk value in [from,to]; deductions are
 * recoveries (feed / medicine / advance / loan); netPayable = gross − Σ deductions. On approval
 * ONE compound voucher posts the accrual + recoveries (Dr milk cost 5108 / Cr payable 2102 net /
 * Cr each recovery account); payments (Dr 2102 / Cr bank|cash) advance amountPaid.
 */
export interface DairyDeductionLine {
  id: string;
  type: string;          // label — 'Feed' | 'Medicine' | 'Advance' | 'Loan' | …
  accountId: string;     // Cr destination (e.g. 3304 Advance, a recovery-income account)
  amount: number;
  remarks?: string;
}
export interface DairySettlement {
  id: string;
  settlementNo?: string; // assigned at approval
  memberId: string;
  memberName: string;    // snapshot for display
  from: string;          // cycle start (YYYY-MM-DD)
  to: string;            // cycle end
  gross: number;         // Σ member accepted milk amount in the cycle (snapshot, locked at approval)
  deductionLines: DairyDeductionLine[];
  netPayable: number;    // gross − Σ deductions (locked at approval)
  amountPaid: number;    // advances as payments post (only mutable field post-approval)
  status: 'draft' | 'approved';
  voucherId?: string;    // the compound accrual+recovery voucher posted at approval
  approvedAt?: string;
  approvedBy?: string;
  isDeleted?: boolean;
  createdAt: string;
}

/**
 * Dairy milk dispatch to the Union (D4) — the revenue counterpart of collection. Recording a
 * dispatch posts the sale: Dr Union Receivable (3303) / Cr Milk Sales — Bulk/Union (4106).
 * Union payments received reduce the receivable (Dr bank / Cr 3303); amountReceived advances.
 */
export interface DairyDispatch {
  id: string;
  date: string;
  shift?: MilkShift;
  unionName: string;
  qty: number;           // litres dispatched
  fat?: number;
  snf?: number;
  rate: number;          // ₹ per litre (union rate)
  amount: number;        // qty × rate — sale value
  shortage?: number;     // litres short at union acknowledgement (informational)
  vehicleNo?: string;
  remarks?: string;
  voucherId?: string;    // the Dr 3303 / Cr 4106 sale voucher
  amountReceived: number; // union payments received against this dispatch
  isDeleted?: boolean;
  createdAt: string;
}

/**
 * Dairy input issue (D4b) — feed / medicine / AI issued to a member on credit. Recorded via the
 * ledger (Dr Member Input Receivable 3305 / Cr the income account, e.g. 4103 Cattle Feed Sales),
 * so it is a real sale, not a side channel (C-E). The member's outstanding input balance is
 * offered as a recovery deduction at farmer settlement (Dr milk payable / Cr 3305). Outstanding is
 * DERIVED (Σ issues − Σ input-recovery deductions), never mutated on the issue row.
 */
export type DairyInputType = 'feed' | 'medicine' | 'ai' | 'other';
export interface DairyInputIssue {
  id: string;
  date: string;
  memberId: string;
  memberName: string;
  inputType: DairyInputType;
  itemName?: string;
  qty?: number;
  amount: number;            // sale value on credit
  incomeAccountId: string;   // Cr — e.g. 4103 Cattle Feed Sales
  voucherId?: string;        // the Dr 3305 / Cr income voucher
  remarks?: string;
  isDeleted?: boolean;
  createdAt: string;
}

/**
 * Dairy year-end distribution (D6) — patronage BONUS (milk-supply-proportional) or DIVIDEND
 * (share-capital-proportional). Governance-gated: a resolution reference is MANDATORY at approval.
 * Approval posts one appropriation voucher (Dr distribution equity / Cr payable, total); payments
 * (Dr payable / Cr bank|cash) advance amountPaid. Per-member `lines` are the SSOT breakdown.
 */
export type DairyDistributionKind = 'bonus' | 'dividend';
export type DairyBonusBasis = 'per_litre' | 'per_value';
export interface DairyDistributionLine {
  memberId: string;
  memberName: string;
  base: number;    // litres / milk-value / share-capital the amount was computed on
  amount: number;
}
export interface DairyDistribution {
  id: string;
  kind: DairyDistributionKind;
  from?: string;         // bonus milk period start
  to?: string;           // bonus milk period end
  fyLabel?: string;      // dividend financial-year label (display)
  basis?: DairyBonusBasis; // bonus only: per_litre | per_value
  rate: number;          // ₹/litre, or fraction of value, or dividend % of share capital
  resolutionNo: string;  // GOVERNANCE — mandatory at approval
  resolutionDate?: string;
  lines: DairyDistributionLine[];
  total: number;
  status: 'draft' | 'approved';
  amountPaid: number;
  voucherId?: string;
  approvedAt?: string;
  approvedBy?: string;
  isDeleted?: boolean;
  createdAt: string;
}

export type AssetCategory = 'Land' | 'Building' | 'Furniture' | 'Equipment' | 'Vehicle' | 'Computer' | 'Other';
export type AssetStatus = 'active' | 'disposed';


export interface Asset {
  id: string;
  assetNo: string;
  name: string;
  category: AssetCategory;
  purchaseDate: string;
  cost: number;
  depreciationRate: number;
  depreciationMethod?: 'SLM' | 'WDV';
  depreciationPostedFY?: string[]; // FYs where journal entry has been posted
  usefulLife?: number;             // years (ICAI AS-6)
  residualValue?: number;          // scrap value (₹) — depreciable amount = cost - residualValue
  disposalDate?: string;           // ISO date when disposed/sold
  saleProceeds?: number;           // amount received on disposal (₹)
  acquisitionVoucherId?: string;   // ECR-15: capitalization voucher (Dr Fixed-Asset / Cr Cash-Bank) when purchased
  voucherIds?: string[];           // P0-3 (L3): ids of this asset's depreciation + disposal vouchers, so deleteAsset cancels exactly them instead of a fragile narration-substring match.
  location: string;
  description: string;
  status: AssetStatus;

  isDeleted?: boolean;              // P0 #2 soft-delete: archived asset (retained in DB, hidden from app)
}

export type AccountSubtype =
  | 'share_capital' | 'reserve' | 'surplus'
  | 'fixed_asset' | 'accumulated_dep' | 'investment' | 'current_asset' | 'inventory' | 'cash_bank'
  | 'long_term_loan' | 'current_liability' | 'statutory_liability' | 'deposit'
  | 'closing_stock'
  | 'trading_income' | 'commission_income' | 'scheme_income' | 'other_income'
  | 'milk_sales'          // dairy — bulk/union milk sales (kept distinct from the generic 4101 sales fallback)
  | 'direct_expense' | 'employee_expense' | 'admin_expense' | 'operational_expense' | 'depreciation_expense' | 'statutory_expense'
  | 'milk_procurement'    // dairy — farmer milk cost (kept distinct from the generic 5101 purchases fallback)
  | 'member_receivable'   // consumer — member store-credit receivable control (not 3306, which is Rent Receivable)
  | 'patronage_distribution' // consumer — year-end patronage rebate appropriation (equity)
  | 'rebate_payable'      // consumer — member patronage rebate payable (liability)
  | 'dividend_distribution' // consumer — dividend on share capital appropriation (equity)
  | 'dividend_payable'    // consumer — member dividend payable (liability)
  | 'sales_return'        // consumer — Sales Return / Returns Inward (contra-income, debit)
  | 'discount_received'   // cash discount received on a purchase bill (other income, 4499)
  | 'round_off'           // invoice round-off (indirect expense 5499; balance may sit on either side)
  | 'suspense';

export interface LedgerAccount {
  id: string;
  name: string;
  nameHi: string;
  type: AccountType;
  subtype?: AccountSubtype;
  openingBalance: number;
  openingBalanceType: 'debit' | 'credit';
  isSystem?: boolean;
  parentId?: string;   // parent account code for hierarchy (e.g. '1100' → parent of '1101')
  isGroup?: boolean;   // true = group/header account, cannot be used in vouchers directly
  code?: string;       // readable code for accounts whose id is a UUID (migration 109) — display/search only, never a key
}

// ── Recoverables (HAFED Proforma 2 — Recoverable Position) ─────────────────
// Each row = one recoverable case (party-specific outstanding) tracked across FYs.
// P2 aggregates: opening + additions − recoveries = closing balance,
// then splits the closing balance by legalStage for Section D.
export type RecoverableCategory =
  | 'fertPesticide'  // 1. Fertilizer & Pesticide Outstanding
  | 'advance'         // 2. Advances
  | 'embezzlement'    // 3. Embezzlements (If Any)
  | 'other';          // 4. Others

export type RecoverableLegalStage =
  | 'none'          // not escalated
  | 'police'        // Cases with police
  | 'arbitration'   // Cases in arbitration
  | 'execution'     // Cases under execution
  | 'award'         // Award taken but not sent to execution
  | 'confirmed'     // Others — Confirmed
  | 'unconfirmed';  // Others — Un-confirmed

export interface Recoverable {
  id: string;
  partyName: string;
  category: RecoverableCategory;
  legalStage: RecoverableLegalStage;
  openingBalance: number;   // amount outstanding as at fyStartDate
  additions: number;        // added during the FY
  recoveries: number;       // recovered during the FY
  fyStartDate: string;      // ISO yyyy-mm-dd (e.g. 2025-04-01) — which FY this row is for
  narration?: string;
  createdAt: string;
  isDeleted?: boolean;
  societyId?: string;
}

// ── Kachi Aarat (HAFED Proforma 8) ─────────────────────────────────────────
// Each row = a transaction or yearly summary where society acted as
// Kachi Aarat (commission agent) for a farmer in the mandi.
// P8 sums businessValue + damiEarned per FY.
// P9 needs dami split by crop (Mustard Seed, Gram, Barley).
export type KachiAaratCrop =
  | 'mustardSeed'  // M/Seed
  | 'gram'         // Gram
  | 'barley'       // Barley
  | 'wheat'
  | 'paddy'
  | 'other';

export interface KachiAaratEntry {
  id: string;
  date: string;              // ISO yyyy-mm-dd
  fyStartDate: string;       // which FY this row is for (e.g. 2024-04-01)
  crop: KachiAaratCrop;
  partyName?: string;        // farmer name (optional)
  businessValue: number;     // total ₹ value of business done
  damiEarned: number;        // ₹ commission earned (before farmer rebate)
  narration?: string;
  createdAt: string;
  isDeleted?: boolean;
  societyId?: string;
}

// ── P7 Entry (HAFED Proforma 7) ────────────────────────────────────────────
// Single row per FY capturing:
//   1. Godown rent paid (count + capacity + amount)
//   2. Transportation (truck count + charges paid)
//   3. Consumer products sold (Sugar/Cattle Feed/Mustard Cake  +  Rice/Oil)
export interface P7Entry {
  id: string;
  fyStartDate: string;          // yyyy-mm-dd — identifies the FY (e.g. 2024-04-01)
  // 1. Rented Godowns
  rentedGodownCount: number;
  rentedCapacityMT: number;
  godownRentPaid: number;
  // 2. Transportation
  truckCount: number;           // number of trucks operated by society
  transportChargesPaid: number; // total during FY
  // 3. Consumer products sold
  sugarCattleFeedSales: number; // Sugar / Cattle Feed / Mustard Cake value
  consumerProductSales: number; // Rice / Mustard Oil / Refined Oil value
  narration?: string;
  createdAt: string;
  societyId?: string;
}

// Separate row in voucher_entries table — one row per Dr/Cr leg
export interface VoucherEntry {
  id: string;
  voucherId: string;
  accountId: string;
  dr: number;   // debit amount (0 if credit side)
  cr: number;   // credit amount (0 if debit side)
  narration?: string;
  societyId?: string;
  // Optional accounting dimension, denormalized from the parent voucher (additive).
  workOrderId?: string;
  costCentreId?: string;
}

export type SocietyType = 'marketing_processing' | 'pacs' | 'consumer' | 'labour' | 'dairy' | 'housing' | 'sugar' | 'producer' | 'multistate' | 'multipurpose' | 'transport' | 'credit' | 'thrift_credit' | 'other';

// Board of Directors / Board of Administration
export type BoardType = 'bod' | 'boa';
export type BoardDesignation = 'president' | 'vice_president' | 'secretary' | 'joint_secretary' | 'treasurer' | 'director' | 'administrator' | 'other';

export interface BoardMember {
  id: string;
  memberId: string;
  memberName: string;
  memberIdNo: string;
  designation: BoardDesignation;
  designationLabel: string;
  designationLabelHi: string;
  termFrom: string;
  termTo: string;
  resolutionNo: string;
  isSigningAuthority: boolean;
  status: 'active' | 'resigned' | 'expired';
}

// The late-payment charge on a credit bill (विलंब शुल्क, lib/lateFee).
export type LateFeeType = 'none' | 'percent' | 'flat' | 'perDay' | 'perMonth';
export interface LateFeeRule {
  type: LateFeeType;
  rate: number;         // % a year for 'percent', rupees for the penalty types
  graceDays?: number;   // the charge starts this many days after the due date
}

export interface SignatoryConfig {
  name: string;
  source: 'board' | 'employee';
}

export interface SocietySettings {
  name: string;
  nameHi: string;
  shortName?: string;     // Short name for header display (mobile)
  shortNameHi?: string;  // Short name in Hindi
  registrationNo: string;
  address: string;
  district: string;
  state: string;
  pinCode: string;
  phone: string;
  email: string;
  financialYear: string;
  financialYearStart: string;
  societyType?: SocietyType;
  /** Migration 126: a state preset's name for the society (e.g. 'cm_pacs' = Haryana CM-PACS) — never a legal type; see lib/societyPresets. */
  societyVariant?: 'cm_pacs' | null;
  /** Stage C (migration 125): limited / unlimited liability — from the registration certificate or registered bye-laws. */
  liabilityType?: 'limited' | 'unlimited';
  liabilityEvidence?: string;
  /** Stage C (migration 125): a producer society under Act s.2(p) — set only when verified against the registration. */
  producerSociety?: boolean;
  producerEvidence?: string;
  previousFinancialYear?: string;
  previousYearBalances?: Record<string, number>; // accountId → amount (positive = debit, negative = credit)
  previousYearIE?: {            // Saved at FY rollover — I&E comparison column
    incomeItems: Array<{ name: string; nameHi: string; amount: number }>;
    expenseItems: Array<{ name: string; nameHi: string; amount: number }>;
    totalIncome: number;
    totalExpenses: number;
    netProfit: number;
  };
  previousYearRP?: {            // Saved at FY rollover — R&P comparison column
    openingCash: number;
    openingBank: number;
    receipts: Array<{ accountName: string; accountNameHi: string; amount: number }>;
    payments: Array<{ accountName: string; accountNameHi: string; amount: number }>;
    closingCash: number;
    closingBank: number;
    totalReceipts: number;
    totalPayments: number;
  };
  reserveFundPct?: number;      // 0-100, default 25 if undefined (Sec 65 Haryana / varies by state)
  maxSharePremiumPercent?: number;  // ECR-16 (MS-11): cap on share-transfer premium as % of face value transferred. Undefined/0 = no premium allowed.
  maintenanceGstEnabled?: boolean; // Housing: charge GST on maintenance (admin decides per CA — ₹7,500/₹20L rule)
  maintenanceGstRate?: number;     // GST rate % on maintenance (default 18)
  gstin?: string;              // GSTIN (15 chars — state code + PAN + entity code + check digit)
  tan?: string;                // Tax Deduction Account Number (10 chars)
  entityPan?: string;          // Society PAN (10 chars)
  aato?: number;               // Aggregate Annual Turnover of the PRECEDING FY (₹). Drives the
                               // HSN digit requirement: > ₹5 cr ⇒ 6-digit HSN, else 4-digit.
                               // Entered by the society (from its GST return), not derived.
  // Bank account — printed on sale invoices / bills so customers can pay directly.
  // All optional; the invoice only shows the block when an account number is present.
  bankName?: string;           // Bank name (e.g. "Punjab National Bank")
  bankAccountNo?: string;      // Account number
  bankIfsc?: string;           // IFSC code (11 chars)
  bankBranch?: string;         // Branch name / address
  upiId?: string;              // UPI VPA (e.g. "society@okhdfcbank") — printed as a Scan-to-Pay QR on invoices
  fyLocked?: boolean;          // true = FY is audit-locked; no new vouchers or edits allowed
  fyLockedAt?: string;         // ISO date when lock was applied
  fyLockedBy?: string;         // Name of user who locked the FY
  periodLockDate?: string;     // ECR-07: ISO date (YYYY-MM-DD); vouchers dated ON/BEFORE this are in a locked period (back-dating prevention). Undefined/empty = no period lock.
  periodLockBy?: string;       // Name of user who set the period lock
  activitiesCutoverEnabled?: boolean;  // T-12 (ADR-0003): per-tenant Activities-layer cutover. true = resolve capabilities from declared activities (within entitlement), gated by hasCutoverParity so it can never hide a module. Undefined/false = type-template behaviour (default). Flipped per tenant AFTER an empty-diff backfill.
  ledgerReadsEnabled?: boolean;        // T-09 (ADR-0001): per-tenant ledger read cut. true = serve financial reads (getTrialBalance) from the event journal, but ONLY when ledgerParity holds at runtime (else fall back to the voucher-state compute) — so a flip can never break a report. Undefined/false = voucher-state (default). Flipped per tenant AFTER the journal is loaded + parity ✓.
  fyCloseAuthorityRequired?: boolean;  // T-23 (UCAS CM-2 / CL-7): per-tenant. true = locking the FY is a FINALIZATION that needs a recorded board resolution (validated by authorizeFinalization: correct kind, reference, date, authorizer, and SoD — the authorizer must not be the admin locking). Undefined/false = today's behaviour, the FY locks without a recorded authority (default). Flipped per tenant.
  fyCloseAuthority?: string;           // T-23: the governance act that authorized the FY close, stamped at lock time (e.g. "board_resolution BR/2025-26/12 (2026-04-15) — Board of Directors"). The audit link from the locked year to the resolution that closed it.
  statutoryAppropriation?: boolean;    // T-20 (UCAS CM-1): per-tenant statutory appropriation posting. true = the society may post its year-end net-surplus appropriation through the canonical engine (effective-dated UCAS rates, exact paise, one balanced voucher via the ledger). Undefined/false = the legacy ad-hoc ReserveFund/ProfitDistribution float path only (default). Flipped per tenant; the legacy path is retired after soak.
  fyUnlockRequestedBy?: string;  // ECR-07 dual-control: email of the admin who requested FY unlock (needs a different admin to approve)
  fyUnlockRequestedAt?: string;  // ISO date of the unlock request
  notificationChannels?: { email?: boolean; sms?: boolean; whatsapp?: boolean };  // ECR-13: which external alert channels the society has switched on (in-app is always on; actual sending needs a wired provider)
  approvalRequired?: boolean;  // opt-in maker-checker: when true, PENDING vouchers are held out of the ledger/reports until approved (REJECTED are always excluded). Default (undefined/false) = no gating — behaviour unchanged.
  approvalThresholdAmount?: number;  // ECR-11: manual vouchers with amount ≥ this need approval (matrix). Undefined/0 = no threshold rule.
  approvalVoucherTypes?: VoucherType[];  // ECR-11: voucher types that ALWAYS need approval regardless of amount (e.g. journal/contra). Undefined/[] = no type rule.
  /** Whether a member may withdraw from a compulsory (thrift) deposit while the account is open. Off (unset /
   *  false) = no withdrawal, the balance is paid back only when the account is closed. The society decides per its
   *  bye-laws; nothing statutory is assumed. Late-added column (migration 171). */
  compulsoryDepositWithdrawal?: boolean;
  interestDayCount?: '365' | 'actual' | '360';  // NABARD RFP §16.1.2: year basis for interest (loans, KCC, SB). Undefined = '365' (unchanged behaviour).
  /** Migration 136 (Marketing D1): post each MSP lot through 5116 Govt Procurement Purchase (Dr 5116 / Cr 2105 + Dr agency / Cr 5116). */
  procurementVia5116?: boolean;
  storageLossNormPct?: number;  // ECR-20: permitted godown storage-loss (driage/shrinkage) % — items above this are flagged. Undefined/0 = no norm.
  lateFeeRules?: { sales?: LateFeeRule | null; purchases?: LateFeeRule | null }; // off until the admin sets one (lib/lateFee)
  // Board & Signing Authority
  boardType?: BoardType;       // 'bod' (elected) or 'boa' (appointed by Registrar)
  boardMembers?: BoardMember[];
  signatories?: {
    accountant?: SignatoryConfig;
    secretary?: SignatoryConfig;
    president?: SignatoryConfig;
    // Whose signature lines reports carry — the admin's choice. Unset = all three, [] = none (lib/reportSignatures).
    reportRoles?: ('accountant' | 'secretary' | 'president')[];
  };
  // Audit Certificate details per FY ("2026-27" → details) so a certificate can be reopened and
  // reprinted. jsonb column "auditCertificates" (migration 108); the settings upsert trims it
  // (mild warning, base row safe) on a DB that has not run the migration yet.
  auditCertificates?: Record<string, AuditCertificateDetails>;
}

export interface AuditCertificateDetails {
  auditDate?: string;        // YYYY-MM-DD
  auditFrom?: string;
  auditTo?: string;
  auditorName?: string;
  auditorRegNo?: string;
  auditorAddress?: string;
  observations?: string;
  classification?: string;   // 'A' | 'B' | 'C' | 'D'
  cashBookBalance?: string;  // manual override as typed
  bankBookBalance?: string;
  savedAt?: string;          // ISO
  savedBy?: string;
}

export interface VoucherCounters {
  receipt: number;
  payment: number;
  journal: number;
}

export interface AccountBalance {
  account: LedgerAccount;
  openingDebit: number;
  openingCredit: number;
  transactionDebit: number;
  transactionCredit: number;
  totalDebit: number;
  totalCredit: number;
  netBalance: number;
  /** The legs were posted to an account flagged as a GROUP (should never happen — a ledger was
      flipped to group after entries). The row carries the real account (as a ledger) so reports
      classify it by its true type; the UI shows a warning so the chart gets fixed. */
  postedToGroup?: boolean;
}

export interface CashBookEntry {
  id: string;
  date: string;
  voucherNo: string;
  particulars: string;
  type: 'receipt' | 'payment';
  amount: number;
  runningBalance: number;
}

export interface BankBookEntry {
  id: string;
  date: string;
  voucherNo: string;
  particulars: string;
  type: 'deposit' | 'withdrawal';
  amount: number;
  runningBalance: number;
}

export interface ReceiptsPaymentsItem {
  accountId: string;
  accountName: string;
  accountNameHi?: string;
  amount: number;
  // Audit C-12: every R&P line is classified Capital vs Revenue.
  nature: 'capital' | 'revenue';
  // Audit C-11: GL-head ledger type (asset / liability / income / expense / equity).
  glType?: string;
}

export interface ReceiptsPaymentsData {
  openingCash: number;
  openingBank: number;
  receipts: ReceiptsPaymentsItem[];
  payments: ReceiptsPaymentsItem[];
  closingCash: number;
  closingBank: number;
}

// ── Inventory ────────────────────────────────────────────────────────────────
export interface StockItem {
  id: string;
  itemCode: string;
  name: string;
  nameHi: string;
  unit: string;
  openingStock: number;
  currentStock: number;
  purchaseRate: number;
  saleRate: number;
  isActive: boolean;
  // Tax classification
  hsnCode?: string;       // HSN code for goods
  sacCode?: string;       // SAC code for services
  gstRate?: number;       // default GST rate % (e.g. 5, 12, 18)
  valuationMethod?: 'fifo' | 'weighted_avg'; // inventory valuation
  barcodeValue?: string;  // EAN-13 / QR / Code128 barcode
  stockGroup?: string;    // category group (e.g., "Consumer Products", "Fertilizer A/c", "Animal Feed")
  // Per-item ledger account routing — controls which income/expense account the sale or
  // purchase posts to. If unset, falls back to '4101' (Sales) / '5101' (Purchases). This
  // lets multi-product societies see separate Sales/Purchase lines in Trial Balance,
  // Trading A/c and I&E for each category (Fertilizer, Sugar, Consumer Goods, etc.).
  salesAccountId?: string;     // credit account on sale (under parent 4100 ideally)
  purchaseAccountId?: string;  // debit account on purchase (under parent 5100 ideally)

  // ── HAFED Proforma 4 (Patronage Rebate) classification ──
  // Tag a stock item so its qty is summed for the right P4 column.
  p4Category?: P4StockCategory;
}

// Stock categories for HAFED Proforma 4 (Patronage Rebate)
export type P4StockCategory =
  | 'dap'            // DAP sold
  | 'urea'           // Urea sold
  | 'wheatProc'      // Wheat procured
  | 'barleyProc'     // Barley procured
  | 'gramProc'       // Gram procured
  | 'paddyProc'      // Paddy procured (bonus — commonly needed)
  | 'mustardProc'    // Mustard procured
  | 'sunflowerProc'  // Sunflower procured
  | 'otherFert'      // Other fertilizer sold (not DAP/Urea)
  | 'otherProc';     // Other procurement

// ── Budget ─────────────────────────────────────────────────────────────────────
export interface BudgetHead {
  accountId: string;
  accountName: string;
  budgetAmount: number;
}

export interface Budget {
  id: string;
  financialYear: string;
  heads: BudgetHead[];
  approvedBy?: string;
  approvedAt?: string;
  remarks?: string;
  createdAt: string;
  createdBy: string;
}

// ── KCC Crop Loan ──────────────────────────────────────────────────────────────
export type CropSeasonType = 'kharif' | 'rabi' | 'zaid';
export type KccLoanStatus = 'active' | 'repaid' | 'overdue';

export interface KccLoan {
  id: string;
  loanNo: string;
  memberId: string;
  memberName: string;
  cropName: string;
  cropSeason: CropSeasonType;
  landAreaHectares: number;
  sanctionedAmount: number;
  drawnAmount: number;
  repaidAmount: number;
  outstandingAmount: number;
  interestRate: number;
  disbursementDate: string;
  dueDate: string;
  status: KccLoanStatus;
  voucherId?: string;
  narration: string;
  createdAt: string;
  createdBy: string;
}

export type StockMovementType = 'purchase' | 'sale' | 'adjustment';

export interface StockMovement {
  id: string;
  date: string;
  itemId: string;
  type: StockMovementType;
  qty: number;
  rate: number;
  amount: number;
  referenceNo: string;
  narration: string;
  batchNo?: string;     // Consumer C8 — batch/lot the movement relates to (esp. expiry/damage write-offs)
  expiryDate?: string;  // Consumer C8 — expiry date of the written-off/received batch
  godownId?: string;    // ECR-17 Phase 3: the godown this movement happened in (unset = default/unassigned)
  reason?: StockAdjustmentReason;   // migration 203 — why a manual adjustment moved stock (HAFED 9.19/10.20)
  responsiblePerson?: string;       // migration 203 — whom a recoverable shortage is booked to
  createdAt: string;
}

// Migration 203: why a manual stock adjustment happened. Only 'shortageRecoverable' posts a voucher
// (Dr the person's "shortage recoverable" ledger / Cr "Sales by Shortage"); a 'shortageReversal' undoes one.
export type StockAdjustmentReason = 'normalLoss' | 'damage' | 'shortageRecoverable' | 'shortageReversal' | 'excess' | 'other';

// Migration 207: one bill / document file kept with a voucher (private bucket 'voucher-docs'). Removing it is a soft
// delete — the row and the file stay for the audit trail.
export interface VoucherAttachment {
  id: string;
  voucherId: string;
  path: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  uploadedBy?: string;
  uploadedAt: string;
  isDeleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
}

// Migration 204: one physical count of one godown (HAFED Accounts Manual 10.20, Annexure XV/1). The book figures are
// frozen as they stood when the count was saved; each difference became an ordinary stock adjustment (and, for a
// recoverable shortage, a voucher) whose reference is kept on the line.
export interface StockVerificationLine {
  itemId: string;
  itemName: string;
  unit: string;
  bookQty: number;
  physicalQty: number;
  diff: number;               // physical − book
  rate: number;               // weighted-average cost when counted
  value: number;              // |diff| × rate, rupees
  reason?: StockAdjustmentReason;
  person?: string;
  posted?: boolean;           // the adjustment for this difference is saved
  referenceNo?: string;       // its voucher no. (recoverable shortage) or the verification no.
}
export interface StockVerification {
  id: string;
  verificationNo: string;
  date: string;
  godownId?: string;
  verifiedBy: string;
  designation?: string;
  status: 'pending' | 'complete' | 'partial';
  lines: StockVerificationLine[];
  certificate?: string;
  remarks?: string;
  createdBy?: string;
  createdAt: string;
}

// ── Godown (ECR-17 Phase 3 — godown-wise stock) ──────────────────────────────
export interface Godown {
  id: string;
  name: string;
  code?: string;
  branchId?: string;    // the branch this godown belongs to
  address?: string;
  capacityMT?: number;
  isActive?: boolean;
  createdAt: string;
}

// ── Sale ─────────────────────────────────────────────────────────────────────
export type PaymentMode = 'cash' | 'bank' | 'credit';

export interface SaleItem {
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;
  rate: number;
  amount: number;
}

export interface Sale {
  id: string;
  saleNo: string;
  date: string;
  customerName: string;
  customerPhone?: string;
  items: SaleItem[];
  totalAmount: number;
  discount: number;
  netAmount: number;       // taxable amount (after discount, before GST)
  // GST fields
  cgstPct: number;
  sgstPct: number;
  igstPct: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;       // cgst + sgst + igst
  grandTotal: number;      // netAmount + taxAmount + roundOff
  roundOff?: number;       // 115 · applied round off (±0.99), posted to 5499; outside the taxable value
  paymentMode: PaymentMode;
  bankAccountId?: string;  // when paymentMode = 'bank', which bank account to credit
  creditDays?: number | null;  // credit bills: the term agreed on this bill
  dueDate?: string | null;     // date + creditDays; no due date = no late charge
  lateFeeRule?: LateFeeRule | null; // the rule frozen on this bill when it was made (lib/lateFee)
  customerId?: string; // linked registered customer
  memberId?: string;   // Consumer C2 — member buyer at the retail counter (member pricing + future patronage)
  receivableAccountId?: string; // Consumer C3 — routing only (not persisted): credit-sale debtor account (member receivable control)
  voucherId?: string;
  gstVoucherIds?: string[]; // auto-created GST output journal IDs
  narration: string;
  createdAt: string;
  createdBy: string;
  branchId?: string;       // ECR-17 Phase 4: branch this sale belongs to (unset = head office)
  isDeleted?: boolean;     // ECR-02 / RULE-5: soft-delete — retain the sale row for audit, hide from the app (mirrors Purchase).
}

// ── Consumer store — multi-tier pricing (C2) ─────────────────────────────────
// Retail price stays on StockItem.saleRate (base, single source of truth). A
// ConsumerPrice row holds only a TIER OVERRIDE, effective-dated (latest
// effectiveFrom ≤ date wins). Schema supports all tiers; C2 UI exposes 'member'.
export type ConsumerPriceTier = 'member' | 'wholesale' | 'promo';

export interface ConsumerPrice {
  id: string;
  itemId: string;
  tier: ConsumerPriceTier;
  price: number;
  effectiveFrom: string;   // ISO date; the price applies on/after this date
  isDeleted?: boolean;
  createdAt: string;
  updatedAt?: string;
}

// ── Consumer store — patronage rebate (C4) ───────────────────────────────────
// Year-end member rebate proportional to the member's PURCHASES (turnover), from net
// surplus, resolution-gated. Mirrors the Dairy distribution aggregate (draft → approved,
// one appropriation voucher Dr patronage-distribution / Cr member-rebate-payable).
export interface PatronageLine {
  memberId: string;
  memberName: string;
  base: number;    // member's purchase value the rebate was computed on
  amount: number;
}
export interface PatronageRun {
  id: string;
  kind?: 'patronage' | 'dividend'; // default 'patronage' (rebate on purchases); 'dividend' = % of share capital
  fyLabel?: string;        // financial-year label (display)
  from: string;            // purchase window start (patronage); dividend uses fyLabel only
  to: string;              // purchase window end
  ratePct: number;         // rebate % of purchase value, or dividend % of share capital
  resolutionNo: string;    // GOVERNANCE — mandatory at approval
  resolutionDate?: string;
  lines: PatronageLine[];
  total: number;
  status: 'draft' | 'approved';
  amountPaid: number;
  voucherId?: string;
  approvedAt?: string;
  approvedBy?: string;
  isDeleted?: boolean;
  createdAt: string;
}

// ── Consumer store — Purchase Order + GRN (approval-driven procurement) ───────
// PO and GRN are non-financial TRACKING documents; the actual inventory + accounting
// posting happens when goods are received (GRN) by creating a Purchase via addPurchase.
export type PurchaseOrderStatus = 'draft' | 'approved' | 'received' | 'cancelled';
export interface PurchaseOrderItem {
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;          // ordered quantity
  receivedQty?: number; // set at goods receipt (GRN); defaults to qty
  rate: number;
  amount: number;
}
export interface PurchaseOrder {
  id: string;
  poNo: string;
  date: string;
  supplierId?: string;
  supplierName: string;
  supplierPhone?: string;
  expectedDate?: string;
  items: PurchaseOrderItem[];
  total: number;
  status: PurchaseOrderStatus;
  approvedBy?: string;
  approvedAt?: string;
  resolutionNo?: string;      // optional committee/board approval reference
  receivedAt?: string;
  purchaseId?: string;        // the Purchase (invoice) created on goods receipt
  purchaseNo?: string;
  notes?: string;
  isDeleted?: boolean;
  createdAt: string;
  // ECR-21 Phase 3 — goods-receipt variance approval (set only when the receipt was
  // posted despite a 3-way match exception, e.g. billed rate beyond tolerance).
  varianceStatus?: 'approved';
  varianceReason?: string;
  varianceApprovedBy?: string;
}

// ── Consumer store — Sales Return / Returns Inward ───────────────────────────
// Reverses a posted sale (fully/partially): goods back in stock, income reduced via a
// dedicated Sales Return contra account, GST output reversed, refund by cash/bank or
// adjusted against the buyer's credit. Linked to the original sale.
export type SalesReturnRefund = 'cash' | 'bank' | 'credit-adjust';
export interface SalesReturnItem {
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;   // quantity returned
  rate: number;
  amount: number;
}
export interface SalesReturn {
  id: string;
  returnNo: string;
  date: string;
  originalSaleId: string;
  saleNo: string;
  customerName: string;
  memberId?: string;
  customerId?: string;
  items: SalesReturnItem[];
  netAmount: number;      // returned taxable value
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;      // GST reversed
  grandTotal: number;     // netAmount + taxAmount
  refundMode: SalesReturnRefund;
  bankAccountId?: string;
  voucherId?: string;
  isDeleted?: boolean;
  createdBy: string;
  createdAt: string;
}

// ── Consumer store — Purchase Return / Returns Outward (Debit Note) ──────────
// Reverses a posted purchase (fully/partially): goods leave stock (back to supplier),
// Purchases A/c reduced per-item (faithful inverse), GST ITC reversed, refund by
// cash/bank or adjusted against the supplier's payable. Linked to the original purchase.
export type PurchaseReturnRefund = 'cash' | 'bank' | 'credit-adjust';
export interface PurchaseReturnItem {
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;   // quantity returned to supplier
  rate: number;
  amount: number;
}
export interface PurchaseReturn {
  id: string;
  returnNo: string;
  date: string;
  originalPurchaseId: string;
  purchaseNo: string;
  supplierName: string;
  supplierId?: string;
  items: PurchaseReturnItem[];
  netAmount: number;      // returned taxable value
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;      // GST ITC reversed
  grandTotal: number;     // netAmount + taxAmount
  refundMode: PurchaseReturnRefund;
  bankAccountId: string | undefined;
  voucherId?: string;
  isDeleted?: boolean;
  createdBy: string;
  createdAt: string;
}

// ── Bank Reconciliation — saved month-end sign-off snapshot (audit trail) ─────
// A completed BRS: book balance + uncleared items → derived vs entered statement
// balance, with who reconciled and when. Kept for audit evidence + reprint.
export interface BankReconciliationRecord {
  id: string;
  bankAccountId: string;
  bankAccountName: string;
  asOfDate: string;
  statementBalance: number;
  bookBalance: number;
  unclearedDepositsTotal: number;
  unclearedPaymentsTotal: number;
  unclearedDepositIds: string[];
  unclearedPaymentIds: string[];
  difference: number;
  isReconciled: boolean;
  reconciledBy: string;
  reconciledAt: string;
  isDeleted?: boolean;
}

// ── Purchase ──────────────────────────────────────────────────────────────────
export interface PurchaseItem {
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;
  rate: number;
  amount: number;
}

export interface Purchase {
  id: string;
  purchaseNo: string;
  date: string;
  supplierName: string;
  supplierPhone?: string;
  items: PurchaseItem[];
  totalAmount: number;
  discount: number;
  netAmount: number;       // taxable amount (after discount, before GST)
  // GST / TDS / TCS fields
  cgstPct: number;
  sgstPct: number;
  igstPct: number;
  tdsPct: number;
  tcsPct?: number;         // seller-collected income tax (e.g. forest depot timber) — ADDS to the bill
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  tdsAmount: number;
  tcsAmount?: number;
  taxAmount: number;       // cgst + sgst + igst
  grandTotal: number;      // netAmount + taxAmount + tcsAmount - tdsAmount - cashDiscount + roundOff
  cashDiscount?: number;   // 115 · cash discount AFTER GST (Cr 4499 Discount Received) — GST / ITC / TDS unchanged
  roundOff?: number;       // 115 · applied round off (±0.99), posted to 5499
  paymentMode: PaymentMode;
  bankAccountId?: string;  // when paymentMode = 'bank', which bank account to credit
  creditDays?: number | null;  // credit bills: the term agreed on this bill
  dueDate?: string | null;     // date + creditDays; no due date = no late charge
  lateFeeRule?: LateFeeRule | null; // the rule frozen on this bill when it was made (lib/lateFee)
  supplierId?: string;     // linked registered supplier
  memberId?: string;       // 202 · bought from this member (members' produce) — read by the member / non-member turnover report
  voucherId?: string;
  taxVoucherIds?: string[]; // auto-created GST/TDS journal voucher IDs
  narration: string;
  createdAt: string;
  createdBy: string;
  isDeleted?: boolean;      // P0 #2 soft-delete: archived purchase (retained in DB, hidden from app)
  rcmApplicable?: boolean;  // ECR-22: inward supply liable to GST under Reverse Charge (recipient pays) — self-assessed GST + matching ITC
  supplierBillNo?: string;  // supplier's own invoice / bill number (their document ref, printed on the paper bill)
  supplierBillDate?: string;// date printed on the supplier's bill (may differ from our entry date)
  branchId?: string;        // ECR-17 Phase 4: branch this purchase belongs to (unset = head office)
}

// ── Supplier ──────────────────────────────────────────────────────────────────
export type SupplierType =
  | 'individual'
  | 'proprietorship'
  | 'partnership'
  | 'llp'
  | 'pvtLtd'
  | 'publicLtd'
  | 'society'
  | 'trust'
  | 'huf'
  | 'government'
  | 'manufacturer'
  | 'distributor'
  | 'wholesaler'
  | 'retailer'
  | 'serviceProvider';

export interface Supplier {
  id: string;
  supplierCode: string;
  // ── Basic (legacy `name` retained for backward compat) ──
  name: string;
  nameHi?: string;
  legalName?: string;
  tradeName?: string;
  mailingName?: string;
  supplierType?: SupplierType;

  // ── Address ──
  address?: string;       // legacy single-line
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  pincode?: string;
  country?: string;

  // ── Contact ──
  phone?: string;         // legacy
  mobile?: string;
  landline?: string;
  email?: string;
  website?: string;
  contactPerson?: string;
  contactDesignation?: string;
  salesRep?: string;      // Supplier-side rep we deal with

  // ── Tax / GST ──
  gstNo?: string;         // legacy alias
  gstin?: string;
  pan?: string;
  registrationType?: GstRegistrationType;
  placeOfSupply?: string;
  tdsApplicable?: boolean;
  tdsSection?: TdsSection;
  tcsApplicable?: boolean;

  // ── Banking ──
  bankName?: string;
  accountNo?: string;
  ifsc?: string;
  branch?: string;
  upiId?: string;
  beneficiaryName?: string; // when A/c name differs from supplier name

  // ── Credit Terms ──
  creditDays?: number;
  lateFeeRule?: LateFeeRule | null; // this party's own rule; unset = the society's; type 'none' = exempt
  creditLimit?: number;
  discountPercent?: number;
  openingBalance?: number;
  openingBalanceType?: 'debit' | 'credit';

  // ── Misc ──
  notes?: string;

  // ── System ──
  accountId: string; // sub-ledger under Sundry Creditors (2101)
  isActive: boolean;
  createdAt: string;
}

// ── Customer ──────────────────────────────────────────────────────────────────
export type CustomerType =
  | 'individual'
  | 'proprietorship'
  | 'partnership'
  | 'llp'
  | 'pvtLtd'
  | 'publicLtd'
  | 'society'
  | 'trust'
  | 'huf'
  | 'government';

export type GstRegistrationType =
  | 'regular'
  | 'composition'
  | 'consumer'        // B2C unregistered consumer
  | 'unregistered'    // unregistered business
  | 'sez'             // Special Economic Zone
  | 'overseas';       // export

export interface Customer {
  id: string;
  customerCode: string;
  // ── Basic (legacy `name` retained for backward compat — used as legalName fallback) ──
  name: string;
  nameHi?: string;
  legalName?: string;     // matches GSTIN if business; defaults to `name`
  tradeName?: string;     // shop / brand name if different from legal
  mailingName?: string;   // name to print on invoices; defaults to legalName
  customerType?: CustomerType;

  // ── Address ──
  address?: string;       // legacy single-line — kept for backward compat
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;         // mandatory for GST (intra/inter-state)
  pincode?: string;
  country?: string;       // default 'India'

  // ── Contact ──
  phone?: string;         // legacy — kept; maps to mobile
  mobile?: string;
  landline?: string;
  email?: string;
  website?: string;
  contactPerson?: string;
  contactDesignation?: string;

  // ── Tax / GST ──
  gstNo?: string;         // legacy alias for gstin — kept
  gstin?: string;         // 15-digit GSTIN
  pan?: string;           // 10-digit PAN (often auto-derived from GSTIN positions 3-12)
  registrationType?: GstRegistrationType;
  placeOfSupply?: string; // state name; auto from GSTIN first 2 digits
  tdsApplicable?: boolean;
  tcsApplicable?: boolean;

  // ── Banking ──
  bankName?: string;
  accountNo?: string;
  ifsc?: string;
  branch?: string;
  upiId?: string;

  // ── Credit Terms ──
  creditDays?: number;
  lateFeeRule?: LateFeeRule | null; // this party's own rule; unset = the society's; type 'none' = exempt
  creditLimit?: number;
  discountPercent?: number;
  openingBalance?: number;        // Dr/Cr handled separately
  openingBalanceType?: 'debit' | 'credit';

  // ── Misc ──
  notes?: string;

  // ── System ──
  accountId: string; // sub-ledger under Sundry Debtors (3303)
  isActive: boolean;
  createdAt: string;
}

// ── Salary ────────────────────────────────────────────────────────────────────
export type EmployeeStatus = 'active' | 'inactive';

export interface Employee {
  id: string;
  empNo: string;
  name: string;
  nameHi: string;
  designation: string;
  joinDate: string;
  basicSalary: number;
  phone: string;
  bankAccount?: string;
  status: EmployeeStatus;

  // ── ECR-14: statutory applicability ──
  pfApplicable?: boolean;              // deduct EPF (default true when undefined)
  esiApplicable?: boolean;             // deduct ESI if gross ≤ threshold (default true)
  uan?: string;                        // EPF Universal Account Number
  esiNo?: string;                      // ESIC insurance number
  pan?: string;                        // deductee PAN (for Form 24Q)
  isDeleted?: boolean;                 // ECR-02 / RULE-5: soft-delete — retain the employee (wage register) row for audit, hide from the app.
}

export interface SalaryRecord {
  id: string;
  slipNo: string;
  employeeId: string;
  month: string;
  basicSalary: number;
  allowances: number;
  deductions: number;         // total employee deductions (kept = pf+esi+pt+tds when statutory used)
  netSalary: number;
  // ECR-14: statutory breakdown (0 when not applicable). deductions still holds the total.
  pfEmployee?: number;
  pfEmployer?: number;
  esiEmployee?: number;
  esiEmployer?: number;
  pt?: number;                // professional tax
  tds?: number;               // TDS u/s 192
  paymentMode: PaymentMode;
  bankAccountId?: string;     // when paymentMode = 'bank', which bank account the salary is paid from
  voucherId?: string;         // payment voucher (Dr Salary Payable / Cr Bank), set when paid
  accrualVoucherId?: string;  // accrual voucher (Dr Salary Expense / Cr Salary Payable), set at processing
  isPaid: boolean;
  paidDate?: string;
  createdAt: string;
}

// ── Linked Delete Guard ────────────────────────────────────────────────────────
export interface EntityLink {
  module: string;        // "Vouchers", "Loans", "Sales" etc.
  count: number;
  labelHi: string;       // "18 वाउचर"
  labelEn: string;       // "18 Vouchers"
  instructionHi: string; // "वाउचर पेज पर पहले इन वाउचर को रद्द करें"
  instructionEn: string;
  blocking: boolean;     // true = must handle before delete
}

// ── TDS Register ────────────────────────────────────────────────────────────
// Used by both the TDS Register page and the Supplier master (TDS section per supplier).
export type TdsSection = '192' | '194A' | '194C' | '194H' | '194I' | '194J' | '194Q' | '195';
export type TdsDeducteeType = 'individual' | 'company' | 'firm' | 'cooperative' | 'other';
export type TdsStatus = 'pending' | 'deposited' | 'filed';
export type TdsQuarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export interface TdsEntry {
  id: string;
  date: string;                   // yyyy-mm-dd
  deducteePan: string;            // 10 chars
  deducteeName: string;
  deducteeType: TdsDeducteeType;
  section: TdsSection;
  natureOfPayment: string;
  grossAmount: number;
  tdsRate: number;
  tdsAmount: number;
  challanId?: string;             // link to TdsChallan
  voucherId?: string;             // link to source voucher
  purchaseId?: string;            // link to source purchase
  quarter: TdsQuarter;
  financialYear: string;
  status: TdsStatus;
  isDeleted?: boolean;
  createdAt: string;
}

// Links a TDS entry (manual OR auto-imported `pur-<id>`) to the challan it was
// deposited under. Persisted separately keyed by the stable entry id, so it works
// for derived auto entries too. Resolved onto entries at render for 26Q accuracy.
export interface TdsChallanLink {
  entryId: string;
  challanId: string;
}

export interface TdsChallan {
  id: string;
  bsrCode: string;                // 7 digit bank BSR code
  challanDate: string;
  challanSerial: string;
  amount: number;
  /** RPT-12 (migration 190): what of `amount` was interest / late fee & other charges — NOT TDS deposited. */
  interestAmount?: number;
  otherAmount?: number;
  bankName: string;
  quarter: TdsQuarter;
  financialYear: string;
  status: 'paid' | 'pending';
  isDeleted?: boolean;
  createdAt: string;
}
