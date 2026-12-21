-- Security & Integrity Hardening (020)
-- 1. Drop legacy unhardened RPC overloads so only current hardened signatures remain callable.
drop function if exists public.complete_sale(jsonb, text, numeric, numeric);
drop function if exists public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric);
drop function if exists public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric, text, text);
drop function if exists public.edit_sale(uuid, jsonb, text, numeric, numeric, uuid, numeric);
drop function if exists public.edit_sale(uuid, jsonb, text, numeric, numeric, uuid, numeric, text, text);

-- Ensure current RPC signatures stay granted to authenticated
grant execute on function public.complete_sale(jsonb, text, numeric, numeric, uuid, numeric, text, text, numeric, numeric, text, timestamptz) to authenticated;
grant execute on function public.edit_sale(uuid, jsonb, text, numeric, numeric, uuid, numeric, text, text, numeric, numeric) to authenticated;

-- 2. Protect customers balance on direct INSERT (must start at 0) and block DELETE while balance != 0
create or replace function public.protect_customer_insert_and_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(new.balance, 0) <> 0
       and coalesce(current_setting('framex.internal_rpc', true), '') <> '1' then
      raise exception 'New customer balance must start at 0';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if coalesce(old.balance, 0) <> 0
       and coalesce(current_setting('framex.internal_rpc', true), '') <> '1' then
      raise exception 'Settle this customer balance before deleting the account';
    end if;
    return old;
  end if;
  return null;
end;
$$;

drop trigger if exists protect_customer_insert on public.customers;
create trigger protect_customer_insert
before insert on public.customers
for each row execute function public.protect_customer_insert_and_delete();

drop trigger if exists protect_customer_delete on public.customers;
create trigger protect_customer_delete
before delete on public.customers
for each row execute function public.protect_customer_insert_and_delete();

-- 3. Add database CHECK constraints for non-negative fields and tax range
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_non_negative_stock_chk') then
    alter table public.products add constraint products_non_negative_stock_chk check (stock_quantity >= 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_non_negative_min_stock_chk') then
    alter table public.products add constraint products_non_negative_min_stock_chk check (minimum_stock >= 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_non_negative_purchase_chk') then
    alter table public.products add constraint products_non_negative_purchase_chk check (purchase_price >= 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_non_negative_wholesale_chk') then
    alter table public.products add constraint products_non_negative_wholesale_chk check (wholesale_price >= 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shops_tax_rate_range_chk') then
    alter table public.shops add constraint shops_tax_rate_range_chk check (tax_rate >= 0 and tax_rate <= 100) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'customers_non_negative_limit_chk') then
    alter table public.customers add constraint customers_non_negative_limit_chk check (credit_limit >= 0) not valid;
  end if;
end $$;

-- 4. Harden process_sale_return with explicit refund method whitelist and customer check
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
  v_method text := coalesce(nullif(btrim(p_refund_method), ''), 'Cash');
begin
  if v_shop is null then raise exception 'No shop for this account'; end if;
  if not public.shop_subscription_is_active(v_shop) then
    raise exception 'Subscription is not active';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Select at least one item to return';
  end if;
  if v_method not in ('Cash', 'JazzCash', 'Card', 'Credit Adjustment') then
    raise exception 'Invalid refund method';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_shop::text));

  select * into v_sale
  from public.sales
  where id = p_sale_id and shop_id = v_shop
  for update;

  if v_sale.id is null then raise exception 'Sale was not found'; end if;
  if v_method = 'Credit Adjustment' and v_sale.customer_id is null then
    raise exception 'Credit Adjustment requires a customer linked to this bill';
  end if;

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
  values (v_shop, v_sale.id, v_total_refund, v_method, p_reason)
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

  if v_method = 'Credit Adjustment' and v_sale.customer_id is not null and v_total_refund > 0 then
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
