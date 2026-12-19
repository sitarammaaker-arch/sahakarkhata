-- 214 · Firm Workspace, phase 3: the firm's daily work. A summary of its societies, and its own staff.
-- Plan: docs/plans/FIRM-WORKSPACE-PLAN.md · approved by the founder 2026-12-19. Builds on 211 and 212.
--
-- THE SUMMARY (firm_society_overview) gives counts, dates and the plan of the societies this login may open. No amount, no
-- account, no name of a person. A staff user gets only the societies the owner gave them.
--
-- STAFF. The owner invites by email; the person sets a password from the mail and becomes a staff user. Nothing is written
-- to firm_users before that: a firm cannot occupy somebody's address. The link is in the mail only — no function returns it
-- and only its hash is kept. A new staff user may open no society until the owner gives one.
--   · The owner acts on staff of the owner's own firm only (_firm_staff_of). No function changes a role, or touches an owner.
--   · Switching a user off, taking a society away and a 2FA reset end the open session at once (211's gate reads the tables
--     on every request).
--   · 2FA reset (founder 2026-12-19: the owner may, for staff). The next 2FA must be set up in a login made AFTER the reset:
--     a browser still signed in on the lost phone cannot enrol its own.
--   · At most 10 staff per firm, waiting invitations included (founder 2026-12-19, for the pilot).
--
-- firm_log keeps what the owner did, by whom and when. No API role can read or write it.
--
-- AFTER THIS: deploy send-worker (new template firm_staff_invite). Undo: 214_firm_staff_and_overview_down.sql.

begin;
set local client_min_messages = warning;
set local lock_timeout = '10s';

alter table public.firm_users add column if not exists mfa_reset_at timestamptz;

-- Only invitations still waiting; a row is deleted when it is used or withdrawn.
create table if not exists public.firm_staff_invites (
  id         uuid primary key default gen_random_uuid(),
  firm_id    uuid not null references public.firms(id) on delete cascade,
  email      text not null check (email = lower(btrim(email))),
  name       text not null check (btrim(name) <> ''),
  token_hash text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (firm_id, email)
);

create table if not exists public.firm_log (
  id       bigint generated always as identity primary key,
  firm_id  uuid not null references public.firms(id) on delete cascade,
  at       timestamptz not null default now(),
  by_email text,
  action   text not null check (action in ('invite', 'invite_cancel', 'joined', 'on', 'off', 'access_on', 'access_off', 'reset_2fa')),
  target   text not null,
  detail   text
);
create index if not exists idx_firm_log_firm_at on public.firm_log (firm_id, at);

