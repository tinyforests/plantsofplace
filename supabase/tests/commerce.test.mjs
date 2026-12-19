import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createCommerceHandler, createWebhookHandler, validatePurchase, validateCartPurchase, validateGstTaxRate, checkoutParameters, cartCheckoutParameters, sessionOutcome, safeDiagnostic, checkoutUrlDiagnostic } from '../functions/_shared/commerce.js';
const { PurchaseController, orderTotalCents } = createRequire(import.meta.url)('../../purchase.js');
const offers = JSON.parse(fs.readFileSync(new URL('../functions/_shared/offers.json', import.meta.url)));
const catalogue = JSON.parse(fs.readFileSync(new URL('../../data/email-species.json', import.meta.url))).taxa;
const config = { enabled: true, webhookReady: true, liveMode: false, gstTaxRateId:'txr_fixture', siteUrl: 'https://plantsofplace.com', origins: ['https://plantsofplace.com'], integrationIdentifier: 'plants-of-place-jygixrma' };
const gstRate={id:config.gstTaxRateId,object:'tax_rate',active:true,country:'AU',tax_type:'gst',percentage:10,inclusive:false,display_name:'GST',livemode:false};
const tube = offers.find(o => o.size === 'tubestock');
const pot = offers.find(o => o.size === '14cm');
function fixture() {
  const orders = new Map(), sessions = new Map(), events = new Set();
  const calls = { created: 0, applied: 0 };
  const getOrder = async id => [...orders.values()].find(o => o.id === id);
  const applyEvent = async e => { if(events.has(e.eventId))return; events.add(e.eventId);calls.applied++;const o=await getOrder(e.orderId);if(o.status!=='paid')o.status=e.outcome; };
  const attachSession = async (id,sessionId) => { (await getOrder(id)).stripe_session_id=sessionId; };
  const db = {
    async findReturnOrder(sessionId,liveMode){return [...orders.values()].find(o=>o.stripe_session_id===sessionId&&o.stripe_livemode===liveMode)},
    async beginCartOrder(p, _rateKey, live, taxRateId=config.gstTaxRateId) {
      const lineItems=p.items.map(({offer,quantity})=>({item_id:offer.itemId,scientific_name:offer.scientificName,plant_size:offer.size,quantity,
        unit_price_cents:offer.basePriceCents,unit_gst_cents:offer.taxCents,subtotal_cents:offer.basePriceCents*quantity,tax_cents:offer.taxCents*quantity,total_cents:offer.priceCents*quantity}));
      if(orders.has(p.requestId)){
        const existing=orders.get(p.requestId);
        if(JSON.stringify(existing.line_items)!==JSON.stringify(lineItems)||existing.fulfilment!==p.fulfilment)throw new Error('Conflict');
        return {version:2,order:existing};
      }
      const shipping=p.fulfilment==='post'?1268:0;
      const subtotal=lineItems.reduce((n,l)=>n+l.subtotal_cents,0)+shipping;
      const tax=lineItems.reduce((n,l)=>n+l.tax_cents,0)+Math.round(shipping/10);
      const order={id:randomUUID(),request_id:p.requestId,line_items:lineItems,cart_hash:createHash('sha256').update(JSON.stringify(lineItems)+p.fulfilment).digest('hex'),
        shipping_cents:shipping,subtotal_cents:subtotal,tax_cents:tax,total_cents:subtotal+tax,stripe_tax_rate_id:taxRateId,fulfilment:p.fulfilment,
        stripe_livemode:live,status:'pending',stripe_session_id:null,created_at:new Date().toISOString()};
      orders.set(p.requestId,order);return {version:2,order};
    },
    attachCartSession:attachSession,attachSession,getCartOrder:getOrder,getOrder,applyCartEvent:applyEvent,applyEvent
  };
  const stripe = {
    async createSession(params, key) {
      calls.created++;
      calls.lastParameters=params;
      assert.equal(params.ui_mode, 'hosted_page'); assert.equal(params.origin_context, 'web');
      assert.equal(params.payment_method_types, undefined); assert.equal(params.automatic_tax, undefined);
      assert.equal(params.shipping_options,undefined);
      for(const line of params.line_items){assert.deepEqual(line.tax_rates,[config.gstTaxRateId]);assert.equal(line.price_data.tax_behavior,'exclusive');}
      assert.match(key, /^pop-(?:preorder|cart)-/); assert.match(params.integration_identifier, /-[a-z]{8}$/);
      const id = 'cs_test_' + params.client_reference_id.replaceAll('-', '');
      const subtotal=params.line_items.reduce((sum,line)=>sum+line.quantity*line.price_data.unit_amount,0);
      const tax=params.line_items.reduce((sum,line)=>sum+Math.round(line.quantity*line.price_data.unit_amount/10),0);
      const session = { id, mode: 'payment', currency: 'aud', livemode: false, client_reference_id: params.client_reference_id,
        metadata: params.metadata, amount_total: subtotal+tax,amount_subtotal:subtotal,total_details:{amount_tax:tax,amount_discount:0,amount_shipping:0},
        payment_status: 'unpaid', status: 'open', url: 'https://checkout.stripe.com/g/pay/' + id };
      sessions.set(id, session); return session;
    },
    async retrieveSession(id) { return sessions.get(id); },
    async retrieveTaxRate() { return {...gstRate}; },
    async verifyEvent(body, signature) { if(signature!=='valid')throw new Error('Bad signature'); return JSON.parse(body); }
  };
  return { db, stripe, orders, sessions, calls, handler: createCommerceHandler({ offers, db, stripe, config, hashClient: async () => 'hash' }) };
}
const post = body => new Request('https://example.supabase.co/functions/v1/plant-commerce', { method:'POST', headers:{ origin:config.siteUrl,'content-type':'application/json'}, body:JSON.stringify(body) });
const purchase = (offer=tube, fulfilment='post') => ({ itemId:offer.itemId, quantity:2, fulfilment, requestId:randomUUID() });

