'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PRICES, POSTAGE_CENTS, MAX_LINES, STORAGE_KEY, savedCart, validEndpoint, checkoutURL, validateOffers, orderFor, orderTotalCents, PurchaseController, bindCartNavigation } = require('../purchase.js');
const productionOffers = require('../supabase/functions/_shared/offers.json');
const { taxa } = require('../data/email-species.json');
const endpoint = 'https://testproject.supabase.co/functions/v1/plant-commerce';
const stripeURL = 'https://checkout.stripe.com/g/pay/cs_live_example123#fid=example';
const response = value => ({ ok: true, json: async () => value });
const payloadFor = name => ({ enabled: true, pricingVersion: 4, offers: productionOffers.filter(offer => offer.scientificName === name), postageCents: 1395 });
const defaultFetcher = async (url, options) => response(options.method === 'GET' ? payloadFor(new URL(url).searchParams.get('plant')) : { url: stripeURL });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function storage(raw) { const map = new Map(raw ? [[STORAGE_KEY, raw]] : []); return { getItem: name => map.get(name) || null, setItem: (name, value) => map.set(name, value) }; }
let idSequence = 0;
function controller(fetcher = defaultFetcher, extra = {}) {
  const ui = new PurchaseController({ endpoint, fetcher, storage: storage(), makeId: () => '00000000-0000-4000-8000-' + String(++idSequence).padStart(12, '0'), ...extra });
  ui.setCatalogue(taxa); return ui;
}
async function add(ui, name = 'Themeda triandra', size = 'tubestock', quantity = 1) {
  await ui.selectPlant(taxa.find(plant => plant.scientificName === name));
  ui.choose('size', size); ui.choose('quantity', String(quantity));
  assert.equal(ui.addToCart(), true);
  return ui.state.cart.find(line => line.scientificName === name && line.size === size);
}
const snapshot = ui => JSON.parse(JSON.stringify(ui.state.cart));

test('size selection works independently of availability and survives a stock retry', async () => {
  const plant = taxa.find(t => t.scientificName === 'Bulbine bulbosa');
  const pot = payloadFor(plant.scientificName).offers.find(o => o.size === '14cm');
  let available = [];
  const ui = controller(async () => response({ enabled: true, pricingVersion: 4, offers: available }));
  await ui.selectPlant(plant);
  assert.equal(ui.state.size, 'tubestock');
  assert.equal(ui.state.status, 'unavailable');
  ui.choose('size', '14cm');
  assert.equal(ui.state.size, '14cm');
  assert.equal(ui.addToCart(), false);
  available = [pot];
  await ui.selectPlant(plant, ui.state.size);
  assert.equal(ui.selectedOffer().size, '14cm');
  assert.equal(ui.state.cart.length, 0);
  ui.choose('size', 'tubestock');
  assert.equal(ui.addToCart(), false);
  ui.choose('size', '14cm');
  assert.equal(ui.addToCart(), true);
  assert.equal(ui.state.fulfilment, 'pickup');
});

