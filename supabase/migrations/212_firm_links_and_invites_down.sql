-- Undo 212. Back to 211: we link firms by SQL, nobody else. Drops the invitations and the consent record WITH its rows;
-- take a copy of firm_consents first. Links approved by a society stay. A link whose society has not approved it yet (a firm
-- still setting up) is ENDED: 211 knows no window and would give it full writing access.

begin;
set local lock_timeout = '10s';

drop trigger if exists firm_record_consent on public.firm_society_links;
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'firm_society_links' and column_name = 'setup_until') then
    update public.firm_society_links set status = 'ended', ended_at = now(), ended_by = 'migration 212 undone', ended_reason = 'not approved by the society yet'
     where status = 'active' and setup_until is not null;
  end if;
end $$;

drop function if exists public.society_firm_lookup(text);
drop function if exists public.society_firm_link(text, text, text);
drop function if exists public.society_firm_remove(uuid, text);
drop function if exists public.society_firm_list();
drop function if exists public.firm_create_society(uuid, jsonb, jsonb, jsonb, text, text);
drop function if exists public.firm_invite_resend(uuid, text, text);
drop function if exists public.firm_my_desk();
drop function if exists public.society_invite_read(text);
drop function if exists public.society_invite_accept(text, text, text, boolean, text);
drop trigger if exists firm_view_only on public.audit_objections;
drop function if exists public._firm_refuse_view_only();

create or replace function public._firm_session_society(p_email text, p_session text)
returns table (society_id text, role text)
language sql stable security definer
set search_path = '' as $fn$
  select l.society_id::text, case l.kind when 'write' then 'accountant' else 'auditor' end
    from public.firm_active_society a
    join public.firm_users u         on u.id = a.firm_user_id
    join public.firms f              on f.id = u.firm_id
    join public.firm_society_links l on l.id = a.link_id and l.firm_id = f.id
   where a.session_id = p_session
     and u.email = p_email and u.is_active and u.mfa_enabled
     and f.status = 'active' and l.status = 'active'
     and (u.role = 'owner' or exists (select 1 from public.firm_staff_access s where s.firm_user_id = u.id and s.link_id = l.id))
     and exists (select 1 from public.mfa_verified_sessions v where v.session_id = p_session and v.email = p_email)
     and exists (select 1 from public.firm_access_switch w where w.enabled);
$fn$;
revoke execute on function public._firm_session_society(text, text) from public, anon, authenticated, service_role;

create or replace function public._firm_refuse_opening()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
begin
  if public.jwt_is_firm() and (
       (tg_op = 'INSERT' and abs(coalesce(new."openingBalance", 0)) >= 0.005)
    or (tg_op = 'UPDATE' and (coalesce(new."openingBalance", 0) <> coalesce(old."openingBalance", 0)
        or (coalesce(new."openingBalance", 0) <> 0 and new."openingBalanceType" is distinct from old."openingBalanceType")))) then
    raise exception 'firm_opening_refused' using errcode = 'PT403';
  end if;
  return new;
end;
$fn$;
revoke execute on function public._firm_refuse_opening() from public, anon, authenticated, service_role;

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

  if public.jwt_is_firm() then raise exception 'firm_opening_refused' using errcode = 'PT403'; end if;   -- 211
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

