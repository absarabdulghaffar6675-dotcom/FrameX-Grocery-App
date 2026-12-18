-- Support category -> subcategory hierarchy and optional product brands (014)

alter table public.categories
  add column if not exists parent_id uuid references public.categories(id) on delete set null;

alter table public.categories
  drop constraint if exists categories_shop_id_name_key;

create unique index if not exists categories_shop_parent_name_uniq
  on public.categories (
    shop_id,
    coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(btrim(name))
  );

create index if not exists categories_parent_id_idx
  on public.categories (shop_id, parent_id);

alter table public.products
  add column if not exists brand text;

create index if not exists products_shop_brand_idx
  on public.products (shop_id, lower(brand))
  where brand is not null and length(btrim(brand)) > 0;
