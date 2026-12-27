import StripeClient from 'npm:stripe@23.2.0';
import { resolveRate } from './inclusive-rate.ts';
import { PublicError } from './commerce.js';
import { readRuntimeConfiguration } from './configuration.js';

export function createRuntime({ testOnly = false } = {}) {
  const env = (key: string) => Deno.env.get(key) || '';
  const settings = readRuntimeConfiguration(env, { testOnly });
  const { stripeKey, webhookSecret, serviceKey, databaseUrl, rateSalt } = settings;
  const config = settings.config;

  // A harmless placeholder permits disabled endpoints to respond without secrets.
  // No Stripe call is reachable until configuration checks pass.
  const client = new StripeClient(stripeKey || 'disabled', {
    apiVersion: '2026-11-18.endive',
    httpClient: StripeClient.createFetchHttpClient(), maxNetworkRetries: 2
  });
  const cryptoProvider = StripeClient.createSubtleCryptoProvider();
  const stripe = {
    resolveInclusiveRate: () => resolveRate(client, config.gstTaxRateId, config.liveMode),
    createSession: (parameters: StripeClient.Checkout.SessionCreateParams, idempotencyKey: string) =>
      client.checkout.sessions.create(parameters, { idempotencyKey }),
    retrieveSession: (id: string) => client.checkout.sessions.retrieve(id),
    retrieveTaxRate: (id: string) => client.taxRates.retrieve(id),
    verifyEvent: (body: string, signature: string) => client.webhooks.constructEventAsync(body, signature, webhookSecret, undefined, cryptoProvider)
  };

  async function api(path: string, body?: Record<string, unknown>) {
    const response = await fetch(databaseUrl + '/rest/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (error.message === 'rate_limited') throw new PublicError('too_many_requests', 429);
      if (error.message === 'request_id_conflict') throw new PublicError('request_id_conflict', 409);
      throw Object.assign(new Error('Database operation failed'), { type: 'DatabaseError', code: error.code, statusCode: response.status });
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const db = {
    findReturnOrder: async (sessionId: string, liveMode: boolean) => {
      const query = '?stripe_session_id=eq.' + encodeURIComponent(sessionId) + '&stripe_livemode=eq.' + String(liveMode) + '&limit=1';
      // Select only the non-personal fields used by the confirmation page.
      const common = 'request_id,stripe_session_id,stripe_livemode,status,fulfilment,total_cents,tax_cents';
      const cart = await api('plant_cart_orders' + query + '&select=' + common + ',line_items');
      if (cart[0]) return cart[0];
      const legacy = await api('plant_online_orders' + query + '&select=' + common + ',scientific_name,plant_size,quantity');
      return legacy[0] || null;
    },
    beginCartOrder: (purchase: any, rateKey: string, live: boolean, taxRateId: string) => api('rpc/plant_begin_supplier_cart_order_v4', {
      p_request_id: purchase.requestId, p_round_per_order: config.roundPerOrder, p_lines: purchase.items.map((item: any) => ({ item_id: item.offer.itemId,
        scientific_name: item.offer.scientificName, plant_size: item.offer.size, quantity: item.quantity, unit_price_cents: item.offer.priceCents })),
      p_fulfilment: purchase.fulfilment, p_rate_key: rateKey, p_livemode: live, p_tax_rate_id: taxRateId
    }),
    attachCartSession: (orderId: string, sessionId: string) => api('rpc/plant_attach_cart_session', { p_order_id: orderId, p_session_id: sessionId }),
    getCartOrder: async (orderId: string) => {
      if (!/^[0-9a-f-]{36}$/i.test(orderId || '')) return null;
      return (await api('plant_cart_orders?id=eq.' + encodeURIComponent(orderId) + '&limit=1'))[0] || null;
    },
    applyCartEvent: (event: any) => api('rpc/plant_apply_cart_checkout_event', {
      p_event_id: event.eventId, p_order_id: event.orderId, p_session_id: event.sessionId,
      p_payment_intent: event.paymentIntent, p_outcome: event.outcome, p_total_cents: event.totalCents,
      p_subtotal_cents: event.subtotalCents, p_tax_cents: event.taxCents, p_cart_hash: event.cartHash,
      p_currency: event.currency, p_livemode: event.liveMode, p_customer_name: event.customerName,
      p_customer_email: event.customerEmail, p_customer_phone: event.customerPhone, p_shipping_details: event.shippingDetails
    }),
    beginOrder: (purchase: any, rateKey: string, live: boolean, taxRateId: string) => api('rpc/plant_begin_order', {
      p_request_id: purchase.requestId, p_item_id: purchase.offer.itemId, p_scientific_name: purchase.offer.scientificName,
      p_plant_size: purchase.offer.size, p_quantity: purchase.quantity, p_fulfilment: purchase.fulfilment,
      p_rate_key: rateKey, p_livemode: live, p_tax_rate_id: taxRateId
    }),
    attachSession: (orderId: string, sessionId: string) => api('rpc/plant_attach_session', { p_order_id: orderId, p_session_id: sessionId }),
    getOrder: async (orderId: string) => {
      if (!/^[0-9a-f-]{36}$/i.test(orderId || '')) return null;
      return (await api('plant_online_orders?id=eq.' + encodeURIComponent(orderId) + '&limit=1'))[0] || null;
    },
    applyEvent: (event: any) => api('rpc/plant_apply_checkout_event', {
      p_event_id: event.eventId, p_order_id: event.orderId, p_session_id: event.sessionId,
      p_payment_intent: event.paymentIntent, p_outcome: event.outcome, p_total_cents: event.totalCents,
      p_subtotal_cents: event.subtotalCents, p_tax_cents: event.taxCents,
      p_currency: event.currency, p_livemode: event.liveMode, p_customer_name: event.customerName,
      p_customer_email: event.customerEmail, p_customer_phone: event.customerPhone, p_shipping_details: event.shippingDetails
    })
  };
  async function hashClient(request: Request) {
    // Gateway rate limits should also be enabled. A global DB limit remains even
    // if a caller rotates/spoofs network headers; raw IP addresses are not saved.
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rateSalt + ':' + ip));
    return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  }

  return { db, stripe, config, hashClient };
}
