-- Record formal sale_returns & sale_return_items when edit_sale removes or reduces items (019)
-- So Dashboard Returns, Reports Returns, and Receipts all reflect items returned via bill editing.

create or replace function public.edit_sale(
  p_sale_id uuid,
  p_items jsonb,
  p_payment_method text default 'Cash',
  p_discount numeric default 0,
  p_tax numeric default 0,
  p_customer_id uuid default null,
  p_credit_amount numeric default 0,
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
  v_old_sale public.sales;
  v_customer public.customers;
  v_customer_name text;
  v_customer_phone text;
  v_old_customer_id uuid;
  v_old_credit numeric := 0;
  v_old_ratio numeric := 1;
  v_item jsonb;
  v_product public.products;
  v_qty numeric;
  v_unit_price numeric;
  v_line_total numeric;
  v_kept_subtotal numeric := 0;
  v_kept_profit numeric := 0;
  v_kept_count numeric := 0;
  v_kept_total numeric := 0;
  v_credit numeric := coalesce(p_credit_amount, 0);
  v_method text;
  v_delta numeric;
  v_ret_qty numeric;
  v_ret_display_qty numeric;
  v_ret_gross numeric;
  v_ret_refund numeric;
  v_ret_profit numeric;
  v_total_return_gross numeric := 0;
  v_total_return_refund numeric := 0;
  v_total_return_profit numeric := 0;
  v_total_return_qty numeric := 0;
  v_return public.sale_returns;
  v_inserted_item public.sale_items;
  v_restore_left numeric;
  v_add numeric;
  v_batch record;
  v_prod_rec record;
  v_line_rec record;
  v_ret_rec record;
  v_final_subtotal numeric;
  v_final_total numeric;
  v_final_profit numeric;
  v_final_count numeric;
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
  v_old_sale := v_sale;
  if coalesce(v_old_sale.subtotal, 0) > 0 then
    v_old_ratio := greatest(0, coalesce(v_old_sale.total, 0) / v_old_sale.subtotal);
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
    product_name text,
    quantity numeric,
    unit_price numeric,
    purchase_price numeric,
    line_total numeric,
    display_qty numeric,
    display_unit text,
    display_unit_price numeric
  ) on commit drop;
  truncate _edit_old_items;

  insert into _edit_old_items (
    product_id, product_name, quantity, unit_price, purchase_price, line_total,
    display_qty, display_unit, display_unit_price
  )
  select
    product_id,
    max(product_name),
    sum(quantity),
    case when sum(quantity) > 0 then round(sum(line_total) / sum(quantity), 2) else max(unit_price) end,
    case when sum(quantity) > 0 then sum(purchase_price * quantity) / sum(quantity) else max(purchase_price) end,
    sum(line_total),
    sum(display_qty),
    max(display_unit),
    max(display_unit_price)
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
      coalesce(o.quantity, 0) as old_qty,
      coalesce(n.qty, 0) as new_qty
    from _edit_old_items o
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
    if v_delta > 0.0001 then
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
    v_kept_subtotal := v_kept_subtotal + v_line_total;
    v_kept_profit := v_kept_profit + round(v_line_total - (v_line_rec.purchase_price * v_line_rec.quantity), 2);
    v_kept_count := v_kept_count + v_line_rec.quantity;
  end loop;

  if jsonb_array_length(p_items) = 0 then
    v_kept_total := 0;
    v_kept_profit := 0;
    v_credit := 0;
  else
    v_kept_total := round(v_kept_subtotal - coalesce(p_discount, 0) + coalesce(p_tax, 0), 2);
    if v_kept_total < 0 then
      raise exception 'Bill total cannot be negative';
    end if;
    if v_method = 'Credit' and p_credit_amount is null then
      v_credit := v_kept_total;
    end if;
    if v_credit < 0 or v_credit > v_kept_total then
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

  -- Compute returned portions for any removed or reduced lines
  create temporary table if not exists _edit_returned_items (
    product_id uuid,
    product_name text,
    quantity numeric,
    unit_price numeric,
    purchase_price numeric,
    line_total numeric,
    line_refund numeric,
    display_qty numeric,
    display_unit text,
    display_unit_price numeric
  ) on commit drop;
  truncate _edit_returned_items;

  for v_ret_rec in
    select
      o.product_id,
      o.product_name,
      o.quantity as old_qty,
      coalesce(n.qty, 0) as new_qty,
      o.unit_price,
      o.purchase_price,
      o.line_total as old_line_total,
      o.display_qty as old_display_qty,
      o.display_unit,
      o.display_unit_price
    from _edit_old_items o
    left join (select product_id, sum(quantity) as qty from _edit_new_items group by product_id) n
      on n.product_id = o.product_id
    where o.quantity - coalesce(n.qty, 0) > 0.0001
    order by o.product_id::text
  loop
    v_ret_qty := round(v_ret_rec.old_qty - v_ret_rec.new_qty, 6);
    v_ret_display_qty := case
      when v_ret_rec.old_display_qty is not null and v_ret_rec.old_qty > 0
      then round(v_ret_qty * (v_ret_rec.old_display_qty / v_ret_rec.old_qty), 3)
      else null
    end;
    v_ret_gross := case
      when v_ret_rec.old_line_total > 0 and v_ret_rec.old_qty > 0
      then round(v_ret_rec.old_line_total * (v_ret_qty / v_ret_rec.old_qty), 2)
      else round(v_ret_rec.unit_price * v_ret_qty, 2)
    end;
    v_ret_refund := round(v_ret_gross * v_old_ratio, 2);
    v_ret_profit := round((v_ret_rec.unit_price - v_ret_rec.purchase_price) * v_ret_qty, 2);

    insert into _edit_returned_items (
      product_id, product_name, quantity, unit_price, purchase_price, line_total,
      line_refund, display_qty, display_unit, display_unit_price
    ) values (
      v_ret_rec.product_id,
      v_ret_rec.product_name,
      v_ret_qty,
      v_ret_rec.unit_price,
      v_ret_rec.purchase_price,
      v_ret_gross,
      v_ret_refund,
      v_ret_display_qty,
      v_ret_rec.display_unit,
      v_ret_rec.display_unit_price
    );

    v_total_return_gross := v_total_return_gross + v_ret_gross;
    v_total_return_refund := v_total_return_refund + v_ret_refund;
    v_total_return_profit := v_total_return_profit + v_ret_profit;
    v_total_return_qty := v_total_return_qty + v_ret_qty;
  end loop;

  -- If every item on the bill was removed, match exact original bill total to avoid rounding drift
  if jsonb_array_length(p_items) = 0 and coalesce(v_old_sale.total, 0) > 0 then
    v_total_return_refund := v_old_sale.total;
  end if;

  if v_total_return_qty > 0 then
    insert into public.sale_returns (shop_id, sale_id, refund_amount, refund_method, reason)
    values (
      v_shop,
      v_sale.id,
      round(v_total_return_refund, 2),
      case when v_old_customer_id is not null and v_old_credit > 0 and v_credit < v_old_credit then 'Credit Adjustment' else v_method end,
      'Returned while editing #' || v_sale.receipt_number
    )
    returning * into v_return;
  end if;

  -- Apply stock movements & batch updates
  for v_prod_rec in
    select
      coalesce(n.product_id, o.product_id) as product_id,
      coalesce(o.quantity, 0) as old_qty,
      coalesce(n.qty, 0) as new_qty
    from _edit_old_items o
    full outer join (select product_id, sum(quantity) as qty from _edit_new_items group by product_id) n
      on n.product_id = o.product_id
    order by coalesce(n.product_id, o.product_id)::text
  loop
    v_delta := v_prod_rec.new_qty - v_prod_rec.old_qty;
    if v_delta < -0.0001 then
      v_ret_qty := round(-v_delta, 6);
      update public.products
      set stock_quantity = stock_quantity + v_ret_qty
      where id = v_prod_rec.product_id and shop_id = v_shop;

      v_restore_left := v_ret_qty;
      for v_batch in
        select id, quantity, remaining_quantity
        from public.product_batches
        where shop_id = v_shop
          and product_id = v_prod_rec.product_id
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
      values (v_shop, v_prod_rec.product_id, v_ret_qty, 'return', 'Returned by editing #' || v_sale.receipt_number, coalesce(v_return.id, v_sale.id));
    elsif v_delta > 0.0001 then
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

  -- Insert active/kept lines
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

  -- Insert returned portions + matching sale_return_items rows so receipts & return reports reflect them
  if v_total_return_qty > 0 and v_return.id is not null then
    for v_ret_rec in
      select * from _edit_returned_items order by product_id::text
    loop
      insert into public.sale_items (
        sale_id, product_id, product_name, quantity, unit_price, purchase_price, line_total,
        display_qty, display_unit, display_unit_price
      ) values (
        v_sale.id,
        v_ret_rec.product_id,
        v_ret_rec.product_name,
        v_ret_rec.quantity,
        v_ret_rec.unit_price,
        v_ret_rec.purchase_price,
        v_ret_rec.line_total,
        v_ret_rec.display_qty,
        v_ret_rec.display_unit,
        v_ret_rec.display_unit_price
      )
      returning * into v_inserted_item;

      insert into public.sale_return_items (return_id, sale_item_id, product_id, product_name, quantity, line_refund)
      values (
        v_return.id,
        v_inserted_item.id,
        v_ret_rec.product_id,
        v_ret_rec.product_name,
        v_ret_rec.quantity,
        v_ret_rec.line_refund
      );
    end loop;
  end if;

  if jsonb_array_length(p_items) = 0 then
    v_final_subtotal := coalesce(v_old_sale.subtotal, 0);
    v_final_total := coalesce(v_old_sale.total, 0);
    v_final_profit := coalesce(v_old_sale.profit, 0);
    v_final_count := coalesce(v_old_sale.item_count, 0);
  else
    v_final_subtotal := round(v_kept_subtotal + v_total_return_gross, 2);
    v_final_total := round(v_kept_total + v_total_return_refund, 2);
    v_final_profit := round((v_kept_profit - coalesce(p_discount, 0)) + v_total_return_profit, 2);
    v_final_count := v_kept_count + v_total_return_qty;
  end if;

  update public.sales
  set
    subtotal = v_final_subtotal,
    discount = case when jsonb_array_length(p_items) = 0 then coalesce(v_old_sale.discount, 0) else coalesce(p_discount, 0) end,
    tax = case when jsonb_array_length(p_items) = 0 then coalesce(v_old_sale.tax, 0) else coalesce(p_tax, 0) end,
    total = v_final_total,
    payment_method = v_method,
    profit = v_final_profit,
    item_count = v_final_count,
    customer_id = p_customer_id,
    customer_name = v_customer_name,
    customer_phone = v_customer_phone,
    credit_amount = round(v_credit, 2),
    paid_amount = round(greatest(0, v_kept_total - v_credit), 2),
    returned_amount = round(v_total_return_refund, 2),
    cash_given = case when jsonb_array_length(p_items) = 0 then null else p_cash_given end,
    change_due = case when jsonb_array_length(p_items) = 0 then null else p_change_due end,
    status = case
      when jsonb_array_length(p_items) = 0 then 'returned'
      when v_total_return_refund > 0 then 'partial_return'
      else 'completed'
    end
  where id = v_sale.id
  returning * into v_sale;

  return v_sale;
end;
$$;
