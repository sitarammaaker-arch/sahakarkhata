-- Undo 215: every mail waits for the 5-minute run again. No data is touched.
begin;
drop trigger if exists outbox_nudge on public.notification_outbox;
drop function if exists public._outbox_nudge();
delete from public.app_migrations where version = '215';
commit;
