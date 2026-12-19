import { useState, useEffect, useCallback } from 'react';
import { cacheOff } from '@/lib/firm/session';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useData } from '@/contexts/DataContext';
import { useSubscription } from '@/hooks/useSubscription';
import { startCheckout } from '@/lib/razorpayCheckout';
import SubscriptionInvoices from '@/components/billing/SubscriptionInvoices';
import SocietyEmailLog from '@/components/email/SocietyEmailLog';
import SocietyFirms from '@/components/firm/SocietyFirms';
import CheckoutBuyerDialog from '@/components/billing/CheckoutBuyerDialog';
import type { CheckoutBuyer } from '@/lib/billing/checkoutBuyer';
import { supabase } from '@/lib/supabase';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import {
  Plus, Edit2, ShieldCheck, ShieldOff, Users, Lock, FileSpreadsheet, Download,
  RefreshCw, Eye, EyeOff,
} from 'lucide-react';
import { downloadCSV, downloadExcelSingle } from '@/lib/exportUtils';
import { fmtDateTime } from '@/lib/dateUtils';
import { PLAN_CATALOG, priceLabel } from '@/lib/plans';
import { UserRole } from '@/types';
import { confirmAction, noticeAction } from '@/lib/confirmAction';
import { isLastAdminRefusal, removesLastAdmin } from '@/lib/lastAdmin';

const USERS_KEY = 'sahayata_app_users';

interface AppUser {
  id: string;
  name: string;
  email: string;
  password: string;
  role: UserRole;
  isActive: boolean;
  society_id?: string;
  createdAt: string;
  mfaEnabled?: boolean;
  branchId?: string;   // ECR-17 Phase 4b: home branch — set → user is restricted to this branch
}

function getCachedUsers(): AppUser[] {
  if (cacheOff()) return [];
  try { return JSON.parse(localStorage.getItem(USERS_KEY) || '[]'); } catch { return []; }
}
function cacheUsers(u: AppUser[]) { if (cacheOff()) return; localStorage.setItem(USERS_KEY, JSON.stringify(u)); }

const roleColor: Record<string, string> = {
  admin: 'bg-red-100 text-red-800',
  accountant: 'bg-blue-100 text-blue-800',
  viewer: 'bg-gray-100 text-gray-700',
  auditor: 'bg-purple-100 text-purple-800',
  // ECR-06 S3 — the 12 new assignable roles, coloured by family.
  secretary: 'bg-red-100 text-red-800',
  manager: 'bg-orange-100 text-orange-800',
  cashier: 'bg-blue-100 text-blue-800',
  storeKeeper: 'bg-green-100 text-green-800',
  procurementOfficer: 'bg-green-100 text-green-800',
  salesOperator: 'bg-green-100 text-green-800',
  employee: 'bg-gray-100 text-gray-700',
  dataEntry: 'bg-gray-100 text-gray-700',
  boardMember: 'bg-amber-100 text-amber-800',
  chairman: 'bg-amber-100 text-amber-800',
  internalAuditor: 'bg-purple-100 text-purple-800',
  externalCA: 'bg-purple-100 text-purple-800',
};

const roleLabel: Record<string, { hi: string; en: string }> = {
  admin: { hi: 'व्यवस्थापक', en: 'Admin' },
  accountant: { hi: 'लेखाकार', en: 'Accountant' },
  viewer: { hi: 'दर्शक', en: 'Viewer' },
  auditor: { hi: 'CA / लेखा परीक्षक', en: 'CA / Auditor' },
  // ECR-06 S3 — the 12 new assignable roles (Blueprint TASK3.3 Table 1).
  secretary: { hi: 'सचिव', en: 'Secretary' },
  manager: { hi: 'प्रबंधक', en: 'Manager' },
  cashier: { hi: 'खजांची (कैशियर)', en: 'Cashier' },
  storeKeeper: { hi: 'स्टोर कीपर', en: 'Store Keeper' },
  procurementOfficer: { hi: 'ख़रीद अधिकारी', en: 'Procurement Officer' },
  salesOperator: { hi: 'बिक्री ऑपरेटर', en: 'Sales Operator' },
  employee: { hi: 'कर्मचारी', en: 'Employee' },
  dataEntry: { hi: 'डेटा एंट्री ऑपरेटर', en: 'Data Entry Operator' },
  boardMember: { hi: 'संचालक मंडल सदस्य', en: 'Board Member' },
  chairman: { hi: 'अध्यक्ष', en: 'Chairman' },
  internalAuditor: { hi: 'आंतरिक लेखा परीक्षक', en: 'Internal Auditor' },
  externalCA: { hi: 'बाहरी CA / सलाहकार', en: 'External CA' },
};