test('checkout diagnostics retain only safe error classification, never raw messages, bodies or credentials', () => {
  const result=safeDiagnostic({type:'StripePermissionError',code:'permission_denied',statusCode:403,
    message:'customer@example.invalid rk_live_private',raw:{secret:'whsec_private'},headers:{Authorization:'private'}},'retrieve_tax_rate');
  assert.deepEqual(result,{phase:'retrieve_tax_rate',type:'StripePermissionError',code:'permission_denied',status:403});
  assert.equal(safeDiagnostic({type:'rk_live_private',code:'customer@example.invalid',statusCode:999},'begin_order').code,undefined);
  assert.equal(safeDiagnostic({type:'rk_live_private'},'begin_order').type,undefined);
  assert.equal(safeDiagnostic({code:'23514'},'begin_order').code,'23514');
});
test('redirect diagnostics retain shape only, never session tokens, query values or fragments',()=>{
  const data=checkoutUrlDiagnostic('https://checkout.stripe.com/pay/cs_test_privateToken?email=private@example.invalid#privateFragment');
  assert.equal(data.hostname,'checkout.stripe.com');assert.equal(data.pathPrefix,'/pay/');assert.equal(data.pathSegments,2);
  assert.equal(data.sessionSegmentUnderscores,2);assert.ok(!JSON.stringify(data).includes('private'));
});

