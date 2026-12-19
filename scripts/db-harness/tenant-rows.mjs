// One synthetic row per society in EVERY public table with society_id, so "0 rows" in a tenant test is never an empty table.
// Foreign keys and triggers are off while seeding; CHECKs are on. Used by h-211 and h-212.
import { randomUUID } from 'node:crypto';

export async function seedTenantTables(tx, societies) {
  const q = async (sql, p) => (await tx.query(sql, p)).rows;
  // every tenant table: one synthetic row per society (FKs and triggers off, CHECKs on)
  const tables = (await q(`select c.relname t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like 'firm%'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'society_id' and not a.attisdropped) order by 1`)).map((r) => r.t);
  await q('set local session_replication_role = replica');
  const unseeded = [];
  for (const t of tables) {
    if (['society_users', 'society_settings'].includes(t)) continue;
    const cols = await q(`select a.attname n, format_type(a.atttypid, null) ty, a.attnotnull nn, a.atthasdef d, a.attidentity <> '' ide from pg_attribute a where a.attrelid = ('public.' || quote_ident($1))::regclass and a.attnum > 0 and not a.attisdropped`, [t]);
    const checks = (await q(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid = ('public.' || quote_ident($1))::regclass and contype = 'c'`, [t])).map((r) => r.d).join('\n');
    for (const s of societies) {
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
  for (const s of societies) {
    for (const [id, name, type] of [['3301', 'Cash', 'asset'], ['4407', 'Income', 'income'], ['4101', 'Sales', 'income'], ['5101', 'Purchases', 'expense']])
      await q(`insert into public.accounts (id, society_id, name, type) select $1, $2, $3, $4 where not exists (select 1 from public.accounts where id = $1 and society_id::text = $2::text)`, [id, s, name, type]);
    await q(`insert into public.stock_items (id, society_id, name, unit, "currentStock") values ($1, $2, 'Item', 'kg', 10)`, [`it-${s}`, s]).catch((e) => unseeded.push(`stock_items: ${e.message}`));
  }
  await q('set local session_replication_role = origin');
  return { tables, unseeded };
}
