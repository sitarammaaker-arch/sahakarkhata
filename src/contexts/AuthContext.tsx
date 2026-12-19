import React, { createContext, useContext, useState, ReactNode, useEffect, useRef, useCallback } from 'react';
import { getAuthSession, setAuthSession } from '@/lib/authSession'; // not '@/lib/storage': that file is the chart templates
import { getSupabase, whenSupabaseLoaded, hasStoredAuthSession } from '@/lib/supabaseLazy';   // SEO-13: supabase-js is not on the public entry path
import { can as rbacCan, type Permission } from '@/lib/rbac';
import { generateSecret, otpauthUri } from '@/lib/totp';
import { isMfaPending, firmClaims } from '@/lib/auth/mfaPending';
import { markFirmPage, onAuthSessionStorage, setTabSociety } from '@/lib/firm/session';
import { readFirmStatus } from '@/lib/firm/api';
import { setAccountChanged, emailFromAuthStorage, isAccountMismatch } from '@/lib/connectivity/writeBlock';
import {
  classifyAuthError, idleRemainingMs, LAST_ACTIVITY_KEY, LOGOUT_REASON_KEY,
  type LoginFailureReason, type LogoutReason,
} from '@/lib/auth/loginFailure';

const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes of inactivity
const ACTIVITY_WRITE_EVERY_MS = 15 * 1000;  // how often activity is shared with the other tabs

const isLocalhost = (): boolean =>
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

/** Tell the login page why this tab was signed out (read once there). Never throws. */
function noteLogoutReason(reason: LogoutReason): void {
  try { window.sessionStorage.setItem(LOGOUT_REASON_KEY, reason); } catch { /* storage blocked — no message */ }
}

// ECR-06 S3: single SSOT for the assignable role union — re-exported from types so the
// AuthContext and UserManagement unions can never drift apart again.
export type { UserRole } from '@/types';
import type { UserRole } from '@/types';

interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  societyId: string;
  /** ECR-12: whether this account has enrolled an authenticator app (TOTP 2FA). */
  mfaEnabled?: boolean;
  /** ECR-17 Phase 4b: home branch. Set → the user is branch-restricted (sees/enters
   *  only this branch). Unset → society-wide (admin / consolidated). */
  branchId?: string;
  /** 211: an outside firm's login working in this society. Set only from the server's answer. */
  firm?: { name: string; setup?: boolean };
}

/** Result of an MFA enrol/disable attempt so the UI can show the right message. */
export type MfaResult = { ok: true } | { ok: false; reason: 'bad-code' | 'save-failed' };

/** Outcome of a login attempt. `mfa` = password OK but a 2FA code is now required.
 *  `reason: 'password_reset_required'` = the password was correct on the legacy
 *  (JWT-less) path, but there is no Supabase Auth session — under tenant RLS such a
 *  session can read nothing, so the user must reset their password to sign in (W-1).
 *  `reason: 'mfa_status_unavailable'` = the password was correct but the account's 2FA
 *  state could not be established, so the login is refused rather than completed without
 *  the gate. An unreadable flag is not the same as "no 2FA" (fail closed).
 *  The LoginFailureReason values say WHY sign-in itself failed (lib/auth/loginFailure): `network` /
 *  `service` / `rate_limited` are not a wrong password and must not be shown as one; `inactive` = the
 *  password was correct but this login has no active society user. */
