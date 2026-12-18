#!/usr/bin/env node
// 211 · Firm Workspace phase 1 — the security checks of section 5 of docs/plans/FIRM-WORKSPACE-PLAN.md, on the local
// throwaway database. Three synthetic societies: A (the firm writes), B (the firm audits), C (not linked). EVERY public
// table with society_id gets one row per society, so "0 rows" is never an empty table. Tokens are made by the real
// custom_access_token_hook; requests carry the tab's x-society-id header as PostgREST passes it. Rolled back at the end.
//
//   node scripts/db-harness/from-snapshot.mjs up [--defs …] && node scripts/db-harness/harness.mjs apply supabase/migrations/211_firm_workspace.sql
//   node scripts/db-harness/tests/h-211-firm-workspace.mjs
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inRollback } from '../lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const SRC = resolve(ROOT, 'src');
register('data:text/javascript,' + encodeURIComponent(`
  import { existsSync } from 'node:fs'; import { fileURLToPath, pathToFileURL } from 'node:url'; import { resolve as PR } from 'node:path';
  const SRC = ${JSON.stringify(SRC)}; const EXTS = ['.ts', '.tsx', '.js', '.mjs', '.json'];
  export async function resolve(spec, ctx, next) {
    if (spec.startsWith('@/')) { const b = PR(SRC, spec.slice(2)); for (const q of [b + '.ts', b + '.tsx', b + '/index.ts', b]) if (existsSync(q)) return { url: pathToFileURL(q).href, shortCircuit: true }; }
    if (spec.startsWith('.') && !EXTS.some((e) => spec.endsWith(e))) { for (const q of [spec + '.ts', spec + '/index.ts']) { const u = new URL(q, ctx.parentURL); if (existsSync(fileURLToPath(u))) return { url: u.href, shortCircuit: true }; } }
    return next(spec, ctx);
  }`));
