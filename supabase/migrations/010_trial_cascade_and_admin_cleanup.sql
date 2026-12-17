-- FrameX 14-Day Free Trial, Cascade User Deletion, and Admin Cleanup (010)

-- 1. Track free trial state on subscriptions
alter table public.subscriptions
  add column if not exists is_trial boolean not null default false;

-- 2. Start every newly registered shop on a 14-day free trial
create or replace function public.create_pending_subscription()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.subscriptions (shop_id, status, monthly_price, starts_at, expires_at, is_trial)
  values (new.id, 'active', 3000, now(), now() + interval '14 days', true);
  return new;
end;
$$;

-- 3. Clear trial flag when Admin approves a payment or updates a subscription
create or replace function public.approve_subscription_payment(request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare request_row public.subscription_payment_requests;
begin
  if not public.is_platform_admin() then raise exception 'Only FrameX Admin can approve payment requests'; end if;
  select * into request_row from public.subscription_payment_requests where id = request_id for update;
  if request_row.id is null then raise exception 'Payment request was not found'; end if;
  if request_row.status <> 'pending' then raise exception 'Payment request has already been reviewed'; end if;

  update public.subscription_payment_requests
  set status = 'approved', reviewed_at = now()
  where id = request_id;

  update public.subscriptions
  set
    status = 'active',
    is_trial = false,
    starts_at = coalesce(starts_at, now()),
    expires_at = greatest(coalesce(expires_at, now()), now()) + interval '30 days',
    updated_at = now()
  where shop_id = request_row.shop_id;
end;
$$;

create or replace function public.admin_manage_subscription(
  p_shop_id uuid,
  p_status public.subscription_state,
  p_monthly_price numeric default null,
  p_extend_days int default null
) returns public.subscriptions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.subscriptions;
begin
  if not public.is_platform_admin() then raise exception 'Only FrameX Admin can manage subscriptions'; end if;
  if p_monthly_price is not null and p_monthly_price < 0 then raise exception 'Monthly price cannot be negative'; end if;

  select * into v_sub from public.subscriptions where shop_id = p_shop_id for update;
  if v_sub.shop_id is null then raise exception 'Subscription was not found'; end if;

  update public.subscriptions
  set
    status = p_status,
    is_trial = case
      when p_extend_days is not null and p_extend_days > 0 then false
      else is_trial
    end,
    monthly_price = coalesce(p_monthly_price, monthly_price),
    starts_at = case
      when p_status = 'active' and starts_at is null then now()
      else starts_at
    end,
    expires_at = case
      when p_extend_days is not null and p_extend_days > 0 then
        greatest(coalesce(expires_at, now()), now()) + make_interval(days => p_extend_days)
      when p_status = 'active' and (expires_at is null or expires_at < now()) then
        now() + interval '30 days'
      else expires_at
    end,
    updated_at = now()
  where shop_id = p_shop_id
  returning * into v_sub;

  return v_sub;
end;
$$;

-- 4. Allow deleting users cleanly from Supabase Authentication -> Users
-- Replaces blocking NO ACTION / RESTRICT foreign keys on shops, sales, and sale_items with ON DELETE CASCADE.
do $$
declare
  v_con text;
begin
  -- shops.owner_id -> profiles(id)
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.shops'::regclass and c.contype = 'f' and a.attname = 'owner_id'
  loop
    execute format('alter table public.shops drop constraint %I', v_con);
  end loop;
  alter table public.shops
    add constraint shops_owner_id_fkey
    foreign key (owner_id) references public.profiles(id) on delete cascade;

  -- sales.shop_id -> shops(id)
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.sales'::regclass and c.contype = 'f' and a.attname = 'shop_id'
  loop
    execute format('alter table public.sales drop constraint %I', v_con);
  end loop;
  alter table public.sales
    add constraint sales_shop_id_fkey
    foreign key (shop_id) references public.shops(id) on delete cascade;

  -- sale_items.sale_id -> sales(id)
  for v_con in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.sale_items'::regclass and c.contype = 'f' and a.attname = 'sale_id'
  loop
    execute format('alter table public.sale_items drop constraint %I', v_con);
  end loop;
  alter table public.sale_items
    add constraint sale_items_sale_id_fkey
    foreign key (sale_id) references public.sales(id) on delete cascade;
end $$;
