-- 212 · Firm Workspace, phase 2: a society links a firm, removes it, and a firm sets up a new society.
-- Plan: docs/plans/FIRM-WORKSPACE-PLAN.md · design approved by the founder 2026-12-19. Builds on 211.
--
-- WHO MAY MAKE A LINK. Only an Admin of the society, and only for the society that Admin is signed in to:
--   · society_firm_link()     — the Admin types the firm's code. Nothing lists or searches societies or firms.
--   · society_invite_accept() — the office-bearer of a society the firm set up becomes its Admin and, in the same step,
--                               keeps the firm or removes it.
--   No function lets a firm user approve a link, and none takes a society id from a society's Admin.
--
-- A SOCIETY THE FIRM SETS UP has no user at all until the office-bearer accepts. Its link carries setup_until (30 days,
-- set here, never extended by the app). _firm_link_role() is the one rule for what such a link may do:
--   window running AND the society has no user → accountant, and opening balances may be entered (_firm_in_setup);
--   window over, or a user exists without having kept the firm → viewer: look, change nothing.
--   Everything else 211 refuses stays refused during the window: delete, FY lock, settings, users, restore.
--
-- THE INVITATION goes to the office-bearer's email only. The firm never receives the token: no function returns it, only
-- its hash is kept with the invitation, and notification_outbox (which holds it until sent) is readable by no client.
--
-- CONSENT. firm_consents is written by a trigger on the links table, so no path can make or end a link without a record,
-- including ours by SQL. It keeps the wording itself. New wording = a new row in firm_consent_texts, no release needed.
--
-- TRIAL (founder 2026-12-19): the society's 30-day trial starts again, once, when the office-bearer joins.
--
-- FY lock: linking or removing a firm is access, not accounts, and must work on a locked year (an auditor comes after it).
--
-- anon-exec: society_invite_read — the office-bearer has no login yet; the 192-bit token from the mail is the key.
-- anon-exec: society_invite_accept — same.
-- anon-exec: sync_account_opening_event — 103 revoked anon; kept by CREATE OR REPLACE.
--
-- Idempotent. Undo: 212_firm_links_and_invites_down.sql.

begin;
set local client_min_messages = warning;
set local lock_timeout = '10s';

-- ── the link: how it was made, and how long a firm may set up ────────────────────────────────────────────────────────
alter table public.firm_society_links add column if not exists route          text not null default 'support';
alter table public.firm_society_links add column if not exists setup_until    timestamptz;   -- null = approved by the society
alter table public.firm_society_links add column if not exists approved_email text;
alter table public.firm_society_links add column if not exists ended_email    text;
alter table public.firm_society_links drop constraint if exists firm_society_links_route_check;
alter table public.firm_society_links add constraint firm_society_links_route_check check (route in ('support', 'society', 'invite'));
alter table public.firm_society_links drop constraint if exists firm_society_links_setup_check;
alter table public.firm_society_links add constraint firm_society_links_setup_check check (setup_until is null or (kind = 'write' and route = 'invite'));

create table if not exists public.firm_consent_texts (
  version    text not null,
  kind       text not null check (kind in ('write', 'audit')),
  text_hi    text not null,
  text_en    text not null,
  is_current boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (version, kind)
);
create unique index if not exists firm_consent_texts_one_current on public.firm_consent_texts (kind) where is_current;

insert into public.firm_consent_texts (version, kind, text_hi, text_en, is_current)
select v.version, v.kind, v.hi, v.en, not exists (select 1 from public.firm_consent_texts t where t.kind = v.kind and t.is_current)
from (values
  ('draft-1', 'write',
   'समिति इस firm को अपने खातों में एंट्री और सुधार करने तथा रिपोर्ट देखने की अनुमति देती है। Firm यहाँ दर्ज सदस्यों, ग्राहकों, सप्लायरों और कर्मचारियों की जानकारी भी देख सकेगी, और उसे सिर्फ़ समिति के काम के लिए इस्तेमाल करेगी। Firm कोई रिकॉर्ड मिटा नहीं सकती और Admin नहीं बन सकती। सारा डेटा समिति का रहेगा। समिति का Admin जब चाहे firm को हटा सकता है और पहुँच उसी समय बंद हो जाएगी। मुझे समिति की ओर से यह अनुमति देने का अधिकार है।',
   'The society allows this firm to make and correct entries in its books and to view its reports. The firm will also see the details of members, customers, suppliers and employees recorded here, and will use them only for the society''s work. The firm cannot delete any record and cannot become Admin. All data remains the society''s. The society''s Admin can remove the firm at any time and its access ends at once. I am authorised to give this permission on behalf of the society.'),
  ('draft-1', 'audit',
   'समिति इस firm को ऑडिट के लिए अपने खाते और रिपोर्ट देखने तथा ऑडिट आपत्ति दर्ज करने की अनुमति देती है। Firm यहाँ दर्ज सदस्यों, ग्राहकों, सप्लायरों और कर्मचारियों की जानकारी भी देख सकेगी, और उसे सिर्फ़ ऑडिट के लिए इस्तेमाल करेगी। Firm खातों में एंट्री नहीं कर सकती, कोई रिकॉर्ड मिटा नहीं सकती और Admin नहीं बन सकती। सारा डेटा समिति का रहेगा। समिति का Admin जब चाहे firm को हटा सकता है और पहुँच उसी समय बंद हो जाएगी। मुझे समिति की ओर से यह अनुमति देने का अधिकार है।',
   'The society allows this firm to view its books and reports for audit and to record audit objections. The firm will also see the details of members, customers, suppliers and employees recorded here, and will use them only for the audit. The firm cannot make entries, cannot delete any record and cannot become Admin. All data remains the society''s. The society''s Admin can remove the firm at any time and its access ends at once. I am authorised to give this permission on behalf of the society.')
) as v(version, kind, hi, en)
on conflict (version, kind) do nothing;

