import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createCommerceHandler, createWebhookHandler, validateCartPurchase, validateGstTaxRate, cartCheckoutParameters, sessionOutcome, safeDiagnostic, checkoutUrlDiagnostic } from '../functions/_shared/commerce.js';
const { PurchaseController, orderTotalCents } = createRequire(import.meta.url)('../../purchase.js');
const offers = JSON.parse(fs.readFileSync(new URL('../functions/_shared/offers.json', import.meta.url)));
const catalogue = JSON.parse(fs.readFileSync(new URL('../../data/email-species.json', import.meta.url))).taxa;
const config = { enabled: true, webhookReady: true, liveMode: false, gstTaxRateId:'txr_fixture', siteUrl: 'https://plantsofplace.com', origins: ['https://plantsofplace.com'], integrationIdentifier: 'plants-of-place-jygixrma' };
const gstRate={id:config.gstTaxRateId,object:'tax_rate',active:true,country:'AU',tax_type:'gst',percentage:10,inclusive:true,display_name:'GST',livemode:false};
const tube = offers.find(o => o.size === 'tubestock');
const pot = offers.find(o => o.size === '14cm');
function fixture(rateId=config.gstTaxRateId) {
  const orders = new Map(), sessions = new Map(), events = new Set();
  const calls = { created: 0, applied: 0 };
  const getOrder = async id => [...orders.values()].find(o => o.id === id);
  const applyEvent = async e => {
    if(events.has(e.eventId))return;
    const o=await getOrder(e.orderId);
    assert.equal(e.subtotalCents,o.subtotal_cents);
    assert.equal(e.taxCents,o.tax_cents);
    assert.equal(e.totalCents,o.total_cents);
    events.add(e.eventId);calls.applied++;calls.lastEvent=e;
    if(o.status!=='paid')o.status=e.outcome;
  };
  const attachSession = async (id,sessionId) => { (await getOrder(id)).stripe_session_id=sessionId; };
  const db = {
    async findReturnOrder(sessionId,liveMode){return [...orders.values()].find(o=>o.stripe_session_id===sessionId&&o.stripe_livemode===liveMode)},
    async beginCartOrder(p, _rateKey, live, taxRateId=config.gstTaxRateId) {
      const lineItems=p.items.map(({offer,quantity})=>{
        const gross=offer.priceCents*quantity, tax=Math.round(gross/11);
        return {item_id:offer.itemId,scientific_name:offer.scientificName,plant_size:offer.size,quantity,
          unit_price_cents:offer.priceCents,unit_gst_cents:offer.taxCents,subtotal_cents:gross-tax,tax_cents:tax,total_cents:gross,round_per_order:false};
      });
      if(orders.has(p.requestId)){
        const existing=orders.get(p.requestId);
        if(JSON.stringify(existing.line_items)!==JSON.stringify(lineItems)||existing.fulfilment!==p.fulfilment)throw new Error('Conflict');
        return {version:4,order:existing};
      }
      const shipping=p.fulfilment==='post'?1268:0,shippingTax=p.fulfilment==='post'?127:0;
      const subtotal=lineItems.reduce((n,l)=>n+l.subtotal_cents,0)+shipping;
      const tax=lineItems.reduce((n,l)=>n+l.tax_cents,0)+shippingTax;
      const order={id:randomUUID(),request_id:p.requestId,line_items:lineItems,cart_hash:createHash('sha256').update(JSON.stringify(lineItems)+p.fulfilment).digest('hex'),
        pricing_version:4,tax_mode:'au_gst_inclusive',shipping_cents:shipping,shipping_gst_cents:shippingTax,
        subtotal_cents:subtotal,tax_cents:tax,total_cents:subtotal+tax,stripe_tax_rate_id:taxRateId,fulfilment:p.fulfilment,
        stripe_livemode:live,status:'pending',stripe_session_id:null,created_at:new Date().toISOString()};
      orders.set(p.requestId,order);return {version:4,order};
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
      assert.equal(params.metadata.order_version,'4');
      for(const line of params.line_items){assert.deepEqual(line.tax_rates,[rateId]);assert.equal(line.price_data.tax_behavior,'inclusive');}
      assert.match(key, /^pop-cart-/); assert.match(params.integration_identifier, /-[a-z]{8}$/);
      const id = 'cs_test_' + params.client_reference_id.replaceAll('-', '');
      const gross=params.line_items.reduce((sum,line)=>sum+line.quantity*line.price_data.unit_amount,0);
      const tax=params.line_items.reduce((sum,line)=>sum+Math.round(line.quantity*line.price_data.unit_amount/11),0);
      const session = { id, mode: 'payment', currency: 'aud', livemode: false, client_reference_id: params.client_reference_id,
        metadata: params.metadata, amount_total:gross,amount_subtotal:gross,total_details:{amount_tax:tax,amount_discount:0,amount_shipping:0},
        payment_status: 'unpaid', status: 'open', url: 'https://checkout.stripe.com/g/pay/' + id };
      sessions.set(id, session); return session;
    },
    async retrieveSession(id) { return sessions.get(id); },
    async retrieveTaxRate(id) { calls.requestedRate=id;return {...gstRate,id:rateId}; },
    async verifyEvent(body, signature) { if(signature!=='valid')throw new Error('Bad signature'); return JSON.parse(body); }
  };
  return { db, stripe, orders, sessions, calls, handler: createCommerceHandler({ offers, db, stripe, config, hashClient: async () => 'hash' }) };
}
const post = body => new Request('https://example.supabase.co/functions/v1/plant-commerce', { method:'POST', headers:{ origin:config.siteUrl,'content-type':'application/json'}, body:JSON.stringify(body) });
const purchase = (offer=tube, fulfilment='post') => ({ pricingVersion:4, itemId:offer.itemId, quantity:2, fulfilment, requestId:randomUUID() });
const readReturn = async (f,sessionId) => {
  const response=await f.handler(new Request('https://api.invalid/?return=1',{method:'POST',headers:{origin:config.siteUrl,'content-type':'application/json'},body:JSON.stringify({sessionId})}));
  return {status:response.status,body:await response.json()};
};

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
test('missing or obsolete pricing versions require a refresh before creating an order or session',async()=>{
  for(const pricingVersion of [undefined,2,3,'4']){
    for(const body of [{...purchase(),pricingVersion},{pricingVersion,items:[{itemId:tube.itemId,quantity:1}],fulfilment:'pickup',requestId:randomUUID()}]){
      const f=fixture(),response=await f.handler(post(body));
      assert.equal(response.status,409);
      assert.deepEqual(await response.json(),{error:'prices_changed'});
      assert.equal(f.calls.requestedRate,undefined);assert.equal(f.orders.size,0);assert.equal(f.calls.created,0);
    }
  }
});
test('tampered prices, item IDs, postage, quantity and fulfilment fail before payment', async () => {
  for(const body of [{...purchase(),priceCents:1},{...purchase(),shipping:0},{...purchase(),quantity:0},{...purchase(),quantity:101},{...purchase(),quantity:1.5},{...purchase(),quantity:'2'},{...purchase(),itemId:'unknown'},purchase(pot,'post'),{...purchase(),requestId:'x'}]){
    const f=fixture();const response=await f.handler(post(body));assert.ok(response.status>=400);assert.equal(f.calls.created,0);assert.equal(f.orders.size,0);
  }
});
test('GET exact match exposes only preorder offers; disabled configuration fails closed', async () => {
  const f=fixture();const response=await f.handler(new Request('https://api.invalid/?plant='+encodeURIComponent(tube.scientificName)));
  const data=await response.json();assert.equal(data.pricingVersion,4);assert.equal(data.offers.length,2);assert.equal(data.postageCents,1395);assert.equal(data.postageBaseCents,1268);assert.equal(data.postageTaxCents,127);assert.ok(!JSON.stringify(data).includes('customer_email'));
  assert.deepEqual(data.offers.map(o=>o.priceCents).sort((a,b)=>a-b),[440,2200]);
  assert.equal((await (await f.handler(new Request('https://api.invalid/?plant=unknown'))).json()).offers.length,0);
  const disabled=createCommerceHandler({offers,db:f.db,stripe:f.stripe,config:{...config,enabled:false},hashClient:async()=>''});
  assert.equal((await disabled(post(purchase()))).status,503);assert.equal(f.calls.created,0);
  assert.deepEqual(await (await disabled(new Request('https://api.invalid/?plant=x'))).json(),{enabled:false,pricingVersion:4,offers:[],postageCents:null});
});
test('server prices postage once and pickup at zero, then reuses the same session on retry', async () => {
  for(const [offer,mode,quantity,total,tax] of [
    [tube,'pickup',1,440,40],[pot,'pickup',1,2200,200],[tube,'post',1,1835,167],
    [tube,'post',2,2275,207],[tube,'pickup',2,880,80],[pot,'pickup',2,4400,400]
  ]){
    const f=fixture(),body={...purchase(offer,mode),quantity};const response=await f.handler(post(body));assert.equal(response.status,200);
    const data=await response.json();assert.match(data.url,/^https:\/\/checkout.stripe.com\/[cg]\/pay\/cs_/);
    assert.deepEqual(Object.keys(data),['url']);const order=[...f.orders.values()][0];assert.equal(order.total_cents,total);
    const parameters=cartCheckoutParameters(order,config.siteUrl,config.integrationIdentifier);
    assert.equal(parameters.metadata.order_version,'4');
    assert.equal(parameters.line_items[0].quantity,quantity);
    assert.equal(parameters.line_items[0].price_data.unit_amount,offer.priceCents);
    const session=f.sessions.get(order.stripe_session_id);
    assert.equal(session.amount_subtotal,total);assert.equal(session.amount_total,total);
    assert.equal(session.total_details.amount_tax,tax);assert.equal(order.subtotal_cents,total-tax);
    assert.ok(parameters.line_items[0].price_data.product_data.name.includes('(preorder)'));
    assert.equal(parameters.success_url,config.siteUrl+'/thank-you.html?session_id={CHECKOUT_SESSION_ID}');
    assert.match(parameters.cancel_url,/checkout=cancelled$/);
    assert.equal(parameters.shipping_address_collection?.allowed_countries[0],mode==='post'?'AU':undefined);
    assert.equal(parameters.line_items.length,mode==='post'?2:1);
    if(mode==='post'){assert.equal(parameters.line_items[1].price_data.unit_amount,1395);assert.equal(parameters.line_items[1].quantity,1);}
    const retry=await f.handler(post(body));assert.equal(retry.status,200);assert.equal(f.calls.created,1);assert.equal(f.orders.size,1);
  }
});
test('GST configuration fails closed for wrong country, mode, percentage, type, display, active or inclusive status',async()=>{
  validateGstTaxRate(gstRate,config.gstTaxRateId,false);
  for(const changed of [{country:'NZ'},{livemode:true},{percentage:9},{tax_type:'sales_tax'},{display_name:'Tax'},{active:false},{inclusive:false},{id:'txr_other'}]){
    const f=fixture();f.stripe.retrieveTaxRate=async()=>({...gstRate,...changed});
    assert.equal((await f.handler(post(purchase()))).status,503);assert.equal(f.calls.created,0);assert.equal(f.orders.size,0);
  }
});
test('resolved inclusive rate is validated, saved and used on every Stripe line',async()=>{
  const rateId='txr_resolved',f=fixture(rateId);
  f.stripe.resolveInclusiveRate=async()=>rateId;
  assert.equal((await f.handler(post(purchase()))).status,200);
  assert.equal(f.calls.requestedRate,rateId);
  assert.equal([...f.orders.values()][0].stripe_tax_rate_id,rateId);
  for(const line of f.calls.lastParameters.line_items)assert.deepEqual(line.tax_rates,[rateId]);
  const wrong=fixture();
  wrong.stripe.resolveInclusiveRate=async()=>rateId;
  assert.equal((await wrong.handler(post(purchase()))).status,503);
  assert.equal(wrong.orders.size,0);assert.equal(wrong.calls.created,0);
});
test('a stale or inconsistent database response cannot start a new payment',async()=>{
  for(const patch of [{version:2},{version:3},{pricing_version:null},{tax_mode:'au_gst_exclusive'},{stripe_livemode:true},{stripe_tax_rate_id:'txr_old'},{total_cents:2195}]){
    const f=fixture(),begin=f.db.beginCartOrder;
    f.db.beginCartOrder=async(...args)=>{
      const result=await begin(...args);
      if(patch.version)result.version=patch.version;else Object.assign(result.order,patch);
      return result;
    };
    const response=await f.handler(post(purchase()));
    assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'checkout_unavailable'});
    assert.equal(f.calls.created,0);assert.equal([...f.orders.values()][0].stripe_session_id,null);
  }
});
test('Dashboard manual GST rates may have null type but must retain every explicit GST control', async () => {
  const dashboardRate = {...gstRate,tax_type:null,rate_type:'percentage',effective_percentage:10};
  validateGstTaxRate(dashboardRate,config.gstTaxRateId,false);
  const f=fixture();f.stripe.retrieveTaxRate=async()=>dashboardRate;
  assert.equal((await f.handler(post({...purchase(),quantity:3}))).status,200);
  assert.equal([...f.sessions.values()][0].amount_total,2715);
  for(const changed of [{country:'NZ'},{percentage:0},{percentage:9},{display_name:'Tax'},
    {livemode:true},{inclusive:false},{active:false},{id:'txr_other'},{tax_type:'sales_tax'},{tax_type:'vat'},{tax_type:undefined}]) {
    assert.throws(()=>validateGstTaxRate({...dashboardRate,...changed},config.gstTaxRateId,false));
  }
});
test('three posted tubes charge 27.15 including 2.47 GST with rounding per extended line',async()=>{
  const f=fixture();const body={...purchase(),quantity:3};assert.equal((await f.handler(post(body))).status,200);
  const order=[...f.orders.values()][0];assert.equal(order.subtotal_cents,2468);assert.equal(order.tax_cents,247);assert.equal(order.total_cents,2715);
  assert.equal(order.line_items[0].tax_cents,120);assert.equal(order.shipping_gst_cents,127);
  assert.equal([...f.sessions.values()][0].total_details.amount_tax,247);
});
test('two separate tubestock lines retain both prices; mismatched included GST cannot open checkout',async()=>{
  const items=offers.filter(o=>o.size==='tubestock').slice(0,2).map(o=>({itemId:o.itemId,quantity:1}));
  const body={pricingVersion:4,items,fulfilment:'post',requestId:randomUUID()};
  const f=fixture();
  assert.equal((await f.handler(post(body))).status,200);
  const session=[...f.sessions.values()][0];
  assert.equal(session.amount_total,2275);
  assert.equal(session.total_details.amount_tax,207); // 40 + 40 + 127 cents
  const bad=fixture(),create=bad.stripe.createSession;
  bad.stripe.createSession=async(...args)=>{
    const session=await create(...args);
    session.total_details.amount_tax--;
    return session;
  };
  const response=await bad.handler(post(body));
  assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'checkout_unavailable'});
  assert.equal([...bad.orders.values()][0].stripe_session_id,null);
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
    assert.equal(session.metadata.order_version,'4');assert.equal(session.metadata.cart_hash,order.cart_hash);
    assert.equal(f.calls.lastParameters.line_items.length,mode==='post'?3:2);
  }
});
test('cart validation rejects duplicate/tampered/oversized lines and respects the 100 Stripe line maximum',async()=>{
  const items=offers.filter(o=>o.size==='tubestock').slice(0,99).map(o=>({itemId:o.itemId,quantity:1}));
  const body={pricingVersion:4,items,fulfilment:'post',requestId:randomUUID()};
  const f=fixture();assert.equal((await f.handler(post(body))).status,200);assert.equal(f.calls.lastParameters.line_items.length,100);
  assert.equal([...f.orders.values()][0].total_cents,44955);
  assert.equal([...f.sessions.values()][0].total_details.amount_tax,99*40+127);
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
  assert.equal(f.calls.lastEvent.subtotalCents,2068);assert.equal(f.calls.lastEvent.taxCents,207);assert.equal(f.calls.lastEvent.totalCents,2275);
  assert.equal((await webhook(request(paid))).status,200);assert.equal(f.calls.applied,2);
  const hash=session.metadata.cart_hash;session.metadata.cart_hash='0'.repeat(64);
  assert.equal((await webhook(request({...paid,id:'evt_wrong_cart'}))).status,500);assert.equal(f.calls.applied,2);session.metadata.cart_hash=hash;
  session.amount_subtotal=order.subtotal_cents;assert.equal((await webhook(request({...paid,id:'evt_wrong_basis'}))).status,500);assert.equal(f.calls.applied,2);session.amount_subtotal=order.total_cents;
  session.total_details.amount_tax=0;assert.equal((await webhook(request({...paid,id:'evt_wrong_tax'}))).status,500);assert.equal(f.calls.applied,2);session.total_details.amount_tax=order.tax_cents;
  session.amount_total=1;assert.equal((await webhook(request({...paid,id:'evt_tampered'}))).status,500);assert.equal(f.calls.applied,2);
});
for(const version of [1,2]){
  test('signed legacy v'+version+' payments keep their original exclusive GST and postage',async()=>{
    // Existing sessions must be verifiable independently of the new checkout builder.
    const f=fixture(),id=randomUUID(),sessionId='cs_test_'+id.replaceAll('-','');
    const cart=version===2;
    const line={item_id:tube.itemId,scientific_name:tube.scientificName,plant_size:'tubestock',quantity:3,
      unit_price_cents:400,unit_gst_cents:40,subtotal_cents:1200,tax_cents:120,total_cents:1320};
    const old={id,request_id:randomUUID(),tax_mode:'au_gst_exclusive',stripe_tax_rate_id:'txr_old_exclusive',
      fulfilment:'post',stripe_livemode:false,status:'pending',stripe_session_id:sessionId,
      ...(cart?{line_items:[line],cart_hash:'a'.repeat(64)}:line),
      shipping_cents:cart?1268:1695,shipping_gst_cents:cart?127:170,
      subtotal_cents:cart?2468:2895,tax_cents:cart?247:290,total_cents:cart?2715:3185};
    const session={id:sessionId,mode:'payment',currency:'aud',livemode:false,client_reference_id:id,
      metadata:{application:'plants-of-place',order_id:id,...(cart?{order_version:'2',cart_hash:old.cart_hash}:{item_id:line.item_id})},
      amount_subtotal:old.subtotal_cents,amount_total:old.total_cents,total_details:{amount_tax:old.tax_cents,amount_discount:0,amount_shipping:0},
      payment_status:'paid',status:'complete',collected_information:{shipping_details:{address:{country:'AU'}}}};
    f.orders.set(old.request_id,old);f.sessions.set(sessionId,session);
    const unexpected=async()=>{throw new Error('Wrong legacy payment path');};
    if(cart){f.db.getOrder=unexpected;f.db.applyEvent=unexpected;}
    else {f.db.getCartOrder=unexpected;f.db.applyCartEvent=unexpected;}
    const webhook=createWebhookHandler({db:f.db,stripe:f.stripe,config});
    const event={id:'evt_legacy_'+version,type:'checkout.session.completed',livemode:false,data:{object:session}};
    const deliver=signature=>webhook(new Request('https://api.invalid/webhook',{method:'POST',headers:{'stripe-signature':signature},body:JSON.stringify(event)}));
    assert.equal((await deliver('bad')).status,400);assert.equal(old.status,'pending');
    assert.equal((await deliver('valid')).status,200);assert.equal(old.status,'paid');
    assert.equal((await deliver('valid')).status,200);assert.equal(f.calls.applied,1);assert.equal(f.calls.created,0);
    assert.equal(f.calls.lastEvent.subtotalCents,cart?2468:2895);
    assert.equal(f.calls.lastEvent.taxCents,cart?247:290);
    assert.equal(f.calls.lastEvent.totalCents,cart?2715:3185);
    const before=structuredClone(old);
    const result=await readReturn(f,sessionId);
    assert.equal(result.status,200);
    assert.deepEqual(result.body,{status:'paid',requestId:old.request_id,fulfilment:'post',totalCents:old.total_cents,
      taxCents:old.tax_cents,items:[{name:line.scientific_name,size:line.plant_size,quantity:line.quantity}]});
    assert.deepEqual(old,before);assert.equal(f.calls.applied,1);assert.equal(f.calls.created,0);
  });
}
test('a pending v3 payment retains its original inclusive prices and recorded GST after the v4 release',async()=>{
  const f=fixture(),id=randomUUID(),sessionId='cs_test_'+id.replaceAll('-','');
  const old={id,request_id:randomUUID(),pricing_version:null,tax_mode:'au_gst_inclusive',stripe_tax_rate_id:'txr_original',
    fulfilment:'pickup',stripe_livemode:false,status:'pending',stripe_session_id:sessionId,cart_hash:'b'.repeat(64),
    line_items:[tube,pot].map((offer,i)=>({item_id:offer.itemId,scientific_name:offer.scientificName,plant_size:offer.size,
      quantity:1,unit_price_cents:i?2000:400,tax_cents:i?182:36,total_cents:i?2000:400})),
    shipping_cents:0,shipping_gst_cents:0,subtotal_cents:2182,tax_cents:218,total_cents:2400};
  const session={id:sessionId,mode:'payment',currency:'aud',livemode:false,client_reference_id:id,
    metadata:{application:'plants-of-place',order_id:id,order_version:'3',cart_hash:old.cart_hash},
    amount_subtotal:2400,amount_total:2400,total_details:{amount_tax:218,amount_discount:0,amount_shipping:0},
    payment_status:'paid',status:'complete'};
  f.orders.set(old.request_id,old);f.sessions.set(sessionId,session);
  const webhook=createWebhookHandler({db:f.db,stripe:f.stripe,config});
  const deliver=()=>webhook(new Request('https://api.invalid/webhook',{method:'POST',headers:{'stripe-signature':'valid'},
    body:JSON.stringify({id:'evt_old_inclusive',type:'checkout.session.completed',livemode:false,data:{object:session}})}));
  assert.equal((await readReturn(f,sessionId)).body.status,'pending');
  session.metadata.order_version='4';
  assert.equal((await deliver()).status,500);assert.equal(f.calls.applied,0);
  session.metadata.order_version='3';
  assert.equal((await deliver()).status,200);assert.equal((await deliver()).status,200);
  assert.equal(f.calls.created,0);assert.equal(f.calls.applied,1);assert.equal(f.calls.requestedRate,undefined);
  const result=await readReturn(f,sessionId);
  assert.equal(result.body.status,'paid');assert.equal(result.body.totalCents,2400);assert.equal(result.body.taxCents,218);
  assert.deepEqual(old.line_items.map(l=>l.unit_price_cents),[400,2000]);
});
test('positive-price orders never treat no_payment_required as paid; expired and failed remain unpaid', () => {
  assert.equal(sessionOutcome({payment_status:'no_payment_required',status:'complete'},'checkout.session.completed'),'pending');
  assert.equal(sessionOutcome({payment_status:'unpaid',status:'expired'},'checkout.session.expired'),'expired');
  assert.equal(sessionOutcome({payment_status:'unpaid',status:'complete'},'checkout.session.async_payment_failed'),'failed');
});

test('return page reads only verified recorded orders, exposes no PII, and cannot mark paid',async()=>{
  const f=fixture();await f.handler(post(purchase(tube,'pickup')));const order=[...f.orders.values()][0];const session=order.stripe_session_id;
  const status=id=>readReturn(f,id);
  assert.deepEqual((await status(session)).body,{status:'pending'});
  assert.equal((await status('cs_live_abcdefghijklmnopqrstuvwxyz')).status,400);
  assert.deepEqual((await status('cs_test_abcdefghijklmnopqrstuvwxyz')).body,{status:'unknown'});
  assert.equal(f.calls.applied,0);
  order.status='paid';order.customer_email='private@example.invalid';order.customer_name='Private name';order.shipping_details={address:'Private address'};
  const data=(await status(session)).body;assert.equal(data.status,'paid');assert.equal(data.fulfilment,'pickup');assert.equal(data.totalCents,880);assert.equal(data.taxCents,80);assert.equal(data.items.length,1);assert.equal(data.requestId,order.request_id);
  assert.doesNotMatch(JSON.stringify(data),/Private|private@example|stripe_session|customer|address/);assert.equal(f.calls.applied,0);
});
