import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const project = fileURLToPath(new URL('../../', import.meta.url));
const db = await PGlite.create();
async function check(name, run) { await test(name, async () => { await run(); }); }
async function reject(sql, params, code) {
  try { await db.query(sql, params); } catch (error) {
    if (code) assert.equal(error.code, code);
    return { code: error.code, message: error.message };
  }
  throw new Error('Statement unexpectedly succeeded');
}
async function rows(sql, params = []) { return (await db.query(sql, params)).rows; }
async function scalar(sql, params = []) { return Object.values((await rows(sql, params))[0])[0]; }
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const CA = '10000000-0000-4000-8000-000000000001';
const CB = '10000000-0000-4000-8000-000000000002';
const I1 = '20000000-0000-4000-8000-000000000001';
const I2 = '20000000-0000-4000-8000-000000000002';
async function asUser(uid) {
  await db.exec('reset role; set role authenticated;');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
}
async function asAdmin() { await db.exec('reset role'); }
const payment = (purpose, amount, fingerprint) => ({ date: '2026-12-01', payer: 'Fixture payer', purpose, amount, reference: fingerprint, fingerprint });
async function bank(entries, company = CA) {
  return scalar('select public.import_bank_payments($1, $2::jsonb)', [company, JSON.stringify(entries)]);
}
async function invoice(id, number, amount = 100, company = CA, owner = A) {
  await db.query('insert into public.invoices(id,company_id,owner_id,number,customer,amount,due_date) values ($1,$2,$3,$4,$5,$6,$7)', [id, company, owner, number, 'Fixture customer', amount, '2026-12-31']);
}

