'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { checkoutReturnMessage } = require('../purchase.js');
const { plantParameter, findPlant } = require('../catalogue.js');
const { taxa } = require('../data/email-species.json');
const offers = require('../supabase/functions/_shared/offers.json');
const html = fs.readFileSync(path.join(__dirname, '../catalogue.html'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../purchase.js'), 'utf8');

function page(search, { legacyHTML = false } = {}) {
  const nodes = new Map(), events = new Map(), calls = [], redirects = [];
  let idsCreated = 0;
  const element = value => ({ value, textContent: '', hidden: false, disabled: false, listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; } });
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(match[1], element(''));
  if (legacyHTML) nodes.delete('checkout-return');
  const sizes = ['tubestock', '14cm'].map(element);
  const postOption = element('post');
  nodes.get('plant-fulfilment').querySelector = () => postOption;
  const window = {
    location: { search, assign: url => redirects.push(url) },
    document: { getElementById: id => nodes.get(id), querySelectorAll: () => sizes },
    PLANTS_OF_PLACE_COMMERCE: { endpoint: 'https://testproject.supabase.co/functions/v1/plant-commerce' },
    crypto: { randomUUID() { idsCreated++; return '00000000-0000-4000-8000-000000000001'; } },
    addEventListener: (name, listener) => events.set(name, listener),
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.equal(options.method, 'GET', 'A return URL must never submit a checkout or create an order');
      const name = new URL(url).searchParams.get('plant');
      return { ok: true, json: async () => ({ enabled: true, offers: offers.filter(offer => offer.scientificName === name), postageCents: 1865 }) };
    }
  };
  vm.runInNewContext(source, { window, URL, URLSearchParams, Intl, AbortController, setTimeout, clearTimeout });
  return {
    nodes, calls, redirects, window, idsCreated: () => idsCreated,
    selectFromURL: () => events.get('plantsofplace:selection')({ detail: { plant: findPlant(taxa, plantParameter(window.location.search).name) } })
  };
}

test('a forged return URL only acknowledges navigation and preserves the selected plant', async () => {
  const search = '?plant=Themeda%20triandra&checkout=returned&paid=true&session_id=cs_live_forged';
  const p = page(search);
  const notice = p.nodes.get('checkout-return');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /If your payment completed/);
  assert.doesNotMatch(notice.textContent, /payment (?:is |was )?confirmed|order confirmed|cs_live_forged/i);
  assert.equal(p.calls.length, 0);
  await p.selectFromURL();
  assert.equal(p.calls.length, 1);
  assert.equal(new URL(p.calls[0].url).searchParams.get('plant'), 'Themeda triandra');
  assert.equal(p.window.location.search, search);
  assert.equal(p.nodes.get('purchase-button').disabled, false);
  assert.match(p.nodes.get('purchase-status').textContent, /Available to preorder/);
  assert.equal(p.idsCreated(), 0);
  assert.deepEqual(p.redirects, []);
  assert.match(html, /id="checkout-return"[^>]*role="status"[^>]*aria-atomic="true"[^>]*hidden/);
});

test('a cancelled checkout leaves selection controls available and does not submit an order', async () => {
  const p = page('?plant=Bulbine%20bulbosa&checkout=cancelled');
  await p.selectFromURL();
  assert.equal(p.nodes.get('checkout-return').hidden, false);
  assert.match(p.nodes.get('checkout-return').textContent, /Checkout was closed/);
  assert.equal(new URL(p.calls[0].url).searchParams.get('plant'), 'Bulbine bulbosa');
  assert.equal(p.nodes.get('purchase-button').disabled, false);
  p.nodes.get('plant-quantity').listeners.input({ target: { value: '3' } });
  assert.equal(p.nodes.get('purchase-total').textContent, 'Total $31.85 incl. GST');
  assert.equal(p.calls.length, 1);
  assert.equal(p.idsCreated(), 0);
});

test('normal and ambiguous URLs have no return banner, including after choosing another plant', async () => {
  for (const query of ['', '&checkout=paid', '&checkout=returned&checkout=cancelled', '&checkout=%3Cscript%3E']) {
    const p = page('?plant=Themeda%20triandra' + query);
    assert.equal(p.nodes.get('checkout-return').hidden, true);
    assert.equal(p.nodes.get('checkout-return').textContent, '');
    assert.equal(p.calls.length, 0);
  }
  const p = page('?plant=Themeda%20triandra&checkout=returned');
  p.window.location.search = '?plant=Bulbine%20bulbosa';
  await p.selectFromURL();
  assert.equal(p.nodes.get('checkout-return').hidden, true);
  assert.equal(p.nodes.get('checkout-return').textContent, '');
  assert.equal(new URL(p.calls[0].url).searchParams.get('plant'), 'Bulbine bulbosa');
  assert.equal(checkoutReturnMessage('?payment_status=paid'), '');
});

test('cached HTML without the optional return notice still enables the preorder form', async () => {
  const p = page('?plant=Themeda%20triandra&checkout=returned', { legacyHTML: true });
  await p.selectFromURL();
  assert.equal(p.nodes.get('purchase-button').disabled, false);
  assert.equal(p.calls.length, 1);
  assert.equal(p.idsCreated(), 0);
});
