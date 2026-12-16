'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { galleries, publishedPhotos } = require('../plant-gallery.js');
const { taxa } = require('../data/email-species.json');
const { photos } = require('../data/plant-images.json');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const origin = 'https://etusezzqkjvbyackadag.supabase.co';
const bucket = origin + '/storage/v1/object/public/plant-species-photos/';
const species = '7abca5dd-3163-41be-84de-ec9fd3d54966';
const shots = [1, 2, 3, 4].map(n => bucket + species + '/e9579989-56b8-4399-998e-4d492cca86a' + n + '.jpg');
const row = (image_urls, scientific_name = 'Eucalyptus radiata') => ({ scientific_name, image_urls });

test('published galleries preserve exact qualifiers, photo order and three unique slots', () => {
  const other = shots[3].replace(species, 'c593738b-e377-42a4-ac72-177e88a5bfd1');
  const result = galleries([row([shots[2], shots[2], other, ...shots]), row([other], 'Eucalyptus radiata s.l.')]);
  assert.deepEqual(result.get('Eucalyptus radiata'), [shots[2], shots[0], shots[1]]);
  assert.deepEqual(result.get('Eucalyptus radiata s.l.'), [other]);
  assert.equal(result.has('Eucalyptus radiata ssp. radiata'), false);
  assert.equal(result.has('eucalyptus radiata'), false);
  assert.equal(galleries(null).size, 0);
});

test('invalid rows and URLs outside the exact public species folder format are ignored', () => {
  const url = shots[0];
  const bad = [
    url.replace('https:', 'http:'), url.replace('https://', 'https://name@'),
    url.replace('.co/', '.co.example.org/'), url.replace('.co/', '.co:8080/'),
    url.replace('plant-species-photos', 'product-photos'), url.replace('/public/', '/private/'),
    url.replace(species, 'not-a-species'), url.replace(species, '../' + species),
    url.replace(species, species + '%2Fsub'), url.replace('.jpg', '.svg'),
    url + '?token=anything', url + '#anything', 'javascript:alert(1)', null, {}, 1
  ];
  assert.equal(galleries([null, {}, row([]), row(null), row(url), row(shots, ''), row(bad)]).size, 0);
});

test('gallery uses only the public RPC and sends no customer or session data', async () => {
  const result = await publishedPhotos(async (url, options) => {
    assert.equal(url, origin + '/rest/v1/rpc/plant_species_gallery');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, '{}');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(Object.keys(options.headers).sort(), ['Content-Type', 'apikey']);
    assert.match(options.headers.apikey, /^sb_publishable_/);
    return { ok: true, json: async () => [row(shots)] };
  });
  assert.equal(result.size, 1);
  assert.equal((await publishedPhotos(async () => ({ ok: false }))).size, 0);
});

test('all static species retain their botanical reference and exact gallery identity, even without photos', () => {
  const asset = file => file + '?v=' + crypto.createHash('sha256').update(read(file)).digest('hex').slice(0, 12);
  const script = asset('plant-gallery.js');
  const style = asset('plant-gallery.css');
  const names = new Set();
  for (const dir of fs.readdirSync(path.join(__dirname, '../plants'), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const html = read('plants/' + dir.name + '/index.html');
    const [, name, hidden, content] = html.match(/<figure class="photo" data-plant-gallery="([^"]+)"( hidden)?>(.*?)<\/figure>/);
    names.add(name);
    assert.ok(html.includes(script) && html.includes(style));
    if (!photos[name]) {
      assert.equal(hidden, ' hidden');
      assert.equal(content, '');
    } else {
      assert.equal(hidden, undefined);
      assert.ok(content.includes(photos[name].url));
      assert.ok(content.includes('inaturalist.org/photos/' + photos[name].photo_id));
      assert.ok(content.includes('rel="license nofollow"'));
    }
  }
  assert.deepEqual(names, new Set(taxa.map(t => t.scientificName)));
  for (const file of ['index.html', 'catalogue.html', 'plants/index.html', 'communities/valley-grassy-forest-evc-47/index.html']) {
    assert.ok(read(file).includes(script), file);
  }
});
