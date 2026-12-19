import { lazy, Suspense, ComponentType, useEffect, useState } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from "react-router-dom";
import { LanguageProvider, useLanguage } from "@/contexts/LanguageContext";
import { isEnPath, stripEn, hasEnglishRoute, routeLanguage } from "@/lib/enRoutes";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
// The data providers, the app layout and the route guard live in ./AppDataShell and are loaded lazily
// (see below) — importing any of them here puts the whole logged-in app in every public page's entry chunk.
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { usePageTracking } from "@/lib/analytics";
import { reloadOnceForStaleChunk } from "@/lib/chunkReload";
import { needsAppData } from "@/lib/appDataPaths";
import { safeNext, NEXT_PARAM } from "@/lib/auth/entryContext";
import { captureReferral } from "@/lib/referral/referralCode";

// Auto-recover from stale-chunk errors after a new deploy. When the app has stayed
// open across a deploy, an old hashed chunk filename can 404 on the CDN and the
// dynamic import() rejects → blank screen until a manual refresh. Here we reload the
// page ONCE (lib/chunkReload: at most one reload per 30 s, so never a loop) to fetch
// the fresh index.html + chunk map, so the user never has to refresh by hand. A later
// deploy (after that window) can recover the same way.
// Early hand-outs used /sadasya/<id>; the portal now lives at /member/<id>.
function SadasyaRedirect() {
  const { societyId = '' } = useParams();
  return <Navigate to={`/member/${encodeURIComponent(societyId)}`} replace />;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same bound React.lazy uses; props differ per page
function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      // L1: one reload per 30 s (timestamp guard, lib/chunkReload) — never a loop.
      if (reloadOnceForStaleChunk()) return new Promise<{ default: T }>(() => {}); // hold the fallback until reload
      throw err; // already retried — let the ErrorBoundary show its reload message
    }
  });
}

// The logged-in app's shell — one lazy chunk, fetched the first time an app path is opened.
const appShell = () => import("./AppDataShell");
const AppDataProviders = lazyWithRetry(appShell);
const ProtectedShell = lazyWithRetry(() => appShell().then((m) => ({ default: m.ProtectedShell })));
const MainLayout = lazyWithRetry(() => appShell().then((m) => ({ default: m.AppLayout })));

