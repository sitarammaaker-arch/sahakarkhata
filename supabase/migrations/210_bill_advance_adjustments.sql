-- 210 · bill_advance_adjustments — an advance set against later bills (अग्रिम समायोजन), customers and suppliers.
--
-- WHY: a receipt / payment could be recorded as an advance (vouchers."billAllocations", method 'advance'), but nothing
-- could apply it to a bill made later. The party's ledger was right; the bill stayed "outstanding" for ever.
--
-- WHAT:
--   (1) table bill_advance_adjustments — one row = this much of THAT advance voucher pays THIS bill. No voucher, no
--       journal, no ledger effect: the advance and the bill already sit in the same party account. Kept apart from
--       vouchers because a posting-service society may not write that table (migration 105).
--   (2) apply_bill_advance(rows) / remove_bill_advance(id, reason) — the ONLY way to write it. The voucher and the bill
--       are locked, then: same society, same party, live and approved voucher, live credit bill, amount <= what is left
--       of the advance, amount <= what the bill still owes. All rows or none. The caller makes the ids, so a retry
--       does not apply twice.
--   (3) triggers that let go of the advance in the SAME transaction when the bill is deleted, its total falls, it stops
--       being a credit bill of that party, a return is set off against it, or a receipt is applied to it directly
--       (newest adjustment first); and when the advance voucher itself is cancelled, reversed or un-approved.
--   (4) an advance returned in money is an ordinary voucher, refType 'advance-refund', whose billAllocations name the
--       advance it returns: {"method":"refund","sourceVoucherId":…,"amount":…}. A trigger refuses one that returns
--       more than is left. A refund waiting for approval holds its amount, so it cannot be spent meanwhile.
--   (5) a bill-wise receipt / payment / refund cannot have its amount changed away from its allocations.
--
-- The same arithmetic runs in the app in src/lib/advances.ts (RULE 2) — change both together.
--
-- Run BEFORE deploying the code. Reversible: 210_bill_advance_adjustments_down.sql.

begin;

create table if not exists public.bill_advance_adjustments (
  id              text primary key,
  society_id      text not null,
  side            text not null check (side in ('sale', 'purchase')),
  "partyId"       text not null,
  "voucherId"     text not null,
  "billId"        text not null,
  "billNo"        text,
  amount          numeric not null check (amount > 0),
  "createdBy"     text,
  "createdAt"     timestamptz not null default now(),
  "isDeleted"     boolean not null default false,
  "deletedAt"     timestamptz,
  "deletedBy"     text,
  "deletedReason" text
);

create index if not exists bill_advance_adjustments_society_idx on public.bill_advance_adjustments (society_id, "createdAt", id);
create index if not exists bill_advance_adjustments_voucher_idx on public.bill_advance_adjustments (society_id, "voucherId");
create index if not exists bill_advance_adjustments_bill_idx on public.bill_advance_adjustments (society_id, "billId");

alter table public.bill_advance_adjustments enable row level security;
revoke all on public.bill_advance_adjustments from public, anon, authenticated;
grant select on public.bill_advance_adjustments to authenticated;   -- written only by the functions below
grant all on public.bill_advance_adjustments to service_role;

drop policy if exists bill_advance_adjustments_tenant_select on public.bill_advance_adjustments;
create policy bill_advance_adjustments_tenant_select on public.bill_advance_adjustments for select
  using (society_id in (select public.current_user_society_ids()));

insert into public.restore_tables (table_name) values ('bill_advance_adjustments') on conflict do nothing;

-- ── arithmetic ───────────────────────────────────────────────────────────────

-- A voucher whose allocations count: lib/countedVoucher.isCountedVoucher, and not reversed.
create or replace function public._bill_voucher_counts(v public.vouchers) returns boolean
language sql immutable set search_path = '' as $$
  select not coalesce(v."isDeleted", false)
     and coalesce(v."approvalStatus", '') not in ('pending', 'rejected')
     and coalesce(v."reversedBy", '') = '';
