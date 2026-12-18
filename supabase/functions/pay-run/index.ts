/**
 * pay-run — compute + persist a payroll run for the caller's society (Deno Edge Function).
 *
 * The SERVER computes (never the client): it fetches the society's config, runs the PURE pipeline
 * (freezeViews → mapCatalog → assembleRun, bundled in _shared/pay-core.mjs — the exact code the Node
 * tests prove), and persists run_snapshot + payslip + payslip_line + a WORM 'calculated' pay_event.
 * Reproducible + tamper-proof: the browser only asks "run <period>"; the numbers are the server's.
 *
 * Auth: the caller's verified JWT → society_users → their society + role (admin/accountant only). A
 * caller can only ever run their OWN society's payroll. Writes go over a direct DB connection
 * (SUPABASE_DB_URL) because PostgREST cannot reach the pay_* schemas; the connection is the service
 * boundary, so the aal2 RLS gate (which guards interactive user sessions) does not apply here.
 *
 * Deno runtime — NOT the app's TypeScript.  Deploy:  supabase functions deploy pay-run
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import postgres from 'https://deno.land/x/postgresjs@v3.4.5/mod.js';
import { freezeViews, mapCatalog, assembleRun, makeMoney, makeTds192, makePfWage, PF_WAGE_NAME, PF_WAGE_SIG, makeEsiEmployee, ESI_EMPLOYEE_NAME, ESI_EMPLOYEE_SIG, makeEsiEmployer, ESI_EMPLOYER_NAME, ESI_EMPLOYER_SIG, ER_PF_RATE_VAR, isErCode, resolveParam, assertVerifiedLaw, TDS_192_SIG, TDS_192_NAME, TDS_YTD_HEAD, isTdsCode, monthsLeftInFy, fyBounds } from '../_shared/pay-core.mjs';
import { isFirmToken, FIRM_CLOSED } from '../_shared/firm.mjs';

// SEC-03 (migration 085): a token that still owes a 2FA code gets nothing. getUser() verifies the
// token; its payload is read only to refuse more (unreadable → pending).
const mfaPending = (t: string): boolean => {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).mfa_pending === true; } catch { return true; }
};

const corsFor = (req: Request) => ({
  'access-control-allow-origin': '*',
  'access-control-allow-headers': req.headers.get('access-control-request-headers') ?? 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
});
const json = (status: number, body: unknown, cors: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });

Deno.serve(async (req: Request) => {
  const CORS = corsFor(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, CORS);

  const supaUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const dbUrl = Deno.env.get('PAY_DB_URL') ?? Deno.env.get('SUPABASE_DB_URL') ?? '';

  // 1. verify the caller's JWT
  const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!jwt) return json(401, { error: 'missing bearer token' }, CORS);
  if (isFirmToken(jwt)) return json(403, { error: FIRM_CLOSED, code: 'FIRM-CLOSED' }, CORS);
  if (mfaPending(jwt)) return json(403, { error: '2FA required — finish the 2FA step and sign in again' }, CORS);
  const { data: { user } } = await createClient(supaUrl, anonKey, { global: { headers: { Authorization: `Bearer ${jwt}` } } }).auth.getUser();
  if (!user?.email) return json(401, { error: 'invalid session' }, CORS);

  let period: string;
  try { period = (await req.json())?.period; } catch { return json(400, { error: 'bad JSON body' }, CORS); }
  if (!/^\d{4}-\d{2}$/.test(period ?? '')) return json(400, { error: 'period "YYYY-MM" required' }, CORS);
  const periodMonth = `${period}-01`;

  const sql = postgres(dbUrl, { prepare: false, max: 3 });
  try {
    // 2. resolve the caller's society + role (a caller runs only their own society)
    const [su] = await sql`select id, society_id, role, name from public.society_users where email = ${user.email} and is_active = true limit 1`;
    if (!su) return json(403, { error: 'not a society user' }, CORS);
    if (!['admin', 'accountant'].includes(su.role)) return json(403, { error: 'only admin / accountant may run payroll' }, CORS);
    const societyId = su.society_id as string;

    // 2b. one run per period — refuse a duplicate up front with a clear message (the DB index
    // `run_one_open` also blocks it, but as a cryptic 500). Matches this function's scope: no
    // branch/department split, accrual basis. A cancelled/rolled-back run does NOT block a redo.
    const [dup] = await sql`
      select run_no, state::text from pay_calc.payroll_run
      where society_id = ${societyId} and period = ${period}
        and scope_branch_id is null and scope_department_id is null and pay_basis = 'accrual'
        and state not in ('cancelled','rolled_back') limit 1`;
    if (dup) return json(409, { error: `is avdhi (${period}) ka payroll pehle se hai — run ${dup.run_no} (${dup.state}). Dobara chalane ke liye pehle use cancel karein.` }, CORS);

    // 3. employees whose salary structure covers any part of THIS period — not just those with an
    // open assignment. Somebody who left mid-month still earned the days they served, and an
    // assignment is also closed when a structure is edited (a new version supersedes it), so we take
    // the LATEST assignment per employee: the open one if there is one, else the last to end.
    const daysInMonth = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).getUTCDate();
    const periodEnd = `${period}-${String(daysInMonth).padStart(2, '0')}`;
    const employees = await sql`
      select distinct on (e.id) e.id, e.employee_code, e.date_of_join, sa.id as assignment_id,
             sa.structure_version_id, sa.effective_to
      from pay_core.employee e
      join pay_config.structure_assignment sa on sa.employee_id = e.id
        and sa.effective_from <= ${periodEnd}
        and (sa.effective_to is null or sa.effective_to >= ${periodMonth})
      where e.society_id = ${societyId} and e.date_of_join <= ${periodEnd}
      order by e.id, (sa.effective_to is null) desc, sa.effective_from desc`;
    if (!employees.length) return json(400, { error: 'no employees have a salary structure assigned' }, CORS);

    // 4. rules → freeze (BASIC etc. resolve by component-code convention)
    // P0: only THIS society's rules (or shared ones, society_id null) — this used to read every society's
    // rules, so one society's rule would have become a "required" rule for all of them — and the rule's own
    // effective dates are read instead of a fixed 2026-01-01 (which refused every earlier period).
    const rules = await sql`select rc.key, rv.scope_level, rv.value_json, rv.effective_from::text as effective_from, rv.version
      from pay_rule.rule_value rv join pay_rule.rule_catalog rc on rc.id = rv.rule_id
      where rv.status = 'active' and (rv.society_id is null or rv.society_id = ${societyId})
        and (rv.effective_to is null or rv.effective_to >= ${periodMonth})`;
    // editable statutory rates (admin-owned, sourced) → injected as scalar vars the formulas use
    const stat = await sql`select key, value_num from pay_config.statutory_setting where society_id = ${societyId}`;
    // employer_pf_total_rate = the DATED employer PF rate for this month (13 = 12 + 1 admin/EDLI); a society's own row below wins. Unused unless an ER_PF component is bound.
    const scalars: Record<string, number> = { pf_rate: 12, [ER_PF_RATE_VAR]: resolveParam('pf.employerRate', periodMonth).value, ...Object.fromEntries(stat.map((r: Record<string, unknown>) => [r.key, Number(r.value_num)])) };
    // several values of one rule key (different effective dates / versions) must all reach the resolver,
    // which picks the one in force on `asOf` — Object.fromEntries would have kept only the last.
    const ruleCatalog: Record<string, { candidates: Record<string, unknown>[]; required: boolean }> = {};
    for (const r of rules as Record<string, unknown>[]) {
      const k = String(r.key);
      (ruleCatalog[k] ??= { candidates: [], required: true }).candidates.push({
        value: Number(r.value_json), scope: { level: r.scope_level }, effectiveFrom: String(r.effective_from).slice(0, 10),
        version: Number(r.version) || 1, jurisdiction: '',
      });
    }
    const catalogs = { rules: ruleCatalog, policies: {}, config: {} };
    const chain = { orgType: 'pacs', orgId: societyId, branchId: 'b1', departmentId: 'd1', cadreId: 'c1', designationId: 'g1', employeeId: '' };
    const freezeCtx = { chain, jurisdiction: 'IN', asOf: periodMonth };
    const ruleView = freezeViews(catalogs, freezeCtx).ruleView;

    // 5. per-employee: effective components → mapCatalog → calc request
    // per-employee attendance (default a full 30-day month when none is recorded)
    const codeToId: Record<string, string> = {};
    const emReqs: Record<string, unknown>[] = [];
    const sourcesByCode: Record<string, string> = {};
    const fixedCodes = new Set<string>();
    const tdsOwners: string[] = [];   // employees in this run who have salary TDS turned on
    const tdsOutcomes = new Map<string, { excessMinor: number }>();   // employee code → what tds_192 worked out
    for (const emp of employees) {
      const comps = await sql`
        select cc.code, cc.id as component_id, cv.kind, cv.calc_method, fv.expression_text, ao.fixed_minor, ao.fixed_currency
        from pay_config.structure_assignment sa
        join pay_config.component_binding cb on cb.structure_version_id = sa.structure_version_id
        join pay_config.component_catalog cc on cc.id = cb.component_id
        join lateral (select * from pay_config.component_version v where v.component_id = cc.id and v.status = 'active' and v.effective_from <= ${periodMonth} order by v.effective_from desc limit 1) cv on true
        left join pay_formula.formula_version fv on fv.id = cv.formula_ref
        left join pay_config.assignment_override ao on ao.assignment_id = sa.id and ao.component_id = cc.id
        where sa.id = ${emp.assignment_id}`;   // the assignment chosen above — a leaver's is closed
      comps.forEach((c: Record<string, unknown>) => { codeToId[c.code as string] = c.component_id as string; });
      const spec = mapCatalog({
        currency: 'INR', ruleView,
        components: comps.map((c: Record<string, unknown>) => ({ code: c.code, kind: c.kind, calcMethod: c.calc_method, formulaSource: c.expression_text, overrideFixedMinor: c.fixed_minor == null ? null : Number(c.fixed_minor), overrideCurrency: c.fixed_currency })),
      });
      for (const s of spec.formulaSources) sourcesByCode[s.code] = s.source;
      for (const k of Object.keys(spec.fixedComponents)) fixedCodes.add(k);
      const [att] = await sql`select paid_days, lop_days from pay_calc.attendance where society_id = ${societyId} and employee_id = ${emp.id} and period_month = ${periodMonth} limit 1`;
      // Days of THIS period the employee was actually on the rolls. A mid-month joiner or leaver is
      // owed only those days — the unserved rest is fed into lopDays, so every structure's own LOP
      // formula pro-rates it (a whole month's pay for eleven days served was the bug). Converted into
      // the 30-day convention the LOP formulas divide by, so net comes out exactly served/daysInMonth.
      // a date column arrives as a Date from postgres.js, a literal as a string — take its own
      // calendar day either way (never toISOString, which shifts the day in a non-UTC zone).
      const ymd = (d: unknown) => d instanceof Date
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        : String(d).slice(0, 10);
      const dayNo = (d: unknown) => Math.floor(Date.parse(`${ymd(d)}T00:00:00Z`) / 86400000);
      const from = Math.max(dayNo(periodMonth), dayNo(emp.date_of_join));
      const to = Math.min(dayNo(periodEnd), emp.effective_to ? dayNo(emp.effective_to) : dayNo(periodEnd));
      const servedDays = Math.max(0, to - from + 1);
      if (servedDays === 0) continue;   // joined after this period, or left before it began
      const unservedDays = Math.round(30 * (1 - servedDays / daysInMonth) * 100) / 100;
      const attLop = att ? Number(att.lop_days) : 0;
      const paidDays = att ? Number(att.paid_days) : Math.min(30, servedDays);
      const lopDays = Math.min(30, attLop + unservedDays);
      // What the payslip PRINTS — it must agree with the money on that same slip, nothing else.
      // A daily wager is paid for the days recorded, so print those. A monthly employee is paid on
      // the 30-day convention every formula here divides by, so print 30 minus what was withheld:
      // paid + absent then always reads 30, whatever the calendar length of the month.
      const isDaily = Object.prototype.hasOwnProperty.call(spec.fixedComponents, 'DAILY_RATE');
      const paidDaysShown = isDaily ? paidDays : Math.round(Math.max(0, 30 - lopDays) * 100) / 100;
      // staff advance: recover this month's instalment, never more than what is still outstanding.
      // Recovery is only CREDITED against the loan when the run is actually paid (pay-pay).
      const [ln] = await sql`select id, installment_minor, principal_minor, recovered_minor from pay_calc.employee_loan
        where society_id = ${societyId} and employee_id = ${emp.id} and status = 'active' limit 1`;
      const loan = ln
        ? [{ loanId: String(ln.id), amountMinor: Math.max(0, Math.min(Number(ln.installment_minor), Number(ln.principal_minor) - Number(ln.recovered_minor))) }]
        : [];
      // Salary TDS (P2): only an employee who HAS a TDS component gets the real function and a year-to-date.
      // Everyone else gets a function that returns ₹0 — the shared plan evaluates a TDS formula for them too (it is
      // then excluded from their payslip), and it must never refuse on law they have nothing to do with.
      // Year-to-date = TDS already deducted this financial year in this employee's EARLIER, reviewed runs (past draft;
      // never the period being computed, never a rolled-back/cancelled run) — the Salary page's own rule.
      const tdsComp = comps.find((c: Record<string, unknown>) => isTdsCode(String(c.code)));
      let tdsYtdMinor = 0;
      if (tdsComp) {
        tdsOwners.push(String(emp.employee_code));
        const [y] = await sql`
          select coalesce(sum(pl.computed_minor), 0)::bigint as ytd
          from pay_calc.payslip_line pl
          join pay_calc.payslip p on p.id = pl.payslip_id
          join pay_calc.payroll_run r on r.id = p.pay_run_id
          join pay_config.component_catalog cc on cc.id = pl.component_id
          where p.employee_id = ${emp.id} and r.society_id = ${societyId}
            and r.state in ('verified','approved','locked','posted','paid')
            and p.period_month >= ${`${fyBounds(period).from}-01`}::date and p.period_month < ${periodMonth}::date
            and (cc.code = 'TDS' or cc.code like 'TDS\_%')`;
        tdsYtdMinor = Number(y.ytd);
      }
      const facts = { attendance: { paidDays, lopDays, otHours: 0 }, leave: [], loan, tax: { ytdByHead: tdsComp ? { [TDS_YTD_HEAD]: tdsYtdMinor } : {}, monthsRemaining: monthsLeftInFy(period), regime: 'new' } };
      // `onResult` collects what the Money result cannot carry: an OVER-deduction (the CA ruling: never a silent ₹0).
      const fns = { [PF_WAGE_NAME]: makePfWage({ asOf: periodMonth, currency: 'INR' }), [ESI_EMPLOYEE_NAME]: makeEsiEmployee({ asOf: periodMonth, currency: 'INR' }), [ESI_EMPLOYER_NAME]: makeEsiEmployer({ asOf: periodMonth, currency: 'INR' }), [TDS_192_NAME]: tdsComp ? makeTds192({ regime: 'new', asOf: periodMonth, currency: 'INR' }, (o: { excessMinor: number }) => { tdsOutcomes.set(String(emp.employee_code), o); }) : () => makeMoney(0, 'INR') };
      emReqs.push({ employeeId: emp.id, empCode: emp.employee_code, paidDays, paidDaysShown, lopDays, calc: { facts, currency: 'INR', fixedComponents: spec.fixedComponents, fns, scalars }, aggregate: { classification: spec.classification, clamps: spec.clamps },
        // which employer-share components THIS employee's own structure binds — snapshot now: the loop below classifies every plan formula as 'info' for everyone
        boundEr: new Set(Object.keys(spec.classification).filter((c) => isErCode(c))) });
    }

    // 5a. Salary TDS is computed on law that must be VERIFIED. Ask now — before the engine runs — and say plainly who
    // is affected, instead of failing deep inside a formula. (Same law for everyone in the run: it depends on the month.)
    // Nothing is guessed: the admin enters those employees' TDS by hand (a fixed amount overrides the formula) or turns
    // TDS off for them.
    if (tdsOwners.length) {
      try { assertVerifiedLaw('new', periodMonth); } catch (e) {
        return json(409, { error: `${String((e as Error)?.message ?? e)} — इस run में TDS वाले कर्मचारी: ${tdsOwners.join(', ')}। उनका TDS हाथ से भरें या इस महीने के लिए TDS बंद करें। / employees with TDS in this run: ${tdsOwners.join(', ')}`, code: 'PAY-TAX-LAW' }, CORS);
      }
    }

    // 5b. Employees now have HETEROGENEOUS per-employee structures, but assembleRun compiles ONE shared
    // plan and runs it for everyone. So an employee who has BASIC but not (say) HRA would still get HRA
    // computed, and one without BASIC would make a BASIC-referencing formula refuse. Reconcile both:
    // mark every plan-formula code an employee does NOT own as 'info' (excluded from the payslip, never
    // PAY-CAL-601), and inject BASIC=0 where the shared plan needs it but the structure omits it (so it
    // computes 0 and is then excluded — never a PAY-DSL-REF refusal).
    const planFormulaCodes = Object.keys(sourcesByCode);
    for (const r of emReqs) {
      const cls = r.aggregate.classification as Record<string, string>;
      for (const code of planFormulaCodes) if (cls[code] === undefined) cls[code] = 'info';
      const fc = r.calc.fixedComponents as Record<string, unknown>;
      // inject 0 for every fixed component the shared plan might reference (BASIC, DAILY_RATE, …) that
      // this employee's structure omits, so a cross-structure formula computes 0 instead of refusing.
      // NEVER inject a code the plan itself computes: another employee may have pinned that component
      // to a fixed amount (which puts it in fixedCodes), and injecting 0 here would silently zero this
      // employee's computed value — a fixed value outranks a computed one in the payslip pool.
      for (const code of fixedCodes) {
        if (fc[code] === undefined && !planFormulaCodes.includes(code)) fc[code] = makeMoney(0, 'INR');
      }
    }

    // 6. assemble the run (one shared plan; typeBase declares fixed components + fact vars)
    const typeBase = { vars: { ...Object.fromEntries([...fixedCodes].map((c) => [c, 'Money'])), ...Object.fromEntries(Object.keys(scalars).map((k) => [k, 'Number'])), attendance: 'Map', tax: 'Map', leaveBalance: 'Map', loanRecovery: 'Money', loanRecoveries: 'List' }, fns: { [TDS_192_NAME]: TDS_192_SIG, [PF_WAGE_NAME]: PF_WAGE_SIG, [ESI_EMPLOYEE_NAME]: ESI_EMPLOYEE_SIG, [ESI_EMPLOYER_NAME]: ESI_EMPLOYER_SIG } };
    const runId = crypto.randomUUID();
    const assembled = assembleRun({
      societyId, runId, sequence: 1,
      freeze: { catalogs, ctx: freezeCtx },
      formula: { sources: Object.entries(sourcesByCode).map(([code, source]) => ({ code, source })), typeBase },
      employees: emReqs.map((r) => ({ employeeId: r.employeeId, calc: r.calc, aggregate: r.aggregate })),
      producer: { kind: 'human', actorEmail: user.email },
    }, { eventId: crypto.randomUUID(), occurredAt: new Date().toISOString() });

    // 7. persist (one transaction): run + snapshot + payslips + lines + WORM event
    const runNo = `PR-${period}-${String(Date.now()).slice(-6)}`;
    await sql.begin(async (tx: postgres.TransactionSql) => {
      await tx`insert into pay_calc.payroll_run(id,society_id,period,period_month,run_no,currency,created_by) values(${runId},${societyId},${period},${periodMonth},${runNo},'INR',${su.id})`;
      await tx`insert into pay_calc.run_snapshot(pay_run_id,resolved_rules_json,formula_plan_json,config_resolution_json) values(${runId},${JSON.stringify(assembled.frozenViews.ruleView)},${JSON.stringify(assembled.plan)},${JSON.stringify({ config: assembled.frozenViews.configView, policy: assembled.frozenViews.policyView })})`;
      for (let i = 0; i < assembled.payslips.length; i++) {
        const ps = assembled.payslips[i];
        const req0 = emReqs.find((r) => r.employeeId === ps.employeeId)!;
        const slipId = crypto.randomUUID();
        await tx`insert into pay_calc.payslip(id,society_id,pay_run_id,employee_id,period_month,payslip_no,gross_minor,deductions_minor,net_minor,currency,paid_days,lop_days,created_by)
          values(${slipId},${societyId},${runId},${ps.employeeId},${periodMonth},${`PS-${runNo}-${req0.empCode}`},${ps.payslip.grossEarnings.minor},${ps.payslip.grossDeductions.minor},${ps.payslip.netPay.minor},'INR',${req0.paidDaysShown},${req0.lopDays},${su.id})`;
        let seq = 1;
        // the employer's PF/ESI share rides along as extra lines (kind employer_contrib): the ledger posting reads them; payslip screens filter them out
        for (const line of [...ps.payslip.earnings, ...ps.payslip.deductions, ...(ps.payslip.employerContributions ?? []).filter((l) => (req0 as { boundEr: Set<string> }).boundEr.has(l.code))]) {
          await tx`insert into pay_calc.payslip_line(society_id,payslip_id,period_month,component_id,computed_minor,currency,sequence) values(${societyId},${slipId},${periodMonth},${codeToId[line.code]},${line.amount.minor},'INR',${seq++})`;
        }
      }
      const ev = assembled.event;
      await tx`insert into pay_calc.pay_event(society_id,aggregate_type,aggregate_id,sequence,event_type,producer_kind,actor_email,occurred_at,payload)
        values(${societyId},'pay_run',${runId},${ev.sequence},${ev.eventType}::pay_core.pay_event_type,${ev.producerKind}::pay_core.producer_kind,${ev.actorEmail},${ev.occurredAt},${JSON.stringify(ev.payload)})`;
    });

    // Over-deducted employees: their TDS is ₹0 this month, and a person must be TOLD — payroll cannot refund, the
    // employee only recovers it by filing a return (unless it was never deposited, when the society can return it).
    const warnings = [...tdsOutcomes.entries()]
      .filter(([, o]) => o.excessMinor > 0)
      .map(([employeeCode, o]) => ({ code: 'TDS-EXCESS', employeeCode, excess: Math.round(o.excessMinor) / 100 }));
    return json(200, { ok: true, runId, runNo, employeeCount: assembled.payslips.length, period, warnings }, CORS);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // backstop for the pre-check race: if two runs for the same period land together, the DB index
    // `run_one_open` blocks the second — surface it as the same friendly 409, not a raw 500.
    if (msg.includes('run_one_open')) return json(409, { error: `is avdhi (${period}) ka payroll pehle se hai. Dobara chalane ke liye pehle use cancel karein.` }, CORS);
    return json(500, { error: msg }, CORS);
  } finally {
    await sql.end();
  }
});
