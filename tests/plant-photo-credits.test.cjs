'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { taxa } = require('../data/email-species.json');
const { photos } = require('../data/plant-images.json');
const root = path.join(__dirname, '..');
const slug = name => name.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
test('new botanical photographs identify the exact catalogue taxon and permitted licence', () => {
  for (const t of taxa) {
    const p = photos[t.scientificName];
    if (!p || !p.commons_url && !p.observation_id) continue;
    assert.ok(['cc0','cc-by','cc-by-sa'].includes(p.license));
    assert.ok(p.attribution);
    if (p.commons_url) {
      assert.equal(p.commons_taxon, t.scientificName);
      assert.equal(new URL(p.url).origin, 'https://upload.wikimedia.org');
      assert.equal(new URL(p.commons_url).origin, 'https://commons.wikimedia.org');
      assert.equal(new URL(p.licenseUrl).origin, 'https://creativecommons.org');
      assert.ok(p.licenseLabel);
    } else {
      assert.equal(p.inat_taxon, t.scientificName);
      assert.equal(new URL(p.url).origin, 'https://inaturalist-open-data.s3.amazonaws.com');
      assert.ok(Number.isInteger(p.photo_id));
    }
    const page = fs.readFileSync(path.join(root, 'plants', slug(t.scientificName),'index.html'),'utf8');
    assert.ok(page.includes(p.commons_url || 'https://www.inaturalist.org/photos/' + p.photo_id), t.scientificName);
    const credits = fs.readFileSync(path.join(root,'credits/index.html'),'utf8');
    assert.ok(credits.includes(p.commons_url || 'https://www.inaturalist.org/photos/' + p.photo_id), t.scientificName);
  }
});
