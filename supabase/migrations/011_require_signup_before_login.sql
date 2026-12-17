-- Require shop registration (/signup) before a brand-new Google OAuth user can sign in (011)

alter table public.shops
  add column if not exists is_setup_complete boolean not null default true;

create or replace function public.handle_new_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_has_shop_name boolean := nullif(btrim(new.raw_user_meta_data ->> 'shop_name'), '') is not null;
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

  insert into public.shops (owner_id, name, address, phone, is_setup_complete)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'shop_name'), ''), 'My Shop'),
    new.raw_user_meta_data ->> 'address',
    new.raw_user_meta_data ->> 'phone',
    v_has_shop_name
  )
  on conflict (owner_id) do nothing;

  return new;
end;
$$;

-- Removes an unfinished OAuth user created accidentally from /login when they had no account yet.
create or replace function public.cleanup_incomplete_google_user()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if public.is_platform_admin() then return; end if;
  if exists (select 1 from public.shops where owner_id = v_uid and is_setup_complete = true) then
    return;
  end if;

  delete from public.shops where owner_id = v_uid and is_setup_complete = false;
  delete from public.profiles where id = v_uid and is_platform_admin = false;
  begin
    delete from auth.users where id = v_uid;
  exception when others then
    null;
  end;
end;
$$;

grant execute on function public.cleanup_incomplete_google_user() to authenticated;
