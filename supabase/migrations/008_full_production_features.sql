-- FrameX Production Features Migration (008)
-- Adds: shop tax/receipt/logo settings, product images, held bills, customers & credit ledger,
-- product batches & FEFO expiry deduction, sale returns/refunds, expenses, admin management RPCs,
-- and Storage policies for shop-assets and admin payment-proof viewing.

-- 1. Extend existing tables
alter table public.shops
  add column if not exists tax_enabled boolean not null default false,
  add column if not exists tax_rate numeric(5,2) not null default 0,
  add column if not exists receipt_footer text not null default 'Thank you for shopping with us!',
  add column if not exists logo_url text;

alter table public.products
  add column if not exists image_url text;

alter table public.sales
  add column if not exists customer_id uuid,
  add column if not exists credit_amount numeric(12,2) not null default 0,
  add column if not exists paid_amount numeric(12,2) not null default 0,
  add column if not exists returned_amount numeric(12,2) not null default 0,
  add column if not exists status text not null default 'completed';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'sales_status_check'
  ) then
    alter table public.sales
      add constraint sales_status_check check (status in ('completed', 'partial_return', 'returned'));
  end if;
end $$;

-- Allow 'return' reason on stock_movements
alter table public.stock_movements drop constraint if exists stock_movements_reason_check;
alter table public.stock_movements
  add constraint stock_movements_reason_check check (reason in ('sale', 'restock', 'adjustment', 'return'));

-- 2. Improve Google OAuth + Email owner provisioning
create or replace function public.handle_new_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, phone, email)
  values (
    new.id,
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
      'Shop Owner'
    ),
    new.raw_user_meta_data ->> 'phone',
    new.email
  )
  on conflict (id) do nothing;

  insert into public.shops (owner_id, name, address, phone)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'shop_name'), ''), 'My Shop'),
    new.raw_user_meta_data ->> 'address',
    new.raw_user_meta_data ->> 'phone'
  )
  on conflict (owner_id) do nothing;

  return new;
end;
$$;

-- 3. Customers & Credit (Khata) Ledger
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null,
  phone text,
  address text,
  balance numeric(12,2) not null default 0,
  credit_limit numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists customers_shop_name_idx on public.customers (shop_id, name);