const imp = (p) => import(pathToFileURL(resolve(SRC, p)).href);
const { buildPostVoucherPayload, buildEditVoucherPayload, buildStockDocumentPayload } = await imp('lib/ledger/postVoucherClient.ts');
const { voucherPostingLines, voucherEventMeta } = await imp('lib/ledger/voucherEvent.ts');
const { buildEvent } = await imp('lib/ledger/event.ts');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const msg = (r) => (r.ok ? `OK rows=${r.rowCount}` : `${r.error.code} ${r.error.message}`);
const totp = (secret) => {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((c) => abc.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(t).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

await inRollback(async (tx) => {
  const q = async (sql, p) => (await tx.query(sql, p)).rows;
  const tag = randomUUID().slice(0, 8);
  const mail = (n) => `${n}-${tag}@harness.test`;
  const A = randomUUID(), B = randomUUID(), C = randomUUID();
  const NAME = { [A]: 'A', [B]: 'B', [C]: 'C' };

  // ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const s of [A, B, C]) {
    await q(`insert into public.societies (id, name, registration_no, district, state) values ($1, $2, $3, 'x', 'hr')`, [s, `Harness ${NAME[s]}`, `H211-${s}`]);
    await q(`insert into public.society_settings (id, society_id, name, "financialYear") values ($1, $1, $2, '2026-27') on conflict (id) do nothing`, [s, `Harness ${NAME[s]}`]);
  }
  const addUser = async (n, sid, role, active = true) => q(`insert into public.society_users (id, name, email, password, role, society_id, is_active) values ($1, $2, $3, '', $4, $5, $6)`, [randomUUID(), n, mail(n), role, sid, active]);
  await addUser('admin', A, 'admin'); await addUser('acc', A, 'accountant'); await addUser('view', A, 'viewer'); await addUser('aud', A, 'auditor');
  await addUser('sec', A, 'secretary'); await addUser('off', A, 'accountant', false); await addUser('badmin', B, 'admin'); await addUser('cadmin', C, 'admin');
  // every tenant table: one synthetic row per society (FKs and triggers off, CHECKs on)
  const tables = (await q(`select c.relname t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like 'firm%'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'society_id' and not a.attisdropped) order by 1`)).map((r) => r.t);
  await q('set local session_replication_role = replica');
  const unseeded = [];
  for (const t of tables) {
    if (['society_users', 'society_settings'].includes(t)) continue;
    const cols = await q(`select a.attname n, format_type(a.atttypid, null) ty, a.attnotnull nn, a.atthasdef d, a.attidentity <> '' ide from pg_attribute a where a.attrelid = ('public.' || quote_ident($1))::regclass and a.attnum > 0 and not a.attisdropped`, [t]);
    const checks = (await q(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid = ('public.' || quote_ident($1))::regclass and contype = 'c'`, [t])).map((r) => r.d).join('\n');
    for (const s of [A, B, C]) {
      const row = {};
      for (const c of cols) {
        if (c.n === 'society_id') { row[c.n] = s; continue; }
        if (c.ide || (c.n === 'id' && c.d && /int/.test(c.ty)) || (!c.nn) || (c.d && c.n !== 'id')) continue;
        const en = new RegExp(`\\(*"?${c.n}"? = ANY \\(ARRAY\\['([^']+)'`).exec(checks) ?? new RegExp(`\\(*"?${c.n}"? = '([^']+)'`).exec(checks);
        row[c.n] = en ? en[1] : /uuid/.test(c.ty) ? randomUUID() : /json/.test(c.ty) ? {} : /\[\]/.test(c.ty) ? [] : /bool/.test(c.ty) ? false
          : /int|numeric|double|real/.test(c.ty) ? 1 : /timestamp|date/.test(c.ty) ? '2026-06-10' : c.n === 'role' ? 'bank.main' : `h${randomUUID().slice(0, 12)}`;
      }
      if (t === 'financial_years') Object.assign(row, { fy_label: '2026-27', start_date: '2026-04-01', end_date: '2027-03-31', status: 'open' });
      if (t === 'vouchers') Object.assign(row, { date: '2026-06-10', type: 'journal' });
      if (t === 'notification_outbox') Object.assign(row, { recipient: `${randomUUID()}@harness.test`, template_key: 'weekly_digest' });
      if (t === 'partner_commissions') row.status = 'no_rule';
      const r = await tx.attempt(`insert into public."${t}" (${Object.keys(row).map((k) => `"${k}"`).join(', ')}) select ${Object.keys(row).map((k) => `x."${k}"`).join(', ')} from jsonb_populate_record(null::public."${t}", $1::jsonb) x`, [JSON.stringify(row)]);
      if (!r.ok && !/duplicate key/.test(r.error.message)) unseeded.push(`${t}: ${r.error.message}`);
    }
  }
  for (const s of [A, B, C]) {
    for (const [id, name, type] of [['3301', 'Cash', 'asset'], ['4407', 'Income', 'income'], ['4101', 'Sales', 'income'], ['5101', 'Purchases', 'expense']])
      await q(`insert into public.accounts (id, society_id, name, type) select $1, $2, $3, $4 where not exists (select 1 from public.accounts where id = $1 and society_id::text = $2::text)`, [id, s, name, type]);
    await q(`insert into public.stock_items (id, society_id, name, unit, "currentStock") values ($1, $2, 'Item', 'kg', 10)`, [`it-${s}`, s]).catch((e) => unseeded.push(`stock_items: ${e.message}`));
  }
  await q('set local session_replication_role = origin');
  ok(`every tenant table has rows for all three societies (${tables.length} tables)`, unseeded.length === 0, '\n      ' + [...new Set(unseeded)].slice(0, 12).join('\n      '));

  // ── logins, as the browser gets them ──────────────────────────────────────────────────────────────────────────────
  const token = async (email, session) => (await q(`select public.custom_access_token_hook($1::jsonb) r`, [JSON.stringify({ claims: { email, session_id: session, role: 'authenticated' } })]))[0].r.claims;
  const be = async (claims, tab) => { await tx.as(claims); await tx.query(`select set_config('request.headers', $1, true)`, [JSON.stringify(tab ? { 'x-society-id': tab } : {})]); };
  const owner = async () => { await tx.asOwner(); await tx.query(`select set_config('request.headers', '', true)`); };
  const asOwner = async (sql, p) => { await owner(); return q(sql, p); };
  const visible = async (t) => tx.attempt(`select count(*)::int n, count(*) filter (where society_id::text <> $1)::int other from public."${t}"`, [A]);

  // ── 2FA, both ways of the email rule, setup by SQL ────────────────────────────────────────────────────────────────
  console.log('Login, 2FA, one email = one side');
  const S1 = randomUUID(), S2 = randomUUID();
  const F = mail('firm'), G = mail('staff');
  for (const e of [F, G]) await q(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), e]);
  let r = await tx.attempt(`select public.firm_admin_create('CA Firm', 'ca', $1, 'Owner')`, [mail('nologin')]);
  ok('a firm user needs an Auth login first', /login/.test(msg(r)), msg(r));
  const code = (await q(`select public.firm_admin_create('CA Firm', 'ca', $1, 'Firm Owner', 'not a public servant') c`, [F]))[0].c;
  await q(`select public.firm_admin_add_user($1, $2, 'Firm Staff')`, [code, G]);
  r = await tx.attempt(`insert into public.firm_users (firm_id, email, name, role) select id, $2, 'x', 'staff' from public.firms where code = $1`, [code, mail('acc')]);
  ok('a society email cannot become a firm user', /समिति के login/.test(msg(r)), msg(r));
  r = await tx.attempt(`insert into public.society_users (name, email, password, role, society_id, is_active) values ('x', $1, '', 'viewer', $2, true)`, [F.toUpperCase(), A]);
  ok('a firm email cannot become a society user (any letter case)', /firm के login/.test(msg(r)), msg(r));
  r = await tx.attempt(`update public.society_users set email = $1 where email = $2`, [F, mail('view')]);
  ok('… nor by changing an email', /firm के login/.test(msg(r)), msg(r));
  r = await tx.attempt(`insert into public.platform_admins (email, name) values ($1, 'x')`, [F]);
  ok('… nor a platform admin', /firm के login/.test(msg(r)), msg(r));
  await q(`select public.firm_admin_link($1, $2, 'write', 'Secretary A', 'v1')`, [code, A]);
  await q(`select public.firm_admin_link($1, $2, 'audit', 'Secretary B', 'v1')`, [code, B]);
  r = await tx.attempt(`select public.firm_admin_link($1, $2, 'audit', 'Secretary A', 'v1')`, [code, A]);
  ok('one firm cannot both write and audit one society', /one_live/.test(msg(r)), msg(r));

  let t0 = await token(F, S1);
  ok('a firm login without 2FA: pending, no role, no society', t0.firm_user === true && t0.mfa_pending === true && !t0.user_role && !t0.firm_society_id, JSON.stringify(t0));
  await be(t0, A);
  r = await tx.attempt('select * from public.firm_my_societies()'); ok('… and it sees no society', r.ok && r.rowCount === 0, msg(r));
  r = await tx.attempt('select public.firm_open_society($1)', [A]); ok('… and opens none', /firm_not_signed_in/.test(msg(r)), msg(r));
  r = await tx.attempt('select public.firm_mfa_enroll($1, $2) v', [SECRET, '000000']); ok('a wrong first code does not enrol', r.ok && r.rows[0].v === false, msg(r));
  r = await tx.attempt('select public.firm_mfa_enroll($1, $2) v', [SECRET, totp(SECRET)]); ok('first enrolment with the right code', r.ok && r.rows[0].v === true, msg(r));
  await owner();
  t0 = await token(F, S1); ok('after the code this session is verified', t0.mfa_pending === false && !t0.firm_society_id, JSON.stringify(t0));
  const other = await token(F, randomUUID()); ok('another login session of the same user still owes a code', other.mfa_pending === true);
  await be(other, A);
  r = await tx.attempt('select public.firm_mfa_enroll($1, $2) v', [SECRET, totp(SECRET)]); ok('a session that owes a code cannot replace the authenticator', /not authorized/.test(msg(r)), msg(r));
  r = await tx.attempt('select public.firm_mfa_verify($1) v', [totp(SECRET)]); ok('… and passes with the right code', r.ok && r.rows[0].v === true, msg(r));
  await be(t0, null);
  r = await tx.attempt('select public.firm_mfa_gen_recovery($1) v', [totp(SECRET)]); const rec = r.rows?.[0]?.v; ok('recovery codes', rec?.length === 8, msg(r));
  const S3 = randomUUID(); await owner(); await be(await token(F, S3), null);
  r = await tx.attempt('select public.firm_mfa_verify_recovery($1) v', [rec[0]]); ok('a recovery code passes once', r.ok && r.rows[0].v === true, msg(r));
  r = await tx.attempt('select public.firm_mfa_verify_recovery($1) v', [rec[0]]); ok('… not twice', r.ok && r.rows[0].v === false, msg(r));

  // ── the switch is off after the migration ─────────────────────────────────────────────────────────────────────────
  await asOwner('update public.firm_access_switch set enabled = false');
  await be(t0, null);
  r = await tx.attempt('select public.firm_open_society($1)', [A]); ok('switch off: no society opens', /firm_access_off/.test(msg(r)), msg(r));
  await asOwner(`select public.firm_access_set(true, 'harness')`);

  // ── opening ───────────────────────────────────────────────────────────────────────────────────────────────────────
  await be(t0, null);
  r = await tx.attempt('select * from public.firm_my_societies()'); ok('the chooser lists A and B, not C', r.ok && r.rows.map((x) => x.society_id).sort().join() === [A, B].sort().join(), msg(r));
  r = await tx.attempt('select public.firm_open_society($1)', [C]); ok('an unlinked society does not open', /firm_no_access/.test(msg(r)), msg(r));
  r = await tx.attempt('select public.firm_open_society($1)', [A]); ok('A opens', r.ok, msg(r));
  await be(t0, A);
  r = await tx.attempt('select count(*)::int n from public.vouchers'); ok('before the token is renewed nothing is readable', /firm_token_stale/.test(msg(r)), msg(r));
  await owner();
  const tA = await token(F, S1);
  ok('the new token: A, accountant', tA.firm_society_id === A && tA.user_role === 'accountant', JSON.stringify(tA));

  // ── check 1 + 2: every tenant table ───────────────────────────────────────────────────────────────────────────────
  console.log('Checks 1 and 2 — every tenant table, A open, B linked too, C not linked');
  const bad = [], parity = [], inconclusive = []; let seen = 0, ins = 0;
  const PUBLIC_INSERT = new Set(['error_log', 'feedback']);   // open by design (a6-tenant-isolation.mjs); never readable
  for (const t of tables) {
    await be({ email: mail('acc'), user_role: 'accountant', session_id: 'x', role: 'authenticated' }, null);
    const a = await visible(t);
    await be(tA, A);
    const f = await visible(t);
    if (f.ok && f.rows[0].other > 0) bad.push(`${t}: reads ${f.rows[0].other} foreign row(s)`);
    if (f.ok && f.rows[0].n > 0) seen++;
    if (t !== 'society_users' && (a.ok !== f.ok || (a.ok && a.rows[0].n !== f.rows[0].n))) parity.push(`${t}: accountant ${a.ok ? a.rows[0].n : 'refused'}, firm ${f.ok ? f.rows[0].n : msg(f)}`);
    for (const s of [B, C]) {
      let w = await tx.attempt(`update public."${t}" set society_id = society_id where society_id::text = $1`, [s]);
      if (w.ok && w.rowCount > 0) bad.push(`${t}: updated ${w.rowCount} row(s) of ${NAME[s]}`);
      w = await tx.attempt(`delete from public."${t}" where society_id::text = $1`, [s]);
      if (w.ok && w.rowCount > 0) bad.push(`${t}: deleted ${w.rowCount} row(s) of ${NAME[s]}`);
      await owner();
      const row = (await q(`select to_jsonb(x) j from public."${t}" x where society_id::text = $1 limit 1`, [s]))[0]?.j;
      if (!row) { inconclusive.push(`${t}: no sample`); continue; }
      const idc = (await q(`select data_type ty, is_identity i from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'id'`, [t]))[0];
      if (idc) { if (/int/.test(idc.ty)) delete row.id; else row.id = randomUUID(); }
      const cols = Object.keys(row).map((k) => `"${k}"`).join(', ');
      await be(tA, A);
      w = await tx.attempt(`insert into public."${t}" (${cols}) select ${cols} from jsonb_populate_record(null::public."${t}", $1::jsonb)`, [JSON.stringify(row)]);
      if (w.ok) { if (!PUBLIC_INSERT.has(t)) bad.push(`${t}: inserted a row for ${NAME[s]}`); }
      else if (w.error.code === '42501') ins++;
      else inconclusive.push(`${t}: insert for ${NAME[s]} → ${msg(w)}`);
    }
  }
  ok(`no table gives or takes a row of B or C (${tables.length} tables; ${seen} show A's rows; ${ins} foreign inserts refused by access rules)`, bad.length === 0, '\n      ' + bad.join('\n      '));
  ok('inside A the firm reads exactly what A\'s own accountant reads', parity.length === 0, '\n      ' + parity.slice(0, 20).join('\n      '));
  ok('no inconclusive table', inconclusive.length === 0, '\n      ' + inconclusive.slice(0, 20).join('\n      '));
  await be(tA, A);
  r = await tx.attempt('select id::text from public.societies'); ok('societies: only A', r.ok && r.rows.map((x) => x.id).join() === A, msg(r));
  r = await tx.attempt('select id::text from public.society_users where society_id::text <> $1', [A]); ok('society_users: nobody of B or C', r.ok && r.rowCount === 0, msg(r));
  await owner();
  for (const s of [A, B, C]) await q(`insert into storage.objects (bucket_id, name) values ('voucher-docs', $1), ('member-photos', $1)`, [`${s}/v/bill.pdf`]);
  await be(tA, A);
  r = await tx.attempt('select name from storage.objects'); ok('files: only A\'s bill and photo', r.ok && r.rowCount === 2 && r.rows.every((x) => x.name.startsWith(A)), msg(r));
  r = await tx.attempt(`insert into storage.objects (bucket_id, name) values ('voucher-docs', $1)`, [`${B}/v/x.pdf`]); ok('files: none into B', !r.ok, msg(r));
  r = await tx.attempt(`delete from storage.objects`); ok('files: none deleted', !r.ok || r.rowCount === 0, msg(r));
  await be(tA, null);
  r = await tx.attempt('select count(*)::int n from public.vouchers'); ok('a request that does not say which society gets 0 rows', r.ok && r.rows[0].n === 0, msg(r));

  // ── a real voucher, sale and purchase ─────────────────────────────────────────────────────────────────────────────
  const ev = (v, sid) => buildEvent({ eventType: 'voucher.posted', tenantId: sid, jurisdiction: '', aggregateType: 'voucher', aggregateId: v.id, sequence: 1, producer: { kind: 'human', id: 'H' }, payload: { lines: voucherPostingLines(v), ...voucherEventMeta(v) } }, { eventId: randomUUID(), occurredAt: new Date().toISOString() });
  const voucher = (over = {}) => ({ type: 'receipt', date: '2026-06-10', narration: 'harness', origin: 'manual', id: randomUUID(), voucherNo: 'RV/H/' + Math.floor(Math.random() * 1e9),
    lines: [{ id: 'l1', accountId: '3301', type: 'Dr', amount: 500, narration: '' }, { id: 'l2', accountId: '4407', type: 'Cr', amount: 500, narration: '' }], debitAccountId: '3301', creditAccountId: '4407', amount: 500, createdAt: new Date().toISOString(), createdBy: 'H', ...over });
  const post = (v, sid) => { const p = buildPostVoucherPayload(v, ev(v, sid)); return tx.attempt('select public.post_voucher($1::jsonb, $2::jsonb, $3::jsonb) as r', [JSON.stringify(p.p_voucher), JSON.stringify(p.p_lines), JSON.stringify(p.p_event)]); };
  const postDoc = (kind, sid) => {
    const id = randomUUID(), sale = kind === 'sale', acc = sale ? '4101' : '5101';
    const lines = sale ? [{ id: 'l1', accountId: '3301', type: 'Dr', amount: 500 }, { id: 'l2', accountId: acc, type: 'Cr', amount: 500 }] : [{ id: 'l1', accountId: acc, type: 'Dr', amount: 500 }, { id: 'l2', accountId: '3301', type: 'Cr', amount: 500 }];
    const v = voucher({ type: sale ? 'receipt' : 'payment', origin: undefined, lines, debitAccountId: lines[0].accountId, creditAccountId: lines[1].accountId, refType: kind, refId: id });
    const no = `${sale ? 'SL' : 'PUR'}/2026-27/${Math.floor(Math.random() * 1e6)}`;
    const doc = { id, [sale ? 'saleNo' : 'purchaseNo']: no, date: v.date, [sale ? 'customerName' : 'supplierName']: 'H', items: [{ itemId: `it-${sid}`, qty: 2, rate: 250, amount: 500 }], totalAmount: 500, discount: 0, netAmount: 500, grandTotal: 500, paymentMode: 'cash', createdAt: v.createdAt, createdBy: 'H', taxAmount: 0 };
    const p = buildStockDocumentPayload(kind, doc, v, ev(v, sid), [{ id: randomUUID(), date: v.date, itemId: `it-${sid}`, type: kind, qty: 2, rate: 250, amount: 500, narration: 'H', createdAt: v.createdAt }]);
    return tx.attempt('select public.post_stock_document($1, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb) as r', [p.p_kind, JSON.stringify(p.p_doc), JSON.stringify(p.p_voucher), JSON.stringify(p.p_lines), JSON.stringify(p.p_event), JSON.stringify(p.p_movements)]);
  };
  const counts = async () => JSON.stringify(await asOwner(`select (select count(*)::int from public.vouchers) v, (select count(*)::int from public.sales) s, (select count(*)::int from public.purchases) p, (select count(*)::int from public.ledger_events) e, (select count(*)::int from public.stock_movements) m`));
  console.log('Writing in A (link = writing)');
  await be(tA, A);
  const mine = voucher();
  r = await post(mine, A); ok('a voucher is saved', r.ok && r.rows[0].r.status !== undefined, msg(r));
  const changed = { ...mine, lines: mine.lines.map((l) => ({ ...l, amount: 750 })), amount: 750 }, ep = buildEditVoucherPayload(changed);
  r = await tx.attempt('select public.edit_voucher($1::jsonb, $2::jsonb, $3) as r', [JSON.stringify(ep.p_voucher), JSON.stringify(ep.p_lines), 'H']);
  const legs = (await tx.query('select count(*)::int n, sum(dr)::int dr, sum(cr)::int cr from public.voucher_entries where "voucherId" = $1', [mine.id])).rows[0];
  ok('it is edited, and its lines are rebuilt by the server (2 legs, 750 = 750)', r.ok && legs.n === 2 && legs.dr === 750 && legs.cr === 750, `${msg(r)} ${JSON.stringify(legs)}`);
  r = await postDoc('sale', A); ok('a sale is saved', r.ok, msg(r));
  r = await postDoc('purchase', A); ok('a purchase is saved', r.ok, msg(r));
  r = await tx.attempt(`insert into public.customers (id, society_id, name) values ($1, $2, 'Naya grahak')`, [randomUUID(), A]); ok('a customer is added', r.ok, msg(r));
  const foreign = await asOwner(`select (select count(*)::int from public.vouchers where society_id::text in ($1, $2) and id in (select aggregate_id from public.ledger_events where occurred_at > now() - interval '1 minute')) n`, [B, C]);
  ok('… and nothing of it landed in B or C', foreign[0].n === 0);

  // ── check 3: two tabs ─────────────────────────────────────────────────────────────────────────────────────────────
  console.log('Check 3 — tab 1 shows A, tab 2 opened B');
  await be(tA, A); await tx.query('select public.firm_open_society($1)', [B]);
  await owner(); const tB = await token(F, S1);
  ok('the new token: B, auditor', tB.firm_society_id === B && tB.user_role === 'auditor', JSON.stringify(tB));
  const before = await counts();
  for (const [label, tok, tab, want] of [['new token, tab on A', tB, A, 'firm_other_society_open'], ['old token, tab on A', tA, A, 'firm_other_society_open'], ['old token (accountant), tab on B', tA, B, 'firm_token_stale']]) {
    for (const [what, run] of [['voucher', () => post(voucher(), tab)], ['sale', () => postDoc('sale', tab)], ['purchase', () => postDoc('purchase', tab)],
      ['direct customer row', () => tx.attempt(`insert into public.customers (id, society_id, name) values ($1, $2, 'x')`, [randomUUID(), tab])], ['update', () => tx.attempt(`update public.members set name = 'x'`)], ['read', () => tx.attempt('select * from public.vouchers')]]) {
      await be(tok, tab);
      r = await run(); ok(`${label}: ${what} refused with ${want}`, !r.ok && r.error.message === want && r.error.code === 'PT409', msg(r));
    }
  }
  ok('not one row was written anywhere', before === await counts());

  // ── check 5: the audit link, and admin work by either ─────────────────────────────────────────────────────────────
  console.log('Check 5 — audit link writes no money; a firm does no admin work');
  const AUDIT_WRITES = new Set(['audit_objections', 'audit_log', 'error_log', 'feedback', 'society_users']);
  const wrote = [];
  for (const t of tables) {
    const row = (await asOwner(`select to_jsonb(x) j from public."${t}" x where society_id::text = $1 limit 1`, [B]))[0]?.j;
    if (!row) continue;
    if (typeof row.id === 'number') delete row.id; else if (row.id) row.id = randomUUID();
    const cols = Object.keys(row).map((k) => `"${k}"`).join(', ');
    await be(tB, B);
    const i = await tx.attempt(`insert into public."${t}" (${cols}) select ${cols} from jsonb_populate_record(null::public."${t}", $1::jsonb)`, [JSON.stringify(row)]);
    const u = await tx.attempt(`update public."${t}" set society_id = society_id`);
    const d = await tx.attempt(`delete from public."${t}"`);
    if (!AUDIT_WRITES.has(t) && (i.ok || (u.ok && u.rowCount))) wrote.push(`${t}: insert ${msg(i)}, update ${msg(u)}`);
    if (d.ok && !(t === 'salary_records' && d.rowCount === 0)) wrote.push(`${t}: delete ${msg(d)}`);
  }
  ok('audit link: no row inserted, changed or deleted in any table but its own notes', wrote.length === 0, '\n      ' + wrote.join('\n      '));
  await be(tB, B);
  for (const [what, run] of [['voucher', () => post(voucher(), B)], ['sale', () => postDoc('sale', B)], ['purchase', () => postDoc('purchase', B)]]) { r = await run(); ok(`audit link: ${what} refused`, /role_cannot_write/.test(msg(r)), msg(r)); }
  await asOwner(`select public.firm_admin_staff_access($1, $2, true)`, [G, A]);
  await be(t0, null); await tx.query('select public.firm_open_society($1)', [A]);
  const admins = async (label, tok, sid) => {
    const su = (await asOwner(`select id::text from public.society_users where society_id = $1 and role = 'admin'`, [sid]))[0].id;
    for (const [what, sql, p] of [
      ['add a user', `select public.app_add_society_user($1, 'secret12', 'x', 'viewer', $2, true)`, [mail('new'), sid]],
      ['reset a password', `select public.app_reset_society_user_password($1, 'secret12')`, [su]],
      ['change an email', `select public.app_update_society_user_email($1, $2)`, [su, mail('new')]],
      ['reset an admin\'s 2FA', `select case when public.app_mfa_admin_reset($1, $2) then 1 else 1/0 end`, [F, mail(sid === A ? 'admin' : 'badmin')]],
      ['close the year', `select public.close_financial_year('2026-27', 'board 12/26', 0)`, []],
      ['unlock the year', `select public.unlock_fy_single_admin('galti se lock hua')`, []],
      ['restore', `select public.restore_commit(gen_random_uuid(), 1, 'replace', 'x', '{}'::jsonb)`, []],
      ['stage a restore', `select public.restore_stage(gen_random_uuid(), 0, '[]'::jsonb)`, []],
      ['merge accounts', `select public.merge_accounts('4407', '4101')`, []],
      ['approve a voucher', `select public.approve_voucher('x', '[]'::jsonb, 'x')`, []],
      ['cancel a sale', `select public.cancel_stock_document('sale', 'x', 'r', 'x')`, []],
      ['cancel someone\'s voucher', `select public.cancel_voucher('x', 'r', 'x')`, []],
    ]) { await be(tok, sid); const x = await tx.attempt(sql, p); ok(`${label}: cannot ${what}`, !x.ok && !/does not exist|syntax/.test(x.error.message), msg(x)); }
    for (const [what, sql] of [['lock the year', `update public.society_settings set "fyLocked" = true`], ['change settings', `update public.society_settings set name = 'x'`], ['rename the society', `update public.societies set name = 'x'`],
      ['switch off a user', `update public.society_users set is_active = false`], ['close a financial year row', `update public.financial_years set status = 'closed'`]]) { await be(tok, sid); const x = await tx.attempt(sql); ok(`${label}: cannot ${what}`, !x.ok || x.rowCount === 0, msg(x)); }
  };
  await admins('writing link', tA, A);
  await asOwner(`select 1`); await be(t0, null); await tx.query('select public.firm_open_society($1)', [B]);
  await admins('audit link', tB, B);
  await be(t0, null); await tx.query('select public.firm_open_society($1)', [A]);
  for (const t of ['firms', 'firm_users', 'firm_society_links', 'firm_staff_access', 'firm_active_society', 'firm_access_switch']) {
    await be(tA, A);
    const x = await Promise.all([tx.attempt(`select * from public.${t}`)]), y = await tx.attempt(`delete from public.${t}`);
    ok(`${t}: not readable or writable by any login`, !x[0].ok && !y.ok, `${msg(x[0])} / ${msg(y)}`);
  }
  for (const f of [`firm_access_set(true, 'xxx')`, `firm_admin_link('${code}', '${C}', 'write', 'xxx', 'v')`, `_firm_session_society('${F}', '${S1}')`, `_firm_open_society()`]) { await be(tA, A); r = await tx.attempt(`select public.${f}`); ok(`${f.split('(')[0]} is not callable from the app`, /permission denied/.test(msg(r)), msg(r)); }

  // ── deletion and opening balances (founder 2026-12-19) ────────────────────────────────────────────────────────────
  console.log('A firm deletes nothing and changes no opening balance');
  const deleted = [], soft = [];
  for (const t of tables) {
    await be(tA, A);
    let x = await tx.attempt(`delete from public."${t}" where society_id::text = $1`, [A]);
    if (x.ok || !/firm_delete_refused|permission denied/.test(x.error.message)) deleted.push(`${t}: ${msg(x)}`);
    if ((await asOwner(`select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'isDeleted'`, [t])).length) {
      await be(tA, A); x = await tx.attempt(`update public."${t}" set "isDeleted" = true where society_id::text = $1`, [A]);
      if (x.ok ? x.rowCount > 0 : !/firm_delete_refused|permission denied|direct_write_refused/.test(x.error.message)) soft.push(`${t}: ${msg(x)}`);
    }
  }
  ok(`delete refused, with an error, on all ${tables.length} tables`, deleted.length === 0, '\n      ' + deleted.join('\n      '));
  ok('marking a row deleted refused everywhere', soft.length === 0, '\n      ' + soft.join('\n      '));
  await be({ email: mail('acc'), user_role: 'accountant', role: 'authenticated', session_id: 'x' }, null);
  r = await tx.attempt(`delete from public.budgets where society_id::text = $1`, [A]); ok('A\'s own accountant still deletes there, as before', r.ok && r.rowCount === 1, msg(r));
  await be(tA, A);
  const slip = (id, v) => tx.attempt(`insert into public.salary_records (id, society_id, month, "accrualVoucherId") values ($1, $2, '2026-06', $3)`, [id, A, v]);
  const drop = (id) => tx.attempt(`delete from public.salary_records where id = $1`, [id]);
  const s1 = randomUUID(), s2 = randomUUID(), s3 = randomUUID();
  r = await slip(s1, randomUUID()); ok('a salary slip is written', r.ok, msg(r));
  r = await drop(s1); ok('a half-finished slip (its voucher was refused) can be taken back', r.ok && r.rowCount === 1, msg(r));
  await slip(s2, mine.id); r = await drop(s2); ok('… a finished one cannot', /firm_delete_refused/.test(msg(r)), msg(r));
  await slip(s3, randomUUID()); await asOwner(`update public.change_log set occurred_at = now() - interval '3 minutes' where row_id = $1`, [s3]);
  await be(tA, A); r = await drop(s3); ok('… nor an unfinished one after 2 minutes', /firm_delete_refused/.test(msg(r)), msg(r));
  r = await tx.attempt(`update public.accounts set "openingBalance" = 99 where id = '3301'`); ok('opening balance: change refused', /firm_opening_refused/.test(msg(r)), msg(r));
  r = await tx.attempt(`insert into public.accounts (id, society_id, name, type, "openingBalance") values ('h-new', $1, 'x', 'asset', 5)`, [A]); ok('opening balance: a new account with one refused', /firm_opening_refused/.test(msg(r)), msg(r));
  r = await tx.attempt(`insert into public.accounts (id, society_id, name, type, "openingBalance") values ('h-new', $1, 'x', 'asset', 0)`, [A]); ok('a new account without one is fine', r.ok, msg(r));
  r = await tx.attempt(`update public.accounts set name = 'Cash in hand' where id = '3301'`); ok('renaming an account is fine', r.ok && r.rowCount === 1, msg(r));
  r = await tx.attempt(`select public.sync_account_opening_event('3301', 9900)`); ok('opening balance: the journal side refused too', /firm_opening_refused/.test(msg(r)), msg(r));

  // ── who did it ────────────────────────────────────────────────────────────────────────────────────────────────────
  r = await tx.attempt(`insert into public.audit_log (society_id, entity_type, entity_id, action, actor_name, actor_email) values ($1, 'voucher', 'h211', 'print', 'Fake Name', 'fake@x.y')`, [A]);
  const al = (await asOwner(`select actor_name, actor_email, actor_role from public.audit_log where entity_id = 'h211'`))[0];
  ok('the audit trail names the firm user and firm, whatever the browser sent', al?.actor_name === 'Firm Owner (CA Firm)' && al.actor_email === F && al.actor_role === 'accountant', JSON.stringify(al) + msg(r));
  const opened = await asOwner(`select actor_name from public.audit_log where society_id = $1 and entity_type = 'firm' and action = 'open'`, [A]);
  ok('the society sees each time the firm opened its books', opened.length > 0 && opened.every((x) => x.actor_name === 'Firm Owner (CA Firm)'), JSON.stringify(opened));

  // ── staff ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  console.log('Staff');
  await owner(); await be(await token(G, S2), null); await tx.query('select public.firm_mfa_enroll($1, $2)', [SECRET, totp(SECRET)]);
  await owner(); const g0 = await token(G, S2); await be(g0, null);
  r = await tx.attempt('select society_id from public.firm_my_societies()'); ok('staff see only the society given to them', r.ok && r.rows.map((x) => x.society_id).join() === A, msg(r));
  r = await tx.attempt('select public.firm_open_society($1)', [B]); ok('… and cannot open the other', /firm_no_access/.test(msg(r)), msg(r));
  await tx.query('select public.firm_open_society($1)', [A]); await owner(); const gA = await token(G, S2); await be(gA, A);
  r = await tx.attempt('select count(*)::int n from public.vouchers'); ok('staff work in A', r.ok && r.rows[0].n > 0, msg(r));
  await asOwner(`select public.firm_admin_staff_access($1, $2, false)`, [G, A]); await be(gA, A);
  r = await tx.attempt('select count(*)::int n from public.vouchers'); ok('taken away: shut at once, same token', /firm_access_ended/.test(msg(r)), msg(r));

  // ── check 6: the switch · check 4: the link · and every other way in is cut ───────────────────────────────────────
  console.log('Checks 4 and 6 — at once, with the SAME token');
  const works = async () => { await be(tA, A); const x = await tx.attempt('select count(*)::int n from public.vouchers'); return x.ok && x.rows[0].n > 0; };
  ok('the firm is working in A', await works());
  const cut = async (label, off, on) => {
    await asOwner(off); await be(tA, A);
    const a1 = await tx.attempt('select * from public.vouchers'), a2 = await post(voucher(), A), a3 = await tx.attempt(`insert into public.customers (id, society_id, name) values ($1, $2, 'x')`, [randomUUID(), A]), a4 = await tx.attempt('select public.firm_open_society($1)', [A]);
    ok(`${label}: read, voucher, row and re-open all refused`, [a1, a2, a3].every((x) => !x.ok && x.error.message === 'firm_access_ended') && !a4.ok, [a1, a2, a3, a4].map(msg).join(' | '));
    await be({ email: mail('acc'), user_role: 'accountant', role: 'authenticated', session_id: 'x' }, null);
    const s = await tx.attempt('select count(*)::int n from public.vouchers'); ok(`${label}: the society's own accountant is unaffected`, s.ok && s.rows[0].n > 0, msg(s));
    if (on) { await asOwner(on); ok(`${label}: undone, works again`, await works()); }
  };
  await cut('switch off', `select public.firm_access_set(false, 'harness')`, `select public.firm_access_set(true, 'harness')`);
  await cut('firm suspended', `update public.firms set status = 'suspended' where code = '${code}'`, `update public.firms set status = 'active' where code = '${code}'`);
  await cut('firm user switched off', `update public.firm_users set is_active = false where email = '${F}'`, `update public.firm_users set is_active = true where email = '${F}'`);
  await cut('2FA session gone', `delete from public.mfa_verified_sessions where session_id = '${S1}'`, `insert into public.mfa_verified_sessions (session_id, email) values ('${S1}', '${F}')`);
  await cut('link ended', `select public.firm_admin_unlink('${code}', '${A}', 'Secretary A', 'bas')`, null);
  await asOwner(`select public.firm_admin_link('${code}', '${A}', 'audit', 'Secretary A', 'v1')`);
  await be(tA, A); r = await tx.attempt('select * from public.vouchers'); ok('a NEW link does not revive the old session', /firm_access_ended/.test(msg(r)), msg(r));
  await be(t0, null); await tx.query('select public.firm_open_society($1)', [A]); await be(tA, A);
  r = await post(voucher(), A); ok('the old accountant token is dead when the new link is audit-only', /firm_token_stale/.test(msg(r)), msg(r));
  await be(t0, null); await tx.query('select public.firm_close_society()'); await owner();
  ok('closing: the next token has no society', !(await token(F, S1)).firm_society_id);

  // ── check 7: society logins get exactly what they got before 211 ──────────────────────────────────────────────────
  console.log('Check 7 — society logins before and after 211');
  const capture = async () => {
    const out = {};
    for (const n of ['admin', 'acc', 'view', 'aud', 'sec', 'off', 'badmin', 'nobody']) {
      await owner();
      const c = await token(mail(n), 's-' + n); out[n + '.token'] = c;
      for (const [variant, claims] of [['', c], ['.upper', { ...c, email: mail(n).toUpperCase() }], ['.pending', { ...c, mfa_pending: true }]]) {
        await be(claims, null);
        const h = await tx.attempt(`select public.get_current_society_id() a, array(select public.current_user_society_ids()) b, public.is_society_admin($1) c, public.is_society_user_manager($1) d`, [A]);
        out[n + variant] = h.ok ? h.rows[0] : msg(h);
      }
      for (const t of tables) {
        await be(c, null);
        const a = await tx.attempt(`select count(*)::int n from public."${t}"`);
        const u = await tx.attempt(`update public."${t}" set society_id = society_id`);
        await tx.query('savepoint cap'); const d = await tx.attempt(`delete from public."${t}"`); await tx.query('rollback to savepoint cap');
        out[`${n}.${t}`] = [a.ok ? a.rows[0].n : a.error.code, u.ok ? u.rowCount : u.error.code, d.ok ? d.rowCount : d.error.code].join('/');
      }
    }
    await tx.asAnon(); const h = await tx.attempt(`select public.get_current_society_id() a, array(select public.current_user_society_ids()) b`); out.anon = h.ok ? h.rows[0] : msg(h);
    return out;
  };
  const after = await capture(); await owner();
  // fault in a firm table must not reach a society login
  await tx.query('savepoint broken'); await q('alter table public.firm_users rename to firm_users_broken');
  const hb = await token(mail('admin'), 'zz'), hf = await token(F, S1);
  ok('firm tables broken: a society login still gets its token', hb.user_role === 'admin' && hb.mfa_pending === false, JSON.stringify(hb));
  ok('firm tables broken: a firm login gets no role and no society', !hf.user_role && !hf.firm_society_id, JSON.stringify(hf));
  await tx.query('rollback to savepoint broken');
  const down = readFileSync(resolve(ROOT, 'supabase/migrations/211_firm_workspace_down.sql'), 'utf8').replace(/^\s*(begin|commit);\s*$/gm, '');
  await owner(); await tx.query(down);
  const prev = await capture();
  const keys = Object.keys(after), diff = keys.filter((k) => JSON.stringify(after[k]) !== JSON.stringify(prev[k]));
  ok(`${keys.length} results for 8 logins (tokens, helpers, read/update/delete on every table) are identical`, diff.length === 0, '\n      ' + diff.slice(0, 15).map((k) => `${k}: before ${JSON.stringify(prev[k])} after ${JSON.stringify(after[k])}`).join('\n      '));

  // ── speed on a big society (20,000 vouchers), the same queries before and after ───────────────────────────────────
  console.log('Speed — 20,000 vouchers, society accountant');
  await owner(); await q('set local session_replication_role = replica');
  await q(`insert into public.vouchers (id, society_id, type, date, amount) select 'big-' || g, $1, 'journal', '2026-06-10', 1 from generate_series(1, 20000) g`, [A]);
  await q(`insert into public.members (id, society_id, name) select 'big-' || g, $1, 'm' from generate_series(1, 20000) g`, [A]);
  await q('set local session_replication_role = origin'); await q('analyze public.vouchers'); await q('analyze public.members');
  const time = async () => {
    await be({ email: mail('acc'), user_role: 'accountant', role: 'authenticated', session_id: 'x' }, null);
    const run = async (sql) => { const t = []; for (let i = 0; i < 15; i++) { const s = performance.now(); await tx.query(sql); t.push(performance.now() - s); } return t.sort((x, y) => x - y)[7]; };
    return { read: await run('select count(amount) from public.vouchers'), page: await run(`select * from public.vouchers order by id limit 1000`), write: await run(`update public.members set name = name where id like 'big-12%' and length(id) = 8`), login: (await owner(), await run(`select public.custom_access_token_hook('{"claims":{"email":"${mail('acc')}","session_id":"x"}}'::jsonb) from generate_series(1, 200)`)) };
  };
  await time(); const t1 = await time();
  await owner(); await tx.query(readFileSync(resolve(ROOT, 'supabase/migrations/211_firm_workspace.sql'), 'utf8').replace(/^\s*(begin|commit);\s*$/gm, ''));
  await time(); const t2 = await time();
  for (const k of Object.keys(t1)) ok(`${k}: ${t1[k].toFixed(1)} ms before, ${t2[k].toFixed(1)} ms after`, t2[k] <= t1[k] * 1.5 + 3);
});
console.log(`211 firm workspace: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