do $$
declare t text;
begin
  foreach t in array array['firm_staff_invites', 'firm_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
end $$;

-- ── the summary ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Any active user of an active firm, with 2FA passed in this session and the switch on.
create or replace function public._firm_user()
returns public.firm_users language plpgsql stable security definer
set search_path = '' as $fn$
declare v_email text := lower(nullif(auth.jwt() ->> 'email', '')); u public.firm_users;
begin
  if not public.jwt_is_firm() or v_email is null or public.jwt_mfa_pending() then raise exception 'firm_not_signed_in' using errcode = 'PT403'; end if;
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then raise exception 'firm_access_off' using errcode = 'PT403'; end if;
  select x.* into u from public.firm_users x join public.firms f on f.id = x.firm_id and f.status = 'active'
   where x.email = v_email and x.is_active and x.mfa_enabled
     and exists (select 1 from public.mfa_verified_sessions v where v.session_id = auth.jwt() ->> 'session_id' and v.email = v_email);
  if u.id is null then raise exception 'firm_not_signed_in' using errcode = 'PT403'; end if;
  return u;
end;
$fn$;
revoke execute on function public._firm_user() from public, anon, authenticated, service_role;

-- Counted on the day a voucher was ENTERED, not its date: an old year being typed in today is today's work.
-- vouchers."createdAt" is UTC without a zone.
create or replace function public.firm_society_overview()
returns jsonb language plpgsql stable security definer
set search_path = '' as $fn$
declare
  u       public.firm_users := public._firm_user();
  v_month timestamp := (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') at time zone 'UTC';
begin
  return jsonb_build_object('societies', coalesce((
    select jsonb_agg(jsonb_build_object(
             'societyId', l.society_id, 'name', s.name, 'kind', l.kind, 'role', public._firm_link_role(l.kind, l.setup_until, l.society_id),
             'lastEntry', (v.last_at at time zone 'UTC' at time zone 'Asia/Kolkata')::date, 'monthEntries', v.month_n, 'pending', v.pending_n, 'objections', o.n,
             'plan', b.plan, 'planStatus', b.status, 'planEnd', b.period_end)
             order by v.last_at nulls first, s.name)
      from public.firm_society_links l
      join public.societies s on s.id = l.society_id
      left join public.subscriptions b on b.society_id = l.society_id::text
      cross join lateral (
        select max(x."createdAt") last_at, count(*) filter (where x."createdAt" >= v_month) month_n, count(*) filter (where x."approvalStatus" = 'pending') pending_n
          from public.vouchers x
         where x.society_id = l.society_id::text and x."isDeleted" is not true and x."approvalStatus" is distinct from 'rejected') v
      cross join lateral (
        select count(*) n from public.audit_objections a
         where a.society_id = l.society_id::text and a."isDeleted" is not true and a.status is distinct from 'rectified') o
     where l.firm_id = u.firm_id and l.status = 'active'
       and (u.role = 'owner' or exists (select 1 from public.firm_staff_access a where a.firm_user_id = u.id and a.link_id = l.id))), '[]'::jsonb));
end;
$fn$;

-- ── the firm's staff: the owner only ─────────────────────────────────────────────────────────────────────────────────
create or replace function public._firm_note(p_owner public.firm_users, p_action text, p_target text, p_detail text default null)
returns void language sql security definer
set search_path = '' as $fn$
  insert into public.firm_log (firm_id, by_email, action, target, detail) values (p_owner.firm_id, p_owner.email, p_action, p_target, p_detail);
$fn$;
revoke execute on function public._firm_note(public.firm_users, text, text, text) from public, anon, authenticated, service_role;

-- A staff user of this owner's own firm, or nothing. Never an owner.
create or replace function public._firm_staff_of(p_owner public.firm_users, p_user_id uuid)
returns public.firm_users language sql stable security definer
set search_path = '' as $fn$
  select x from public.firm_users x where x.id = p_user_id and x.firm_id = p_owner.firm_id and x.role = 'staff';
$fn$;
revoke execute on function public._firm_staff_of(public.firm_users, uuid) from public, anon, authenticated, service_role;

create or replace function public._firm_staff_limit()
returns integer language sql immutable
set search_path = '' as $fn$ select 10 $fn$;
revoke execute on function public._firm_staff_limit() from public, anon, authenticated, service_role;

create or replace function public._firm_staff_used(p_firm_id uuid)
returns integer language sql stable security definer
set search_path = '' as $fn$
  select (select count(*) from public.firm_users x where x.firm_id = p_firm_id and x.role = 'staff' and x.is_active)::int
       + (select count(*) from public.firm_staff_invites i where i.firm_id = p_firm_id)::int;
$fn$;
revoke execute on function public._firm_staff_used(uuid) from public, anon, authenticated, service_role;

-- End what this user has open: the session must pass 2FA again.
create or replace function public._firm_end_sessions(p_user public.firm_users)
returns void language sql security definer
set search_path = '' as $fn$
  delete from public.firm_active_society a where a.firm_user_id = p_user.id;
  delete from public.mfa_verified_sessions v where v.email = p_user.email;
$fn$;
revoke execute on function public._firm_end_sessions(public.firm_users) from public, anon, authenticated, service_role;

create or replace function public.firm_staff_list()
returns jsonb language plpgsql stable security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner();
begin
  return jsonb_build_object(
    'limit', public._firm_staff_limit(), 'used', public._firm_staff_used(u.firm_id),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'email', x.email, 'active', x.is_active, 'mfa', x.mfa_enabled,
        'societies', coalesce((select jsonb_agg(l.society_id) from public.firm_staff_access a join public.firm_society_links l on l.id = a.link_id and l.status = 'active' where a.firm_user_id = x.id), '[]'::jsonb))
        order by x.is_active desc, x.name) from public.firm_users x where x.firm_id = u.firm_id and x.role = 'staff'), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'email', i.email, 'expiresAt', i.expires_at) order by i.created_at)
        from public.firm_staff_invites i where i.firm_id = u.firm_id), '[]'::jsonb));