test('trusted catalogue has 340 exact taxa and 680 stable priced preorder offers', () => {
  assert.equal(offers.length,680);assert.equal(new Set(offers.map(o=>o.itemId)).size,680);
  assert.equal(new Set(offers.map(o=>o.scientificName)).size,340);
  assert.deepEqual([...new Set(offers.map(o=>o.scientificName))].sort(),catalogue.map(t=>t.scientificName).sort());
  for(const o of offers){assert.equal(o.preorder,true);assert.equal(o.priceCents,o.size==='tubestock'?440:2200);assert.equal(o.basePriceCents,o.size==='tubestock'?400:2000);assert.equal(o.taxCents,o.size==='tubestock'?40:200);if(o.size==='14cm')assert.deepEqual(o.fulfilment,['pickup']);}
});
test('tampered prices, item IDs, postage, quantity and fulfilment fail before payment', async () => {
  for(const body of [{...purchase(),priceCents:1},{...purchase(),shipping:0},{...purchase(),quantity:0},{...purchase(),quantity:101},{...purchase(),quantity:1.5},{...purchase(),quantity:'2'},{...purchase(),itemId:'unknown'},purchase(pot,'post'),{...purchase(),requestId:'x'}]){
    const f=fixture();const response=await f.handler(post(body));assert.ok(response.status>=400);assert.equal(f.calls.created,0);assert.equal(f.orders.size,0);
  }
});
test('GET exact match exposes only preorder offers; disabled configuration fails closed', async () => {
  const f=fixture();const response=await f.handler(new Request('https://api.invalid/?plant='+encodeURIComponent(tube.scientificName)));
  const data=await response.json();assert.equal(data.offers.length,2);assert.equal(data.postageCents,1395);assert.equal(data.postageBaseCents,1268);assert.equal(data.postageTaxCents,127);assert.ok(!JSON.stringify(data).includes('customer_email'));
  assert.equal((await (await f.handler(new Request('https://api.invalid/?plant=unknown'))).json()).offers.length,0);
  const disabled=createCommerceHandler({offers,db:f.db,stripe:f.stripe,config:{...config,enabled:false},hashClient:async()=>''});
  assert.equal((await disabled(post(purchase()))).status,503);assert.equal(f.calls.created,0);
  assert.deepEqual(await (await disabled(new Request('https://api.invalid/?plant=x'))).json(),{enabled:false,offers:[],postageCents:null});
});
test('server prices postage once and pickup at zero, then reuses the same session on retry', async () => {
  for(const [offer,mode,total] of [[tube,'post',2275],[tube,'pickup',880],[pot,'pickup',4400]]){
    const f=fixture(),body=purchase(offer,mode);const response=await f.handler(post(body));assert.equal(response.status,200);
    const data=await response.json();assert.match(data.url,/^https:\/\/checkout.stripe.com\/[cg]\/pay\/cs_/);
    assert.deepEqual(Object.keys(data),['url']);const order=[...f.orders.values()][0];assert.equal(order.total_cents,total);
    const parameters=cartCheckoutParameters(order,config.siteUrl,config.integrationIdentifier);
    assert.ok(parameters.line_items[0].price_data.product_data.name.includes('(preorder)'));
    assert.equal(parameters.success_url,config.siteUrl+'/thank-you.html?session_id={CHECKOUT_SESSION_ID}');
    assert.match(parameters.cancel_url,/checkout=cancelled$/);
    assert.equal(parameters.shipping_address_collection?.allowed_countries[0],mode==='post'?'AU':undefined);
    assert.equal(parameters.line_items.length,mode==='post'?2:1);
    if(mode==='post'){assert.equal(parameters.line_items[1].price_data.unit_amount,1268);assert.equal(parameters.line_items[1].quantity,1);}
    const retry=await f.handler(post(body));assert.equal(retry.status,200);assert.equal(f.calls.created,1);assert.equal(f.orders.size,1);
  }
});
test('GST configuration fails closed for wrong country, mode, percentage, type, display, active or inclusive status',async()=>{
  validateGstTaxRate(gstRate,config.gstTaxRateId,false);
  for(const changed of [{country:'NZ'},{livemode:true},{percentage:9},{tax_type:'sales_tax'},{display_name:'Tax'},{active:false},{inclusive:true},{id:'txr_other'}]){
    const f=fixture();f.stripe.retrieveTaxRate=async()=>({...gstRate,...changed});
    assert.equal((await f.handler(post(purchase()))).status,503);assert.equal(f.calls.created,0);assert.equal(f.orders.size,0);
  }
});
test('Dashboard manual GST rates may have null type but must retain every explicit GST control', async () => {
  const dashboardRate = {...gstRate,tax_type:null,rate_type:'percentage',effective_percentage:10};
  validateGstTaxRate(dashboardRate,config.gstTaxRateId,false);
  const f=fixture();f.stripe.retrieveTaxRate=async()=>dashboardRate;
  assert.equal((await f.handler(post({...purchase(),quantity:3}))).status,200);
  assert.equal([...f.sessions.values()][0].amount_total,2715);
  for(const changed of [{country:'NZ'},{percentage:0},{percentage:9},{display_name:'Tax'},
    {livemode:true},{inclusive:true},{active:false},{id:'txr_other'},{tax_type:'sales_tax'},{tax_type:'vat'},{tax_type:undefined}]) {
    assert.throws(()=>validateGstTaxRate({...dashboardRate,...changed},config.gstTaxRateId,false));
  }
});
test('three posted tubes charge 27.15 including 2.47 GST; shipping GST is rounded once',async()=>{
  const f=fixture();const body={...purchase(),quantity:3};assert.equal((await f.handler(post(body))).status,200);
  const order=[...f.orders.values()][0];assert.equal(order.subtotal_cents,2468);assert.equal(order.tax_cents,247);assert.equal(order.total_cents,2715);
});
test('real PurchaseController, trusted offers, database and Stripe agree on gross checkout totals', async () => {
  for (const [size, quantity, fulfilment, expected] of [['tubestock', 3, 'post', 2715], ['14cm', 2, 'pickup', 4400]]) {
    const f = fixture();
    const redirected = [];
    const controller = new PurchaseController({
      endpoint: 'https://example.supabase.co/functions/v1/plant-commerce',
      makeId: randomUUID,
      fetcher: (url, options) => f.handler(new Request(url, {
        ...options, headers: { ...options.headers, Origin: config.siteUrl }
      })),
      onRedirect: url => redirected.push(url)
    });
    controller.setCatalogue(catalogue);
    await controller.selectPlant({ scientificName: tube.scientificName });
    assert.equal(controller.state.status, 'ready');
    assert.equal(controller.state.offers.length, 2);
    controller.choose('size', size);
    controller.choose('quantity', String(quantity));
    await controller.addToCart();
    controller.chooseFulfilment(fulfilment);
    assert.equal(orderTotalCents(controller.state), expected);
    assert.equal(await controller.checkout(), true);
    assert.equal(redirected.length, 1);
    assert.equal([...f.orders.values()][0].total_cents, expected);
    assert.equal([...f.sessions.values()][0].amount_total, expected);
    if (size === '14cm') {
      controller.chooseFulfilment('post');
      assert.equal(controller.state.fulfilment, 'pickup');
      assert.equal(orderTotalCents(controller.state), 4400);
      assert.equal(f.calls.created, 1);
      assert.equal((await f.handler(post({ ...purchase(pot, 'post'), quantity }))).status, 409);
      assert.equal(f.calls.created, 1);
    }
  }
});
test('real multi-species cart and Stripe agree on one 13.95 postage charge and mixed-cart pickup',async()=>{
  const other=offers.find(o=>o.size==='tubestock'&&o.scientificName!==tube.scientificName);
  for(const [secondOffer,expected,mode] of [[other,3595,'post'],[pot,5720,'pickup']]) {
    const f=fixture();let redirected=0;
    const controller=new PurchaseController({endpoint:'https://example.supabase.co/functions/v1/plant-commerce',makeId:randomUUID,
      fetcher:(url,options)=>f.handler(new Request(url,{...options,headers:{...options.headers,Origin:config.siteUrl}})),onRedirect:()=>redirected++});
    controller.setCatalogue(catalogue);
    for(const [offer,quantity] of [[tube,3],[secondOffer,2]]) {
      await controller.selectPlant({scientificName:offer.scientificName});controller.choose('size',offer.size);controller.choose('quantity',String(quantity));await controller.addToCart();
    }
    controller.chooseFulfilment(mode);assert.equal(controller.state.cart.length,2);assert.equal(orderTotalCents(controller.state),expected);
    assert.equal(await controller.checkout(),true);assert.equal(redirected,1);
    const order=[...f.orders.values()][0],session=[...f.sessions.values()][0];
    assert.equal(order.line_items.length,2);assert.equal(order.total_cents,expected);assert.equal(session.amount_total,expected);
    assert.equal(session.metadata.order_version,'2');assert.equal(session.metadata.cart_hash,order.cart_hash);
    assert.equal(f.calls.lastParameters.line_items.length,mode==='post'?3:2);
  }
});
test('cart validation rejects duplicate/tampered/oversized lines and respects the 100 Stripe line maximum',async()=>{
  const items=offers.filter(o=>o.size==='tubestock').slice(0,99).map(o=>({itemId:o.itemId,quantity:1}));
  const body={items,fulfilment:'post',requestId:randomUUID()};
  const f=fixture();assert.equal((await f.handler(post(body))).status,200);assert.equal(f.calls.lastParameters.line_items.length,100);
  assert.equal([...f.orders.values()][0].total_cents,44955);
  for(const invalid of [[],[items[0],items[0]],[{...items[0],priceCents:1}],[{...items[0],quantity:101}],items.concat(items[0])]) {
    const g=fixture();assert.equal((await g.handler(post({...body,items:invalid,requestId:randomUUID()}))).status,400);assert.equal(g.calls.created,0);
  }
  const g=fixture();assert.equal((await g.handler(post({...body,items:[items[0],{itemId:pot.itemId,quantity:1}]}))).status,409);
});
test('old unmatched request cannot bypass Stripe idempotency retention; foreign redirect is rejected', async () => {
  const f=fixture(),body=purchase();await f.db.beginCartOrder(validateCartPurchase(body,offers),'hash',false);
  const order=[...f.orders.values()][0];order.created_at='2020-01-01T00:00:00Z';assert.equal((await f.handler(post(body))).status,409);assert.equal(f.calls.created,0);
  const g=fixture();const original=g.stripe.createSession;g.stripe.createSession=async(...args)=>({...await original(...args),url:'https://attacker.invalid/'});
  assert.equal((await g.handler(post(purchase()))).status,409);
});
test('expired orders permit an explicit fresh retry while paid and failed orders retain the finished guard',async()=>{
  for(const [status,code] of [['expired','checkout_expired'],['paid','checkout_already_finished'],['failed','checkout_already_finished']]) {
    const f=fixture(),body=purchase();
    const {order}=await f.db.beginCartOrder(validateCartPurchase(body,offers),'hash',false);
    order.status=status;
    const response=await f.handler(post(body));
    assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:code});
    assert.equal(f.calls.created,0);assert.equal(f.orders.size,1);
  }
});
test('hosted checkout accepts observed g and legacy c routes, while rejecting arbitrary Stripe paths',async()=>{
  for(const [prefix,status] of [['c',200],['g',200],['x',409]]) {
    const f=fixture(),original=f.stripe.createSession;
    f.stripe.createSession=async(...args)=>{const session=await original(...args);return {...session,url:session.url.replace('/g/pay/','/'+prefix+'/pay/')};};
    assert.equal((await f.handler(post(purchase()))).status,status);
  }
});
test('webhook verifies signature, ignores foreign app, waits for actual paid status, and deduplicates', async () => {
  const f=fixture();await f.handler(post(purchase()));const order=[...f.orders.values()][0],session=[...f.sessions.values()][0];
  const webhook=createWebhookHandler({db:f.db,stripe:f.stripe,config});
  const event={id:'evt_first',type:'checkout.session.completed',livemode:false,data:{object:structuredClone(session)}};
  const request=(e,sig='valid')=>new Request('https://api.invalid/webhook',{method:'POST',headers:{'stripe-signature':sig},body:JSON.stringify(e)});
  assert.equal((await webhook(request(event,'bad'))).status,400);assert.equal(f.calls.applied,0);
  const foreign=structuredClone(event);foreign.data.object.metadata.application='other';assert.equal((await webhook(request(foreign))).status,200);assert.equal(f.calls.applied,0);
  assert.equal((await webhook(request(event))).status,200);assert.equal(order.status,'pending');
  session.payment_status='paid';session.status='complete';session.customer_details={name:'Example',email:'example@example.invalid'};
  session.collected_information={shipping_details:{name:'Example',address:{country:'AU',line1:'Example street'}}};
  const paid={...event,id:'evt_paid',type:'checkout.session.async_payment_succeeded'};
  assert.equal((await webhook(request(paid))).status,200);assert.equal(order.status,'paid');
  assert.equal((await webhook(request(paid))).status,200);assert.equal(f.calls.applied,2);
  const hash=session.metadata.cart_hash;session.metadata.cart_hash='0'.repeat(64);
  assert.equal((await webhook(request({...paid,id:'evt_wrong_cart'}))).status,500);assert.equal(f.calls.applied,2);session.metadata.cart_hash=hash;
  session.total_details.amount_tax=0;assert.equal((await webhook(request({...paid,id:'evt_wrong_tax'}))).status,500);assert.equal(f.calls.applied,2);
  session.amount_total=1;assert.equal((await webhook(request({...paid,id:'evt_tampered'}))).status,500);assert.equal(f.calls.applied,2);
});
test('legacy retries and unversioned webhooks keep historical prices and never use cart persistence',async()=>{
  const f=fixture(),body=purchase();body.quantity=3;
  const old={id:randomUUID(),request_id:body.requestId,item_id:tube.itemId,scientific_name:tube.scientificName,plant_size:'tubestock',quantity:3,
    unit_price_cents:400,shipping_cents:1695,subtotal_cents:2895,tax_cents:290,total_cents:3185,stripe_tax_rate_id:config.gstTaxRateId,
    fulfilment:'post',stripe_livemode:false,status:'pending',stripe_session_id:null,created_at:new Date().toISOString()};
  f.orders.set(body.requestId,old);f.db.beginCartOrder=async()=>({version:1,order:old});
  f.db.attachCartSession=async()=>{throw new Error('Unexpected cart persistence');};
  assert.equal((await f.handler(post(body))).status,200);assert.equal(f.calls.lastParameters.line_items[1].price_data.unit_amount,1695);
  assert.equal(f.calls.lastParameters.metadata.order_version,undefined);assert.equal((await f.handler(post(body))).status,200);assert.equal(f.calls.created,1);
  const session=[...f.sessions.values()][0];session.payment_status='paid';session.status='complete';session.collected_information={shipping_details:{address:{country:'AU'}}};
  f.db.getCartOrder=async()=>{throw new Error('Unexpected cart lookup');};f.db.applyCartEvent=async()=>{throw new Error('Unexpected cart payment');};
  const webhook=createWebhookHandler({db:f.db,stripe:f.stripe,config});
  const event={id:'evt_legacy',type:'checkout.session.completed',livemode:false,data:{object:session}};
  const response=await webhook(new Request('https://api.invalid/webhook',{method:'POST',headers:{'stripe-signature':'valid'},body:JSON.stringify(event)}));
  assert.equal(response.status,200);assert.equal(old.status,'paid');assert.equal(old.total_cents,3185);
});
test('positive-price orders never treat no_payment_required as paid; expired and failed remain unpaid', () => {
  assert.equal(sessionOutcome({payment_status:'no_payment_required',status:'complete'},'checkout.session.completed'),'pending');
  assert.equal(sessionOutcome({payment_status:'unpaid',status:'expired'},'checkout.session.expired'),'expired');
  assert.equal(sessionOutcome({payment_status:'unpaid',status:'complete'},'checkout.session.async_payment_failed'),'failed');
});

