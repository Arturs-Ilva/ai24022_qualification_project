begin;
create unique index if not exists invoices_company_number_unique on public.invoices(company_id, lower(btrim(number)));
create unique index if not exists companies_single_owner on public.companies(owner_id);
create unique index if not exists invoices_identity_company_owner on public.invoices(id, company_id, owner_id);
alter table public.bank_payments drop constraint if exists bank_payment_invoice_scope;
alter table public.bank_payments add constraint bank_payment_invoice_scope foreign key (invoice_id, company_id, owner_id) references public.invoices(id, company_id, owner_id) on delete set null (invoice_id);

drop trigger if exists lock_invoice_company on public.invoices;
drop trigger if exists invoice_insert_reconcile on public.invoices;
drop function if exists public.lock_invoice_company();
drop function if exists public.invoice_insert_reconcile();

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

create or replace function public.lock_owned_companies()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.companies order by id for update;
  return null;
end;
$$;
drop trigger if exists lock_owned_companies on public.invoices;
create trigger lock_owned_companies before insert or update or delete on public.invoices for each statement execute function public.lock_owned_companies();
drop trigger if exists lock_owned_companies on public.bank_payments;
create trigger lock_owned_companies before insert or update or delete on public.bank_payments for each statement execute function public.lock_owned_companies();

create or replace function public.reconcile_company_payments(target_company uuid, released_invoice_ids uuid[] default '{}'::uuid[])
returns integer language plpgsql security invoker set search_path = '' as $$
declare matched integer; previously_linked uuid[];
begin
  perform 1 from public.companies where id = target_company for update;
  if not found then raise exception 'Company not found'; end if;
  select coalesce(array_agg(distinct invoice_id) filter (where invoice_id is not null), '{}'::uuid[])
  into previously_linked from public.bank_payments where company_id = target_company;
  with candidates as (
    select p.id, case when count(i.id) = 1 then (array_agg(i.id) filter (where i.id is not null))[1] else null end as invoice_id
    from public.bank_payments p left join public.invoices i on i.company_id = p.company_id and i.owner_id = p.owner_id
      and public.invoice_number_matches(p.purpose, i.number)
    where p.company_id = target_company
    group by p.id
  ), updated as (
    update public.bank_payments p set invoice_id = c.invoice_id from candidates c
    where p.id = c.id and p.invoice_id is distinct from c.invoice_id
    returning p.invoice_id
  ) select count(*) filter (where invoice_id is not null)::integer into matched from updated;
  update public.invoices i set status = case when t.paid >= i.amount then 'paid' when t.paid > 0 then 'partial' else 'unpaid' end
  from (
    select current_invoice.id, sum(p.amount) as paid
    from public.invoices current_invoice left join public.bank_payments p
      on p.invoice_id = current_invoice.id and p.company_id = current_invoice.company_id and p.owner_id = current_invoice.owner_id
    where current_invoice.company_id = target_company group by current_invoice.id
  ) t
  where i.id = t.id and i.company_id = target_company
    and (t.paid is not null or i.id = any(previously_linked || coalesce(released_invoice_ids, '{}'::uuid[])))
    and i.status is distinct from case when t.paid >= i.amount then 'paid' when t.paid > 0 then 'partial' else 'unpaid' end;
  return matched;
end;
$$;

create or replace function public.reconcile_payments(target_company uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.companies where id = target_company and owner_id = auth.uid() for update;
  if not found then raise exception 'Company not found'; end if;
  return public.reconcile_company_payments(target_company);
end;
$$;

create or replace function public.payment_change_reconcile()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare c uuid; released uuid[];
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    for c in select distinct company_id from new_payments order by company_id loop
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c); end if;
    end loop;
  elsif tg_op = 'DELETE' then
    for c in select distinct company_id from old_payments order by company_id loop
      select array_agg(distinct invoice_id) filter (where invoice_id is not null) into released from old_payments where company_id = c;
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c, released); end if;
    end loop;
  else
    for c in select company_id from old_payments union select company_id from new_payments order by company_id loop
      select array_agg(distinct invoice_id) filter (where invoice_id is not null) into released from old_payments where company_id = c;
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c, released); end if;
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists payment_insert_reconcile on public.bank_payments;
create trigger payment_insert_reconcile after insert on public.bank_payments referencing new table as new_payments for each statement execute function public.payment_change_reconcile();
drop trigger if exists payment_update_reconcile on public.bank_payments;
create trigger payment_update_reconcile after update on public.bank_payments referencing old table as old_payments new table as new_payments for each statement execute function public.payment_change_reconcile();
drop trigger if exists payment_delete_reconcile on public.bank_payments;
create trigger payment_delete_reconcile after delete on public.bank_payments referencing old table as old_payments for each statement execute function public.payment_change_reconcile();