// Dropdown grouping (RULE 7: Hindi-first headings). Order = most-assigned first.
const ROLE_GROUPS: Array<{ hi: string; en: string; roles: UserRole[] }> = [
  { hi: 'प्रशासन', en: 'Administration', roles: ['admin', 'secretary', 'manager'] },
  { hi: 'लेखा व नक़दी', en: 'Accounts & Cash', roles: ['accountant', 'cashier'] },
  { hi: 'संचालन', en: 'Operations', roles: ['storeKeeper', 'procurementOfficer', 'salesOperator', 'employee', 'dataEntry'] },
  { hi: 'शासन (बोर्ड)', en: 'Governance', roles: ['chairman', 'boardMember'] },
  { hi: 'ऑडिट व केवल-देखना', en: 'Audit & Read-only', roles: ['auditor', 'internalAuditor', 'externalCA', 'viewer'] },
];

const empty: Omit<AppUser, 'id' | 'createdAt' | 'society_id'> = {
  name: '', email: '', password: '', role: 'viewer', isActive: true, branchId: '',
};

export default function UserManagement() {
  const { user: currentUser, adminResetMfa, can, logout } = useAuth();
  // ECR-06 S7: user-management is delegated to admin + secretary (matrix `userMgmt`).
  // A non-admin manager (secretary) may NOT create or edit admin users — mirrors the
  // server guards (mig 047: is_society_user_manager + the role<>'admin' RLS/RPC checks).
  const isFullAdmin = currentUser?.role === 'admin';
  const { language } = useLanguage();
  const { branches, society } = useData();
  const { plan, status, seatsLimit, periodEnd } = useSubscription(); // Phase 2a-2/5b: plan + seat cap
  const { toast } = useToast();
  const hi = language === 'hi';

  const [users, setUsers] = useState<AppUser[]>(getCachedUsers);
  const [loading, setLoading] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [editing, setEditing] = useState<AppUser | null>(null);
  const [form, setForm] = useState<Omit<AppUser, 'id' | 'createdAt' | 'society_id'>>(empty);
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState('');
  // Checkout: the plan clicked (opens the buyer-details dialog) + whether create-order is in flight.
  const [payFor, setPayFor] = useState<{ plan: string; action: string } | null>(null);
  const [paying, setPaying] = useState(false);

  // Load users from Supabase (primary) with localStorage fallback
  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const societyId = currentUser?.societyId;
      const { data, error } = await supabase
        .from('society_users')
        // P1-SEC-5: never fetch society_users.password (plain-text). Auth is via
        // Supabase Auth; the list does not need/display the stored password.
        .select('id, name, email, role, is_active, society_id, created_at, mfa_enabled, branch_id')
        .eq('society_id', societyId ?? '')   // no society → no rows (the cache is kept)
        .order('created_at', { ascending: true });

      if (!error && data && data.length > 0) {
        const mapped: AppUser[] = data.map(u => ({
          id: u.id,
          name: u.name,
          email: u.email,
          password: '', // P1-SEC-5: password is no longer read from society_users
          role: u.role as UserRole,
          isActive: !!u.is_active,                 // NULL read as inactive, as before (falsy)
          society_id: u.society_id ?? '',
          createdAt: u.created_at ?? '',
          mfaEnabled: !!u.mfa_enabled,
          branchId: u.branch_id || '',
        }));
        setUsers(mapped);
        cacheUsers(mapped);
      }
      // If Supabase returns empty or errors, keep localStorage cache
    } catch {
      // Offline — use cached data
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadUsers(); }, [loadUsers]);

  if (!can('userMgmt')) {
    return (
      <div className="p-8 text-center text-muted-foreground">
        <ShieldCheck className="h-12 w-12 mx-auto mb-3 opacity-30" />
        <p>{hi ? 'केवल व्यवस्थापक / सचिव के लिए' : 'Admin or Secretary access required'}</p>
      </div>
    );
  }

  const validate = () => {
    const e: Record<string, string> = {};
    if (!form.name.trim()) e.name = hi ? 'नाम आवश्यक है' : 'Name required';
    if (!form.email.trim() || !form.email.includes('@')) e.email = hi ? 'मान्य ईमेल दर्ज करें' : 'Valid email required';
    if (!editing && !form.password.trim()) e.password = hi ? 'पासवर्ड आवश्यक है' : 'Password required';
    if (form.password && form.password.length < 6) e.password = hi ? 'कम से कम 6 अक्षर' : 'Min 6 characters';
    const dup = users.find(u => u.email === form.email && u.id !== editing?.id);
    if (dup) e.email = hi ? 'यह ईमेल पहले से है' : 'Email already exists';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const lastAdminText = hi
    ? 'यह समिति का इकलौता चालू Admin है। इसे बंद करने या भूमिका बदलने पर कोई भी समिति नहीं सँभाल पाएगा। पहले किसी दूसरे को Admin बनाएँ।'
    : 'This is the only active Admin of the society. Switching it off or changing its role would leave nobody in charge. Make someone else an Admin first.';

  const handleSave = async () => {
    if (!validate()) return;
    setSaveError('');

    // Before anything is sent — the email change below goes first and must not land on a refused edit.
    if (editing && removesLastAdmin(users, editing.id, form)) {
      setSaveError(lastAdminText);
      return;
    }

    // Phase 2a-2: enforce the plan's seat cap on NEW users (client affordance; the
    // server RPC hardens this in a later slice). null = unlimited (legacy/pro).
    if (!editing && seatsLimit != null) {
      const activeCount = users.filter(u => u.isActive).length;
      if (activeCount >= seatsLimit) {
        setSaveError(hi
          ? `आपके plan में ${seatsLimit} user तक की सीमा है। और user जोड़ने के लिए Plus या Pro में upgrade करें।`
          : `Your plan allows up to ${seatsLimit} user(s). Upgrade to Plus or Pro to add more.`);
        return;
      }
    }

    const societyId = currentUser?.societyId || 'SOC001';

    try {
      if (editing) {
        // Email change goes FIRST, through the server: it updates the Supabase Auth login AND
        // society_users together (migration 098). Writing society_users.email alone left the Auth
        // login on the old email — the user then signed in to Auth but the app found no row and
        // said "Invalid email or password", even after a password reset (Rania admin, 2026-10-02).
        const newEmail = form.email.trim().toLowerCase();
        const emailChanged = newEmail !== (editing.email || '').trim().toLowerCase();
        if (emailChanged) {
          const { error: emErr } = await supabase.rpc('app_update_society_user_email', { p_su_id: editing.id, p_new_email: newEmail });
          if (emErr) {
            setSaveError(hi ? `ईमेल नहीं बदला गया: ${emErr.message}` : `Email was not changed: ${emErr.message}`);
            return;   // nothing else saved — the admin can fix the email and retry
          }
        }
        // Update the remaining fields (email is owned by the RPC above, never written here).
        const updateData: Record<string, unknown> = {
          name: form.name,
          role: form.role,
          is_active: form.isActive,
          branch_id: form.branchId || null,   // ECR-17 Phase 4b: '' = society-wide (unrestricted)
        };

        const { error } = await supabase
          .from('society_users')
          .update(updateData)
          .eq('id', editing.id);

        if (error) throw error;

        const updated = users.map(u =>
          u.id === editing.id
            ? { ...u, name: form.name, email: emailChanged ? newEmail : u.email, role: form.role, isActive: form.isActive, branchId: form.branchId || '' }
            : u
        );
        setUsers(updated);
        cacheUsers(updated);

        // Changing YOUR OWN email: this session's token still carries the old email, which every
        // tenant check reads — sign in again with the new email.
        if (emailChanged && (currentUser?.email || '').toLowerCase() === (editing.email || '').toLowerCase()) {
          // In-page notice (window.alert never shows in the desktop app's pane): logout waits for "OK".
          await noticeAction(hi
            ? `आपका ईमेल बदलकर ${newEmail} हो गया है। कृपया नए ईमेल से दोबारा लॉगिन करें।`
            : `Your email is now ${newEmail}. Please log in again with the new email.`);
          logout();
          return;
        }

        // P1-SEC-5: real logins live in Supabase Auth, not society_users.password
        // (a dead column that 012's trigger force-blanks). Reset via the SECURITY
        // DEFINER RPC so the new password actually works at the login screen.
        if (form.password) {
          const { error: pwErr } = await supabase.rpc('app_reset_society_user_password', {
            p_su_id: editing.id,
            p_password: form.password,
          });
          if (pwErr) {
            // Profile fields saved above; only the password reset failed. Keep the
            // dialog open so the admin can retry — don't pretend it worked.
            setSaveError(hi
              ? `प्रोफ़ाइल सेव हो गई, लेकिन पासवर्ड reset नहीं हुआ: ${pwErr.message}`
              : `Profile saved, but password reset failed: ${pwErr.message}`);
            return;
          }
        }
      } else {
        // Create new user — atomically creates a CONFIRMED Supabase Auth login
        // (with identity) AND the society_users row, server-side via RPC. This
        // never disrupts the admin's session and never leaves a user without a
        // working JWT login (required for society-scoped RLS). Errors surface to
        // the admin instead of being swallowed.
        const { data: newSuId, error } = await supabase.rpc('app_add_society_user', {
          p_email: form.email,
          p_password: form.password,
          p_name: form.name,
          p_role: form.role,
          p_society_id: societyId,
          p_is_active: form.isActive,
        });

        if (error) throw error;

        // ECR-17 Phase 4b: the add RPC has no branch param — patch branch_id on the
        // new row afterwards (best-effort; the user is still created without it).
        if (form.branchId && newSuId) {
          const { error: brErr } = await supabase.from('society_users').update({ branch_id: form.branchId }).eq('id', newSuId as string);
          if (brErr) console.warn('User branch assign:', brErr.message);
        }

        const newUser: AppUser = {
          id: (newSuId as string) || form.email,
          name: form.name,
          email: form.email,
          password: '', // P1-SEC-5: never cache a plain-text password (localStorage)
          role: form.role,
          isActive: form.isActive,
          society_id: societyId,
          createdAt: new Date().toISOString(),
          branchId: form.branchId || '',
        };
        const updated = [...users, newUser];
        setUsers(updated);
        cacheUsers(updated);
      }

      setShowDialog(false);
      toast({
        title: editing
          ? (hi ? 'उपयोगकर्ता अपडेट हुआ' : 'User updated')
          : (hi ? 'उपयोगकर्ता जोड़ा गया' : 'User added'),
        description: editing && form.password
          ? (hi ? 'नया पासवर्ड तुरंत लागू हो गया — अगला login नए पासवर्ड से होगा.' : 'New password is live — the next login uses it.')
          : undefined,
      });
    } catch (err: unknown) {
      const e = err as { message?: string; details?: string; hint?: string; code?: string };
      const msg = e?.message || e?.details || e?.hint || JSON.stringify(err);
      if (isLastAdminRefusal(msg)) { setSaveError(lastAdminText); return; }
      setSaveError(hi ? `त्रुटि: ${msg}` : `Error: ${msg}`);
    }
  };

  const toggleActive = async (id: string) => {
    const u = users.find(x => x.id === id);
    if (!u) return;
    const newVal = !u.isActive;
    const refuseLastAdmin = () => toast({ title: hi ? 'इकलौता Admin बंद नहीं हो सकता' : 'The only Admin cannot be switched off', description: lastAdminText, variant: 'destructive', duration: 12000 });
    if (removesLastAdmin(users, id, { role: u.role, isActive: newVal })) { refuseLastAdmin(); return; }
    // Your own login: you are signed out of the society at once and cannot switch it back on yourself.
    if (!newVal && (u.email || '').toLowerCase() === (currentUser?.email || '').toLowerCase() && !(await confirmAction({
      title: hi ? 'अपना ही लॉगिन बंद करें?' : 'Switch off your own login?',
      description: hi ? 'इसके बाद आप लॉगिन नहीं कर पाएँगे। इसे दोबारा केवल कोई दूसरा Admin चालू कर सकेगा।' : 'You will not be able to log in. Only another Admin can switch it back on.',
      confirmLabel: hi ? 'हाँ, बंद करें' : 'Yes, switch off',
    }))) return;
    const apply = (val: boolean) => {
      const next = users.map(x => x.id === id ? { ...x, isActive: val } : x);
      setUsers(next);
      cacheUsers(next);
    };
    apply(newVal); // optimistic
    // RULE 1 (audit 2026-11-16, S-3): this used to ignore the result and flip the switch regardless —
    // supabase-js RESOLVES a refused update with `error` (it does not throw), so a failed "deactivate"
    // showed the user as Inactive while their login kept working. `.select('id')` makes a refusal by RLS
    // (0 rows changed, no error) visible too. On any failure the switch goes back and the admin is told.
    let failed = false;
    let lastAdmin = false;
    try {
      const { data, error } = await supabase.from('society_users').update({ is_active: newVal }).eq('id', id).select('id');
      failed = !!error || !data || data.length === 0;
      lastAdmin = isLastAdminRefusal(error?.message);   // the server's count is the true one (this list may be old)
    } catch {
      failed = true;
    }
    if (failed) {
      apply(!newVal);
      if (lastAdmin) { refuseLastAdmin(); return; }
      toast({
        title: hi ? 'बदलाव सेव नहीं हुआ' : 'Change was not saved',
        description: newVal
          ? (hi ? `${u.name} को चालू नहीं किया जा सका — इंटरनेट देखकर दोबारा कोशिश करें।` : `${u.name} could not be activated — check the connection and try again.`)
          : (hi ? `${u.name} अभी भी चालू है और लॉगिन कर सकता है — बंद नहीं हो पाया। इंटरनेट देखकर दोबारा कोशिश करें।` : `${u.name} is STILL active and can log in — the deactivation did not go through. Check the connection and try again.`),
        variant: 'destructive',
        duration: 12000,
      });
    }
  };

  // ECR-12 — admin resets a locked-out user's 2FA (lost device).
  const handleResetMfa = async (u: AppUser) => {
    if (!await confirmAction(hi
      ? `${u.name} का 2FA reset करें? वे बिना 2FA login करके दोबारा सेट कर पाएंगे.`
      : `Reset 2FA for ${u.name}? They will be able to log in without 2FA and set it up again.`)) return;
    const ok = await adminResetMfa(u.email);
    if (ok) {
      const updated = users.map(x => x.id === u.id ? { ...x, mfaEnabled: false } : x);
      setUsers(updated);
      cacheUsers(updated);
      toast({ title: hi ? '2FA reset हो गया' : '2FA reset', description: u.email });
    } else {
      toast({ title: hi ? 'Reset नहीं हो पाया' : 'Reset failed', description: hi ? 'अनुमति नहीं या cloud तक नहीं पहुँच पाया.' : 'Not authorised or cloud unreachable.', variant: 'destructive' });
    }
  };

  const openNew = () => {
    setEditing(null);
    setForm(empty);
    setErrors({});
    setSaveError('');
    setShowPassword(false);
    setShowDialog(true);
  };

  const openEdit = (u: AppUser) => {
    setEditing(u);
    setForm({ name: u.name, email: u.email, password: '', role: u.role, isActive: u.isActive, branchId: u.branchId || '' });
    setErrors({});
    setSaveError('');
    setShowPassword(false);
    setShowDialog(true);
  };

  const handleCSV = () => {
    const headers = ['Name', 'Email', 'Role', 'Status', 'Created At'];
    const rows = users.map(u => [u.name, u.email, u.role, u.isActive ? 'Active' : 'Inactive', u.createdAt ? fmtDateTime(u.createdAt) : '']);
    downloadCSV(headers, rows, 'users.csv');
  };
  const handleExcel = () => {
    const headers = ['Name', 'Email', 'Role', 'Status', 'Created At'];
    const rows = users.map(u => [u.name, u.email, u.role, u.isActive ? 'Active' : 'Inactive', u.createdAt ? fmtDateTime(u.createdAt) : '']);
    downloadExcelSingle(headers, rows, 'users.xlsx', 'Users');
  };

  const activeUsers = users.filter(u => u.isActive).length;
  const planLabel = ({ starter: 'Starter', plus: 'Plus', pro: 'Pro', enterprise: 'Enterprise', legacy: 'Legacy', trial: 'Trial' } as Record<string, string>)[plan] ?? plan;
  const renewal = periodEnd ? new Date(periodEnd).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  // Phase 2b-3: Razorpay checkout. Order + activation are server-side; this only opens checkout.
  // Phase 2b — plan pricing/ranking for the checkout buttons (mirrors src/lib/plans.ts).
  // Prices are before GST (the catalogue is the value source); create-order adds GST at checkout.
  const PLAN_PRICE: Record<string, string> = {
    starter: `${priceLabel(PLAN_CATALOG.starter.price)} + GST`,
    plus: `${priceLabel(PLAN_CATALOG.plus.price)} + GST`,
    pro: `${priceLabel(PLAN_CATALOG.pro.price)} + GST`,
  };
  const PLAN_RANK: Record<string, number> = { starter: 1, plus: 2, pro: 3 };
  // The plan click opens the buyer-details dialog (tax invoice); its confirm starts the checkout.
  const handlePay = (targetPlan: string, action: string) => setPayFor({ plan: targetPlan, action });
  const payTitle = payFor
    ? `${payFor.action}: ${payFor.plan[0].toUpperCase() + payFor.plan.slice(1)} (${PLAN_PRICE[payFor.plan]}/${hi ? 'वर्ष' : 'yr'})`
    : '';
  const payNote = payFor?.action === 'Upgrade'
    ? (hi ? 'बचे दिनों का credit घटाकर सिर्फ़ अंतर लिया जाएगा, उस पर GST अलग से जुड़ेगा।' : 'Only the prorated difference for your remaining period is charged, plus GST.')
    : (hi ? 'भुगतान के समय इस दाम पर GST अलग से जुड़ेगा।' : 'GST is added to this price at payment.');
  const confirmPay = async (buyer: CheckoutBuyer) => {
    if (!payFor) return;
    setPaying(true);
    const r = await startCheckout(payFor.plan, currentUser?.societyId || '', {
      name: currentUser?.name,
      buyer,
      onDone: () => {
        toast({ title: hi ? 'भुगतान मिला' : 'Payment received', description: hi ? 'आपका plan activate हो रहा है…' : 'Activating your plan…' });
        setTimeout(() => window.location.reload(), 2500);
      },
    });
    setPaying(false);
    if (!r.ok) {
      toast({ title: hi ? 'भुगतान त्रुटि' : 'Payment error', description: r.error, variant: 'destructive' });
      return; // keep the dialog open with what was typed
    }
    setPayFor(null);
    if (r.buyerSaved === false) {
      toast({
        title: hi ? 'Invoice की जानकारी सेव नहीं हुई' : 'Invoice details not saved',
        description: hi ? 'भुगतान जारी रखें — invoice पर Society Setup की जानकारी छपेगी।' : 'Continue paying — the invoice will use your Society Setup details.',
        duration: 10000,
      });
    }
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold">{hi ? 'उपयोगकर्ता प्रबंधन' : 'User Management'}</h1>
          <p className="text-muted-foreground text-sm">{hi ? 'उपयोगकर्ता बनाएं और भूमिकाएं निर्धारित करें' : 'Create users and assign roles'}</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="gap-1" onClick={loadUsers} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {hi ? 'रीफ्रेश' : 'Refresh'}
          </Button>
          <Button size="sm" variant="outline" className="gap-1" onClick={handleExcel}>
            <FileSpreadsheet className="h-4 w-4" />
            Excel
          </Button>
          <Button size="sm" variant="outline" className="gap-1" onClick={handleCSV}>
            <Download className="h-4 w-4" />
            CSV
          </Button>
          <Button onClick={openNew}>
            <Plus className="h-4 w-4 mr-2" />{hi ? 'नया उपयोगकर्ता' : 'New User'}
          </Button>
        </div>
      </div>

      {/* Plan / Subscription summary (Phase 2a-5b) */}
      <Card>
        <CardContent className="p-4 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">{hi ? 'प्लान' : 'Plan'}</p>
            <p className="font-semibold flex items-center gap-2">
              {planLabel}
              <Badge variant={status === 'active' ? 'default' : status === 'trialing' ? 'secondary' : 'destructive'}>{status}</Badge>
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Users (seats)</p>
            <p className="font-semibold">{activeUsers} / {seatsLimit ?? '∞'}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{hi ? 'नवीनीकरण' : 'Renewal'}</p>
            <p className="font-semibold">{renewal}</p>
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            {(['starter', 'plus', 'pro'] as const).map((p) => {
              const cur = PLAN_RANK[plan] ?? 0; // legacy/trial → 0 (any plan is a fresh choice)
              if (PLAN_RANK[p] < cur) return null; // no self-serve downgrade — hide lower plans
              const label = p[0].toUpperCase() + p.slice(1);
              const action = PLAN_RANK[p] === cur ? 'Renew' : cur === 0 ? (hi ? 'चुनें' : 'Choose') : 'Upgrade';
              return (
                <Button key={p} size="sm" variant={PLAN_RANK[p] === cur ? 'default' : 'outline'} onClick={() => handlePay(p, action)}>
                  {action} {label} {PLAN_PRICE[p]}
                </Button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <SubscriptionInvoices societyId={currentUser?.societyId || ''} hi={hi} />

      <SocietyFirms hi={hi} />

      {currentUser?.role === 'admin' && <SocietyEmailLog hi={hi} />}

      <CheckoutBuyerDialog
        open={!!payFor}
        onOpenChange={(o) => { if (!o && !paying) setPayFor(null); }}
        society={society}
        hi={hi}
        title={payTitle}
        note={payNote}
        busy={paying}
        onConfirm={confirmPay}
      />

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'कुल' : 'Total'}</p>
          <p className="font-bold text-lg">{users.length}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'सक्रिय' : 'Active'}</p>
          <p className="font-bold text-lg text-green-700">{users.filter(u => u.isActive).length}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <p className="text-xs text-muted-foreground">{hi ? 'निष्क्रिय' : 'Inactive'}</p>
          <p className="font-bold text-lg text-muted-foreground">{users.filter(u => !u.isActive).length}</p>
        </CardContent></Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{hi ? 'नाम' : 'Name'}</TableHead>
                  <TableHead>{hi ? 'ईमेल' : 'Email'}</TableHead>
                  <TableHead>{hi ? 'भूमिका' : 'Role'}</TableHead>
                  <TableHead className="text-center">{hi ? 'स्थिति' : 'Status'}</TableHead>
                  <TableHead>{hi ? 'बनाया' : 'Created'}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground py-12">
                      <Users className="h-8 w-8 mx-auto mb-2 opacity-30" />
                      {hi ? 'कोई उपयोगकर्ता नहीं। नया बनाएं।' : 'No users yet. Create one to get started.'}
                    </TableCell>
                  </TableRow>
                ) : users.map(u => (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">{u.name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{u.email}</TableCell>
                    <TableCell>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${roleColor[u.role] || 'bg-gray-100'}`}>
                        {hi ? (roleLabel[u.role]?.hi || u.role) : (roleLabel[u.role]?.en || u.role)}
                      </span>
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        checked={u.isActive}
                        onCheckedChange={() => toggleActive(u.id)}
                      />
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {u.createdAt ? fmtDateTime(u.createdAt) : '—'}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {u.mfaEnabled && (
                          <>
                            <Badge variant="outline" className="gap-1 text-[10px]">
                              <ShieldCheck className="h-3 w-3 text-green-600" /> 2FA
                            </Badge>
                            <Button size="sm" variant="ghost" title={hi ? '2FA reset करें' : 'Reset 2FA'} onClick={() => handleResetMfa(u)}>
                              <ShieldOff className="h-4 w-4 text-amber-600" />
                            </Button>
                          </>
                        )}
                        {/* S7: a secretary cannot edit an admin user (server RLS blocks it too). */}
                        {(isFullAdmin || u.role !== 'admin') && (
                          <Button size="sm" variant="ghost" onClick={() => openEdit(u)}>
                            <Edit2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Dialog */}
      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? (hi ? 'उपयोगकर्ता संपादित करें' : 'Edit User') : (hi ? 'नया उपयोगकर्ता' : 'New User')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {saveError && (
              <Alert variant="destructive">
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            )}
            <div>
              <Label>{hi ? 'पूरा नाम' : 'Full Name'} *</Label>
              <Input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} />
              {errors.name && <p className="text-xs text-red-600 mt-1">{errors.name}</p>}
            </div>
            <div>
              <Label>{hi ? 'ईमेल' : 'Email'} *</Label>
              <Input type="email" value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} />
              {errors.email && <p className="text-xs text-red-600 mt-1">{errors.email}</p>}
            </div>
            <div>
              <Label>
                {editing
                  ? (hi ? 'नया पासवर्ड (खाली = बदलाव नहीं)' : 'New Password (blank = no change)')
                  : (hi ? 'पासवर्ड' : 'Password')}{!editing && ' *'}
              </Label>
              <div className="relative">
                <Input
                  type={showPassword ? 'text' : 'password'}
                  value={form.password}
                  onChange={e => setForm(p => ({ ...p, password: e.target.value }))}
                  className="pr-10"
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPassword(p => !p)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {errors.password && <p className="text-xs text-red-600 mt-1">{errors.password}</p>}
            </div>
            <div>
              <Label>{hi ? 'भूमिका' : 'Role'}</Label>
              <Select value={form.role} onValueChange={v => setForm(p => ({ ...p, role: v as UserRole }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {/* ECR-06 S3: all 16 assignable roles, grouped. Server (mig 045) and
                      navigation (roleAccess.ts) already understand every name here.
                      S7: a non-admin manager (secretary) cannot assign 'admin' — the RPC/RLS
                      reject it server-side, so hide it from the dropdown to match. */}
                  {ROLE_GROUPS.map(g => ({ ...g, roles: g.roles.filter(r => isFullAdmin || r !== 'admin') }))
                    .filter(g => g.roles.length > 0).map(g => (
                    <SelectGroup key={g.en}>
                      <SelectLabel>{hi ? g.hi : g.en}</SelectLabel>
                      {g.roles.map(r => (
                        <SelectItem key={r} value={r}>{hi ? roleLabel[r].hi : roleLabel[r].en}</SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* ECR-17 Phase 4b: branch restriction — pick a branch to lock this user to it,
                or "All branches" for society-wide (admin / consolidated) access. */}
            {branches.length > 0 && (
              <div>
                <Label>{hi ? 'शाखा तक सीमित' : 'Branch restriction'}</Label>
                <Select value={form.branchId || '__all__'} onValueChange={v => setForm(p => ({ ...p, branchId: v === '__all__' ? '' : v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">{hi ? 'सभी शाखाएँ (कोई पाबंदी नहीं)' : 'All branches (no restriction)'}</SelectItem>
                    {branches.map(b => (
                      <SelectItem key={b.id} value={b.id}>{b.name}{b.isHeadOffice ? (hi ? ' (हेड ऑफ़िस)' : ' (HO)') : ''}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">{hi ? 'किसी शाखा को चुनने पर यह उपयोगकर्ता केवल उसी शाखा का डेटा देख/दर्ज कर पाएगा।' : 'If a branch is set, this user only sees and enters that branch’s data.'}</p>
              </div>
            )}
            <div className="flex items-center gap-3">
              <Switch checked={form.isActive} onCheckedChange={v => setForm(p => ({ ...p, isActive: v }))} />
              <Label>{hi ? 'सक्रिय' : 'Active'}</Label>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowDialog(false)}>{hi ? 'रद्द करें' : 'Cancel'}</Button>
              <Button onClick={handleSave}>{hi ? 'सहेजें' : 'Save'}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
