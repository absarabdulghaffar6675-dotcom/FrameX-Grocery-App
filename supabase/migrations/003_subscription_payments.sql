create type public.payment_request_state as enum ('pending','approved','rejected');
create table public.subscription_payment_requests (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('Easypaisa','JazzCash','Bank Transfer','Other')),
  reference_number text not null,
  proof_path text,
  status public.payment_request_state not null default 'pending',
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  rejection_reason text
);
alter table public.subscription_payment_requests enable row level security;
create policy "owner reads own payment requests" on public.subscription_payment_requests for select using (shop_id=public.my_shop_id());
create policy "owner creates own payment request" on public.subscription_payment_requests for insert with check (shop_id=public.my_shop_id() and status='pending');

insert into storage.buckets (id, name, public) values ('payment-proofs','payment-proofs',false) on conflict (id) do nothing;
create policy "owner uploads own payment proof" on storage.objects for insert to authenticated with check (bucket_id='payment-proofs' and (storage.foldername(name))[1]=public.my_shop_id()::text);
create policy "owner reads own payment proof" on storage.objects for select to authenticated using (bucket_id='payment-proofs' and (storage.foldername(name))[1]=public.my_shop_id()::text);