create or replace function public.invoice_change_reconcile()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare c uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    for c in select distinct company_id from new_invoices order by company_id loop
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c); end if;
    end loop;
  elsif tg_op = 'DELETE' then
    for c in select distinct company_id from old_invoices order by company_id loop
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c); end if;
    end loop;
  else
    for c in
      select distinct company_id from (
        select o.company_id from old_invoices o full join new_invoices n on n.id = o.id
        where n.id is null or o.id is null or (o.company_id, o.owner_id, o.number, o.amount) is distinct from (n.company_id, n.owner_id, n.number, n.amount)
        union
        select n.company_id from old_invoices o full join new_invoices n on n.id = o.id
        where n.id is null or o.id is null or (o.company_id, o.owner_id, o.number, o.amount) is distinct from (n.company_id, n.owner_id, n.number, n.amount)
      ) changed where company_id is not null order by company_id
    loop
      if exists (select 1 from public.companies where id = c) then perform public.reconcile_company_payments(c); end if;
    end loop;
  end if;
  return null;
end;
$$;
create trigger invoice_insert_reconcile after insert on public.invoices referencing new table as new_invoices for each statement execute function public.invoice_change_reconcile();
drop trigger if exists invoice_update_reconcile on public.invoices;
create trigger invoice_update_reconcile after update on public.invoices referencing old table as old_invoices new table as new_invoices for each statement execute function public.invoice_change_reconcile();
drop trigger if exists invoice_delete_reconcile on public.invoices;
create trigger invoice_delete_reconcile after delete on public.invoices referencing old table as old_invoices for each statement execute function public.invoice_change_reconcile();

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

create or replace function public.import_bank_payments(target_company uuid, entries jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare inserted integer; matched integer; allocations_before jsonb;
begin
  perform 1 from public.companies where id = target_company and owner_id = auth.uid() for update;
  if not found then raise exception 'Company not found'; end if;
  if entries is null or jsonb_typeof(entries) is distinct from 'array' then raise exception 'Invalid payment batch'; end if;
  if jsonb_array_length(entries) < 1 or jsonb_array_length(entries) > 1000 then raise exception 'Invalid payment batch'; end if;
  select coalesce(jsonb_object_agg(id::text, invoice_id::text) filter (where invoice_id is not null), '{}'::jsonb)
  into allocations_before from public.bank_payments where company_id = target_company;
  insert into public.bank_payments(company_id, owner_id, payment_date, payer, purpose, amount, reference, fingerprint)
  select target_company, auth.uid(), x.date, x.payer, x.purpose, x.amount, x.reference, x.fingerprint
  from jsonb_to_recordset(entries) as x(date date, payer text, purpose text, amount numeric, reference text, fingerprint text)
  on conflict (company_id, fingerprint) do nothing;
  get diagnostics inserted = row_count;
  select count(*)::integer into matched from public.bank_payments
  where company_id = target_company and invoice_id is not null and (allocations_before ->> id::text) is distinct from invoice_id::text;
  return jsonb_build_object('inserted', inserted, 'matched', matched);
end;
$$;

create or replace function public.invoice_payment_totals(target_company uuid)
returns table(invoice_id uuid, paid numeric) language sql stable security invoker set search_path = '' as $$
  select p.invoice_id, sum(p.amount) from public.bank_payments p where p.company_id = target_company and p.owner_id = auth.uid() and p.invoice_id is not null group by p.invoice_id;
$$;
revoke execute on function public.import_bank_payments(uuid,jsonb), public.reconcile_payments(uuid), public.reconcile_company_payments(uuid,uuid[]), public.invoice_payment_totals(uuid), public.invoice_change_reconcile(), public.payment_change_reconcile(), public.lock_owned_companies(), public.check_invoice_status() from public, anon;
grant execute on function public.import_bank_payments(uuid,jsonb), public.reconcile_payments(uuid), public.reconcile_company_payments(uuid,uuid[]), public.invoice_payment_totals(uuid), public.invoice_change_reconcile(), public.payment_change_reconcile(), public.lock_owned_companies(), public.check_invoice_status() to authenticated;
do $$
declare c uuid;
begin
  for c in select id from public.companies order by id loop
    perform public.reconcile_company_payments(c);
  end loop;
end;
$$;
commit;
