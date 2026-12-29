begin;
create unique index if not exists invoices_company_number_unique on public.invoices(company_id, lower(btrim(number)));
create unique index if not exists companies_single_owner on public.companies(owner_id);
create unique index if not exists invoices_identity_company_owner on public.invoices(id, company_id, owner_id);
alter table public.bank_payments drop constraint if exists bank_payment_invoice_scope;
alter table public.bank_payments add constraint bank_payment_invoice_scope foreign key (invoice_id, company_id, owner_id) references public.invoices(id, company_id, owner_id) on delete set null (invoice_id);

create or replace function public.invoice_number_matches(purpose text, invoice_number text)
returns boolean language sql immutable set search_path = '' as $$
  select exists (
    select 1 from pg_catalog.generate_series(1, pg_catalog.length(purpose)) as p(pos)
    where pg_catalog.length(pg_catalog.btrim(invoice_number)) > 0
      and pg_catalog.substr(pg_catalog.lower(purpose), pos, pg_catalog.length(pg_catalog.btrim(invoice_number))) = pg_catalog.lower(pg_catalog.btrim(invoice_number))
      and (pos = 1 or pg_catalog.substr(pg_catalog.lower(purpose), pos-1, 1) !~ '[a-z0-9]')
      and pg_catalog.substr(pg_catalog.lower(purpose), pos+pg_catalog.length(pg_catalog.btrim(invoice_number)), 1) !~ '[a-z0-9]'
  );
$$;
create or replace function public.reconcile_payments(target_company uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare matched integer;
begin
  perform 1 from public.companies where id = target_company and owner_id = auth.uid() for update;
  if not found then raise exception 'Company not found'; end if;
  with candidates as (
    select p.id, (array_agg(i.id))[1] as invoice_id
    from public.bank_payments p join public.invoices i on i.company_id = p.company_id and i.owner_id = p.owner_id
      and public.invoice_number_matches(p.purpose, i.number)
    where p.company_id = target_company and p.invoice_id is null
    group by p.id having count(*) = 1
  ) update public.bank_payments p set invoice_id = c.invoice_id from candidates c where p.id = c.id;
  get diagnostics matched = row_count;
  update public.invoices i set status = case when t.paid >= i.amount then 'paid' else 'partial' end
  from (select invoice_id, sum(amount) as paid from public.bank_payments where company_id = target_company and invoice_id is not null group by invoice_id) t
  where i.id = t.invoice_id and i.company_id = target_company;
  return matched;
end;
$$;
create or replace function public.import_bank_payments(target_company uuid, entries jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare inserted integer; matched integer;
begin
  perform 1 from public.companies where id = target_company and owner_id = auth.uid() for update;
  if not found then raise exception 'Company not found'; end if;
  if jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) > 1000 then raise exception 'Invalid payment batch'; end if;
  insert into public.bank_payments(company_id, owner_id, payment_date, payer, purpose, amount, reference, fingerprint)
  select target_company, auth.uid(), x.date, x.payer, x.purpose, x.amount, x.reference, x.fingerprint
  from jsonb_to_recordset(entries) as x(date date, payer text, purpose text, amount numeric, reference text, fingerprint text)
  on conflict (company_id, fingerprint) do nothing;
  get diagnostics inserted = row_count;
  matched := public.reconcile_payments(target_company);
  return jsonb_build_object('inserted', inserted, 'matched', matched);
end;
$$;
create or replace function public.lock_invoice_company()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.companies where id = new.company_id and owner_id = auth.uid() for update;
  if not found then raise exception 'Company not found'; end if;
  return new;
end;
$$;
drop trigger if exists lock_invoice_company on public.invoices;
create trigger lock_invoice_company before insert on public.invoices for each row execute function public.lock_invoice_company();
create or replace function public.invoice_insert_reconcile()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare c uuid;
begin
  for c in select distinct company_id from new_invoices order by company_id loop
    perform public.reconcile_payments(c);
  end loop;
  return null;
end;
$$;
drop trigger if exists invoice_insert_reconcile on public.invoices;
create trigger invoice_insert_reconcile after insert on public.invoices referencing new table as new_invoices for each statement execute function public.invoice_insert_reconcile();
create or replace function public.check_invoice_status()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare paid numeric; expected text;
begin
  select sum(amount) into paid from public.bank_payments where invoice_id = new.id and company_id = new.company_id;
  if paid is not null then
    expected := case when paid >= new.amount then 'paid' else 'partial' end;
    if new.status <> expected then raise exception 'Status must agree with linked payments'; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists check_invoice_status on public.invoices;
create trigger check_invoice_status before update of status on public.invoices for each row execute function public.check_invoice_status();
create or replace function public.invoice_payment_totals(target_company uuid)
returns table(invoice_id uuid, paid numeric) language sql stable security invoker set search_path = '' as $$
  select p.invoice_id, sum(p.amount) from public.bank_payments p where p.company_id = target_company and p.owner_id = auth.uid() and p.invoice_id is not null group by p.invoice_id;
$$;
revoke execute on function public.import_bank_payments(uuid,jsonb), public.reconcile_payments(uuid), public.invoice_payment_totals(uuid), public.invoice_insert_reconcile() from public, anon;
grant execute on function public.import_bank_payments(uuid,jsonb), public.reconcile_payments(uuid), public.invoice_payment_totals(uuid), public.invoice_insert_reconcile() to authenticated;
update public.invoices i set status = case when t.paid >= i.amount then 'paid' else 'partial' end
from (select invoice_id, sum(amount) as paid from public.bank_payments where invoice_id is not null group by invoice_id) t
where i.id = t.invoice_id;
commit;
