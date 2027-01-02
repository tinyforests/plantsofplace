'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recentSpecies, sortGrid } = require('../plant-order.js');
const { taxa } = require('../data/email-species.json');
const { filterPlants } = require('../catalogue.js');

const ranks = rows => recentSpecies(async () => ({ ok: true, json: async () => rows }));
function grid(names, palette = false) {
  const children = names.map(name => palette
    ? { dataset: {}, querySelector: selector => selector === '.bot' && { textContent: name } }
    : { dataset: { plant: name } });
  return {
    children,
    insertBefore(card, before) {
      children.splice(children.indexOf(card), 1);
      children.splice(children.indexOf(before), 0, card);
    }
  };
}
const names = list => list.children.map(card => card.dataset.plant || card.querySelector('.bot').textContent);

test('the independent ordering request uses a public RPC and no identifying data', async () => {
  const order = await recentSpecies(async (url, options) => {
    assert.equal(url, 'https://etusezzqkjvbyackadag.supabase.co/rest/v1/rpc/plant_recent_species');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, '{}');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.deepEqual(Object.keys(options.headers).sort(), ['Content-Type', 'apikey']);
    assert.match(options.headers.apikey, /^sb_publishable_/);
    return { ok: true, json: async () => ['Themeda triandra', 'Bulbine bulbosa', 'Themeda triandra'] };
  });
  assert.deepEqual([...order], [['Themeda triandra', 0], ['Bulbine bulbosa', 1]]);
});

test('recent order works on the whole catalogue and filtered results without changing the A–Z source', async () => {
  const changed = ['Eucalyptus radiata ssp. radiata', 'Themeda triandra', 'Eucalyptus radiata s.l.'];
  const order = await ranks(['Unlisted plant', ...changed, 'eucalyptus radiata']);
  for (const term of ['', 'Eucalyptus radiata', 'Kangaroo Grass', 'EVC 55', 'no matches']) {
    const source = filterPlants(taxa, term).map(item => item.scientificName);
    const list = grid(source);
    const original = list.children.slice();
    sortGrid(list, order);
    assert.deepEqual(names(list), [...changed.filter(name => source.includes(name)), ...source.filter(name => !changed.includes(name))]);
    assert.deepEqual(new Set(list.children), new Set(original));
    assert.deepEqual(filterPlants(taxa, term).map(item => item.scientificName), source);
  }
});

test('sorting each palette layer never moves a plant to another layer or drops an unmatched card', async () => {
  const order = await ranks(['Herb two', 'Tree two', 'Herb one', 'Tree one']);
  const trees = grid(['Tree one', 'Tree two'], true);
  const herbs = grid(['Herb one', 'Other', 'Herb two'], true);
  sortGrid(trees, order);
  sortGrid(herbs, order);
  assert.deepEqual(names(trees), ['Tree two', 'Tree one']);
  assert.deepEqual(names(herbs), ['Herb two', 'Herb one', 'Other']);
});

test('unavailable and malformed orders leave the original cards in place', async () => {
  const list = grid(['A', 'B']);
  for (const order of [await recentSpecies(async () => ({ ok: false })), await ranks(null),
    await ranks([null, 1, {}, '', ['B']]), await ranks({ B: 1 }), await ranks(['C'])]) {
    sortGrid(list, order);
    assert.deepEqual(names(list), ['A', 'B']);
  }
});
