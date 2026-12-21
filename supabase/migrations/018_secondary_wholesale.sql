-- Secondary wholesale rate (per secondary unit, optional) (018)
alter table public.products
  add column if not exists secondary_wholesale_price numeric(12,2)
  check (secondary_wholesale_price is null or secondary_wholesale_price >= 0);