create or replace function public.firm_open_society(p_society_id text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare
  v_email text := lower(nullif(auth.jwt() ->> 'email', ''));
  v_sess  text := nullif(auth.jwt() ->> 'session_id', '');
  v_user  uuid;
  v_link  uuid;
  v_kind  text;
begin
  if v_email is null or v_sess is null or public.jwt_mfa_pending() then raise exception 'firm_not_signed_in' using errcode = 'PT403'; end if;
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then raise exception 'firm_access_off' using errcode = 'PT403'; end if;
  select u.id, l.id, l.kind into v_user, v_link, v_kind
    from public.firm_users u
    join public.firms f              on f.id = u.firm_id and f.status = 'active'
    join public.firm_society_links l on l.firm_id = f.id and l.status = 'active' and l.society_id::text = p_society_id
   where u.email = v_email and u.is_active and u.mfa_enabled
     and exists (select 1 from public.mfa_verified_sessions v where v.session_id = v_sess and v.email = v_email)
     and (u.role = 'owner' or exists (select 1 from public.firm_staff_access a where a.firm_user_id = u.id and a.link_id = l.id));
  if v_link is null then raise exception 'firm_no_access' using errcode = 'PT403'; end if;
  insert into public.firm_active_society as a (session_id, firm_user_id, link_id, opened_at) values (v_sess, v_user, v_link, now())
    on conflict (session_id) do update set firm_user_id = excluded.firm_user_id, link_id = excluded.link_id, opened_at = now();
  -- Sessions that no longer exist.
  if to_regclass('auth.sessions') is not null then
    execute 'delete from public.firm_active_society a where a.opened_at < now() - interval ''1 day''
               and not exists (select 1 from auth.sessions s where s.id::text = a.session_id)';
  end if;
  -- The society can see when an outside firm opened its books (name stamped by audit_log_stamp_actor).
  insert into public.audit_log (society_id, entity_type, entity_id, action, after, source)
  values (p_society_id, 'firm', v_link::text, 'open', jsonb_build_object('kind', v_kind), 'firm');
  return jsonb_build_object('societyId', p_society_id, 'role', case v_kind when 'write' then 'accountant' else 'auditor' end);
end;
$fn$;

create or replace function public.firm_my_status()
returns jsonb language sql stable security definer
set search_path = '' as $fn$
  select jsonb_build_object(
           'name', u.name, 'email', u.email, 'role', u.role, 'firmName', f.name, 'firmKind', f.kind,
           'mfaEnabled', u.mfa_enabled, 'mfaPending', public.jwt_mfa_pending(),
           'active', u.is_active and f.status = 'active',
           'accessOn', exists (select 1 from public.firm_access_switch w where w.enabled),
           'open', case when public.jwt_mfa_pending() then null else (
              select jsonb_build_object('societyId', o.society_id, 'role', o.role,
                                        'societyName', (select s.name from public.societies s where s.id::text = o.society_id))
                from public._firm_session_society(u.email, auth.jwt() ->> 'session_id') o) end)
    from public.firm_users u join public.firms f on f.id = u.firm_id
   where u.email = lower(auth.jwt() ->> 'email');
$fn$;
revoke execute on function public.firm_my_status() from public, anon;
revoke execute on function public.firm_open_society(text) from public, anon;

create or replace function public.claim_outbox(p_limit integer default 20, p_daily_cap integer default 90)
returns setof public.notification_outbox
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
  v_room      integer;
begin
  update public.notification_outbox
     set status = 'failed', locked_until = null, last_error = coalesce(last_error, 'lease expired') || ' · gave up after 5 attempts'
   where status = 'sending' and locked_until < now() and attempts >= 5;

  update public.notification_outbox o
     set status = 'suppressed', last_error = 'suppressed: ' || s.reason
    from public.email_suppression s
   where o.status = 'pending' and o.channel = 'email' and o.recipient = s.email;

  -- Never send to an unproved address — except the two emails that carry the proof link.
  update public.notification_outbox o
     set status = 'skipped', last_error = 'unverified recipient'
   where o.status = 'pending' and o.channel = 'email' and o.template_key not in ('email_verify', 'user_invite')
     and not exists (select 1 from public.email_verifications v
                      where v.email = o.recipient and v.verified_at is not null);

  select greatest(0, coalesce(p_daily_cap, 90) - count(*))::integer into v_room
    from public.notification_outbox
   where channel = 'email' and sent_at >= v_day_start;
  v_room := least(v_room, greatest(0, coalesce(p_limit, 20)));
  if v_room = 0 then return; end if;

  return query
  update public.notification_outbox o
     set status = 'sending', attempts = o.attempts + 1, locked_until = now() + interval '5 minutes'
   where o.id in (
     select id from public.notification_outbox
      where channel = 'email'
        and ((status = 'pending' and scheduled_at <= now())
          or (status = 'sending' and locked_until < now()))
      order by scheduled_at
      limit v_room
      for update skip locked)
  returning o.*;
end;
$$;
revoke execute on function public.claim_outbox(integer, integer) from public, anon, authenticated;

drop function if exists public._firm_in_setup(text);
drop function if exists public._firm_link_role(text, timestamptz, uuid);
drop function if exists public._firm_society_admin();
drop function if exists public._firm_by_code(text, text);
drop function if exists public._firm_owner();
drop function if exists public._firm_bearer_email_ok(text);
drop function if exists public._firm_send_invite(uuid);
drop function if exists public._firm_pick(jsonb, text[]);
drop function if exists public._firm_record_consent();
drop table if exists public.firm_code_tries;
drop table if exists public.firm_society_invites;
drop table if exists public.firm_consents;
drop table if exists public.firm_consent_texts;
alter table public.firm_society_links drop constraint if exists firm_society_links_setup_check;
alter table public.firm_society_links drop constraint if exists firm_society_links_route_check;
alter table public.firm_society_links drop column if exists route;
alter table public.firm_society_links drop column if exists setup_until;
alter table public.firm_society_links drop column if exists approved_email;
alter table public.firm_society_links drop column if exists ended_email;

notify pgrst, 'reload schema';
delete from public.app_migrations where version = '212';

commit;
