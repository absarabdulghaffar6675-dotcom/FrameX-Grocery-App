-- Security hardening (RLS/grants/storage/RPC subscription checks) + return/edit/offline bugfixes (016)

-- 1. Persist cash tender details on sales for reopened receipts
alter table public.sales
  add column if not exists cash_given numeric(12,2),
  add column if not exists change_due numeric(12,2);

-- 2. Lock down direct table writes on transaction & balance tables (mutations go through SECURITY DEFINER RPCs)
revoke insert, update, delete on public.sales from authenticated;
revoke insert, update, delete on public.sale_items from authenticated;
revoke insert, update, delete on public.stock_movements from authenticated;
revoke insert, update, delete on public.customer_ledger from authenticated;
revoke insert, update, delete on public.sale_returns from authenticated;
revoke insert, update, delete on public.sale_return_items from authenticated;
revoke insert, update, delete on public.product_batches from authenticated;
revoke insert, update, delete on public.subscriptions from authenticated;
revoke update, delete on public.subscription_payment_requests from authenticated;

drop policy if exists "tenant sales" on public.sales;
create policy "tenant sales" on public.sales
  for select using (shop_id = public.my_shop_id());

drop policy if exists "tenant sale items" on public.sale_items;
create policy "tenant sale items" on public.sale_items
  for select using (
    exists (select 1 from public.sales s where s.id = sale_id and s.shop_id = public.my_shop_id())
  );

drop policy if exists "tenant product batches" on public.product_batches;
create policy "tenant product batches" on public.product_batches
  for select using (shop_id = public.my_shop_id());

-- Require an active subscription for direct writes on operational tables
drop policy if exists "tenant categories" on public.categories;
create policy "tenant categories select" on public.categories
  for select using (shop_id = public.my_shop_id());
create policy "tenant categories write" on public.categories
  for all
  using (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id))
  with check (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id));

drop policy if exists "tenant products" on public.products;
create policy "tenant products select" on public.products
  for select using (shop_id = public.my_shop_id());
create policy "tenant products write" on public.products
  for all
  using (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id))
  with check (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id));

drop policy if exists "tenant customers" on public.customers;
create policy "tenant customers select" on public.customers
  for select using (shop_id = public.my_shop_id());
create policy "tenant customers write" on public.customers
  for all
  using (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id))
  with check (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id));

drop policy if exists "tenant held bills" on public.held_bills;
create policy "tenant held bills select" on public.held_bills
  for select using (shop_id = public.my_shop_id());
create policy "tenant held bills write" on public.held_bills
  for all
  using (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id))
  with check (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id));

drop policy if exists "tenant expenses" on public.expenses;
create policy "tenant expenses select" on public.expenses
  for select using (shop_id = public.my_shop_id());
create policy "tenant expenses write" on public.expenses
  for all
  using (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id))
  with check (shop_id = public.my_shop_id() and public.shop_subscription_is_active(shop_id));

-- Prevent direct browser balance edits on customers and shop ownership tampering
create or replace function public.protect_customer_balance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.balance is distinct from old.balance
     and coalesce(current_setting('framex.internal_rpc', true), '') <> '1' then
    raise exception 'Customer balance can only change through sales, returns, or khata payments';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_customer_balance on public.customers;
create trigger protect_customer_balance
before update on public.customers
for each row execute function public.protect_customer_balance();

create or replace function public.protect_shop_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'Shop owner cannot be reassigned';
  end if;
  if old.is_setup_complete = true and new.is_setup_complete = false then
    raise exception 'Shop setup state cannot be reverted';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_shop_integrity on public.shops;
create trigger protect_shop_integrity
before update on public.shops
for each row execute function public.protect_shop_integrity();

-- 3. Harden storage buckets (5 MB limit, images only) and fix storage UPDATE WITH CHECK
update storage.buckets
set
  file_size_limit = 5242880,
  allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']
where id in ('shop-assets', 'payment-proofs');

