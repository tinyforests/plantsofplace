import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const tube = { item_id: 'pop-'+'a'.repeat(24), scientific_name: 'Themeda triandra', plant_size: 'tubestock', quantity: 1 };
const second = { ...tube, item_id: 'pop-'+'b'.repeat(24), scientific_name: 'Wahlenbergia communis' };
const pot = { ...tube, item_id: 'pop-'+'c'.repeat(24), plant_size: '14cm', quantity: 2 };
const migration = name => fs.readFileSync(new URL('../migrations/'+name, import.meta.url), 'utf8');

test('inclusive plant preorders in isolated PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon,authenticated,service_role;
    create function public.is_steward() returns boolean language sql stable as $$select false$$;`);
  await db.exec(migration('20261208205753_plant_online_preorders.sql'));
  await db.exec(migration('20261209012802_plant_cart_orders.sql'));
  const one = async (sql, params=[]) => (await db.query(sql, params)).rows[0].result;
  const key = 'a'.repeat(64);
  const legacy = id => one('select public.plant_begin_order($1,$2,$3,$4,1,\'post\',$5,false,\'txr_fixture\') result',
    [id,tube.item_id,tube.scientific_name,tube.plant_size,key]);
  const cart = (id, rate=key) => one('select public.plant_begin_cart_order($1,$2,\'post\',$3,false,\'txr_fixture\') result',
    [id,JSON.stringify([tube]),rate]);
  const begin = ({id=randomUUID(), lines=[tube], fulfilment='post', rate=key, live=false, taxRate='txr_fixture', round}={}) => {
    const params = [id, JSON.stringify(lines), fulfilment, rate, live, taxRate];
    if (round !== undefined) params.push(round);
    return one('select public.plant_begin_inclusive_cart_order($1,$2,$3,$4,$5,$6'+(params.length===7?', $7':'')+') result',params);
  };
  // Materialise old orders before installing the forward migration.
  const oldId=randomUUID(), cartId=randomUUID();
  const original = await legacy(oldId), priorCart = await cart(cartId);
  await db.exec(migration('20261219081500_plant_inclusive_cart.sql'));
  await db.exec('set role service_role');

  await t.test('legacy prices and sessions survive, and requests cannot move between versions', async () => {
    assert.equal(original.total_cents,2305);
    assert.equal(priorCart.order.total_cents,1835);
    assert.equal(priorCart.order.tax_mode,'au_gst_exclusive');
    assert.deepEqual(await legacy(oldId),original);
    assert.deepEqual(await cart(cartId),priorCart);
    assert.equal((await cart(oldId)).version,1);
    for (const id of [oldId,cartId]) await assert.rejects(begin({id}),/request_id_conflict/);
    const id=randomUUID();
    await begin({id});
    await assert.rejects(legacy(id),/request_id_conflict/);
    await assert.rejects(cart(id),/request_id_conflict/);
    await assert.rejects(db.query("update public.plant_cart_orders set tax_mode='other' where request_id=$1",[id]),/tax_mode_check/);
  });

  await t.test('prices are final, item tax is rounded on extended lines and shipping is charged once', async () => {
    const lines=[pot,{...tube,quantity:3,unit_price_cents:1,total_cents:1,tax_cents:0,round_per_order:true}];
    const {version,order:o} = await begin({lines,fulfilment:'pickup'});
    assert.equal(version,3);
    assert.equal(o.tax_mode,'au_gst_inclusive');
    assert.equal(o.pickup_studio,'hawthorn');
    assert.equal(o.shipping_cents,0);
    assert.deepEqual(o.line_items.map(l=>[l.plant_size,l.quantity,l.unit_price_cents,l.subtotal_cents,l.tax_cents,l.total_cents,l.round_per_order]),[
      ['tubestock',3,400,1091,109,1200,false],['14cm',2,2000,3636,364,4000,false]
    ]);
    assert.deepEqual([o.subtotal_cents,o.tax_cents,o.total_cents],[4727,473,5200]);
    const {order:posted}=await begin({lines:[tube,second]});
    assert.deepEqual([posted.shipping_cents,posted.shipping_gst_cents],[1268,127]);
    assert.deepEqual([posted.subtotal_cents,posted.tax_cents,posted.total_cents],[1996,199,2195]);
    assert.deepEqual(posted.line_items.map(l=>l.tax_cents),[36,36]);
  });

  await t.test('order rounding allocates cents deterministically with postage already included', async () => {
    const id=randomUUID(), first=await begin({id,lines:[second,tube],round:true});
    const o=first.order;
    assert.deepEqual(await begin({id,lines:[tube,second],round:true}),first);
    assert.deepEqual([o.shipping_cents,o.shipping_gst_cents],[1268,127]);
    assert.deepEqual([o.subtotal_cents,o.tax_cents,o.total_cents],[1995,200,2195]);
    assert.deepEqual(o.line_items.map(l=>[l.item_id,l.tax_cents,l.subtotal_cents,l.round_per_order]),[
      [tube.item_id,36,364,true],[second.item_id,37,363,true]
    ]);
    const {order:seven}=await begin({lines:[{...tube,quantity:7}],round:true});
    assert.equal(seven.line_items[0].tax_cents,254);
    assert.equal(seven.tax_cents,381);
    assert.equal(seven.total_cents,4195);
    assert.equal(seven.subtotal_cents,seven.shipping_cents+seven.line_items[0].subtotal_cents);
    const {order:pickup}=await begin({lines:[tube,second],fulfilment:'pickup',round:true});
    assert.deepEqual([pickup.shipping_gst_cents,pickup.tax_cents,pickup.total_cents],[0,73,800]);
  });

  await t.test('mode is bound even when the two calculations happen to agree', async () => {
    const id=randomUUID(), first=await begin({id}), other=await begin({round:true});
    assert.equal(first.order.tax_cents,other.order.tax_cents);
    assert.notEqual(first.order.cart_hash,other.order.cart_hash);
    assert.deepEqual(await begin({id,round:false}),first);
    for(const patch of [{round:true},{taxRate:'txr_other'},{live:true},{lines:[second]},{fulfilment:'pickup'}]){
      await assert.rejects(begin({id,...patch}),/request_id_conflict/);
    }
  });

  await t.test('invalid carts are refused, including a posted pot and duplicate or excessive quantities',async()=>{
    for(const lines of [null,{},[],[pot],[tube,tube],[{...tube,quantity:0}],[{...tube,quantity:101}],
      [{...tube,quantity:1.5}],[{...tube,quantity:'1'}],[{...tube,scientific_name:''}],[{...tube,plant_size:'other'}]]){
      await assert.rejects(begin({lines}),/invalid_order/);
    }
    for(const patch of [{round:null},{rate:'bad'},{taxRate:'bad'},{fulfilment:'unknown'}]){
      await assert.rejects(begin(patch),/invalid_order/);
    }
    const lines=Array.from({length:99},(_,i)=>({...tube,item_id:'pop-'+i.toString(16).padStart(24,'0'),quantity:100}));
    assert.equal((await begin({lines})).order.total_cents,3961395);
    await assert.rejects(begin({lines:[...lines,tube]}),/invalid_order/);
  });

  await t.test('existing payment RPC validates net subtotal, tax, total and hash, then records payment once',async()=>{
    const {order:o}=await begin({rate:'b'.repeat(64),round:true,lines:[tube,second]});
    await db.query('select public.plant_attach_cart_session($1,$2)',[o.id,'cs_inclusive']);
    const event = (patch={}) => {
      const eventOrder={...o,...patch};
      return one(`select public.plant_apply_cart_checkout_event('evt_inclusive',$1,'cs_inclusive','pi_test','paid',
        $2,$3,$4,'aud',false,$5,'Customer',null,null,'{"address":{"country":"AU"}}'::jsonb) result`,
        [o.id,eventOrder.total_cents,eventOrder.subtotal_cents,eventOrder.tax_cents,eventOrder.cart_hash]);
    };
    for(const patch of [{subtotal_cents:o.total_cents},{total_cents:1},{tax_cents:199},{cart_hash:'0'.repeat(64)}]){
      await assert.rejects(event(patch),/payment_mismatch/);
    }
    assert.deepEqual(await event(),{duplicate:false,status:'paid'});
    assert.deepEqual(await event(),{duplicate:true,status:'paid'});
    const retry=await begin({id:o.request_id,round:true,lines:[second,tube]});
    assert.equal(retry.order.status,'paid');
    assert.equal(retry.order.stripe_session_id,'cs_inclusive');
    assert.deepEqual(retry.order.line_items,o.line_items);
  });

  await t.test('only the service role can execute; v2/v3 quotas are shared and retries remain free',async()=>{
    const role = (await db.query(`select prosecdef,
      has_function_privilege('anon',oid,'EXECUTE') as anon,
      has_function_privilege('authenticated',oid,'EXECUTE') as staff,
      has_function_privilege('service_role',oid,'EXECUTE') as backend
      from pg_proc where proname='plant_begin_inclusive_cart_order'`)).rows;
    assert.deepEqual(role,[{prosecdef:false,anon:false,staff:false,backend:true}]);
    const rate='c'.repeat(64),id=randomUUID(),first=await begin({id,rate});
    await cart(randomUUID(),rate);
    for(let i=2;i<12;i++)await begin({rate});
    await assert.rejects(begin({rate}),/rate_limited/);
    assert.deepEqual(await begin({id,rate}),first);
    assert.equal((await begin({rate,live:true})).order.stripe_livemode,true);
  });

  const pending=await begin({lines:[tube,second],rate:'d'.repeat(64)});
  await db.query('select public.plant_attach_cart_session($1,$2)',[pending.order.id,'cs_v3_pending']);
  const historical=()=>one('select jsonb_agg(to_jsonb(o)-\'pricing_version\' order by id) result from public.plant_cart_orders o');
  const before=await historical();
  await db.exec('reset role');
  await db.exec(migration('20261221081000_plant_cart_pricing_v4.sql'));
  await db.exec('set role service_role');
  const v4=({id=randomUUID(),lines=[tube],fulfilment='post',rate='e'.repeat(64),round=false}={})=>
    one("select public.plant_begin_inclusive_cart_order_v4($1,$2,$3,$4,false,'txr_fixture',$5) result",
      [id,JSON.stringify(lines),fulfilment,rate,round]);
  const settle=(o,key)=>one("select public.plant_apply_cart_checkout_event($1,$2,$3,'pi_paid','paid',$4,$5,$6,'aud',false,$7,'Customer',null,null,'{\"address\":{\"country\":\"AU\"}}'::jsonb) result",
    ['evt_'+key,o.id,key,o.total_cents,o.subtotal_cents,o.tax_cents,o.cart_hash]);

  await t.test('v4 preserves historical rows and settles pending v3 sessions at their original amount',async()=>{
    assert.deepEqual(await historical(),before);
    const retry=()=>begin({id:pending.order.request_id,lines:[tube,second]});
    const {order:o}=await retry();
    assert.equal(o.pricing_version,null);
    assert.deepEqual([o.stripe_session_id,o.total_cents,o.tax_cents],['cs_v3_pending',2195,199]);
    assert.deepEqual(await settle(o,'cs_v3_pending'),{duplicate:false,status:'paid'});
    assert.equal((await retry()).order.status,'paid');
    for(const id of [oldId,cartId,pending.order.request_id])await assert.rejects(v4({id}),/request_id_conflict/);
  });

  await t.test('v4 prices both pot sizes, preserves shipping, and settles once for either rounding setting',async()=>{
    for(const round of [false,true]){
      const lines=[{...tube,quantity:3,unit_price_cents:400,tax_cents:1},pot];
      const mixed=await v4({lines,round,fulfilment:'pickup'});
      assert.equal(mixed.version,4);assert.equal(mixed.order.pricing_version,4);
      assert.equal(mixed.order.tax_mode,'au_gst_inclusive');
      assert.deepEqual(mixed.order.line_items.map(l=>[l.unit_price_cents,l.quantity,l.tax_cents]),[[440,3,120],[2200,2,400]]);
      assert.deepEqual([mixed.order.subtotal_cents,mixed.order.tax_cents,mixed.order.total_cents],[5200,520,5720]);
      await assert.rejects(v4({lines,round}),/invalid_order/);
      const id=randomUUID(),posted=await v4({id,lines:[second,tube],round});
      assert.deepEqual(await v4({id,lines:[tube,second],round}),posted);
      await assert.rejects(v4({id,lines:[tube,second],round:!round}),/request_id_conflict/);
      await assert.rejects(begin({id,lines:[tube,second],round}),/request_id_conflict/);
      await assert.rejects(cart(id),/request_id_conflict/);
      await assert.rejects(legacy(id),/request_id_conflict/);
      const o=posted.order,session='cs_v4_'+round;
      assert.deepEqual([o.shipping_cents,o.shipping_gst_cents,o.subtotal_cents,o.tax_cents,o.total_cents],[1268,127,2068,207,2275]);
      await db.query('select public.plant_attach_cart_session($1,$2)',[o.id,session]);
      assert.deepEqual(await settle(o,session),{duplicate:false,status:'paid'});
      assert.deepEqual(await settle(o,session),{duplicate:true,status:'paid'});
    }
  });

  await t.test('v4 is service-only and shares the previous cart quotas without counting retries',async()=>{
    const access=await one("select jsonb_build_array(prosecdef,has_function_privilege('anon',oid,'EXECUTE'),has_function_privilege('authenticated',oid,'EXECUTE'),has_function_privilege('service_role',oid,'EXECUTE')) result from pg_proc where proname='plant_begin_inclusive_cart_order_v4'");
    assert.deepEqual(access,[false,false,false,true]);
    const rate='f'.repeat(64),id=randomUUID(),first=await v4({id,rate});
    await cart(randomUUID(),rate);await begin({rate});
    for(let i=3;i<12;i++)await v4({rate});
    await assert.rejects(v4({rate}),/rate_limited/);
    assert.deepEqual(await v4({id,rate}),first);
  });
});
