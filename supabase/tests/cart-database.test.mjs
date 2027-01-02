import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
const tube={item_id:'pop-'+'a'.repeat(24),scientific_name:'Themeda triandra',plant_size:'tubestock',quantity:3};
const second={item_id:'pop-'+'b'.repeat(24),scientific_name:'Wahlenbergia communis',plant_size:'tubestock',quantity:2};
const pot={item_id:'pop-'+'c'.repeat(24),scientific_name:'Themeda triandra',plant_size:'14cm',quantity:2};

test('cart SQL canonicalises trusted lines, protects historical requests and records paid events privately',async t=>{
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;grant usage on schema public to anon,authenticated,service_role;
 create function public.is_steward() returns boolean language sql stable as $$select coalesce(current_setting('test.is_steward',true),'false')='true'$$;`);
 const dir=new URL('../migrations/',import.meta.url);
 for(const suffix of ['_plant_online_preorders.sql','_plant_cart_orders.sql'])await db.exec(fs.readFileSync(new URL(fs.readdirSync(dir).find(f=>f.endsWith(suffix)),dir),'utf8'));
 const begin=async({requestId=randomUUID(),lines=[tube,second],fulfilment='post',rate='a'.repeat(64),live=false}={})=>(await db.query('select public.plant_begin_cart_order($1,$2,$3,$4,$5,$6) as result',[requestId,JSON.stringify(lines),fulfilment,rate,live,'txr_fixture'])).rows[0].result;
 const legacy=async requestId=>(await db.query('select public.plant_begin_order($1,$2,$3,$4,$5,$6,$7,$8,$9) as result',[requestId,tube.item_id,tube.scientific_name,tube.plant_size,3,'post','c'.repeat(64),false,'txr_fixture'])).rows[0].result;
 const event=async(o,{eventId='evt_'+randomUUID(),outcome='paid',total=o.total_cents,hash=o.cart_hash,session='cs_test_bound',live=o.stripe_livemode,shipping={address:{country:'AU'}}}={})=>(await db.query('select public.plant_apply_cart_checkout_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) as result',[eventId,o.id,session,'pi_test_fixture',outcome,total,o.subtotal_cents,o.tax_cents,'aud',live,hash,'Fixture','fixture@example.invalid','0400000000',shipping===null?null:JSON.stringify(shipping)])).rows[0].result;
 try {
  await t.test('one postage charge, exact GST and immutable sorted snapshots across reordered retries',async()=>{
   const id=randomUUID(),first=await begin({requestId:id}),retry=await begin({requestId:id,lines:[second,tube]});
   assert.equal(first.version,2);assert.equal(first.order.id,retry.order.id);assert.equal(first.order.cart_hash,retry.order.cart_hash);
   assert.equal(first.order.shipping_cents,1268);assert.equal(first.order.shipping_gst_cents,127);
   assert.equal(first.order.subtotal_cents,3268);assert.equal(first.order.tax_cents,327);assert.equal(first.order.total_cents,3595);
   assert.deepEqual(first.order.line_items.map(x=>[x.scientific_name,x.quantity,x.total_cents]),[['Themeda triandra',3,1320],['Wahlenbergia communis',2,880]]);
   assert.match(first.order.cart_hash,/^[0-9a-f]{64}$/);
   await assert.rejects(begin({requestId:id,lines:[{...tube,quantity:4},second]}),/request_id_conflict/);
   await assert.rejects(begin({requestId:id,fulfilment:'pickup'}),/request_id_conflict/);
   const tamper=await begin({lines:[{...tube,unit_price_cents:1,total_cents:1}]});assert.equal(tamper.order.total_cents,2715);
  });
  await t.test('mixed pots require pickup and line count/quantity/duplicates are bounded in SQL',async()=>{
   const mixed=(await begin({lines:[tube,pot],fulfilment:'pickup'})).order;
   assert.equal(mixed.total_cents,5720);assert.equal(mixed.tax_cents,520);assert.equal(mixed.shipping_cents,0);assert.equal(mixed.pickup_studio,'hawthorn');
   for(const lines of [[tube,pot],[],[tube,tube],[{...tube,quantity:101}],[{...tube,quantity:1.5}],[{...tube,quantity:'3'}]])await assert.rejects(begin({lines}),/invalid_order/);
   const lines=Array.from({length:99},(_,i)=>({...tube,item_id:'pop-'+i.toString(16).padStart(24,'0'),quantity:1}));
   assert.equal((await begin({lines})).order.total_cents,44955);
   await assert.rejects(begin({lines:[...lines,{...tube,item_id:'pop-'+'f'.repeat(24)}]}),/invalid_order/);
  });
  await t.test('historical retries retain original postage/session; cross-version request IDs cannot create a second order',async()=>{
   const oldId=randomUUID(),old=await legacy(oldId);
   await db.query('select public.plant_attach_session($1,$2)',[old.id,'cs_test_historical']);
   const retry=await begin({requestId:oldId,lines:[tube]});assert.equal(retry.version,1);assert.equal(retry.order.id,old.id);
   assert.equal(retry.order.total_cents,3185);assert.equal(retry.order.shipping_cents,1695);assert.equal(retry.order.stripe_session_id,'cs_test_historical');
   await assert.rejects(begin({requestId:oldId}),/request_id_conflict/);
   const freshId=randomUUID();await begin({requestId:freshId,lines:[tube]});await assert.rejects(legacy(freshId),/request_id_conflict/);
  });
  await t.test('signed payment data must match hash, totals, session, mode and postal country before atomic event consumption',async()=>{
   const o=(await begin()).order;await db.query('select public.plant_attach_cart_session($1,$2)',[o.id,'cs_test_bound']);
   const eventId='evt_'+randomUUID();
   for(const overrides of [{total:1},{hash:'0'.repeat(64)},{session:'cs_test_other'},{live:true},{shipping:null},{shipping:{address:{country:'NZ'}}}])await assert.rejects(event(o,{eventId,...overrides}),/payment_mismatch/);
   assert.equal((await db.query('select count(*)::int n from public.plant_cart_checkout_events where event_id=$1',[eventId])).rows[0].n,0);
   assert.equal((await event(o,{eventId,outcome:'pending'})).status,'pending');
   const paid='evt_'+randomUUID();assert.equal((await event(o,{eventId:paid})).status,'paid');assert.equal((await event(o,{eventId:paid})).duplicate,true);
   const snapshot=(await db.query('select * from public.plant_cart_orders where id=$1',[o.id])).rows[0];
   assert.equal((await event(o,{outcome:'expired'})).status,'paid');
   const after=(await db.query('select * from public.plant_cart_orders where id=$1',[o.id])).rows[0];
   assert.equal(after.paid_at.getTime(),snapshot.paid_at.getTime());assert.deepEqual(after.line_items,snapshot.line_items);assert.equal(after.total_cents,snapshot.total_cents);
  });
  await t.test('durable quota covers cart creation while retries remain free',async()=>{
   const rate='d'.repeat(64),first=await begin({rate});for(let i=1;i<12;i++)await begin({rate});
   await assert.rejects(begin({rate}),/rate_limited/);assert.equal((await begin({requestId:first.order.request_id,rate})).order.id,first.order.id);
  });
  await t.test('orders are private, stewards read only, payment RPCs service only and test payments stay outside live queue',async()=>{
   const privileges=await db.query(`select proname,prosecdef,has_function_privilege('anon',oid,'EXECUTE') as anon,has_function_privilege('authenticated',oid,'EXECUTE') as staff,has_function_privilege('service_role',oid,'EXECUTE') as backend from pg_proc where proname in ('plant_begin_cart_order','plant_attach_cart_session','plant_apply_cart_checkout_event')`);
   assert.equal(privileges.rows.length,3);for(const p of privileges.rows){assert.equal(p.prosecdef,false);assert.equal(p.anon,false);assert.equal(p.staff,false);assert.equal(p.backend,true);}
   await db.exec('set role anon');await assert.rejects(db.query('select * from public.plant_cart_orders'),/permission denied/);await db.exec('reset role');
   await db.exec("set role authenticated;set test.is_steward='false'");assert.equal((await db.query('select * from public.plant_cart_orders')).rows.length,0);
   await db.exec("set test.is_steward='true'");assert.ok((await db.query('select * from public.plant_cart_orders')).rows.length>0);await assert.rejects(db.query("update public.plant_cart_orders set status='paid'"),/permission denied/);await db.exec('reset role');
   assert.equal((await db.query("select count(*)::int n from public.plant_cart_orders where status='paid' and stripe_livemode")).rows[0].n,0);
  });
 }finally{await db.close();}
});