create table if not exists public.customer_ledger (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  sale_id uuid references public.sales(id) on delete set null,
  entry_type text not null check (entry_type in ('credit_sale', 'payment', 'return_credit', 'adjustment')),
  amount numeric(12,2) not null,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists customer_ledger_customer_idx on public.customer_ledger (customer_id, created_at desc);

alter table public.customers enable row level security;
drop policy if exists "tenant customers" on public.customers;
create policy "tenant customers" on public.customers
  for all using (shop_id = public.my_shop_id()) with check (shop_id = public.my_shop_id());

alter table public.customer_ledger enable row level security;
drop policy if exists "tenant customer ledger" on public.customer_ledger;
create policy "tenant customer ledger" on public.customer_ledger
  for select using (shop_id = public.my_shop_id());

create or replace function public.record_customer_payment(
  p_customer_id uuid,
  p_amount numeric,
  p_note text default null
) returns public.customers
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_customer public.customers;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Payment amount must be greater than zero'; end if;

  select * into v_customer
  from public.customers
  where id = p_customer_id and shop_id = v_shop
  for update;

  if v_customer.id is null then raise exception 'Customer was not found'; end if;

  update public.customers
  set balance = round(balance - p_amount, 2)
  where id = v_customer.id
  returning * into v_customer;

  insert into public.customer_ledger (shop_id, customer_id, entry_type, amount, note)
  values (v_shop, v_customer.id, 'payment', round(p_amount, 2), coalesce(nullif(btrim(p_note), ''), 'Credit payment received'));

  return v_customer;
end;
$$;

-- 4. Held Bills
create table if not exists public.held_bills (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  label text not null,
  customer_id uuid references public.customers(id) on delete set null,
  items jsonb not null,
  discount numeric(12,2) not null default 0,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists held_bills_shop_created_idx on public.held_bills (shop_id, created_at desc);

alter table public.held_bills enable row level security;
drop policy if exists "tenant held bills" on public.held_bills;
create policy "tenant held bills" on public.held_bills
  for all using (shop_id = public.my_shop_id()) with check (shop_id = public.my_shop_id());

-- 5. Product Batches & Expiry (FEFO)
create table if not exists public.product_batches (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  batch_number text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  remaining_quantity numeric(14,3) not null check (remaining_quantity >= 0),
  purchase_price numeric(12,2) not null default 0,
  expiry_date date,
  received_at timestamptz not null default now()
);

create index if not exists product_batches_fefo_idx
  on public.product_batches (shop_id, product_id, expiry_date asc nulls last, received_at asc);

alter table public.product_batches enable row level security;
drop policy if exists "tenant product batches" on public.product_batches;
create policy "tenant product batches" on public.product_batches
  for all using (shop_id = public.my_shop_id()) with check (shop_id = public.my_shop_id());

create or replace function public.deduct_product_batches_fefo(
  p_shop_id uuid,
  p_product_id uuid,
  p_quantity numeric
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_needed numeric := p_quantity;
  v_batch record;
  v_take numeric;
begin
  for v_batch in
    select id, remaining_quantity
    from public.product_batches
    where shop_id = p_shop_id and product_id = p_product_id and remaining_quantity > 0
    order by expiry_date asc nulls last, received_at asc
    for update
  loop
    exit when v_needed <= 0;
    v_take := least(v_batch.remaining_quantity, v_needed);
    update public.product_batches
    set remaining_quantity = remaining_quantity - v_take
    where id = v_batch.id;
    v_needed := v_needed - v_take;
  end loop;
end;
$$;

create or replace function public.receive_stock_batch(
  p_product_id uuid,
  p_quantity numeric,
  p_batch_number text default null,
  p_expiry_date date default null,
  p_purchase_price numeric default null,
  p_note text default null
) returns public.product_batches
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_product public.products;
  v_batch public.product_batches;
  v_code text;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Batch quantity must be greater than zero'; end if;

  select * into v_product
  from public.products
  where id = p_product_id and shop_id = v_shop
  for update;

  if v_product.id is null then raise exception 'Product was not found'; end if;

  v_code := coalesce(nullif(btrim(p_batch_number), ''), 'B-' || to_char(now(), 'YYYYMMDD-HH24MI'));

  insert into public.product_batches (
    shop_id, product_id, batch_number, quantity, remaining_quantity, purchase_price, expiry_date
  ) values (
    v_shop,
    v_product.id,
    v_code,
    p_quantity,
    p_quantity,
    coalesce(p_purchase_price, v_product.purchase_price),
    p_expiry_date
  ) returning * into v_batch;

  update public.products
  set
    stock_quantity = stock_quantity + p_quantity,
    purchase_price = case when p_purchase_price is not null and p_purchase_price >= 0 then p_purchase_price else purchase_price end
  where id = v_product.id;

  insert into public.stock_movements (shop_id, product_id, quantity, reason, note, reference_id)
  values (
    v_shop,
    v_product.id,
    p_quantity,
    'restock',
    coalesce(nullif(btrim(p_note), ''), 'Batch ' || v_code || case when p_expiry_date is not null then ' (Exp: ' || p_expiry_date::text || ')' else '' end),
    v_batch.id
  );

  return v_batch;
end;
$$;

-- Keep adjust_stock batch-aware when deducting
create or replace function public.adjust_stock(
  p_product_id uuid,
  p_quantity numeric,
  p_reason text default 'restock',
  p_note text default null
) returns public.products
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_product public.products;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if p_quantity = 0 then raise exception 'Quantity cannot be zero'; end if;
  if p_reason not in ('restock', 'adjustment') then raise exception 'Invalid stock reason'; end if;

  select * into v_product
  from public.products
  where id = p_product_id and shop_id = v_shop
  for update;

  if v_product.id is null then raise exception 'Product was not found'; end if;
  if v_product.stock_quantity + p_quantity < 0 then
    raise exception 'Stock for % cannot go below zero', v_product.name;
  end if;

  update public.products
  set stock_quantity = stock_quantity + p_quantity
  where id = v_product.id
  returning * into v_product;

  if p_quantity < 0 then
    perform public.deduct_product_batches_fefo(v_shop, v_product.id, abs(p_quantity));
  end if;

  insert into public.stock_movements (shop_id, product_id, quantity, reason, note)
  values (v_shop, v_product.id, p_quantity, p_reason, p_note);

  return v_product;
end;
$$;

-- 6. Upgrade complete_sale with FEFO batches, customer credit, and discount/tax
drop function if exists public.complete_sale(jsonb, text, numeric, numeric);

create or replace function public.complete_sale(
  p_items jsonb,
  p_payment_method text,
  p_discount numeric default 0,
  p_tax numeric default 0,
  p_customer_id uuid default null,
  p_credit_amount numeric default 0
) returns public.sales
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_sale public.sales;
  v_item jsonb;
  v_product public.products;
  v_customer public.customers;
  v_qty numeric;
  v_subtotal numeric := 0;
  v_profit numeric := 0;
  v_count numeric := 0;
  v_total numeric := 0;
  v_credit numeric := coalesce(p_credit_amount, 0);
  v_seq int;
  v_receipt text;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;
  if coalesce(p_discount, 0) < 0 or coalesce(p_tax, 0) < 0 then
    raise exception 'Discount and tax cannot be negative';
  end if;
  if p_payment_method is null or length(btrim(p_payment_method)) = 0 then
    raise exception 'Payment method is required';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_shop::text));

  if p_customer_id is not null then
    select * into v_customer
    from public.customers
    where id = p_customer_id and shop_id = v_shop
    for update;
    if v_customer.id is null then raise exception 'Selected customer was not found'; end if;
  end if;

  for v_item in
    select value from jsonb_array_elements(p_items) order by value->>'product_id'
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Each line needs a quantity greater than zero'; end if;

    select * into v_product
    from public.products
    where id = (v_item->>'product_id')::uuid and shop_id = v_shop
    for update;

    if v_product.id is null then raise exception 'A product in the cart was not found'; end if;
    if v_product.stock_quantity < v_qty then
      raise exception 'Insufficient stock for %', v_product.name;
    end if;

    v_subtotal := v_subtotal + round(v_product.sale_price * v_qty, 2);
    v_profit := v_profit + round((v_product.sale_price - v_product.purchase_price) * v_qty, 2);
    v_count := v_count + v_qty;
  end loop;

  v_total := round(v_subtotal - coalesce(p_discount, 0) + coalesce(p_tax, 0), 2);
  if v_total < 0 then
    raise exception 'Bill total cannot be negative';
  end if;

  if btrim(p_payment_method) = 'Credit' and v_credit = 0 then
    v_credit := v_total;
  end if;
  if v_credit < 0 or v_credit > v_total then
    raise exception 'Credit amount must be between 0 and bill total';
  end if;
  if v_credit > 0 and p_customer_id is null then
    raise exception 'Select a customer for credit sales';
  end if;
  if v_credit > 0 and v_customer.credit_limit > 0 and (v_customer.balance + v_credit) > v_customer.credit_limit then
    raise exception 'Customer credit limit exceeded for %', v_customer.name;
  end if;

  select coalesce(max(nullif(regexp_replace(receipt_number, '\D', '', 'g'), '')::int), 0) + 1
    into v_seq
  from public.sales
  where shop_id = v_shop;
  v_receipt := 'FX-' || lpad(v_seq::text, 6, '0');

  insert into public.sales (
    shop_id, receipt_number, subtotal, discount, tax, total, payment_method,
    profit, item_count, customer_id, credit_amount, paid_amount
  ) values (
    v_shop,
    v_receipt,
    v_subtotal,
    coalesce(p_discount, 0),
    coalesce(p_tax, 0),
    v_total,
    btrim(p_payment_method),
    round(v_profit - coalesce(p_discount, 0), 2),
    v_count,
    p_customer_id,
    round(v_credit, 2),
    round(v_total - v_credit, 2)
  ) returning * into v_sale;

  for v_item in
    select value from jsonb_array_elements(p_items) order by value->>'product_id'
  loop
    v_qty := (v_item->>'quantity')::numeric;

    select * into v_product
    from public.products
    where id = (v_item->>'product_id')::uuid and shop_id = v_shop
    for update;

    insert into public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total
    ) values (
      v_sale.id,
      v_product.id,
      v_product.name,
      v_qty,
      v_product.sale_price,
      v_product.purchase_price,
      round(v_product.sale_price * v_qty, 2)
    );

    update public.products
    set stock_quantity = stock_quantity - v_qty
    where id = v_product.id;

    perform public.deduct_product_batches_fefo(v_shop, v_product.id, v_qty);

    insert into public.stock_movements (shop_id, product_id, quantity, reason, reference_id)
    values (v_shop, v_product.id, -v_qty, 'sale', v_sale.id);
  end loop;

  if v_credit > 0 then
    update public.customers
    set balance = round(balance + v_credit, 2)
    where id = p_customer_id;

    insert into public.customer_ledger (shop_id, customer_id, sale_id, entry_type, amount, note)
    values (v_shop, p_customer_id, v_sale.id, 'credit_sale', round(v_credit, 2), 'Credit bill #' || v_receipt);
  end if;

  return v_sale;
