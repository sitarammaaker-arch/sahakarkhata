-- 211 · Firm Workspace, phase 1 (foundation): one login for an outside accountant / CA / advocate's firm, many societies,
-- ONE society open at a time. Plan: docs/plans/FIRM-WORKSPACE-PLAN.md (approved 2026-12-19).
--
-- SHAPE. Firm logins live in their OWN tables; society_users is not touched. A function that nobody taught about firms
-- therefore finds no row and refuses, instead of picking the wrong society. An email is a society login or a firm login,
-- never both (guard_login_one_side, both directions).
--
-- THE GATE. _firm_open_society() is the only door. It names a society only when ALL of these hold on THIS call:
--   · the signed token says firm_user, owes no 2FA code, and this session really passed 2FA (mfa_verified_sessions);
--   · the firm switch is on; the firm, the user and the link are live; a staff user has been given this society;
--   · the society opened in this login session = the society in the token = the society THIS TAB says it is showing
--     (request header x-society-id), and the token's role is the role of that link today.
--   The link is read on every call, so ending it works at once, old token or not. Binding the role to the society matters:
--   without it a token minted for a society the firm WRITES could post into one it only AUDITS after a switch.
--   No header → no society (an Edge Function, or anything else that does not say which society it means, gets nothing).
--   A header that does not match → an ERROR, not an empty answer: an UPDATE that matched 0 rows is reported as success,
--   and the app would believe the save (RULE 1).
-- get_current_society_id() / current_user_society_ids() read society_users exactly as before and ask the gate only when
-- that finds nothing, so a society login gets the same answer it got yesterday.
--
-- WHAT A FIRM CAN NEVER DO, enforced here: be admin (the role is accountant or auditor, from the link), delete a row of
-- any register or mark one deleted, change an opening balance. FY lock / unlock, settings, users and restore already
-- need is_society_admin(), which reads society_users → false for a firm.
--
-- THE SWITCH IS OFF after this migration: nobody gets firm access until `select public.firm_access_set(true, 'why');`.
-- firm_access_set(false, 'why') stops every firm at once; society logins are unaffected.
--
-- anon-exec: get_current_society_id — read inside RLS policies granted to `public`; NULL for anon (no JWT email).
-- anon-exec: current_user_society_ids — same reason; no rows for anon.
-- anon-exec: custom_access_token_hook — not callable: only supabase_auth_admin holds EXECUTE (028), kept as is.
-- anon-exec: audit_log_stamp_actor — trigger function; 121's grants are kept.
-- anon-exec: sync_account_opening_event — 103 revoked anon; kept by CREATE OR REPLACE.
--
-- Idempotent. Undo: 211_firm_workspace_down.sql (drops the firm tables and their rows).

begin;
set local client_min_messages = warning;
-- Triggers go on ~150 live tables. If someone is mid-save, give up after 10 s (nothing is applied; run it again).
set local lock_timeout = '10s';

-- ── tables: RLS on, no policy, no client grant → reachable only through the functions below ──────────────────────────
create table if not exists public.firms (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (btrim(name) <> ''),
  kind        text not null check (kind in ('accountant', 'ca', 'advocate', 'other')),
  code        text not null unique default ('F' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 9))),
  status      text not null default 'active' check (status in ('active', 'suspended')),
  declaration text,                          -- "not a public servant", as the partner programme asks
  declared_at timestamptz,
  created_at  timestamptz not null default now()
);