-- The record. No foreign keys: it must outlive the firm and the link it speaks of.
create table if not exists public.firm_consents (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  society_id uuid not null,
  link_id    uuid not null,
  firm_id    uuid not null,
  firm_name  text not null,
  action     text not null check (action in ('setup', 'granted', 'declined', 'ended')),
  kind       text not null,
  route      text not null,
  version    text,
  text_hi    text,
  text_en    text,
  by_name    text,
  by_email   text,
  reason     text
);
create index if not exists idx_firm_consents_society on public.firm_consents (society_id, at);

create table if not exists public.firm_society_invites (
  link_id      uuid primary key references public.firm_society_links(id) on delete cascade,
  email        text not null check (email = lower(btrim(email))),
  name         text not null,
  token_hash   text unique,
  expires_at   timestamptz not null,
  sent_at      timestamptz[] not null default '{}',
  accepted_at  timestamptz
);

-- Wrong firm codes typed by a society's Admin (counted per login, kept for a day).
create table if not exists public.firm_code_tries (
  id    bigint generated always as identity primary key,
  email text not null,
  at    timestamptz not null default now()
);
create index if not exists idx_firm_code_tries on public.firm_code_tries (email, at);

do $$
declare t text;
begin
  foreach t in array array['firm_consent_texts', 'firm_consents', 'firm_society_invites', 'firm_code_tries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
end $$;
select public._firm_guard_table('firm_consents');

-- ── the consent record writes itself ─────────────────────────────────────────────────────────────────────────────────
create or replace function public._firm_record_consent()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
declare
  v_action text;
  v_text   public.firm_consent_texts;
begin
  if tg_op = 'INSERT' then
    v_action := case when new.setup_until is not null then 'setup' else 'granted' end;
  elsif old.status = 'active' and new.status = 'ended' then
    v_action := case when old.setup_until is not null then 'declined' else 'ended' end;
  elsif old.setup_until is not null and new.setup_until is null then
    v_action := 'granted';
  else
    return new;
  end if;
  if v_action = 'granted' then
    select * into v_text from public.firm_consent_texts t where t.version = new.consent_version and t.kind = new.kind;
  end if;
  insert into public.firm_consents (society_id, link_id, firm_id, firm_name, action, kind, route, version, text_hi, text_en, by_name, by_email, reason)
  values (new.society_id, new.id, new.firm_id, (select f.name from public.firms f where f.id = new.firm_id), v_action, new.kind,
          case when v_action = 'ended' then case when new.ended_email is null then 'support' else 'society' end else new.route end,
          new.consent_version, v_text.text_hi, v_text.text_en,
          case when v_action in ('granted', 'setup') then new.approved_by else new.ended_by end,
          case when v_action in ('granted', 'setup') then new.approved_email else new.ended_email end,
          case when v_action in ('ended', 'declined') then new.ended_reason end);
  return new;
end;
$fn$;
revoke execute on function public._firm_record_consent() from public, anon, authenticated, service_role;
drop trigger if exists firm_record_consent on public.firm_society_links;
create trigger firm_record_consent after insert or update on public.firm_society_links
  for each row execute function public._firm_record_consent();

-- Links made before this migration.
insert into public.firm_consents (at, society_id, link_id, firm_id, firm_name, action, kind, route, version, by_name)
select l.approved_at, l.society_id, l.id, l.firm_id, f.name, 'granted', l.kind, l.route, l.consent_version, l.approved_by
  from public.firm_society_links l join public.firms f on f.id = l.firm_id
 where l.setup_until is null and not exists (select 1 from public.firm_consents c where c.link_id = l.id);
insert into public.firm_consents (at, society_id, link_id, firm_id, firm_name, action, kind, route, version, by_name, reason)
select l.ended_at, l.society_id, l.id, l.firm_id, f.name, 'ended', l.kind, 'support', l.consent_version, l.ended_by, l.ended_reason
  from public.firm_society_links l join public.firms f on f.id = l.firm_id
 where l.status = 'ended' and not exists (select 1 from public.firm_consents c where c.link_id = l.id and c.action in ('ended', 'declined'));

-- ── the one rule for what a link may do ──────────────────────────────────────────────────────────────────────────────
create or replace function public._firm_link_role(p_kind text, p_setup_until timestamptz, p_society_id uuid)
returns text language sql stable security definer
set search_path = '' as $fn$
  select case
    when p_setup_until is not null
         and (now() >= p_setup_until or exists (select 1 from public.society_users u where u.society_id = p_society_id)) then 'viewer'
    when p_kind = 'write' then 'accountant'
    else 'auditor' end;
$fn$;
revoke execute on function public._firm_link_role(text, timestamptz, uuid) from public, anon, authenticated, service_role;

-- 211's body, the role from the rule above. The token hook, every request and the status screen all read it.
create or replace function public._firm_session_society(p_email text, p_session text)
returns table (society_id text, role text)
language sql stable security definer
set search_path = '' as $fn$
  select l.society_id::text, public._firm_link_role(l.kind, l.setup_until, l.society_id)   -- 212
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

-- Is p_society_id the society open in THIS request, and is the caller's firm still setting it up? Goes through the same
-- gate as every read, so it needs the live token, the tab's society and an open window. False for every society login.
create or replace function public._firm_in_setup(p_society_id text)
returns boolean language plpgsql stable security definer
set search_path = '' as $fn$
begin
  if not public.jwt_is_firm() or p_society_id is null or public._firm_open_society() is distinct from p_society_id then return false; end if;
  return exists (
    select 1 from public.firm_active_society a
      join public.firm_society_links l on l.id = a.link_id
     where a.session_id = auth.jwt() ->> 'session_id' and l.society_id::text = p_society_id and l.status = 'active'
       and l.setup_until is not null and public._firm_link_role(l.kind, l.setup_until, l.society_id) = 'accountant');
end;
$fn$;
revoke execute on function public._firm_in_setup(text) from public, anon, authenticated, service_role;

-- 211's two opening-balance guards + the setup window.
create or replace function public._firm_refuse_opening()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
begin
  if public.jwt_is_firm() and (
       (tg_op = 'INSERT' and abs(coalesce(new."openingBalance", 0)) >= 0.005)
    or (tg_op = 'UPDATE' and (coalesce(new."openingBalance", 0) <> coalesce(old."openingBalance", 0)
        or (coalesce(new."openingBalance", 0) <> 0 and new."openingBalanceType" is distinct from old."openingBalanceType"))))
     and not public._firm_in_setup(new.society_id::text) then   -- 212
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

  if public.jwt_is_firm() and not public._firm_in_setup(v_sid) then raise exception 'firm_opening_refused' using errcode = 'PT403'; end if;   -- 211, 212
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

-- 211's body, the role from the rule above.
create or replace function public.firm_open_society(p_society_id text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare
  v_email text := lower(nullif(auth.jwt() ->> 'email', ''));
  v_sess  text := nullif(auth.jwt() ->> 'session_id', '');
  v_user  uuid;
  v_link  uuid;
  v_kind  text;
  v_role  text;   -- 212: view only once a setup window has run out
begin
  if v_email is null or v_sess is null or public.jwt_mfa_pending() then raise exception 'firm_not_signed_in' using errcode = 'PT403'; end if;
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then raise exception 'firm_access_off' using errcode = 'PT403'; end if;
  select u.id, l.id, l.kind, public._firm_link_role(l.kind, l.setup_until, l.society_id) into v_user, v_link, v_kind, v_role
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
  return jsonb_build_object('societyId', p_society_id, 'role', v_role,
    'setup', v_role = 'accountant' and exists (select 1 from public.firm_society_links l where l.id = v_link and l.setup_until is not null));   -- 212
end;
$fn$;
revoke execute on function public.firm_open_society(text) from public, anon;

-- 211's body + `setup`: the pages show the opening-balance screen by it. The database decides again on every save.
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
                  'setup', o.role = 'accountant' and exists (select 1 from public.firm_active_society a join public.firm_society_links l on l.id = a.link_id   -- 212
                                                              where a.session_id = auth.jwt() ->> 'session_id' and l.setup_until is not null),
                                        'societyName', (select s.name from public.societies s where s.id::text = o.society_id))
                from public._firm_session_society(u.email, auth.jwt() ->> 'session_id') o) end)
    from public.firm_users u join public.firms f on f.id = u.firm_id
   where u.email = lower(auth.jwt() ->> 'email');