end;
$$;

-- 7. Sale Returns & Refunds
create table if not exists public.sale_returns (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  refund_amount numeric(12,2) not null check (refund_amount >= 0),
  refund_method text not null,
  reason text,
  created_at timestamptz not null default now()
);

create table if not exists public.sale_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.sale_returns(id) on delete cascade,
  sale_item_id uuid not null references public.sale_items(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  product_name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  line_refund numeric(12,2) not null check (line_refund >= 0)
);

create index if not exists sale_returns_shop_created_idx on public.sale_returns (shop_id, created_at desc);

alter table public.sale_returns enable row level security;
drop policy if exists "tenant sale returns" on public.sale_returns;
create policy "tenant sale returns" on public.sale_returns
  for select using (shop_id = public.my_shop_id());

alter table public.sale_return_items enable row level security;
drop policy if exists "tenant sale return items" on public.sale_return_items;
create policy "tenant sale return items" on public.sale_return_items
  for select using (
    exists (select 1 from public.sale_returns r where r.id = return_id and r.shop_id = public.my_shop_id())
  );

create or replace function public.process_sale_return(
  p_sale_id uuid,
  p_items jsonb,
  p_refund_method text default 'Cash',
  p_reason text default null
) returns public.sale_returns
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_sale public.sales;
  v_return public.sale_returns;
  v_item jsonb;
  v_sale_item public.sale_items;
  v_already_returned numeric;
  v_qty numeric;
  v_line_refund numeric;
  v_total_refund numeric := 0;
  v_remaining_items numeric := 0;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Select at least one item to return';
  end if;

  select * into v_sale
  from public.sales
  where id = p_sale_id and shop_id = v_shop
  for update;

  if v_sale.id is null then raise exception 'Sale was not found'; end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Return quantity must be positive'; end if;

    select * into v_sale_item
    from public.sale_items
    where id = (v_item->>'sale_item_id')::uuid and sale_id = v_sale.id;

    if v_sale_item.id is null then raise exception 'Sale line item was not found'; end if;

    select coalesce(sum(sri.quantity), 0) into v_already_returned
    from public.sale_return_items sri
    where sri.sale_item_id = v_sale_item.id;

    if v_already_returned + v_qty > v_sale_item.quantity then
      raise exception 'Cannot return more than sold quantity for %', v_sale_item.product_name;
    end if;

    v_line_refund := round(v_sale_item.unit_price * v_qty, 2);
    v_total_refund := v_total_refund + v_line_refund;
  end loop;

  v_total_refund := least(v_total_refund, greatest(0, v_sale.total - v_sale.returned_amount));

  insert into public.sale_returns (shop_id, sale_id, refund_amount, refund_method, reason)
  values (v_shop, v_sale.id, v_total_refund, coalesce(nullif(btrim(p_refund_method), ''), 'Cash'), p_reason)
  returning * into v_return;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::numeric;
    select * into v_sale_item
    from public.sale_items
    where id = (v_item->>'sale_item_id')::uuid and sale_id = v_sale.id;

    v_line_refund := round(v_sale_item.unit_price * v_qty, 2);

    insert into public.sale_return_items (return_id, sale_item_id, product_id, product_name, quantity, line_refund)
    values (v_return.id, v_sale_item.id, v_sale_item.product_id, v_sale_item.product_name, v_qty, v_line_refund);

    if v_sale_item.product_id is not null then
      update public.products
      set stock_quantity = stock_quantity + v_qty
      where id = v_sale_item.product_id and shop_id = v_shop;

      insert into public.stock_movements (shop_id, product_id, quantity, reason, note, reference_id)
      values (v_shop, v_sale_item.product_id, v_qty, 'return', 'Return on #' || v_sale.receipt_number, v_return.id);
    end if;
  end loop;

  select coalesce(sum(si.quantity), 0) - coalesce((
    select sum(sri.quantity) from public.sale_return_items sri
    join public.sale_items si2 on si2.id = sri.sale_item_id
    where si2.sale_id = v_sale.id
  ), 0) into v_remaining_items
  from public.sale_items si where si.sale_id = v_sale.id;

  update public.sales
  set
    returned_amount = round(returned_amount + v_total_refund, 2),
    status = case when v_remaining_items <= 0 then 'returned' else 'partial_return' end
  where id = v_sale.id;

  if p_refund_method = 'Credit Adjustment' and v_sale.customer_id is not null and v_total_refund > 0 then
    update public.customers
    set balance = round(balance - v_total_refund, 2)
    where id = v_sale.customer_id and shop_id = v_shop;

    insert into public.customer_ledger (shop_id, customer_id, sale_id, entry_type, amount, note)
    values (v_shop, v_sale.customer_id, v_sale.id, 'return_credit', round(v_total_refund, 2), 'Return credit on #' || v_sale.receipt_number);
  end if;

  return v_return;
