/**
 * Firm Workspace (migration 211): the calls the firm screens make. Every answer comes from a checked server function;
 * nothing here decides access. supabase-js RESOLVES a failed RPC as { data: null, error }, so `error` is read every time.
 */
import { getSupabase } from '@/lib/supabaseLazy';
import { firmClaims, isMfaPending } from '@/lib/auth/mfaPending';

export interface FirmStatus {
  name: string; email: string; role: 'owner' | 'staff'; firmName: string;
  mfaEnabled: boolean; mfaPending: boolean; active: boolean; accessOn: boolean;
  open: { societyId: string; role: 'accountant' | 'auditor' | 'viewer'; societyName: string; setup?: boolean } | null;
}
export interface FirmSociety { society_id: string; society_name: string; kind: 'write' | 'audit' }

/** null = this login is not a firm user; 'unreachable' = the question was not answered. */
export async function readFirmStatus(): Promise<FirmStatus | null | 'unreachable'> {
  try {
    const { data, error } = await (await getSupabase()).rpc('firm_my_status');
    return error ? 'unreachable' : (data as FirmStatus | null);
  } catch { return 'unreachable'; }
}

export async function listFirmSocieties(): Promise<FirmSociety[] | 'unreachable'> {
  try {
    const { data, error } = await (await getSupabase()).rpc('firm_my_societies');
    return error ? 'unreachable' : ((data ?? []) as FirmSociety[]);
  } catch { return 'unreachable'; }
}

/** New token for this session, so the hook reads its 2FA / open society again. */
async function renewToken(): Promise<string | null> {
  const { data, error } = await (await getSupabase()).auth.refreshSession();
  return error ? null : data.session?.access_token ?? null;
}

export type CodeResult = 'ok' | 'bad-code' | 'unreachable';
async function codeCall(fn: 'firm_mfa_enroll' | 'firm_mfa_verify' | 'firm_mfa_verify_recovery', args: Record<string, string>): Promise<CodeResult> {
  try {
    const { data, error } = await (await getSupabase()).rpc(fn, args);
    if (error) return 'unreachable';
    if (data !== true) return 'bad-code';
    const token = await renewToken();
    return token && !isMfaPending(token) ? 'ok' : 'unreachable';
  } catch { return 'unreachable'; }
}
export const enrollFirmMfa = (secret: string, code: string): Promise<CodeResult> => codeCall('firm_mfa_enroll', { p_secret: secret, p_code: code });
export const verifyFirmMfa = (code: string): Promise<CodeResult> => codeCall('firm_mfa_verify', { p_code: code });
export const verifyFirmRecovery = (code: string): Promise<CodeResult> => codeCall('firm_mfa_verify_recovery', { p_code: code });

export async function newFirmRecoveryCodes(code: string): Promise<string[] | null> {
  try {
    const { data, error } = await (await getSupabase()).rpc('firm_mfa_gen_recovery', { p_code: code });
    return error || !Array.isArray(data) ? null : (data as string[]);
  } catch { return null; }
}

/** Open one society: the server records it for this session, then the token is renewed with that society's role.
 *  'ok' only when the new token really names it. */
export async function openFirmSociety(societyId: string): Promise<{ ok: true; role: string; setup: boolean } | { ok: false; reason: 'no-access' | 'unreachable' }> {
  try {
    const { data, error } = await (await getSupabase()).rpc('firm_open_society', { p_society_id: societyId });
    if (error) return { ok: false, reason: /firm_(no_access|access_off|not_signed_in)/.test(error.message) ? 'no-access' : 'unreachable' };
    if (firmClaims(await renewToken()).societyId !== societyId) return { ok: false, reason: 'unreachable' };
    const d = data as { role: string; setup?: boolean };
    return { ok: true, role: d.role, setup: d.setup === true };
  } catch { return { ok: false, reason: 'unreachable' }; }
}
