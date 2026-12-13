-- Supabase applies RLS after PostgreSQL privileges. These grants permit the
-- authenticated browser role to reach the tables; RLS remains the security gate.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.shops to authenticated;
grant select, insert, update, delete on public.subscriptions to authenticated;
grant select, insert, update, delete on public.categories to authenticated;
grant select, insert, update, delete on public.products to authenticated;
grant select, insert, update, delete on public.sales to authenticated;
grant select, insert, update, delete on public.sale_items to authenticated;
grant select, insert, update, delete on public.subscription_payment_requests to authenticated;
grant execute on function public.my_shop_id() to authenticated;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.approve_subscription_payment(uuid) to authenticated;
