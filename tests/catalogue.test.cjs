'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { taxa } = require('../data/email-species.json');
const { nameKey, catalogueURL, communityURL, plantParameter, findPlant, filterPlants } = require('../catalogue.js');

test('every production taxon has an exact unique route that round-trips', () => {
  assert.equal(taxa.length, 619);
  assert.equal(new Set(taxa.map(taxon => nameKey(taxon.scientificName))).size, taxa.length);
  taxa.forEach(taxon => {
    const url = new URL(catalogueURL(taxon.scientificName));
    assert.equal(url.origin, 'https://plantsofplace.com');
    assert.equal(url.pathname, '/catalogue.html');
    assert.deepEqual([...url.searchParams.keys()], ['plant']);
    assert.equal(findPlant(taxa, plantParameter(url.search).name), taxon);
    assert.ok(Array.isArray(taxon.evcs)); assert.ok(taxon.retailOffers.length);
  });
});

test('taxonomic qualifiers are retained and never mapped to a broader species', () => {
  const fixture = ['Eucalyptus radiata','Eucalyptus radiata ssp. radiata','Eucalyptus radiata s.l.'].map(scientificName => ({scientificName}));
  const generic = findPlant(fixture, 'Eucalyptus radiata');
  const subspecies = findPlant(fixture, 'Eucalyptus radiata ssp. radiata');
  const aggregate = findPlant(fixture, 'Eucalyptus radiata s.l.');
  assert.ok(generic && subspecies && aggregate);
  assert.notEqual(generic, subspecies);
  assert.notEqual(subspecies, aggregate);
  assert.equal(findPlant(taxa, 'Eucalyptus radiata unknown'), null);
  assert.equal(findPlant(fixture, '  EUCALYPTUS   RADIATA '), generic);
});

test('unrecognized and ambiguous routes never select an unrelated plant', () => {
  assert.deepEqual(plantParameter('?plant=Acacia&plant=Eucalyptus'), { name: '', invalid: true });
  assert.deepEqual(plantParameter('?plant='), { name: '', invalid: true });
  assert.equal(findPlant(taxa, '<img src=x onerror=alert(1)>'), null);
  assert.equal(findPlant(taxa, 'Dianella admixta'), null);
});

test('common names, botanical names and EVCs can be searched', () => {
  assert.deepEqual(filterPlants(taxa, 'Kangaroo Grass').map(taxon => taxon.scientificName), ['Themeda triandra']);
  assert.ok(filterPlants(taxa, 'EVC 55').some(taxon => taxon.evcs.some(evc => evc.code === '55')));
  assert.ok(filterPlants(taxa, 'Plains Grassy Woodland').length);
  assert.equal(filterPlants(taxa, '').length, 619);
  assert.equal(filterPlants(taxa, 'zzzz-no-such-plant').length, 0);
});

test('every mapped EVC links to its exact published community page', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const index = fs.readFileSync(path.join(__dirname, '../communities/index.html'), 'utf8');
  const routes = new Set([...index.matchAll(/href="(\/communities\/[^"]+)"/g)].map(match => match[1]));
  for (const taxon of taxa) {
    for (const evc of taxon.evcs) {
      assert.ok(routes.has(communityURL(evc)), evc.code + ' ' + evc.name);
    }
  }
  assert.equal(communityURL({ code: '55', name: 'Plains Grassy Woodland' }), '/communities/plains-grassy-woodland-evc-55/');
  assert.equal(communityURL({ code: '897', name: 'Plains Grassland / Plains Grassy Woodland Mosaic' }), '/communities/plains-grassland-plains-grassy-woodland-mosaic-evc-897/');
  assert.equal(communityURL({ code: '../index.html', name: 'Bad code' }), null);
});
