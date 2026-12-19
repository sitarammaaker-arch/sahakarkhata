-- 215 · Mails somebody is waiting for leave at once, not at the next 5-minute run (founder 2026-12-19).
--
-- WHY: notification_outbox is emptied by the cron job outbox-send-worker every 5 minutes, so an invitation or a "confirm
-- your email" link waited up to 5 minutes. Running it every minute would wake the Edge Function 1,440 times a day for nothing.
--
-- HOW: when such a mail is queued, the same job is started once, right away. The job's own stored command is executed, so
-- the worker's address and secret stay in one place (cron.job) and are not copied here. pg_net sends the request only when
-- the transaction commits: a refused or rolled-back invitation wakes nobody, and the worker always finds the row.
--   · Only the four mails a person waits for on the screen. Digest, reminders and notices keep the 5-minute run.
--   · Once per transaction. Not while the job is switched off (that is how sending is stopped).
--   · Anything going wrong here is a warning, never an error: the invitation is saved and the cron run sends the mail.
--   · claim_outbox() locks its rows (skip locked), so a nudge and a cron run never send one mail twice.
--
-- No Edge Function deploy. Undo: 215_outbox_nudge_down.sql.

begin;
set local lock_timeout = '10s';

create or replace function public._outbox_nudge()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
declare v_command text;
begin
  if new.scheduled_at > now() or current_setting('sahakarlekha.outbox_nudged', true) = 'on' then return null; end if;
  begin
    select j.command into v_command from cron.job j where j.jobname = 'outbox-send-worker' and j.active;
    if v_command is not null then
      execute v_command;
      perform pg_catalog.set_config('sahakarlekha.outbox_nudged', 'on', true);
    end if;
  exception when others then
    raise warning 'outbox nudge skipped: %', sqlstate;   -- not sqlerrm: it could quote the command, which holds the secret
  end;
  return null;
end;
$fn$;
revoke execute on function public._outbox_nudge() from public, anon, authenticated, service_role;

drop trigger if exists outbox_nudge on public.notification_outbox;
create trigger outbox_nudge after insert on public.notification_outbox
  for each row when (new.status = 'pending' and new.template_key in ('email_verify', 'user_invite', 'firm_society_invite', 'firm_staff_invite'))
  execute function public._outbox_nudge();

insert into public.app_migrations (version, name) values ('215', 'outbox_nudge')
  on conflict (version) do nothing;

commit;

-- VERIFY (read-only): expect trigger_on = 1, job_found = 1, migration = 1.
select
  (select count(*) from pg_trigger where tgname = 'outbox_nudge' and tgrelid = 'public.notification_outbox'::regclass and tgenabled = 'O') as trigger_on,
  (select count(*) from cron.job where jobname = 'outbox-send-worker' and active) as job_found,
  (select count(*) from public.app_migrations where version = '215') as migration;