$fn$;
revoke execute on function public.firm_my_status() from public, anon;

-- View only means view only. Every other register's write policy asks jwt_can_write(); audit_objections lets any role of the
-- society write (182 left it so for auditors), which would let a firm whose window ran out file objections.
create or replace function public._firm_refuse_view_only()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
begin
  if public.jwt_is_firm() and coalesce(auth.jwt() ->> 'user_role', '') = 'viewer' then
    raise exception 'firm_view_only' using errcode = 'PT403';
  end if;
  return new;
end;
$fn$;
revoke execute on function public._firm_refuse_view_only() from public, anon, authenticated, service_role;
drop trigger if exists firm_view_only on public.audit_objections;
create trigger firm_view_only before insert or update on public.audit_objections
  for each row when (current_user = 'authenticated') execute function public._firm_refuse_view_only();

-- ── the society's side ───────────────────────────────────────────────────────────────────────────────────────────────
-- The caller's own society, if the caller is its active Admin; an error otherwise. No society id is ever taken from outside.
create or replace function public._firm_society_admin()
returns table (society_id text, name text, email text)
language plpgsql stable security definer
set search_path = '' as $fn$
declare v_sid text;
begin
  if public.jwt_is_firm() then raise exception 'firm_not_admin' using errcode = 'PT403'; end if;
  v_sid := public.get_current_society_id();
  if v_sid is null or not public.is_society_admin(v_sid) then raise exception 'firm_not_admin' using errcode = 'PT403'; end if;
  return query select v_sid, u.name::text, lower(u.email)::text from public.society_users u
    where u.society_id::text = v_sid and lower(u.email) = lower(auth.jwt() ->> 'email') and u.role = 'admin' and u.is_active limit 1;
