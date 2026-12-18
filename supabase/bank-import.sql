create table if not exists public.bank_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  payment_date date not null,
  payer text not null default '',
  purpose text not null default '',
  amount numeric(12,2) not null check (amount > 0),
  reference text not null default '',
  fingerprint text not null,
  invoice_id uuid references public.invoices(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(company_id, fingerprint)
);

create index if not exists bank_payments_invoice_idx on public.bank_payments(invoice_id);
alter table public.bank_payments enable row level security;
create policy "Own bank payments" on public.bank_payments
  for all to authenticated
  using (owner_id = auth.uid() and exists (
    select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
  ))
  with check (owner_id = auth.uid() and exists (
    select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
  ));
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.bank_payments to authenticated;
grant select, insert, update, delete on public.companies, public.invoices to authenticated;