// Pages — lazy-loaded so each route ships as its own chunk (keeps the initial
// bundle small; heavy libs like jsPDF/html2canvas/recharts/xlsx load on demand).
const LandingPage = lazyWithRetry(() => import("./pages/LandingPage"));
const ContactUs = lazyWithRetry(() => import("./pages/ContactUs"));
const AboutUs = lazyWithRetry(() => import("./pages/AboutUs"));
const FAQ = lazyWithRetry(() => import("./pages/FAQ"));
const UserGuide = lazyWithRetry(() => import("./pages/UserGuide"));
const GuideHub = lazyWithRetry(() => import("./pages/GuideHub"));
const GuideChapter = lazyWithRetry(() => import("./pages/GuideChapter"));
const HelpHub = lazyWithRetry(() => import("./pages/HelpHub"));
const HelpArticle = lazyWithRetry(() => import("./pages/HelpArticle"));
const CookbookHub = lazyWithRetry(() => import("./pages/CookbookHub"));
const CookbookEntry = lazyWithRetry(() => import("./pages/CookbookEntry"));
const SiteSearch = lazyWithRetry(() => import("./pages/SiteSearch"));
const AskAssistant = lazyWithRetry(() => import("./pages/AskAssistant"));
const GuideQuizPage = lazyWithRetry(() => import("./pages/GuideQuizPage"));
const GuideCertificate = lazyWithRetry(() => import("./pages/GuideCertificate"));
const GuideVerify = lazyWithRetry(() => import("./pages/GuideVerify"));
const Pricing = lazyWithRetry(() => import("./pages/Pricing"));
const SoftwareLanding = lazyWithRetry(() => import("./pages/SoftwareLanding"));
const StateLanding = lazyWithRetry(() => import("./pages/StateLanding"));
const BlogIndex = lazyWithRetry(() => import("./pages/BlogIndex"));
// Member Portal S3 — the member's own login + read-only dashboard (outside staff auth).
const MemberPortal = lazyWithRetry(() => import("./pages/MemberPortal"));
const BlogPost = lazyWithRetry(() => import("./pages/BlogPost"));
const BlogCategory = lazyWithRetry(() => import("./pages/BlogCategory"));
const EditorialPolicy = lazyWithRetry(() => import("./pages/EditorialPolicy"));
const AuthorProfile = lazyWithRetry(() => import("./pages/AuthorProfile"));
const Glossary = lazyWithRetry(() => import("./pages/Glossary"));
const GlossaryTerm = lazyWithRetry(() => import("./pages/GlossaryTerm"));
const CalculatorHub = lazyWithRetry(() => import("./pages/CalculatorHub"));
const DownloadsHub = lazyWithRetry(() => import("./pages/DownloadsHub"));
const CalculatorPage = lazyWithRetry(() => import("./pages/CalculatorPage"));
const FirmHome = lazyWithRetry(() => import("./pages/FirmHome"));
const SocietyInvite = lazyWithRetry(() => import("./pages/SocietyInvite"));
const FirmInvite = lazyWithRetry(() => import("./pages/FirmInvite"));
const Login = lazyWithRetry(() => import("./pages/Login"));
const Dashboard = lazyWithRetry(() => import("./pages/Dashboard"));
const CashBook = lazyWithRetry(() => import("./pages/CashBook"));
const BankBook = lazyWithRetry(() => import("./pages/BankBook"));
const Vouchers = lazyWithRetry(() => import("./pages/Vouchers"));
const Ledger = lazyWithRetry(() => import("./pages/Ledger"));
const Members = lazyWithRetry(() => import("./pages/Members"));
// Member-360 (staff): one member's whole account; gated like /members via routeModule.
const Member360 = lazyWithRetry(() => import("./pages/Member360"));
const MemberApplication = lazyWithRetry(() => import("./pages/MemberApplication"));
const TrialBalance = lazyWithRetry(() => import("./pages/TrialBalance"));
const BillsOutstanding = lazyWithRetry(() => import("./pages/BillsOutstanding"));
const ProfitLoss = lazyWithRetry(() => import("./pages/ProfitLoss"));
const TradingAccount = lazyWithRetry(() => import("./pages/TradingAccount"));
const ReceiptsPayments = lazyWithRetry(() => import("./pages/ReceiptsPayments"));
const BalanceSheet = lazyWithRetry(() => import("./pages/BalanceSheet"));
const Reports = lazyWithRetry(() => import("./pages/Reports"));
const NavHub = lazyWithRetry(() => import("./pages/NavHub"));
const SocietySetup = lazyWithRetry(() => import("./pages/SocietySetup"));
const ShareRegister = lazyWithRetry(() => import("./pages/ShareRegister"));
const LoanRegister = lazyWithRetry(() => import("./pages/LoanRegister"));
const Deposits = lazyWithRetry(() => import("./pages/Deposits"));
const ComplianceCalendar = lazyWithRetry(() => import("./pages/ComplianceCalendar"));
const RoleDashboard = lazyWithRetry(() => import("./pages/RoleDashboard"));
const StatutoryReconciliation = lazyWithRetry(() => import("./pages/StatutoryReconciliation"));
const MilkCollection = lazyWithRetry(() => import("./pages/MilkCollection"));
const AssetRegister = lazyWithRetry(() => import("./pages/AssetRegister"));
const DepreciationSchedule = lazyWithRetry(() => import("./pages/DepreciationSchedule"));
const AuditRegister = lazyWithRetry(() => import("./pages/AuditRegister"));
const DayBook = lazyWithRetry(() => import("./pages/DayBook"));
const LedgerHeads = lazyWithRetry(() => import("./pages/LedgerHeads"));
const Inventory = lazyWithRetry(() => import("./pages/Inventory"));
const SaleManagement = lazyWithRetry(() => import("./pages/SaleManagement"));
const SaleRegister = lazyWithRetry(() => import("./pages/SaleRegister"));
const PurchaseManagement = lazyWithRetry(() => import("./pages/PurchaseManagement"));
const PurchaseRegister = lazyWithRetry(() => import("./pages/PurchaseRegister"));
const SalaryManagement = lazyWithRetry(() => import("./pages/SalaryManagement"));
const Payroll = lazyWithRetry(() => import("./pages/Payroll"));
const Suppliers = lazyWithRetry(() => import("./pages/Suppliers"));
const Customers = lazyWithRetry(() => import("./pages/Customers"));
const DeletedVouchers = lazyWithRetry(() => import("./pages/DeletedVouchers"));
const AuditTrail = lazyWithRetry(() => import("./pages/AuditTrail"));
const BankReconciliation = lazyWithRetry(() => import("./pages/BankReconciliation"));
const SurplusAppropriation = lazyWithRetry(() => import("./pages/SurplusAppropriation"));
const LoanInterest = lazyWithRetry(() => import("./pages/LoanInterest"));
const VoucherApproval = lazyWithRetry(() => import("./pages/VoucherApproval"));
const MeetingRegister = lazyWithRetry(() => import("./pages/MeetingRegister"));
const NominationRegister = lazyWithRetry(() => import("./pages/NominationRegister"));
const Form1MemberList = lazyWithRetry(() => import("./pages/Form1MemberList"));
const VotersList = lazyWithRetry(() => import("./pages/VotersList"));
const AuditCertificate = lazyWithRetry(() => import("./pages/AuditCertificate"));
const BackupRestore = lazyWithRetry(() => import("./pages/BackupRestore"));
const GstSummary = lazyWithRetry(() => import("./pages/GstSummary"));
const GSTR9 = lazyWithRetry(() => import("./pages/GSTR9"));
const Branches = lazyWithRetry(() => import("./pages/Branches"));
const Godowns = lazyWithRetry(() => import("./pages/Godowns"));
const ProcurementMatch = lazyWithRetry(() => import("./pages/ProcurementMatch"));
const LedgerHygiene = lazyWithRetry(() => import("./pages/LedgerHygiene"));
const Analytics = lazyWithRetry(() => import("./pages/Analytics"));
const FundRegister = lazyWithRetry(() => import("./pages/FundRegister"));
const AgingAnalysis = lazyWithRetry(() => import("./pages/AgingAnalysis"));
const StockValuation = lazyWithRetry(() => import("./pages/StockValuation"));
const ClosingStockReport = lazyWithRetry(() => import("./pages/ClosingStockReport"));
const BudgetModule = lazyWithRetry(() => import("./pages/BudgetModule"));
const TdsForm16A = lazyWithRetry(() => import("./pages/TdsForm16A"));
const TdsRegister = lazyWithRetry(() => import("./pages/TdsRegister"));
const UserManagement = lazyWithRetry(() => import("./pages/UserManagement"));
const Features = lazyWithRetry(() => import("./pages/Features"));
const ProcurementLots = lazyWithRetry(() => import("./pages/ProcurementLots"));
const ProcurementMasters = lazyWithRetry(() => import("./pages/marketing/ProcurementMasters"));
const AgencyReceipts = lazyWithRetry(() => import("./pages/marketing/AgencyReceipts"));
const ProcurementRegisters = lazyWithRetry(() => import("./pages/marketing/ProcurementRegisters"));
const DealerCompliance = lazyWithRetry(() => import("./pages/marketing/DealerCompliance"));
const Transport = lazyWithRetry(() => import("./pages/marketing/Transport"));
const TransportVehicles = lazyWithRetry(() => import("./pages/transport/Vehicles"));
const TransportTrips = lazyWithRetry(() => import("./pages/transport/Trips"));
const VehicleExpenses = lazyWithRetry(() => import("./pages/transport/VehicleExpenses"));
const VehicleProfit = lazyWithRetry(() => import("./pages/transport/VehicleProfit"));
const RetailCounter = lazyWithRetry(() => import("./pages/consumer/RetailCounter"));
const SalesReturn = lazyWithRetry(() => import("./pages/consumer/SalesReturn"));
const PurchaseReturn = lazyWithRetry(() => import("./pages/consumer/PurchaseReturn"));
const PriceLists = lazyWithRetry(() => import("./pages/consumer/PriceLists"));
const MemberCredit = lazyWithRetry(() => import("./pages/consumer/MemberCredit"));
const Patronage = lazyWithRetry(() => import("./pages/consumer/Patronage"));
const ConsumerRegisters = lazyWithRetry(() => import("./pages/consumer/ConsumerRegisters"));
const Dividend = lazyWithRetry(() => import("./pages/consumer/Dividend"));
const ExpiryDamage = lazyWithRetry(() => import("./pages/consumer/ExpiryDamage"));
const PurchaseOrders = lazyWithRetry(() => import("./pages/consumer/PurchaseOrders"));
const BarcodeLabels = lazyWithRetry(() => import("./pages/consumer/BarcodeLabels"));
const FlatsRegister = lazyWithRetry(() => import("./pages/FlatsRegister"));
const MaintenanceBilling = lazyWithRetry(() => import("./pages/MaintenanceBilling"));
const ChargeHeads = lazyWithRetry(() => import("./pages/ChargeHeads"));
const MemberStatement = lazyWithRetry(() => import("./pages/MemberStatement"));
const FundStatement = lazyWithRetry(() => import("./pages/FundStatement"));
const OutstandingRegister = lazyWithRetry(() => import("./pages/OutstandingRegister"));
const Complaints = lazyWithRetry(() => import("./pages/Complaints"));
const Parking = lazyWithRetry(() => import("./pages/Parking"));
const TransferRegister = lazyWithRetry(() => import("./pages/TransferRegister"));
const ShareNominationRegister = lazyWithRetry(() => import("./pages/ShareNominationRegister"));
const Insurance = lazyWithRetry(() => import("./pages/Insurance"));
const Amc = lazyWithRetry(() => import("./pages/Amc"));
const LegalDocuments = lazyWithRetry(() => import("./pages/LegalDocuments"));
const Buildings = lazyWithRetry(() => import("./pages/Buildings"));
const RateCharts = lazyWithRetry(() => import("./pages/dairy/RateCharts"));
const FarmerSettlement = lazyWithRetry(() => import("./pages/dairy/FarmerSettlement"));
const DairyRegisters = lazyWithRetry(() => import("./pages/dairy/DairyRegisters"));
const MilkDispatch = lazyWithRetry(() => import("./pages/dairy/MilkDispatch"));
const DairyInputs = lazyWithRetry(() => import("./pages/dairy/DairyInputs"));
const DairyDistribution = lazyWithRetry(() => import("./pages/dairy/DairyDistribution"));
const WorkOrders = lazyWithRetry(() => import("./pages/WorkOrders"));
const MusterRoll = lazyWithRetry(() => import("./pages/MusterRoll"));
const WorkerMaster = lazyWithRetry(() => import("./pages/WorkerMaster"));
const DepartmentMaster = lazyWithRetry(() => import("./pages/DepartmentMaster"));
const DepartmentBills = lazyWithRetry(() => import("./pages/DepartmentBills"));
const WorkerAdvances = lazyWithRetry(() => import("./pages/WorkerAdvances"));
const WorkOrderProfit = lazyWithRetry(() => import("./pages/WorkOrderProfit"));
const ActivityIncomeExpenditure = lazyWithRetry(() => import("./pages/ActivityIncomeExpenditure"));
const MemberTurnover = lazyWithRetry(() => import("./pages/MemberTurnover"));
const GodownShortage = lazyWithRetry(() => import("./pages/GodownShortage"));
const StockVerification = lazyWithRetry(() => import("./pages/StockVerification"));
const ChequeRegister = lazyWithRetry(() => import("./pages/ChequeRegister"));
const WageRegister = lazyWithRetry(() => import("./pages/WageRegister"));
const WorkerLedger = lazyWithRetry(() => import("./pages/WorkerLedger"));
const AdvanceRegister = lazyWithRetry(() => import("./pages/AdvanceRegister"));
const PfEsi = lazyWithRetry(() => import("./pages/PfEsi"));
const WageSlip = lazyWithRetry(() => import("./pages/WageSlip"));
const EWayBill = lazyWithRetry(() => import("./pages/EWayBill"));
const HsnMaster = lazyWithRetry(() => import("./pages/HsnMaster"));
const KccLoan = lazyWithRetry(() => import("./pages/KccLoan"));
const ElectionModule = lazyWithRetry(() => import("./pages/ElectionModule"));
const BoardOfDirectors = lazyWithRetry(() => import("./pages/BoardOfDirectors"));
const OpeningBalances = lazyWithRetry(() => import("./pages/OpeningBalances"));
const Register = lazyWithRetry(() => import("./pages/Register"));
const MultiSocietyConsolidation = lazyWithRetry(() => import("./pages/MultiSocietyConsolidation"));
const NabardReport = lazyWithRetry(() => import("./pages/NabardReport"));
const FederationReport = lazyWithRetry(() => import("./pages/FederationReport"));
const RecoverablesRegister = lazyWithRetry(() => import("./pages/RecoverablesRegister"));
const KachiAaratRegister = lazyWithRetry(() => import("./pages/KachiAaratRegister"));
const AuditSchedules = lazyWithRetry(() => import("./pages/AuditSchedules"));
const GroupSchedule = lazyWithRetry(() => import("./pages/GroupSchedule"));
const UniversalImporter = lazyWithRetry(() => import("./pages/UniversalImporter"));
const ExportCenter = lazyWithRetry(() => import("./pages/ExportCenter"));
const VerifyBackup = lazyWithRetry(() => import("./pages/VerifyBackup"));
const RestoreCenter = lazyWithRetry(() => import("./pages/RestoreCenter"));
const ResetPassword = lazyWithRetry(() => import("./pages/ResetPassword"));
const VerifyEmail = lazyWithRetry(() => import("./pages/VerifyEmail"));
const EmailUnsubscribe = lazyWithRetry(() => import("./pages/EmailUnsubscribe"));
const PrivacyPolicy = lazyWithRetry(() => import("./pages/PrivacyPolicy"));
const TermsConditions = lazyWithRetry(() => import("./pages/TermsConditions"));
const NotFound = lazyWithRetry(() => import("./pages/NotFound"));
const SuperAdminDashboard = lazyWithRetry(() => import("./pages/SuperAdminDashboard"));
const SuperAdminFeedback = lazyWithRetry(() => import("./pages/SuperAdminFeedback"));
const SuperAdminInvoices = lazyWithRetry(() => import("./pages/SuperAdminInvoices"));
const SuperAdminEmails = lazyWithRetry(() => import("./pages/SuperAdminEmails"));
const SuperAdminPartners = lazyWithRetry(() => import("./pages/SuperAdminPartners"));
const PartnerApply = lazyWithRetry(() => import("./pages/PartnerProgram").then((m) => ({ default: m.PartnerApply })));
const PartnerStatus = lazyWithRetry(() => import("./pages/PartnerProgram").then((m) => ({ default: m.PartnerStatus })));
const PartnerLogin = lazyWithRetry(() => import("./pages/PartnerPortal").then((m) => ({ default: m.PartnerLogin })));
const PartnerPortalHome = lazyWithRetry(() => import("./pages/PartnerPortal").then((m) => ({ default: m.PartnerPortalHome })));
import { SuperAdminRoute } from "@/components/SuperAdminRoute";

