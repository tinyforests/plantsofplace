'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const offers = require('../supabase/functions/_shared/offers.json');
const { taxa } = require('../data/email-species.json');
const sourcing = require('../data/supplier-sourcing.json');
test('all exact source selections and prices match the browser and server', async () => {
  const { validateCartPurchase } = await import('../supabase/functions/_shared/commerce.js');
  let counts = {greenlink:0,plantmark:0,kuranga:0};
  for (const o of offers) {
    counts[o.supplier]++;
    const plant = taxa.find(t=>t.scientificName===o.scientificName);
    assert.deepEqual(plant.retailOffers.find(x=>x.itemId===o.itemId), { itemId:o.itemId,size:o.size,priceCents:o.priceCents });
    const source = sourcing.sources.find(s=>s.scientificName===o.scientificName).sources;
    assert.ok(source[o.supplier]);
    if(o.supplier==='kuranga') assert.ok(!source.plantmark);
    assert.equal(o.priceCents,{greenlink:440,plantmark:2200,kuranga:3300}[o.supplier]);
    const body={pricingVersion:4,items:[{itemId:o.itemId,quantity:1}],fulfilment:'pickup',requestId:'01234567-89ab-4000-8000-0123456789ab'};
    assert.equal(validateCartPurchase(body,offers).items[0].offer.priceCents,o.priceCents);
    assert.throws(()=>validateCartPurchase({...body,items:[{...body.items[0],priceCents:1}]},offers));
    assert.throws(()=>validateCartPurchase(body,[{...o,priceCents:1}]));
    if(o.size==='14cm') assert.throws(()=>validateCartPurchase({...body,fulfilment:'post'},offers));
  }
  assert.deepEqual(counts,{greenlink:206,plantmark:48,kuranga:16});
  assert.equal(sourcing.sources.filter(s=>s.sources.plantmark&&s.sources.kuranga).length,9);
});