export type LoginResult = { status: 'ok' | 'mfa' | 'firm' | 'failed'; reason?: 'password_reset_required' | 'mfa_status_unavailable' | LoginFailureReason };

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isSuperAdmin: boolean;
  /** 211: signed in as an outside firm. Without an open society `user` is null and /firm is the only screen. */
  isFirmLogin: boolean;
  login: (email: string, password: string) => Promise<LoginResult>;
  /** ECR-12 — complete a login that returned status 'mfa' by verifying the TOTP code. */
  verifyMfaCode: (code: string) => Promise<boolean>;
  /** ECR-12 — abandon a pending 2FA challenge (user pressed Back). */
  cancelMfa: () => void;
  logout: () => void;
  hasPermission: (requiredRole: UserRole | UserRole[]) => boolean;
  /** RBAC gate (SL-06): whether the current user's role is granted `permission`. */
  can: (permission: Permission) => boolean;
  sendPasswordReset: (email: string) => Promise<{ success: boolean; isEmailSent: boolean }>;
  /** ECR-12 — generate a fresh TOTP secret + otpauth URI for enrolment (not yet saved). */
  enrollMfa: () => { secret: string; uri: string };
  /** ECR-12 — verify the first code against `secret`, then persist & enable 2FA. */
  confirmMfa: (secret: string, code: string) => Promise<MfaResult>;
  /** ECR-12 — verify a code against the stored secret, then disable 2FA. */
  disableMfa: (code: string) => Promise<MfaResult>;
  /** ECR-12 — admin clears another user's 2FA (lost device). Returns false if not authorised. */
  adminResetMfa: (targetEmail: string) => Promise<boolean>;
  /** ECR-12 — generate a fresh set of one-time recovery codes (needs a current TOTP). */
  generateRecoveryCodes: (code: string) => Promise<string[] | null>;
  /** ECR-12 — complete a pending login using a one-time recovery code. */
  verifyRecoveryCode: (code: string) => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Demo users — DEV-ONLY local login fallback. Gated behind `import.meta.env.DEV`, which
// Vite statically evaluates to `false` in a production build, so this array becomes dead
// code and the plaintext credentials are tree-shaken OUT of the shipped bundle (ECR-30).
// Login also requires localhost (see login() path 4), so production behaviour is unchanged.
const demoUsers: { email: string; password: string; user: User }[] = import.meta.env.DEV ? [
  {
    email: 'admin@society.com',
    password: 'admin123',
    user: { id: '1', name: 'राजेश कुमार', email: 'admin@society.com', role: 'admin', societyId: 'SOC001' },
  },
  {
    email: 'accountant@society.com',
    password: 'acc123',
    user: { id: '2', name: 'सुनीता देवी', email: 'accountant@society.com', role: 'accountant', societyId: 'SOC001' },
  },
  {
    email: 'viewer@society.com',
    password: 'view123',
    user: { id: '3', name: 'मोहन लाल', email: 'viewer@society.com', role: 'viewer', societyId: 'SOC001' },
  },
  {
    email: 'auditor@society.com',
    password: 'audit123',
    user: { id: '4', name: 'CA रमेश शर्मा', email: 'auditor@society.com', role: 'auditor', societyId: 'SOC001' },
  },
] : [];

function buildUser(data: { id: string; name: string; email: string; role: string; society_id: string; mfa_enabled?: boolean; branch_id?: string | null }): User {
  return {
    id: data.id,
    name: data.name,
    email: data.email,
    role: data.role as UserRole,
    societyId: data.society_id,
    mfaEnabled: !!data.mfa_enabled,
    branchId: data.branch_id || undefined,   // ECR-17 Phase 4b: home branch (branch-restricted user)
  };
}

function restoreSession(): User | null {
  const session = getAuthSession();
  if (!session) return null;

  // Check demo users — only on localhost
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    const found = demoUsers.find(u => u.user.email === session.email);
    if (found) return found.user;
  }

  // Restore from stored session
  if (session.email && session.name && session.role && session.societyId) {
    if (session.firm) setTabSociety(session.societyId);   // 211: before the first request of this page
    return {
      id: session.email,
      name: session.name,
      email: session.email,
      role: session.role as UserRole,
      societyId: session.societyId,
      branchId: session.branchId || undefined,   // ECR-17 Phase 4b
      firm: session.firm,
    };
  }

  return null;
}

/** Whether the CURRENTLY AUTHENTICATED caller is a platform super-admin.
 *  Uses the SECURITY DEFINER `is_platform_admin()` RPC (migration 019), which reads
 *  RLS-locked `platform_admins` authoritatively and keys on the caller's *verified JWT*
 *  email — so a direct table read (blocked by RLS) can't make this silently return false,
 *  and a client can't spoof the email. Requires a live Supabase Auth session (JWT); with
 *  none, the RPC is unauthorised and this returns false. The legacy `email` argument is
 *  accepted for call-site compatibility but ignored — the JWT is authoritative. */
async function checkSuperAdmin(_email?: string): Promise<boolean> {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.rpc('is_platform_admin');
    return !error && data === true;
  } catch {
    return false;
  }
}

/** Login, BEFORE the 2FA challenge: is this email a platform admin? Identity, not privilege — after
 *  migration 085 a token that still owes a 2FA code has no is_platform_admin() rights, so login asks
 *  platform_admin_identity() instead. Falls back to is_platform_admin until 085 is applied. */
