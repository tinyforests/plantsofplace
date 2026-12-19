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
});
