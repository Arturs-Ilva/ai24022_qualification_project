create table public.companies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  number text not null,
  customer text not null,
  amount numeric(12,2) not null check (amount > 0),
  due_date date not null,
  status text not null default 'unpaid' check (status in ('unpaid','partial','paid')),
  created_at timestamptz not null default now()
);

create index invoices_company_idx on public.invoices(company_id);
create index invoices_owner_idx on public.invoices(owner_id);

alter table public.companies enable row level security;
alter table public.invoices enable row level security;

create policy "Own companies" on public.companies
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "Read own invoices" on public.invoices
  for select to authenticated using (
    owner_id = auth.uid() and exists (
      select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
    )
  );
create policy "Insert own invoices" on public.invoices
  for insert to authenticated with check (
    owner_id = auth.uid() and exists (
      select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
    )
  );
create policy "Update own invoices" on public.invoices
  for update to authenticated using (
    owner_id = auth.uid() and exists (
      select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
    )
  ) with check (
    owner_id = auth.uid() and exists (
      select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
    )
  );
create policy "Delete own invoices" on public.invoices
  for delete to authenticated using (
    owner_id = auth.uid() and exists (
      select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid()
    )
  );
