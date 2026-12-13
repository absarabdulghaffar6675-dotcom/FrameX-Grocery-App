-- Run after 003. Mark the FrameX owner account as admin once, after it signs up:
-- update public.profiles set is_platform_admin = true where id = '<owner-user-uuid>';
alter table public.profiles add column if not exists email text;
create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path=public as $$
  select coalesce((select is_platform_admin from public.profiles where id=auth.uid()), false)
$$;

create or replace function public.handle_new_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, phone, email)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', 'Shop Owner'), new.raw_user_meta_data ->> 'phone', new.email);
  insert into public.shops (owner_id, name, address, phone)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'shop_name', 'My Shop'), new.raw_user_meta_data ->> 'address', new.raw_user_meta_data ->> 'phone');
  return new;
end;
$$;

create policy "admin reads profiles" on public.profiles for select using (public.is_platform_admin());
create policy "admin reads shops" on public.shops for select using (public.is_platform_admin());
create policy "admin reads subscriptions" on public.subscriptions for select using (public.is_platform_admin());
create policy "admin updates subscriptions" on public.subscriptions for update using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "admin reads payment requests" on public.subscription_payment_requests for select using (public.is_platform_admin());
create policy "admin updates payment requests" on public.subscription_payment_requests for update using (public.is_platform_admin()) with check (public.is_platform_admin());

create or replace function public.approve_subscription_payment(request_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare request_row public.subscription_payment_requests;
begin
  if not public.is_platform_admin() then raise exception 'Only FrameX Admin can approve payment requests'; end if;
  select * into request_row from public.subscription_payment_requests where id=request_id for update;
  if request_row.id is null then raise exception 'Payment request was not found'; end if;
  if request_row.status <> 'pending' then raise exception 'Payment request has already been reviewed'; end if;
  update public.subscription_payment_requests set status='approved', reviewed_at=now() where id=request_id;
  update public.subscriptions set status='active', starts_at=now(), expires_at=now() + interval '30 days', updated_at=now() where shop_id=request_row.shop_id;
end;
$$;
