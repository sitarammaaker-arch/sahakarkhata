-- 209 · a society can never lose its last active admin, and a one-admin society can undo its own year lock.
--
-- WHY (2026-12-18, a live society): its only admin pressed "Lock FY", found that unlocking needs a DIFFERENT admin,
-- and then switched off their own login in User Management. Nobody could sign in or unlock; it took hand-written SQL.
-- Two more societies were found with no active admin; the change log shows one of them did the same.
--
-- WHAT:
--   1. guard_last_admin — a trigger on society_users. An app login may not deactivate, demote, move or delete the last
--      active admin of a society. It fires only for the `authenticated` role, so SECURITY DEFINER functions, the service
--      role and the SQL Editor (support work, removing a whole society) are not affected.
--   2. unlock_fy_single_admin(reason) — the year unlock for a society with exactly ONE active admin. A reason is
--      required and goes to audit_log in the same transaction. With two or more active admins it refuses: the
--      request / approve-by-another-admin flow (ECR-07) stays as it is.
--
-- No table or column changes; no row is touched by running this. Reversible: 209_last_admin_guard_down.sql.

begin;

create or replace function public.guard_last_admin() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Only a row that IS an active admin can be the last one.
  if old.role is distinct from 'admin' or old.is_active is not true or old.society_id is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and new.role = 'admin' and new.is_active is true and new.society_id = old.society_id then
    return new;   -- still an active admin of the same society
  end if;
  -- Two admins switching each other off at the same moment: one waits, then sees the other's change.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('last_admin:' || old.society_id::text));
  if not exists (
    select 1 from public.society_users u
     where u.society_id = old.society_id and u.id <> old.id and u.role = 'admin' and u.is_active is true
  ) then
    raise exception 'last_admin: the only active admin of a society cannot be switched off, demoted or removed';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke execute on function public.guard_last_admin() from public, anon, authenticated;

drop trigger if exists trg_guard_last_admin on public.society_users;
create trigger trg_guard_last_admin
  before update or delete on public.society_users
  for each row when (current_user = 'authenticated')
  execute function public.guard_last_admin();

create or replace function public.unlock_fy_single_admin(p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_sid    text := public.get_current_society_id();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_cur    public.society_settings;
  v_admins int;
begin
  if v_sid is null or not public.is_society_admin(v_sid) then raise exception 'unlock_fy:admin_only'; end if;
  if length(v_reason) < 5 then raise exception 'unlock_fy:reason_required'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('last_admin:' || v_sid));
  select count(*) into v_admins from public.society_users u
   where u.society_id::text = v_sid and u.role = 'admin' and u.is_active is true;
  if v_admins <> 1 then raise exception 'unlock_fy:second_admin_exists'; end if;
  select * into v_cur from public.society_settings s where s.society_id = v_sid for update;
  if not found or not coalesce(v_cur."fyLocked", false) then raise exception 'unlock_fy:not_locked'; end if;

  update public.society_settings
     set "fyLocked" = false, "fyLockedAt" = null, "fyLockedBy" = null,
         "fyUnlockRequestedBy" = null, "fyUnlockRequestedAt" = null
   where society_id = v_sid;
  -- actor name / email / role are stamped from the login by audit_log_stamp_actor (121).
  insert into public.audit_log (society_id, entity_type, entity_id, action, before, after, reason)
  values (v_sid, 'society', v_sid, 'update',
          jsonb_build_object('fyLocked', true, 'fyLockedAt', v_cur."fyLockedAt", 'fyLockedBy', v_cur."fyLockedBy", 'financialYear', v_cur."financialYear"),
          jsonb_build_object('fyLocked', false, 'singleAdmin', true),
          left(v_reason, 500));
  return jsonb_build_object('status', 'unlocked');
end;
$$;
revoke execute on function public.unlock_fy_single_admin(text) from public, anon;
grant execute on function public.unlock_fy_single_admin(text) to authenticated;

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('209', 'last_admin_guard')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect guard_trigger = 1, unlock_fn = 1, migration = 1.
select
  (select count(*) from pg_trigger where tgname = 'trg_guard_last_admin' and not tgisinternal) as guard_trigger,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'unlock_fy_single_admin') as unlock_fn,
  (select count(*) from public.app_migrations where version = '209') as migration;
