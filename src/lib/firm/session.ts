/**
 * Firm Workspace (migration 211): WHICH SOCIETY THIS TAB SHOWS, told to the server with every request.
 *
 * All tabs share one Supabase session, so a token alone cannot say which society a tab is showing. A firm user's tab
 * therefore sends its own society id (x-society-id); the server refuses a tab whose society is not the one open in the
 * session, so a voucher typed for society A can never land in society B.
 *
 * Only for firm logins, and only to the database and file APIs: for a society login firmFetch IS fetch (same request,
 * no extra header), and Edge Functions — whose CORS lists do not allow the header — are closed to firms anyway.
 */
import { AUTH_SESSION_KEY } from '../authSession.ts';
import { firmCodeIn, firmMessage, isFirmBlock, type FirmBlockCode, type FirmCode } from './messages.ts';

// Set by AuthContext's restoreSession in its first render, before any data is asked for. Nothing runs when this file is
// loaded: lib/storage imports it, and that is bundled into an Edge Function, where there is no localStorage.
let tabSociety: string | null = null;
/** Sticky for the life of the page: signing out clears tabSociety while the books are still in memory, and an effect that
 *  runs in that moment would write them to the browser's cache (seen in the 2026-12 browser check). */
let firmPage = false;

/** The society this tab shows — null for every society login. Fixed for the life of the page: opening another reloads. */
export const tabSocietyId = (): string | null => tabSociety;
export const isFirmTab = (): boolean => tabSociety !== null;
export function setTabSociety(id: string | null): void { tabSociety = id; if (id) firmPage = true; }
/** A firm login was seen on this page: cached books are neither read nor written until it is loaded again. */
export function markFirmPage(): void { firmPage = true; }
export const cacheOff = (): boolean => firmPage;

// ── the block (covers the screen) and one-off refusals ──────────────────────────────────────────────────────────────
let block: FirmBlockCode | null = null;
const listeners = new Set<() => void>();
export const getFirmBlock = (): FirmBlockCode | null => block;
export const subscribeFirmBlock = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
let onRefusal: ((code: FirmCode) => void) | null = null;
/** The signed-in shell shows these as a toast. */
export function setFirmRefusalHandler(h: ((code: FirmCode) => void) | null): void { onRefusal = h; }

export function reportFirmCode(code: FirmCode): void {
  if (isFirmBlock(code)) {
    if (block) return;   // the first reason stays; only a reload clears it
    block = code;
    listeners.forEach((l) => l());
  } else onRefusal?.(code);
}

/** Another tab opened a different society: say so at once, before this tab tries anything. */
export function onAuthSessionStorage(key: string | null, value: string | null): void {
  if (key !== AUTH_SESSION_KEY || !tabSociety || !value) return;
  try {
    const next = JSON.parse(value) as { societyId?: string };
    if (next.societyId && next.societyId !== tabSociety) reportFirmCode('firm_other_society_open');
  } catch { /* not ours to judge — the server still checks every request */ }
}

export const firmFetch: typeof fetch = async (input, init) => {
  const sid = tabSociety;
  if (!sid) return fetch(input, init);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!/\/(rest|storage)\/v1\//.test(url)) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('x-society-id', sid);
  const res = await fetch(input, { ...init, headers });
  if (res.ok) return res;
  const body = await res.clone().text().catch(() => '');
  const code = firmCodeIn(body);
  if (!code) return res;
  reportFirmCode(code);
  // Pages put error.message in their own toast: give them the sentence, not the code.
  return new Response(body.split(code).join(firmMessage(code).description), { status: res.status, statusText: res.statusText, headers: { 'content-type': 'application/json' } });
};

// ── browser storage ─────────────────────────────────────────────────────────────────────────────────────────────────
const KEEP = [/^sb-.+-auth-token/, /^sahayata_language$/, /^sl_guide/, /^sl\.lastActivity$/, /^sahayata_entry_mode$/];

/** Opening a society: drop everything another society may have left in this browser (cached books, branches, users …).
 *  An allow-list, so a key nobody thought of is cleared, not kept. */
export function clearSocietyStorage(local: Storage, session: Storage): void {
  for (const k of Array.from({ length: local.length }, (_, i) => local.key(i))) if (k && !KEEP.some((r) => r.test(k))) local.removeItem(k);
  session.clear();
}