const version = await scalar('select version()');
console.log(`Database regression runtime: ${version}. Local auth shims; no hosted Supabase or concurrent sessions.`);
await db.exec(`
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon;
insert into auth.users values ('${A}'),('${B}');
`);
for (const file of ['schema.sql', 'bank-import.sql', 'fixes.sql']) {
  await check(`Apply ${file} unchanged`, async () => {
    await db.exec(await readFile(`${project}/supabase/${file}`, 'utf8'));
    return 'Completed';
  });
}
await check('Reapply fixes.sql unchanged', async () => {
  await db.exec(await readFile(`${project}/supabase/fixes.sql`, 'utf8'));
  return 'Completed';
});
await asUser(A);
await db.query('insert into public.companies(id,owner_id,name) values ($1,$2,$3)', [CA, A, 'Fixture A']);
await asUser(B);
await db.query('insert into public.companies(id,owner_id,name) values ($1,$2,$3)', [CB, B, 'Fixture B']);
await asUser(A);
await check('Authenticated user sees only own company', async () => {
  const found = await rows('select id from public.companies'); assert.deepEqual(found, [{id:CA}]); return found;
});
await check('Second company for same owner rejected', () => reject('insert into public.companies(owner_id,name) values ($1,$2)', [A, 'Duplicate owner'], '23505'));
await check('Invoice insert and statement reconciliation trigger work', async () => {
  await invoice(I1, 'INV-A'); assert.equal(await scalar('select status from public.invoices where id=$1',[I1]), 'unpaid'); return 'Inserted unpaid';
});
await check('Case and surrounding-space duplicate invoice rejected', () => reject('insert into public.invoices(company_id,owner_id,number,customer,amount,due_date) values ($1,$2,$3,$4,100,$5)', [CA,A,' inv-a ','Fixture','2026-12-31'],'23505'));
await check('Manual status without linked payments is allowed', async () => {
  await db.query("update public.invoices set status='partial' where id=$1",[I1]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[I1]), 'partial'); return 'partial';
});
await check('Full payment import matches invoice and marks paid', async () => {
  const value = await bank([payment('Invoice INV-A',100,'test-full')]);
  assert.deepEqual(value,{inserted:1,matched:1}); assert.equal(await scalar('select status from public.invoices where id=$1',[I1]),'paid'); return value;
});
await check('Repeated import adds no payment', async () => {
  const value=await bank([payment('Invoice INV-A',100,'test-full')]);assert.deepEqual(value,{inserted:0,matched:0});return value;
});
await invoice(I2,'INV-B',100);
await check('Duplicates within a batch are skipped and partial status is calculated', async () => {
  const p=payment('INV-B',40,'test-partial');const value=await bank([p,p]);
  assert.deepEqual(value,{inserted:1,matched:1});assert.equal(await scalar('select status from public.invoices where id=$1',[I2]),'partial');return value;
});
await check('Contradictory manual status with linked payments rejected',()=>reject("update public.invoices set status='paid' where id=$1",[I2],'P0001'));
await check('Unallocated payment is reconciled when its invoice is inserted',async()=>{
  const value=await bank([payment('INV-LATE',30,'test-late')]);assert.deepEqual(value,{inserted:1,matched:0});
  await invoice('20000000-0000-4000-8000-000000000003','INV-LATE',30);
  assert.equal(await scalar("select status from public.invoices where number='INV-LATE'"),'paid');
  return await rows("select invoice_id,amount from public.bank_payments where fingerprint='test-late'");
});
await check('Several known invoice matches remain unallocated',async()=>{
  const value=await bank([payment('INV-A and INV-B',50,'test-ambiguous')]);assert.deepEqual(value,{inserted:1,matched:0});
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-ambiguous'"),null);return value;
});
await check('Repeated occurrence of same invoice number is still one match',async()=>{
  const value=await bank([payment('INV-B INV-B',10,'test-repeated-number')]);assert.deepEqual(value,{inserted:1,matched:1});return value;
});
await check('Literal bounded matcher rejects longer embedded invoice number',async()=>{
  const value=await rows("select public.invoice_number_matches('INV-A123','INV-A') as extended,public.invoice_number_matches('REF INV-A.','INV-A') as bounded");
  assert.deepEqual(value,[{extended:false,bounded:true}]);return value;
});
await check('Bad second payment rolls back entire imported batch',async()=>{
  const before=await scalar('select count(*)::int from public.bank_payments');
  const failure=await reject('select public.import_bank_payments($1,$2::jsonb)',[CA,JSON.stringify([payment('INV-A',10,'rollback-valid'),payment('INV-A',-1,'rollback-invalid')])],'23514');
  assert.equal(await scalar('select count(*)::int from public.bank_payments'),before);return failure;
});
await asAdmin();
await db.exec(`create function public.force_status_failure() returns trigger language plpgsql as $$ begin raise exception 'Injected status update failure'; end $$;create trigger z_force_status_failure before update of status on public.invoices for each row execute function public.force_status_failure();`);
await asUser(A);
await check('Failure during status update rolls back payment insertion',async()=>{
  const before=await scalar('select count(*)::int from public.bank_payments');
  const failure=await reject('select public.import_bank_payments($1,$2::jsonb)',[CA,JSON.stringify([payment('INV-B',50,'rollback-status')])],'P0001');
  assert.equal(await scalar('select count(*)::int from public.bank_payments'),before);
  assert.equal(await scalar("select count(*)::int from public.bank_payments where fingerprint='rollback-status'"),0);return failure;
});
await asAdmin();await db.exec('drop trigger z_force_status_failure on public.invoices;drop function public.force_status_failure();');
await asUser(B);
await check('Other user sees no invoices or payments from company A',async()=>{
  assert.equal(await scalar('select count(*)::int from public.invoices'),0);assert.equal(await scalar('select count(*)::int from public.bank_payments'),0);return 'Zero visible rows';
});
await check('Other user cannot invoke import for company A',()=>reject('select public.import_bank_payments($1,$2::jsonb)',[CA,JSON.stringify([payment('INV-A',1,'cross-company')])],'P0001'));
await check('Cross-company invoice link rejected by composite foreign key',()=>reject('insert into public.bank_payments(company_id,owner_id,payment_date,payer,purpose,amount,reference,fingerprint,invoice_id) values ($1,$2,$3,$4,$5,1,$6,$6,$7)',[CB,B,'2026-12-01','Fixture','INV-A','cross-link',I1],'23503'));
await asUser(A);
await check('Deleting invoice preserves its imported payment and clears only invoice link',async()=>{
  await db.query('delete from public.invoices where id=$1',['20000000-0000-4000-8000-000000000003']);
  const value=await rows("select invoice_id,company_id,owner_id from public.bank_payments where fingerprint='test-late'");
  assert.deepEqual(value,[{invoice_id:null,company_id:CA,owner_id:A}]);return value;
});
await check('Payment totals return sums of linked payments',async()=>{
  const value=await rows('select * from public.invoice_payment_totals($1) order by invoice_id',[CA]);
  assert.deepEqual(value.map(x=>({invoice_id:x.invoice_id,paid:Number(x.paid)})),[{invoice_id:I1,paid:100},{invoice_id:I2,paid:50}]);return value;
});


