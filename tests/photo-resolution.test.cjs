'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { referencePhotoURL } = require('../catalogue.js');
const { taxa } = require('../data/email-species.json');
const { photos } = require('../data/plant-images.json');
const root=path.join(__dirname,'..');
const text=file=>fs.readFileSync(path.join(root,file),'utf8');
const slug = n => n.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
test('only verified iNaturalist rendition paths are resized; other sources stay intact', () => {
  assert.equal(referencePhotoURL('https://inaturalist-open-data.s3.amazonaws.com/photos/123/medium.jpeg','large'),'https://inaturalist-open-data.s3.amazonaws.com/photos/123/large.jpeg');
  assert.equal(referencePhotoURL('https://example.com/photos/123/medium.jpg','large'),'https://example.com/photos/123/medium.jpg');
});
test('retail grids use medium and large renditions and lazy loading, not tiny thumbnails', () => {
  const catalogue=text('catalogue.js'), home=text('index.html');
  assert.ok(catalogue.includes("displayReference(img, photo, false)"));
  assert.ok(catalogue.includes("img.srcset = medium + ' 1x, ' + large + ' 2x'"));
  assert.ok(home.includes("referencePhotoURL(photo.url,'medium')"));
  assert.ok(home.includes("referencePhotoSet(PHOTOS[p.bot])"));
  assert.ok(!catalogue.includes("photo.url.replace('/medium.', '/small.')"));
  assert.ok(!home.includes("photo.url.replace('/medium.','/small.')"));
});
test('all photographed plant detail pages receive the high-resolution real photo with intact framing', () => {
  for (const t of taxa) {
    const p=photos[t.scientificName]; if(!p) continue;
    const page=text('plants/'+slug(t.scientificName)+'/index.html');
    const url=referencePhotoURL(p.url,'large').replace(/&/g,'&amp;');
    assert.ok(page.includes('src="'+url+'"'),t.scientificName);
    assert.ok(page.includes('object-fit:contain;background:transparent'),t.scientificName);
  }
});
