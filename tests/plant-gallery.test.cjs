'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { galleries, galleryFor, publishedPhotos } = require('../plant-gallery.js');
const { taxa } = require('../data/email-species.json');
const { photos } = require('../data/plant-images.json');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const origin = 'https://etusezzqkjvbyackadag.supabase.co';
const bucket = origin + '/storage/v1/object/public/plant-species-photos/';
const species = '7abca5dd-3163-41be-84de-ec9fd3d54966';
const shots = [1, 2, 3, 4].map(n => bucket + species + '/e9579989-56b8-4399-998e-4d492cca86a' + n + '.jpg');
const tubeShots = shots.map(url => url.replace(species, 'c593738b-e377-42a4-ac72-177e88a5bfd1'));
const name = 'Eucalyptus radiata';
const row = (image_urls, scientific_name = name, plant_size = '14cm') => ({ scientific_name, plant_size, image_urls });

test('published galleries preserve exact qualifiers, photo order and three unique slots', () => {
  const other = shots[3].replace(species, 'c593738b-e377-42a4-ac72-177e88a5bfd1');
  const result = galleries([row([shots[2], shots[2], other, ...shots]), row([other], 'Eucalyptus radiata s.l.')]);
  assert.deepEqual(galleryFor(result, name, '14cm').urls, [shots[2], shots[0], shots[1]]);
  assert.deepEqual(galleryFor(result, 'Eucalyptus radiata s.l.', '14cm').urls, [other]);
  assert.equal(result.has('Eucalyptus radiata ssp. radiata'), false);
  assert.equal(result.has('eucalyptus radiata'), false);
  assert.equal(galleries(null).size, 0);
});

test('each exact name and size has its own three slots, with 14 cm preferred only for general views', () => {
  const both = [row(shots), row(tubeShots, name, 'tubestock')];
  for (const rows of [both, both.slice().reverse()]) {
    const index = galleries(rows);
    assert.deepEqual(galleryFor(index, name, 'tubestock'), { size: 'tubestock', urls: tubeShots.slice(0, 3) });
    assert.deepEqual(galleryFor(index, name, '14cm'), { size: '14cm', urls: shots.slice(0, 3) });
    assert.equal(galleryFor(index, name).size, '14cm');
    assert.equal(galleryFor(index, name, '14 cm'), undefined);
    assert.equal(galleryFor(index, name, ''), undefined);
  }
});

test('a missing size retains the reference, including species with photos in just one size', () => {
  const index = galleries([row(shots), row(tubeShots, name + ' s.l.', 'tubestock')]);
  assert.equal(galleryFor(index, name, 'tubestock'), undefined);
  assert.equal(galleryFor(index, name + ' s.l.', '14cm'), undefined);
  assert.equal(galleryFor(index, name + ' s.l.').size, 'tubestock');
  assert.equal(galleryFor(index, name + ' ssp. radiata'), undefined);
  assert.equal(galleries([{ scientific_name: name, image_urls: shots }, row(shots, name, '14 cm'), row(shots, name, 'Tubestock')]).size, 0);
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
    assert.equal(url, origin + '/rest/v1/rpc/plant_size_gallery');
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

test('a fast studio response waits for the botanical image and leaves its credit intact', async () => {
  let ready = false;
  const requested = [];
  const target = { dataset:{ plantGallery:name, plant:name }, querySelector:() => ready ? {} : null };
  const document = {
    querySelector:() => ({ hasAttribute:() => ready }),
    querySelectorAll:() => [target],
    createElement:tag => { requested.push(tag); return {}; }
  };
  const window = { document, fetch:async () => ({ ok:true, json:async () => [row(shots)] }) };
  vm.runInNewContext(read('plant-gallery.js'), { window });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requested, []);
  ready = true;
  window.PlantGallery.refresh();
  window.PlantGallery.detail(target);
  assert.deepEqual(requested, []);
  // Check the same gallery is actually available for an unillustrated card.
  document.querySelectorAll = selector => selector.startsWith('figure') ? [] : [{ ...target, querySelector:() => null }];
  window.PlantGallery.refresh();
  assert.deepEqual(requested, ['img']);
});

test('every original catalogue entry has a licensed botanical reference for both sites', () => {
  assert.deepEqual(new Set(Object.keys(photos)), new Set(taxa.map(t => t.scientificName)));
  for (const [name, photo] of Object.entries(photos)) {
    assert.ok(photo.attribution.trim(), name);
    if (photo.ala_id) {
      assert.match(photo.ala_id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
      const file = 'media/botanical/' + photo.ala_id + '.jpg';
      assert.equal(photo.url, 'https://plantsofplace.com/' + file);
      assert.ok(fs.statSync(path.join(__dirname, '..', file)).size > 0);
      assert.ok(['cc-by', 'cc-by-3.0-au'].includes(photo.license), name);
    } else {
      assert.ok(['cc0', 'cc-by', 'cc-by-sa'].includes(photo.license), name);
      const url = new URL(photo.url);
      assert.equal(url.origin, 'https://inaturalist-open-data.s3.amazonaws.com');
      assert.equal(url.pathname.split('/')[2], String(photo.photo_id));
      assert.match(url.pathname, /^\/photos\/\d+\/medium\.jpe?g$/i);
    }
  }
});

test('all static species retain their botanical reference and exact gallery identity', () => {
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
    assert.equal(hidden, undefined);
    const ref = photos[name];
    assert.ok(content.includes(ref.url));
    const source = ref.ala_id ? 'images.ala.org.au/image/' + ref.ala_id : 'inaturalist.org/photos/' + ref.photo_id;
    assert.ok(content.includes(source), name);
    if (ref.note) assert.ok(content.includes(ref.note), name);
    assert.ok(content.includes('rel="license nofollow"'));
  }
  assert.deepEqual(names, new Set(taxa.map(t => t.scientificName)));
  for (const file of ['index.html', 'catalogue.html', 'plants/index.html', 'communities/valley-grassy-forest-evc-47/index.html']) {
    assert.ok(read(file).includes(script), file);
  }
});
