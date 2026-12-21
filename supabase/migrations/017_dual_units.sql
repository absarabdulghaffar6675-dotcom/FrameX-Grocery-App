-- Dual-unit support (Primary + Secondary Unit + Conversion Rate + Optional Secondary Sale Price) (017)

-- 1. Add secondary unit fields on products
alter table public.products
  add column if not exists secondary_unit text,
  add column if not exists unit_conversion numeric(12,4) not null default 1 check (unit_conversion > 0),
  add column if not exists secondary_sale_price numeric(12,2) check (secondary_sale_price is null or secondary_sale_price >= 0),
  add column if not exists secondary_wholesale_price numeric(12,2) check (secondary_wholesale_price is null or secondary_wholesale_price >= 0);

-- 2. Increase stock/quantity scale to 6 decimal places for exact 1/12, 1/24, 1/72, 1/96 carton fractions
alter table public.products
  alter column stock_quantity type numeric(16,6),
  alter column minimum_stock type numeric(16,6);

alter table public.sale_items
  alter column quantity type numeric(16,6),
  add column if not exists display_qty numeric(14,3),
  add column if not exists display_unit text,
  add column if not exists display_unit_price numeric(12,2);

alter table public.sale_return_items
  alter column quantity type numeric(16,6);

alter table public.stock_movements
  alter column quantity type numeric(16,6);

alter table public.product_batches
  alter column quantity type numeric(16,6),
  alter column remaining_quantity type numeric(16,6);

-- 3. Update complete_sale to save display unit details and support discrete secondary unit tolerance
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
  v_display_qty numeric;
  v_display_unit text;
  v_display_unit_price numeric;
  v_line_total numeric;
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
    if v_product.stock_quantity + 0.0001 < v_qty then
      raise exception 'Insufficient stock for %', v_product.name;
    end if;

    v_unit_price := round(coalesce(nullif(v_item->>'unit_price', '')::numeric, v_product.sale_price), 2);
    if v_unit_price < 0 then
      raise exception 'Unit price cannot be negative for %', v_product.name;
    end if;

    v_display_qty := nullif(v_item->>'display_qty', '')::numeric;
    v_display_unit_price := nullif(v_item->>'display_unit_price', '')::numeric;
    if v_display_qty is not null and v_display_qty > 0 and v_display_unit_price is not null and v_display_unit_price >= 0 then
      v_line_total := round(v_display_qty * v_display_unit_price, 2);
    else
      v_line_total := round(v_unit_price * v_qty, 2);
    end if;

    v_subtotal := v_subtotal + v_line_total;
    v_profit := v_profit + round(v_line_total - (v_product.purchase_price * v_qty), 2);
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
    v_display_qty := nullif(v_item->>'display_qty', '')::numeric;
    v_display_unit := nullif(btrim(v_item->>'display_unit'), '');
    v_display_unit_price := nullif(v_item->>'display_unit_price', '')::numeric;

    if v_display_qty is not null and v_display_qty > 0 and v_display_unit_price is not null and v_display_unit_price >= 0 then
      v_line_total := round(v_display_qty * v_display_unit_price, 2);
    else
      v_line_total := round(v_unit_price * v_qty, 2);
    end if;

    insert into public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total,
      display_qty, display_unit, display_unit_price
    ) values (
      v_sale.id,
      v_product.id,
      v_product.name,
      v_qty,
      v_unit_price,
      v_product.purchase_price,
      v_line_total,
      v_display_qty,
      v_display_unit,
      v_display_unit_price
    );

    update public.products
    set stock_quantity = case
      when stock_quantity - v_qty < 0.0001 then 0
      else stock_quantity - v_qty
    end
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

-- 4. Update edit_sale with display unit fields and discrete unit tolerance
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
  v_line_total numeric;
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
    raw_unit_price numeric,
    display_qty numeric,
    display_unit text,
    display_unit_price numeric
  ) on commit drop;
  truncate _edit_new_items;

  for v_item in
    select value from jsonb_array_elements(p_items)
  loop
    v_qty := (v_item->>'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Each item quantity must be greater than zero';
    end if;
    insert into _edit_new_items (product_id, quantity, raw_unit_price, display_qty, display_unit, display_unit_price)
    values (
      (v_item->>'product_id')::uuid,
      v_qty,
      nullif(v_item->>'unit_price', '')::numeric,
      nullif(v_item->>'display_qty', '')::numeric,
      nullif(btrim(v_item->>'display_unit'), ''),
      nullif(v_item->>'display_unit_price', '')::numeric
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
      if v_product.stock_quantity + 0.0001 < v_delta then
        raise exception 'Insufficient stock for %', v_product.name;
      end if;
    end if;
  end loop;

  for v_line_rec in
    select n.quantity, n.raw_unit_price, n.display_qty, n.display_unit_price, p.name, p.sale_price, p.purchase_price
    from _edit_new_items n
    join public.products p on p.id = n.product_id and p.shop_id = v_shop
  loop
    v_unit_price := round(coalesce(v_line_rec.raw_unit_price, v_line_rec.sale_price), 2);
    if v_unit_price < 0 then
      raise exception 'Unit price cannot be negative for %', v_line_rec.name;
    end if;
    if v_line_rec.display_qty is not null and v_line_rec.display_qty > 0
       and v_line_rec.display_unit_price is not null and v_line_rec.display_unit_price >= 0 then
      v_line_total := round(v_line_rec.display_qty * v_line_rec.display_unit_price, 2);
    else
      v_line_total := round(v_unit_price * v_line_rec.quantity, 2);
    end if;
    v_subtotal := v_subtotal + v_line_total;
    v_profit := v_profit + round(v_line_total - (v_line_rec.purchase_price * v_line_rec.quantity), 2);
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
      set stock_quantity = case
        when stock_quantity - v_delta < 0.0001 then 0
        else stock_quantity - v_delta
      end
      where id = v_prod_rec.product_id and shop_id = v_shop;

      perform public.deduct_product_batches_fefo(v_shop, v_prod_rec.product_id, v_delta);

      insert into public.stock_movements (shop_id, product_id, quantity, reason, note, reference_id)
      values (v_shop, v_prod_rec.product_id, -v_delta, 'sale', 'Added by editing #' || v_sale.receipt_number, v_sale.id);
    end if;
  end loop;

  perform set_config('framex.editing_sale', '1', true);
  delete from public.sale_items where sale_id = v_sale.id;

  for v_line_rec in
    select n.quantity, n.raw_unit_price, n.display_qty, n.display_unit, n.display_unit_price,
           p.id as product_id, p.name, p.sale_price, p.purchase_price
    from _edit_new_items n
    join public.products p on p.id = n.product_id and p.shop_id = v_shop
    order by p.id::text
  loop
    v_unit_price := round(coalesce(v_line_rec.raw_unit_price, v_line_rec.sale_price), 2);
    if v_line_rec.display_qty is not null and v_line_rec.display_qty > 0
       and v_line_rec.display_unit_price is not null and v_line_rec.display_unit_price >= 0 then
      v_line_total := round(v_line_rec.display_qty * v_line_rec.display_unit_price, 2);
    else
      v_line_total := round(v_unit_price * v_line_rec.quantity, 2);
    end if;
    insert into public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total,
      display_qty, display_unit, display_unit_price
    ) values (
      v_sale.id,
      v_line_rec.product_id,
      v_line_rec.name,
      v_line_rec.quantity,
      v_unit_price,
      v_line_rec.purchase_price,
      v_line_total,
      v_line_rec.display_qty,
      v_line_rec.display_unit,
      v_line_rec.display_unit_price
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