test('successful Add to cart reveals the rendered cart without a focus jump, respecting reduced motion', async () => {
  for (const reducedMotion of [false, true]) {
    const movements = [], focus = [], elements = {
      'purchase-form': new EventTarget(), 'cart-link': new EventTarget(),
      cart: { scrollIntoView: options => movements.push({ options, renderedQuantity }) },
      'cart-title': { focus: options => focus.push(options) }
    };
    let renderedQuantity = 0;
    const ui = controller(defaultFetcher, { onChange: state => { renderedQuantity = state.cart.reduce((sum, line) => sum + line.quantity, 0); } });
    bindCartNavigation(ui, {
      document: { getElementById: id => elements[id] },
      matchMedia: query => { assert.equal(query, '(prefers-reduced-motion: reduce)'); return { matches: reducedMotion }; }
    });
    const submit = () => {
      const event = new Event('submit', { cancelable: true });
      elements['purchase-form'].dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    };
    await ui.selectPlant(taxa.find(plant => plant.scientificName === 'Themeda triandra'));
    ui.choose('quantity', '2'); submit();
    assert.deepEqual(movements, [{ options: { behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' }, renderedQuantity: 2 }]);
    assert.deepEqual(focus, [{ preventScroll: true }]);

    ui.choose('quantity', '0'); submit(); // Invalid quantity stays at the form.
    ui.choose('quantity', '100'); submit(); // Existing two plus 100 exceeds the limit.
    assert.equal(ui.state.cart[0].quantity, 2);
    assert.equal(movements.length, 1); assert.equal(focus.length, 1);
    ui.updateQuantity(ui.state.cart[0].itemId, '3');
    ui.chooseFulfilment('pickup'); ui.clear();
    await ui.selectPlant(null); submit(); // Unavailable selection never navigates.
    assert.equal(movements.length, 1); assert.equal(focus.length, 1);

    const click = new Event('click', { cancelable: true });
    elements['cart-link'].dispatchEvent(click);
    assert.equal(click.defaultPrevented, true);
    assert.equal(movements.length, 2); assert.equal(focus.length, 2);
    assert.deepEqual(movements[1].options, { behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  }
});

test('all 662 real backend offers match the exact catalogue taxa and approved prices', async () => {
  const ui = controller();
  const accepted = [];
  assert.equal(taxa.length, 619); assert.equal(productionOffers.length, 662);
  for (const plant of taxa) {
    await ui.selectPlant(plant);
    assert.equal(ui.state.status, 'ready', plant.scientificName);
    assert.equal(ui.state.offers.length, plant.retailOffers.length, plant.scientificName);
    accepted.push(...ui.state.offers.map(offer => offer.itemId));
  }
  assert.equal(new Set(accepted).size, 662);
  assert.deepEqual(PRICES, { tubestock: 440, '14cm': 2200 });
  assert.equal(POSTAGE_CENTS, 1395);
  for (const offer of productionOffers) {
    assert.equal(offer.priceCents, {greenlink:440,studio:440,plantmark:2200,kuranga:3300}[offer.supplier]);
    assert.equal(offer.taxCents, Math.round(offer.priceCents / 11));
    assert.equal(offer.basePriceCents + offer.taxCents, offer.priceCents);
  }
});

test('an older offer response cannot enable payment, even with matching prices', async () => {
  for (const pricingVersion of [undefined, 2, 3, '4']) {
    let stale = false, posts = 0;
    const ui = controller(async (url, options) => {
      if (options.method === 'POST') { posts++; return response({ url: stripeURL }); }
      const data = payloadFor(new URL(url).searchParams.get('plant'));
      return response(stale ? { ...data, pricingVersion } : data);
    });
    await add(ui);
    stale = true;
    assert.equal(await ui.checkout(), false);
    assert.match(ui.state.error, /prices have changed/);
    await ui.selectPlant(ui.state.plant);
    assert.equal(ui.state.status, 'stale');
    assert.equal(ui.addToCart(), false);
    assert.equal(posts, 0);
  }
});

test('a price change between checking and payment keeps the cart without redirecting or retrying', async () => {
  let redirects = 0, posts = 0;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    posts++;
    return { ok: false, status: 409, json: async () => ({ error: 'prices_changed' }) };
  }, { onRedirect: () => redirects++ });
  await add(ui);
  const before = snapshot(ui);
  assert.equal(await ui.checkout(), false);
  assert.match(ui.state.error, /Refresh the catalogue/);
  assert.deepEqual(snapshot(ui), before);
  assert.equal(posts, 1);
  assert.equal(redirects, 0);
});

test('old saved selections use new prices, but an older checkout requires an explicit new order', async () => {
  const saved = storage();
  const ui = controller(defaultFetcher, { storage: saved });
  await add(ui);
  const original = JSON.parse(saved.getItem(STORAGE_KEY));
  assert.equal(original.pricingVersion, 4);
  delete original.pricingVersion; // Selection saved before the version 4 catalogue.
  const restored = controller(defaultFetcher, { storage: storage(JSON.stringify(original)) });
  assert.equal(orderTotalCents(restored.state), 1835);
  assert.match(restored.state.notice, /prices have changed/);
  assert.equal(await ui.checkout(), true);
  const previous = JSON.parse(saved.getItem(STORAGE_KEY));
  assert.equal(previous.checkout.pricingVersion, 4);
  delete previous.pricingVersion;
  for (const version of [undefined, 3]) {
    previous.checkout.pricingVersion = version;
    let requests = 0;
    const load = controller(async (...args) => { requests++; return defaultFetcher(...args); },
      { storage: storage(JSON.stringify(previous)) });
    assert.match(load.state.error, /Check your Stripe receipt/);
    assert.equal(orderFor(load.state), null);
    assert.equal(await load.checkout(), false);
    assert.equal(requests, 0);
    load.clear();
    await add(load);
    assert.equal(await load.checkout(), true);
    assert.notEqual(load.requestId, previous.checkout.requestId);
  }
});

test('different tubestock species share one postage charge and survive plant navigation', async () => {
  const ui = controller();
  await add(ui, 'Themeda triandra', 'tubestock', 2);
  await add(ui, 'Bulbine bulbosa', 'tubestock', 3);
  assert.equal(ui.state.cart.length, 2);
  assert.equal(orderTotalCents(ui.state), 3595, 'Five tubes plus one $13.95 postage charge');
  const before = snapshot(ui);
  await ui.selectPlant(taxa.find(plant => plant.scientificName === 'Eucalyptus radiata ssp. radiata'));
  assert.deepEqual(snapshot(ui), before);
  assert.equal(orderFor(ui.state).items.length, 2);
  ui.chooseFulfilment('pickup'); assert.equal(orderTotalCents(ui.state), 2200);
  ui.chooseFulfilment('post'); assert.equal(orderTotalCents(ui.state), 3595);
});

test('same variants consolidate; pots force the whole mixed cart to Auburn pickup', async () => {
  const ui = controller();
  await add(ui, 'Themeda triandra', 'tubestock', 2);
  await add(ui, 'Themeda triandra', 'tubestock', 3);
  assert.equal(ui.state.cart.length, 1); assert.equal(ui.state.cart[0].quantity, 5);
  const pot = await add(ui, 'Bulbine bulbosa', '14cm', 2);
  assert.equal(ui.state.fulfilment, 'pickup'); assert.equal(orderTotalCents(ui.state), 6600);
  assert.match(ui.state.notice, /whole order.*Auburn/);
  assert.equal(ui.chooseFulfilment('post'), false); assert.equal(ui.state.fulfilment, 'pickup');
  ui.remove(pot.itemId);
  assert.equal(ui.state.cart.length, 1); assert.equal(ui.chooseFulfilment('post'), true);
  assert.equal(orderTotalCents(ui.state), 3595);
});

test('cart persists across reload with exact qualifiers and both formats', async () => {
  const saved = storage(); const ui = controller(defaultFetcher, { storage: saved });
  await add(ui, 'Eucalyptus leucoxylon ssp. connata', 'tubestock', 4);
  await add(ui, 'Acacia acinacea', '14cm', 2);
  const reloaded = controller(defaultFetcher, { storage: saved });
  assert.deepEqual(snapshot(reloaded), snapshot(ui)); assert.equal(reloaded.state.fulfilment, 'pickup');
  assert.equal(orderTotalCents(reloaded.state), 8360);
  reloaded.clear(); assert.deepEqual(controller(defaultFetcher, { storage: saved }).state.cart, []);
});

test('quantity edits and removals recalculate totals; invalid edits prevent checkout', async () => {
  const ui = controller(); const line = await add(ui);
  ui.updateQuantity(line.itemId, '3'); assert.equal(orderTotalCents(ui.state), 2715);
  for (const value of ['', '0', '-1', '1.5', '101', 'NaN']) {
    assert.equal(ui.updateQuantity(line.itemId, value), false); assert.equal(orderFor(ui.state), null);
    assert.equal(await ui.checkout(), false);
  }
  ui.updateQuantity(line.itemId, '2'); assert.equal(orderTotalCents(ui.state), 2275);
  ui.remove(line.itemId); assert.equal(ui.state.cart.length, 0); assert.equal(orderFor(ui.state), null);
});

test('cart enforces 99 distinct variants and 100 per line without losing existing choices', async () => {
  const ui = controller();
  for (const offer of productionOffers.slice(0, MAX_LINES)) await add(ui, offer.scientificName, offer.size);
  const extra = productionOffers[MAX_LINES];
  await ui.selectPlant(taxa.find(plant => plant.scientificName === extra.scientificName)); ui.choose('size', extra.size);
  assert.equal(ui.addToCart(), false); assert.equal(ui.state.cart.length, MAX_LINES);
  const first = productionOffers[0];
  await add(ui, first.scientificName, first.size, 99);
  assert.equal(ui.state.cart.find(line => line.itemId === first.itemId).quantity, 100);
  assert.equal(ui.addToCart(), false);
});

test('corrupt or hostile saved carts fail closed and stored prices/URLs are discarded', async () => {
  const valid = controller(); await add(valid);
  const base = { version: 1, items: snapshot(valid), fulfilment: 'post' };
  for (const raw of ['not json', '{}', JSON.stringify({ ...base, items: [{ ...base.items[0], quantity: 101 }] }),
    JSON.stringify({ ...base, items: [...base.items, ...base.items] }), JSON.stringify({ ...base, fulfilment: 'drone' }),
    JSON.stringify({ ...base, items: [{ ...base.items[0], scientificName: '<img src=x onerror=alert(1)>' }] })]) {
    const ui = controller(defaultFetcher, { storage: storage(raw) });
    assert.equal(ui.state.cart.length, 0); assert.equal(await ui.checkout(), false);
    assert.ok(ui.state.storageNotice);
  }
  const polluted = JSON.stringify({ ...base, items: [{ ...base.items[0], priceCents: 1, url: 'https://evil.example', customerEmail: 'private@example.test' }] });
  const ui = controller(defaultFetcher, { storage: storage(polluted) });
  assert.deepEqual(Object.keys(ui.state.cart[0]).sort(), ['itemId', 'priceCents', 'quantity', 'scientificName', 'size']);
  assert.equal(orderTotalCents(ui.state), 1835);
  assert.throws(() => savedCart(JSON.stringify({ ...base, items: Array(100).fill(base.items[0]) })));
});

test('restored identity tampering is rejected after trusted offers are refetched', async () => {
  const valid = controller(); await add(valid);
  const altered = snapshot(valid); altered[0].scientificName = 'Bulbine bulbosa';
  let posts = 0;
  const ui = controller(async (url, options) => { if (options.method === 'POST') posts++; return defaultFetcher(url, options); },
    { storage: storage(JSON.stringify({ version: 1, items: altered, fulfilment: 'post' })) });
  assert.equal(await ui.checkout(), false); assert.equal(posts, 0); assert.match(ui.state.storageNotice, /no longer in our preorder range/); assert.equal(ui.state.cart.length,0);
});

test('checkout revalidates every plant and sends only canonical items, fulfilment, pricing version and request ID', async () => {
  const calls = [];
  const ui = controller(async (url, options) => { calls.push({ url, options }); return defaultFetcher(url, options); });
  await add(ui, 'Themeda triandra', 'tubestock', 3); await add(ui, 'Bulbine bulbosa', 'tubestock', 2);
  calls.length = 0;
  assert.equal(await ui.checkout(), true);
  assert.equal(calls.filter(call => call.options.method === 'GET').length, 2);
  const post = calls.find(call => call.options.method === 'POST');
  assert.equal(post.options.credentials, 'omit');
  const body = JSON.parse(post.options.body);
  assert.deepEqual(Object.keys(body).sort(), ['fulfilment', 'items', 'pricingVersion', 'requestId']);
  assert.equal(body.pricingVersion, 4);
  body.items.forEach(line => assert.deepEqual(Object.keys(line).sort(), ['itemId', 'quantity']));
  assert.equal(body.fulfilment, 'post'); assert.equal(body.items.length, 2);
});

test('retries, cancelled return and reload retain an exact cart request ID; changes get a new one', async () => {
  const saved = storage(), bodies = [];
  const fetcher = async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    bodies.push(JSON.parse(options.body)); throw new Error('Response lost');
  };
  const ui = controller(fetcher, { storage: saved }); const line = await add(ui);
  assert.equal(await ui.checkout(), false); assert.equal(await ui.checkout(), false);
  const reloaded = controller(fetcher, { storage: saved });
  assert.equal(await reloaded.checkout(), false);
  assert.equal(bodies[0].requestId, bodies[1].requestId); assert.equal(bodies[0].requestId, bodies[2].requestId);
  reloaded.updateQuantity(line.itemId, '2'); await reloaded.checkout();
  assert.notEqual(bodies[3].requestId, bodies[0].requestId);
  reloaded.chooseFulfilment('pickup'); await reloaded.checkout();
  assert.notEqual(bodies[4].requestId, bodies[3].requestId);
});

test('a double checkout click submits once and stale POST replies never redirect after a cart edit', async () => {
  const pending = deferred(); let posts = 0, redirects = 0;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    posts++; return pending.promise;
  }, { onRedirect: () => redirects++ });
  const line = await add(ui); const first = ui.checkout();
  assert.equal(await ui.checkout(), false);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(posts, 1);
  ui.updateQuantity(line.itemId, '2'); pending.resolve(response({ url: stripeURL }));
  assert.equal(await first, false); assert.equal(redirects, 0); assert.equal(ui.state.cart[0].quantity, 2);
});

test('removal, fulfilment and navigation invalidate an in-flight availability check without submitting', async () => {
  for (const action of ['remove', 'fulfilment', 'navigate']) {
    const pending = deferred(); let validating = false, posts = 0;
    const ui = controller(async (url, options) => {
      if (options.method === 'POST') { posts++; return response({ url: stripeURL }); }
      return validating ? pending.promise : defaultFetcher(url, options);
    });
    const line = await add(ui); validating = true; const checkout = ui.checkout();
    if (action === 'remove') ui.remove(line.itemId);
    if (action === 'fulfilment') ui.chooseFulfilment('pickup');
    if (action === 'navigate') await ui.selectPlant(null);
    pending.resolve(response(payloadFor('Themeda triandra')));
    assert.equal(await checkout, false); assert.equal(posts, 0);
  }
});

test('old selection responses cannot replace newer plant options or erase the cart', async () => {
  const old = deferred(), current = deferred(); let startRace = false, calls = 0;
  const ui = controller((url, options) => !startRace ? defaultFetcher(url, options) : (++calls === 1 ? old.promise : current.promise));
  await add(ui); const before = snapshot(ui); startRace = true;
  const a = ui.selectPlant(taxa.find(plant => plant.scientificName === 'Acacia acinacea'));
  const b = ui.selectPlant(taxa.find(plant => plant.scientificName === 'Bulbine bulbosa'));
  current.resolve(response(payloadFor('Bulbine bulbosa'))); await b;
  old.resolve(response(payloadFor('Acacia acinacea'))); await a;
  assert.equal(ui.state.plant.scientificName, 'Bulbine bulbosa'); assert.deepEqual(snapshot(ui), before);
});

test('changed offers, shipping, disabled service and untrusted redirects never start a payment', async () => {
  for (const alteration of ['price', 'postage', 'disabled', 'redirect']) {
    let checking = false, posts = 0, redirects = 0;
    const ui = controller(async (url, options) => {
      if (options.method === 'POST') { posts++; return response({ url: 'https://evil.example/pay' }); }
      const data = payloadFor(new URL(url).searchParams.get('plant'));
      if (checking && alteration === 'price') data.offers = data.offers.map(offer => ({ ...offer, priceCents: 1 }));
      if (checking && alteration === 'postage') data.postageCents = 1865;
      if (checking && alteration === 'disabled') data.enabled = false;
      return response(data);
    }, { onRedirect: () => redirects++ });
    await add(ui); checking = true;
    assert.equal(await ui.checkout(), false); assert.equal(redirects, 0);
    assert.equal(posts, alteration === 'redirect' ? 1 : 0); assert.equal(ui.state.cart.length, 1); assert.equal(ui.state.busy, false);
  }
});

test('unavailable storage does not prevent cart use and cross-tab changes cancel stale checkout', async () => {
  const blocked = controller(defaultFetcher, { storage: { getItem() { throw new Error('Private mode'); }, setItem() { throw new Error('Quota'); } } });
  await add(blocked); assert.equal(blocked.state.cart.length, 1); assert.match(blocked.state.storageNotice, /can’t be saved/);
  const pending = deferred(); let posts = 0;
  const ui = controller(async (url, options) => options.method === 'POST' ? (posts++, pending.promise) : defaultFetcher(url, options));
  await add(ui); const first = ui.checkout(); await new Promise(resolve => setImmediate(resolve)); assert.equal(posts, 1);
  ui.restoreFromStorage(null); pending.resolve(response({ url: stripeURL }));
  assert.equal(await first, false); assert.deepEqual(ui.state.cart, []);
});

test('endpoint and Stripe redirect boundaries remain strict', () => {
  assert.equal(validEndpoint(endpoint), endpoint);
  for (const url of ['', 'http://testproject.supabase.co/functions/v1/plant-commerce', endpoint + '?x=1', 'https://evil.example/plant-commerce']) assert.equal(validEndpoint(url), '');
  for (const route of ['c', 'g']) assert.equal(checkoutURL('https://checkout.stripe.com/' + route + '/pay/cs_test_123'), 'https://checkout.stripe.com/' + route + '/pay/cs_test_123');
  for (const url of ['javascript:alert(1)', 'https://checkout.stripe.com.evil.example/g/pay/cs_live_123', 'https://checkout.stripe.com@evil.example/c/pay/cs_live_123', 'https://checkout.stripe.com:444/g/pay/cs_live_123', 'https://checkout.stripe.com/redirect']) assert.equal(checkoutURL(url), null);
  const offer = productionOffers[0];
  assert.equal(validateOffers({ enabled: true, pricingVersion: 4, offers: [{ ...offer, scientificName: offer.scientificName + ' s.l.' }] }, offer.scientificName, [offer]).length, 0);
  assert.equal(validateOffers({ enabled: true, pricingVersion: 4, offers: [offer, offer] }, offer.scientificName, [offer]).length, 0);
});

test('confirmed expiry retires only the request ID; the next explicit retry starts a new checkout', async () => {
  const bodies = []; let first = true;
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    bodies.push(JSON.parse(options.body));
    if (first) { first = false; return { ok: false, status: 409, json: async () => ({ error: 'checkout_expired' }) }; }
    return response({ url: stripeURL });
  });
  await add(ui); const before = snapshot(ui);
  assert.equal(await ui.checkout(), false); assert.match(ui.state.error, /previous checkout expired/);
  assert.equal(bodies.length, 1, 'Expiry never automatically starts another checkout');
  assert.deepEqual(snapshot(ui), before); assert.equal(ui.requestId, null);
  assert.equal(await ui.checkout(), true); assert.notEqual(bodies[0].requestId, bodies[1].requestId);
});