$$;

create or replace function public._bill_allocs(v public.vouchers) returns setof jsonb
language sql immutable set search_path = '' as $$
  select x from jsonb_array_elements(case when jsonb_typeof(v."billAllocations") = 'array' then v."billAllocations" else '[]'::jsonb end) x;
$$;

-- What is left of one advance voucher: its advance / on-account money − applied − returned (pending returns included).
create or replace function public._advance_left(p_sid text, p_voucher text) returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(0,
      coalesce((select sum((x ->> 'amount')::numeric)
                from public.vouchers v cross join lateral public._bill_allocs(v) x
                where v.id = p_voucher and v.society_id = p_sid and v."refType" in ('bill-receipt', 'bill-payment')
                  and public._bill_voucher_counts(v) and x ->> 'method' in ('advance', 'on-account')), 0)
    - coalesce((select sum(a.amount) from public.bill_advance_adjustments a
                where a.society_id = p_sid and a."voucherId" = p_voucher and not a."isDeleted"), 0)
    - coalesce((select sum((x ->> 'amount')::numeric)
                from public.vouchers r cross join lateral public._bill_allocs(r) x
                where r.society_id = p_sid and r."refType" = 'advance-refund' and not coalesce(r."isDeleted", false)
                  and coalesce(r."approvalStatus", '') <> 'rejected' and coalesce(r."reversedBy", '') = ''
                  and x ->> 'method' = 'refund' and x ->> 'sourceVoucherId' = p_voucher), 0));
$$;

-- What a credit bill owes before adjustments: total − returns set off in the account − money applied directly.
-- 0 when the bill is gone, is not a credit bill, belongs to another party, or is a member's store credit (that is
-- recovered through Member Credit and never sits in the customer's account).
create or replace function public._bill_owed(p_sid text, p_side text, p_bill text, p_party text) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare v_total numeric; v_returned numeric; v_paid numeric;
begin
  if p_side = 'sale' then
    select coalesce(b."grandTotal", b."netAmount", 0) into v_total from public.sales b
     where b.id = p_bill and b.society_id = p_sid and not coalesce(b."isDeleted", false) and b."paymentMode" = 'credit'
       and b."customerId" = p_party and coalesce(b."memberId", '') = '';
    select coalesce(sum(r."grandTotal"), 0) into v_returned from public.sales_returns r
     where r.society_id = p_sid and r."originalSaleId" = p_bill and not coalesce(r."isDeleted", false) and r."refundMode" = 'credit-adjust';
  else
    select coalesce(b."grandTotal", b."netAmount", 0) into v_total from public.purchases b
     where b.id = p_bill and b.society_id = p_sid and not coalesce(b."isDeleted", false) and b."paymentMode" = 'credit'
       and b."supplierId" = p_party;
    select coalesce(sum(r."grandTotal"), 0) into v_returned from public.purchase_returns r
     where r.society_id = p_sid and r."originalPurchaseId" = p_bill and not coalesce(r."isDeleted", false) and r."refundMode" = 'credit-adjust';
  end if;
  if v_total is null then return 0; end if;
  select coalesce(sum((x ->> 'amount')::numeric), 0) into v_paid
    from public.vouchers v cross join lateral public._bill_allocs(v) x
   where v.society_id = p_sid and v."refType" = case p_side when 'sale' then 'bill-receipt' else 'bill-payment' end
     and public._bill_voucher_counts(v) and coalesce(x ->> 'method', 'against') = 'against'
     and coalesce(x ->> 'billId', x ->> 'saleId') = p_bill;
  return greatest(0, v_total - v_returned - v_paid);
end;
$$;