end;
$$;

-- 8. Expenses
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  title text not null,
  category text not null default 'General',
  amount numeric(12,2) not null check (amount >= 0),
  expense_date date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists expenses_shop_date_idx on public.expenses (shop_id, expense_date desc);

alter table public.expenses enable row level security;
drop policy if exists "tenant expenses" on public.expenses;
create policy "tenant expenses" on public.expenses
  for all using (shop_id = public.my_shop_id()) with check (shop_id = public.my_shop_id());

-- 9. Admin Tools (Reject payment, Manage subscription/suspension/custom pricing)
create or replace function public.reject_subscription_payment(
  request_id uuid,
  p_reason text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  request_row public.subscription_payment_requests;
begin
  if not public.is_platform_admin() then raise exception 'Only FrameX Admin can reject payment requests'; end if;
  select * into request_row from public.subscription_payment_requests where id = request_id for update;
  if request_row.id is null then raise exception 'Payment request was not found'; end if;
  if request_row.status <> 'pending' then raise exception 'Payment request has already been reviewed'; end if;

  update public.subscription_payment_requests
  set
    status = 'rejected',
    reviewed_at = now(),
    rejection_reason = coalesce(nullif(btrim(p_reason), ''), 'Payment could not be verified')
  where id = request_id;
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

-- 10. Storage Buckets & Policies (shop-assets for logos & product images + admin reading payment-proofs)
insert into storage.buckets (id, name, public) values ('shop-assets', 'shop-assets', true)
on conflict (id) do nothing;

drop policy if exists "public reads shop assets" on storage.objects;
create policy "public reads shop assets" on storage.objects
  for select using (bucket_id = 'shop-assets');

drop policy if exists "owner uploads shop assets" on storage.objects;
create policy "owner uploads shop assets" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'shop-assets' and (storage.foldername(name))[1] = public.my_shop_id()::text);

