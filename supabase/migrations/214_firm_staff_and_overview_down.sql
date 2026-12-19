-- Undo 214. Staff who joined keep their login and their societies; invitations still waiting and firm_log are lost
-- (copy firm_log first). We add staff by SQL again, as in 211.

begin;
set local lock_timeout = '10s';

drop function if exists public.firm_society_overview();
drop function if exists public.firm_staff_list();
drop function if exists public.firm_staff_invite(text, text);
drop function if exists public.firm_staff_invite_cancel(uuid);
drop function if exists public.firm_staff_set_active(uuid, boolean);
drop function if exists public.firm_staff_set_access(uuid, uuid, boolean);
drop function if exists public.firm_staff_reset_2fa(uuid);
drop function if exists public.firm_staff_invite_read(text);
drop function if exists public.firm_staff_invite_accept(text, text, text);

create or replace function public.firm_mfa_enroll(p_secret text, p_code text)
returns boolean language plpgsql security definer
set search_path = public, extensions as $fn$
declare me text := _mfa_caller_email(); v_on boolean;
begin
  select mfa_enabled into v_on from firm_users where email = me and is_active for update;
  if v_on is null or (v_on and jwt_mfa_pending()) then raise exception 'not authorized' using errcode = '42501'; end if;
  if length(coalesce(p_secret, '')) < 16 then return false; end if;
  if not app_totp_matches(p_secret, p_code, floor(extract(epoch from now()))::bigint, 1) then return false; end if;
  insert into user_mfa (email, secret, enrolled_at) values (me, p_secret, now())
    on conflict (email) do update set secret = excluded.secret, enrolled_at = now();
  delete from user_mfa_recovery where email = me;
  update firm_users set mfa_enabled = true where email = me;
  perform _mfa_mark_session(me);
  return true;
end;
$fn$;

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
   where o.status = 'pending' and o.channel = 'email' and o.template_key not in ('email_verify', 'user_invite', 'firm_society_invite')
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

delete from public.notification_outbox where template_key = 'firm_staff_invite' and status = 'pending';
drop function if exists public._firm_staff_invite_by(text);
drop function if exists public._firm_end_sessions(public.firm_users);
drop function if exists public._firm_staff_used(uuid);
drop function if exists public._firm_staff_limit();
drop function if exists public._firm_staff_of(public.firm_users, uuid);
drop function if exists public._firm_note(public.firm_users, text, text, text);
drop function if exists public._firm_user();
drop table if exists public.firm_staff_invites;
drop table if exists public.firm_log;
alter table public.firm_users drop column if exists mfa_reset_at;

notify pgrst, 'reload schema';
delete from public.app_migrations where version = '214';

commit;