-- Keep a bill's adjustments within what it owes: the newest are let go first. A row cut in part is closed and a new
-- one written for the rest, so the history stays readable.
create or replace function public._trim_bill_advances(p_sid text, p_side text, p_bill text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.bill_advance_adjustments; v_room numeric; v_party text := null;
begin
  for a in select * from public.bill_advance_adjustments t
            where t.society_id = p_sid and t.side = p_side and t."billId" = p_bill and not t."isDeleted"
            order by t."partyId", t."createdAt", t.id for update loop
    if v_party is distinct from a."partyId" then
      v_party := a."partyId"; v_room := public._bill_owed(p_sid, p_side, p_bill, v_party);
    end if;
    if a.amount > v_room then
      update public.bill_advance_adjustments set "isDeleted" = true, "deletedAt" = now(), "deletedBy" = 'System', "deletedReason" = p_reason where id = a.id;
      if v_room > 0 then
        insert into public.bill_advance_adjustments (id, society_id, side, "partyId", "voucherId", "billId", "billNo", amount, "createdBy", "createdAt")
        values (gen_random_uuid()::text, a.society_id, a.side, a."partyId", a."voucherId", a."billId", a."billNo", v_room, a."createdBy", a."createdAt");
      end if;
      v_room := 0;
    else
      v_room := v_room - a.amount;
    end if;
  end loop;
end;
$$;

-- ── the two calls the app makes ──────────────────────────────────────────────

create or replace function public._bill_advance_login() returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_sid text := public.get_current_society_id();
begin
  if v_sid is null then raise exception 'post_voucher:not_a_society_user'; end if;
  if auth.jwt() ->> 'user_role' is null then raise exception 'post_voucher:no_role_claim'; end if;
  if not public.jwt_can_write() then raise exception 'post_voucher:role_cannot_write'; end if;
  if exists (select 1 from public.society_settings s where s.society_id::text = v_sid and coalesce(s."fyLocked", false)) then
    raise exception 'post_voucher:fy_locked';
  end if;
  return v_sid;
end;
$$;

-- p_rows: [{id, side, voucherId, billId, amount}] → every live adjustment of the vouchers and bills touched.
create or replace function public.apply_bill_advance(p_rows jsonb, p_by text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sid text := public._bill_advance_login();
  r jsonb; v_id text; v_side text; v_vid text; v_bill text; v_amt numeric; v_party text; v_no text; v_used numeric;
  v_old public.bill_advance_adjustments; v public.vouchers;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 500 then
    raise exception 'post_voucher:advance_bad_request';
  end if;
  -- One order of locking for everybody: vouchers, then sales, then purchases, each by id.
  perform 1 from public.vouchers t where t.society_id = v_sid and t.id in (select x ->> 'voucherId' from jsonb_array_elements(p_rows) x) order by t.id for update;
  perform 1 from public.sales t where t.society_id = v_sid and t.id in (select x ->> 'billId' from jsonb_array_elements(p_rows) x where x ->> 'side' = 'sale') order by t.id for update;
  perform 1 from public.purchases t where t.society_id = v_sid and t.id in (select x ->> 'billId' from jsonb_array_elements(p_rows) x where x ->> 'side' = 'purchase') order by t.id for update;

  for r in select x from jsonb_array_elements(p_rows) x loop
    v_id := r ->> 'id'; v_side := r ->> 'side'; v_vid := r ->> 'voucherId'; v_bill := r ->> 'billId';
    begin v_amt := round((r ->> 'amount')::numeric, 2);
    exception when others then raise exception 'post_voucher:advance_bad_request'; end;
    if coalesce(v_id, '') = '' or v_side is null or v_side not in ('sale', 'purchase') or v_amt is null or not (v_amt > 0) or v_amt = 'NaN'::numeric then
      raise exception 'post_voucher:advance_bad_request';
    end if;

    select * into v_old from public.bill_advance_adjustments where id = v_id;
    if found then
      if v_old.society_id = v_sid and v_old."voucherId" = v_vid and v_old."billId" = v_bill and v_old.amount = v_amt and not v_old."isDeleted" then continue; end if;
      raise exception 'post_voucher:advance_bad_request';
    end if;

    select * into v from public.vouchers t where t.id = v_vid and t.society_id = v_sid;
    if not found or not public._bill_voucher_counts(v)
       or v."refType" is distinct from (case v_side when 'sale' then 'bill-receipt' else 'bill-payment' end) then
      raise exception 'post_voucher:advance_not_available';
    end if;
    v_party := v."refId";
    if v_side = 'sale' then select t."saleNo" into v_no from public.sales t where t.id = v_bill and t.society_id = v_sid and t."customerId" = v_party;
    else select t."purchaseNo" into v_no from public.purchases t where t.id = v_bill and t.society_id = v_sid and t."supplierId" = v_party; end if;
    if not found then raise exception 'post_voucher:advance_bill_not_found'; end if;

    if v_amt > public._advance_left(v_sid, v_vid) then raise exception 'post_voucher:advance_exceeds_balance'; end if;
    select coalesce(sum(a.amount), 0) into v_used from public.bill_advance_adjustments a
     where a.society_id = v_sid and a.side = v_side and a."billId" = v_bill and not a."isDeleted";
    if v_amt > public._bill_owed(v_sid, v_side, v_bill, v_party) - v_used then raise exception 'post_voucher:advance_exceeds_bill'; end if;

    insert into public.bill_advance_adjustments (id, society_id, side, "partyId", "voucherId", "billId", "billNo", amount, "createdBy", "createdAt")
    values (v_id, v_sid, v_side, v_party, v_vid, v_bill, v_no, v_amt, coalesce(nullif(btrim(p_by), ''), auth.jwt() ->> 'email'), clock_timestamp());
    insert into public.audit_log (society_id, actor_name, actor_email, actor_role, entity_type, entity_id, action, after, source)
    values (v_sid, p_by, auth.jwt() ->> 'email', auth.jwt() ->> 'user_role', 'billAdvance', v_id, 'create',
            jsonb_build_object('voucherNo', v."voucherNo", 'billNo', v_no, 'amount', v_amt), 'apply_bill_advance');
  end loop;

  return (select coalesce(jsonb_agg(to_jsonb(a) order by a."createdAt", a.id), '[]'::jsonb) from public.bill_advance_adjustments a where a.society_id = v_sid and not a."isDeleted");
end;
$$;

create or replace function public.remove_bill_advance(p_id text, p_reason text default null, p_by text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_sid text := public._bill_advance_login(); a public.bill_advance_adjustments;
begin
  select * into a from public.bill_advance_adjustments where id = p_id and society_id = v_sid for update;
  if not found then raise exception 'post_voucher:advance_not_found'; end if;
  if not a."isDeleted" then
    update public.bill_advance_adjustments set "isDeleted" = true, "deletedAt" = now(),
      "deletedBy" = coalesce(nullif(btrim(p_by), ''), auth.jwt() ->> 'email'), "deletedReason" = nullif(btrim(p_reason), '') where id = p_id;
    insert into public.audit_log (society_id, actor_name, actor_email, actor_role, entity_type, entity_id, action, before, reason, source)
    values (v_sid, p_by, auth.jwt() ->> 'email', auth.jwt() ->> 'user_role', 'billAdvance', p_id, 'delete', to_jsonb(a), p_reason, 'remove_bill_advance');
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(t) order by t."createdAt", t.id), '[]'::jsonb) from public.bill_advance_adjustments t where t.society_id = v_sid and not t."isDeleted");
end;
$$;

