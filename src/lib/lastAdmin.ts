/**
 * A society must always keep one active admin — otherwise nobody can sign in to fix anything (2026-12-18: an only
 * admin switched off their own login). The database refuses it too (migration 209, guard_last_admin); this is the
 * same rule on screen, so the user is told before anything is sent.
 */
export interface AdminRow { id: string; role: string; isActive: boolean }

/** True when changing user `id` to `next` would leave the society without an active admin. */
export function removesLastAdmin(users: readonly AdminRow[], id: string, next: { role: string; isActive: boolean }): boolean {
  const cur = users.find(u => u.id === id);
  if (!cur || cur.role !== 'admin' || !cur.isActive) return false;   // was not an active admin
  if (next.role === 'admin' && next.isActive) return false;          // still is one
  return !users.some(u => u.id !== id && u.role === 'admin' && u.isActive);
}

/** The database's own refusal (migration 209) — its message starts with "last_admin:". */
export const isLastAdminRefusal = (message: string | undefined | null): boolean => /last_admin:/.test(message ?? '');
