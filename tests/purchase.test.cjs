'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validEndpoint, checkoutURL, validateOffers, orderFor, orderTotalCents, PurchaseController } = require('../purchase.js');
const productionOffers = require('../supabase/functions/_shared/offers.json');
const endpoint = 'https://testproject.supabase.co/functions/v1/plant-commerce';
const plant = { scientificName: 'Themeda triandra' };
const tube = productionOffers.find(offer => offer.scientificName === plant.scientificName && offer.size === 'tubestock');
const pot = productionOffers.find(offer => offer.scientificName === plant.scientificName && offer.size === '14cm');
const id = tube.itemId, potId = pot.itemId;
const payload = { enabled: true, offers: [tube, pot], postageCents: 1865 };
const stripeURL = 'https://checkout.stripe.com/c/pay/cs_test_a123#fid=example';
const response = value => ({ ok: true, json: async () => value });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function controller(fetcher, extras = {}) {
  let sequence = 0;
  return new PurchaseController({ endpoint, fetcher, makeId: () => '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0'), ...extras });
}

test('all 680 real backend offers are accepted for their exact catalogue plant', async () => {
  const { taxa } = require('../data/email-species.json');
  assert.equal(productionOffers.length, 680);
  assert.equal(taxa.length, 340);
  const accepted = [];
  for (const taxon of taxa) {
    const offers = productionOffers.filter(offer => offer.scientificName === taxon.scientificName);
    const ui = controller(async () => response({ enabled: true, offers, postageCents: 1865 }));
    await ui.selectPlant(taxon);
    assert.equal(ui.state.status, 'ready', taxon.scientificName);
    assert.equal(ui.state.offers.length, 2, taxon.scientificName);
    assert.deepEqual(ui.state.offers.map(offer => offer.itemId).sort(), offers.map(offer => offer.itemId).sort());
    accepted.push(...ui.state.offers.map(offer => offer.itemId));
  }
  assert.equal(new Set(accepted).size, 680);
});

test('approved preorder totals include flat postage only for posted tubestock', async () => {
  const ui = controller(async () => response(payload));
  await ui.selectPlant(plant);
  ui.choose('quantity', '3');
  assert.equal(orderTotalCents(ui.state), 3185);
  ui.choose('fulfilment', 'pickup');
  assert.equal(orderTotalCents(ui.state), 1320);
  ui.choose('size', '14cm'); ui.choose('quantity', '2');
  assert.equal(orderTotalCents(ui.state), 4400);
  assert.equal(ui.state.fulfilment, 'pickup');
  ui.choose('fulfilment', 'post');
  assert.equal(orderTotalCents(ui.state), null);
});

test('unconfigured or invalid endpoints make no external request', async () => {
  for (const value of ['', 'http://testproject.supabase.co/functions/v1/plant-commerce', endpoint + '?plant=x', 'https://evil.example/plant-commerce']) {
    assert.equal(validEndpoint(value), '');
    const ui = controller(() => { throw new Error('Must not fetch'); }, { endpoint: value });
    await ui.selectPlant(plant);
    assert.equal(ui.state.status, 'disabled');
    assert.equal(await ui.checkout(), false);
  }
});

test('offers must match exact taxonomy, approved prices and fulfilment, with preorder explicit', () => {
  assert.equal(validateOffers(payload, plant.scientificName).length, 2);
  for (const bad of [
    { ...tube, priceCents: 1 }, { ...tube, scientificName: 'Themeda triandra s.l.' },
    { ...tube, preorder: false }, { ...tube, preorder: undefined },
    { ...tube, itemId: '<script>' }, { ...pot, fulfilment: ['post'] },
    { ...tube, fulfilment: ['pickup', 'unknown'] }
  ]) assert.equal(validateOffers({ offers: [bad] }, plant.scientificName).length, 0);
  assert.equal(validateOffers({ ...payload, enabled: false }, plant.scientificName).length, 0);
  assert.equal(validateOffers({ offers: [tube, { ...tube, itemId: potId }] }, plant.scientificName).length, 0);
});

test('checkout URL accepts only Stripe-hosted Checkout session paths', () => {
  assert.equal(checkoutURL(stripeURL), stripeURL);
  const currentStripeURL = 'https://checkout.stripe.com/g/pay/cs_test_a123#fid=example';
  assert.equal(checkoutURL(currentStripeURL), currentStripeURL);
  for (const value of [
    'javascript:alert(1)', 'http://checkout.stripe.com/c/pay/cs_test_a123',
    'https://checkout.stripe.com.evil.example/c/pay/cs_test_a123',
    'https://checkout.stripe.com@evil.example/c/pay/cs_test_a123',
    'https://user:password@checkout.stripe.com/c/pay/cs_test_a123',
    'https://checkout.stripe.com:444/c/pay/cs_test_a123',
    'https://checkout.stripe.com/redirect?url=https://evil.example',
    'https://payments.example/c/pay/cs_test_a123'
    , 'https://checkout.stripe.com/x/pay/cs_test_a123'
  ]) assert.equal(checkoutURL(value), null, value);
});