end;
$fn$;
revoke execute on function public._firm_society_admin() from public, anon, authenticated, service_role;

-- The firm behind a code, or an error word. Counts wrong codes: after 10 in an hour even a right one is refused.
create or replace function public._firm_by_code(p_code text, p_email text, out o_firm_id uuid, out o_error text)
language plpgsql security definer
set search_path = '' as $fn$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('firm_code:' || p_email));
  delete from public.firm_code_tries t where t.at < now() - interval '1 day';
  if (select count(*) from public.firm_code_tries t where t.email = p_email and t.at > now() - interval '1 hour') >= 10 then
    o_error := 'too_many_tries'; return;
  end if;
  select f.id into o_firm_id from public.firms f
   where f.code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')) and f.status = 'active';
  if o_firm_id is null then
    insert into public.firm_code_tries (email) values (p_email);
    o_error := 'code_not_found';
  end if;
end;
$fn$;
revoke execute on function public._firm_by_code(text, text) from public, anon, authenticated, service_role;

create or replace function public.society_firm_lookup(p_code text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare me record; v record; f public.firms;
begin
  select * into me from public._firm_society_admin();
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then return jsonb_build_object('ok', false, 'error', 'access_off'); end if;
  select * into v from public._firm_by_code(p_code, me.email);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  select * into f from public.firms x where x.id = v.o_firm_id;
  return jsonb_build_object('ok', true, 'firmName', f.name, 'firmKind', f.kind,
    'linked', exists (select 1 from public.firm_society_links l where l.firm_id = f.id and l.society_id::text = me.society_id and l.status = 'active'),
    'wroteBefore', exists (select 1 from public.firm_society_links l where l.firm_id = f.id and l.society_id::text = me.society_id and l.kind = 'write'),
    'consent', (select jsonb_object_agg(t.kind, jsonb_build_object('version', t.version, 'hi', t.text_hi, 'en', t.text_en)) from public.firm_consent_texts t where t.is_current));
end;
$fn$;

create or replace function public.society_firm_link(p_code text, p_kind text, p_consent_version text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare me record; v record; f public.firms; v_link uuid;
begin
  select * into me from public._firm_society_admin();
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then return jsonb_build_object('ok', false, 'error', 'access_off'); end if;
  if p_kind is null or p_kind not in ('write', 'audit') then return jsonb_build_object('ok', false, 'error', 'bad_kind'); end if;
  if not exists (select 1 from public.firm_consent_texts t where t.kind = p_kind and t.version = p_consent_version and t.is_current) then
    return jsonb_build_object('ok', false, 'error', 'consent_outdated');
  end if;
  select * into v from public._firm_by_code(p_code, me.email);
  if v.o_error is not null then return jsonb_build_object('ok', false, 'error', v.o_error); end if;
  -- Without the posting service the browser itself rewrites a voucher's lines, which needs a delete a firm does not have (211).
  if not public.posting_service_on(me.society_id) then return jsonb_build_object('ok', false, 'error', 'not_available'); end if;
  select * into f from public.firms x where x.id = v.o_firm_id;
  insert into public.firm_society_links (firm_id, society_id, kind, route, approved_by, approved_email, consent_version)
  values (f.id, me.society_id::uuid, p_kind, 'society', me.name, me.email, p_consent_version)
  on conflict (firm_id, society_id) where status = 'active' do nothing returning id into v_link;
  if v_link is null then return jsonb_build_object('ok', false, 'error', 'already_linked'); end if;
  insert into public.audit_log (society_id, entity_type, entity_id, action, after, source)
  values (me.society_id, 'firm', f.id::text, 'link', jsonb_build_object('firm', f.name, 'kind', p_kind, 'consent', p_consent_version), 'firm');
  return jsonb_build_object('ok', true, 'linkId', v_link, 'firmName', f.name);
end;
$fn$;

-- Works whatever the switch says: a society can always remove a firm. The next request of the firm's old token is refused.
create or replace function public.society_firm_remove(p_link_id uuid, p_reason text default null)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare me record; l public.firm_society_links; v_firm text;
begin
  select * into me from public._firm_society_admin();
  update public.firm_society_links x
     set status = 'ended', ended_at = now(), ended_by = me.name, ended_email = me.email, ended_reason = nullif(left(btrim(coalesce(p_reason, '')), 300), '')
   where x.id = p_link_id and x.society_id::text = me.society_id and x.status = 'active' returning * into l;
  if l.id is null then return jsonb_build_object('ok', false, 'error', 'not_linked'); end if;
  delete from public.firm_active_society a where a.link_id = l.id;
  select f.name into v_firm from public.firms f where f.id = l.firm_id;
  insert into public.audit_log (society_id, entity_type, entity_id, action, before, reason, source)
  values (me.society_id, 'firm', l.firm_id::text, 'unlink', jsonb_build_object('firm', v_firm, 'kind', l.kind), l.ended_reason, 'firm');
  return jsonb_build_object('ok', true, 'firmName', v_firm);
end;
$fn$;

-- What User Management shows (Admin and Secretary).
create or replace function public.society_firm_list()
returns jsonb language plpgsql stable security definer
set search_path = '' as $fn$
declare v_sid text;
begin
  if public.jwt_is_firm() then raise exception 'firm_not_admin' using errcode = 'PT403'; end if;
  v_sid := public.get_current_society_id();
  if v_sid is null or not public.is_society_user_manager(v_sid) then raise exception 'firm_not_admin' using errcode = 'PT403'; end if;
  return jsonb_build_object(
    'accessOn', exists (select 1 from public.firm_access_switch w where w.enabled),
    'canChange', public.is_society_admin(v_sid),
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'firmName', f.name, 'firmKind', f.kind, 'kind', l.kind, 'status', l.status,
        'approvedBy', l.approved_by, 'approvedAt', l.approved_at, 'consentVersion', l.consent_version, 'endedBy', l.ended_by, 'endedAt', l.ended_at)
        order by (l.status = 'active') desc, coalesce(l.ended_at, l.approved_at) desc)
      from public.firm_society_links l join public.firms f on f.id = l.firm_id where l.society_id::text = v_sid), '[]'::jsonb));
