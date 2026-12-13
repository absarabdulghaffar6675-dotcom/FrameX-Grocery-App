-- Run this after 001_initial_schema.sql.
-- A new owner may create only their own profile and one shop.
alter table public.profiles enable row level security;
create policy "users read own profile" on public.profiles for select using (id = auth.uid());
create policy "users create own profile" on public.profiles for insert with check (id = auth.uid() and is_platform_admin = false);
create policy "users update own profile" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid() and is_platform_admin = false);
create policy "owners create own shop" on public.shops for insert with check (owner_id = auth.uid());
create policy "owners update own shop" on public.shops for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Keep every new shop locked until an administrator approves payment.
create or replace function public.create_pending_subscription()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.subscriptions (shop_id, status, monthly_price)
  values (new.id, 'pending', 3000);
  return new;
end;
$$;
create trigger create_pending_subscription_after_shop
after insert on public.shops for each row execute function public.create_pending_subscription();

-- Auth email confirmation can be enabled or disabled. Provision the tenant safely
-- from user metadata so registration works in either case.
create or replace function public.handle_new_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare new_shop_id uuid;
begin
  insert into public.profiles (id, full_name, phone)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', 'Shop Owner'), new.raw_user_meta_data ->> 'phone');
  insert into public.shops (owner_id, name, address, phone)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'shop_name', 'My Shop'), new.raw_user_meta_data ->> 'address', new.raw_user_meta_data ->> 'phone')
  returning id into new_shop_id;
  return new;
end;
$$;
create trigger on_auth_user_created
after insert on auth.users for each row execute function public.handle_new_owner();
