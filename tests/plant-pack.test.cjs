'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PurchaseController, orderFor, orderTotalCents } = require('../purchase.js');
const pack = require('../data/plant-packs.json')['55'];
const offer = (n) => ({ itemId: 'pop-' + String(n).padStart(24, '0'), size: 'tubestock', priceCents: 440 });
const taxa = pack.plants.map(([, , scientificName], n) => ({ scientificName, retailOffers: [offer(n)] }));
const controller = () => { const c = new PurchaseController({ fetcher: async () => {}, makeId: () => '' }); return c; };

test('buying the pack fills the cart with all 20 plants at the pack price', () => {
  const c = controller(); c.setCatalogue(taxa); c.chooseFulfilment('pickup');
  assert.equal(c.addPack(pack), true);
  assert.deepEqual(c.state.cart.map(l => [l.quantity, l.scientificName]), pack.plants.map(([q, , s]) => [q, s]));
  assert.equal(orderTotalCents(c.state), pack.priceCents);
  assert.ok(orderFor(c.state));
  c.chooseFulfilment('post'); assert.equal(orderTotalCents(c.state), pack.priceCents + 1395);
  assert.equal(c.addPack(pack), true); // A second pack adds to the same lines.
  assert.equal(c.state.cart.length, pack.plants.length);
  assert.equal(c.state.cart.reduce((n, l) => n + l.quantity, 0), 40);
});
test('a pack with a plant missing adds nothing and leaves the cart alone', () => {
  const c = controller(); c.setCatalogue(taxa.slice(1)); 
  assert.equal(c.addPack({ title: 'One', plants: [pack.plants[1]] }), true);
  const before = JSON.stringify(c.state.cart);
  assert.equal(c.addPack(pack), false); assert.equal(c.addPack(null), false);
  assert.equal(JSON.stringify(c.state.cart), before);
  assert.match(c.state.error, /can’t be ordered online/);
});