end;
$fn$;

-- A new invitation, or the same address again: then the earlier link stops working.
create or replace function public.firm_staff_invite(p_name text, p_email text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare
  u       public.firm_users := public._firm_owner();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name  text := btrim(coalesce(p_name, ''));
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
  v_id    uuid;
  v_firm  text;
begin
  -- The name goes into a mail to someone who did not ask for it: no links, no line breaks.
  if length(v_name) not between 2 and 100 or v_name ~* '(://|www\.|[[:cntrl:]<>])' then return jsonb_build_object('ok', false, 'error', 'staff_name'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('firm_staff:' || u.firm_id::text));
  if exists (select 1 from public.firm_users x where x.firm_id = u.firm_id and x.email = v_email) then return jsonb_build_object('ok', false, 'error', 'staff_exists'); end if;
  if not public._firm_bearer_email_ok(v_email) then return jsonb_build_object('ok', false, 'error', 'staff_email'); end if;
  select i.id into v_id from public.firm_staff_invites i where i.firm_id = u.firm_id and i.email = v_email;
  if v_id is null and public._firm_staff_used(u.firm_id) >= public._firm_staff_limit() then return jsonb_build_object('ok', false, 'error', 'staff_limit'); end if;
  -- Counted in the log, so withdrawing and inviting again does not start the count over.
  if (select count(*) from public.firm_log g where g.action = 'invite' and g.target = v_email and g.at > now() - interval '1 day') >= 3
     or (select count(*) from public.firm_log g where g.firm_id = u.firm_id and g.action = 'invite' and g.at > now() - interval '1 day') >= 20 then
    return jsonb_build_object('ok', false, 'error', 'too_many_sends');
  end if;
  insert into public.firm_staff_invites as i (firm_id, email, name, token_hash, expires_at)
  values (u.firm_id, v_email, v_name, encode(extensions.digest(v_token, 'sha256'), 'hex'), now() + interval '7 days')
    on conflict (firm_id, email) do update set name = excluded.name, token_hash = excluded.token_hash, expires_at = excluded.expires_at
  returning i.id into v_id;
  delete from public.notification_outbox o where o.template_key = 'firm_staff_invite' and o.status = 'pending' and o.idempotency_key like 'firm_staff_invite:' || v_id::text || ':%';
  select f.name into v_firm from public.firms f where f.id = u.firm_id;
  perform public.enqueue_notification(null, 'firm_staff_invite', v_email,
    jsonb_build_object('token', v_token, 'name', v_name, 'firm_name', v_firm, 'by', u.name), 'firm_staff_invite:' || v_id::text || ':' || gen_random_uuid()::text);
  perform public._firm_note(u, 'invite', v_email, v_name);
  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.firm_staff_invite_cancel(p_invite_id uuid)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner(); v_email text;
begin
  delete from public.firm_staff_invites i where i.id = p_invite_id and i.firm_id = u.firm_id returning i.email into v_email;
  if v_email is null then return jsonb_build_object('ok', false, 'error', 'staff_gone'); end if;
  delete from public.notification_outbox o where o.template_key = 'firm_staff_invite' and o.status = 'pending' and o.idempotency_key like 'firm_staff_invite:' || p_invite_id::text || ':%';
  perform public._firm_note(u, 'invite_cancel', v_email);
  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.firm_staff_set_active(p_user_id uuid, p_on boolean)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner(); t public.firm_users;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('firm_staff:' || u.firm_id::text));
  t := public._firm_staff_of(u, p_user_id);
  if t.id is null or p_on is null then return jsonb_build_object('ok', false, 'error', 'staff_gone'); end if;
  if t.is_active = p_on then return jsonb_build_object('ok', true); end if;
  if p_on and public._firm_staff_used(u.firm_id) >= public._firm_staff_limit() then return jsonb_build_object('ok', false, 'error', 'staff_limit'); end if;
  update public.firm_users x set is_active = p_on where x.id = t.id;
  if not p_on then perform public._firm_end_sessions(t); end if;
  perform public._firm_note(u, case when p_on then 'on' else 'off' end, t.email);
  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.firm_staff_set_access(p_user_id uuid, p_society_id uuid, p_on boolean)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner(); t public.firm_users := public._firm_staff_of(u, p_user_id); v_link uuid;