create table if not exists public.firm_users (
  id          uuid primary key default gen_random_uuid(),
  firm_id     uuid not null references public.firms(id) on delete cascade,
  email       text not null unique check (email = lower(btrim(email)) and position('@' in email) > 1),
  name        text not null check (btrim(name) <> ''),
  role        text not null check (role in ('owner', 'staff')),
  is_active   boolean not null default true,
  mfa_enabled boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists idx_firm_users_firm on public.firm_users (firm_id);

create table if not exists public.firm_society_links (
  id              uuid primary key default gen_random_uuid(),
  firm_id         uuid not null references public.firms(id) on delete cascade,
  society_id      uuid not null references public.societies(id) on delete cascade,
  kind            text not null check (kind in ('write', 'audit')),
  status          text not null default 'active' check (status in ('active', 'ended')),
  consent_version text,
  approved_by     text,
  approved_at     timestamptz not null default now(),
  ended_by        text,
  ended_at        timestamptz,
  ended_reason    text,
  check ((status = 'ended') = (ended_at is not null))
);
-- One live link per firm and society: a firm cannot audit the books it writes.
create unique index if not exists firm_society_links_one_live on public.firm_society_links (firm_id, society_id) where status = 'active';
create index if not exists idx_firm_society_links_society on public.firm_society_links (society_id);

-- Which staff user may open which link. Keyed on the LINK: a new link after an ended one starts with no staff.
create table if not exists public.firm_staff_access (
  firm_user_id uuid not null references public.firm_users(id) on delete cascade,
  link_id      uuid not null references public.firm_society_links(id) on delete cascade,
  granted_at   timestamptz not null default now(),
  primary key (firm_user_id, link_id)
);

-- The one society open in one login session (session_id = the JWT's session_id, stable across refreshes).
create table if not exists public.firm_active_society (
  session_id   text primary key,
  firm_user_id uuid not null references public.firm_users(id) on delete cascade,
  link_id      uuid not null references public.firm_society_links(id) on delete cascade,
  opened_at    timestamptz not null default now()
);

create table if not exists public.firm_access_switch (
  id         boolean primary key default true check (id),
  enabled    boolean not null default false,
  note       text,
  changed_at timestamptz not null default now()
);
insert into public.firm_access_switch (id, enabled, note) values (true, false, 'migration 211: starts off') on conflict (id) do nothing;

do $$
declare t text;
begin
  foreach t in array array['firms', 'firm_users', 'firm_society_links', 'firm_staff_access', 'firm_active_society', 'firm_access_switch'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to service_role', t);   -- backups / support reads; writes only through the functions
  end loop;
end $$;

-- ── the token's own words ────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.jwt_is_firm()
returns boolean language sql stable
set search_path = '' as $fn$
  select coalesce(auth.jwt() ->> 'firm_user', '') = 'true';
$fn$;
revoke execute on function public.jwt_is_firm() from public;
grant execute on function public.jwt_is_firm() to anon, authenticated, service_role;

-- ── one rule, used by the token hook AND by every request: what may this session have open right now? ────────────────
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

create or replace function public._firm_open_society()
returns text
language plpgsql stable security definer
set search_path = '' as $fn$
declare
  j      jsonb := auth.jwt();
  v_tab  text;
  v_sid  text;
  v_role text;
begin
  if j is null or coalesce(j ->> 'firm_user', '') <> 'true' or public.jwt_mfa_pending() then return null; end if;
  v_tab := nullif(btrim(coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-society-id', '')), '');
  if v_tab is null then return null; end if;                       -- the caller does not say which society it means
  select o.society_id, o.role into v_sid, v_role from public._firm_session_society(lower(j ->> 'email'), j ->> 'session_id') o;
  if v_sid is null then
    raise exception 'firm_access_ended' using errcode = 'PT403', detail = 'this login has no live access to a society';
  end if;
  if v_tab <> v_sid then
    raise exception 'firm_other_society_open' using errcode = 'PT409', detail = 'another society is open in another tab';
  end if;
  if j ->> 'firm_society_id' is distinct from v_sid or j ->> 'user_role' is distinct from v_role then
    raise exception 'firm_token_stale' using errcode = 'PT409', detail = 'the token was issued for another society or role';
  end if;
  return v_sid;
end;
$fn$;
revoke execute on function public._firm_open_society() from public, anon, authenticated, service_role;

-- ── the two helpers behind the tenant policies: society_users first, unchanged; the gate only if that finds nothing ──
create or replace function public.get_current_society_id()
returns text
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (select society_id::text from public.society_users
      where lower(email) = lower(auth.jwt() ->> 'email') and not public.jwt_mfa_pending()
        and is_active is not false   -- 173
      limit 1),
    public._firm_open_society());    -- 211
$function$;

create or replace function public.current_user_society_ids()
returns setof text language sql stable security definer
set search_path = public as $fn$
  select su.society_id::text from public.society_users su
  where lower(su.email) = lower(auth.jwt() ->> 'email') and su.is_active
    and not public.jwt_mfa_pending()
  union all
  select o.s from (select public._firm_open_society() as s) o where o.s is not null;   -- 211
$fn$;

-- ── token hook (085 + the firm block) ────────────────────────────────────────────────────────────────────────────────
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer
set search_path = public as $fn$
declare
  claims jsonb;
  em text;
  r text;
  b text;
  pending boolean;
  fs text;   -- 211
  fr text;   -- 211
  is_firm boolean := false;   -- 211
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
  -- 211: not a society user → maybe a FIRM user (an email is one or the other, never both). Its own block: whatever goes
  -- wrong here, a society login has already been decided above and is not touched. An error leaves a firm token with no
  -- society and no role, which every gate refuses.
  if r is null and em is not null then
    begin
      if exists (select 1 from public.firm_users fu where fu.email = em) then
        is_firm := true;
        claims := (claims - 'user_role' - 'user_branch_id' - 'firm_society_id') || jsonb_build_object('firm_user', true);
        select o.society_id, o.role into fs, fr from public._firm_session_society(em, nullif(event #>> '{claims,session_id}', '')) o;
        if fs is not null then
          claims := claims || jsonb_build_object('firm_society_id', fs, 'user_role', fr);
        end if;
      end if;
    exception when others then
      claims := claims - 'user_role' - 'user_branch_id' - 'firm_society_id';
    end;
  end if;
  -- 2FA state (085). Errors fail CLOSED: an unknown state is "pending", not "verified".
  begin
    -- 211: a firm login ALWAYS owes a code. Decided here, not inside _mfa_enrolled(): a fault in a firm table must never
    -- reach the 2FA answer of a society login.
    pending := em is not null and (is_firm or public._mfa_enrolled(em))
      and not exists (select 1 from public.mfa_verified_sessions v
                       where v.session_id = nullif(event #>> '{claims,session_id}', '') and v.email = em);
  exception when others then
    pending := em is not null;
  end;
  claims := jsonb_set(claims, '{mfa_pending}', to_jsonb(coalesce(pending, true)));
  return jsonb_set(event, '{claims}', claims);
end;
$fn$;

-- ── one email = one side ─────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.guard_login_one_side()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
declare v_email text := lower(btrim(new.email));
begin
  if v_email is null or v_email = '' then return new; end if;
  -- Two logins being made for one email at the same moment: the second waits, then sees the first.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('login_email:' || v_email));
  if tg_table_name = 'firm_users' then
    if exists (select 1 from public.society_users su where lower(btrim(su.email)) = v_email)
       or exists (select 1 from public.platform_admins pa where lower(btrim(pa.email)) = v_email) then
      raise exception 'यह ईमेल किसी समिति के login में है। Firm के लिए दूसरा ईमेल लें। (This email already belongs to a society login; use another email for the firm.)'
        using errcode = '23505', hint = 'login_email_in_use';
    end if;
  elsif exists (select 1 from public.firm_users fu where fu.email = v_email) then
    raise exception 'यह ईमेल एक firm के login में है। समिति के लिए दूसरा ईमेल लें। (This email already belongs to a firm login; use another email here.)'
      using errcode = '23505', hint = 'login_email_in_use';
  end if;
  return new;
end;
$fn$;
revoke execute on function public.guard_login_one_side() from public, anon, authenticated, service_role;

drop trigger if exists trg_login_one_side on public.society_users;
create trigger trg_login_one_side before insert or update of email on public.society_users
  for each row execute function public.guard_login_one_side();
drop trigger if exists trg_login_one_side on public.platform_admins;
create trigger trg_login_one_side before insert or update of email on public.platform_admins
  for each row execute function public.guard_login_one_side();
drop trigger if exists trg_login_one_side on public.firm_users;
create trigger trg_login_one_side before insert or update of email on public.firm_users
  for each row execute function public.guard_login_one_side();

-- ── a firm deletes nothing ───────────────────────────────────────────────────────────────────────────────────────────
-- Founder, 2026-12-19: a firm user may not delete a row in ANY register, including the ones a society's own accountant
-- can. Triggers, not policies: a policy would turn the delete into "0 rows" with no error, and the app would show the row
-- as gone. They fire only for a client's own statement (current_user = authenticated), so the server's posting functions
-- — which rebuild a voucher's lines inside an edit — still work; those have their own role checks.
create or replace function public._firm_refuse_delete()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
begin
  if public.jwt_is_firm() then
    raise exception 'firm_delete_refused' using errcode = 'PT403', detail = tg_op || ' ' || tg_table_name;
  end if;
  if tg_level = 'STATEMENT' then return null; end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$fn$;
revoke execute on function public._firm_refuse_delete() from public, anon, authenticated, service_role;

-- The one exception: taking back a HALF-FINISHED save. A salary slip is written with its voucher; when the
-- voucher is refused, the app removes the slip it wrote seconds ago (RULE 1). Allowed only for a row this same login
-- inserted in the last 2 minutes (change_log, written by the server) whose voucher does not stand.
create or replace function public._firm_refuse_delete_unless_unfinished()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
declare
  v_row jsonb := to_jsonb(old);
begin
  if not public.jwt_is_firm() then return old; end if;
  if exists (select 1 from public.change_log c
              where c.table_name = tg_table_name and c.row_id = v_row ->> 'id' and c.op = 'INSERT'
                and c.society_id = v_row ->> 'society_id' and c.actor_email = lower(auth.jwt() ->> 'email')
                and c.occurred_at > now() - interval '2 minutes')
     and not exists (select 1 from public.vouchers v
                      where v.id = v_row ->> 'accrualVoucherId' and v.society_id::text = v_row ->> 'society_id' and not coalesce(v."isDeleted", false)) then
    return old;
  end if;
  raise exception 'firm_delete_refused' using errcode = 'PT403', detail = tg_op || ' ' || tg_table_name;
end;
$fn$;
revoke execute on function public._firm_refuse_delete_unless_unfinished() from public, anon, authenticated, service_role;

-- Puts the guards on one register. Every later migration that creates a table with society_id must call it
-- (test:firm-workspace fails otherwise).
create or replace function public._firm_guard_table(p_table text)
returns void language plpgsql security invoker
set search_path = '' as $fn$
begin
  execute format('drop trigger if exists firm_no_delete on public.%I', p_table);
  if p_table = 'salary_records' then
    execute format('create trigger firm_no_delete before delete on public.%I for each row when (current_user = ''authenticated'') execute function public._firm_refuse_delete_unless_unfinished()', p_table);
  else
    execute format('create trigger firm_no_delete before delete on public.%I for each statement when (current_user = ''authenticated'') execute function public._firm_refuse_delete()', p_table);
  end if;
  execute format('drop trigger if exists firm_no_soft_delete on public.%I', p_table);
  if exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = p_table and c.column_name = 'isDeleted') then
    execute format('create trigger firm_no_soft_delete before update of "isDeleted" on public.%I for each row when (current_user = ''authenticated'' and coalesce(new."isDeleted", false) and not coalesce(old."isDeleted", false)) execute function public._firm_refuse_delete()', p_table);
  end if;
end;
$fn$;
revoke execute on function public._firm_guard_table(text) from public, anon, authenticated, service_role;

do $$
declare t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and c.relname not like 'firm%'
       and (c.relname = 'societies' or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'society_id' and not a.attisdropped))
  loop
    perform public._firm_guard_table(t.relname);
  end loop;
end $$;

-- Files: bills and member photos. (Storage owns this table, so a policy rather than a trigger.)
drop policy if exists "firm_no_file_delete" on storage.objects;
create policy "firm_no_file_delete" on storage.objects as restrictive for delete to authenticated
  using (not public.jwt_is_firm());

-- ── a firm changes no opening balance ────────────────────────────────────────────────────────────────────────────────
-- The screen shows that button to an admin only, but the database let any writer do it.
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
drop trigger if exists firm_no_opening_change on public.accounts;
create trigger firm_no_opening_change before insert or update of "openingBalance", "openingBalanceType" on public.accounts
  for each row when (current_user = 'authenticated') execute function public._firm_refuse_opening();

-- 153's body + one line: the journal side of an opening balance.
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

-- ── who did it: 121's body + the firm user's name ────────────────────────────────────────────────────────────────────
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
  if v_name is null then   -- 211: a firm user is named by the server, with the firm's name — never by what the browser sent
    select fu.name || ' (' || f.name || ')' into v_name
      from public.firm_users fu join public.firms f on f.id = fu.firm_id where fu.email = v_email;
  end if;
  new.actor_email := v_email;
  new.actor_role  := coalesce(v_role, new.actor_role);
  new.actor_name  := coalesce(nullif(v_name, ''), new.actor_name);
  return new;
end;
$$;

-- ── what the app calls ───────────────────────────────────────────────────────────────────────────────────────────────
-- Who am I? Answered even while 2FA is owed (the login screen needs it); null for anyone who is not a firm user.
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

-- Names of the caller's own linked societies. Nothing from inside their books.
create or replace function public.firm_my_societies()
returns table (society_id text, society_name text, kind text)
language sql stable security definer
set search_path = '' as $fn$
  select l.society_id::text, s.name, l.kind
    from public.firm_users u
    join public.firms f              on f.id = u.firm_id and f.status = 'active'
    join public.firm_society_links l on l.firm_id = f.id and l.status = 'active'
    join public.societies s          on s.id = l.society_id
   where u.email = lower(auth.jwt() ->> 'email') and u.is_active and u.mfa_enabled and not public.jwt_mfa_pending()
     and (u.role = 'owner' or exists (select 1 from public.firm_staff_access a where a.firm_user_id = u.id and a.link_id = l.id))
     and exists (select 1 from public.firm_access_switch w where w.enabled)
   order by s.name, l.society_id;
$fn$;

-- Open one society in THIS login session. The caller must then refresh its token: until it does, every society is shut.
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

create or replace function public.firm_close_society()
returns void language sql security definer
set search_path = '' as $fn$
  delete from public.firm_active_society a using public.firm_users u
   where u.id = a.firm_user_id and u.email = lower(auth.jwt() ->> 'email') and a.session_id = auth.jwt() ->> 'session_id';
$fn$;

-- ── 2FA for firm users (same secret store, throttle and session marking as 085) ──────────────────────────────────────
-- The first enrolment happens while 2FA is owed — a firm login always owes it — so it is allowed once, for a user who has
-- none yet. Replacing a working authenticator needs a session that already passed 2FA.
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

create or replace function public.firm_mfa_verify(p_code text)
returns boolean language plpgsql security definer
set search_path = public, extensions as $fn$
declare me text := _mfa_caller_email(); sec text; good boolean;
begin
  select m.secret into sec from user_mfa m join firm_users u on u.email = m.email where m.email = me and u.is_active and u.mfa_enabled;
  if sec is null or _mfa_throttled(me) then return false; end if;
  good := app_totp_matches(sec, p_code, floor(extract(epoch from now()))::bigint, 1);
  perform _mfa_note(me, good);
  if good then perform _mfa_mark_session(me); end if;
  return good;
end;
$fn$;

create or replace function public.firm_mfa_verify_recovery(p_code text)
returns boolean language plpgsql security definer
set search_path = public, extensions as $fn$
declare me text := _mfa_caller_email(); norm text; rid bigint;
begin
  if not exists (select 1 from firm_users where email = me and is_active and mfa_enabled) or _mfa_throttled(me) then return false; end if;
  norm := lower(regexp_replace(coalesce(p_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  if length(norm) >= 8 then
    update user_mfa_recovery set used_at = now()
     where id = (select r.id from user_mfa_recovery r where r.email = me and r.used_at is null and r.code_hash = encode(digest(norm, 'sha256'), 'hex') limit 1)
       and used_at is null
    returning id into rid;
  end if;
  perform _mfa_note(me, rid is not null);
  if rid is null then return false; end if;
  perform _mfa_mark_session(me);
  return true;
end;
$fn$;

create or replace function public.firm_mfa_gen_recovery(p_code text)
returns text[] language plpgsql security definer
set search_path = public, extensions as $fn$
declare me text := _mfa_caller_email(); codes text[] := '{}'; c text;
begin
  if jwt_mfa_pending() or not firm_mfa_verify(p_code) then return null; end if;
  delete from user_mfa_recovery where email = me;
  for i in 1..8 loop
    c := substr(encode(gen_random_bytes(8), 'hex'), 1, 10);
    codes := array_append(codes, c);
    insert into user_mfa_recovery (email, code_hash) values (me, encode(digest(c, 'sha256'), 'hex'));
  end loop;
  return codes;
end;
$fn$;

revoke execute on function public.firm_my_status() from public, anon;
revoke execute on function public.firm_my_societies() from public, anon;
revoke execute on function public.firm_open_society(text) from public, anon;
revoke execute on function public.firm_close_society() from public, anon;
revoke execute on function public.firm_mfa_enroll(text, text) from public, anon;
revoke execute on function public.firm_mfa_verify(text) from public, anon;
revoke execute on function public.firm_mfa_verify_recovery(text) from public, anon;
revoke execute on function public.firm_mfa_gen_recovery(text) from public, anon;
grant execute on function public.firm_my_status(), public.firm_my_societies(), public.firm_open_society(text), public.firm_close_society(),
  public.firm_mfa_enroll(text, text), public.firm_mfa_verify(text), public.firm_mfa_verify_recovery(text), public.firm_mfa_gen_recovery(text) to authenticated;

-- ── ours only (SQL Editor). No API role can call these. Phase 2 replaces them with an invitation the society approves. ─
create or replace function public.firm_access_set(p_on boolean, p_note text)
returns text language plpgsql security invoker
set search_path = '' as $fn$
begin
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'firm_access_set: एक छोटा कारण लिखें (write a short reason)'; end if;
  insert into public.firm_access_switch (id, enabled, note, changed_at) values (true, p_on, btrim(p_note), now())
    on conflict (id) do update set enabled = excluded.enabled, note = excluded.note, changed_at = now();
  return case when p_on then 'firm access is ON' else 'firm access is OFF for every firm' end;
end;
$fn$;

create or replace function public.firm_admin_add_user(p_firm_code text, p_email text, p_name text, p_role text default 'staff')
returns text language plpgsql security invoker
set search_path = '' as $fn$
declare v_email text := lower(btrim(p_email)); v_firm uuid;
begin
  select id into v_firm from public.firms where code = p_firm_code;
  if v_firm is null then raise exception 'firm not found: %', p_firm_code; end if;
  if not exists (select 1 from auth.users a where lower(a.email) = v_email) then
    raise exception 'पहले Authentication → Users में % का login बनाएँ (create the Auth login first)', v_email;
  end if;
  insert into public.firm_users (firm_id, email, name, role) values (v_firm, v_email, btrim(p_name), p_role);
  return v_email || ' added';
end;
$fn$;

create or replace function public.firm_admin_create(p_name text, p_kind text, p_owner_email text, p_owner_name text, p_declaration text default null)
returns text language plpgsql security invoker
set search_path = '' as $fn$
declare v_code text;
begin
  insert into public.firms (name, kind, declaration, declared_at)
  values (btrim(p_name), p_kind, p_declaration, case when p_declaration is not null then now() end) returning code into v_code;
  perform public.firm_admin_add_user(v_code, p_owner_email, p_owner_name, 'owner');
  return v_code;
end;
$fn$;

create or replace function public.firm_admin_link(p_firm_code text, p_society_id text, p_kind text, p_approved_by text, p_consent_version text)
returns text language plpgsql security invoker
set search_path = '' as $fn$
declare v_firm public.firms; v_soc text;
begin
  select * into v_firm from public.firms where code = p_firm_code;
  if v_firm.id is null then raise exception 'firm not found: %', p_firm_code; end if;
  select name into v_soc from public.societies where id::text = p_society_id;
  if v_soc is null then raise exception 'society not found: %', p_society_id; end if;
  if length(btrim(coalesce(p_approved_by, ''))) < 3 then raise exception 'समिति में किसने मंज़ूरी दी, लिखें (who approved it in the society?)'; end if;
  -- Without the posting service the browser itself rewrites a voucher's lines, which needs a delete a firm does not have.
  if not public.posting_service_on(p_society_id) then raise exception 'posting service is off for this society; a firm cannot be linked'; end if;
  insert into public.firm_society_links (firm_id, society_id, kind, approved_by, consent_version)
  values (v_firm.id, p_society_id::uuid, p_kind, btrim(p_approved_by), p_consent_version);
  insert into public.audit_log (society_id, entity_type, entity_id, action, after, reason, source)
  values (p_society_id, 'firm', v_firm.id::text, 'link', jsonb_build_object('firm', v_firm.name, 'kind', p_kind, 'approvedBy', btrim(p_approved_by)), 'linked by support', 'firm');
  return format('%s ↔ %s (%s)', v_firm.name, v_soc, p_kind);
end;
$fn$;

create or replace function public.firm_admin_unlink(p_firm_code text, p_society_id text, p_by text, p_reason text)
returns text language plpgsql security invoker
set search_path = '' as $fn$
declare v_firm public.firms; v_n int;
begin
  select * into v_firm from public.firms where code = p_firm_code;
  update public.firm_society_links set status = 'ended', ended_at = now(), ended_by = p_by, ended_reason = p_reason
   where firm_id = v_firm.id and society_id::text = p_society_id and status = 'active';
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'no live link between this firm and society'; end if;
  insert into public.audit_log (society_id, entity_type, entity_id, action, before, reason, source)
  values (p_society_id, 'firm', v_firm.id::text, 'unlink', jsonb_build_object('firm', v_firm.name, 'by', p_by), p_reason, 'firm');
  return 'access ended';
end;
$fn$;

create or replace function public.firm_admin_staff_access(p_email text, p_society_id text, p_on boolean)
returns text language plpgsql security invoker
set search_path = '' as $fn$
declare v_user public.firm_users; v_link uuid;
begin
  select * into v_user from public.firm_users where email = lower(btrim(p_email));
  select id into v_link from public.firm_society_links where firm_id = v_user.firm_id and society_id::text = p_society_id and status = 'active';
  if v_user.id is null or v_link is null then raise exception 'firm user or live link not found'; end if;
  if p_on then insert into public.firm_staff_access (firm_user_id, link_id) values (v_user.id, v_link) on conflict do nothing;
  else delete from public.firm_staff_access where firm_user_id = v_user.id and link_id = v_link; end if;
  return case when p_on then 'access given' else 'access removed' end;
end;
$fn$;

revoke execute on function public.firm_access_set(boolean, text) from public, anon, authenticated, service_role;
revoke execute on function public.firm_admin_add_user(text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.firm_admin_create(text, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.firm_admin_link(text, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.firm_admin_unlink(text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.firm_admin_staff_access(text, text, boolean) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

insert into public.app_migrations (version, name) values ('211', 'firm_workspace')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect firm_tables = 6, switch_on = false, unguarded = 0, both_sides = 0, migration = 1.
select
  (select count(*) from pg_tables where schemaname = 'public' and tablename in ('firms', 'firm_users', 'firm_society_links', 'firm_staff_access', 'firm_active_society', 'firm_access_switch')) as firm_tables,
  (select enabled from public.firm_access_switch) as switch_on,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname not like 'firm%'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'society_id' and not a.attisdropped)
      and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'firm_no_delete')) as unguarded,
  (select count(*) from public.firm_users f join public.society_users s on lower(s.email) = f.email) as both_sides,
  (select count(*) from public.app_migrations where version = '211') as migration;