test('return page reads only verified recorded orders, exposes no PII, and cannot mark paid',async()=>{
  const f=fixture();await f.handler(post(purchase(tube,'pickup')));const order=[...f.orders.values()][0];const session=order.stripe_session_id;
  const status=async id=>{const response=await f.handler(new Request('https://api.invalid/?return=1',{method:'POST',headers:{origin:config.siteUrl,'content-type':'application/json'},body:JSON.stringify({sessionId:id})}));return {status:response.status,body:await response.json()}};
  assert.deepEqual((await status(session)).body,{status:'pending'});
  assert.equal((await status('cs_live_abcdefghijklmnopqrstuvwxyz')).status,400);
  assert.deepEqual((await status('cs_test_abcdefghijklmnopqrstuvwxyz')).body,{status:'unknown'});
  assert.equal(f.calls.applied,0);
  order.status='paid';order.customer_email='private@example.invalid';order.customer_name='Private name';order.shipping_details={address:'Private address'};
  const data=(await status(session)).body;assert.equal(data.status,'paid');assert.equal(data.fulfilment,'pickup');assert.equal(data.totalCents,880);assert.equal(data.items.length,1);assert.equal(data.requestId,order.request_id);
  assert.doesNotMatch(JSON.stringify(data),/Private|private@example|stripe_session|customer|address/);assert.equal(f.calls.applied,0);
});