begin
  if t.id is null or p_on is null then return jsonb_build_object('ok', false, 'error', 'staff_gone'); end if;
  select l.id into v_link from public.firm_society_links l where l.firm_id = u.firm_id and l.society_id = p_society_id and l.status = 'active';
  if v_link is null then return jsonb_build_object('ok', false, 'error', 'society_gone'); end if;
  if p_on then
    insert into public.firm_staff_access (firm_user_id, link_id) values (t.id, v_link) on conflict do nothing;
  else
    delete from public.firm_staff_access a where a.firm_user_id = t.id and a.link_id = v_link;
    delete from public.firm_active_society a where a.firm_user_id = t.id and a.link_id = v_link;
  end if;
  perform public._firm_note(u, case when p_on then 'access_on' else 'access_off' end, t.email, p_society_id::text);
  return jsonb_build_object('ok', true);
end;
$fn$;

create or replace function public.firm_staff_reset_2fa(p_user_id uuid)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner(); t public.firm_users := public._firm_staff_of(u, p_user_id);
begin
  if t.id is null then return jsonb_build_object('ok', false, 'error', 'staff_gone'); end if;
  update public.firm_users x set mfa_enabled = false, mfa_reset_at = now() where x.id = t.id;
  delete from public.user_mfa m where m.email = t.email;
  delete from public.user_mfa_recovery r where r.email = t.email;
  perform public._firm_end_sessions(t);
  perform public._firm_note(u, 'reset_2fa', t.email);
  return jsonb_build_object('ok', true);
end;
$fn$;

-- 211's body + after a reset, the first code must come from a login made after it.
create or replace function public.firm_mfa_enroll(p_secret text, p_code text)
returns boolean language plpgsql security definer
set search_path = public, extensions as $fn$
declare me text := _mfa_caller_email(); v_on boolean; v_reset timestamptz;
begin
  select mfa_enabled, mfa_reset_at into v_on, v_reset from firm_users where email = me and is_active for update;
  if v_on is null or (v_on and jwt_mfa_pending()) then raise exception 'not authorized' using errcode = '42501'; end if;
  if not v_on and v_reset is not null and not exists (
       select 1 from auth.sessions s where s.id::text = auth.jwt() ->> 'session_id' and s.created_at >= v_reset) then   -- 214
    raise exception 'firm_sign_in_again' using errcode = 'PT403';
  end if;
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

-- ── the invited person's side: the token from the mail is the only key ───────────────────────────────────────────────
create or replace function public._firm_staff_invite_by(p_token text)
returns public.firm_staff_invites language sql stable security definer
set search_path = '' as $fn$
  select i from public.firm_staff_invites i join public.firms f on f.id = i.firm_id and f.status = 'active'
   where p_token ~ '^[0-9a-f]{48}$' and i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and i.expires_at > now();
$fn$;
revoke execute on function public._firm_staff_invite_by(text) from public, anon, authenticated, service_role;

create or replace function public.firm_staff_invite_read(p_token text)
returns jsonb language sql stable security definer
set search_path = '' as $fn$
  select jsonb_build_object('firmName', f.name, 'firmKind', f.kind, 'name', i.name, 'email', i.email)
    from public._firm_staff_invite_by(p_token) i join public.firms f on f.id = i.firm_id;
$fn$;