drop policy if exists "owner updates shop assets" on storage.objects;
create policy "owner updates shop assets" on storage.objects
  for update to authenticated
  using (bucket_id = 'shop-assets' and (storage.foldername(name))[1] = public.my_shop_id()::text)
  with check (bucket_id = 'shop-assets' and (storage.foldername(name))[1] = public.my_shop_id()::text);

-- 4. Lock down internal FEFO helper so it cannot be called cross-tenant directly
revoke execute on function public.deduct_product_batches_fefo(uuid, uuid, numeric) from public, anon, authenticated;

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
  if p_shop_id is null or p_shop_id is distinct from public.my_shop_id() then
    raise exception 'Unauthorized shop batch operation';
  end if;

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

-- 5. Enforce active subscription on stock, batch, khata payment, and return RPCs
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
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Payment amount must be greater than zero'; end if;

  select * into v_customer
  from public.customers
  where id = p_customer_id and shop_id = v_shop
  for update;

  if v_customer.id is null then raise exception 'Customer was not found'; end if;

  perform set_config('framex.internal_rpc', '1', true);
  update public.customers
  set balance = round(balance - p_amount, 2)
  where id = v_customer.id
  returning * into v_customer;

  insert into public.customer_ledger (shop_id, customer_id, entry_type, amount, note)
  values (v_shop, v_customer.id, 'payment', round(p_amount, 2), coalesce(nullif(btrim(p_note), ''), 'Credit payment received'));

  return v_customer;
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
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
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
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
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

-- 6. Restore product_batches, apply discount/tax ratio, and enforce subscription on returns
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
  v_ratio numeric := 1;
  v_line_refund numeric;
  v_total_refund numeric := 0;
  v_remaining_items numeric := 0;
  v_restore_left numeric;
  v_batch record;
  v_add numeric;
  v_credit_reduction numeric := 0;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Select at least one item to return';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_shop::text));

  select * into v_sale
  from public.sales
  where id = p_sale_id and shop_id = v_shop
  for update;

  if v_sale.id is null then raise exception 'Sale was not found'; end if;

  if v_sale.subtotal > 0 then
    v_ratio := greatest(0, v_sale.total / v_sale.subtotal);
  end if;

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

    v_line_refund := round(v_sale_item.unit_price * v_qty * v_ratio, 2);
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

    v_line_refund := round(v_sale_item.unit_price * v_qty * v_ratio, 2);

    insert into public.sale_return_items (return_id, sale_item_id, product_id, product_name, quantity, line_refund)
    values (v_return.id, v_sale_item.id, v_sale_item.product_id, v_sale_item.product_name, v_qty, v_line_refund);

    if v_sale_item.product_id is not null then
      update public.products
      set stock_quantity = stock_quantity + v_qty
      where id = v_sale_item.product_id and shop_id = v_shop;

      -- Restore remaining_quantity to batches (reverse of FEFO order) so batch totals stay accurate
      v_restore_left := v_qty;
      for v_batch in
        select id, quantity, remaining_quantity
        from public.product_batches
        where shop_id = v_shop
          and product_id = v_sale_item.product_id
          and remaining_quantity < quantity
        order by expiry_date desc nulls first, received_at desc
        for update
      loop
        exit when v_restore_left <= 0;
        v_add := least(v_batch.quantity - v_batch.remaining_quantity, v_restore_left);
        update public.product_batches
        set remaining_quantity = remaining_quantity + v_add
        where id = v_batch.id;
        v_restore_left := v_restore_left - v_add;
      end loop;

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

  if p_refund_method = 'Credit Adjustment' and v_sale.customer_id is not null and v_total_refund > 0 then
    v_credit_reduction := least(v_total_refund, greatest(0, v_sale.credit_amount));
    perform set_config('framex.internal_rpc', '1', true);
    update public.customers
    set balance = round(balance - v_total_refund, 2)
    where id = v_sale.customer_id and shop_id = v_shop;

    insert into public.customer_ledger (shop_id, customer_id, sale_id, entry_type, amount, note)
    values (v_shop, v_sale.customer_id, v_sale.id, 'return_credit', round(v_total_refund, 2), 'Return credit on #' || v_sale.receipt_number);
  end if;

  update public.sales
  set
    returned_amount = round(returned_amount + v_total_refund, 2),
    credit_amount = round(greatest(0, credit_amount - v_credit_reduction), 2),
    status = case when v_remaining_items <= 0 then 'returned' else 'partial_return' end
  where id = v_sale.id;

  return v_return;
