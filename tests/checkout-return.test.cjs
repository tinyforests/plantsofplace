'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkoutReturnMessage, PurchaseController, STORAGE_KEY } = require('../purchase.js');
const { taxa } = require('../data/email-species.json');
const offers = require('../supabase/functions/_shared/offers.json');
const html = fs.readFileSync(path.join(__dirname, '../catalogue.html'), 'utf8');

test('forged returned/cancelled parameters never clear a saved cart, submit or confirm a payment', () => {
  const offer = offers.find(item => item.scientificName === 'Themeda triandra' && item.size === 'tubestock');
  const stored = JSON.stringify({ version: 1, fulfilment: 'post', items: [{ itemId: offer.itemId, scientificName: offer.scientificName, size: offer.size, quantity: 2 }] });
  for (const search of ['?plant=Themeda%20triandra&checkout=returned&paid=true&session_id=forged', '?checkout=cancelled']) {
    let calls = 0, writes = 0;
    const ui = new PurchaseController({ endpoint: 'https://test.supabase.co/functions/v1/plant-commerce', fetcher: () => { calls++; },
      storage: { getItem: key => key === STORAGE_KEY ? stored : null, setItem() { writes++; } } });
    ui.setCatalogue(taxa);
    const notice = checkoutReturnMessage(search);
    assert.ok(notice); assert.doesNotMatch(notice, /payment confirmed|order confirmed|forged/i);
    if (search.includes('returned')) assert.match(notice, /If your payment completed/);
    assert.equal(ui.state.cart.length, 1); assert.equal(ui.state.cart[0].quantity, 2);
    assert.equal(calls, 0); assert.equal(writes, 0);
  }
  assert.match(html, /id="checkout-return"[^>]*role="status"[^>]*aria-atomic="true"[^>]*hidden/);
  assert.match(html, /id="clear-cart"[^>]*type="button"/, 'Clearing a retained cart is an explicit buyer action');
});

test('normal, unknown and ambiguous return URLs show no payment acknowledgement', () => {
  for (const search of ['', '?plant=Themeda%20triandra', '?checkout=paid', '?payment_status=paid', '?checkout=returned&checkout=cancelled', '?checkout=%3Cscript%3E']) assert.equal(checkoutReturnMessage(search), '');
});