await check('Invoice amount update recalculates payment-derived status',async()=>{
  await db.query('update public.invoices set amount=200 where id=$1',[I1]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[I1]),'partial');
  await db.query('update public.invoices set amount=100 where id=$1',[I1]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[I1]),'paid');
});
await check('Deleting all linked payments resets only their invoice to unpaid',async()=>{
  await db.query('delete from public.bank_payments where invoice_id=$1',[I2]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[I2]),'unpaid');
  assert.equal(await scalar('select status from public.invoices where id=$1',[I1]),'paid');
});
await check('Manual status without payments survives unrelated reconciliation',async()=>{
  await db.query("update public.invoices set status='paid' where id=$1",[I2]);
  await db.query('select public.reconcile_payments($1)',[CA]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[I2]),'paid');
});
const IO1='20000000-0000-4000-8000-000000000004';
const IO2='20000000-0000-4000-8000-000000000005';
await check('Later invoice makes an existing assignment ambiguous and resets its old status',async()=>{
  await bank([payment('INV-ORDER-1 and INV-ORDER-2',25,'test-order')]);
  await invoice(IO1,'INV-ORDER-1',25);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-order'"),IO1);
  await invoice(IO2,'INV-ORDER-2',25);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-order'"),null);
  assert.equal(await scalar('select status from public.invoices where id=$1',[IO1]),'unpaid');
  assert.equal(await scalar('select status from public.invoices where id=$1',[I2]),'paid');
});
await check('Deleting an ambiguous candidate makes the remaining unique match usable',async()=>{
  await db.query('delete from public.invoices where id=$1',[IO2]);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-order'"),IO1);
  assert.equal(await scalar('select status from public.invoices where id=$1',[IO1]),'paid');
});
await check('Renaming an invoice revalidates existing matches',async()=>{
  await invoice(IO2,'UNRELATED-INVOICE',25);
  await db.query("update public.invoices set number='INV-ORDER-2' where id=$1",[IO2]);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-order'"),null);
  assert.equal(await scalar('select status from public.invoices where id=$1',[IO1]),'unpaid');
  await db.query("update public.invoices set number='UNRELATED-INVOICE' where id=$1",[IO2]);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='test-order'"),IO1);
  assert.equal(await scalar('select status from public.invoices where id=$1',[IO1]),'paid');
});
const ID1='20000000-0000-4000-8000-000000000006';
const ID2='20000000-0000-4000-8000-000000000007';
await invoice(ID1,'DIRECT-A',100);await invoice(ID2,'DIRECT-B',50);
await check('Direct owner payment insertion is matched and reflected in status',async()=>{
  await db.query("insert into public.bank_payments(company_id,owner_id,payment_date,purpose,amount,fingerprint) values($1,$2,'2026-12-01','DIRECT-A',60,'direct-write')",[CA,A]);
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID1]),'partial');
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='direct-write'"),ID1);
});
await check('Direct owner payment amount update recalculates status',async()=>{
  await db.query("update public.bank_payments set amount=100 where fingerprint='direct-write'");
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID1]),'paid');
});
await check('Payment purpose change reassigns the link and recalculates both invoices',async()=>{
  await db.query("update public.bank_payments set purpose='DIRECT-B',amount=50 where fingerprint='direct-write'");
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='direct-write'"),ID2);
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID1]),'unpaid');
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID2]),'paid');
});
await check('Ambiguous purpose update clears the link and its former paid status',async()=>{
  await db.query("update public.bank_payments set purpose='DIRECT-A and DIRECT-B' where fingerprint='direct-write'");
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='direct-write'"),null);
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID2]),'unpaid');
});
await check('Direct invoice link override cannot bypass current unique matching',async()=>{
  await db.query("update public.bank_payments set invoice_id=$1 where fingerprint='direct-write'",[ID1]);
  assert.equal(await scalar("select invoice_id from public.bank_payments where fingerprint='direct-write'"),null);
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID1]),'unpaid');
});
await check('Deleting the final direct payment resets its payment-derived paid status',async()=>{
  await db.query("update public.bank_payments set purpose='DIRECT-B' where fingerprint='direct-write'");
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID2]),'paid');
  await db.query("delete from public.bank_payments where fingerprint='direct-write'");
  assert.equal(await scalar('select status from public.invoices where id=$1',[ID2]),'unpaid');
});
await check('RPC rejects null, empty, scalar and oversized batches atomically',async()=>{
  const before=await scalar('select count(*)::int from public.bank_payments');
  for(const payload of [null,'[]','{}',JSON.stringify(Array.from({length:1001},(_,n)=>payment('NONE',1,`limit-${n}`)))]){
    await reject('select public.import_bank_payments($1,$2::jsonb)',[CA,payload],'P0001');
  }
  assert.equal(await scalar('select count(*)::int from public.bank_payments'),before);
});
await asUser(B);
await check('Other user cannot execute the reconciliation helper for company A',()=>reject('select public.reconcile_company_payments($1)',[CA],'P0001'));
await check('Company deletion still cascades its invoice and payment records',async()=>{
  await invoice('20000000-0000-4000-8000-000000000008','B-CASCADE',10,CB,B);
  await bank([payment('B-CASCADE',10,'b-cascade')],CB);
  await db.query('delete from public.companies where id=$1',[CB]);
  assert.equal(await scalar('select count(*)::int from public.invoices'),0);
  assert.equal(await scalar('select count(*)::int from public.bank_payments'),0);
});
await db.exec('reset role;set role anon;');
await check('Anonymous role cannot execute import RPC',()=>reject('select public.import_bank_payments($1,$2::jsonb)',[CA,'[]'],'42501'));
await check('Anonymous role cannot execute reconciliation helper',()=>reject('select public.reconcile_company_payments($1)',[CA],'42501'));
await db.close();