import { staticSnapshotFor } from '@/lib/staticSnapshot';

// Protected Route wrapper — the login check, loading screen, layout and capability guard are
// AppDataShell's ProtectedShell (same code as before, in the lazy app chunk).
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => <ProtectedShell>{children}</ProtectedShell>;

// Public Route wrapper (redirects to dashboard if authenticated)
const PublicRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isFirmLogin } = useAuth();
  const { search } = useLocation();

  if (!isAuthenticated && isFirmLogin) return <Navigate to="/firm" replace />;   // 211

  if (isAuthenticated) {
    // ?next= (validated: an in-app path of this site only — lib/auth/entryContext) is where the user was
    // going before login or registration; without one, the dashboard.
    const next = safeNext(new URLSearchParams(search).get(NEXT_PARAM), needsAppData);
    return <Navigate to={next ?? '/dashboard'} replace />;
  }
  
  return <>{children}</>;
};

// Lightweight fallback shown while a route chunk is being fetched. On the first load of a prerendered
// public page it keeps showing that page's static body instead of a blank spinner.
const PageLoader = () => {
  const staticHtml = staticSnapshotFor(window.location.pathname);
  if (staticHtml) return <div dangerouslySetInnerHTML={{ __html: staticHtml }} />;
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
    </div>
  );
};