async function checkPlatformAdminIdentity(): Promise<boolean> {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.rpc('platform_admin_identity');
    if (!error) return data === true;
  } catch {
    // fall through to the pre-085 check
  }
  return checkSuperAdmin();
}

/** SEC-03 (migration 085): after a correct 2FA / recovery code, swap the pending token for a verified
 *  one — the access-token hook re-runs on refresh and sees the verified session. Fails closed: a
 *  refresh error, or a token still marked pending, means the login is not finished. */
async function refreshVerifiedSession(): Promise<boolean> {
  try {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session) return false;
    return !isMfaPending(data.session.access_token);
  } catch {
    return false;
  }
}

/** The platform admin's 2FA enrolment state (migration 025), or null if it could not be
 *  established. One retry absorbs a transient blip; anything else — RPC error, non-boolean
 *  payload, network throw — stays indeterminate, and the caller must refuse the login
 *  rather than read it as "not enrolled".
 *
 *  `error` is checked explicitly because supabase-js RESOLVES a failed RPC as
 *  `{ data: null, error }` instead of throwing: reading only `data` behind a try/catch
 *  silently turns every server-side failure into "no 2FA", which is what made this gate
 *  fail open. */
async function readPlatformMfaStatus(): Promise<boolean | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase.rpc('platform_admin_mfa_status');
      if (!error && typeof data === 'boolean') return data;
    } catch {
      // network throw — fall through to the retry
    }
    if (attempt === 0) await new Promise(r => setTimeout(r, 400));
  }
  return null;
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => restoreSession());
  // The account this tab is showing — read by the cross-tab account-change guard (no re-subscribe per login).
  const userEmailRef = useRef<string | null>(user?.email ?? null);
  useEffect(() => { userEmailRef.current = user?.email ?? null; }, [user?.email]);
  // 2026-10-17: every tab shares one Supabase session. When ANOTHER tab writes a different account into it, this tab
  // would keep showing society A while writing with account B's token — stop entry until reload (writeBlock).
  // The storage event fires only in the OTHER tabs, so this tab's own login never trips it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      const email = emailFromAuthStorage(e.key, e.newValue);
      if (isAccountMismatch(userEmailRef.current, email)) setAccountChanged(true);
      onAuthSessionStorage(e.key, e.newValue);   // 211: a firm user opened another society in another tab
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean>(() => {
    const session = getAuthSession();
    return session?.societyId === 'PLATFORM';
  });
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ECR-12 — holds the password-verified user + their TOTP secret between the
  // two login steps. Kept in a ref (never state/localStorage) so a half-finished
  // login cannot be restored or inspected.
  const pendingMfaRef = useRef<{ user: User } | null>(null);

  const [isFirmLogin, setIsFirmLogin] = useState<boolean>(() => !!getAuthSession()?.firm);

  const doLogout = useCallback(() => {
    setUser(null);
    setIsFirmLogin(false);
    setTabSociety(null);
    setIsSuperAdmin(false);
    setAuthSession(null);
  }, []);

  // Idle sign-out (audit 2026-11-16, S-2). It used to call doLogout only, which cleared this tab's screen
  // but left the Supabase session in the browser — one reload and the user was back in. It now ends the
  // session in THIS browser (scope 'local': other devices are untouched).
  //
  // Every tab shares that one session, so a tab left open in the background must not sign out the tab the
  // user is working in: activity is shared through localStorage and the timer re-arms for whatever is left.
  const lastActivityWriteRef = useRef(0);
  const armIdleTimer = useCallback((delayMs: number) => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      let last: number | null = null;
      try { last = Number(window.localStorage.getItem(LAST_ACTIVITY_KEY)); } catch { /* storage blocked */ }
      const left = idleRemainingMs(last || null, Date.now(), SESSION_TIMEOUT_MS);
      if (left > 0) { armIdleTimer(left); return; }   // another tab was active more recently
      noteLogoutReason('idle');
      getSupabase().then((supabase) => supabase.auth.signOut({ scope: 'local' })).catch(() => { /* cleared locally regardless */ }).finally(doLogout);
    }, delayMs);
  }, [doLogout]);

  const resetTimer = useCallback(() => {
    const now = Date.now();
    if (now - lastActivityWriteRef.current > ACTIVITY_WRITE_EVERY_MS) {
      lastActivityWriteRef.current = now;
      try { window.localStorage.setItem(LAST_ACTIVITY_KEY, String(now)); } catch { /* storage blocked */ }
    }
    armIdleTimer(SESSION_TIMEOUT_MS);
  }, [armIdleTimer]);

  // Restore Supabase Auth session on mount
  useEffect(() => {
    // SEO-13: the client loads on first use (lib/supabaseLazy). A load that fails (offline) keeps the stored
    // session, exactly as an unreachable Supabase did before. A visitor with no stored session (Supabase's or this
    // app's) has nothing to restore: the client is not loaded for them here, and the auth-state subscription attaches
    // as soon as anything else loads it (signing in, a widget, an app page). The restore is skipped for them — there
    // was nothing to restore at mount, and running it later would race the sign-in that loaded the client.
    let cancelled = false;
    let subscription: { unsubscribe: () => void } | null = null;
    const restore = hasStoredAuthSession() || !!getAuthSession();
    (restore ? getSupabase() : whenSupabaseLoaded()).then((supabase) => {
      if (cancelled) return;
      if (restore) supabase.auth.getSession().then(async ({ data: { session } }) => {
        const email = session?.user?.email;
        // 211: an outside firm's login. It has no society_users row; the server says which society is open in this session.
        if (session && firmClaims(session.access_token).isFirm) {
          markFirmPage();
          const status = isMfaPending(session.access_token) ? null : await readFirmStatus();
          if (status === 'unreachable') return;   // a failed request proves nothing — keep what is on screen (the server still checks)
          const open = status?.open ?? null;
          const stored = getAuthSession();
          if (!open || open.societyId !== firmClaims(session.access_token).societyId) {
            doLogout();                // no society is open: nothing of the app may show …
            setIsFirmLogin(true);      // … but the sign-in stays, and /firm takes over (2FA code or chooser)
            return;
          }
          const next = { email, name: status!.name, role: open.role, societyId: open.societyId, firm: { name: status!.firmName, setup: open.setup === true } };
          setAuthSession(next as NonNullable<typeof stored>);
          // This page loaded with another society (or role) in mind — start it again with the right one.
          if (!stored?.firm || stored.societyId !== open.societyId || stored.role !== open.role) { window.location.reload(); return; }
          setIsFirmLogin(true);
          setUser({ id: email!, name: next.name, email: email!, role: open.role as UserRole, societyId: open.societyId, mfaEnabled: true, firm: next.firm });
          return;
        }
        // SEC-03: a stored session that still owes a 2FA code (e.g. the page was reloaded mid-challenge)
        // sees no data server-side — sign it out rather than show a signed-in shell over empty screens.
        if (session && isMfaPending(session.access_token)) {
          await supabase.auth.signOut().catch(() => { /* cleared locally regardless */ });
          doLogout();
          return;
        }
        if (!email) {
          // P0-3 (localStorage-role): a restored app session with NO Supabase Auth JWT is unverified —
          // its role/societyId came from client-editable localStorage and can't be trusted. Sign it out
          // so a fresh login re-derives them from society_users. Skipped on localhost, where the DEV-only
          // demo users log in without a JWT by design. A valid production user always has a JWT at this
          // point, so they are unaffected; only a stale/forged app-session is cleared.
          if (!isLocalhost() && getAuthSession()) doLogout();
          return;
        }
        try {
          const { data, error: rowError } = await supabase
            .from('society_users')
            .select('id, name, email, role, society_id, is_active, mfa_enabled, branch_id')
            .eq('email', email.trim().toLowerCase())   // stored emails are lower-case (mig 097)
            .eq('is_active', true)
            .maybeSingle();

          if (data) {
            const u = buildUser(data);
            setUser(u);
            setAuthSession({ email: u.email, name: u.name, role: u.role, societyId: u.societyId, branchId: u.branchId });
            checkSuperAdmin(u.email).then(setIsSuperAdmin);
            return;
          }

          // Not a society user — may be a platform super-admin. P0-3: derive this from the
          // VERIFIED JWT session (is_platform_admin RPC), never from the restored localStorage
          // flag. A stale/forged localStorage `societyId:'PLATFORM'` is corrected here.
          // Both reads are checked for an ERROR separately from "no": a failed request proves nothing, so
          // it keeps the session as the catch below does; only two clean "no" answers end it.
          const { data: saData, error: saError } = await supabase.rpc('is_platform_admin');
          const isSA = !saError && saData === true;
          if (isSA) {
            const u: User = {
              id: session!.user.id,
              name: session!.user.user_metadata?.name || email.split('@')[0],
              email,
              role: 'admin',
              societyId: 'PLATFORM',
            };
            setUser(u);
            setIsSuperAdmin(true);
            setAuthSession({ email: u.email, name: u.name, role: u.role, societyId: u.societyId, branchId: u.branchId });
          } else {
            setIsSuperAdmin(false);
            // Audit 2026-11-16 (S-7 / J-8): a valid login with NO active society user and no platform-admin
            // row (the user was deactivated, or the society_users email no longer matches). The app used to
            // keep showing the shell from the old localStorage session. End it and say why on /login.
            if (!rowError && !saError && getAuthSession()) {
              noteLogoutReason('inactive');
              await supabase.auth.signOut({ scope: 'local' }).catch(() => { /* cleared locally regardless */ });
              doLogout();
            }
          }
        } catch {
          // Supabase unreachable — keep localStorage session
        }
      });

      subscription = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          doLogout();
        } else if (event === 'TOKEN_REFRESHED' && !pendingMfaRef.current && getAuthSession()
          && isMfaPending(session?.access_token)) {
          // SEC-03: a finished login whose refreshed token says 2FA is owed (its verified session was
          // cleared server-side) — sign out. Deferred: supabase-js must not be re-entered from here.
          setTimeout(() => { supabase.auth.signOut().catch(() => doLogout()); }, 0);
        }
      }).data.subscription;
    }).catch(() => { /* client did not load — keep the localStorage session */ });
    return () => { cancelled = true; subscription?.unsubscribe(); };
  }, [doLogout]);

  useEffect(() => {
    if (!user) {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      return;
    }
    const events = ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'];
    events.forEach(e => window.addEventListener(e, resetTimer, { passive: true }));
    resetTimer();
    return () => {
      events.forEach(e => window.removeEventListener(e, resetTimer));
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [user, resetTimer]);

  // ECR-12 — commit a resolved user to the session (shared by both login steps).
  const completeLogin = useCallback((u: User) => {
    setUser(u);
    setAuthSession({ email: u.email, name: u.name, role: u.role, societyId: u.societyId, branchId: u.branchId });
    checkSuperAdmin(u.email).then(setIsSuperAdmin);
  }, []);

  // ECR-12 — after a correct password on a society_users path, require a TOTP code
  // if the account has 2FA enrolled; otherwise finish the login immediately.
  //
  // FAIL CLOSED: `mfa_enabled` comes from the society_users row the caller already read
  // to authenticate — it is deliberately NOT re-read here. A second read is a second
  // request an attacker can block or time out, and its failure used to be swallowed into
  // a completed login. If the caller's one read fails, `userData` is null and login never
  // reaches this function, so the gate has no fail-open path left.
  const finishOrChallenge = useCallback((u: User): LoginResult => {
    if (u.mfaEnabled) {
      // Only the flag is used here — the secret stays server-side (ECR-12 s3).
      pendingMfaRef.current = { user: u };
      return { status: 'mfa' };
    }
    completeLogin(u);
    return { status: 'ok' };
  }, [completeLogin]);

  const verifyMfaCode = useCallback(async (code: string): Promise<boolean> => {
    const pending = pendingMfaRef.current;
    if (!pending) return false;
    try {
      const supabase = await getSupabase();
      // Server-side verify — the secret never reaches the client (ECR-12 s3).
      const { data, error } = pending.user.societyId === 'PLATFORM'
        ? await supabase.rpc('platform_admin_mfa_verify', { p_code: code })
        : await supabase.rpc('app_verify_mfa', { p_email: pending.user.email, p_code: code });
      if (error || data !== true) return false;
      if (!(await refreshVerifiedSession())) return false;
    } catch {
      return false; // offline → cannot verify → fail closed.
    }
    completeLogin(pending.user);
    pendingMfaRef.current = null;
    return true;
  }, [completeLogin]);

  const cancelMfa = useCallback(() => { pendingMfaRef.current = null; }, []);

  const adminResetMfa = useCallback(async (targetEmail: string): Promise<boolean> => {
    if (!user) return false;
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase.rpc('app_mfa_admin_reset', { p_admin_email: user.email, p_target_email: targetEmail });
      return !error && data === true;
    } catch {
      return false;
    }
  }, [user]);

  const generateRecoveryCodes = useCallback(async (code: string): Promise<string[] | null> => {
    if (!user) return null;
    try {
      const supabase = await getSupabase();
      const { data, error } = isSuperAdmin
        ? await supabase.rpc('platform_admin_mfa_gen_recovery', { p_code: code })
        : await supabase.rpc('app_mfa_gen_recovery', { p_email: user.email, p_code: code });
      if (error || !Array.isArray(data)) return null;
      return data as string[];
    } catch {
      return null;
    }
  }, [user, isSuperAdmin]);

  const verifyRecoveryCode = useCallback(async (code: string): Promise<boolean> => {
    const pending = pendingMfaRef.current;
    if (!pending) return false;
    try {
      const supabase = await getSupabase();
      const { data, error } = pending.user.societyId === 'PLATFORM'
        ? await supabase.rpc('platform_admin_verify_recovery', { p_code: code })
        : await supabase.rpc('app_verify_recovery', { p_email: pending.user.email, p_code: code });
      if (error || data !== true) return false;
      if (!(await refreshVerifiedSession())) return false;
    } catch {
      return false;
    }
    completeLogin(pending.user);
    pendingMfaRef.current = null;
    return true;
  }, [completeLogin]);

  const login = async (email: string, password: string): Promise<LoginResult> => {
    // Why sign-in failed, if it does. `credentials` unless a call below proves otherwise — a dropped
    // connection or a Supabase outage is not a wrong password (lib/auth/loginFailure).
    let failure: LoginFailureReason = 'credentials';
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;

    // 1. Try Supabase Auth (signInWithPassword — JWT based)
    try {
      const supabase = await getSupabase();
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({ email, password });
      if (authError) failure = classifyAuthError(authError, online);
      if (!authError && authData.user) {
        // 211: an outside firm — /firm asks for the 2FA code and the society. Nothing of the app opens before that.
        if (firmClaims(authData.session?.access_token).isFirm) {
          markFirmPage();
          setIsFirmLogin(true);
          return { status: 'firm' };
        }
        const { data: userData, error: rowError } = await supabase
          .from('society_users')
          .select('id, name, email, role, society_id, is_active, mfa_enabled, branch_id')
          .eq('email', email.trim().toLowerCase())   // stored emails are lower-case (mig 097)
          .eq('is_active', true)
          .maybeSingle();

        if (userData) {
          return finishOrChallenge(buildUser(userData));
        }

        // Super admin may not be in society_users — check platform_admins (identity only: the
        // token may still owe a 2FA code, which strips is_platform_admin() rights — SEC-03).
        const isSA = await checkPlatformAdminIdentity();
        if (isSA) {
          const u: User = {
            id: authData.user.id,
            name: authData.user.user_metadata?.name || email.split('@')[0],
            email,
            role: 'admin',
            societyId: 'PLATFORM',
          };
          // H3 / slice B: if this platform admin has enrolled 2FA, require a TOTP (or recovery) code
          // before completing login. signInWithPassword's JWT is already active, so the
          // is_platform_admin()-gated verify RPCs work during the challenge. Recovery codes
          // (slice C) cover a lost authenticator.
          //
          // FAIL CLOSED: an unreadable enrolment state is not "not enrolled". This RPC is a single
          // request an attacker can block, poison or time out, and the account behind it is the most
          // privileged in the product — so a persistent failure refuses the login and drops the JWT
          // that signInWithPassword just minted, rather than trading the 2FA gate for availability.
          const mfaOn = await readPlatformMfaStatus();
          if (mfaOn === null) {
            await supabase.auth.signOut().catch(() => { /* session is refused regardless */ });
            return { status: 'failed', reason: 'mfa_status_unavailable' };
          }
          if (mfaOn) {
            pendingMfaRef.current = { user: { ...u, mfaEnabled: true } };
            return { status: 'mfa' };
          }
          setUser(u);
          setIsSuperAdmin(true);
          setAuthSession({ email: u.email, name: u.name, role: u.role, societyId: u.societyId, branchId: u.branchId });
          return { status: 'ok' };
        }

        // The password was right, but this login is neither an active society user nor a platform admin.
        // Do not leave the session signInWithPassword just minted in the browser (audit S-8), and do not
        // call it a wrong password (J-8). If the society_users read itself failed, that proves nothing
        // about the account — report the connection instead.
        await supabase.auth.signOut({ scope: 'local' }).catch(() => { /* session is refused regardless */ });
        const rowFailure = rowError ? classifyAuthError(rowError, online) : null;
        failure = rowFailure === null ? 'inactive' : rowFailure === 'credentials' ? 'service' : rowFailure;
      }
    } catch {
      // A thrown request (not a resolved error) is a connection problem, never a wrong password.
      failure = 'network';
    }

    // 2. (RETIRED — audit P0-1/P0-3, slice S3) The JWT-less verify_platform_admin fallback was
    //    removed. It granted super-admin with NO Supabase Auth session (localStorage only) and
    //    verified a PLAINTEXT password, and — having no JWT — the cross-tenant super-admin RPCs it
    //    unlocked ran as anon. Platform admins now sign in only via path 1 (real signInWithPassword
    //    → JWT), and checkSuperAdmin() derives from the verified session via is_platform_admin().
    //    Migration 020 gates those RPCs + revokes the anon EXECUTE grant; migration 022 (S4) dropped
    //    the verify_platform_admin RPC and the plaintext platform_admins.password column entirely.
    //    See docs/architecture/SUPER-ADMIN-AUTH-HARDENING.md.

    // 3. (RETIRED — P1-SEC-4) The legacy JWT-less app_login RPC path was removed.
    //    It established no Supabase Auth session, so under tenant RLS (P1-SEC-1b) it
    //    could never complete a usable login (W-1 already made it a dead-end that
    //    only told users to reset). Every active user is enrolled in Supabase Auth
    //    (jwt_less_legacy = 0), so path 1 covers them, and the app_login RPC — which
    //    verified plain-text passwords server-side — is dropped. A user whose Auth
    //    is somehow unavailable resets their password (enrolling them in Auth →
    //    path 1). `reason: 'password_reset_required'` is retained on LoginResult for
    //    the reset-flow messaging but is no longer emitted here.

    // 4. Demo users — ONLY on localhost (disabled in production for security)
    if (isLocalhost()) {
      await new Promise(resolve => setTimeout(resolve, 400));
      const found = demoUsers.find(u => u.email === email && u.password === password);
      if (found) {
        setUser(found.user);
        setAuthSession({
          email: found.user.email,
          name: found.user.name,
          role: found.user.role,
          societyId: found.user.societyId,
        });
        return { status: 'ok' };
      }
    }

    return { status: 'failed', reason: failure };
  };

  const logout = useCallback(async () => {
    try {
      const supabase = await getSupabase();
      await supabase.auth.signOut();
    } catch {
      // ignore — still clear local session
    }
    doLogout();
  }, [doLogout]);

  /**
   * Send password reset email.
   * Returns isEmailSent=true if Supabase Auth sent the email,
   * isEmailSent=false if the user isn't in Supabase Auth yet (contact admin path).
   */
  const sendPasswordReset = async (email: string): Promise<{ success: boolean; isEmailSent: boolean }> => {
    try {
      const supabase = await getSupabase();
      // First try Supabase Auth reset (works if user is in Supabase Auth)
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      // (No console logging here: the response and the address do not belong in a shared computer's console.)
      if (!error) {
        return { success: true, isEmailSent: true };
      }

      // If Supabase Auth fails (user might be on legacy plain-text auth),
      // try to sign them up in Supabase Auth first, then reset.
      // W-2: under tenant RLS this UNAUTHENTICATED society_users read resolves to
      // NULL (no JWT → get_current_society_id() is NULL), so `legacyUser` is null
      // and this legacy self-migration branch is inert. That is acceptable and
      // safer — it also closes an email-enumeration vector. Per the P1-SEC-1b
      // precondition every user is already on Supabase Auth, so no legacy user
      // reaches here; any straggler is handled via Admin reset (isEmailSent:false).
      if (error.message?.includes('Unable to process') || error.status === 500) {
        // Check if user exists in society_users (legacy auth) — RLS-gated (see W-2).
        const { data: legacyUser } = await supabase
          .from('society_users')
          .select('email, name')
          .eq('email', email.trim().toLowerCase())   // stored emails are lower-case (mig 097)
          .eq('is_active', true)
          .maybeSingle();

        if (legacyUser) {
          // User is on legacy auth — create in Supabase Auth with a temp password
          const tempPassword = `Temp_${crypto.randomUUID()}`;
          const { error: signUpError } = await supabase.auth.signUp({
            email,
            password: tempPassword,
            options: { data: { name: legacyUser.name } },
          });

          if (!signUpError) {
            // Now try reset again
            const { error: retryError } = await supabase.auth.resetPasswordForEmail(email, {
              redirectTo: `${window.location.origin}/reset-password`,
            });
            if (!retryError) {
              return { success: true, isEmailSent: true };
            }
          }

          // Even if Supabase Auth signup failed, the user can still use Admin reset
          return { success: true, isEmailSent: false };
        }
      }
    } catch {
      // network / unexpected — reported to the caller as "not sent" below
    }
    return { success: false, isEmailSent: false };
  };

  const hasPermission = (requiredRole: UserRole | UserRole[]): boolean => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    // auditor has same access as viewer (read-only)
    const effectiveRole = user.role === 'auditor' ? 'viewer' : user.role;
    const roles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
    return roles.includes(effectiveRole as UserRole) || roles.includes(user.role);
  };

  // SL-06: adopt the rbac permission model. Maps the current (legacy) role through
  // rbac.mapLegacyRole → PERMISSION_MATRIX. Additive — hasPermission is left untouched.
  const can = (permission: Permission): boolean => {
    if (!user) return false;
    // 211: a firm never locks, approves or deletes, whatever its role may do for the society's own staff.
    if (user.firm && (permission === 'lockPeriod' || permission === 'approve' || permission === 'delete')) return false;
    return rbacCan(user.role, permission);
  };

  // ECR-12 — TOTP 2FA enrolment. Enrol/confirm/disable only; login is NOT yet
  // gated on MFA (that is a later slice), so no existing user can be locked out.
  const enrollMfa = useCallback((): { secret: string; uri: string } => {
    const secret = generateSecret();
    return { secret, uri: otpauthUri(secret, user?.email || 'user') };
  }, [user]);

  const confirmMfa = useCallback(async (secret: string, code: string): Promise<MfaResult> => {
    if (!user) return { ok: false, reason: 'save-failed' };
    try {
      const supabase = await getSupabase();
      // Server verifies the code and stores the secret in the locked user_mfa
      // table (SECURITY DEFINER) — the client never writes the secret (ECR-12 s3).
      // Platform admins (not in society_users) use the parallel is_platform_admin()-gated RPC.
      const { data, error } = isSuperAdmin
        ? await supabase.rpc('platform_admin_mfa_enroll', { p_secret: secret, p_code: code })
        : await supabase.rpc('app_mfa_enroll', { p_email: user.email, p_secret: secret, p_code: code });
      if (error) return { ok: false, reason: 'save-failed' };
      if (data !== true) return { ok: false, reason: 'bad-code' };
    } catch {
      return { ok: false, reason: 'save-failed' };
    }
    setUser(u => (u ? { ...u, mfaEnabled: true } : u));
    return { ok: true };
  }, [user, isSuperAdmin]);

  const disableMfa = useCallback(async (code: string): Promise<MfaResult> => {
    if (!user) return { ok: false, reason: 'save-failed' };
    try {
      const supabase = await getSupabase();
      const { data, error } = isSuperAdmin
        ? await supabase.rpc('platform_admin_mfa_disable', { p_code: code })
        : await supabase.rpc('app_mfa_disable', { p_email: user.email, p_code: code });
      if (error) return { ok: false, reason: 'save-failed' };
      if (data !== true) return { ok: false, reason: 'bad-code' };
    } catch {
      return { ok: false, reason: 'save-failed' };
    }
    setUser(u => (u ? { ...u, mfaEnabled: false } : u));
    return { ok: true };
  }, [user, isSuperAdmin]);

  return (
    <AuthContext.Provider value={{ user, isAuthenticated: !!user, isSuperAdmin, isFirmLogin, login, verifyMfaCode, cancelMfa, logout, hasPermission, can, sendPasswordReset, enrollMfa, confirmMfa, disableMfa, adminResetMfa, generateRecoveryCodes, verifyRecoveryCode }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
