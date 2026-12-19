#!/usr/bin/env node
// 212 · Firm Workspace phase 2 — who may link a firm, what a firm may do in a society it sets up, removal, consent.
// Runs beside h-211 (which proves section 5 of the plan again with 212 in place). Same local throwaway database, rolled
// back at the end.
//
//   node scripts/db-harness/harness.mjs apply supabase/migrations/211_firm_workspace.sql supabase/migrations/212_firm_links_and_invites.sql
//   node scripts/db-harness/tests/h-212-firm-links.mjs
import { randomUUID } from 'node:crypto';
import { inRollback } from '../lib.mjs';
import { seedTenantTables } from '../tenant-rows.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const msg = (r) => (r.ok ? `OK rows=${r.rowCount} ${JSON.stringify(r.rows?.[0] ?? null)?.slice(0, 300)}` : `${r.error.code} ${r.error.message}`);

await inRollback(async (tx) => {
  const q = async (sql, p) => (await tx.query(sql, p)).rows;
  const tag = randomUUID().slice(0, 8);
  const mail = (n) => `${n}-${tag}@harness.test`;
  const A = randomUUID(), C = randomUUID();
  const token = async (email, session) => (await q(`select public.custom_access_token_hook($1::jsonb) r`, [JSON.stringify({ claims: { email, session_id: session, role: 'authenticated' } })]))[0].r.claims;
  const be = async (claims, tab) => { await tx.as(claims); await tx.query(`select set_config('request.headers', $1, true)`, [JSON.stringify(tab ? { 'x-society-id': tab } : {})]); };
  const owner = async () => { await tx.asOwner(); await tx.query(`select set_config('request.headers', '', true)`); };
  const asOwner = async (sql, p) => { await owner(); return q(sql, p); };
  /** One RPC: its jsonb answer, or { raised } when it refused with an error. */
  const call = async (sql, p) => { const r = await tx.attempt(`select ${sql} v`, p); return r.ok ? r.rows[0].v : { raised: r.error.message }; };

  const setup = async () => (await call('public.firm_my_status()')).open?.setup;

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const [s, n] of [[A, 'A'], [C, 'C']]) {
    await q(`insert into public.societies (id, name, registration_no, district, state) values ($1, $2, $3, 'x', 'hr')`, [s, `Harness ${n}`, `H212-${s}`]);
    await q(`insert into public.society_settings (id, society_id, name, "financialYear") values ($1, $1, $2, '2026-27') on conflict (id) do nothing`, [s, `Harness ${n}`]);
  }
  for (const [n, sid, role, active] of [['admin', A, 'admin', true], ['sec', A, 'secretary', true], ['acc', A, 'accountant', true], ['offadmin', A, 'admin', false], ['cadmin', C, 'admin', true]])
    await q(`insert into public.society_users (id, name, email, password, role, society_id, is_active) values ($1, $2, $3, '', $4, $5, $6)`, [randomUUID(), n, mail(n), role, sid, active]);
  const { tables, unseeded } = await seedTenantTables(tx, [A, C]);
  ok(`fixtures (${tables.length} tables)`, unseeded.length === 0, unseeded.join());
  await q(`insert into public.firm_access_switch (id, enabled, note) values (true, true, 'harness') on conflict (id) do update set enabled = true`);
  const F = mail('firm'), G = mail('staff'), F2 = mail('firm2');
  for (const e of [F, G, F2]) await q(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), e]);
  const [code] = (await q(`select public.firm_admin_create('CA Firm', 'ca', $1, 'Firm Owner', 'x') c`, [F])).map((x) => x.c);
  const [code2] = (await q(`select public.firm_admin_create('Other Firm', 'advocate', $1, 'Other Owner', 'x') c`, [F2])).map((x) => x.c);
  await q(`select public.firm_admin_add_user($1, $2, 'Firm Staff')`, [code, G]);
  await q(`update public.firm_users set mfa_enabled = true where email = any($1)`, [[F, G, F2]]);
  const session = async (e) => { const s = randomUUID(); await owner(); await q(`insert into public.mfa_verified_sessions (session_id, email) values ($1, $2)`, [s, e]); return s; };
  const SF = await session(F), SG = await session(G), SF2 = await session(F2);
  const fresh = async (e, s) => { await owner(); return token(e, s); };
  const login = (n) => fresh(mail(n), 's-' + n);
  const open = async (e, s, sid) => { await be(await fresh(e, s), null); await tx.query('select public.firm_open_society($1)', [sid]); const t = await fresh(e, s); await be(t, sid); return t; };

  // ── 1. only the society's own Admin links a firm ──────────────────────────────────────────────────────────────────
  console.log('A firm can never link itself');
  const LINK = `public.society_firm_link($1, $2, 'draft-1')`;
  const liveLinks = async () => (await asOwner(`select count(*)::int n from public.firm_society_links where status = 'active'`))[0].n;
  const refuseAll = async (who, claims, tab) => {
    const res = {};
    for (const [k, sql, p] of [['lookup', 'public.society_firm_lookup($1)', [code]], ['link', LINK, [code, 'write']], ['remove', 'public.society_firm_remove($1)', [randomUUID()]]]) { await be(claims, tab); res[k] = await call(sql, p); }
    ok(`${who}: look up, link and remove refused`, Object.values(res).every((r) => r.raised === 'firm_not_admin'), JSON.stringify(res));
  };
  const f0 = await fresh(F, SF);
  await refuseAll('firm owner, no society open', f0, null);
  await refuseAll('firm owner, claiming a society in the header', f0, C);
  await refuseAll('firm owner with a forged admin role in the token', { ...f0, user_role: 'admin', firm_society_id: C }, C);
  await refuseAll('firm owner token without the firm mark', { ...f0, firm_user: undefined, user_role: 'admin' }, C);
  await refuseAll('firm staff', await fresh(G, SG), C);
  await refuseAll("the society's secretary", await login('sec'), null);
  await refuseAll("the society's accountant", await login('acc'), null);
  await refuseAll('an Admin who was switched off', await login('offadmin'), null);
  await refuseAll('an Admin who still owes a 2FA code', { ...(await login('admin')), mfa_pending: true }, null);
  await tx.asAnon();
  let r = await tx.attempt(`select ${LINK}`, [code, 'write']); ok('nobody signed in: refused', !r.ok && /permission denied/.test(msg(r)), msg(r));
  for (const [who, claims] of [['firm', f0], ['society Admin', await login('admin')]]) {
    const out = [];
    for (const t of ['firms', 'firm_users', 'firm_society_links', 'firm_consents', 'firm_consent_texts', 'firm_society_invites', 'firm_code_tries', 'firm_staff_access', 'firm_access_switch'])
      for (const sql of [`select * from public.${t}`, `insert into public.${t} default values`, `delete from public.${t}`]) { await be(claims, null); const x = await tx.attempt(sql); if (x.ok || !/permission denied/.test(x.error.message)) out.push(`${sql}: ${msg(x)}`); }
    for (const f of [`_firm_by_code('x','y')`, `_firm_send_invite('${randomUUID()}')`, `_firm_owner()`, `_firm_society_admin()`, `_firm_in_setup('x')`, `firm_admin_link('a','b','write','abc','v')`, `_firm_bearer_email_ok('x@y.zz')`]) { await be(claims, null); const x = await tx.attempt(`select * from public.${f}`); if (x.ok || !/permission denied/.test(x.error.message)) out.push(`${f}: ${msg(x)}`); }
    ok(`${who}: the firm tables and inner functions are closed`, out.length === 0, '\n      ' + out.join('\n      '));
  }
  ok('still no link anywhere', await liveLinks() === 0);

  console.log("The society's Admin links a firm");
  const admin = await login('admin');
  await be(admin, null);
  let v = await call('public.society_firm_lookup($1)', [` ${code.toLowerCase().replace(/(....)/, '$1-')} `]);
  ok('the code (any case, spaces, dashes) shows the firm and the wording', v.ok && v.firmName === 'CA Firm' && v.consent.write.version === 'draft-1' && v.consent.audit.hi.length > 50 && !v.linked && !v.wroteBefore, JSON.stringify(v).slice(0, 200));
  v = await call('public.society_firm_lookup($1)', ['Harness C']); ok('a name finds nothing', v.error === 'code_not_found');
  v = await call(`public.society_firm_link($1, 'write', 'old-words')`, [code]); ok('consent to other wording than shown: refused', v.error === 'consent_outdated', JSON.stringify(v));
  v = await call(LINK, [code, 'admin']); ok('no third kind of access', v.error === 'bad_kind', JSON.stringify(v));
  v = await call(LINK, [code, 'write']); ok('linked', v.ok === true, JSON.stringify(v));
  const linkA = v.linkId;
  v = await call(LINK, [code, 'audit']); ok('the same firm cannot also audit', v.error === 'already_linked', JSON.stringify(v));
  const row = (await asOwner(`select society_id::text s, kind, route, approved_email e, approved_by b, setup_until from public.firm_society_links where id = $1`, [linkA]))[0];
  ok("it is the Admin's own society, by the Admin's name", row.s === A && row.route === 'society' && row.e === mail('admin') && row.b === 'admin' && row.setup_until === null, JSON.stringify(row));
  const con = (await asOwner(`select action, version, by_email, text_hi, society_id::text s from public.firm_consents where link_id = $1`, [linkA]));
  ok('consent record: who, when, version and the words themselves', con.length === 1 && con[0].action === 'granted' && con[0].version === 'draft-1' && con[0].by_email === mail('admin') && con[0].text_hi.includes('समिति') && con[0].s === A, JSON.stringify(con).slice(0, 200));
  let tA = await open(F, SF, A); ok('the firm opens it as accountant', tA.user_role === 'accountant' && tA.firm_society_id === A);
  await refuseAll('the firm, with the society open as accountant', tA, A);
  r = await tx.attempt(`update public.accounts set "openingBalance" = 5 where id = '3301'`); ok('opening balance in a society that has an Admin: still refused', /firm_opening_refused/.test(msg(r)), msg(r));
  ok('no setup window here', (await setup()) === false);
  r = await tx.attempt(`select public.society_firm_list()`); ok("the firm cannot read the society's list of firms", /firm_not_admin/.test(msg(r)), msg(r));

  console.log('The list and the removal');
  await be(await login('sec'), null); v = await call('public.society_firm_list()');
  ok('the Secretary sees the list but may not change it', v.links?.length === 1 && v.canChange === false && v.accessOn === true, JSON.stringify(v));
  await be(await login('acc'), null); v = await call('public.society_firm_list()'); ok('an accountant does not', v.raised === 'firm_not_admin');
  await be(await login('cadmin'), null); v = await call('public.society_firm_list()'); ok("another society's Admin sees nothing of it", v.links?.length === 0, JSON.stringify(v));
  v = await call('public.society_firm_remove($1)', [linkA]); ok('… and cannot remove it', v.error === 'not_linked', JSON.stringify(v));
  await asOwner('update public.firm_access_switch set enabled = false');
  await be(admin, null); v = await call(LINK, [code2, 'audit']); ok('switch off: no new link', v.error === 'access_off', JSON.stringify(v));
  v = await call('public.society_firm_remove($1, $2)', [linkA, 'काम पूरा']); ok('switch off: removal still works', v.ok === true, JSON.stringify(v));
  await asOwner('update public.firm_access_switch set enabled = true');
  await be(tA, A);
  const after = [await tx.attempt('select * from public.vouchers'), await tx.attempt(`insert into public.customers (id, society_id, name) values ('z', $1, 'x')`, [A]), await tx.attempt('select public.firm_open_society($1)', [A])];
  ok('removed: the same token reads nothing, writes nothing, opens nothing', /firm_access_ended/.test(msg(after[0])) && /firm_access_ended/.test(msg(after[1])) && /firm_no_access/.test(msg(after[2])), after.map(msg).join(' | '));
  const end = (await asOwner(`select action, by_email, reason, route from public.firm_consents where link_id = $1 order by id`, [linkA]));
  ok('the removal is on record', end.length === 2 && end[1].action === 'ended' && end[1].by_email === mail('admin') && end[1].reason === 'काम पूरा' && end[1].route === 'society', JSON.stringify(end));
  const al = (await asOwner(`select action, actor_email from public.audit_log where society_id = $1 and source = 'firm' and action in ('link', 'unlink')`, [A]));
  ok("link and removal are in the society's audit log", al.length === 2 && al.every((x) => x.actor_email === mail('admin')), JSON.stringify(al));
  await be(admin, null); v = await call('public.society_firm_lookup($1)', [code]); ok('the Admin is told that this firm wrote these books before', v.wroteBefore === true && v.linked === false);
  v = await call(LINK, [code, 'audit']); ok('linked again for audit', v.ok === true, JSON.stringify(v));
  await be(tA, A); r = await tx.attempt('select * from public.vouchers'); ok('… which does not revive the old session', /firm_access_ended/.test(msg(r)), msg(r));
  tA = await open(F, SF, A); ok('… and opens as auditor', tA.user_role === 'auditor');
  r = await tx.attempt(`insert into public.audit_objections select * from jsonb_populate_record((select o from public.audit_objections o limit 1), jsonb_build_object('id', 'aud-ok'))`); ok('an audit firm can still file an objection', r.ok, msg(r));
  await be(admin, null);
  for (let i = 0; i < 11; i++) v = await call('public.society_firm_lookup($1)', ['F00000000' + i]);
  ok('after 10 wrong codes in an hour the next is refused', v.error === 'too_many_tries', JSON.stringify(v));
  v = await call(LINK, [code2, 'audit']); ok('… even a right one', v.error === 'too_many_tries', JSON.stringify(v));

  // ── 2. a firm sets up a new society ───────────────────────────────────────────────────────────────────────────────
  console.log('A firm sets up a new society');
  const N = randomUUID(), B = mail('bearer');
  const chart = [{ id: '3301', name: 'Cash', type: 'asset', openingBalance: 0 }, { id: '3302', name: 'Bank', type: 'asset' }, { id: '4407', name: 'Income', type: 'income' }];
  const CREATE = 'public.firm_create_society($1, $2, $3, $4, $5, $6)';
  const args = (id, over = {}) => [id, JSON.stringify({ name: 'नई समिति', registration_no: `NEW-${id}`, district: 'Karnal', state: 'Haryana', financial_year: '2026-27', plan: 'pro', ...over.soc }),
    JSON.stringify({ financialYear: '2026-27', societyType: 'pacs', plan: 'pro', is_locked: true, fyLocked: true, trial_ends_at: '2099-01-01', society_id: A, ...over.set }), JSON.stringify(over.acc ?? chart.map((a) => ({ ...a, society_id: A }))), over.name ?? 'श्री सचिव', over.email ?? B];
  for (const [who, e, s] of [['firm staff', G, SG]]) { await be(await fresh(e, s), null); v = await call(CREATE, args(N)); ok(`${who}: refused`, v.raised === 'firm_not_owner', JSON.stringify(v)); }
  await be(admin, null); v = await call(CREATE, args(N)); ok("a society's Admin: refused", v.raised === 'firm_not_signed_in', JSON.stringify(v));
  await be({ ...f0, mfa_pending: true }, null); v = await call(CREATE, args(N)); ok('the owner without 2FA: refused', v.raised === 'firm_not_signed_in', JSON.stringify(v));
  await be({ ...f0, session_id: randomUUID() }, null); v = await call(CREATE, args(N)); ok('the owner in a session that never passed 2FA: refused', v.raised === 'firm_not_owner', JSON.stringify(v));
  await be(f0, null);
  for (const [label, a, want] of [
    ["an existing society's id", args(A), 'bad_request'], ["a society login's email as the office-bearer", args(N, { email: mail('acc') }), 'bearer_email'],
    ["the firm's own email", args(N, { email: F }), 'bearer_email'], ['a broken email', args(N, { email: 'x@y' }), 'bearer_email'],
    ['a link in the society name', args(N, { soc: { name: 'see http://evil.example' } }), 'bad_names'], ['a line break in the name', args(N, { name: 'a\nb' }), 'bad_names'],
    ["another society's registration number", args(N, { soc: { registration_no: ` h212-${A} ` } }), 'registration_exists'], ['no accounts', args(N, { acc: [] }), 'bad_request'],
  ]) { v = await call(CREATE, a); ok(`${label}: ${want}`, v.error === want, JSON.stringify(v)); }
  v = await call(CREATE, args(N)); ok('created', v.ok === true && v.societyId === N, JSON.stringify(v));
  ok('the answer does not carry the invitation token', !/[0-9a-f]{48}/.test(JSON.stringify(v)));
  const made = (await asOwner(`select s.plan, s.is_locked, s."fyLocked" l, s.trial_ends_at t, s.society_id sid, s."societyType" ty, (select count(*)::int from public.accounts a where a.society_id = $1) acc, (select count(*)::int from public.society_users u where u.society_id::text = $1) users from public.society_settings s where s.id = $1`, [N]))[0];
  ok('rows land in the new society; plan, trial and locks sent by the browser are ignored', made.sid === N && made.acc === 3 && made.users === 0 && made.ty === 'pacs' && made.plan !== 'pro' && !made.is_locked && !made.l && !made.t, JSON.stringify(made));
  const L = (await asOwner(`select kind, setup_until > now() + interval '29 days' and setup_until <= now() + interval '30 days' d30 from public.firm_society_links where society_id = $1`, [N]))[0];
  ok('a writing link for 30 days', L.kind === 'write' && L.d30 === true, JSON.stringify(L));
  const outbox = async () => asOwner(`select recipient, payload, status from public.notification_outbox where society_id = $1 and template_key = 'firm_society_invite'`, [N]);
  let ob = await outbox(); const tok1 = ob[0]?.payload.token;
  ok('one mail, to the office-bearer', ob.length === 1 && ob[0].recipient === B && /^[0-9a-f]{48}$/.test(tok1), JSON.stringify(ob));
  const claimed = (await q(`select recipient from public.claim_outbox(50, 1000)`)).map((x) => x.recipient); ok('the mail worker sends it although the address is not proved yet', claimed.includes(B), claimed.join());

  const t = await open(F, SF, N);
  ok('the firm opens it as accountant', t.user_role === 'accountant');
  const leak = [];
  for (const tb of ['notification_outbox', 'email_verifications', 'firm_society_invites']) { const x = await tx.attempt(`select * from public.${tb}`); if (x.ok && x.rowCount) leak.push(tb); }
  for (const f of ['society_email_log()', 'firm_my_desk()', 'firm_my_status()', 'firm_my_societies()']) { const x = await tx.attempt(`select * from public.${f}`); if (x.ok && JSON.stringify(x.rows).includes(tok1)) leak.push(f); }
  ok('the firm can read the token nowhere', leak.length === 0, leak.join());
  let seen = 0; for (const tb of tables) { const x = await tx.attempt(`select count(*)::int n from public."${tb}" where society_id::text <> $1`, [N]); if (x.ok) seen += x.rows[0].n; }
  ok(`${tables.length} tables: nothing of any other society`, seen === 0, String(seen));

  console.log('The opening-balance window');
  ok('the pages are told the window is open', (await setup()) === true);
  r = await tx.attempt(`update public.accounts set "openingBalance" = 500, "openingBalanceType" = 'debit' where id = '3301'`); ok('opening balance: entered', r.ok && r.rowCount === 1, msg(r));
  v = await call(`public.sync_account_opening_event('3301')`); ok('… in the journal too', v.status === 'appended', JSON.stringify(v));
  r = await tx.attempt(`insert into public.accounts (id, society_id, name, type, "openingBalance") values ('n-1', $1, 'Share capital', 'liability', 500)`, [N]); ok('a new account with one', r.ok, msg(r));
  r = await tx.attempt(`insert into public.accounts (id, society_id, name, type, "openingBalance") values ('n-2', $1, 'x', 'asset', 500)`, [A]); ok('not into another society', !r.ok, msg(r));
  await be(t, A); r = await tx.attempt(`update public.accounts set "openingBalance" = 1 where id = '3301'`); ok('a tab showing another society: refused', /firm_other_society_open/.test(msg(r)), msg(r)); await be(t, N);
  const closed = [];
  for (const [label, sql, p] of [
    ['delete an account', `delete from public.accounts where id = '3302'`], ['lock the year', `update public.society_settings set "fyLocked" = true`], ['change settings', `update public.society_settings set name = 'x'`],
    ['add a user', `insert into public.society_users (name, email, password, role, society_id, is_active) values ('x', $1, '', 'admin', $2, true)`, [mail('sneak'), N]],
    ['add an admin by RPC', `select public.app_add_society_user($1, 'secret12', 'x', 'admin', $2, true)`, [mail('sneak'), N]], ['register as admin', `select public.app_register_admin($1, 'secret12', 'x', $2)`, [mail('sneak'), N]],
    ['delete a customer', `delete from public.customers`], ['extend the window', `update public.firm_society_links set setup_until = now() + interval '1 year'`],
  ]) { await be(t, N); const x = await tx.attempt(sql, p); if (x.ok && x.rowCount > 0) closed.push(`${label}: ${msg(x)}`); }
  ok('the window opens nothing else (delete, lock, settings, users, longer window)', closed.length === 0, '\n      ' + closed.join('\n      '));
  v = await call('public.society_invite_accept($1, $2, $3, true, $4)', [tok1, 'x y', 'secret12', 'draft-1']); ok("the firm's own session cannot accept, even holding the token", v.error === 'firm_session', JSON.stringify(v));
  r = await tx.attempt(`select public.register_society($1, $2, 'secret12', 'x', '{}', '{}', '[]') v`, [N, mail('sneak')]); ok('nor register over it', r.ok && r.rows[0].v.ok === false, msg(r));

  console.log('View only after 30 days');
  await asOwner(`update public.firm_society_links set setup_until = now() - interval '1 second' where society_id = $1`, [N]);
  await be(t, N); r = await tx.attempt('select * from public.accounts'); ok('the old token stops at once', /firm_token_stale/.test(msg(r)), msg(r));
  const tv = await open(F, SF, N); ok('it opens as viewer', tv.user_role === 'viewer');
  r = await tx.attempt('select count(*)::int n from public.accounts'); ok('the books are readable', r.ok && r.rows[0].n === 4, msg(r));
  ok('the window is closed', (await setup()) === false);
  // one row per table for N, then try to write every table
  await owner(); await seedTenantTables(tx, [N]); await be(tv, N);
  const open3 = ['audit_log', 'error_log', 'feedback'];   // every role records its own actions; the other two take rows from anyone, signed in or not
  const wrote = [];
  for (const tb of tables) {
    if (open3.includes(tb)) continue;
    for (const [k, sql] of [['update', `update public."${tb}" set society_id = society_id`], ['delete', `delete from public."${tb}"`], ['insert', `insert into public."${tb}" select * from jsonb_populate_record(null::public."${tb}", (select to_jsonb(z) || jsonb_build_object('id', null) from public."${tb}" z limit 1) - 'id' || jsonb_build_object('society_id', '${N}'::text))`]]) {
      const x = await tx.attempt(sql);
      if (x.ok && x.rowCount > 0) wrote.push(`${tb} ${k}`);
      else if (!x.ok && k === 'insert' && !/row-level security|permission denied|firm_view_only|direct_write_refused/.test(x.error.message)) wrote.push(`${tb} insert not refused by a rule: ${x.error.message}`);
    }
  }
  ok(`${tables.length - open3.length} tables: no insert, update or delete`, wrote.length === 0, '\n      ' + wrote.join('\n      '));
  v = await call(`public.sync_account_opening_event('3301', 100)`); ok('no opening journal', /role_cannot_write|firm_opening_refused/.test(v.raised ?? ''), JSON.stringify(v));
  const posts = [];
  for (const sql of [`public.post_voucher('{}', '[]', '{}')`, `public.save_pending_voucher('{}', '[]')`, `public.edit_voucher('{}', '[]', 'x')`, `public.cancel_voucher('x', 'r', 'x')`]) { const x = await call(sql); if (!/role_cannot|not_allowed|cannot/.test(x?.raised ?? '')) posts.push(`${sql}: ${JSON.stringify(x)}`); }
  ok('no posting', posts.length === 0, posts.join());

  console.log('Sending the invitation again');
  await be(f0, null); v = await call('public.firm_my_desk()');
  ok('the owner sees the code and the waiting society', v.code === code && v.waiting.length === 1 && v.waiting[0].viewOnly === true && v.waiting[0].bearerEmail === B && !JSON.stringify(v).includes(tok1), JSON.stringify(v).slice(0, 300));
  await be(await fresh(F2, SF2), null); v = await call('public.firm_invite_resend($1, $2)', [N, mail('thief')]); ok('another firm cannot redirect it', v.error === 'not_waiting', JSON.stringify(v));
  await be(f0, null); v = await call('public.firm_invite_resend($1, $2)', [N, mail('acc')]); ok("not to a society login's address", v.error === 'bearer_email', JSON.stringify(v));
  const B2 = mail('bearer2'); v = await call('public.firm_invite_resend($1, $2, $3)', [N, B2.toUpperCase(), 'श्री प्रबंधक']); ok('to a corrected address', v.ok === true, JSON.stringify(v));
  ob = await outbox(); const tok2 = ob.find((x) => x.recipient === B2)?.payload.token;
  await tx.asAnon(); v = await call('public.society_invite_read($1)', [tok1]); ok('the first link is dead', v === null, JSON.stringify(v));
  v = await call('public.society_invite_accept($1, $2, $3, true, $4)', [tok1, 'x y', 'secret12', 'draft-1']); ok('… and cannot be accepted', v.error === 'bad_link', JSON.stringify(v));
  await be(f0, null); await call('public.firm_invite_resend($1)', [N]); v = await call('public.firm_invite_resend($1)', [N]); ok('at most 3 mails a day', v.error === 'too_many_sends', JSON.stringify(v));
  ob = await outbox(); const tok = ob.filter((x) => x.recipient === B2 && x.status === 'pending')[0].payload.token;
  ok('a mail still waiting with a dead link is taken back', ob.filter((x) => x.status === 'pending').length === 1 && tok !== tok2);

  // ── 3. the office-bearer joins ────────────────────────────────────────────────────────────────────────────────────
  console.log('The office-bearer joins');
  await asOwner(`update public.firm_society_links set setup_until = now() + interval '3 days' where society_id = $1`, [N]);
  await q(`update public.subscriptions set period_start = now() - interval '27 days', period_end = now() + interval '3 days' where society_id = $1`, [N]);
  const t2 = await open(F, SF, N); ok('(the firm is working in it)', t2.user_role === 'accountant');
  await owner(); await tx.asAnon();
  v = await call('public.society_invite_read($1)', [tok]); ok('the link shows the society, the firm and the wording', v?.societyName === 'नई समिति' && v.firmName === 'CA Firm' && v.email === B2 && v.consent.version === 'draft-1', JSON.stringify(v));
  for (const [label, a, want] of [['a wrong token', ['0'.repeat(48), 'x y', 'secret12', true, 'draft-1'], 'bad_link'], ['no answer about the firm', [tok, 'x y', 'secret12', null, null], 'choose_firm'],
    ['a short password', [tok, 'x y', '123', true, 'draft-1'], 'password_short'], ['other wording', [tok, 'x y', 'secret12', true, 'v0'], 'consent_outdated']]) {
    v = await call('public.society_invite_accept($1, $2, $3, $4, $5)', a); ok(`${label}: ${want}`, v.error === want, JSON.stringify(v));
  }
  await asOwner(`update public.firm_society_invites set expires_at = now() - interval '1 minute' where email = $1`, [B2]); await tx.asAnon();
  v = await call('public.society_invite_accept($1, $2, $3, true, $4)', [tok, 'x y', 'secret12', 'draft-1']); ok('an expired link: bad_link', v.error === 'bad_link', JSON.stringify(v));
  await asOwner(`update public.firm_society_invites set expires_at = now() + interval '1 day' where email = $1`, [B2]);

  await tx.query('savepoint decline'); await tx.asAnon();
  v = await call('public.society_invite_accept($1, $2, $3, false)', [tok, 'श्री प्रबंधक', 'secret12']); ok('joining WITHOUT the firm', v.ok === true, JSON.stringify(v));
  await be(t2, N); r = await tx.attempt('select * from public.accounts'); ok('… shuts the firm out at once, same token', /firm_access_ended/.test(msg(r)), msg(r));
  const dec = (await asOwner(`select action from public.firm_consents where society_id = $1 order by id`, [N])).map((x) => x.action); ok('… and is on record', dec.join() === 'setup,declined', dec.join());
  await tx.query('rollback to savepoint decline');

  await tx.query('savepoint other'); await owner();
  await q(`insert into public.society_users (name, email, password, role, society_id, is_active) values ('x', $1, '', 'admin', $2, true)`, [mail('byhand'), N]);
  await be(t2, N); r = await tx.attempt(`update public.accounts set "openingBalance" = 9 where id = '3301'`); ok('a user appears any other way: the firm drops to view only at once', /firm_token_stale/.test(msg(r)), msg(r));
  await tx.query('rollback to savepoint other');

  await owner(); await tx.asAnon();
  v = await call('public.society_invite_accept($1, $2, $3, true, $4)', [tok, 'श्री प्रबंधक', 'secret12', 'draft-1']); ok('joining WITH the firm', v.ok === true && v.email === B2, JSON.stringify(v));
  v = await call('public.society_invite_accept($1, $2, $3, true, $4)', [tok, 'x y', 'secret12', 'draft-1']); ok('the link works once', v.error === 'bad_link', JSON.stringify(v));
  const ad = await fresh(B2, 's-b2'); ok('the office-bearer is the Admin', ad.user_role === 'admin' && !ad.firm_user, JSON.stringify(ad));
  const us = await asOwner(`select email, role from public.society_users where society_id = $1`, [N]); ok('… and the only user', us.length === 1 && us[0].role === 'admin', JSON.stringify(us));
  await be(t2, N);
  r = await tx.attempt(`update public.accounts set "openingBalance" = 9 where id = '3301'`); ok('opening balance: closed to the firm at that moment, same token', /firm_opening_refused/.test(msg(r)), msg(r));
  r = await tx.attempt(`insert into public.customers (id, society_id, name) values ('c-9', $1, 'x')`, [N]); ok('… ordinary work goes on', r.ok, msg(r));
  const rec = await asOwner(`select action, by_email, version, text_hi is not null w from public.firm_consents where society_id = $1 order by id`, [N]);
  ok('consent record: set up by the firm, then granted by the Admin', rec.length === 2 && rec[0].action === 'setup' && rec[0].by_email === F && rec[1].action === 'granted' && rec[1].by_email === B2 && rec[1].version === 'draft-1' && rec[1].w, JSON.stringify(rec));
  const sub = (await asOwner(`select plan, round(extract(epoch from period_end - now()) / 86400)::int d, seats_limit from public.subscriptions where society_id = $1`, [N]))[0]; ok('the 30-day trial starts with the Admin', sub.plan === 'trial' && sub.d === 30, JSON.stringify(sub));
  const mails = await asOwner(`select template_key from public.notification_outbox where recipient = $1 and template_key <> 'firm_society_invite'`, [B2]); ok('no second "confirm your email" mail', mails.length === 0, JSON.stringify(mails));
  await be(ad, null); v = await call('public.society_firm_list()'); ok('the new Admin sees the firm', v.links?.[0]?.status === 'active' && v.canChange === true, JSON.stringify(v));
  v = await call('public.society_firm_remove($1)', [v.links[0].id]); ok('… and can remove it', v.ok === true, JSON.stringify(v));
  await be(t2, N); r = await tx.attempt('select * from public.accounts'); ok('… at once', /firm_access_ended/.test(msg(r)), msg(r));

  console.log('Limits');
  await be(await fresh(F2, SF2), null); const many = [];
  for (let i = 0; i < 6; i++) { const id = randomUUID(); many.push(await call(CREATE, args(id, { email: mail('b' + i) }))); }
  ok('at most 5 societies waiting per firm', many.slice(0, 5).every((x) => x.ok) && many[5].error === 'too_many_waiting', JSON.stringify(many.map((x) => x.error ?? x.ok ?? x.raised)));
  await asOwner(`select public.firm_access_set(false, 'harness')`); await be(f0, null); v = await call('public.firm_my_desk()'); ok('switch off: the firm side is shut', v.raised === 'firm_access_off', JSON.stringify(v));
});
console.log(`212 firm links: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