-- ── triggers ─────────────────────────────────────────────────────────────────

create or replace function public._bill_changed_trim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public._trim_bill_advances(old.society_id, tg_argv[0], old.id, 'बिल बदला या हटा (bill changed or deleted)');
  return null;
end;
$$;

drop trigger if exists bill_advance_trim on public.sales;
create trigger bill_advance_trim after update on public.sales for each row
  when ((old."isDeleted", old."grandTotal", old."netAmount", old."paymentMode", old."customerId", old."memberId")
        is distinct from (new."isDeleted", new."grandTotal", new."netAmount", new."paymentMode", new."customerId", new."memberId"))
  execute function public._bill_changed_trim('sale');
drop trigger if exists bill_advance_trim_del on public.sales;
create trigger bill_advance_trim_del after delete on public.sales for each row execute function public._bill_changed_trim('sale');

drop trigger if exists bill_advance_trim on public.purchases;
create trigger bill_advance_trim after update on public.purchases for each row
  when ((old."isDeleted", old."grandTotal", old."netAmount", old."paymentMode", old."supplierId")
        is distinct from (new."isDeleted", new."grandTotal", new."netAmount", new."paymentMode", new."supplierId"))
  execute function public._bill_changed_trim('purchase');
drop trigger if exists bill_advance_trim_del on public.purchases;
create trigger bill_advance_trim_del after delete on public.purchases for each row execute function public._bill_changed_trim('purchase');

