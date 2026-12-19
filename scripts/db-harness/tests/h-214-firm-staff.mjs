#!/usr/bin/env node
// 214 · Firm Workspace phase 3 — the summary of a firm's societies, and its staff. Local throwaway database, rolled back.
//   node scripts/db-harness/harness.mjs apply supabase/migrations/214_firm_staff_and_overview.sql
//   node scripts/db-harness/tests/h-214-firm-staff.mjs
import { createHmac, randomUUID } from 'node:crypto';
import { inRollback } from '../lib.mjs';
import { seedTenantTables } from '../tenant-rows.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (v) => JSON.stringify(v)?.slice(0, 300);
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const totp = (secret) => {
  const bits = [...secret].map((ch) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};

await inRollback(async (tx) => {
  const q = async (sql, p) => (await tx.query(sql, p)).rows;
  const tag = randomUUID().slice(0, 8), mail = (n) => `${n}-${tag}@harness.test`;
  const owner = async () => { await tx.asOwner(); await tx.query(`select set_config('request.headers', '', true)`); };
  const asOwner = async (sql, p) => { await owner(); return q(sql, p); };
  const be = async (claims, tab) => { await tx.as(claims); await tx.query(`select set_config('request.headers', $1, true)`, [JSON.stringify(tab ? { 'x-society-id': tab } : {})]); };
  const fresh = async (email, session) => (await asOwner(`select public.custom_access_token_hook($1::jsonb) r`, [JSON.stringify({ claims: { email, session_id: session, role: 'authenticated' } })]))[0].r.claims;
  const call = async (sql, p) => { const r = await tx.attempt(`select ${sql} v`, p); return r.ok ? r.rows[0].v : { raised: r.error.message }; };
  /** A login made now; with 2FA passed unless told otherwise. */
  const signIn = async (email, mfa = true) => {
    const s = randomUUID(); await owner();
    await q(`insert into auth.sessions (id, created_at) values ($1, clock_timestamp())`, [s]);
    if (mfa) await q(`insert into public.mfa_verified_sessions (session_id, email) values ($1, $2)`, [s, email]);
    return s;
  };

  // ── fixtures: societies A, B (firm 1 writes / audits), C (firm 2), D (linked to nobody) ──
  const [A, B, C, D] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  for (const [s, n] of [[A, 'A'], [B, 'B'], [C, 'C'], [D, 'D']]) {
    await q(`insert into public.societies (id, name, registration_no, district, state) values ($1, $2, $3, 'x', 'hr')`, [s, `Harness ${n}`, `H214-${s}`]);
    await q(`insert into public.society_settings (id, society_id, name, "financialYear") values ($1, $1, $2, '2026-27') on conflict (id) do nothing`, [s, `Harness ${n}`]);
    await q(`insert into public.society_users (id, name, email, password, role, society_id, is_active) values ($1, $2, $3, '', 'admin', $4, true)`, [randomUUID(), n, mail('adm' + n), s]);
  }
  await seedTenantTables(tx, [A, B, C, D]);
  await q(`insert into public.firm_access_switch (id, enabled, note) values (true, true, 'harness') on conflict (id) do update set enabled = true`);
  const F = mail('firm'), F2 = mail('firm2'), S0 = mail('old'), X = mail('other');
  for (const e of [F, F2, S0, X]) await q(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), e]);
  const code = (await q(`select public.firm_admin_create('CA Firm', 'ca', $1, 'Firm Owner', 'x') c`, [F]))[0].c;
  const code2 = (await q(`select public.firm_admin_create('Other Firm', 'ca', $1, 'Other Owner', 'x') c`, [F2]))[0].c;
  await q(`select public.firm_admin_add_user($1, $2, 'Old Staff')`, [code, S0]);
  await q(`select public.firm_admin_add_user($1, $2, 'Other Staff')`, [code2, X]);
  await q(`update public.firm_users set mfa_enabled = true where email = any($1)`, [[F, F2, S0, X]]);
  for (const [c, s, k] of [[code, A, 'write'], [code, B, 'audit'], [code2, C, 'write']])
    await q(`insert into public.firm_society_links (firm_id, society_id, kind, approved_by) select id, $2, $3, 'harness' from public.firms where code = $1`, [c, s, k]);
  const idOf = async (e) => (await asOwner(`select id from public.firm_users where email = $1`, [e]))[0]?.id;
  const old = await idOf(S0), other = await idOf(X);
  const fo = await fresh(F, await signIn(F)), fo2 = await fresh(F2, await signIn(F2)), so = await fresh(S0, await signIn(S0)), admA = await fresh(mail('admA'), 's-a');

  console.log('The summary');
  await owner();
  // known figures in A: 4 entered this month (1 pending), 1 last month, 1 cancelled, 1 rejected; 2 open objections
  await q(`set local session_replication_role = replica`);
  const accs = (await q(`select id from public.accounts where society_id = $1 limit 1`, [A]))[0].id;
  await q(`delete from public.vouchers where society_id = any($1)`, [[A, B]]);
  const monthStart = (await q(`select ((date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') at time zone 'UTC')::text m`))[0].m;
  const v = (id, at, more = {}) => q(`insert into public.vouchers (id, society_id, "voucherNo", type, date, "debitAccountId", "creditAccountId", amount, "createdAt", "isDeleted", "approvalStatus") values ($1, $2, $1, 'journal', '2020-01-01', $3, $3, 98765, $4, $5, $6)`,
    [`${id}-${tag}`, A, accs, at, more.del ?? false, more.st ?? 'approved']);
  const now = (await q(`select (now() at time zone 'UTC')::text n`))[0].n;
  await v('v1', now); await v('v2', now, { st: 'pending' }); await v('v3', monthStart); await v('v4', now, { st: null });
  await q(`insert into public.vouchers (id, society_id, "voucherNo", type, date, "debitAccountId", "creditAccountId", amount, "createdAt") values ($1, $2, $1, 'journal', '2020-01-01', $3, $3, 1, $4::timestamp - interval '1 second')`, [`v5-${tag}`, A, accs, monthStart]);
  await v('v6', now, { del: true }); await v('v7', now, { st: 'rejected' });
  await q(`delete from public.audit_objections where society_id = $1`, [A]);
  for (const [i, st, del] of [[1, 'pending', false], [2, 'partial', false], [3, 'rectified', false], [4, 'pending', true]]) await q(`insert into public.audit_objections (id, society_id, status, "isDeleted", objection) values ($1, $2, $3, $4, 'गुप्त बात')`, [`o${i}-${tag}`, A, st, del]);
  await q(`set local session_replication_role = origin`);
  await be(fo, null);
  let r = await call('public.firm_society_overview()');
  const today = (await asOwner(`select (now() at time zone 'Asia/Kolkata')::date::text d`))[0].d;
  const a = r.societies?.find((x) => x.societyId === A);
  ok('the owner sees the two linked societies and no other', r.societies?.length === 2 && r.societies.every((x) => [A, B].includes(x.societyId)), J(r));
  ok('entered this month (from its first second, IST), not cancelled, not rejected', a?.monthEntries === 4, J(a));
  ok('last entry is the day it was typed in, not the voucher date', a?.lastEntry === today, J(a));
  ok('waiting for approval', a?.pending === 1, J(a)); ok('open objections: pending and partial', a?.objections === 2, J(a));
  ok('role and kind', a?.role === 'accountant' && r.societies.find((x) => x.societyId === B).role === 'auditor', J(r));
  ok('no entry at all comes first', r.societies?.[0]?.societyId === B && r.societies[0].lastEntry === null && r.societies[0].monthEntries === 0, J(r));
  ok('nothing but counts, dates, name and plan', Object.keys(a ?? {}).sort().join() === 'kind,lastEntry,monthEntries,name,objections,pending,plan,planEnd,planStatus,role,societyId' && !/98765|गुप्त/.test(JSON.stringify(r)), Object.keys(a ?? {}).join());
  await be(so, null); r = await call('public.firm_society_overview()'); ok('staff with no society: an empty list', r.societies?.length === 0, J(r));
  const refused = async (label, claims, want) => { await be(claims, null); const x = await call('public.firm_society_overview()'); ok(`${label}: refused`, want.test(x?.raised ?? ''), J(x)); };
  await refused("a society's Admin", admA, /firm_not_signed_in/);
  await refused('2FA still owed', { ...fo, mfa_pending: true }, /firm_not_signed_in/);
  await refused('a session that never passed 2FA', { ...fo, session_id: randomUUID() }, /firm_not_signed_in/);

  console.log('Only the owner manages staff, and only their own');
  const NEW = mail('asha');
  const rpc = (id, soc) => [['list', 'public.firm_staff_list()', []], ['invite', `public.firm_staff_invite('Asha', $1)`, [NEW]], ['cancel', 'public.firm_staff_invite_cancel($1)', [randomUUID()]],
    ['active', 'public.firm_staff_set_active($1, false)', [id]], ['access', 'public.firm_staff_set_access($1, $2, true)', [id, soc]], ['2fa', 'public.firm_staff_reset_2fa($1)', [id]]];
  for (const [who, claims, want] of [['staff (own row)', so, 'firm_not_owner'], ["a society's Admin", admA, 'firm_not_signed_in'], ['staff with a forged owner mark', { ...so, user_role: 'owner', role_in_firm: 'owner' }, 'firm_not_owner'], ['the owner without 2FA', { ...fo, mfa_pending: true }, 'firm_not_signed_in']]) {
    const out = []; for (const [n, sql, p] of rpc(old, A)) { await be(claims, null); const x = await call(sql, p); if (x?.raised !== want) out.push(`${n}: ${J(x)}`); }
    ok(`${who}: all six refused`, out.length === 0, out.join(' | '));
  }
  await tx.asAnon(); let bad = []; for (const [n, sql, p] of [...rpc(old, A), ['overview', 'public.firm_society_overview()', []]]) { const x = await call(sql, p); if (!/permission denied/.test(x?.raised ?? '')) bad.push(n); } ok('nobody signed in: refused', bad.length === 0, bad.join());
  bad = []; for (const id of [other, await idOf(F2), await idOf(F), randomUUID()]) for (const [n, sql, p] of rpc(id, A).slice(3)) { await be(fo, null); const x = await call(sql, p); if (x?.error !== 'staff_gone') bad.push(`${n}: ${J(x)}`); }
  ok("another firm's staff and owner, oneself, nobody: untouched", bad.length === 0, bad.join(' | '));
  bad = []; for (const s of [C, D, randomUUID()]) { await be(fo, null); const x = await call('public.firm_staff_set_access($1, $2, true)', [old, s]); if (x?.error !== 'society_gone') bad.push(J(x)); } ok("a society of another firm, or of none, cannot be given", bad.length === 0, bad.join());
  bad = []; for (const claims of [fo, so, admA]) for (const t of ['firm_staff_invites', 'firm_log', 'firm_users', 'firm_staff_access']) for (const sql of [`select * from public.${t}`, `insert into public.${t} default values`, `update public.${t} set ${{ firm_staff_access: 'granted_at = now()', firm_log: 'target = target' }[t] ?? 'id = id'}`, `delete from public.${t}`]) { await be(claims, null); const x = await tx.attempt(sql); if (x.ok || !/permission denied/.test(x.error.message)) bad.push(sql); }
  ok('the tables are closed to every login', bad.length === 0, bad.join(' | '));
  bad = []; for (const f of ['_firm_user()', `_firm_staff_of(null, '${old}')`, `_firm_staff_used('${old}')`, `_firm_end_sessions(null)`, `_firm_note(null, 'on', 'x')`, `_firm_staff_invite_by('x')`]) { await be(fo, null); const x = await tx.attempt(`select public.${f}`); if (x.ok || !/permission denied/.test(x.error.message)) bad.push(f); } ok('the inner functions too', bad.length === 0, bad.join());

  console.log('Access to a society');
  const open = async (email, s, soc) => { await be(await fresh(email, s), null); const x = await call('public.firm_open_society($1)', [soc]); const t = await fresh(email, s); await be(t, soc); return [x, t]; };
  const sOld = so.session_id;
  let [x] = await open(S0, sOld, A); ok('before: cannot open it', /firm_no_access/.test(x?.raised ?? ''), J(x));
  await be(fo, null); r = await call('public.firm_staff_set_access($1, $2, true)', [old, A]); ok('given', r.ok === true, J(r));
  let tok; [x, tok] = await open(S0, sOld, A); let n = await tx.attempt('select 1 from public.vouchers'); ok('opens it as accountant', x.role === 'accountant' && n.ok && n.rowCount > 0, J(x));
  r = await call('public.firm_society_overview()'); ok('and its summary shows that society only', r.societies?.length === 1 && r.societies[0].societyId === A, J(r));
  await be(fo, null); r = await call('public.firm_staff_list()'); ok('the list shows who has what', r.staff?.length === 1 && r.staff[0].societies.join() === A && r.staff[0].mfa === true && r.limit === 10, J(r));
  r = await call('public.firm_staff_set_access($1, $2, false)', [old, A]);
  await be(tok, A); n = await tx.attempt('select 1 from public.vouchers'); ok('taken away: the same token reads nothing', !n.ok && /firm_access_ended/.test(n.error.message), J(n.rows));
  await be(fo, null); await call('public.firm_staff_set_access($1, $2, true)', [old, A]); [x, tok] = await open(S0, sOld, A);

  console.log('Switching a user off and on');
  await be(fo, null); r = await call('public.firm_staff_set_active($1, false)', [old]); ok('off', r.ok === true, J(r));
  await be(tok, A); n = await tx.attempt('select 1 from public.vouchers'); ok('the same token reads nothing', !n.ok && /firm_access_ended/.test(n.error.message), J(n.rows));
  r = await call('public.firm_society_overview()'); ok('… and gets no summary', /firm_not_signed_in/.test(r.raised ?? ''), J(r));
  await be(fo, null); await call('public.firm_staff_set_active($1, true)', [old]);
  await be(tok, A); n = await tx.attempt('select 1 from public.vouchers'); ok('on again: the old session does not come back to life', !n.ok, J(n.rows));
  const s2 = await signIn(S0); [x] = await open(S0, s2, A); ok('… a new login with 2FA works, with the same societies', x.role === 'accountant', J(x));

  console.log('2FA reset');
  const lost = await signIn(S0); const tLost = await fresh(S0, lost);
  await asOwner(`insert into public.user_mfa (email, secret) values ($1, $2) on conflict (email) do update set secret = excluded.secret`, [S0, SECRET]);
  await q(`insert into public.user_mfa_recovery (email, code_hash) values ($1, 'x')`, [S0]);
  await be(fo, null); await tx.query(`select pg_sleep(0.01)`); r = await call('public.firm_staff_reset_2fa($1)', [old]); ok('reset', r.ok === true, J(r));
  const left = (await asOwner(`select (select count(*) from public.user_mfa where email = $1)::int + (select count(*) from public.user_mfa_recovery where email = $1)::int + (select count(*) from public.mfa_verified_sessions where email = $1)::int n`, [S0]))[0].n; ok('the authenticator, recovery codes and passed sessions are gone', left === 0, left);
  // now() is fixed inside one transaction: put the sessions clearly before and after the reset
  await q(`update auth.sessions set created_at = now() - interval '1 minute' where id = $1`, [lost]);
  for (const [label, c] of [['its old token', tLost], ['a renewed token', await fresh(S0, lost)]]) { await be(c, null); r = await call('public.firm_mfa_enroll($1, $2)', [SECRET, totp(SECRET)]); ok(`the browser on the lost phone cannot set up its own 2FA (${label})`, r.raised === 'firm_sign_in_again', J(r)); }
  const s3 = await signIn(S0, false); await be(await fresh(S0, s3), null);
  r = await call('public.firm_mfa_enroll($1, $2)', [SECRET, '000000']); ok('a wrong code does not enrol', r === false, J(r));
  r = await call('public.firm_mfa_enroll($1, $2)', [SECRET, totp(SECRET)]); ok('a new login sets it up', r === true, J(r));
  [x] = await open(S0, s3, A); ok('… and works', x.role === 'accountant', J(x));

  console.log('The invitation');
  await be(fo, null);
  for (const [label, nm, em, want] of [["a society user's address", 'Asha', mail('admA'), 'staff_email'], ["another firm's staff", 'Asha', X, 'staff_email'], ['one already in this firm', 'Asha', S0.toUpperCase(), 'staff_exists'], ['the owner', 'Asha', F, 'staff_exists'], ['a broken address', 'Asha', 'a@b', 'staff_email'], ['a link in the name', 'http://x.y', NEW, 'staff_name'], ['no name', '', NEW, 'staff_name']]) {
    r = await call('public.firm_staff_invite($1, $2)', [nm, em]); ok(`${label}: ${want}`, r.error === want, J(r));
  }
  const box = async (e) => asOwner(`select payload, status, society_id from public.notification_outbox where recipient = $1 and template_key = 'firm_staff_invite' order by created_at, id`, [e]);
  r = await call('public.firm_staff_invite($1, $2)', [' Asha ', ` ${NEW.toUpperCase()} `]); ok('invited', r.ok === true && !/[0-9a-f]{48}/.test(JSON.stringify(r)), J(r));
  const tok1 = (await box(NEW))[0].payload.token; ok('one mail, with the link, belonging to no society', /^[0-9a-f]{48}$/.test(tok1) && (await box(NEW)).length === 1 && (await box(NEW))[0].society_id === null);
  ok('nobody is added yet', (await idOf(NEW)) === undefined);
  await be(fo, null); r = await call('public.firm_staff_list()'); ok('it waits in the list; the link is not shown', r.invites?.[0]?.email === NEW && r.used === 2 && !JSON.stringify(r).includes(tok1), J(r));
  ok('the mail worker sends it although the address is not proved', (await asOwner(`select recipient from public.claim_outbox(50, 100000)`)).some((m) => m.recipient === NEW));
  await be(fo, null); r = await call('public.firm_staff_invite($1, $2)', ['Asha Devi', NEW]); const tok2 = (await box(NEW)).at(-1).payload.token === tok1 ? (await box(NEW))[0].payload.token : (await box(NEW)).at(-1).payload.token;
  await tx.asAnon(); ok('sent again: the first link is dead', (await call('public.firm_staff_invite_read($1)', [tok1])) === null && tok1 !== tok2);
  r = await call('public.firm_staff_invite_read($1)', [tok2]); ok('the new one shows the firm and the name', r?.firmName === 'CA Firm' && r.name === 'Asha Devi' && r.email === NEW && Object.keys(r).length === 4, J(r));
  await be(fo2, null); const inv = (await asOwner(`select id from public.firm_staff_invites where email = $1`, [NEW]))[0].id; await be(fo2, null);
  r = await call('public.firm_staff_invite_cancel($1)', [inv]); ok('another firm cannot withdraw it', r.error === 'staff_gone', J(r));
  await tx.asAnon();
  for (const [label, p, want] of [['a wrong link', ['0'.repeat(48), 'Asha', 'secret12'], 'bad_link'], ['no link', [null, 'Asha', 'secret12'], 'bad_link'], ['a short password', [tok2, 'Asha', '123'], 'password_short'], ['a bad name', [tok2, '<b>', 'secret12'], 'staff_name']]) { r = await call('public.firm_staff_invite_accept($1, $2, $3)', p); ok(`${label}: ${want}`, r.error === want, J(r)); }
  await asOwner(`update public.firm_staff_invites set expires_at = now() - interval '1 second' where id = $1`, [inv]); await tx.asAnon(); r = await call('public.firm_staff_invite_accept($1, $2, $3)', [tok2, 'Asha', 'secret12']); ok('after 7 days: bad_link', r.error === 'bad_link', J(r));
  await asOwner(`update public.firm_staff_invites set expires_at = now() + interval '1 day' where id = $1`, [inv]);
  await asOwner(`update public.firms set status = 'suspended' where code = $1`, [code]); await tx.asAnon(); r = await call('public.firm_staff_invite_accept($1, $2, $3)', [tok2, 'Asha', 'secret12']); ok('a suspended firm: bad_link', r.error === 'bad_link', J(r)); await asOwner(`update public.firms set status = 'active' where code = $1`, [code]);
  await tx.asAnon(); r = await call('public.firm_staff_invite_accept($1, $2, $3)', [tok2, 'Asha', 'secret12']); ok('accepted', r.ok === true && r.email === NEW, J(r));
  r = await call('public.firm_staff_invite_accept($1, $2, $3)', [tok2, 'Asha', 'secret12']); ok('once', r.error === 'bad_link', J(r));
  const u = (await asOwner(`select role, is_active, mfa_enabled, (select count(*)::int from public.firm_staff_access a where a.firm_user_id = x.id) acc, (select encrypted_password = extensions.crypt('secret12', encrypted_password) from auth.users where email = $1) pw, (select count(*)::int from public.society_users where email = $1) su from public.firm_users x where email = $1`, [NEW]))[0];
  ok('a staff user with that password, no 2FA yet, no society, no society login', u.role === 'staff' && u.is_active && !u.mfa_enabled && u.acc === 0 && u.pw === true && u.su === 0, J(u));
  const sN = await signIn(NEW, false); const tN = await fresh(NEW, sN); ok('the first login owes 2FA', tN.firm_user === true || tN.firm_user === 'true' ? tN.mfa_pending === true : false, J(tN));
  await be(tN, null); r = await call('public.firm_mfa_enroll($1, $2)', [SECRET, totp(SECRET)]); ok('… and sets it up', r === true, J(r));
  await be(await fresh(NEW, sN), null); r = await call('public.firm_society_overview()'); ok('… and sees an empty list', r.societies?.length === 0, J(r));
  n = await tx.attempt(`insert into public.society_users (name, email, password, role, society_id, is_active) values ('x', $1, '', 'admin', $2, true)`, [NEW, A]); ok('that address cannot become a society user', !n.ok);

  console.log('Limits');
  await be(fo, null); const K = mail('k'); const sends = []; for (let i = 0; i < 4; i++) { sends.push((await call('public.firm_staff_invite($1, $2)', ['Kiran', K])).error ?? 'ok'); const l = (await call('public.firm_staff_list()')).invites.find((z) => z.email === K); if (l) await call('public.firm_staff_invite_cancel($1)', [l.id]); }
  ok('3 mails a day to one address, also when withdrawn in between', sends.join() === 'ok,ok,ok,too_many_sends', sends.join());
  ok('a withdrawn invitation takes its unsent mail back', (await box(K)).filter((m) => m.status === 'pending').length === 0);
  await be(fo, null); const many = []; for (let i = 0; i < 9; i++) many.push((await call('public.firm_staff_invite($1, $2)', ['Many', mail('m' + i)])).error ?? 'ok');
  ok('10 staff, waiting ones included', many.join() === [...Array(8).fill('ok'), 'staff_limit'].join(), many.join());
  await call('public.firm_staff_set_active($1, false)', [old]); r = await call('public.firm_staff_invite($1, $2)', ['Many', mail('m9')]); ok('one switched off makes room', r.ok === true, J(r));
  r = await call('public.firm_staff_set_active($1, true)', [old]); ok('… and cannot come back while it is full', r.error === 'staff_limit', J(r));
  await asOwner(`select public.firm_access_set(false, 'harness')`); bad = []; for (const [nm, sql, p] of [...rpc(old, A), ['overview', 'public.firm_society_overview()', []]]) { await be(fo, null); const y = await call(sql, p); if (y?.raised !== 'firm_access_off') bad.push(nm); } ok('switch off: all of it is shut', bad.length === 0, bad.join());
  const log = await asOwner(`select action, count(*)::int n, bool_and(by_email = $1 or action = 'joined') by from public.firm_log group by 1`, [F]); ok('every step is in the log, by the owner', ['access_off', 'access_on', 'invite', 'invite_cancel', 'joined', 'off', 'on', 'reset_2fa'].every((k) => log.some((l) => l.action === k)) && log.every((l) => l.by), J(log));

  console.log('Speed');
  await q(`select public.firm_access_set(true, 'harness')`); await q(`set local session_replication_role = replica`);
  await q(`insert into public.vouchers (id, society_id, "voucherNo", type, date, "debitAccountId", "creditAccountId", amount, "createdAt") select 'big-' || g || '-' || $2, $1, 'big-' || g, 'journal', '2026-01-01', $3, $3, 1, now() from generate_series(1, 50000) g`, [A, tag, accs]);
  await q(`set local session_replication_role = origin`); await q('analyze public.vouchers'); await be(fo, null); const t0 = performance.now(); r = await call('public.firm_society_overview()'); const ms = performance.now() - t0;
  ok(`a society with 50,000 vouchers: ${Math.round(ms)} ms`, r.societies.some((z) => z.monthEntries === 50004) && ms < 1500, J(r));
});
console.log(`214 firm staff: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