test('quantity, fixed postage and pot pickup rules fail closed', async () => {
  const ui = controller(async () => response(payload));
  await ui.selectPlant(plant);
  assert.deepEqual(orderFor(ui.state), { itemId: id, quantity: 1, fulfilment: 'post' });
  for (const quantity of ['0', '-2', '1.5', '101', 'NaN', '']) {
    ui.choose('quantity', quantity); assert.equal(orderFor(ui.state), null);
  }
  ui.choose('quantity', '2'); ui.state.postageCents = null;
  assert.equal(orderFor(ui.state), null);
  ui.choose('fulfilment', 'pickup'); assert.ok(orderFor(ui.state));
  ui.choose('size', '14cm'); assert.equal(ui.state.fulfilment, 'pickup');
  ui.choose('fulfilment', 'post'); assert.equal(orderFor(ui.state), null);
});

test('stale availability results cannot replace a newly selected plant', async () => {
  const old = deferred(), current = deferred(); let calls = 0;
  const ui = controller(() => (++calls === 1 ? old.promise : current.promise));
  const a = ui.selectPlant(plant);
  const other = { scientificName: 'Bulbine bulbosa' };
  const b = ui.selectPlant(other);
  current.resolve(response({ ...payload, offers: [{ ...tube, scientificName: other.scientificName }] })); await b;
  old.resolve(response(payload)); await a;
  assert.equal(ui.state.plant.scientificName, other.scientificName);
  assert.equal(ui.state.offers[0].scientificName, other.scientificName);
});

test('failed availability lookup exposes retry and leaves checkout disabled', async () => {
  let calls = 0;
  const ui = controller(async () => { if (++calls === 1) throw new Error('Network'); return response(payload); });
  await ui.selectPlant(plant);
  assert.equal(ui.state.status, 'error'); assert.equal(orderFor(ui.state), null);
  await ui.selectPlant(plant);
  assert.equal(ui.state.status, 'ready'); assert.ok(orderFor(ui.state));
});

test('payment retries reuse the idempotency request and never send client prices', async () => {
  const bodies = []; let postCount = 0, redirect;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return response(payload);
    bodies.push(JSON.parse(options.body));
    assert.equal(options.credentials, 'omit');
    if (++postCount === 1) throw new Error('Connection lost');
    return response({ url: stripeURL });
  }, { onRedirect: url => { redirect = url; } });
  await ui.selectPlant(plant);
  assert.equal(await ui.checkout(), false); assert.equal(ui.state.busy, false);
  assert.equal(await ui.checkout(), true);
  assert.equal(redirect, stripeURL);
  assert.deepEqual(Object.keys(bodies[0]).sort(), ['fulfilment', 'itemId', 'quantity', 'requestId']);
  assert.equal(bodies[0].requestId, bodies[1].requestId);
});

test('double clicks make one request, and changing plants prevents stale checkout redirect', async () => {
  const payment = deferred(); let posts = 0, redirects = 0;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return response(payload);
    posts++; return payment.promise;
  }, { onRedirect: () => redirects++ });
  await ui.selectPlant(plant);
  const first = ui.checkout();
  assert.equal(await ui.checkout(), false); assert.equal(posts, 1);
  await ui.selectPlant(null);
  payment.resolve(response({ url: stripeURL }));
  assert.equal(await first, false); assert.equal(redirects, 0); assert.equal(ui.state.plant, null);
});

test('changing quantities invalidates an in-flight checkout and creates a fresh request ID', async () => {
  const payment = deferred(); const bodies = []; let redirects = 0;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return response(payload);
    bodies.push(JSON.parse(options.body));
    return bodies.length === 1 ? payment.promise : response({ url: stripeURL });
  }, { onRedirect: () => redirects++ });
  await ui.selectPlant(plant); const first = ui.checkout();
  ui.choose('quantity', '2'); payment.resolve(response({ url: stripeURL }));
  assert.equal(await first, false); assert.equal(redirects, 0);
  await ui.checkout(); assert.notEqual(bodies[0].requestId, bodies[1].requestId);
  assert.equal(bodies[1].quantity, 2);
});

test('an untrusted payment redirect never navigates and permits a safe retry', async () => {
  let redirects = 0;
  const ui = controller(async (url, options) => response(options.method === 'GET' ? payload : { url: 'https://evil.example' }), { onRedirect: () => redirects++ });
  await ui.selectPlant(plant); assert.equal(await ui.checkout(), false);
  assert.equal(redirects, 0); assert.equal(ui.state.busy, false); assert.ok(ui.state.error);
});
