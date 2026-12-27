'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(d => d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.html') ? [path.join(dir, d.name)] : []);
const allPages = ['index.html', 'catalogue.html', ...walk('plants'), ...walk('communities')];
const pages = allPages.filter(rel => !read(rel).includes('<meta name="robots" content="noindex">'));

test('every indexable page has a unique title, description and self canonical', () => {
  const titles = new Set(), descs = new Set();
  for (const rel of pages) {
    const html = read(rel);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const desc = html.match(/<meta name="description" content="([^"]+)"/)[1];
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)[1];
    assert.ok(!titles.has(title), 'duplicate title ' + title); titles.add(title);
    assert.ok(!descs.has(desc), 'duplicate description in ' + rel); descs.add(desc);
    const expected = 'https://plantsofplace.com/' + rel.replace(/index\.html$/, '');
    assert.equal(canonical, expected, rel);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'one h1 in ' + rel);
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(m[1]);
  }
});

test('internal links resolve and every page is in the sitemap', () => {
  const sitemap = read('sitemap.xml');
  for (const rel of pages) {
    assert.ok(sitemap.includes('<loc>https://plantsofplace.com/' + rel.replace(/index\.html$/, '') + '</loc>'), rel);
    for (const m of read(rel).matchAll(/href="(\/[^"#?]*)/g)) {
      const target = m[1].endsWith('/') ? m[1] + 'index.html' : m[1];
      assert.ok(fs.existsSync(path.join(root, target)), rel + ' → ' + m[1]);
    }
  }
  assert.match(read('robots.txt'), /Sitemap: https:\/\/plantsofplace.com\/sitemap.xml/);
  assert.match(read('index2.html'), /<meta name="robots" content="noindex">/);
});

test('plant pages link to the exact catalogue preorder and match published prices', () => {
  const offers = JSON.parse(read('supabase/functions/_shared/offers.json'));
  const html = read('plants/themeda-triandra/index.html');
  assert.match(html, /href="\/catalogue\.html\?plant=Themeda%20triandra"/);
  const product = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const expected = offers.filter(o => o.scientificName === 'Themeda triandra').map(o => (o.priceCents / 100).toFixed(2)).sort();
  assert.deepEqual(product.offers.map(o => o.price).sort(), expected);
  assert.equal(pages.filter(p=>p.startsWith('plants/')).length, JSON.parse(read('data/email-species.json')).taxa.length + 1);
});

test('homepage, preorder controls, all plant pages and search metadata agree on final prices', () => {
  assert.ok(read('index.html').includes('"priceRange":"$4.40–$33.00"'));
  const catalogue = read('catalogue.html');
  assert.match(catalogue, /value="tubestock".*<b>—<\/b>/);
  assert.match(catalogue, /value="14cm".*<b>—<\/b>/);
  assert.match(catalogue, /<small>Includes GST<\/small>/);
  const offers = JSON.parse(read('supabase/functions/_shared/offers.json'));
  for (const rel of pages.filter(rel => rel.startsWith('plants/') && rel !== 'plants/index.html')) {
    const html = read(rel);
    const product = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const expected = offers.filter(o => product.offers.some(a=>a.sku===o.itemId));
    assert.ok(expected.length, rel);
    assert.ok(html.includes('Prices in AUD, including GST.'), rel);
    assert.deepEqual(product.offers.map(o => [o.sku,o.price,o.priceCurrency]), expected.sort((a,b)=>a.priceCents-b.priceCents).map(o => [o.itemId,(o.priceCents/100).toFixed(2),'AUD']), rel);
    for (const o of expected) assert.ok(html.includes('<div class="price">$'+(o.priceCents/100).toFixed(2)+'</div>'),rel);
  }
  for (const rel of allPages.filter(p=>!pages.includes(p))) {
    assert.doesNotMatch(read(rel), /"@type":"Product"/);
    assert.ok(!read('sitemap.xml').includes('<loc>https://plantsofplace.com/'+rel.replace(/index\.html$/,'')+'</loc>'));
  }
});
