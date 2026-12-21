import StripeClient from 'npm:stripe@23.2.0';
import { checkoutParameters, cartCheckoutParameters } from '../functions/_shared/commerce.js';

// Cryptographic verification against the actual pinned Stripe SDK. No API calls.
const client = new StripeClient('local-signature-test', { apiVersion: '2026-11-18.endive' });
const provider = StripeClient.createSubtleCryptoProvider();
const secret = 'local-only-webhook-signature-fixture';
const body = JSON.stringify({ id: 'evt_local_fixture', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_test_fixture' } } });
async function sign(timestamp: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(timestamp + '.' + body));
  return 't=' + timestamp + ',v1=' + [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
}
async function rejects(action: () => Promise<unknown>) {
  let rejected = false;
  try { await action(); } catch { rejected = true; }
  if (!rejected) throw new Error('Expected signature rejection');
}
Deno.test('Stripe SDK accepts a signed raw body and rejects tampering, wrong secrets and stale replay', async () => {
  const timestamp = Math.floor(Date.now() / 1000), signature = await sign(timestamp);
  const event = await client.webhooks.constructEventAsync(body, signature, secret, undefined, provider);
  if (event.id !== 'evt_local_fixture') throw new Error('Unexpected parsed event');
  await rejects(() => client.webhooks.constructEventAsync(body + ' ', signature, secret, undefined, provider));
  await rejects(() => client.webhooks.constructEventAsync(body, signature, 'wrong-secret', undefined, provider));
  await rejects(async () => client.webhooks.constructEventAsync(body, await sign(timestamp - 3600), secret, undefined, provider));
});

Deno.test('real Stripe SDK serialises multi-species lines and one taxed 13.95 postage charge', async () => {
  const parameters = cartCheckoutParameters({ id:'local-cart',pricing_version:4,tax_mode:'au_gst_inclusive',cart_hash:'a'.repeat(64),fulfilment:'post',shipping_cents:1268,stripe_tax_rate_id:'txr_fixture',
    line_items:[{item_id:'local-one',scientific_name:'Themeda triandra',plant_size:'tubestock',quantity:3,unit_price_cents:440},
      {item_id:'local-two',scientific_name:'Wahlenbergia communis',plant_size:'tubestock',quantity:2,unit_price_cents:440}] },'https://plantsofplace.com','plants-of-place-jygixrma');
  let requests=0;
  const sdk = new StripeClient('local-cart-fixture', { apiVersion:'2026-11-18.endive', httpClient:StripeClient.createFetchHttpClient(async (_url,init) => {
    requests++;
    const body=new URLSearchParams(String(init?.body));
    for(const [key,value] of Object.entries({'metadata[order_version]':'4','metadata[cart_hash]':'a'.repeat(64),
      'line_items[0][quantity]':'3','line_items[1][quantity]':'2','line_items[2][quantity]':'1',
      'line_items[0][price_data][unit_amount]':'440','line_items[0][price_data][tax_behavior]':'inclusive',
      'line_items[2][price_data][unit_amount]':'1395','line_items[2][price_data][tax_behavior]':'inclusive',
      'line_items[2][tax_rates][0]':'txr_fixture','shipping_address_collection[allowed_countries][0]':'AU'})) {
      if(body.get(key)!==value)throw new Error('Cart serialization mismatch: '+key);
    }
    if(body.has('line_items[3][quantity]')||body.has('shipping_options[0]'))throw new Error('Duplicate postage');
    return new Response(JSON.stringify({id:'cs_test_localcart',object:'checkout.session'}),{status:200,headers:{'Content-Type':'application/json'}});
  }) });
  await sdk.checkout.sessions.create(parameters,{idempotencyKey:'pop-cart-local-fixture'});
  if(requests!==1)throw new Error('Unexpected request count');
});

Deno.test('Stripe SDK retains historical single-order manual-GST line items', () => {
  const typedItems: StripeClient.Checkout.SessionCreateParams.LineItem[] = [
    { quantity: 3, tax_rates: ['txr_fixture'], price_data: {
      currency: 'aud', unit_amount: 400, tax_behavior: 'exclusive',
      product_data: { name: 'Acacia acinacea — Tubestock (preorder)' }
    } },
    { quantity: 1, tax_rates: ['txr_fixture'], price_data: {
      currency: 'aud', unit_amount: 1695, tax_behavior: 'exclusive',
      product_data: { name: 'Tubestock postage' }
    } }
  ];
  const typedSession: StripeClient.Checkout.SessionCreateParams = {
    mode: 'payment', ui_mode: 'hosted_page', origin_context: 'web',
    line_items: typedItems, shipping_address_collection: { allowed_countries: ['AU'] },
    adaptive_pricing: { enabled: false }, integration_identifier: 'plants-of-place-jygixrma'
  };
  const built = checkoutParameters({ id: 'local-order', item_id: 'local-item', scientific_name: 'Acacia acinacea',
    plant_size: 'tubestock', quantity: 3, unit_price_cents: 400, shipping_cents: 1695,
    stripe_tax_rate_id: 'txr_fixture', fulfilment: 'post' }, 'https://plantsofplace.com', 'plants-of-place-jygixrma');
  if (JSON.stringify(built.line_items) !== JSON.stringify(typedSession.line_items)) throw new Error('Built tax lines differ from typed contract');
  if (built.ui_mode !== typedSession.ui_mode || built.origin_context !== typedSession.origin_context) throw new Error('Wrong Checkout mode');
});