create or replace function public._bill_return_trim() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_bill text := to_jsonb(new) ->> case tg_argv[0] when 'sale' then 'originalSaleId' else 'originalPurchaseId' end;
begin
  if v_bill is not null then
    perform public._trim_bill_advances(new.society_id, tg_argv[0], v_bill, 'वापसी समायोजित (return set off)');
  end if;
  return null;
end;
$$;

drop trigger if exists bill_advance_trim on public.sales_returns;
create trigger bill_advance_trim after insert or update on public.sales_returns for each row execute function public._bill_return_trim('sale');
drop trigger if exists bill_advance_trim on public.purchase_returns;
create trigger bill_advance_trim after insert or update on public.purchase_returns for each row execute function public._bill_return_trim('purchase');

create or replace function public._bill_voucher_after() returns trigger
language plpgsql security definer set search_path = '' as $$
declare x jsonb; v_src text; v_side text := case new."refType" when 'bill-payment' then 'purchase' else 'sale' end;
begin
  if new."refType" = 'advance-refund' then
    if coalesce(new."isDeleted", false) or coalesce(new."approvalStatus", '') = 'rejected' or coalesce(new."reversedBy", '') <> '' then return null; end if;
    for v_src in select distinct a ->> 'sourceVoucherId' from public._bill_allocs(new) a where a ->> 'method' = 'refund' order by 1 loop
      -- A source that is not here yet is a restore putting rows back in pieces; there is no advance to overdraw.
      perform 1 from public.vouchers s where s.id = v_src and s.society_id = new.society_id for update;
      if not found then continue; end if;
      if not public._refund_within_advance(new.society_id, v_src) then raise exception 'post_voucher:advance_exceeds_balance'; end if;
    end loop;
    return null;
  end if;
  -- The advance is gone: the bills it paid are open again.
  if tg_op = 'UPDATE' and not public._bill_voucher_counts(new) then
    update public.bill_advance_adjustments set "isDeleted" = true, "deletedAt" = now(), "deletedBy" = 'System',
           "deletedReason" = 'अग्रिम का वाउचर रद्द (advance voucher cancelled)'
     where society_id = new.society_id and "voucherId" = new.id and not "isDeleted";
    return null;
  end if;
  -- Money applied straight to a bill takes the place of an adjustment on it.
  if public._bill_voucher_counts(new) then
    for x in select a from public._bill_allocs(new) a where coalesce(a ->> 'method', 'against') = 'against' loop
      perform public._trim_bill_advances(new.society_id, v_side, coalesce(x ->> 'billId', x ->> 'saleId'), 'बिल का पैसा सीधे मिला (paid directly)');
    end loop;
  end if;
  return null;
end;
$$;