end;
$fn$;

-- ── the firm's side: the owner only, with 2FA passed in this session ─────────────────────────────────────────────────
create or replace function public._firm_owner()
returns public.firm_users language plpgsql stable security definer
set search_path = '' as $fn$
declare v_email text := lower(nullif(auth.jwt() ->> 'email', '')); u public.firm_users;
begin
  if not public.jwt_is_firm() or v_email is null or public.jwt_mfa_pending() then raise exception 'firm_not_signed_in' using errcode = 'PT403'; end if;
  if not exists (select 1 from public.firm_access_switch w where w.enabled) then raise exception 'firm_access_off' using errcode = 'PT403'; end if;
  select x.* into u from public.firm_users x join public.firms f on f.id = x.firm_id and f.status = 'active'
   where x.email = v_email and x.is_active and x.mfa_enabled and x.role = 'owner'
     and exists (select 1 from public.mfa_verified_sessions v where v.session_id = auth.jwt() ->> 'session_id' and v.email = v_email);
  if u.id is null then raise exception 'firm_not_owner' using errcode = 'PT403'; end if;
  return u;
end;
$fn$;
revoke execute on function public._firm_owner() from public, anon, authenticated, service_role;

-- Can this address become the Admin of a new society? One email is one login.
create or replace function public._firm_bearer_email_ok(p_email text)
returns boolean language sql stable security definer
set search_path = '' as $fn$
  select p_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' and length(p_email) <= 200
     and not exists (select 1 from auth.users a where lower(a.email) = p_email)
     and not exists (select 1 from public.society_users s where lower(btrim(s.email)) = p_email)
     and not exists (select 1 from public.firm_users u where u.email = p_email)
     and not exists (select 1 from public.platform_admins p where lower(btrim(p.email)) = p_email);
$fn$;
revoke execute on function public._firm_bearer_email_ok(text) from public, anon, authenticated, service_role;

