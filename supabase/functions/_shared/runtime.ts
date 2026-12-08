import StripeClient from 'npm:stripe@23.2.0';
import { PublicError } from './commerce.js';

const env = (key: string) => Deno.env.get(key) || '';
const siteUrl = (env('SITE_URL') || 'https://plantsofplace.com.au').replace(/\/$/, '');
const liveMode = env('STRIPE_LIVE_MODE') === 'true';
const stripeKey = env('STRIPE_API_KEY');
const webhookSecret = env('STRIPE_WEBHOOK_SECRET');
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const databaseUrl = env('SUPABASE_URL');
const rateSalt = env('RATE_LIMIT_SALT');
const gstTaxRateId = env('STRIPE_GST_TAX_RATE_ID');
const keyMatchesMode = new RegExp('^[rs]k_' + (liveMode ? 'live' : 'test') + '_').test(stripeKey);
const validSite = /^https:\/\/(?:www\.)?plantsofplace\.com\.au$/.test(siteUrl);
const configured = keyMatchesMode && Boolean(webhookSecret && serviceKey && databaseUrl && rateSalt.length >= 32) && validSite;
export const config = {
  enabled: env('COMMERCE_ENABLED') === 'true' && configured && env('TAX_MODE') === 'au_gst_exclusive' && /^txr_[A-Za-z0-9]+$/.test(gstTaxRateId),
  webhookReady: Boolean(keyMatchesMode && webhookSecret && serviceKey && databaseUrl),
  liveMode, siteUrl, gstTaxRateId,
  origins: [siteUrl, 'https://www.plantsofplace.com.au', 'https://plantsofplace.com.au'],
  integrationIdentifier: 'plants-of-place-jygixrma'
};

// A harmless placeholder permits disabled endpoints to respond without secrets.
// No Stripe call is reachable until configuration checks pass.
const client = new StripeClient(stripeKey || 'disabled', {
  apiVersion: '2026-11-18.endive',
  httpClient: StripeClient.createFetchHttpClient(), maxNetworkRetries: 2
});
const cryptoProvider = StripeClient.createSubtleCryptoProvider();
export const stripe = {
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
    throw new Error('Database operation failed');
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
export const db = {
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
export async function hashClient(request: Request) {
  // Gateway rate limits should also be enabled. A global DB limit remains even
  // if a caller rotates/spoofs network headers; raw IP addresses are not saved.
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rateSalt + ':' + ip));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}
