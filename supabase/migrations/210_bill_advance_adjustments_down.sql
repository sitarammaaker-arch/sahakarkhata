-- 210 down · removes the advance adjustments. The ledger is untouched; bills paid from an advance show as outstanding
-- again. WARNING: the adjustment rows are lost — export the table first if any society has used it. Refund vouchers
-- (refType 'advance-refund') stay: they are real money.
begin;

drop trigger if exists bill_advance_trim on public.sales;
drop trigger if exists bill_advance_trim_del on public.sales;
drop trigger if exists bill_advance_trim on public.purchases;
drop trigger if exists bill_advance_trim_del on public.purchases;
drop trigger if exists bill_advance_trim on public.sales_returns;
drop trigger if exists bill_advance_trim on public.purchase_returns;
drop trigger if exists bill_advance_after_ins on public.vouchers;
drop trigger if exists bill_advance_after_upd on public.vouchers;
drop trigger if exists bill_voucher_amount_guard on public.vouchers;

drop function if exists public.apply_bill_advance(jsonb, text);
drop function if exists public.remove_bill_advance(text, text, text);
drop function if exists public._bill_voucher_after();
drop function if exists public._bill_voucher_amount_guard();
drop function if exists public._bill_return_trim();
drop function if exists public._bill_changed_trim();
drop function if exists public._trim_bill_advances(text, text, text, text);
drop function if exists public._bill_advance_login();
drop function if exists public._bill_owed(text, text, text, text);
drop function if exists public._advance_left(text, text);
drop function if exists public._refund_within_advance(text, text);
drop function if exists public._bill_allocs(public.vouchers);
drop function if exists public._bill_voucher_counts(public.vouchers);

delete from public.restore_tables where table_name = 'bill_advance_adjustments';
drop table if exists public.bill_advance_adjustments;

notify pgrst, 'reload schema';

delete from public.app_migrations where version = '210';

commit;