create or replace function public.firm_staff_invite_accept(p_token text, p_name text, p_password text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare i public.firm_staff_invites := public._firm_staff_invite_by(p_token); v_name text := btrim(coalesce(p_name, '')); v_uid uuid := gen_random_uuid();
begin
  if i.id is null then return jsonb_build_object('ok', false, 'error', 'bad_link'); end if;
  if length(v_name) not between 2 and 100 or v_name ~* '(://|[[:cntrl:]<>])' then return jsonb_build_object('ok', false, 'error', 'staff_name'); end if;
  if length(coalesce(p_password, '')) < 6 then return jsonb_build_object('ok', false, 'error', 'password_short'); end if;
  if not public._firm_bearer_email_ok(i.email) then return jsonb_build_object('ok', false, 'error', 'staff_email'); end if;
  delete from public.firm_staff_invites x where x.id = i.id and x.token_hash = i.token_hash;
  if not found then return jsonb_build_object('ok', false, 'error', 'bad_link'); end if;   -- used or replaced a moment ago
  -- The login, as app_register_admin (094) makes it. The link reached this address, so it is confirmed.
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', i.email, extensions.crypt(p_password, extensions.gen_salt('bf')), now(), now(), now(),
    jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')), jsonb_build_object('name', v_name), '', '', '', '', '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at)
  values (gen_random_uuid(), v_uid, v_uid::text, jsonb_build_object('sub', v_uid::text, 'email', i.email, 'email_verified', true, 'phone_verified', false), 'email', now(), now());
  insert into public.firm_users (firm_id, email, name, role) values (i.firm_id, i.email, v_name, 'staff');
  insert into public.firm_log (firm_id, by_email, action, target) values (i.firm_id, i.email, 'joined', i.email);
  return jsonb_build_object('ok', true, 'email', i.email);
end;
$fn$;

revoke execute on function public.firm_society_overview() from public, anon, service_role;
revoke execute on function public.firm_staff_list() from public, anon, service_role;
revoke execute on function public.firm_staff_invite(text, text) from public, anon, service_role;
revoke execute on function public.firm_staff_invite_cancel(uuid) from public, anon, service_role;
revoke execute on function public.firm_staff_set_active(uuid, boolean) from public, anon, service_role;
revoke execute on function public.firm_staff_set_access(uuid, uuid, boolean) from public, anon, service_role;
revoke execute on function public.firm_staff_reset_2fa(uuid) from public, anon, service_role;
revoke execute on function public.firm_mfa_enroll(text, text) from public, anon;
-- anon-exec: firm_staff_invite_read — the invited person has no login yet; a 192-bit token from the mail is the key
-- anon-exec: firm_staff_invite_accept — same: it makes that login
revoke execute on function public.firm_staff_invite_read(text) from public, service_role;
revoke execute on function public.firm_staff_invite_accept(text, text, text) from public, service_role;
grant execute on function public.firm_society_overview(), public.firm_staff_list(), public.firm_staff_invite(text, text), public.firm_staff_invite_cancel(uuid),
  public.firm_staff_set_active(uuid, boolean), public.firm_staff_set_access(uuid, uuid, boolean), public.firm_staff_reset_2fa(uuid) to authenticated;
grant execute on function public.firm_staff_invite_read(text), public.firm_staff_invite_accept(text, text, text) to anon, authenticated;

-- 212's body: one more mail that carries its own proof link.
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

  -- Never send to an unproved address — except the emails that carry the proof link.
  update public.notification_outbox o
     set status = 'skipped', last_error = 'unverified recipient'
   where o.status = 'pending' and o.channel = 'email' and o.template_key not in ('email_verify', 'user_invite', 'firm_society_invite', 'firm_staff_invite')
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

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('214', 'firm_staff_and_overview')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect new_tables = 2, new_functions = 9, staff_invites = 0, switch_on = false, migration = 1.
select
  (select count(*) from pg_tables where schemaname = 'public' and tablename in ('firm_staff_invites', 'firm_log')) as new_tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'firm\_staff\_%' or p.proname = 'firm_society_overview')) as new_functions,
  (select count(*) from public.firm_staff_invites) as staff_invites,
  (select enabled from public.firm_access_switch) as switch_on,
  (select count(*) from public.app_migrations where version = '214') as migration;