-- Makes a new token and puts the mail in the outbox. The token leaves this function in the mail only.
create or replace function public._firm_send_invite(p_link_id uuid)
returns void language plpgsql security definer
set search_path = '' as $fn$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex'); i public.firm_society_invites; l public.firm_society_links; v_firm text;
begin
  update public.firm_society_invites x
     set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'), expires_at = now() + interval '7 days', sent_at = x.sent_at || now()
   where x.link_id = p_link_id returning * into i;
  select * into l from public.firm_society_links x where x.id = p_link_id;
  select f.name into v_firm from public.firms f where f.id = l.firm_id;
  -- An earlier mail still waiting in the queue would carry a dead link.
  delete from public.notification_outbox o
   where o.society_id = l.society_id::text and o.template_key = 'firm_society_invite' and o.status = 'pending';
  perform public.enqueue_notification(l.society_id::text, 'firm_society_invite', i.email,
    jsonb_build_object('token', v_token, 'name', i.name, 'firm_name', v_firm, 'society_name', public.notify_society_name(l.society_id::text)),
    'firm_invite:' || p_link_id::text || ':' || cardinality(i.sent_at)::text);
end;
$fn$;
revoke execute on function public._firm_send_invite(uuid) from public, anon, authenticated, service_role;

-- Only the columns the registration form fills; plan, trial, lock and flags cannot be sent in.
create or replace function public._firm_pick(p jsonb, p_keys text[])
returns jsonb language sql immutable
set search_path = '' as $fn$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(p) e where e.key = any (p_keys);
$fn$;
revoke execute on function public._firm_pick(jsonb, text[]) from public, anon, authenticated, service_role;

create or replace function public.firm_create_society(
  p_society_id uuid, p_society jsonb, p_settings jsonb, p_accounts jsonb, p_bearer_name text, p_bearer_email text)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare
  u public.firm_users := public._firm_owner();
  v_email text := lower(btrim(coalesce(p_bearer_email, '')));
  v_name  text := btrim(coalesce(p_society ->> 'name', ''));
  v_reg   text := btrim(coalesce(p_society ->> 'registration_no', ''));
  v_until timestamptz := now() + interval '30 days';
  v_link  uuid;
begin
  if p_society_id is null or jsonb_typeof(p_society) is distinct from 'object' or jsonb_typeof(p_settings) is distinct from 'object'
     or jsonb_typeof(p_accounts) is distinct from 'array' then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  if jsonb_array_length(p_accounts) not between 1 and 2000 then return jsonb_build_object('ok', false, 'error', 'bad_request'); end if;
  -- These names go into a mail to someone who did not ask for it: no links, no line breaks.
  if length(v_name) not between 3 and 200 or length(v_reg) not between 1 and 100 or length(btrim(coalesce(p_bearer_name, ''))) not between 2 and 100
     or (v_name || ' ' || p_bearer_name) ~* '(://|www\.|[[:cntrl:]<>])' then
    return jsonb_build_object('ok', false, 'error', 'bad_names');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('firm_create:' || u.firm_id::text));
  if (select count(*) from public.firm_society_links l where l.firm_id = u.firm_id and l.status = 'active' and l.setup_until is not null) >= 5 then
    return jsonb_build_object('ok', false, 'error', 'too_many_waiting');
  end if;
  if not public._firm_bearer_email_ok(v_email) then return jsonb_build_object('ok', false, 'error', 'bearer_email'); end if;
  if exists (select 1 from public.societies s where s.id = p_society_id) or public.society_has_users(p_society_id::text) then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  if exists (select 1 from public.societies s where lower(btrim(s.registration_no)) = lower(v_reg)) then
    return jsonb_build_object('ok', false, 'error', 'registration_exists');
  end if;
  -- Checked here, by the server's own rule, so a society is never left half made.
  if not public.posting_service_on(p_society_id::text) then return jsonb_build_object('ok', false, 'error', 'bad_request'); end if;

  insert into public.societies select * from jsonb_populate_record(null::public.societies,
    public._firm_pick(p_society, array['name_hi', 'address', 'district', 'state', 'phone', 'financial_year'])
      || jsonb_build_object('id', p_society_id, 'name', v_name, 'registration_no', v_reg, 'created_at', now()));
  insert into public.society_settings select * from jsonb_populate_record(null::public.society_settings,
    public._firm_pick(p_settings, array['nameHi', 'financialYear', 'financialYearStart', 'address', 'district', 'state', 'phone', 'pinCode', 'societyType', 'societyVariant', 'gstin'])
      || jsonb_build_object('id', p_society_id, 'society_id', p_society_id, 'name', v_name, 'registrationNo', v_reg, 'email', v_email));
  insert into public.accounts select * from jsonb_populate_recordset(null::public.accounts,
    (select jsonb_agg(a.elem || jsonb_build_object('society_id', p_society_id)) from jsonb_array_elements(p_accounts) a(elem) where jsonb_typeof(a.elem) = 'object'));

  insert into public.firm_society_links (firm_id, society_id, kind, route, setup_until, approved_by, approved_email)
  values (u.firm_id, p_society_id, 'write', 'invite', v_until, u.name, u.email) returning id into v_link;
  insert into public.firm_society_invites (link_id, email, name, expires_at) values (v_link, v_email, btrim(p_bearer_name), now());
  perform public._firm_send_invite(v_link);
  insert into public.audit_log (society_id, entity_type, entity_id, action, after, source)
  values (p_society_id::text, 'firm', u.firm_id::text, 'create', jsonb_build_object('invited', v_email, 'setupUntil', v_until), 'firm');
  return jsonb_build_object('ok', true, 'societyId', p_society_id, 'setupUntil', v_until);