-- Same sum as _advance_left without the floor at 0: true while refunds + adjustments fit in the advance.
create or replace function public._refund_within_advance(p_sid text, p_voucher text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select sum((x ->> 'amount')::numeric)
                   from public.vouchers v cross join lateral public._bill_allocs(v) x
                   where v.id = p_voucher and v.society_id = p_sid and v."refType" in ('bill-receipt', 'bill-payment')
                     and public._bill_voucher_counts(v) and x ->> 'method' in ('advance', 'on-account')), 0)
      >= coalesce((select sum(a.amount) from public.bill_advance_adjustments a
                   where a.society_id = p_sid and a."voucherId" = p_voucher and not a."isDeleted"), 0)
       + coalesce((select sum((x ->> 'amount')::numeric)
                   from public.vouchers r cross join lateral public._bill_allocs(r) x
                   where r.society_id = p_sid and r."refType" = 'advance-refund' and not coalesce(r."isDeleted", false)
                     and coalesce(r."approvalStatus", '') <> 'rejected' and coalesce(r."reversedBy", '') = ''
                     and x ->> 'method' = 'refund' and x ->> 'sourceVoucherId' = p_voucher), 0);
$$;

drop trigger if exists bill_advance_after_ins on public.vouchers;
create trigger bill_advance_after_ins after insert on public.vouchers for each row
  when (new."refType" in ('bill-receipt', 'bill-payment', 'advance-refund')) execute function public._bill_voucher_after();
drop trigger if exists bill_advance_after_upd on public.vouchers;
create trigger bill_advance_after_upd after update on public.vouchers for each row
  when (new."refType" in ('bill-receipt', 'bill-payment', 'advance-refund')
        and (old."isDeleted", old."approvalStatus", old."reversedBy", old."billAllocations")
            is distinct from (new."isDeleted", new."approvalStatus", new."reversedBy", new."billAllocations"))
  execute function public._bill_voucher_after();

create or replace function public._bill_voucher_amount_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if jsonb_typeof(new."billAllocations") = 'array'
     and (select coalesce(sum((x ->> 'amount')::numeric), 0) from public._bill_allocs(new) x) <> new.amount then
    raise exception 'post_voucher:bill_voucher_amount';
  end if;
  return new;
end;
$$;
drop trigger if exists bill_voucher_amount_guard on public.vouchers;
create trigger bill_voucher_amount_guard before update on public.vouchers for each row
  when (new."refType" in ('bill-receipt', 'bill-payment', 'advance-refund') and old.amount is distinct from new.amount)
  execute function public._bill_voucher_amount_guard();

-- Only the two app calls are open to a login.
revoke execute on function public._bill_voucher_counts(public.vouchers) from public, anon, authenticated;
revoke execute on function public._bill_allocs(public.vouchers) from public, anon, authenticated;
revoke execute on function public._advance_left(text, text) from public, anon, authenticated;
revoke execute on function public._bill_owed(text, text, text, text) from public, anon, authenticated;
revoke execute on function public._trim_bill_advances(text, text, text, text) from public, anon, authenticated;
revoke execute on function public._bill_advance_login() from public, anon, authenticated;
revoke execute on function public._refund_within_advance(text, text) from public, anon, authenticated;
revoke execute on function public._bill_changed_trim() from public, anon, authenticated;
revoke execute on function public._bill_return_trim() from public, anon, authenticated;
revoke execute on function public._bill_voucher_after() from public, anon, authenticated;
revoke execute on function public._bill_voucher_amount_guard() from public, anon, authenticated;
revoke execute on function public.apply_bill_advance(jsonb, text) from public, anon;
grant execute on function public.apply_bill_advance(jsonb, text) to authenticated;
revoke execute on function public.remove_bill_advance(text, text, text) from public, anon;
grant execute on function public.remove_bill_advance(text, text, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('210', 'bill_advance_adjustments')
  on conflict do nothing;

commit;

-- VERIFY: expect table_exists = 1, policies = 1, app_calls = 2, triggers = 9, restorable = 1.
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'bill_advance_adjustments') as table_exists,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'bill_advance_adjustments') as policies,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('apply_bill_advance', 'remove_bill_advance')) as app_calls,
  (select count(*) from pg_trigger where not tgisinternal and (tgname like 'bill_advance_%' or tgname = 'bill_voucher_amount_guard')) as triggers,
  (select count(*) from public.restore_tables where table_name = 'bill_advance_adjustments') as restorable;
