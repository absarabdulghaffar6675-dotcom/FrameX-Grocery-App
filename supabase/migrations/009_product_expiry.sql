-- Product-level expiry for the simplified shop workflow.
alter table public.products add column if not exists expiry_date date;
create index if not exists products_shop_expiry_idx on public.products (shop_id, expiry_date);

-- Do not allow expired product to be sold even when it has no batch record.
create or replace function public.prevent_expired_product_sale()
returns trigger language plpgsql security definer set search_path=public as $$
declare p public.products;
begin
  select * into p from public.products where id = new.product_id;
  if p.expiry_date is not null and p.expiry_date < current_date then
    raise exception 'Product % is expired and cannot be sold', p.name;
  end if;
  return new;
end;
$$;
drop trigger if exists prevent_expired_product_sale on public.sale_items;
create trigger prevent_expired_product_sale before insert on public.sale_items
for each row execute function public.prevent_expired_product_sale();