end;
$fn$;

-- Send the invitation again, to the same address or a corrected one. The earlier link stops working.
create or replace function public.firm_invite_resend(p_society_id uuid, p_bearer_email text default null, p_bearer_name text default null)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner(); i public.firm_society_invites; v_email text; v_name text;
begin
  select x.* into i from public.firm_society_invites x join public.firm_society_links l on l.id = x.link_id
   where l.firm_id = u.firm_id and l.society_id = p_society_id and l.status = 'active' and l.setup_until is not null and x.accepted_at is null for update of x;
  if i.link_id is null then return jsonb_build_object('ok', false, 'error', 'not_waiting'); end if;
  if (select count(*) from unnest(i.sent_at) t(at) where t.at > now() - interval '1 day') >= 3 then return jsonb_build_object('ok', false, 'error', 'too_many_sends'); end if;
  v_email := coalesce(nullif(lower(btrim(coalesce(p_bearer_email, ''))), ''), i.email);
  v_name  := coalesce(nullif(btrim(coalesce(p_bearer_name, '')), ''), i.name);
  if length(v_name) not between 2 and 100 or v_name ~* '(://|www\.|[[:cntrl:]<>])' then return jsonb_build_object('ok', false, 'error', 'bad_names'); end if;
  if not public._firm_bearer_email_ok(v_email) then return jsonb_build_object('ok', false, 'error', 'bearer_email'); end if;
  update public.firm_society_invites x set email = v_email, name = v_name where x.link_id = i.link_id;
  perform public._firm_send_invite(i.link_id);
  insert into public.audit_log (society_id, entity_type, entity_id, action, after, source)
  values (p_society_id::text, 'firm', u.firm_id::text, 'invite', jsonb_build_object('invited', v_email), 'firm');
  return jsonb_build_object('ok', true);
end;
$fn$;

-- For /firm: the owner's code to give to societies, and the societies still waiting for their office-bearer.
create or replace function public.firm_my_desk()
returns jsonb language plpgsql stable security definer
set search_path = '' as $fn$
declare u public.firm_users := public._firm_owner();
begin
  return jsonb_build_object(
    'code', (select f.code from public.firms f where f.id = u.firm_id),
    'waiting', coalesce((select jsonb_agg(jsonb_build_object('societyId', l.society_id, 'societyName', s.name, 'bearerName', i.name, 'bearerEmail', i.email,
        'setupUntil', l.setup_until, 'viewOnly', public._firm_link_role(l.kind, l.setup_until, l.society_id) = 'viewer',
        'linkExpiresAt', i.expires_at) order by l.setup_until)
      from public.firm_society_links l join public.societies s on s.id = l.society_id join public.firm_society_invites i on i.link_id = l.id
     where l.firm_id = u.firm_id and l.status = 'active' and l.setup_until is not null), '[]'::jsonb));
end;
$fn$;

-- ── the office-bearer's side: the token from the mail is the only key ────────────────────────────────────────────────
create or replace function public.society_invite_read(p_token text)
returns jsonb language sql stable security definer
set search_path = '' as $fn$
  select jsonb_build_object('societyName', s.name, 'registrationNo', s.registration_no, 'firmName', f.name, 'firmKind', f.kind,
                            'name', i.name, 'email', i.email,
                            'consent', (select jsonb_build_object('version', t.version, 'hi', t.text_hi, 'en', t.text_en) from public.firm_consent_texts t where t.kind = l.kind and t.is_current))
    from public.firm_society_invites i
    join public.firm_society_links l on l.id = i.link_id and l.status = 'active' and l.setup_until is not null
    join public.societies s on s.id = l.society_id join public.firms f on f.id = l.firm_id
   where p_token ~ '^[0-9a-f]{48}$' and i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and i.accepted_at is null and i.expires_at > now();
$fn$;

