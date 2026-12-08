import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

test('preorder migration and transactional payment recording in isolated PostgreSQL', async t => {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon,authenticated,service_role;
    create function public.is_steward() returns boolean language sql stable as $$
      select coalesce(current_setting('test.is_steward',true),'false')='true' $$;`);
  const migrations=new URL('../migrations/',import.meta.url);
  const filename=fs.readdirSync(migrations).find(name=>name.endsWith('_plant_online_preorders.sql'));
  await db.exec(fs.readFileSync(new URL(filename,migrations),'utf8'));
  const rateKey='a'.repeat(64),itemId='pop-'+'a'.repeat(24);
  async function begin({requestId=randomUUID(),size='tubestock',quantity=2,fulfilment='post',rate=rateKey,live=false}={}){
    return (await db.query('select public.plant_begin_order($1,$2,$3,$4,$5,$6,$7,$8,$9) as order_data',
      [requestId,itemId,'Acacia acinacea',size,quantity,fulfilment,rate,live,'txr_fixture'])).rows[0].order_data;
  }
  async function event(order,{eventId='evt_'+randomUUID(),outcome='paid',total=order.total_cents,tax=order.tax_cents,session='cs_test_example',live=order.stripe_livemode}={}){
    return (await db.query('select public.plant_apply_checkout_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) as result',
      [eventId,order.id,session,'pi_test_example',outcome,total,order.subtotal_cents,tax,'aud',live,'Example','person@example.invalid','0400000000',JSON.stringify({address:{country:'AU',line1:'Example street'}})])).rows[0].result;
  }
  try {
    await t.test('server price and postage are calculated by SQL; duplicate requests return one order',async()=>{
      const id=randomUUID();const [one,two]=await Promise.all([begin({requestId:id}),begin({requestId:id})]);
      assert.equal(one.id,two.id);assert.equal(one.total_cents,2745);assert.equal(one.unit_price_cents,400);assert.equal(one.shipping_cents,1695);
      assert.equal(one.unit_gst_cents,40);assert.equal(one.shipping_gst_cents,170);assert.equal(one.subtotal_cents,2495);assert.equal(one.tax_cents,250);
      assert.equal((await db.query('select count(*)::int n from public.plant_online_orders where request_id=$1',[id])).rows[0].n,1);
      await assert.rejects(begin({requestId:id,quantity:3}),/request_id_conflict/);
      const pickup=await begin({size:'14cm',fulfilment:'pickup'});assert.equal(pickup.total_cents,4400);assert.equal(pickup.tax_cents,400);assert.equal(pickup.shipping_cents,0);assert.equal(pickup.pickup_studio,'hawthorn');
      const three=await begin({quantity:3});assert.equal(three.total_cents,3185);assert.equal(three.tax_cents,290);
      await assert.rejects(begin({size:'14cm',fulfilment:'post'}),/invalid_order/);
      await assert.rejects(begin({quantity:101}),/invalid_order/);
    });
    await t.test('unpaid stays pending; paid webhook is atomic/idempotent and cannot be undone by expiry',async()=>{
      const order=await begin();const evt='evt_'+randomUUID();
      assert.equal((await event(order,{eventId:evt,outcome:'pending'})).status,'pending');
      let stored=(await db.query('select * from public.plant_online_orders where id=$1',[order.id])).rows[0];
      assert.equal(stored.paid_at,null);assert.equal(stored.customer_email,null);
      const paidEvent='evt_'+randomUUID();assert.equal((await event(order,{eventId:paidEvent})).status,'paid');
      assert.equal((await event(order,{eventId:paidEvent})).duplicate,true);
      const paidAt=(await db.query('select paid_at from public.plant_online_orders where id=$1',[order.id])).rows[0].paid_at;
      assert.equal((await event(order,{outcome:'expired'})).status,'paid');
      stored=(await db.query('select * from public.plant_online_orders where id=$1',[order.id])).rows[0];
      assert.equal(stored.paid_at.getTime(),paidAt.getTime());assert.equal(stored.customer_email,'person@example.invalid');
      assert.equal((await db.query('select count(*)::int n from public.plant_checkout_events where event_id=$1',[paidEvent])).rows[0].n,1);
    });
    await t.test('wrong amounts, session IDs and Stripe modes never mark paid or consume an event',async()=>{
      const order=await begin();await db.query('select public.plant_attach_session($1,$2)',[order.id,'cs_test_bound']);
      const eventId='evt_'+randomUUID();
      await assert.rejects(event(order,{eventId,total:1,session:'cs_test_bound'}),/payment_mismatch/);
      await assert.rejects(event(order,{eventId,tax:0,session:'cs_test_bound'}),/payment_mismatch/);
      await assert.rejects(event(order,{eventId,session:'cs_test_other'}),/payment_mismatch/);
      await assert.rejects(event(order,{eventId,session:'cs_test_bound',live:true}),/payment_mismatch/);
      assert.equal((await db.query('select count(*)::int n from public.plant_checkout_events where event_id=$1',[eventId])).rows[0].n,0);
      assert.equal((await db.query('select status from public.plant_online_orders where id=$1',[order.id])).rows[0].status,'pending');
      await assert.rejects(db.query('select public.plant_attach_session($1,$2)',[order.id,'cs_test_replacement']),/session_conflict/);
    });
    await t.test('persistent rate limit prevents unbounded session creation and retries do not consume quota',async()=>{
      const rate='b'.repeat(64);const first=await begin({rate});
      for(let i=1;i<12;i++)await begin({rate});
      await assert.rejects(begin({rate}),/rate_limited/);
      assert.equal((await begin({requestId:first.request_id,rate})).id,first.id);
    });
    await t.test('anonymous users cannot read orders or call payment RPCs; staff can only read their authorised queue',async()=>{
      const privileges=await db.query(`select has_function_privilege('anon','public.plant_attach_session(uuid,text)','EXECUTE') as anon,
        has_function_privilege('authenticated','public.plant_attach_session(uuid,text)','EXECUTE') as staff,
        has_function_privilege('service_role','public.plant_attach_session(uuid,text)','EXECUTE') as backend`);
      assert.deepEqual(privileges.rows[0],{anon:false,staff:false,backend:true});
      await db.exec('set role anon');await assert.rejects(db.query('select * from public.plant_online_orders'),/permission denied/);await db.exec('reset role');
      await db.exec("set role authenticated; set test.is_steward='false'");assert.equal((await db.query('select * from public.plant_online_orders')).rows.length,0);
      await db.exec("set test.is_steward='true'");assert.ok((await db.query('select * from public.plant_online_orders')).rows.length>0);
      await assert.rejects(db.query("update public.plant_online_orders set status='paid'"),/permission denied/);await db.exec('reset role');
      assert.equal((await db.query("select count(*)::int n from public.plant_online_orders where status='paid' and stripe_livemode=true")).rows[0].n,0);
    });
    await t.test('migration does not create or mutate Counter stock or in-person sales',async()=>{
      assert.equal((await db.query("select to_regclass('public.items') as items,to_regclass('public.sales') as sales")).rows[0].items,null);
      assert.equal((await db.query("select to_regclass('public.sales') as sales")).rows[0].sales,null);
      const unsafe=(await db.query("select proname from pg_proc where proname like 'plant_%' and prosecdef")).rows;assert.equal(unsafe.length,0);
    });
  } finally { await db.close(); }
});