end;
$$;

-- 7. Skip expiry insert trigger when edit_sale is re-writing untouched/reduced lines (added lines checked directly)
create or replace function public.prevent_expired_product_sale()
returns trigger language plpgsql security definer set search_path=public as $$
declare p public.products;
begin
  if coalesce(current_setting('framex.editing_sale', true), '') = '1' then
    return new;
  end if;
  if new.product_id is null then
    return new;
  end if;
  select * into p from public.products where id = new.product_id;
  if p.expiry_date is not null and p.expiry_date < current_date then
    raise exception 'Product % is expired and cannot be sold', p.name;
  end if;
  return new;
end;
$$;

-- 8. Update complete_sale & edit_sale with cash tender fields + offline receipt/timestamp preservation
drop function if exists public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric, text, text);
drop function if exists public.edit_sale(uuid, jsonb, text, numeric, numeric, uuid, numeric, text, text);

create or replace function public.complete_sale(
  p_items jsonb,
  p_payment_method text default 'Cash',
  p_discount numeric default 0,
  p_tax numeric default 0,
  p_customer_id uuid default null,
  p_credit_amount numeric default 0,
  p_customer_name text default null,
  p_customer_phone text default null,
  p_cash_given numeric default null,
  p_change_due numeric default null,
  p_receipt_number text default null,
  p_created_at timestamptz default null
) returns public.sales
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_sale public.sales;
  v_customer public.customers;
  v_customer_name text;
  v_customer_phone text;
  v_item jsonb;
  v_product public.products;
  v_qty numeric;
  v_unit_price numeric;
  v_subtotal numeric := 0;
  v_profit numeric := 0;
  v_count numeric := 0;
  v_total numeric := 0;
  v_credit numeric := coalesce(p_credit_amount, 0);
  v_seq int;
  v_receipt text;
  v_candidate_receipt text := nullif(btrim(p_receipt_number), '');
  v_created_at timestamptz := least(coalesce(p_created_at, now()), now());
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
  if p_cash_given is not null and p_cash_given < 0 then
    raise exception 'Cash given cannot be negative';
  end if;
  if p_change_due is not null and p_change_due < 0 then
    raise exception 'Change due cannot be negative';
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

  v_customer_name := coalesce(nullif(btrim(p_customer_name), ''), v_customer.name);
  v_customer_phone := coalesce(nullif(btrim(p_customer_phone), ''), v_customer.phone);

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

    v_unit_price := round(coalesce(nullif(v_item->>'unit_price', '')::numeric, v_product.sale_price), 2);
    if v_unit_price < 0 then
      raise exception 'Unit price cannot be negative for %', v_product.name;
    end if;

    v_subtotal := v_subtotal + round(v_unit_price * v_qty, 2);
    v_profit := v_profit + round((v_unit_price - v_product.purchase_price) * v_qty, 2);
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

  if v_candidate_receipt is not null
     and v_candidate_receipt ~ '^FX-\d{1,10}$'
     and not exists (select 1 from public.sales where shop_id = v_shop and receipt_number = v_candidate_receipt) then
    v_receipt := v_candidate_receipt;
  else
    select coalesce(max(nullif(regexp_replace(receipt_number, '\D', '', 'g'), '')::bigint), 0) + 1
      into v_seq
    from public.sales
    where shop_id = v_shop;
    v_receipt := 'FX-' || lpad(v_seq::text, 6, '0');
  end if;

  insert into public.sales (
    shop_id, receipt_number, subtotal, discount, tax, total, payment_method,
    profit, item_count, customer_id, customer_name, customer_phone,
    credit_amount, paid_amount, cash_given, change_due, created_at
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
    v_customer_name,
    v_customer_phone,
    round(v_credit, 2),
    round(v_total - v_credit, 2),
    p_cash_given,
    p_change_due,
    v_created_at
  ) returning * into v_sale;

  for v_item in
    select value from jsonb_array_elements(p_items) order by value->>'product_id'
  loop
    v_qty := (v_item->>'quantity')::numeric;

    select * into v_product
    from public.products
    where id = (v_item->>'product_id')::uuid and shop_id = v_shop
    for update;

    v_unit_price := round(coalesce(nullif(v_item->>'unit_price', '')::numeric, v_product.sale_price), 2);

    insert into public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total
    ) values (
      v_sale.id,
      v_product.id,
      v_product.name,
      v_qty,
      v_unit_price,
      v_product.purchase_price,
      round(v_unit_price * v_qty, 2)
    );

    update public.products
    set stock_quantity = stock_quantity - v_qty
    where id = v_product.id;

    perform public.deduct_product_batches_fefo(v_shop, v_product.id, v_qty);

    insert into public.stock_movements (shop_id, product_id, quantity, reason, reference_id)
    values (v_shop, v_product.id, -v_qty, 'sale', v_sale.id);
  end loop;

  if v_credit > 0 then
    perform set_config('framex.internal_rpc', '1', true);
    update public.customers
    set balance = round(balance + v_credit, 2)
    where id = p_customer_id;

    insert into public.customer_ledger (shop_id, customer_id, sale_id, entry_type, amount, note)
    values (v_shop, p_customer_id, v_sale.id, 'credit_sale', round(v_credit, 2), 'Credit bill #' || v_receipt);
  end if;

  return v_sale;
