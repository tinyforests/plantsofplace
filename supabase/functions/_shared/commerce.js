// Pure handlers with injected Stripe/DB adapters, also exercised under Node.
export const APPLICATION = 'plants-of-place';
const PRICING_VERSION = 4;
export const POSTAGE_CENTS = 1395;
export const POSTAGE_BASE_CENTS = 1268;
export const POSTAGE_TAX_CENTS = 127;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class PublicError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
});
export function validatePurchase(body, offers) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(k => !['itemId', 'quantity', 'fulfilment', 'requestId'].includes(k))) throw new PublicError('invalid_request');
  if (typeof body.requestId !== 'string' || !UUID.test(body.requestId) ||
      !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 100) throw new PublicError('invalid_request');
  const offer = offers.find(o => o.itemId === body.itemId);
  if (!offer || !offer.preorder || !offer.fulfilment.includes(body.fulfilment)) throw new PublicError('offer_unavailable', 409);
  const gross = offer.size === 'tubestock' && ['greenlink', 'studio'].includes(offer.supplier) ? 440 : offer.size === '14cm' && offer.supplier === 'plantmark' ? 2200 : offer.size === '14cm' && offer.supplier === 'kuranga' ? 3300 : -1;
  if (gross <= 0 || offer.priceCents !== gross || offer.taxCents !== Math.round(gross/11) || offer.basePriceCents !== gross - offer.taxCents) throw new Error('Invalid trusted offer');
  return { offer, quantity: body.quantity, fulfilment: body.fulfilment, requestId: body.requestId.toLowerCase() };
}
export function validateCartPurchase(body, offers) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PublicError('invalid_request');
  if (body.pricingVersion !== PRICING_VERSION) throw new PublicError('prices_changed', 409);
  const { pricingVersion, ...payload } = body;
  if (!Object.hasOwn(body, 'items')) {
    const single = validatePurchase(payload, offers);
    return { items: [{ offer: single.offer, quantity: single.quantity }], fulfilment: single.fulfilment, requestId: single.requestId };
  }
  if (Object.keys(payload).some(k => !['items','fulfilment','requestId'].includes(k)) || !Array.isArray(body.items) ||
      body.items.length < 1 || body.items.length > 99) throw new PublicError('invalid_request');
  const seen = new Set();
  const items = body.items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(k => !['itemId','quantity'].includes(k)) || seen.has(item.itemId)) throw new PublicError('invalid_request');
    seen.add(item.itemId);
    const single = validatePurchase({ ...item, fulfilment: body.fulfilment, requestId: body.requestId }, offers);
    return { offer: single.offer, quantity: single.quantity };
  });
  items.sort((a,b) => a.offer.itemId < b.offer.itemId ? -1 : 1);
  return { items, fulfilment: body.fulfilment, requestId: body.requestId.toLowerCase() };
}
export function checkoutParameters(order, siteUrl, integrationIdentifier) {
  const target = siteUrl + '/catalogue.html?plant=' + encodeURIComponent(order.scientific_name);
  const params = {
    mode: 'payment', ui_mode: 'hosted_page', origin_context: 'web', currency: 'aud',
    adaptive_pricing: { enabled: false },
    integration_identifier: integrationIdentifier,
    client_reference_id: order.id,
    metadata: { application: APPLICATION, order_id: order.id, item_id: order.item_id },
    line_items: [{ quantity: order.quantity, tax_rates: [order.stripe_tax_rate_id], price_data: {
      currency: 'aud', unit_amount: order.unit_price_cents, tax_behavior: 'exclusive',
      product_data: { name: order.scientific_name + ' — ' + (order.plant_size === '14cm' ? '14 cm pot' : 'Tubestock') + ' (preorder)' }
    } }],
    phone_number_collection: { enabled: true },
    success_url: siteUrl + '/thank-you.html?session_id={CHECKOUT_SESSION_ID}', cancel_url: target + '&checkout=cancelled',
    custom_text: { submit: { message: order.fulfilment === 'pickup'
      ? 'Preorder for collection at Gardener & Son, Auburn. We will contact you to arrange collection.'
      : 'Tubestock preorder with postage. We will contact you about fulfilment.' } }
  };
  if (order.fulfilment === 'post') {
    params.shipping_address_collection = { allowed_countries: ['AU'] };
    // A taxed postage line keeps GST explicit with manual Checkout tax rates.
    // Shipping options are deliberately omitted: the postage is already here.
    params.line_items.push({ quantity: 1, tax_rates: [order.stripe_tax_rate_id], price_data: {
      currency: 'aud', unit_amount: order.shipping_cents, tax_behavior: 'exclusive',
      product_data: { name: 'Tubestock postage' }
    } });
  }
  return params;
}
function cartVersion(order) {
  // Historical rows predate the marker. A paid or pending cart keeps its
  // original identity even when a later release uses the same GST mode.
  if (order.pricing_version == null) return order.tax_mode === 'au_gst_inclusive' ? '3' : '2';
  if (order.pricing_version === 4 && order.tax_mode === 'au_gst_inclusive') return '4';
  throw new Error('Unknown cart pricing version');
}
export function cartCheckoutParameters(order, siteUrl, integrationIdentifier) {
  const first = order.line_items[0];
  const parameters = checkoutParameters({ ...order, ...first }, siteUrl, integrationIdentifier);
  const inclusive = order.tax_mode === 'au_gst_inclusive';
  const behavior = inclusive ? 'inclusive' : 'exclusive';
  parameters.metadata = { application: APPLICATION, order_version: cartVersion(order), order_id: order.id, cart_hash: order.cart_hash };
  parameters.line_items = order.line_items.map(line => ({ quantity: line.quantity, tax_rates: [order.stripe_tax_rate_id], price_data: {
    currency: 'aud', unit_amount: line.unit_price_cents, tax_behavior: behavior,
    product_data: { name: line.scientific_name + ' — ' + (line.plant_size === '14cm' ? '14 cm pot' : 'Tubestock') + ' (preorder)' }
  } }));
  if (order.fulfilment === 'post') parameters.line_items.push({ quantity: 1, tax_rates: [order.stripe_tax_rate_id], price_data: {
    currency: 'aud', unit_amount: inclusive ? POSTAGE_CENTS : order.shipping_cents, tax_behavior: behavior, product_data: { name: 'Tubestock postage' }
  } });
  return parameters;
}
export function validateGstTaxRate(rate, expectedId, liveMode) {
  // Stripe's manual Dashboard rates can have tax_type:null. The API documents
  // this field as nullable; GST identity still requires AU, display GST and 10%.
  // https://docs.stripe.com/api/tax_rates/object
  const checks = { identity: rate?.id === expectedId && rate?.object === 'tax_rate', active: rate?.active === true,
    country: rate?.country === 'AU', type: rate?.tax_type === 'gst' || rate?.tax_type === null, percentage: rate?.percentage === 10,
    inclusive: rate?.inclusive === true, display: rate?.display_name === 'GST', mode: rate?.livemode === liveMode };
  for (const [check, valid] of Object.entries(checks)) {
    if (!valid) throw Object.assign(new Error('Invalid GST tax rate'), { code: 'invalid_gst_' + check });
  }
}
export function safeDiagnostic(error, phase) {
  const token = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_]{0,63}$/.test(value) &&
    !/^(?:sk_|rk_|whsec_)/.test(value) ? value : undefined;
  return { phase, type: token(error?.type || error?.name), code: token(error?.code),
    status: Number.isInteger(error?.statusCode) && error.statusCode >= 100 && error.statusCode <= 599 ? error.statusCode : undefined };
}
export function validateSession(session, order, liveMode) {
  const inclusive = order.tax_mode === 'au_gst_inclusive';
  const identityMatches = order.cart_hash
    ? session?.metadata?.order_version === cartVersion(order) && session?.metadata?.cart_hash === order.cart_hash
    : !session?.metadata?.order_version && session?.metadata?.item_id === order.item_id;
  if (!session || session.mode !== 'payment' || session.currency !== 'aud' || session.livemode !== liveMode || order.stripe_livemode !== liveMode ||
      session.client_reference_id !== order.id || session.metadata?.application !== APPLICATION ||
      session.metadata?.order_id !== order.id || !identityMatches ||
      session.amount_subtotal !== (inclusive ? order.total_cents : order.subtotal_cents) || session.total_details?.amount_tax !== order.tax_cents ||
      session.total_details?.amount_discount !== 0 || session.total_details?.amount_shipping !== 0 ||
      session.amount_total !== order.total_cents ||
      (order.stripe_session_id && order.stripe_session_id !== session.id)) throw new Error('Session/order mismatch');
}
export function sessionOutcome(session, eventType) {
  if (session.payment_status === 'paid') return 'paid';
  if (session.status === 'expired') return 'expired';
  if (eventType === 'checkout.session.async_payment_failed') return 'failed';
  return 'pending';
}
function allowedCheckoutUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'checkout.stripe.com' && !u.port && !u.username && !u.password &&
      /^\/[cg]\/pay\/cs_(?:test_|live_)?[A-Za-z0-9]+$/.test(u.pathname);
  } catch { return false; }
}
export function checkoutUrlDiagnostic(value) {
  try {
    const u = new URL(value), parts = u.pathname.split('/').filter(Boolean);
    const sessionPart = parts.find(part => part.startsWith('cs_')) || '';
    return { protocol: u.protocol, hostname: u.hostname,
      routeSegments: parts.slice(0,-1).map(part => /^[a-z]{1,16}$/.test(part) ? part : 'other'),
      pathPrefix: u.pathname.startsWith('/c/pay/') ? '/c/pay/' : u.pathname.startsWith('/g/pay/') ? '/g/pay/' : u.pathname.startsWith('/pay/') ? '/pay/' : 'other',
      pathSegments: parts.length, sessionSegmentLength: sessionPart.length,
      sessionSegmentUnderscores: (sessionPart.match(/_/g) || []).length,
      sessionSegmentHyphens: (sessionPart.match(/-/g) || []).length,
      sessionSegmentOtherCharacters: (sessionPart.match(/[^A-Za-z0-9_-]/g) || []).length,
      trailingSlash: u.pathname.endsWith('/'), credentials: Boolean(u.username || u.password), port: Boolean(u.port) };
  } catch { return { invalidUrl: true, valueType: typeof value }; }
}
async function requestBody(request, max = 8192) {
  if (Number(request.headers.get('content-length')) > max) throw new PublicError('request_too_large', 413);
  const text = await request.text();
  if (text.length > max) throw new PublicError('request_too_large', 413);
  return text;
}
export function createCommerceHandler({ offers, db, stripe, config, hashClient }) {
  return async request => {
    let phase = 'validate_request';
    const origin = request.headers.get('origin');
    const cors = origin && config.origins.includes(origin)
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' } : {};
    try {
      if (origin && !config.origins.includes(origin)) throw new PublicError('origin_not_allowed', 403);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (!['GET', 'POST'].includes(request.method)) throw new PublicError('method_not_allowed', 405);
      // A checkout return is read-only; only the signed webhook marks an order paid.
      if (new URL(request.url).searchParams.get('return') === '1') {
        if (request.method !== 'POST') throw new PublicError('method_not_allowed', 405);
        if (!config.webhookReady) throw new PublicError('checkout_unavailable', 503);
        if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new PublicError('invalid_content_type', 415);
        let body;
        try { body = JSON.parse(await requestBody(request, 512)); } catch (error) { if (error instanceof PublicError) throw error; throw new PublicError('invalid_json'); }
        const pattern = new RegExp('^cs_' + (config.liveMode ? 'live' : 'test') + '_[A-Za-z0-9]{20,200}$');
        if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof body.sessionId !== 'string' || !pattern.test(body.sessionId)) throw new PublicError('invalid_session');
        phase = 'read_return_status';
        const order = await db.findReturnOrder(body.sessionId, config.liveMode);
        if (!order || order.stripe_session_id !== body.sessionId || order.stripe_livemode !== config.liveMode) return json({ status: 'unknown' }, 200, cors);
        if (order.status !== 'paid') return json({ status: ['failed','expired'].includes(order.status) ? order.status : 'pending' }, 200, cors);
        const lines = Array.isArray(order.line_items) ? order.line_items : [{scientific_name:order.scientific_name,plant_size:order.plant_size,quantity:order.quantity}];
        // The unguessable session ID is a capability. Return no contact/address data, Stripe or internal order IDs.
        return json({status:'paid',requestId:order.request_id,fulfilment:order.fulfilment,totalCents:order.total_cents,taxCents:order.tax_cents,items:lines.map(l=>({name:l.scientific_name,size:l.plant_size,quantity:l.quantity}))},200,cors);
      }
      if (!config.enabled) {
        if (request.method === 'GET') return json({ enabled: false, pricingVersion: PRICING_VERSION, offers: [], postageCents: null }, 200, cors);
        throw new PublicError('checkout_unavailable', 503);
      }
      if (request.method === 'GET') {
        const plant = new URL(request.url).searchParams.get('plant');
        if (!plant || plant.length > 120) throw new PublicError('invalid_plant');
        return json({ enabled: true, pricingVersion: PRICING_VERSION, offers: offers.filter(o => o.scientificName === plant), postageCents: POSTAGE_CENTS,
          postageBaseCents: POSTAGE_BASE_CENTS, postageTaxCents: POSTAGE_TAX_CENTS }, 200, cors);
      }
      if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new PublicError('invalid_content_type', 415);
      let body;
      try { body = JSON.parse(await requestBody(request)); } catch (error) { if (error instanceof PublicError) throw error; throw new PublicError('invalid_json'); }
      const purchase = validateCartPurchase(body, offers);
      phase = 'retrieve_tax_rate';
      const rateId = stripe.resolveInclusiveRate ? await stripe.resolveInclusiveRate() : config.gstTaxRateId;
      const rate = await stripe.retrieveTaxRate(rateId);
      phase = 'validate_tax_rate';
      validateGstTaxRate(rate, rateId, config.liveMode);
      phase = 'begin_order';
      const started = await db.beginCartOrder(purchase, await hashClient(request), config.liveMode, rateId);
      const order = started.order;
      if (started.version !== PRICING_VERSION || order.pricing_version !== PRICING_VERSION || order.tax_mode !== 'au_gst_inclusive' ||
          order.stripe_tax_rate_id !== rateId || order.stripe_livemode !== config.liveMode ||
          order.total_cents !== purchase.items.reduce((n, i) => n + i.offer.priceCents * i.quantity,
            purchase.fulfilment === 'post' ? POSTAGE_CENTS : 0)) throw new Error('Incorrect pricing version or amount');
      if (order.status === 'expired') throw new PublicError('checkout_expired', 409);
      if (order.status !== 'pending') throw new PublicError('checkout_already_finished', 409);
      // A request ID creates at most one Checkout Session. Retrying after a
      // network failure reuses both the immutable DB order and Stripe key.
      let session;
      if (order.stripe_session_id) { phase = 'retrieve_session'; session = await stripe.retrieveSession(order.stripe_session_id); }
      else {
        // Stripe may prune idempotency keys after 24h. Never reuse an old request
        // for a new charge if the first response was lost before attachment.
        if (Date.now() - Date.parse(order.created_at) > 23 * 60 * 60 * 1000) throw new PublicError('checkout_expired', 409);
        phase = 'create_session';
        session = await stripe.createSession(cartCheckoutParameters(order, config.siteUrl, config.integrationIdentifier), 'pop-cart-' + order.id);
      }
      phase = 'validate_session';
      validateSession(session, order, config.liveMode);
      if (session.status !== 'open' || !allowedCheckoutUrl(session.url)) {
        console.error('Plant checkout redirect rejected', JSON.stringify({ phase:'validate_redirect',
          sessionStatus: ['open','complete','expired'].includes(session.status) ? session.status : 'other',
          ...checkoutUrlDiagnostic(session.url) }));
        throw new PublicError('checkout_expired', 409);
      }
      phase = 'attach_session';
      await db.attachCartSession(order.id, session.id);
      return json({ url: session.url }, 200, cors);
    } catch (error) {
      if (error instanceof PublicError) return json({ error: error.code }, error.status, cors);
      // Never return raw Stripe/DB responses or secrets to public callers.
      console.error('Plant checkout failed', JSON.stringify(safeDiagnostic(error, phase)));
      return json({ error: 'checkout_unavailable' }, 503, cors);
    }
  };
}
export function createWebhookHandler({ db, stripe, config }) {
  return async request => {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    if (!config.webhookReady) return json({ error: 'webhook_unavailable' }, 503);
    let event;
    try {
      const signature = request.headers.get('stripe-signature');
      if (!signature) throw new Error('Missing signature');
      event = await stripe.verifyEvent(await requestBody(request, 1024 * 1024), signature);
      if (event.livemode !== config.liveMode) throw new Error('Wrong mode');
    } catch { return json({ error: 'invalid_signature' }, 400); }
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired'].includes(event.type)) return json({ received: true });
    const eventSession = event.data?.object;
    // Ignore other applications sharing the Stripe account.
    if (eventSession?.metadata?.application !== APPLICATION) return json({ received: true });
    try {
      const version = eventSession.metadata.order_version;
      if (version && !['2','3','4'].includes(version)) throw new Error('Unknown order version');
      const isCart = Boolean(version);
      const order = await (isCart ? db.getCartOrder : db.getOrder)(eventSession.metadata.order_id);
      if (!order) throw new Error('Missing order');
      if (isCart && version !== cartVersion(order)) throw new Error('Event/order version mismatch');
      const session = await stripe.retrieveSession(eventSession.id);
      validateSession(session, order, config.liveMode);
      // Retrieve current state rather than trust webhook arrival order.
      const outcome = sessionOutcome(session, event.type);
      const customer = session.customer_details || {};
      const shipping = session.collected_information?.shipping_details || session.shipping_details || null;
      if (outcome === 'paid' && order.fulfilment === 'post' && (!shipping?.address || shipping.address.country !== 'AU')) throw new Error('Missing postal address');
      await (isCart ? db.applyCartEvent : db.applyEvent)({ eventId: event.id, orderId: order.id, sessionId: session.id, cartHash: order.cart_hash,
        paymentIntent: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null,
        outcome, totalCents: session.amount_total, subtotalCents: session.amount_total - session.total_details.amount_tax, taxCents: session.total_details.amount_tax,
        currency: session.currency, liveMode: session.livemode,
        customerName: customer.name || null, customerEmail: customer.email || null, customerPhone: customer.phone || null,
        shippingDetails: shipping });
      return json({ received: true });
    } catch {
      console.error('Plant preorder webhook requires retry');
      return json({ error: 'processing_failed' }, 500);
    }
  };
}
