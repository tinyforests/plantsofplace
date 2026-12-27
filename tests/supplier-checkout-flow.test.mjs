import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCommerceHandler } from '../supabase/functions/_shared/commerce.js';
const runtime = readFileSync(new URL('../supabase/functions/_shared/runtime.ts', import.meta.url),'utf8');
assert.doesNotMatch(runtime,/rpc\/plant_begin_order['"]/);
assert.match(runtime,/rpc\/plant_begin_supplier_cart_order_v4/);
assert.match(runtime,/unit_price_cents: item.offer.priceCents/);
const offers = JSON.parse(readFileSync(new URL('../supabase/functions/_shared/offers.json', import.meta.url)));
const rateId='txr_mock';
const requestId='01234567-89ab-4000-8000-0123456789ab';
const sample=['greenlink','plantmark','kuranga'].map(s=>offers.find(o=>o.supplier===s));
const origin='https://plantsofplace.com';
const endpoint='https://example.test/functions/v1/plant-commerce';
const config={enabled:true,webhookReady:true,origins:[origin],siteUrl:origin,liveMode:false,gstTaxRateId:rateId,integrationIdentifier:'mock'};
let calls=0, stripeCalls=0, attached=0, incorrectlyPrice=false, lastPurchase, lastParams;
const db={
  async beginCartOrder(purchase,rateKey,liveMode,taxRateId) {
    calls++; lastPurchase=purchase;
    const line_items=purchase.items.map(({offer,quantity})=>({item_id:offer.itemId,scientific_name:offer.scientificName,plant_size:offer.size,quantity,unit_price_cents:offer.priceCents}));
    const correct=line_items.reduce((n,l)=>n+l.quantity*l.unit_price_cents, purchase.fulfilment==='post'?1395:0);
    const total=incorrectlyPrice?correct-1100:correct;
    return {version:4,order:{id:requestId,fulfilment:purchase.fulfilment,line_items,cart_hash:'test',pricing_version:4,tax_mode:'au_gst_inclusive',stripe_tax_rate_id:taxRateId,stripe_livemode:liveMode,status:'pending',created_at:new Date().toISOString(),total_cents:total,tax_cents:Math.round(total/11),subtotal_cents:total-Math.round(total/11)}};
  },
  async attachCartSession(){attached++;}
};
const stripe={
  async retrieveTaxRate(){return {id:rateId,object:'tax_rate',active:true,country:'AU',tax_type:'gst',percentage:10,inclusive:true,display_name:'GST',livemode:false};},
  async createSession(p){stripeCalls++;lastParams=p;const total=p.line_items.reduce((n,l)=>n+l.quantity*l.price_data.unit_amount,0);return {id:'cs_test_mock123',mode:'payment',currency:'aud',livemode:false,client_reference_id:p.client_reference_id,metadata:p.metadata,amount_subtotal:total,amount_total:total,total_details:{amount_tax:Math.round(total/11),amount_discount:0,amount_shipping:0},status:'open',url:'https://checkout.stripe.com/c/pay/cs_test_mock123'};}
};
const handle=createCommerceHandler({offers,db,stripe,config,hashClient:async()=> 'b'.repeat(64)});
const post=body=>handle(new Request(endpoint,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}));
const base={pricingVersion:4,requestId,fulfilment:'pickup'};
let res=await post({...base,items:sample.map((offer,i)=>({itemId:offer.itemId,quantity:i===0?2:1}))});
assert.equal(res.status,200);
assert.deepEqual(lastParams.line_items.map(l=>l.price_data.unit_amount).sort((a,b)=>a-b),[440,2200,3300]);
assert.ok(lastParams.line_items.every(l=>l.price_data.tax_behavior==='inclusive'));
assert.equal(lastParams.line_items.reduce((n,l)=>n+l.quantity*l.price_data.unit_amount,0),6380);
assert.equal(lastParams.metadata.order_version,'4');
assert.equal(lastPurchase.items.length,3);
res=await post({...base,itemId:sample[2].itemId,quantity:1});
assert.equal(res.status,200);
assert.equal(lastParams.line_items[0].price_data.unit_amount,3300);
assert.equal(lastPurchase.items[0].offer.supplier,'kuranga');
res=await post({...base,items:[{itemId:sample[2].itemId,quantity:1,unit_price_cents:2200}]});
assert.equal(res.status,400);
res=await post({...base,itemId:'pop-000000000000000000000000',quantity:1});
assert.equal(res.status,409);
res=await post({...base,fulfilment:'post',itemId:sample[2].itemId,quantity:1});
assert.equal(res.status,409);
assert.equal(calls,2);assert.equal(stripeCalls,2);assert.equal(attached,2);
incorrectlyPrice=true;
res=await post({...base,itemId:sample[2].itemId,quantity:1});
assert.equal(res.status,503);assert.equal(stripeCalls,2);assert.equal(attached,2);
for(const offer of sample){res=await handle(new Request(endpoint+'?plant='+encodeURIComponent(offer.scientificName)));assert.equal(res.status,200);assert.ok((await res.json()).offers.some(o=>o.itemId===offer.itemId&&o.priceCents===offer.priceCents));}
console.log('PASS: new cart and single-plant checkout, all three inclusive prices, retired IDs, price forgery, pickup-only, mismatched DB total rejects before Stripe; no legacy creation adapter and no live Stripe calls.');
