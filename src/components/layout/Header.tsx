import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useLanguage } from '@/contexts/LanguageContext';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Languages, Bell, User, Settings, HelpCircle, Menu, LogOut, Search, Landmark, ShieldAlert, XCircle, Lock, CalendarClock, ShieldCheck, Warehouse, Sparkles, Mail, Building2 } from 'lucide-react';
import { buildComplianceCalendar, complianceNotifications } from '@/lib/complianceCalendar';
import { cn } from '@/lib/utils';
import { GlobalSearch } from '@/components/GlobalSearch';
import { MfaSetupDialog } from '@/components/security/MfaSetupDialog';
import { EmailVerifyDialog } from '@/components/security/EmailVerifyDialog';
import { helpForRoute } from '@/content/help';
import { effectiveLoanStatus } from '@/lib/loans/interestAccrual';
import { todayStr } from '@/lib/dateUtils';
import { usePdfLang } from '@/hooks/usePdfLang';
import { localizePath } from '@/lib/enRoutes';

interface HeaderProps {
  sidebarCollapsed: boolean;
  onMobileMenuToggle?: () => void;
}

export const Header: React.FC<HeaderProps> = ({ sidebarCollapsed, onMobileMenuToggle }) => {
  const { language, setLanguage, t } = useLanguage();
  const [pdfLang, setPdfLang] = usePdfLang();
  const { user, logout } = useAuth();
  const { society, loans, auditObjections, vouchers, employees, getComplianceFiledIds, branches, activeBranchId, setActiveBranch, godowns, activeGodownId, setActiveGodown, isBranchRestricted } = useData();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const ctxHelp = helpForRoute(pathname); // matching how-to for the current screen, if any
  const [searchOpen, setSearchOpen] = useState(false);
  const [mfaOpen, setMfaOpen] = useState(false);
  const [emailVerifyOpen, setEmailVerifyOpen] = useState(false);

  // Live notification data
  // One overdue rule (due date passed, or marked) — the same the interest accrual uses (RULE 2).
  const overdueLoans = loans.filter(l => effectiveLoanStatus(l, todayStr()) === 'overdue');
  const pendingObjections = auditObjections.filter(o => o.status === 'pending');
  const cancelledVouchers = vouchers.filter(v => v.isDeleted);
  // ECR-13: statutory deadlines needing attention (overdue + due-soon, unfiled).
  const complianceAlerts = useMemo(() => {
    const asOf = todayStr();
    const items = buildComplianceCalendar(asOf, {
      hasEmployees: (employees || []).some(e => e.status === 'active'),
      tan: !!society.tan?.trim(),
      gstin: !!society.gstin?.trim(),
    }, { filedIds: getComplianceFiledIds() });
    return complianceNotifications(items);
  }, [society.tan, society.gstin, employees, getComplianceFiledIds]);
  const totalNotifications = overdueLoans.length + pendingObjections.length + (cancelledVouchers.length > 0 ? 1 : 0) + (complianceAlerts.length > 0 ? 1 : 0);

  // ECR-25: Ctrl+K / Cmd+K opens the global search palette (toggles if already open).
  // Ignores the shortcut while typing in an input/textarea/contenteditable.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        const el = document.activeElement as HTMLElement | null;
        const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
        if (typing) return;
        e.preventDefault();
        setSearchOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // The phone menu drawer has a "खोजें" button (the header has no room for one) — it asks for this dialog.
  useEffect(() => {
    const open = () => setSearchOpen(true);
    window.addEventListener('sl:open-search', open);
    return () => window.removeEventListener('sl:open-search', open);
  }, []);

  const getInitials = (name: string) =>
    name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);

  const getRoleBadgeVariant = (role: string) => {
    if (role === 'admin') return 'default';
    if (role === 'accountant') return 'secondary';
    return 'outline';
  };

  return (
    <>
      <header
        className={cn(
          'fixed top-0 right-0 z-30 h-16 bg-card border-b border-border transition-all duration-300',
          'left-0',
          sidebarCollapsed ? 'md:left-16' : 'md:left-64'
        )}
      >
        <div className="flex h-full items-center justify-between px-4 md:px-6">
          {/* Left side */}
          <div className={cn('flex items-center gap-3', user?.firm && 'min-w-0 pr-3')}>
            <Button variant="ghost" size="icon" className="md:hidden" onClick={onMobileMenuToggle}>
              <Menu className="h-5 w-5" />
            </Button>
            <div className="min-w-0">
              {/* Mobile: show shortName (truncated), Desktop: show full name */}
              <h1 className="text-base md:text-xl font-bold text-foreground leading-tight">
                <span className="block md:hidden truncate max-w-[180px]">
                  {language === 'hi'
                    ? (society.shortNameHi || society.shortName || society.nameHi)
                    : (society.shortName || society.shortNameHi || society.name)}
                </span>
                <span className="hidden md:block truncate max-w-xs lg:max-w-sm">
                  {language === 'hi' ? (society.nameHi || society.name) : society.name}
                </span>
              </h1>
              <p className="text-xs text-muted-foreground hidden sm:block truncate max-w-xs">
                {language === 'hi' ? 'पंजीकरण संख्या' : 'Reg. No'}: {society.registrationNo} | {language === 'hi' ? 'वित्तीय वर्ष' : 'FY'}: {society.financialYear}
                {society.fyLocked && (
                  <span className="ml-2 inline-flex items-center gap-1 text-destructive font-semibold">
                    <Lock className="h-3 w-3" />{language === 'hi' ? 'लॉक' : 'LOCKED'}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Right side */}
          <div className="flex items-center gap-1 md:gap-2 pr-1 md:pr-0">
            {/* 211: an outside firm's user always sees whose books are open (the big name on the left) and how to change. */}
            {user?.firm && (
              <Button variant="default" size="sm" className="shrink-0 gap-2" title={user.firm.name} aria-label={language === 'hi' ? 'समिति बदलें' : 'Change society'} onClick={() => window.location.assign('/firm')}>
                <Building2 className="h-4 w-4" />
                <span className="hidden text-xs sm:inline">{language === 'hi' ? 'समिति बदलें' : 'Change society'}</span>
              </Button>
            )}
            {/* Ask — the ONLY way a logged-in user reaches /ask.
                It is a public route in PublicLayout and appears in no app nav, so the
                D-lane — which answers ONLY for a logged-in user, from their own ledger —
                was reachable solely by typing the URL. Built, deployed, security-tested,
                and behind no door. Sits beside Search because that is the same instinct:
                "I have a question about this software / about my books." */}
            <Button
              variant="outline"
              size="sm"
              className={cn('gap-2 hidden sm:flex text-muted-foreground', user?.firm && 'sm:hidden')}
              onClick={() => navigate('/ask')}
              title={language === 'hi' ? 'सवाल पूछें — अपनी बही या लेखांकन के बारे में' : 'Ask a question — about your books or accounting'}
            >
              <Sparkles className="h-4 w-4" />
              <span className="text-xs">{language === 'hi' ? 'पूछें' : 'Ask'}</span>
            </Button>
            {/* Mobile: icon only — the label is the first thing to go on a narrow header. */}
            <Button
              variant="ghost"
              size="icon"
              className={cn('sm:hidden', user?.firm && 'hidden')}
              onClick={() => navigate('/ask')}
              aria-label={language === 'hi' ? 'पूछें' : 'Ask'}
            >
              <Sparkles className="h-4 w-4" />
            </Button>
            {/* Search Button */}
            <Button
              variant="outline"
              size="sm"
              className="gap-2 hidden sm:flex text-muted-foreground"
              onClick={() => setSearchOpen(true)}
            >
              <Search className="h-4 w-4" />
              <span className="text-xs">{language === 'hi' ? 'खोजें…' : 'Search…'}</span>
              <kbd className="pointer-events-none hidden xl:inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px]">
                Ctrl K
              </kbd>
            </Button>
            {/* Search icon hidden on mobile — use sidebar nav or Ctrl+K on desktop */}

            {/* ECR-17 Phase 4b: a branch-restricted user sees a locked branch chip (no switching) */}
            {branches.length > 0 && isBranchRestricted && (
              <Button variant="outline" size="sm" className="gap-2 cursor-default opacity-90" disabled
                title={language === 'hi' ? 'आपकी शाखा तक सीमित' : 'Restricted to your branch'}>
                <Lock className="h-3.5 w-3.5" />
                <span className="hidden sm:inline max-w-[120px] truncate">
                  {branches.find(b => b.id === activeBranchId)?.name || (language === 'hi' ? 'शाखा' : 'Branch')}
                </span>
              </Button>
            )}

            {/* ECR-17: Active branch selector (only when branches exist, unrestricted user) */}
            {branches.length > 0 && !isBranchRestricted && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2" title={language === 'hi' ? 'सक्रिय शाखा' : 'Active branch'}>
                    <Landmark className="h-4 w-4" />
                    <span className="hidden sm:inline max-w-[120px] truncate">
                      {activeBranchId === 'all' ? (language === 'hi' ? 'सभी शाखाएँ' : 'All branches') : (branches.find(b => b.id === activeBranchId)?.name || (language === 'hi' ? 'शाखा' : 'Branch'))}
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                  <DropdownMenuItem onClick={() => setActiveBranch('all')}>
                    <span className={cn(activeBranchId === 'all' && 'font-semibold')}>{language === 'hi' ? 'सभी शाखाएँ (समेकित)' : 'All branches (consolidated)'}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {branches.map(b => (
                    <DropdownMenuItem key={b.id} onClick={() => setActiveBranch(b.id)}>
                      <span className={cn(activeBranchId === b.id && 'font-semibold')}>{b.name}{b.isHeadOffice ? (language === 'hi' ? ' (हेड ऑफ़िस)' : ' (HO)') : ''}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* ECR-17 P3: Active godown selector (stamps new stock movements) */}
            {godowns.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2" title={language === 'hi' ? 'सक्रिय गोदाम' : 'Active godown'}>
                    <Warehouse className="h-4 w-4" />
                    <span className="hidden md:inline max-w-[110px] truncate">
                      {activeGodownId ? (godowns.find(g => g.id === activeGodownId)?.name || (language === 'hi' ? 'गोदाम' : 'Godown')) : (language === 'hi' ? 'गोदाम नहीं' : 'No godown')}
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                  <DropdownMenuItem onClick={() => setActiveGodown('')}>
                    <span className={cn(!activeGodownId && 'font-semibold')}>{language === 'hi' ? 'कोई गोदाम नहीं' : 'No godown'}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {godowns.map(g => (
                    <DropdownMenuItem key={g.id} onClick={() => setActiveGodown(g.id)}>
                      <span className={cn(activeGodownId === g.id && 'font-semibold')}>{g.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* Language Toggle */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-2">
                  <Languages className="h-4 w-4" />
                  <span className="hidden sm:inline">{language === 'hi' ? 'हिंदी' : 'English'}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setLanguage('hi')}>
                  <span className={cn(language === 'hi' && 'font-semibold')}>हिंदी</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setLanguage('en')}>
                  <span className={cn(language === 'en' && 'font-semibold')}>English</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {/* Language of the report PDFs that are downloaded (independent of the screen language). */}
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  {language === 'hi' ? 'रिपोर्ट PDF की भाषा' : 'Report PDF language'}
                </DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setPdfLang('en')}>
                  <span className={cn(pdfLang === 'en' && 'font-semibold')}>English</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setPdfLang('hi')}>
                  <span className={cn(pdfLang === 'hi' && 'font-semibold')}>हिंदी</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setPdfLang('bi')}>
                  <span className={cn(pdfLang === 'bi' && 'font-semibold')}>{language === 'hi' ? 'हिंदी + English (दोनों)' : 'Hindi + English (both)'}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Notifications */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="relative">
                  <Bell className="h-5 w-5" />
                  {totalNotifications > 0 && (
                    <span className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-destructive text-[10px] font-bold text-destructive-foreground flex items-center justify-center">
                      {totalNotifications > 9 ? '9+' : totalNotifications}
                    </span>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[calc(100vw-2rem)] sm:w-72">
                <DropdownMenuLabel className="flex items-center justify-between">
                  <span>{language === 'hi' ? 'सूचनाएं' : 'Notifications'}</span>
                  {totalNotifications > 0 && (
                    <Badge variant="destructive" className="text-xs">{totalNotifications}</Badge>
                  )}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />

                {totalNotifications === 0 && (
                  <div className="py-6 text-center text-sm text-muted-foreground">
                    {language === 'hi' ? 'कोई सूचना नहीं' : 'No notifications'}
                  </div>
                )}

                {overdueLoans.length > 0 && (
                  <DropdownMenuItem onClick={() => navigate('/loan-register')} className="flex-col items-start gap-1 py-3">
                    <div className="flex items-center gap-2 text-destructive font-medium">
                      <Landmark className="h-4 w-4 shrink-0" />
                      {language === 'hi' ? `${overdueLoans.length} अतिदेय ऋण` : `${overdueLoans.length} Overdue Loan${overdueLoans.length > 1 ? 's' : ''}`}
                    </div>
                    <p className="text-xs text-muted-foreground pl-6">
                      {language === 'hi' ? 'ऋण रजिस्टर में देखें' : 'Review in Loan Register'}
                    </p>
                  </DropdownMenuItem>
                )}

                {pendingObjections.length > 0 && (
                  <DropdownMenuItem onClick={() => navigate('/audit-register')} className="flex-col items-start gap-1 py-3">
                    <div className="flex items-center gap-2 text-amber-600 font-medium">
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                      {language === 'hi' ? `${pendingObjections.length} लंबित ऑडिट आपत्तियां` : `${pendingObjections.length} Pending Audit Objection${pendingObjections.length > 1 ? 's' : ''}`}
                    </div>
                    <p className="text-xs text-muted-foreground pl-6">
                      {language === 'hi' ? 'ऑडिट रजिस्टर में देखें' : 'Review in Audit Register'}
                    </p>
                  </DropdownMenuItem>
                )}

                {cancelledVouchers.length > 0 && (
                  <DropdownMenuItem onClick={() => navigate('/vouchers')} className="flex-col items-start gap-1 py-3">
                    <div className="flex items-center gap-2 text-muted-foreground font-medium">
                      <XCircle className="h-4 w-4 shrink-0" />
                      {language === 'hi' ? `${cancelledVouchers.length} रद्द वाउचर` : `${cancelledVouchers.length} Cancelled Voucher${cancelledVouchers.length > 1 ? 's' : ''}`}
                    </div>
                    <p className="text-xs text-muted-foreground pl-6">
                      {language === 'hi' ? 'वाउचर सूची में देखें' : 'View in Vouchers list'}
                    </p>
                  </DropdownMenuItem>
                )}

                {complianceAlerts.length > 0 && (
                  <DropdownMenuItem onClick={() => navigate('/compliance-calendar')} className="flex-col items-start gap-1 py-3">
                    <div className="flex items-center gap-2 text-orange-600 font-medium">
                      <CalendarClock className="h-4 w-4 shrink-0" />
                      {language === 'hi'
                        ? `${complianceAlerts.length} सांविधिक देय तिथियाँ`
                        : `${complianceAlerts.length} statutory deadline${complianceAlerts.length > 1 ? 's' : ''} due`}
                    </div>
                    <p className="text-xs text-muted-foreground pl-6">
                      {complianceAlerts.slice(0, 3).map(a => a.title).join(', ')}{complianceAlerts.length > 3 ? '…' : ''} — {language === 'hi' ? 'अनुपालन कैलेंडर' : 'Compliance Calendar'}
                    </p>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Contextual help — opens this screen's how-to (or the hub) in a new tab,
                so the user keeps their place in the app. Highlighted when a match exists. */}
            <Button
              variant="ghost" size="icon"
              className={cn('hidden sm:flex relative', ctxHelp && 'text-primary')}
              title={ctxHelp ? (language === 'hi' ? `कैसे करें: ${ctxHelp.title}` : 'Help for this screen') : (language === 'hi' ? 'मदद केंद्र' : 'Help Center')}
              onClick={() => window.open(localizePath(ctxHelp ? `/help/${ctxHelp.slug}` : '/help', language), '_blank', 'noopener')}
            >
              <HelpCircle className="h-5 w-5" />
              {ctxHelp && <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-primary" />}
            </Button>

            {/* User Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="gap-2 pl-2 pr-1 md:pr-3">
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="bg-primary text-primary-foreground text-xs">
                      {user ? getInitials(user.name) : 'U'}
                    </AvatarFallback>
                  </Avatar>
                  <div className="hidden md:flex flex-col items-start">
                    <span className="text-sm font-medium">{user?.name}</span>
                    <Badge variant={getRoleBadgeVariant(user?.role || '')} className="text-[10px] px-1.5 py-0">
                      {user?.role ? t(user.role) : ''}
                    </Badge>
                  </div>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem>
                  <User className="h-4 w-4 mr-2" />
                  {language === 'hi' ? 'प्रोफ़ाइल' : 'Profile'}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate('/society-setup')}>
                  <Settings className="h-4 w-4 mr-2" />
                  {t('settings')}
                </DropdownMenuItem>
                {/* 211: a firm login always has 2FA; its recovery codes are on /firm. */}
                {!user?.firm && <DropdownMenuItem onClick={() => setMfaOpen(true)}>
                  <ShieldCheck className="h-4 w-4 mr-2" />
                  {language === 'hi' ? 'सुरक्षा (2FA)' : 'Security (2FA)'}
                  {user?.mfaEnabled && <Badge variant="outline" className="ml-auto text-[10px] px-1">ON</Badge>}
                </DropdownMenuItem>}
                {!user?.firm && <DropdownMenuItem onClick={() => setEmailVerifyOpen(true)}>
                  <Mail className="h-4 w-4 mr-2" />
                  {language === 'hi' ? 'ईमेल verify' : 'Email verification'}
                </DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => window.open(localizePath('/help', language), '_blank', 'noopener')}>
                  <HelpCircle className="h-4 w-4 mr-2" />
                  {language === 'hi' ? 'सहायता' : 'Help'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={logout} className="text-destructive focus:text-destructive">
                  <LogOut className="h-4 w-4 mr-2" />
                  {language === 'hi' ? 'लॉगआउट' : 'Logout'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
      <MfaSetupDialog open={mfaOpen} onOpenChange={setMfaOpen} />
      <EmailVerifyDialog open={emailVerifyOpen} onOpenChange={setEmailVerifyOpen} />
    </>
  );
};
