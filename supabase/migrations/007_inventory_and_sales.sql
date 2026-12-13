-- Inventory movements and an atomic checkout that deducts stock in one transaction.
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  quantity numeric(14,3) not null,
  reason text not null check (reason in ('sale','restock','adjustment')),
  note text,
  reference_id uuid,
  created_at timestamptz not null default now()
);

alter table public.sales add column if not exists profit numeric(12,2) not null default 0;
alter table public.sales add column if not exists item_count numeric(14,3) not null default 0;

create index if not exists products_shop_barcode_idx on public.products (shop_id, barcode);
create index if not exists products_shop_name_idx on public.products (shop_id, name);
create index if not exists sales_shop_created_idx on public.sales (shop_id, created_at desc);
create index if not exists sale_items_sale_idx on public.sale_items (sale_id);
create index if not exists stock_movements_shop_created_idx on public.stock_movements (shop_id, created_at desc);

alter table public.stock_movements enable row level security;
drop policy if exists "tenant stock movements" on public.stock_movements;
create policy "tenant stock movements" on public.stock_movements
  for select using (shop_id = public.my_shop_id());

create or replace function public.normalize_product_barcode()
returns trigger language plpgsql as $$
begin
  if new.barcode is not null and btrim(new.barcode) = '' then
    new.barcode := null;
  end if;
  return new;
end;
$$;
drop trigger if exists normalize_product_barcode on public.products;
create trigger normalize_product_barcode
before insert or update on public.products
for each row execute function public.normalize_product_barcode();

create or replace function public.shop_subscription_is_active(p_shop_id uuid)
returns boolean language sql stable as $$
  select exists (
    select 1 from public.subscriptions
    where shop_id = p_shop_id
      and status = 'active'
      and (expires_at is null or expires_at > now())
  )
$$;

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
  if p_reason not in ('restock','adjustment') then raise exception 'Invalid stock reason'; end if;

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

  insert into public.stock_movements (shop_id, product_id, quantity, reason, note)
  values (v_shop, v_product.id, p_quantity, p_reason, p_note);

  return v_product;
end;
$$;

create or replace function public.complete_sale(
  p_items jsonb,
  p_payment_method text,
  p_discount numeric default 0,
  p_tax numeric default 0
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
  v_qty numeric;
  v_subtotal numeric := 0;
  v_profit numeric := 0;
  v_count numeric := 0;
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

  if v_subtotal - coalesce(p_discount, 0) + coalesce(p_tax, 0) < 0 then
    raise exception 'Bill total cannot be negative';
  end if;

  select coalesce(max(nullif(regexp_replace(receipt_number, '\D', '', 'g'), '')::int), 0) + 1
    into v_seq
  from public.sales
  where shop_id = v_shop;
  v_receipt := 'FX-' || lpad(v_seq::text, 6, '0');

  insert into public.sales (
    shop_id, receipt_number, subtotal, discount, tax, total, payment_method, profit, item_count
  ) values (
    v_shop,
    v_receipt,
    v_subtotal,
    coalesce(p_discount, 0),
    coalesce(p_tax, 0),
    round(v_subtotal - coalesce(p_discount, 0) + coalesce(p_tax, 0), 2),
    btrim(p_payment_method),
    round(v_profit - coalesce(p_discount, 0), 2),
    v_count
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

    insert into public.stock_movements (shop_id, product_id, quantity, reason, reference_id)
    values (v_shop, v_product.id, -v_qty, 'sale', v_sale.id);
  end loop;

  return v_sale;
end;
$$;

grant select on public.stock_movements to authenticated;
grant execute on function public.adjust_stock(uuid, numeric, text, text) to authenticated;
grant execute on function public.complete_sale(jsonb, text, numeric, numeric) to authenticated;
grant execute on function public.shop_subscription_is_active(uuid) to authenticated;
