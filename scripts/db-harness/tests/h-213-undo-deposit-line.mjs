#!/usr/bin/env node
// 213 · an unfinished deposit's passbook line can be taken back by whoever entered it — and nothing else can.
// Synthetic society; rolled back. Run after from-snapshot.mjs up + harness.mjs apply …/213_undo_deposit_line.sql
import { randomUUID } from 'node:crypto';
import { inRollback } from '../lib.mjs';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const msg = (r) => (r.ok ? `OK ${JSON.stringify(r.rows)} rows=${r.rowCount}` : r.error.message);
await inRollback(async (tx) => {
  const A = randomUUID(), B = randomUUID(), mail = (n) => `${n}-${A.slice(0, 8)}@harness.test`;
  for (const s of [A, B]) {
    await tx.query(`insert into public.societies (id, name, registration_no, district, state) values ($1, 'H', $2, 'x', 'hr')`, [s, s]);
    await tx.query(`insert into public.society_settings (id, society_id, name, "financialYear") values ($1, $1, 'H', '2026-27') on conflict (id) do nothing`, [s]);
  }
  for (const [n, role, s] of [['accountant', 'accountant', A], ['acc2', 'accountant', A], ['admin', 'admin', A], ['viewer', 'viewer', A], ['other', 'admin', B]])
    await tx.query(`insert into public.society_users (name, email, password, role, society_id, is_active) values ($1, $2, '', $3, $4, true)`, [n, mail(n), role, s]);
  const as = async (n, role = n) => { await tx.as({ email: mail(n), user_role: role }); await tx.query(`select set_config('request.headers', '', true)`); };
  const owner = async (sql, p) => { await tx.asOwner(); return (await tx.query(sql, p)).rows; };
  const line = async (voucherId) => { const id = randomUUID(); await tx.query(`insert into public.deposit_transactions (id, society_id, "depositAccountId", "txnType", amount, "voucherId") values ($1, $2, 'd', 'deposit', 500, $3)`, [id, A, voucherId]); return id; };
  const undo = (id) => tx.attempt(`select public.undo_deposit_line($1) as r`, [id]);
  const left = async (id) => (await owner(`select count(*)::int n from public.deposit_transactions where id = $1`, [id]))[0].n;

  // the defect: why a plain delete is not enough
  await as('accountant'); let id = await line('never-saved');
  let r = await tx.attempt(`delete from public.deposit_transactions where id = $1`, [id]);
  ok('the defect: an accountant\'s plain delete reports no error and removes nothing', r.ok && r.rowCount === 0 && await left(id) === 1, msg(r));

  for (const who of ['accountant', 'admin']) {
    await as(who); id = await line('never-saved'); r = await undo(id);
    ok(`${who}: a line whose voucher was never saved is removed`, r.ok && r.rows[0].r.status === 'removed' && await left(id) === 0, msg(r));
  }
  const log = (await owner(`select actor_email, before ->> 'amount' amt from public.audit_log where source = 'undo_deposit_line' order by created_at`));
  ok('each removal is in the audit trail, with who and what', log.length === 2 && log[0].actor_email === mail('accountant') && log[0].amt === '500', JSON.stringify(log));
  await as('accountant'); r = await undo(randomUUID()); ok('a line that never reached the cloud: not_found, no error', r.ok && r.rows[0].r.status === 'not_found', msg(r));

  const v = randomUUID(), vc = randomUUID();
  await owner(`insert into public.vouchers (id, society_id, type, date, amount, "isDeleted") values ($1, $3, 'receipt', '2026-06-10', 500, false), ($2, $3, 'receipt', '2026-06-10', 500, true)`, [v, vc, A]);
  await as('accountant'); id = await line(vc); r = await undo(id); ok('a line whose voucher is cancelled is removed', r.ok && await left(id) === 0, msg(r));
  await as('accountant'); id = await line(v); r = await undo(id); ok('a FINISHED deposit (voucher stands) is refused', /voucher_stands/.test(msg(r)) && await left(id) === 1, msg(r));
  await as('admin'); r = await undo(id); ok('… for the admin here too', !r.ok, msg(r));

  await as('accountant'); id = await line('never-saved');
  await as('acc2', 'accountant'); r = await undo(id); ok('another login\'s line is refused', /not_yours/.test(msg(r)), msg(r));
  await as('viewer'); r = await undo(id); ok('a viewer is refused', /role_cannot_write/.test(msg(r)), msg(r));
  await as('other', 'admin'); r = await undo(id); ok('another society sees nothing and removes nothing', r.ok && r.rows[0].r.status === 'not_found' && await left(id) === 1, msg(r));
  await tx.asAnon(); r = await undo(id); ok('not callable without a login', /permission denied/.test(msg(r)), msg(r));
  await owner(`update public.society_settings set "fyLocked" = true where society_id = $1`, [A]);
  await as('accountant'); r = await undo(id); ok('a locked year is refused', /fy_locked/.test(msg(r)), msg(r));
  await owner(`update public.society_settings set "fyLocked" = false where society_id = $1`, [A]);
  await owner(`update public.change_log set occurred_at = now() - interval '31 minutes' where row_id = $1`, [id]);
  await as('accountant'); r = await undo(id); ok('after 30 minutes it is refused', /too_old/.test(msg(r)), msg(r));

  // an outside firm's writing user (211)
  const F = mail('firm'), S = randomUUID();
  await owner(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), F]);
  const code = (await owner(`select public.firm_admin_create('F', 'ca', $1, 'Owner') c`, [F]))[0].c;
  await owner(`update public.firm_users set mfa_enabled = true where email = $1`, [F]);
  await owner(`insert into public.mfa_verified_sessions (session_id, email) values ($1, $2)`, [S, F]);
  await owner(`select public.firm_admin_link($1, $2, 'write', 'Secretary', 'v1')`, [code, A]); await owner(`select public.firm_access_set(true, 'harness')`);
  const tok = async () => (await owner(`select public.custom_access_token_hook($1::jsonb) r`, [JSON.stringify({ claims: { email: F, session_id: S, role: 'authenticated' } })]))[0].r.claims;
  await tx.as(await tok()); await tx.query('select public.firm_open_society($1)', [A]);
  const t = await tok(); await tx.as(t); await tx.query(`select set_config('request.headers', $1, true)`, [JSON.stringify({ 'x-society-id': A })]);
  id = await line('never-saved'); r = await tx.attempt(`delete from public.deposit_transactions where id = $1`, [id]); ok('firm: a plain delete is still refused', /firm_delete_refused/.test(msg(r)), msg(r));
  r = await undo(id); ok('firm: its own unfinished line is taken back', r.ok && r.rows[0].r.status === 'removed', msg(r));
  id = await line(v); r = await undo(id); ok('firm: a finished one is not', /voucher_stands/.test(msg(r)), msg(r));

  // PAN / Aadhaar cleared by an accountant
  await owner(`insert into public.member_identity (society_id, member_id, pan, aadhaar) values ($1, 'm1', 'ABCDE1234F', '1')`, [A]);
  await as('accountant');
  r = await tx.attempt(`delete from public.member_identity where society_id = $1 and member_id = 'm1'`, [A]); ok('the defect: an accountant\'s delete of PAN / Aadhaar removes nothing, no error', r.ok && r.rowCount === 0, msg(r));
  r = await tx.attempt(`update public.member_identity set pan = null, aadhaar = null where society_id = $1 and member_id = 'm1'`, [A]); ok('blanking the two fields works', r.ok && r.rowCount === 1, msg(r));
});
console.log(`213 undo deposit line: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
