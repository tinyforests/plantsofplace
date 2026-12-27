'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { taxa } = require('../data/email-species.json');
const { studioListings, auburnStock, mergeListings, filterPlants, findPlant, studioPrices,
  stockText, enquiryURL, plantParameter, catalogueURL } = require('../catalogue.js');
const name = 'Banksia blechnifolia';
const pot = { plant_size: '14cm', price_cents: 2200, in_stock: true };
const tube = { plant_size: 'tubestock', price_cents: 440, in_stock: false };
const row = (scientific_name = name, sizes = [pot]) => ({ scientific_name, sizes });

test('the two public feeds share no session, query or customer information', async () => {
  for (const [request, rpc] of [[studioListings, 'plant_studio_listings'], [auburnStock, 'plant_in_stock']]) {
    let called;
    await request(async (url, options) => {
      called = { url, options };
      return { ok: true, json: async () => [] };
    });
    assert.equal(called.url, 'https://etusezzqkjvbyackadag.supabase.co/rest/v1/rpc/' + rpc);
    const { method, credentials, body, referrerPolicy, redirect, cache, headers } = called.options;
    assert.deepEqual([method, credentials, body, referrerPolicy, redirect, cache],
      ['POST', 'omit', '{}', 'no-referrer', 'error', 'no-store']);
    assert.deepEqual(Object.keys(headers).sort(), ['Content-Type', 'apikey']);
    assert.match(headers.apikey, /^sb_publishable_/);
  }
});

test('studio listings join the alphabetical catalogue once and keep ecological taxa untouched', () => {
  const original = JSON.stringify(taxa);
  const merged = mergeListings(taxa, [
    row(), row(' BANKSIA  blechnifolia ', [tube, pot]), row('  THEMEDA  triandra '), row('Banksia blechnifolia s.l.')
  ]);
  assert.equal(taxa.length, 227);
  assert.equal(JSON.stringify(taxa), original);
  assert.equal(merged.length, 229);
  assert.equal(findPlant(merged, 'Themeda triandra'), findPlant(taxa, 'Themeda triandra'));
  assert.deepEqual(merged, merged.slice().sort((a, b) => a.scientificName.localeCompare(b.scientificName, 'en-AU')));
  const selected = findPlant(merged, plantParameter(new URL(catalogueURL(name)).search).name);
  assert.deepEqual(selected, { scientificName: name, commonNames: [], layers: [], evcs: [],
    studioSizes: [{ size: '14cm', cents: 2200, inStock: true }, { size: 'tubestock', cents: 440, inStock: false }] });
  assert.equal(studioPrices(selected), '14 cm pot $22.00 · Tubestock $4.40');
  assert.ok(filterPlants(merged, 'blech banksia').includes(selected));
  assert.deepEqual(filterPlants(merged, 'EVC 55'), filterPlants(taxa, 'EVC 55'));
});

test('invalid names, sizes and prices never create a listing or mail header', () => {
  const invalid = [0, -1, '2200', 1.1, null, Infinity].map(price_cents => ({ ...pot, price_cents }));
  assert.equal(mergeListings(taxa, [null, {}, row(name, [...invalid, null, { ...pot, plant_size: 'other' }]),
    row('  '), row('name\r\nbcc:someone@example.org'), row('\ud800'), row(name, {})]), taxa);
  const title = 'Banksia & Co?subject=spam#test';
  const mail = new URL(enquiryURL(title, '14cm'));
  assert.equal(mail.protocol, 'mailto:');
  assert.equal(mail.pathname, 'hello@gardenerandson.com');
  assert.deepEqual([...mail.searchParams], [['subject', 'Plant enquiry — ' + title + ' — 14 cm pot']]);
});

test('positive stock is per exact size and species, unknown counts never imply availability', async () => {
  const stock = await auburnStock(async () => Response.json([
    { scientific_name: name, plant_size: '14cm' }, { scientific_name: name, plant_size: '14cm' },
    { scientific_name: name + ' s.l.', plant_size: 'tubestock' },
    { scientific_name: name, plant_size: 'unknown' }, null, {}
  ]));
  assert.deepEqual([...stock.get(name)], ['14cm']);
  assert.deepEqual([...stock.get(name + ' s.l.')], ['tubestock']);
  const [plant] = mergeListings([], [row(name, [{ ...pot, in_stock: 'true' }])]);
  assert.equal(stockText(plant.studioSizes[0].inStock), 'Enquire about availability');
  assert.equal(stockText(false), 'Out of stock at Auburn');
  assert.equal(stockText(true), 'In stock at Auburn');
});

test('failed and malformed studio responses leave the original catalogue and stock unmodified', async () => {
  for (const fetch of [async () => { throw Error('offline'); }, async () => ({ ok: false }), async () => Response.json({})]) {
    assert.equal(mergeListings(taxa, await studioListings(fetch)), taxa);
    assert.equal((await auburnStock(fetch)).size, 0);
  }
});
