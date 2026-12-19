-- Undo 213. The app then reports that an unfinished deposit's passbook line could not be removed (it says so on screen).
begin;
drop function if exists public.undo_deposit_line(text);
notify pgrst, 'reload schema';
delete from public.app_migrations where version = '213';
commit;