end;
$$;

create or replace function public.edit_sale(
  p_sale_id uuid,
  p_items jsonb,
  p_payment_method text default null,
  p_discount numeric default 0,
  p_tax numeric default 0,
  p_customer_id uuid default null,
  p_credit_amount numeric default null,
  p_customer_name text default null,
  p_customer_phone text default null,
  p_cash_given numeric default null,
  p_change_due numeric default null
) returns public.sales
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid := public.my_shop_id();
  v_sale public.sales;
  v_customer public.customers;
  v_customer_name text;
  v_customer_phone text;
  v_old_customer_id uuid;
  v_old_credit numeric := 0;
  v_item jsonb;
  v_product public.products;
  v_qty numeric;
  v_unit_price numeric;
  v_subtotal numeric := 0;
  v_profit numeric := 0;
  v_count numeric := 0;
  v_total numeric := 0;
  v_credit numeric := coalesce(p_credit_amount, 0);
  v_method text;
  v_delta numeric;
  v_prod_rec record;
  v_line_rec record;
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Items list is invalid';
  end if;
  if coalesce(p_discount, 0) < 0 or coalesce(p_tax, 0) < 0 then
    raise exception 'Discount and tax cannot be negative';
  end if;
  if p_cash_given is not null and p_cash_given < 0 then
    raise exception 'Cash given cannot be negative';
  end if;
  if p_change_due is not null and p_change_due < 0 then
    raise exception 'Change due cannot be negative';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_shop::text));

  select * into v_sale
  from public.sales
  where id = p_sale_id and shop_id = v_shop
  for update;

  if v_sale.id is null then raise exception 'Receipt was not found'; end if;
  if coalesce(v_sale.returned_amount, 0) > 0 then
    raise exception 'Cannot edit a receipt that already has recorded returns. Process another return instead.';
  end if;

  v_method := coalesce(nullif(btrim(p_payment_method), ''), v_sale.payment_method);
  v_old_customer_id := v_sale.customer_id;
  v_old_credit := coalesce(v_sale.credit_amount, 0);

  if p_customer_id is not null then
    select * into v_customer
    from public.customers
    where id = p_customer_id and shop_id = v_shop
    for update;
    if v_customer.id is null then raise exception 'Selected customer was not found'; end if;
  end if;

  v_customer_name := coalesce(nullif(btrim(p_customer_name), ''), v_customer.name);
  v_customer_phone := coalesce(nullif(btrim(p_customer_phone), ''), v_customer.phone);

  create temporary table if not exists _edit_old_items (
    product_id uuid,
    quantity numeric
  ) on commit drop;
  truncate _edit_old_items;

  insert into _edit_old_items (product_id, quantity)
  select product_id, sum(quantity)
  from public.sale_items
  where sale_id = v_sale.id and product_id is not null
  group by product_id;

  create temporary table if not exists _edit_new_items (
    product_id uuid,
    quantity numeric,
    raw_unit_price numeric
  ) on commit drop;
  truncate _edit_new_items;

  for v_item in
    select value from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Each item quantity must be greater than zero';
    end if;
    insert into _edit_new_items (product_id, quantity, raw_unit_price)
    values (
      (v_item->>'product_id')::uuid,
      v_qty,
      nullif(v_item->>'unit_price', '')::numeric
    );
  end loop;

  for v_prod_rec in
    select
      coalesce(n.product_id, o.product_id) as product_id,
      coalesce(o.qty, 0) as old_qty,
      coalesce(n.qty, 0) as new_qty
    from (select product_id, sum(quantity) as qty from _edit_old_items group by product_id) o
    full outer join (select product_id, sum(quantity) as qty from _edit_new_items group by product_id) n
      on n.product_id = o.product_id
    order by coalesce(n.product_id, o.product_id)::text
  loop
    select * into v_product
    from public.products
    where id = v_prod_rec.product_id and shop_id = v_shop
    for update;

    if v_product.id is null then
      raise exception 'A product in the edited bill was not found';
    end if;

    v_delta := v_prod_rec.new_qty - v_prod_rec.old_qty;
    if v_delta > 0 then
      if v_product.expiry_date is not null and v_product.expiry_date < current_date then
        raise exception 'Product % is expired and cannot be added', v_product.name;
      end if;
      if v_product.stock_quantity < v_delta then
        raise exception 'Insufficient stock for %', v_product.name;
      end if;
    end if;
  end loop;

  for v_line_rec in
    select n.quantity, n.raw_unit_price, p.name, p.sale_price, p.purchase_price
    from _edit_new_items n
    join public.products p on p.id = n.product_id and p.shop_id = v_shop
  loop
    v_unit_price := round(coalesce(v_line_rec.raw_unit_price, v_line_rec.sale_price), 2);
    if v_unit_price < 0 then
      raise exception 'Unit price cannot be negative for %', v_line_rec.name;
    end if;
    v_subtotal := v_subtotal + round(v_unit_price * v_line_rec.quantity, 2);
    v_profit := v_profit + round((v_unit_price - v_line_rec.purchase_price) * v_line_rec.quantity, 2);
    v_count := v_count + v_line_rec.quantity;
  end loop;

  if jsonb_array_length(p_items) = 0 then
    v_total := 0;
    v_profit := 0;
    v_credit := 0;
  else
    v_total := round(v_subtotal - coalesce(p_discount, 0) + coalesce(p_tax, 0), 2);
    if v_total < 0 then
      raise exception 'Bill total cannot be negative';
    end if;
    if v_method = 'Credit' and p_credit_amount is null then
      v_credit := v_total;
    end if;
    if v_credit < 0 or v_credit > v_total then
      raise exception 'Credit amount must be between 0 and bill total';
    end if;
    if v_credit > 0 and p_customer_id is null then
      raise exception 'Select a customer for credit sales';
    end if;
  end if;

  perform set_config('framex.internal_rpc', '1', true);

  if v_old_customer_id is not null and v_old_credit > 0 then
    update public.customers
    set balance = round(greatest(0, balance - v_old_credit), 2)
    where id = v_old_customer_id and shop_id = v_shop;
  end if;

  if v_credit > 0 and p_customer_id is not null then
    if v_customer.credit_limit > 0 and (v_customer.balance + v_credit) > v_customer.credit_limit then
      raise exception 'Customer credit limit exceeded for %', v_customer.name;
    end if;
    update public.customers
    set balance = round(balance + v_credit, 2)
    where id = p_customer_id;
  end if;

  if v_old_customer_id is distinct from p_customer_id or v_old_credit <> v_credit then
    delete from public.customer_ledger
    where shop_id = v_shop and sale_id = v_sale.id and entry_type = 'credit_sale';

    if v_credit > 0 and p_customer_id is not null then
      insert into public.customer_ledger (shop_id, customer_id, sale_id, entry_type, amount, note)
      values (v_shop, p_customer_id, v_sale.id, 'credit_sale', round(v_credit, 2), 'Credit bill #' || v_sale.receipt_number);
    end if;
  end if;

  for v_prod_rec in
    select
      coalesce(n.product_id, o.product_id) as product_id,
      coalesce(o.qty, 0) as old_qty,
      coalesce(n.qty, 0) as new_qty
    from (select product_id, sum(quantity) as qty from _edit_old_items group by product_id) o
    full outer join (select product_id, sum(quantity) as qty from _edit_new_items group by product_id) n
      on n.product_id = o.product_id
    order by coalesce(n.product_id, o.product_id)::text
  loop
    v_delta := v_prod_rec.new_qty - v_prod_rec.old_qty;
    if v_delta < 0 then
      update public.products
      set stock_quantity = stock_quantity + (-v_delta)
      where id = v_prod_rec.product_id and shop_id = v_shop;

      insert into public.stock_movements (shop_id, product_id, quantity, reason, note, reference_id)
      values (v_shop, v_prod_rec.product_id, -v_delta, 'return', 'Returned by editing #' || v_sale.receipt_number, v_sale.id);
    elsif v_delta > 0 then
      update public.products
      set stock_quantity = stock_quantity - v_delta
      where id = v_prod_rec.product_id and shop_id = v_shop;

      perform public.deduct_product_batches_fefo(v_shop, v_prod_rec.product_id, v_delta);

      insert into public.stock_movements (shop_id, product_id, quantity, reason, note, reference_id)
      values (v_shop, v_prod_rec.product_id, -v_delta, 'sale', 'Added by editing #' || v_sale.receipt_number, v_sale.id);
    end if;
  end loop;

  perform set_config('framex.editing_sale', '1', true);
  delete from public.sale_items where sale_id = v_sale.id;

  for v_line_rec in
    select n.quantity, n.raw_unit_price, p.id as product_id, p.name, p.sale_price, p.purchase_price
    from _edit_new_items n
    join public.products p on p.id = n.product_id and p.shop_id = v_shop
    order by p.id::text
  loop
    v_unit_price := round(coalesce(v_line_rec.raw_unit_price, v_line_rec.sale_price), 2);
    insert into public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total
    ) values (
      v_sale.id,
      v_line_rec.product_id,
      v_line_rec.name,
      v_line_rec.quantity,
      v_unit_price,
      v_line_rec.purchase_price,
      round(v_unit_price * v_line_rec.quantity, 2)
    );
  end loop;

  update public.sales
  set
    subtotal = v_subtotal,
    discount = case when jsonb_array_length(p_items) = 0 then 0 else coalesce(p_discount, 0) end,
    tax = case when jsonb_array_length(p_items) = 0 then 0 else coalesce(p_tax, 0) end,
    total = v_total,
    payment_method = v_method,
    profit = case when jsonb_array_length(p_items) = 0 then 0 else round(v_profit - coalesce(p_discount, 0), 2) end,
    item_count = v_count,
    customer_id = p_customer_id,
    customer_name = v_customer_name,
    customer_phone = v_customer_phone,
    credit_amount = round(v_credit, 2),
    paid_amount = round(v_total - v_credit, 2),
    cash_given = case when jsonb_array_length(p_items) = 0 then null else p_cash_given end,
    change_due = case when jsonb_array_length(p_items) = 0 then null else p_change_due end,
    status = case when jsonb_array_length(p_items) = 0 then 'returned' else 'completed' end
  where id = v_sale.id
  returning * into v_sale;

  return v_sale;
end;
$$;

grant execute on function public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric, text, text, numeric, numeric, text, timestamptz) to authenticated;
grant execute on function public.edit_sale(uuid, jsonb, text, numeric, numeric, uuid, numeric, text, text, numeric, numeric) to authenticated;