const scripts=Object.fromEntries(await Promise.all(['schema.sql','bank-import.sql','fixes.sql'].map(async name=>[name,await readFile(`${project}/supabase/${name}`,'utf8')])));
async function legacyDatabase(){
  const fixture=await PGlite.create();
  await fixture.exec(`create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;grant usage on schema auth to authenticated,anon;insert into auth.users values('${A}'),('${B}');`);
  await fixture.exec(scripts['schema.sql']);await fixture.exec(scripts['bank-import.sql']);
  return fixture;
}
for(const name of ['duplicate-company-owner','normalised-duplicate-invoice','cross-company-payment-link']){
  await check(`Existing-data migration safely rejects ${name}`,async()=>{
    const fixture=await legacyDatabase();
    try{
      await fixture.exec(`insert into public.companies(id,owner_id,name) values('${CA}','${A}','A');`);
      if(name==='duplicate-company-owner')await fixture.exec(`insert into public.companies(id,owner_id,name) values('${CB}','${A}','Duplicate A');`);
      if(name==='normalised-duplicate-invoice')await fixture.exec(`insert into public.invoices(company_id,owner_id,number,customer,amount,due_date) values('${CA}','${A}','R-1','C',10,'2026-12-01'),('${CA}','${A}',' r-1 ','C',10,'2026-12-01');`);
      if(name==='cross-company-payment-link')await fixture.exec(`insert into public.companies(id,owner_id,name) values('${CB}','${B}','B');insert into public.invoices(id,company_id,owner_id,number,customer,amount,due_date) values('${I1}','${CB}','${B}','R-1','C',10,'2026-12-01');insert into public.bank_payments(company_id,owner_id,payment_date,amount,fingerprint,invoice_id) values('${CA}','${A}','2026-12-01',10,'fixture-cross-link','${I1}');`);
      const query='select (select count(*)::int from public.companies) as companies,(select count(*)::int from public.invoices) as invoices,(select count(*)::int from public.bank_payments) as payments';
      const before=(await fixture.query(query)).rows;
      await assert.rejects(fixture.exec(scripts['fixes.sql']),{code:name==='cross-company-payment-link'?'23503':'23505'});
      await fixture.exec('rollback');
      assert.deepEqual((await fixture.query(query)).rows,before);
      assert.equal((await fixture.query("select count(*)::int as n from pg_indexes where indexname in ('companies_single_owner','invoices_company_number_unique','invoices_identity_company_owner')")).rows[0].n,0);
    }finally{await fixture.close();}
  });
}
await check('Upgrade from previous fixes repairs links and derived statuses without changing manual status',async()=>{
  const fixture=await legacyDatabase();
  try{
    await fixture.exec(await readFile(new URL('./fixtures/previous-fixes.sql',import.meta.url),'utf8'));
    await fixture.exec(`set role authenticated;select set_config('request.jwt.claim.sub','${A}',false);insert into public.companies(id,owner_id,name) values('${CA}','${A}','A');`);
    await fixture.query('select public.import_bank_payments($1,$2::jsonb)',[CA,JSON.stringify([payment('UPGRADE-A and UPGRADE-B',100,'upgrade-ambiguous')])]);
    await fixture.exec(`insert into public.invoices(id,company_id,owner_id,number,customer,amount,due_date) values('${I1}','${CA}','${A}','UPGRADE-A','C',100,'2026-12-31');insert into public.invoices(id,company_id,owner_id,number,customer,amount,due_date) values('${I2}','${CA}','${A}','UPGRADE-B','C',100,'2026-12-31');insert into public.invoices(id,company_id,owner_id,number,customer,amount,due_date,status) values('${IO1}','${CA}','${A}','MANUAL-PAID','C',20,'2026-12-31','paid');`);
    assert.equal((await fixture.query("select invoice_id from public.bank_payments where fingerprint='upgrade-ambiguous'")).rows[0].invoice_id,I1);
    await fixture.exec('reset role');
    await fixture.exec(scripts['fixes.sql']);
    assert.equal((await fixture.query("select invoice_id from public.bank_payments where fingerprint='upgrade-ambiguous'")).rows[0].invoice_id,null);
    assert.equal((await fixture.query('select status from public.invoices where id=$1',[I1])).rows[0].status,'unpaid');
    assert.equal((await fixture.query('select status from public.invoices where id=$1',[IO1])).rows[0].status,'paid');
    await fixture.exec(scripts['fixes.sql']);
    assert.equal((await fixture.query('select status from public.invoices where id=$1',[IO1])).rows[0].status,'paid');
    assert.equal((await fixture.query('select count(*)::int as n from public.bank_payments')).rows[0].n,1);
  }finally{await fixture.close();}
});
