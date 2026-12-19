-- 213 · a deposit that did not finish takes its passbook line back, whoever entered it.
--
-- WHY (found 2026-12-19): a deposit movement is three writes — voucher, passbook line, account balance — and when one
-- fails the app undoes all three (DEP-01). The undo DELETEd the passbook line from the browser, but deposit_transactions
-- lets only admin / societyAdmin / secretary delete. For an accountant the delete matched 0 rows WITHOUT an error: the
-- screen said "nothing was recorded" while the line stayed in the cloud and came back on refresh, so the passbook and the
-- arrears list showed money that was never received. A firm's writing user (211) could not delete it either.
--
-- WHAT: undo_deposit_line(id) removes ONE passbook line, and only a line of a movement that did not finish:
--   · the caller may write, the year is not locked, the line is in the caller's society;
--   · the same login inserted it in the last 30 minutes (change_log, written by the server — the window withdraw_voucher uses);
--   · its voucher does not stand (cancelled, or never saved). A finished deposit can therefore never be removed here.
-- Delete rights do not change for anyone. The removal is written to audit_log.
--
-- No table, column or row changes. Idempotent. Undo: 213_undo_deposit_line_down.sql.

begin;

create or replace function public.undo_deposit_line(p_id text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare
  v_sid   text := public.get_current_society_id();
  v_email text := lower(nullif(btrim(auth.jwt() ->> 'email'), ''));
  v_line  public.deposit_transactions;
begin
  if v_sid is null or v_email is null then raise exception 'undo_deposit:not_a_society_user'; end if;
  if not public.jwt_can_write() then raise exception 'undo_deposit:role_cannot_write'; end if;
  if exists (select 1 from public.society_settings s where s.society_id::text = v_sid and coalesce(s."fyLocked", false)) then
    raise exception 'undo_deposit:fy_locked';
  end if;
  select * into v_line from public.deposit_transactions t where t.id = p_id and t.society_id = v_sid for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;   -- the line never reached the cloud
  if not exists (select 1 from public.change_log c
                  where c.table_name = 'deposit_transactions' and c.row_id = p_id and c.op = 'INSERT' and c.society_id = v_sid
                    and c.actor_email = v_email and c.occurred_at > now() - interval '30 minutes') then
    raise exception 'undo_deposit:not_yours_or_too_old';
  end if;
  if exists (select 1 from public.vouchers v where v.id = v_line."voucherId" and v.society_id::text = v_sid and not coalesce(v."isDeleted", false)) then
    raise exception 'undo_deposit:voucher_stands';
  end if;
  delete from public.deposit_transactions where id = p_id and society_id = v_sid;
  insert into public.audit_log (society_id, entity_type, entity_id, action, before, reason, source)
  values (v_sid, 'deposit', v_line."depositAccountId", 'undo', to_jsonb(v_line), 'Deposit not saved', 'undo_deposit_line');
  return jsonb_build_object('status', 'removed');
end;
$fn$;
revoke execute on function public.undo_deposit_line(text) from public, anon;
grant execute on function public.undo_deposit_line(text) to authenticated;

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('213', 'undo_deposit_line')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect fn = 1, anon_can_call = false, migration = 1.
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'undo_deposit_line') as fn,
  has_function_privilege('anon', 'public.undo_deposit_line(text)', 'execute') as anon_can_call,
  (select count(*) from public.app_migrations where version = '213') as migration;
