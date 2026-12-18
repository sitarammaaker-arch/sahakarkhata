#!/usr/bin/env node
// 209 · the last active admin cannot be switched off / demoted / removed by an app login, and a one-admin society can
// unlock its own year with a reason. Synthetic society and users; everything is rolled back.
// Run after `harness.mjs up --dump <file>` and `harness.mjs apply supabase/migrations/209_last_admin_guard.sql`:
//   node scripts/db-harness/tests/h-209-last-admin.mjs
import { randomUUID } from 'node:crypto';
import { inRollback } from '../lib.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const msg = (r) => (r.ok ? `OK rows=${r.rowCount}` : r.error.message);

await inRollback(async (tx) => {
  const sid = randomUUID(), a = randomUUID(), b = randomUUID(), v = randomUUID();
  const mail = (n) => `${n}-${sid.slice(0, 8)}@harness.test`;
  const user = (id, n, role, active) => tx.query("insert into public.society_users (id, name, email, password, role, society_id, is_active) values ($1,$2,$3,'',$4,$5,$6)", [id, n, mail(n), role, sid, active]);
  const asA = () => tx.as({ email: mail('a'), user_role: 'admin', society_id: sid });
  const set = async (sql, params) => { await tx.asOwner(); await tx.query(sql, params); await asA(); };
  const upd = (cols, id) => tx.attempt(`update public.society_users set ${cols} where id = $1`, [id]);
  const unlock = (reason) => tx.attempt('select public.unlock_fy_single_admin($1) as r', [reason]);

  await tx.query("insert into public.societies (id, name, registration_no, district, state) values ($1, 'Harness 209', $2, 'x', 'hr')", [sid, 'H209-' + sid]);
  await tx.query('insert into public.society_settings (id, society_id, name, "financialYear", "fyLocked", "fyLockedAt", "fyLockedBy", "fyUnlockRequestedBy") values ($1, $1, \'Harness 209\', \'2026-27\', true, \'2026-12-17\', \'a\', $2)', [sid, mail('a')]);
  await user(a, 'a', 'admin', true); await user(b, 'b', 'admin', false); await user(v, 'v', 'viewer', true);

  await asA();
  let r = await upd('is_active = false', a); ok('only admin: switch-off refused', /last_admin:/.test(msg(r)), msg(r));
  r = await upd("role = 'viewer'", a); ok('only admin: demotion refused', /last_admin:/.test(msg(r)), msg(r));
  r = await tx.attempt('delete from public.society_users where id = $1', [a]); ok('only admin: delete refused', /last_admin:/.test(msg(r)), msg(r));
  r = await upd("name = 'A2'", a); ok('only admin: rename allowed', r.ok && r.rowCount === 1, msg(r));
  r = await upd('is_active = false', v); ok('a viewer can be switched off', r.ok && r.rowCount === 1, msg(r));

  r = await unlock(' x '); ok('unlock: reason required', /reason_required/.test(msg(r)), msg(r));
  await set('update public.society_users set is_active = true where id = $1', [b]);
  r = await unlock('galti se lock hua'); ok('unlock: refused while a second admin exists', /second_admin_exists/.test(msg(r)), msg(r));
  await set('update public.society_users set is_active = false where id = $1', [b]);
  r = await unlock('galti se lock hua'); ok('unlock: one admin with a reason', r.ok && r.rows[0].r.status === 'unlocked', msg(r));
  r = await unlock('galti se lock hua'); ok('unlock: second call says not locked', /not_locked/.test(msg(r)), msg(r));
  await tx.asOwner();
  const s = (await tx.query('select "fyLocked" l, "fyLockedAt" as at, "fyUnlockRequestedBy" q from public.society_settings where society_id = $1', [sid])).rows[0];
  ok('settings are unlocked and the old request is cleared', s.l === false && s.at === null && s.q === null, JSON.stringify(s));
  const log = (await tx.query("select actor_email, reason, before ->> 'fyLockedAt' as at from public.audit_log where society_id = $1 and entity_type = 'society'", [sid])).rows;
  ok('one audit row: who, why, what was locked', log.length === 1 && log[0].actor_email === mail('a') && log[0].reason === 'galti se lock hua' && log[0].at === '2026-12-17', JSON.stringify(log));

  await tx.as({ email: mail('v'), user_role: 'viewer', society_id: sid });
  r = await unlock('koshish karta hoon'); ok('unlock: a non-admin is refused', /admin_only/.test(msg(r)), msg(r));
  await tx.asAnon();
  r = await unlock('koshish karta hoon'); ok('unlock: not callable without a login', !r.ok && /permission denied/.test(msg(r)), msg(r));

  await set('update public.society_users set is_active = true where id = $1', [b]);
  r = await upd('is_active = false', a); ok('two admins: one may switch off their own login', r.ok && r.rowCount === 1, msg(r));
  await tx.asOwner();
  r = await upd('is_active = false', b); ok('SQL Editor / support is not blocked', r.ok && r.rowCount === 1, msg(r));
});
console.log(`209 last admin: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
