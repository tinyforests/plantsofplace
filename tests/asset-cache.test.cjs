'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'catalogue.html'), 'utf8');

test('catalogue requests fresh reviewed assets while retaining ordered deferred startup', () => {
  const scripts = [...html.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
  assert.deepEqual(scripts.map(src => src.split('?')[0]), ['commerce-config.js', 'purchase.js', 'plant-gallery.js', 'plant-order.js', 'catalogue.js', 'site-menu.js']);
  const order = scripts.find(src => src.startsWith('plant-order.js?'));
  assert.ok(order && fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes(order));
  const catalogue = scripts.find(src => src.startsWith('catalogue.js?'));
  assert.ok(catalogue && !fs.readFileSync(path.join(root, 'plants/index.html'), 'utf8').includes('studio-index'));
  const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(styles.map(src => src.split('?')[0]), ['catalogue.css', 'purchase.css', 'plant-gallery.css', 'site-menu.css']);
  for (const src of [...styles, ...scripts]) {
    const url = new URL(src, 'https://plantsofplace.com/');
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, url.pathname))).digest('hex').slice(0, 12);
    assert.equal(url.searchParams.get('v'), hash, 'Run scripts/version-catalogue-assets.cjs after changing ' + url.pathname);
  }
});

test('preorder and home request the current photographic manifest', () => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'data/plant-images.json'))).digest('hex').slice(0, 12);
  for (const file of ['catalogue.js', 'index.html']) {
    assert.ok(fs.readFileSync(path.join(root,file),'utf8').includes('data/plant-images.json?v=' + hash), file);
  }
});