const AppRoutes = () => {
  usePageTracking();
  const location = useLocation();
  const { pathname, search } = location;
  // Batch E: /en/<path> is the English twin of <path> — same page, matched on the path without /en; the URL fixes
  // the language there (and on the Hindi twin), the saved choice decides everywhere else (lib/enRoutes).
  const { setRouteLanguage } = useLanguage();
  useEffect(() => { setRouteLanguage(routeLanguage(pathname)); }, [pathname, setRouteLanguage]);
  const en = isEnPath(pathname);
  const innerPath = en ? stripEn(pathname) : pathname;
  // Partner program: remember a ?ref=SL-XXXXXX code (first touch, 90 days) for the Register page. Never throws.
  useEffect(() => {
    if (!search) return;
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { /* blocked storage → no referral */ }
    captureReferral(search, storage, Date.now());
  }, [search]);
  // An /en address for a page with no English twin (yet) → its Hindi address.
  if (en && !hasEnglishRoute(innerPath)) return <Navigate to={innerPath + search + location.hash} replace />;
  return (
    <ErrorBoundary resetKey={pathname} homeHref="/">
    <Suspense fallback={<PageLoader />}>
    <Routes location={en ? { ...location, pathname: innerPath } : location}>
      {/* Public Routes */}
      <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />
      {/* 211: an outside firm's 2FA and society chooser. Signs nobody in; shows nothing of any society's books. */}
      <Route path="/firm" element={<FirmHome />} />
      <Route path="/society-invite" element={<SocietyInvite />} />
      <Route path="/firm-invite" element={<FirmInvite />} />
      <Route path="/register" element={<PublicRoute><Register /></PublicRoute>} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/email-unsubscribe" element={<EmailUnsubscribe />} />
      
      {/* Public Landing Page */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/contact" element={<ContactUs />} />
      <Route path="/partner" element={<PartnerApply />} />
      <Route path="/partner/status" element={<PartnerStatus />} />
      <Route path="/partner/login" element={<PartnerLogin />} />
      <Route path="/partner/portal" element={<PartnerPortalHome />} />
      <Route path="/about" element={<AboutUs />} />
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/terms" element={<TermsConditions />} />
      <Route path="/faq" element={<FAQ />} />
      {/*
        T-25: deliberately PUBLIC. An auditor or registrar handed a .slbak file must be
        able to check it without an account. Nothing is uploaded — verifyArchive runs in
        the browser and touches neither Supabase nor the society.
      */}
      <Route path="/verify-backup" element={<VerifyBackup />} />
      <Route path="/guide" element={<GuideHub />} />
      <Route path="/guide/quick-start" element={<UserGuide />} />
      <Route path="/guide/certificate" element={<GuideCertificate />} />
      <Route path="/guide/verify" element={<GuideVerify />} />
      <Route path="/guide/quiz/:partId" element={<GuideQuizPage />} />
      <Route path="/guide/:slug" element={<GuideChapter />} />
      <Route path="/help" element={<HelpHub />} />
      <Route path="/help/:slug" element={<HelpArticle />} />
      <Route path="/cookbook" element={<CookbookHub />} />
      <Route path="/cookbook/:slug" element={<CookbookEntry />} />
      <Route path="/search" element={<SiteSearch />} />
      <Route path="/ask" element={<AskAssistant />} />
      <Route path="/pricing" element={<Pricing />} />
      <Route path="/software" element={<SoftwareLanding />} />
      <Route path="/software/:type" element={<SoftwareLanding />} />
      <Route path="/cooperative-software/:state" element={<StateLanding />} />
      {/* Member Portal S3: public route — the page authenticates with its OWN client, never ProtectedRoute. */}
      <Route path="/member/:societyId" element={<MemberPortal />} />
      <Route path="/sadasya/:societyId" element={<SadasyaRedirect />} />
      <Route path="/blog" element={<BlogIndex />} />
      <Route path="/blog/category/:cat" element={<BlogCategory />} />
      <Route path="/blog/:slug" element={<BlogPost />} />
      <Route path="/author/:slug" element={<AuthorProfile />} />
      <Route path="/editorial-policy" element={<EditorialPolicy />} />
      <Route path="/glossary" element={<Glossary />} />
      <Route path="/glossary/:slug" element={<GlossaryTerm />} />
      <Route path="/tools" element={<CalculatorHub />} />
      <Route path="/downloads" element={<DownloadsHub />} />
      <Route path="/tools/:slug" element={<CalculatorPage />} />

      {/* Protected Routes */}
      <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
      <Route path="/cash-book" element={<ProtectedRoute><CashBook /></ProtectedRoute>} />
      <Route path="/bank-book" element={<ProtectedRoute><BankBook /></ProtectedRoute>} />
      <Route path="/vouchers" element={<ProtectedRoute><Vouchers /></ProtectedRoute>} />
      <Route path="/ledger" element={<ProtectedRoute><Ledger /></ProtectedRoute>} />
      <Route path="/members" element={<ProtectedRoute><Members /></ProtectedRoute>} />
      <Route path="/members/:id" element={<ProtectedRoute><Member360 /></ProtectedRoute>} />
      <Route path="/member-application" element={<ProtectedRoute><MemberApplication /></ProtectedRoute>} />
      <Route path="/trial-balance" element={<ProtectedRoute><TrialBalance /></ProtectedRoute>} />
      <Route path="/bills-outstanding" element={<ProtectedRoute><BillsOutstanding /></ProtectedRoute>} />
      <Route path="/trading-account" element={<ProtectedRoute><TradingAccount /></ProtectedRoute>} />
      <Route path="/profit-loss" element={<ProtectedRoute><ProfitLoss /></ProtectedRoute>} />
      <Route path="/receipts-payments" element={<ProtectedRoute><ReceiptsPayments /></ProtectedRoute>} />
      <Route path="/balance-sheet" element={<ProtectedRoute><BalanceSheet /></ProtectedRoute>} />
      <Route path="/reports" element={<ProtectedRoute><Reports /></ProtectedRoute>} />
      <Route path="/hub/:hubId" element={<ProtectedRoute><NavHub /></ProtectedRoute>} />
      <Route path="/society-setup" element={<ProtectedRoute><SocietySetup /></ProtectedRoute>} />
      <Route path="/share-register" element={<ProtectedRoute><ShareRegister /></ProtectedRoute>} />
      <Route path="/loan-register" element={<ProtectedRoute><LoanRegister /></ProtectedRoute>} />
      <Route path="/deposits" element={<ProtectedRoute><Deposits /></ProtectedRoute>} />
      <Route path="/compliance-calendar" element={<ProtectedRoute><ComplianceCalendar /></ProtectedRoute>} />
      <Route path="/my-dashboard" element={<ProtectedRoute><RoleDashboard /></ProtectedRoute>} />
      <Route path="/statutory-reconciliation" element={<ProtectedRoute><StatutoryReconciliation /></ProtectedRoute>} />
      <Route path="/milk-collection" element={<ProtectedRoute><MilkCollection /></ProtectedRoute>} />
      <Route path="/asset-register" element={<ProtectedRoute><AssetRegister /></ProtectedRoute>} />
      <Route path="/depreciation-schedule" element={<ProtectedRoute><DepreciationSchedule /></ProtectedRoute>} />
      <Route path="/audit-register" element={<ProtectedRoute><AuditRegister /></ProtectedRoute>} />
      <Route path="/day-book" element={<ProtectedRoute><DayBook /></ProtectedRoute>} />
      <Route path="/ledger-heads" element={<ProtectedRoute><LedgerHeads /></ProtectedRoute>} />
      <Route path="/inventory" element={<ProtectedRoute><Inventory /></ProtectedRoute>} />
      <Route path="/sales" element={<ProtectedRoute><SaleManagement /></ProtectedRoute>} />
      {/* Receive / Make Payment retired into the Vouchers bill-wise panel (2026-10-09) — the same component; old links land there. */}
      <Route path="/receive-payment" element={<Navigate to="/vouchers?billwise=receive" replace />} />
      <Route path="/sale-register" element={<ProtectedRoute><SaleRegister /></ProtectedRoute>} />
      <Route path="/purchases" element={<ProtectedRoute><PurchaseManagement /></ProtectedRoute>} />
      <Route path="/make-payment" element={<Navigate to="/vouchers?billwise=pay" replace />} />
      <Route path="/purchase-register" element={<ProtectedRoute><PurchaseRegister /></ProtectedRoute>} />
      <Route path="/salary" element={<ProtectedRoute><SalaryManagement /></ProtectedRoute>} />
      <Route path="/payroll" element={<ProtectedRoute><Payroll /></ProtectedRoute>} />
      <Route path="/suppliers" element={<ProtectedRoute><Suppliers /></ProtectedRoute>} />
      <Route path="/customers" element={<ProtectedRoute><Customers /></ProtectedRoute>} />
      <Route path="/deleted-vouchers" element={<ProtectedRoute><DeletedVouchers /></ProtectedRoute>} />
      <Route path="/audit-trail" element={<ProtectedRoute><AuditTrail /></ProtectedRoute>} />
      <Route path="/bank-reconciliation" element={<ProtectedRoute><BankReconciliation /></ProtectedRoute>} />
      {/* Reserve Fund + Profit Distribution retired into the लाभ विनियोजन wizard (2026-10-10) — old links land on their step. */}
      <Route path="/reserve-fund" element={<Navigate to="/surplus-appropriation?step=3" replace />} />
      <Route path="/profit-distribution" element={<Navigate to="/surplus-appropriation?step=4" replace />} />
      <Route path="/surplus-appropriation" element={<ProtectedRoute><SurplusAppropriation /></ProtectedRoute>} />
      <Route path="/loan-interest" element={<ProtectedRoute><LoanInterest /></ProtectedRoute>} />
      {/* Compound Voucher retired into the Vouchers Expert form (2026-10-09) — old links / bookmarks land there. */}
      <Route path="/compound-voucher" element={<Navigate to="/vouchers?mode=expert&type=journal" replace />} />
      <Route path="/voucher-approval" element={<ProtectedRoute><VoucherApproval /></ProtectedRoute>} />
      <Route path="/meeting-register" element={<ProtectedRoute><MeetingRegister /></ProtectedRoute>} />
      <Route path="/nomination-register" element={<ProtectedRoute><NominationRegister /></ProtectedRoute>} />
      <Route path="/form1-member-list" element={<ProtectedRoute><Form1MemberList /></ProtectedRoute>} />
      <Route path="/voters-list" element={<ProtectedRoute><VotersList /></ProtectedRoute>} />
      <Route path="/audit-certificate" element={<ProtectedRoute><AuditCertificate /></ProtectedRoute>} />
      <Route path="/audit-schedules" element={<ProtectedRoute><AuditSchedules /></ProtectedRoute>} />
      <Route path="/group-schedule" element={<ProtectedRoute><GroupSchedule /></ProtectedRoute>} />
      <Route path="/backup-restore" element={<ProtectedRoute><BackupRestore /></ProtectedRoute>} />
      <Route path="/gst-summary" element={<ProtectedRoute><GstSummary /></ProtectedRoute>} />
      <Route path="/gstr-9" element={<ProtectedRoute><GSTR9 /></ProtectedRoute>} />
      <Route path="/branches" element={<ProtectedRoute><Branches /></ProtectedRoute>} />
      <Route path="/godowns" element={<ProtectedRoute><Godowns /></ProtectedRoute>} />
      <Route path="/procurement-match" element={<ProtectedRoute><ProcurementMatch /></ProtectedRoute>} />
      <Route path="/ledger-hygiene" element={<ProtectedRoute><LedgerHygiene /></ProtectedRoute>} />
      <Route path="/fund-register" element={<ProtectedRoute><FundRegister /></ProtectedRoute>} />
      <Route path="/analytics" element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
      <Route path="/hsn-master" element={<ProtectedRoute><HsnMaster /></ProtectedRoute>} />
      <Route path="/aging-analysis" element={<ProtectedRoute><AgingAnalysis /></ProtectedRoute>} />
      <Route path="/stock-valuation" element={<ProtectedRoute><StockValuation /></ProtectedRoute>} />
      <Route path="/closing-stock-report" element={<ProtectedRoute><ClosingStockReport /></ProtectedRoute>} />
      <Route path="/budget-module" element={<ProtectedRoute><BudgetModule /></ProtectedRoute>} />
      <Route path="/tds-form16a" element={<ProtectedRoute><TdsForm16A /></ProtectedRoute>} />
      <Route path="/tds-register" element={<ProtectedRoute><TdsRegister /></ProtectedRoute>} />
      <Route path="/user-management" element={<ProtectedRoute><UserManagement /></ProtectedRoute>} />
      <Route path="/features" element={<ProtectedRoute><Features /></ProtectedRoute>} />
      <Route path="/procurement-lots" element={<ProtectedRoute><ProcurementLots /></ProtectedRoute>} />
      <Route path="/procurement-masters" element={<ProtectedRoute><ProcurementMasters /></ProtectedRoute>} />
      <Route path="/agency-receipts" element={<ProtectedRoute><AgencyReceipts /></ProtectedRoute>} />
      <Route path="/procurement-registers" element={<ProtectedRoute><ProcurementRegisters /></ProtectedRoute>} />
      <Route path="/dealer-compliance" element={<ProtectedRoute><DealerCompliance /></ProtectedRoute>} />
      <Route path="/transport" element={<ProtectedRoute><Transport /></ProtectedRoute>} />
      <Route path="/transport-vehicles" element={<ProtectedRoute><TransportVehicles /></ProtectedRoute>} />
      <Route path="/transport-trips" element={<ProtectedRoute><TransportTrips /></ProtectedRoute>} />
      <Route path="/vehicle-expenses" element={<ProtectedRoute><VehicleExpenses /></ProtectedRoute>} />
      <Route path="/vehicle-profit" element={<ProtectedRoute><VehicleProfit /></ProtectedRoute>} />
      <Route path="/retail-counter" element={<ProtectedRoute><RetailCounter /></ProtectedRoute>} />
      <Route path="/sales-return" element={<ProtectedRoute><SalesReturn /></ProtectedRoute>} />
      <Route path="/purchase-return" element={<ProtectedRoute><PurchaseReturn /></ProtectedRoute>} />
      <Route path="/price-lists" element={<ProtectedRoute><PriceLists /></ProtectedRoute>} />
      <Route path="/member-credit" element={<ProtectedRoute><MemberCredit /></ProtectedRoute>} />
      <Route path="/patronage" element={<ProtectedRoute><Patronage /></ProtectedRoute>} />
      <Route path="/consumer-registers" element={<ProtectedRoute><ConsumerRegisters /></ProtectedRoute>} />
      <Route path="/consumer-dividend" element={<ProtectedRoute><Dividend /></ProtectedRoute>} />
      <Route path="/expiry-damage" element={<ProtectedRoute><ExpiryDamage /></ProtectedRoute>} />
      <Route path="/purchase-orders" element={<ProtectedRoute><PurchaseOrders /></ProtectedRoute>} />
      <Route path="/barcode-labels" element={<ProtectedRoute><BarcodeLabels /></ProtectedRoute>} />
      <Route path="/eway-bill" element={<ProtectedRoute><EWayBill /></ProtectedRoute>} />
      <Route path="/kcc-loan" element={<ProtectedRoute><KccLoan /></ProtectedRoute>} />
      <Route path="/election-module" element={<ProtectedRoute><ElectionModule /></ProtectedRoute>} />
      <Route path="/board-of-directors" element={<ProtectedRoute><BoardOfDirectors /></ProtectedRoute>} />
      <Route path="/flats-register" element={<ProtectedRoute><FlatsRegister /></ProtectedRoute>} />
      <Route path="/maintenance-billing" element={<ProtectedRoute><MaintenanceBilling /></ProtectedRoute>} />
      <Route path="/charge-heads" element={<ProtectedRoute><ChargeHeads /></ProtectedRoute>} />
      <Route path="/member-statement" element={<ProtectedRoute><MemberStatement /></ProtectedRoute>} />
      <Route path="/fund-statement" element={<ProtectedRoute><FundStatement /></ProtectedRoute>} />
      <Route path="/outstanding-register" element={<ProtectedRoute><OutstandingRegister /></ProtectedRoute>} />
      <Route path="/complaints" element={<ProtectedRoute><Complaints /></ProtectedRoute>} />
      <Route path="/parking" element={<ProtectedRoute><Parking /></ProtectedRoute>} />
      <Route path="/transfer-register" element={<ProtectedRoute><TransferRegister /></ProtectedRoute>} />
      <Route path="/share-nomination-register" element={<ProtectedRoute><ShareNominationRegister /></ProtectedRoute>} />
      <Route path="/insurance" element={<ProtectedRoute><Insurance /></ProtectedRoute>} />
      <Route path="/amc" element={<ProtectedRoute><Amc /></ProtectedRoute>} />
      <Route path="/legal-documents" element={<ProtectedRoute><LegalDocuments /></ProtectedRoute>} />
      <Route path="/buildings" element={<ProtectedRoute><Buildings /></ProtectedRoute>} />
      <Route path="/dairy-rate-charts" element={<ProtectedRoute><RateCharts /></ProtectedRoute>} />
      <Route path="/farmer-settlement" element={<ProtectedRoute><FarmerSettlement /></ProtectedRoute>} />
      <Route path="/dairy-registers" element={<ProtectedRoute><DairyRegisters /></ProtectedRoute>} />
      <Route path="/milk-dispatch" element={<ProtectedRoute><MilkDispatch /></ProtectedRoute>} />
      <Route path="/dairy-inputs" element={<ProtectedRoute><DairyInputs /></ProtectedRoute>} />
      <Route path="/dairy-distribution" element={<ProtectedRoute><DairyDistribution /></ProtectedRoute>} />
      <Route path="/work-orders" element={<ProtectedRoute><WorkOrders /></ProtectedRoute>} />
      <Route path="/muster-roll" element={<ProtectedRoute><MusterRoll /></ProtectedRoute>} />
      <Route path="/worker-master" element={<ProtectedRoute><WorkerMaster /></ProtectedRoute>} />
      <Route path="/department-master" element={<ProtectedRoute><DepartmentMaster /></ProtectedRoute>} />
      <Route path="/department-bills" element={<ProtectedRoute><DepartmentBills /></ProtectedRoute>} />
      <Route path="/worker-advances" element={<ProtectedRoute><WorkerAdvances /></ProtectedRoute>} />
      <Route path="/work-order-profit" element={<ProtectedRoute><WorkOrderProfit /></ProtectedRoute>} />
      <Route path="/activity-income-expenditure" element={<ProtectedRoute><ActivityIncomeExpenditure /></ProtectedRoute>} />
      <Route path="/member-turnover" element={<ProtectedRoute><MemberTurnover /></ProtectedRoute>} />
      <Route path="/godown-shortage" element={<ProtectedRoute><GodownShortage /></ProtectedRoute>} />
      <Route path="/stock-verification" element={<ProtectedRoute><StockVerification /></ProtectedRoute>} />
      <Route path="/cheque-register" element={<ProtectedRoute><ChequeRegister /></ProtectedRoute>} />
      <Route path="/wage-register" element={<ProtectedRoute><WageRegister /></ProtectedRoute>} />
      <Route path="/worker-ledger" element={<ProtectedRoute><WorkerLedger /></ProtectedRoute>} />
      <Route path="/advance-register" element={<ProtectedRoute><AdvanceRegister /></ProtectedRoute>} />
      <Route path="/pf-esi" element={<ProtectedRoute><PfEsi /></ProtectedRoute>} />
      <Route path="/wage-slip" element={<ProtectedRoute><WageSlip /></ProtectedRoute>} />
      <Route path="/opening-balances" element={<ProtectedRoute><OpeningBalances /></ProtectedRoute>} />
      <Route path="/multi-society-consolidation" element={<ProtectedRoute><MultiSocietyConsolidation /></ProtectedRoute>} />
      <Route path="/nabard-report" element={<ProtectedRoute><NabardReport /></ProtectedRoute>} />
      <Route path="/federation-report" element={<ProtectedRoute><FederationReport /></ProtectedRoute>} />
      <Route path="/recoverables" element={<ProtectedRoute><RecoverablesRegister /></ProtectedRoute>} />
      <Route path="/kachi-aarat" element={<ProtectedRoute><KachiAaratRegister /></ProtectedRoute>} />
      <Route path="/universal-importer" element={<ProtectedRoute><UniversalImporter /></ProtectedRoute>} />
      <Route path="/export-center" element={<ProtectedRoute><ExportCenter /></ProtectedRoute>} />
      <Route path="/restore-center" element={<ProtectedRoute><RestoreCenter /></ProtectedRoute>} />

      {/* Super Admin (Platform Owner) */}
      <Route path="/super-admin" element={<SuperAdminRoute><MainLayout><SuperAdminDashboard /></MainLayout></SuperAdminRoute>} />
      <Route path="/super-admin/feedback" element={<SuperAdminRoute><MainLayout><SuperAdminFeedback /></MainLayout></SuperAdminRoute>} />
      <Route path="/super-admin/invoices" element={<SuperAdminRoute><MainLayout><SuperAdminInvoices /></MainLayout></SuperAdminRoute>} />
      <Route path="/super-admin/emails" element={<SuperAdminRoute><MainLayout><SuperAdminEmails /></MainLayout></SuperAdminRoute>} />
      <Route path="/super-admin/partners" element={<SuperAdminRoute><MainLayout><SuperAdminPartners /></MainLayout></SuperAdminRoute>} />

      {/* Catch-all */}
      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
    </ErrorBoundary>
  );
};

/**
 * Mounts the data providers only once an app path is opened, and keeps them mounted from then on.
 *
 * A public page (landing, blog, guide …) renders its routes with no data providers at all, so it never
 * downloads the app chunk. The first app path (a direct visit to /dashboard, or the redirect after
 * login) switches the providers on; they then STAY on for the rest of the visit — going from the app to
 * a public page and back does not unmount them, so the society's data is not loaded a second time.
 */
const AppDataGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  const wanted = needsAppData(pathname);
  const [everWanted, setEverWanted] = useState(wanted);
  useEffect(() => { if (wanted) setEverWanted(true); }, [wanted]);
  if (!(wanted || everWanted)) return <>{children}</>;
  return (
    <Suspense fallback={<PageLoader />}>
      <AppDataProviders>{children}</AppDataProviders>
    </Suspense>
  );
};

const App = () => (
  <LanguageProvider>
    <AuthProvider>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <AppDataGate>
            <AppRoutes />
          </AppDataGate>
        </BrowserRouter>
      </TooltipProvider>
    </AuthProvider>
  </LanguageProvider>
);

export default App;