create or replace function public.society_invite_accept(p_token text, p_name text, p_password text, p_keep_firm boolean, p_consent_version text default null)
returns jsonb language plpgsql security definer
set search_path = '' as $fn$
declare i public.firm_society_invites; l public.firm_society_links; v_name text := btrim(coalesce(p_name, '')); v_firm text;
begin
  -- A firm's own session never accepts, whatever link it holds.
  if public.jwt_is_firm() then return jsonb_build_object('ok', false, 'error', 'firm_session'); end if;
  if p_token is null or p_token !~ '^[0-9a-f]{48}$' then return jsonb_build_object('ok', false, 'error', 'bad_link'); end if;
  if p_keep_firm is null then return jsonb_build_object('ok', false, 'error', 'choose_firm'); end if;
  if length(v_name) not between 2 and 100 then return jsonb_build_object('ok', false, 'error', 'bad_names'); end if;
  if length(coalesce(p_password, '')) < 6 then return jsonb_build_object('ok', false, 'error', 'password_short'); end if;
  select x.* into i from public.firm_society_invites x
   where x.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and x.accepted_at is null and x.expires_at > now() for update;
  if i.link_id is null then return jsonb_build_object('ok', false, 'error', 'bad_link'); end if;
  select * into l from public.firm_society_links x where x.id = i.link_id and x.status = 'active' and x.setup_until is not null for update;
  if l.id is null then return jsonb_build_object('ok', false, 'error', 'bad_link'); end if;
  if p_keep_firm and not exists (select 1 from public.firm_consent_texts t where t.kind = l.kind and t.version = p_consent_version and t.is_current) then
    return jsonb_build_object('ok', false, 'error', 'consent_outdated');
  end if;
  if not public._firm_bearer_email_ok(i.email) then return jsonb_build_object('ok', false, 'error', 'bearer_email'); end if;

  -- The link reached this address, so the address is proved: no second "confirm your email" mail.
  insert into public.email_verifications as v (email, verified_at) values (i.email, now())
    on conflict (email) do update set verified_at = coalesce(v.verified_at, now()), token_hash = null, token_expires_at = null;
  perform pg_catalog.set_config('sahakarlekha.signup', 'on', true);
  perform public.app_register_admin(p_email => i.email, p_password => p_password, p_name => v_name, p_society_id => l.society_id::text);

  update public.firm_society_invites x set accepted_at = now(), token_hash = null where x.link_id = l.id;
  select f.name into v_firm from public.firms f where f.id = l.firm_id;
  if p_keep_firm then
    update public.firm_society_links x set setup_until = null, approved_by = v_name, approved_email = i.email, approved_at = now(), consent_version = p_consent_version where x.id = l.id;
  else
    update public.firm_society_links x set status = 'ended', ended_at = now(), ended_by = v_name, ended_email = i.email, ended_reason = 'न्योता स्वीकार करते समय हटाई' where x.id = l.id;
    delete from public.firm_active_society a where a.link_id = l.id;
  end if;
  -- The trial begins with the Admin (once: an invitation is accepted once).
  update public.subscriptions s set period_start = now(), period_end = now() + interval '30 days', updated_at = now()
   where s.society_id = l.society_id::text and s.plan = 'trial' and s.source = 'trial';
  insert into public.audit_log (society_id, entity_type, entity_id, action, actor_email, actor_name, actor_role, after, source)
  values (l.society_id::text, 'firm', l.firm_id::text, case when p_keep_firm then 'link' else 'unlink' end, i.email, v_name, 'admin',
          jsonb_build_object('firm', v_firm, 'kind', l.kind, 'consent', case when p_keep_firm then p_consent_version end), 'firm');
  return jsonb_build_object('ok', true, 'email', i.email);
end;
$fn$;

revoke execute on function public.society_firm_lookup(text) from public, anon, service_role;
revoke execute on function public.society_firm_link(text, text, text) from public, anon, service_role;
revoke execute on function public.society_firm_remove(uuid, text) from public, anon, service_role;
revoke execute on function public.society_firm_list() from public, anon, service_role;
revoke execute on function public.firm_create_society(uuid, jsonb, jsonb, jsonb, text, text) from public, anon, service_role;
revoke execute on function public.firm_invite_resend(uuid, text, text) from public, anon, service_role;
revoke execute on function public.firm_my_desk() from public, anon, service_role;
revoke execute on function public.society_invite_read(text) from public, service_role;
revoke execute on function public.society_invite_accept(text, text, text, boolean, text) from public, service_role;
grant execute on function public.society_firm_lookup(text), public.society_firm_link(text, text, text), public.society_firm_remove(uuid, text), public.society_firm_list(),
  public.firm_create_society(uuid, jsonb, jsonb, jsonb, text, text), public.firm_invite_resend(uuid, text, text), public.firm_my_desk() to authenticated;
grant execute on function public.society_invite_read(text), public.society_invite_accept(text, text, text, boolean, text) to anon, authenticated;

-- 143's body: the invitation may go to an address that is not proved yet, because it carries the proof link.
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

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('212', 'firm_links_and_invites')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect new_tables = 4, consent_texts = 2, links_without_record = 0, setup_links = 0, switch_on = false, migration = 1.
select
  (select count(*) from pg_tables where schemaname = 'public' and tablename in ('firm_consent_texts', 'firm_consents', 'firm_society_invites', 'firm_code_tries')) as new_tables,
  (select count(*) from public.firm_consent_texts where is_current) as consent_texts,
  (select count(*) from public.firm_society_links l where not exists (select 1 from public.firm_consents c where c.link_id = l.id)) as links_without_record,
  (select count(*) from public.firm_society_links where setup_until is not null) as setup_links,
  (select enabled from public.firm_access_switch) as switch_on,
  (select count(*) from public.app_migrations where version = '212') as migration;
