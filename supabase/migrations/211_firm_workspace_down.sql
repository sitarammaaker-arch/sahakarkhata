-- Undo 211. Ends all firm access and drops the firm tables WITH their rows (firms, users, links, consent records).
-- Society logins are unaffected: the replaced functions go back to their earlier bodies (085 / 121 / 153 / 173).
-- The firm users' Auth logins stay; without a firm row they can open nothing.

begin;
set local lock_timeout = '10s';

create or replace function public.get_current_society_id()
returns text
language sql
stable
security definer
set search_path to ''
as $function$
  select society_id::text from public.society_users
  where lower(email) = lower(auth.jwt() ->> 'email') and not public.jwt_mfa_pending()
    and is_active is not false   -- 173
  limit 1;
$function$;

create or replace function public.current_user_society_ids()
returns setof text language sql stable security definer
set search_path = public as $fn$
  select su.society_id::text from public.society_users su
  where lower(su.email) = lower(auth.jwt() ->> 'email') and su.is_active
    and not public.jwt_mfa_pending();
$fn$;

create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer
set search_path = public as $fn$
declare
  claims jsonb;
  em text;
  r text;
  b text;
  pending boolean;
begin
  claims := coalesce(event -> 'claims', '{}'::jsonb);
  em := lower(nullif(event #>> '{claims,email}', ''));
  begin
    if em is not null then
      select role, branch_id into r, b
        from public.society_users
       where lower(email) = em and is_active = true
       order by (role = 'admin') desc          -- prefer admin if a user has multiple rows
       limit 1;
      if r is not null then
        claims := jsonb_set(claims, '{user_role}', to_jsonb(r));
      end if;
      if nullif(b, '') is not null then
        claims := jsonb_set(claims, '{user_branch_id}', to_jsonb(b));
      end if;
    end if;
  exception when others then
    null;   -- role/branch claims are optional — never block token issuance for them
  end;
  -- 2FA state (085). Errors fail CLOSED: an unknown state is "pending", not "verified".
  begin
    pending := em is not null and public._mfa_enrolled(em)
      and not exists (select 1 from public.mfa_verified_sessions v
                       where v.session_id = nullif(event #>> '{claims,session_id}', '') and v.email = em);
  exception when others then
    pending := em is not null;
  end;
  claims := jsonb_set(claims, '{mfa_pending}', to_jsonb(coalesce(pending, true)));
  return jsonb_set(event, '{claims}', claims);
end;
$fn$;

create or replace function public.sync_account_opening_event(p_account_id text, p_target_minor bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid    text := public.get_current_society_id();
  v_acc    public.accounts;
  v_juris  text;
  v_target bigint;
  v_prev   bigint;
  v_delta  bigint;
  v_seq    int;
  v_me     text;
  v_ev     public.ledger_events;
begin
  if v_sid is null then raise exception 'post_voucher:not_a_society_user'; end if;
  if auth.jwt() ->> 'user_role' is null then raise exception 'post_voucher:no_role_claim'; end if;
  if not public.jwt_can_write() then raise exception 'post_voucher:role_cannot_write'; end if;
  if exists (select 1 from public.society_settings s where s.society_id::text = v_sid and coalesce(s."fyLocked", false)) then
    raise exception 'post_voucher:fy_locked';
  end if;
  if coalesce(p_account_id, '') = '' then raise exception 'post_voucher:account_not_found'; end if;
  -- Serialise opening appends for this account (two concurrent saves must not both take max+1).
  perform pg_advisory_xact_lock(hashtext('opening:' || v_sid || ':' || p_account_id));

  select * into v_acc from public.accounts a where a.id = p_account_id and a.society_id::text = v_sid;
  if found then
    v_target := coalesce(p_target_minor,
      (case when v_acc."openingBalanceType" = 'debit' then 1 else -1 end) * round(coalesce(v_acc."openingBalance", 0) * 100)::bigint);
  elsif p_target_minor is null then
    raise exception 'post_voucher:account_not_found';
  else
    v_target := p_target_minor;                -- the account row is already deleted (net its journal opening to 0)
  end if;

  select coalesce(sum(case when l ->> 'drCr' = 'Dr' then (l ->> 'amountMinor')::bigint else -(l ->> 'amountMinor')::bigint end), 0)
    into v_prev
  from public.ledger_events e, jsonb_array_elements(coalesce(e.payload -> 'lines', '[]'::jsonb)) l
  where e.society_id = v_sid and e.aggregate_type = 'account' and e.aggregate_id = p_account_id and e.event_type = 'account.opening';
  v_delta := v_target - v_prev;
  if v_delta = 0 then
    return jsonb_build_object('status', 'in_sync', 'accountId', p_account_id, 'events', '[]'::jsonb);
  end if;

  select coalesce(max(e.sequence), 0) + 1 into v_seq from public.ledger_events e
  where e.society_id = v_sid and e.aggregate_type = 'account' and e.aggregate_id = p_account_id;
  select s.jurisdiction into v_juris from public.society_settings s where s.society_id::text = v_sid;
  select u.name into v_me from public.society_users u
  where u.society_id::text = v_sid and lower(u.email) = lower(auth.jwt() ->> 'email') limit 1;

  insert into public.ledger_events (event_id, event_type, schema_version, society_id, jurisdiction, aggregate_type,
                                    aggregate_id, sequence, occurred_at, producer_kind, producer_id, on_behalf_of, reversal_of, payload)
  values ('opening-' || v_sid || '-' || p_account_id || '-' || v_seq, 'account.opening', 1, v_sid, v_juris, 'account', p_account_id, v_seq,
          '2000-01-01T00:00:00Z'::timestamptz, 'human', v_me, null, null,
          jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('accountId', p_account_id,
                                'drCr', case when v_delta > 0 then 'Dr' else 'Cr' end, 'amountMinor', abs(v_delta))),
                             'opening', true, 'adjustment', true, 'prevSignedMinor', v_prev, 'newSignedMinor', v_target))
  returning * into v_ev;
  return jsonb_build_object('status', 'appended', 'accountId', p_account_id, 'events', jsonb_build_array(to_jsonb(v_ev)));
end;
$$;

create or replace function public.audit_log_stamp_actor() returns trigger
  language plpgsql security definer set search_path to ''
as $$
declare
  v_email text := lower(nullif(auth.jwt() ->> 'email', ''));
  v_role  text := nullif(auth.jwt() ->> 'user_role', '');
  v_name  text;
begin
  if v_email is null or coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    return new;
  end if;
  select su.name into v_name
    from public.society_users su
   where lower(su.email) = v_email and su.society_id::text = new.society_id::text
   limit 1;
  new.actor_email := v_email;
  new.actor_role  := coalesce(v_role, new.actor_role);
  new.actor_name  := coalesce(nullif(v_name, ''), new.actor_name);
  return new;
end;
$$;

do $$
declare t record;
begin
  for t in select distinct c.relname, g.tgname from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and g.tgname in ('firm_no_delete', 'firm_no_soft_delete', 'firm_no_opening_change', 'trg_login_one_side') loop
    execute format('drop trigger %I on public.%I', t.tgname, t.relname);
  end loop;
end $$;
drop policy if exists "firm_no_file_delete" on storage.objects;

-- The firm users' 2FA secrets go with them.
delete from public.user_mfa m using public.firm_users u where u.email = m.email;
delete from public.user_mfa_recovery m using public.firm_users u where u.email = m.email;

drop function if exists public.firm_my_status();
drop function if exists public.firm_my_societies();
drop function if exists public.firm_open_society(text);
drop function if exists public.firm_close_society();
drop function if exists public.firm_mfa_gen_recovery(text);
drop function if exists public.firm_mfa_verify_recovery(text);
drop function if exists public.firm_mfa_verify(text);
drop function if exists public.firm_mfa_enroll(text, text);
drop function if exists public.firm_access_set(boolean, text);
drop function if exists public.firm_admin_staff_access(text, text, boolean);
drop function if exists public.firm_admin_unlink(text, text, text, text);
drop function if exists public.firm_admin_link(text, text, text, text, text);
drop function if exists public.firm_admin_create(text, text, text, text, text);
drop function if exists public.firm_admin_add_user(text, text, text, text);
drop function if exists public._firm_guard_table(text);
drop function if exists public._firm_refuse_opening();
drop function if exists public._firm_refuse_delete_unless_unfinished();
drop function if exists public._firm_refuse_delete();
drop function if exists public._firm_open_society();
drop function if exists public._firm_session_society(text, text);
drop function if exists public.jwt_is_firm();

drop table if exists public.firm_active_society;
drop table if exists public.firm_staff_access;
drop table if exists public.firm_society_links;
drop table if exists public.firm_users;
drop table if exists public.firms;
drop table if exists public.firm_access_switch;
drop function if exists public.guard_login_one_side();

notify pgrst, 'reload schema';
delete from public.app_migrations where version = '211';

commit;