test('a finished checkout asks for receipt review and retains the cart and request across reload', async () => {
  const saved = storage(), bodies = [];
  const fetcher = async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    bodies.push(JSON.parse(options.body));
    return { ok: false, status: 409, json: async () => ({ error: 'checkout_already_finished' }) };
  };
  const ui = controller(fetcher, { storage: saved }); await add(ui);
  const before = snapshot(ui); assert.equal(await ui.checkout(), false);
  assert.match(ui.state.error, /Check your Stripe receipt/); assert.doesNotMatch(ui.state.error, /payment confirmed/i);
  assert.deepEqual(snapshot(ui), before); assert.equal(ui.requestId, bodies[0].requestId);
  const reloaded = controller(fetcher, { storage: saved });
  assert.equal(reloaded.requestId, bodies[0].requestId); assert.equal(orderFor(reloaded.state), null);
  assert.equal(await reloaded.checkout(), false); assert.equal(bodies.length, 1);
  reloaded.clear(); await add(reloaded); await reloaded.checkout();
  assert.notEqual(bodies[1].requestId, bodies[0].requestId, 'A new order follows explicit clear and add actions');
});

test('503 and unsafe error bodies preserve retry identity; non-v4 request IDs never submit', async () => {
  const bodies = [];
  const ui = controller(async (url, options) => {
    if (options.method === 'GET') return defaultFetcher(url, options);
    bodies.push(JSON.parse(options.body));
    return { ok: false, status: 503, json: async () => ({ error: 'checkout_expired', message: '<script>private detail</script>' }) };
  });
  await add(ui); await ui.checkout(); await ui.checkout();
  assert.equal(bodies[0].requestId, bodies[1].requestId); assert.doesNotMatch(ui.state.error, /script|private detail|expired/);
  let posts = 0;
  const wrongVersion = controller(async (url, options) => { if (options.method === 'POST') posts++; return defaultFetcher(url, options); },
    { makeId: () => '00000000-0000-1000-8000-000000000001' });
  await add(wrongVersion);
  assert.equal(await wrongVersion.checkout(), false);
  assert.equal(await wrongVersion.checkout(), false, 'Retry cannot reuse a rejected UUID');
  assert.equal(posts, 0);
});

test('Kuranga retail price is charged only for its exact approved offer; no automatic substitute', async () => {
  const ui = controller();
  await add(ui, 'Acacia acinacea', '14cm', 2);
  await add(ui, 'Bulbine bulbosa', '14cm', 1);
  assert.equal(orderTotalCents(ui.state), 8800);
  const plant = taxa.find(t => t.scientificName === 'Bulbine bulbosa');
  const offer = productionOffers.find(o => o.scientificName === plant.scientificName && o.size === '14cm');
  assert.equal(validateOffers({ enabled:true, pricingVersion:4, offers:[{...offer,priceCents:3300}] },plant.scientificName,plant.retailOffers).length,0);
  assert.equal(await ui.checkout(),true);
});
