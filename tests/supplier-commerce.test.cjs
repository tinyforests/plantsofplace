'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const offers = require('../supabase/functions/_shared/offers.json');
const { taxa } = require('../data/email-species.json');
const sourcing = require('../data/supplier-sourcing.json');
test('all exact source selections and prices match the browser and server', async () => {
  const { validateCartPurchase } = await import('../supabase/functions/_shared/commerce.js');
  let counts = {greenlink:0,studio:0,plantmark:0,kuranga:0};
  for (const o of offers) {
    counts[o.supplier]++;
    const plant = taxa.find(t=>t.scientificName===o.scientificName);
    assert.deepEqual(plant.retailOffers.find(x=>x.itemId===o.itemId), { itemId:o.itemId,size:o.size,priceCents:o.priceCents });
    const source = sourcing.sources.find(s=>s.scientificName===o.scientificName).sources;
    assert.ok(source[o.supplier]);
    if(o.supplier==='kuranga') assert.ok(!source.plantmark);
    assert.equal(o.priceCents,{greenlink:440,studio:440,plantmark:2200,kuranga:3300}[o.supplier]);
    const body={pricingVersion:4,items:[{itemId:o.itemId,quantity:1}],fulfilment:'pickup',requestId:'01234567-89ab-4000-8000-0123456789ab'};
    assert.equal(validateCartPurchase(body,offers).items[0].offer.priceCents,o.priceCents);
    assert.throws(()=>validateCartPurchase({...body,items:[{...body.items[0],priceCents:1}]},offers));
    assert.throws(()=>validateCartPurchase(body,[{...o,priceCents:1}]));
    if(o.size==='14cm') assert.throws(()=>validateCartPurchase({...body,fulfilment:'post'},offers));
  }
  assert.deepEqual(counts,{greenlink:206,studio:1,plantmark:48,kuranga:407});
  assert.equal(sourcing.sources.filter(s=>s.sources.plantmark&&s.sources.kuranga).length,9);
});

test('expanded native nursery offers have supplier reference, no inferred local EVC and no known grafted listing', () => {
  const photos = require('../data/plant-images.json').photos;
  const held = sourcing.kuranga_range_audit.held;
  assert.equal(sourcing.kuranga_range_audit.rows_observed, 458);
  assert.equal(sourcing.kuranga_range_audit.pages, 23);
  assert.equal(taxa.length, 619);
  for (const t of taxa.filter(x => x.supplierPhotoUrl)) {
    assert.equal(new URL(t.supplierPhotoUrl).origin, 'https://www.kuranga.com.au');
    const s = sourcing.sources.find(s => s.scientificName === t.scientificName);
    assert.ok(s.sources.kuranga);
    if (t.layers.includes('Layer to confirm')) assert.deepEqual(t.evcs, []);
    if (t.scientificName.includes('‘') && photos[t.scientificName]) {
      assert.equal((photos[t.scientificName].inat_taxon ?? photos[t.scientificName].commons_taxon), t.scientificName);
    }
  }
  for (const h of held.filter(h => h.reason.startsWith('Grafted'))) {
    assert.ok(!taxa.some(t => t.scientificName === h.name && sourcing.sources.find(s => s.scientificName === t.scientificName).sources.kuranga));
  }
});

test('the packed offers that checkout deploys are identical to offers.json', async () => {
  const { default: packed } = await import('../supabase/functions/_shared/offers-packed.js');
  assert.deepEqual(packed, offers);
});
