/**
 * pay-rollback — reverse a POSTED or PAID payroll run THROUGH THE POSTING SERVICE (P1).
 *
 * It cancels the run's vouchers with public.cancel_voucher AS THE USER (payment first, then the accrual): the
 * voucher is soft-cancelled, its entries are removed, and the journal gets a `voucher.cancelled` event that
 * flips the original legs — so every account nets to zero, with the original still on record for audit. The
 * database enforces FY-lock, period-lock and the closed-year rule; this function writes no voucher itself.
 * (The old direct-DB version appended mirror vouchers with no lines and no journal event — switched off, #551.)
 *
 * If the run was PAID, the staff-advance recovery that pay-pay credited is taken back (a loan that had been
 * closed by that recovery is re-opened, unless the employee already has another active loan).
 *
 * IDEMPOTENT: cancelling an already-cancelled voucher is a no-op, so a retry after a partial failure finishes.
 *
 * Gate: PAY_LEDGER_POSTING_ENABLED must be 'true'. Auth: verified JWT → society + admin role.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';
import { canTransition, payrollDocIds } from '../_shared/pay-core.mjs';
import { rpc } from '../_shared/pay-ledger.ts';
import { isFirmToken, FIRM_CLOSED } from '../_shared/firm.mjs';

const mfaPending = (t: string): boolean => {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).mfa_pending === true; } catch { return true; }
};

const corsFor = (req: Request) => ({
  'access-control-allow-origin': '*',
  'access-control-allow-headers': req.headers.get('access-control-request-headers') ?? 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
});
const json = (s: number, b: unknown, c: Record<string, string>) => new Response(JSON.stringify(b), { status: s, headers: { ...c, 'content-type': 'application/json' } });

Deno.serve(async (req: Request) => {
  const CORS = corsFor(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, CORS);
  if ((Deno.env.get('PAY_LEDGER_POSTING_ENABLED') ?? '').toLowerCase() !== 'true') {
    return json(503, { error: 'Payroll की बही-posting अभी बंद है — admin इसे चालू करेगा। (Payroll ledger posting is switched off.)', code: 'PAY_LEDGER_POSTING_DISABLED' }, CORS);
  }

  const supaUrl = Deno.env.get('SUPABASE_URL') ?? '', anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const dbUrl = Deno.env.get('PAY_DB_URL') ?? Deno.env.get('SUPABASE_DB_URL') ?? '';
  const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!jwt) return json(401, { error: 'missing bearer token' }, CORS);
  if (isFirmToken(jwt)) return json(403, { error: FIRM_CLOSED, code: 'FIRM-CLOSED' }, CORS);
  if (mfaPending(jwt)) return json(403, { error: '2FA required — finish the 2FA step and sign in again' }, CORS);
  const { data: { user } } = await createClient(supaUrl, anonKey, { global: { headers: { Authorization: `Bearer ${jwt}` } } }).auth.getUser();
  if (!user?.email) return json(401, { error: 'invalid session' }, CORS);

  if ((Deno.env.get('PAY_REQUIRE_AAL2') ?? '').toLowerCase() === 'true') {
    let aal = '';
    try { aal = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal ?? ''; } catch { /* malformed */ }
    if (aal !== 'aal2') return json(403, { error: 'MFA (AAL2) required to reverse payroll — step up your session' }, CORS);
  }

  let body: { runId?: string };
  try { body = await req.json(); } catch { return json(400, { error: 'bad JSON' }, CORS); }
  if (!body.runId) return json(400, { error: 'runId required' }, CORS);

  const sql = postgres(dbUrl, { prepare: false, max: 3 });
  try {
    const [su] = await sql`select id, society_id, role from public.society_users where email = ${user.email} and is_active = true limit 1`;
    if (!su) return json(403, { error: 'not a society user' }, CORS);
    if (su.role !== 'admin') return json(403, { error: 'only admin may reverse payroll' }, CORS);
    const societyId = su.society_id as string;

    const [run] = await sql`select id, society_id, state, run_no from pay_calc.payroll_run where id = ${body.runId} limit 1`;
    if (!run) return json(404, { error: 'run not found' }, CORS);
    if (run.society_id !== societyId) return json(403, { error: 'run belongs to another society' }, CORS);
    if (!canTransition(run.state, 'rolled_back')) return json(409, { error: `cannot reverse a run in state '${run.state}' (must be 'posted' or 'paid')` }, CORS);
    const wasPaid = run.state === 'paid';

    // the vouchers this run created: the accrual via posting_link, the payment via the 'paid' event — with the
    // deterministic ids as the fallback (they are what pay-post / pay-pay used).
    const ids = payrollDocIds(body.runId);
    const [link] = await sql`select voucher_ref from pay_calc.posting_link where pay_run_id = ${body.runId} and basis = 'accrual' limit 1`;
    const accrualId = String(link?.voucher_ref ?? ids.accrualVoucherId);
    let paymentId = '';
    if (wasPaid) {
      const [ev] = await sql`select payload from pay_calc.pay_event where aggregate_id = ${body.runId} and event_type = 'paid'::pay_core.pay_event_type order by sequence desc limit 1`;
      paymentId = String((ev?.payload as { voucher?: string } | undefined)?.voucher ?? ids.paymentVoucherId);
    }

    // cancel payment first, then the accrual — through the posting service, as the user
    const cancelled: { voucherId: string; status: string }[] = [];
    for (const vid of [paymentId, accrualId].filter(Boolean)) {
      const r = await rpc(supaUrl, anonKey, jwt, 'cancel_voucher', { p_id: vid, p_reason: `Payroll run ${run.run_no} rolled back`, p_deleted_by: user.email });
      if (!r.ok) return json(409, { error: r.message, code: r.code ? `post_voucher:${r.code}` : 'PAY-ROLLBACK-REFUSED', cancelledSoFar: cancelled }, CORS);
      cancelled.push({ voucherId: vid, status: String(r.data?.status ?? 'cancelled') });
    }

    await sql.begin(async (tx: postgres.TransactionSql) => {
      if (wasPaid) {
        // take back the recovery pay-pay credited. Target: the employee's loan that holds at least that much recovered
        // (the active one first). A loan closed by that recovery is re-opened — unless another loan is already active.
        await tx`
          with rec as (
            select p.employee_id, sum(pl.computed_minor)::bigint as amt
            from pay_calc.payslip p
            join pay_calc.payslip_line pl on pl.payslip_id = p.id
            join pay_config.component_catalog cc on cc.id = pl.component_id and cc.code = 'LOAN_RECOVERY'
            where p.pay_run_id = ${body.runId}
            group by p.employee_id
          ), target as (
            select r.employee_id, r.amt,
                   (select x.id from pay_calc.employee_loan x
                     where x.employee_id = r.employee_id and x.society_id = ${societyId}
                       and x.recovered_minor >= r.amt and x.status in ('active','closed')
                     order by (x.status = 'active') desc, x.updated_at desc nulls last limit 1) as loan_id
            from rec r where r.amt > 0
          )
          update pay_calc.employee_loan l set
            status = case when l.status = 'closed' and l.recovered_minor >= l.principal_minor
                               and not exists (select 1 from pay_calc.employee_loan o where o.employee_id = l.employee_id and o.status = 'active' and o.id <> l.id)
                          then 'active' else l.status end,
            closed_on = case when l.status = 'closed' and l.recovered_minor >= l.principal_minor
                                  and not exists (select 1 from pay_calc.employee_loan o where o.employee_id = l.employee_id and o.status = 'active' and o.id <> l.id)
                             then null else l.closed_on end,
            recovered_minor = greatest(0, l.recovered_minor - t.amt),
            updated_at = now(), updated_by = ${su.id}
          from target t where l.id = t.loan_id`;
      }
      const [{ nextseq }] = await tx`select coalesce(max(sequence),0)+1 as nextseq from pay_calc.pay_event where aggregate_id = ${body.runId}`;
      await tx`insert into pay_calc.pay_event(society_id,aggregate_type,aggregate_id,sequence,event_type,producer_kind,actor_email,payload)
        values(${societyId},'pay_run',${body.runId},${nextseq},'reversed'::pay_core.pay_event_type,'human',${user.email},${JSON.stringify({ from: run.state, cancelled, via: 'cancel_voucher' })})`;
      await tx`update pay_calc.payslip set status = 'reversed'::pay_core.payslip_status where pay_run_id = ${body.runId}`;
      await tx`update pay_calc.payroll_run set state = 'rolled_back'::pay_core.pay_run_state, updated_at = now(), updated_by = ${su.id} where id = ${body.runId}`;
    });

    return json(200, { ok: true, runId: body.runId, state: 'rolled_back', from: run.state, cancelled }, CORS);
  } catch (e) {
    return json(500, { error: String((e as Error)?.message ?? e) }, CORS);
  } finally {
    await sql.end();
  }
});
