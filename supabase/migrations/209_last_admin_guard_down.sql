-- 209 down · removes the last-admin guard and the one-admin year unlock. Audit rows already written stay.
begin;
drop trigger if exists trg_guard_last_admin on public.society_users;
drop function if exists public.guard_last_admin();
drop function if exists public.unlock_fy_single_admin(text);
notify pgrst, 'reload schema';
delete from public.app_migrations where version = '209';
commit;