drop policy if exists "owner updates shop assets" on storage.objects;
create policy "owner updates shop assets" on storage.objects
  for update to authenticated
  using (bucket_id = 'shop-assets' and (storage.foldername(name))[1] = public.my_shop_id()::text);

drop policy if exists "owner deletes shop assets" on storage.objects;
create policy "owner deletes shop assets" on storage.objects
  for delete to authenticated
  using (bucket_id = 'shop-assets' and (storage.foldername(name))[1] = public.my_shop_id()::text);

drop policy if exists "admin reads payment proofs" on storage.objects;
create policy "admin reads payment proofs" on storage.objects
  for select to authenticated
  using (bucket_id = 'payment-proofs' and public.is_platform_admin());

-- 11. Grants for authenticated browser role
grant select, insert, update, delete on public.customers to authenticated;
grant select on public.customer_ledger to authenticated;
grant select, insert, update, delete on public.held_bills to authenticated;
grant select, insert, update, delete on public.product_batches to authenticated;
grant select on public.sale_returns to authenticated;
grant select on public.sale_return_items to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;

grant select, insert, update, delete on storage.objects to authenticated;

grant execute on function public.record_customer_payment(uuid, numeric, text) to authenticated;
grant execute on function public.deduct_product_batches_fefo(uuid, uuid, numeric) to authenticated;
grant execute on function public.receive_stock_batch(uuid, numeric, text, date, numeric, text) to authenticated;
grant execute on function public.adjust_stock(uuid, numeric, text, text) to authenticated;
grant execute on function public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric) to authenticated;
grant execute on function public.process_sale_return(uuid, jsonb, text, text) to authenticated;
grant execute on function public.reject_subscription_payment(uuid, text) to authenticated;
grant execute on function public.admin_manage_subscription(uuid, public.subscription_state, numeric, int) to authenticated;
