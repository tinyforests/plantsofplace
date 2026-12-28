'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const target = path.join(root, 'catalogue.html');
let html = fs.readFileSync(target, 'utf8');
// Refresh the manifest as well as the scripts, so new photos are not hidden by a cached JSON response.
const photoManifest = 'data/plant-images.json';
const photoHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, photoManifest))).digest('hex').slice(0, 12);
for (const file of ['catalogue.js', 'index.html']) {
  const targetFile = path.join(root, file);
  const source = fs.readFileSync(targetFile, 'utf8');
  const pattern = /(['"])data\/plant-images\.json(?:\?v=[a-f0-9]+)?\1/g;
  if (!pattern.test(source)) throw new Error('Missing photo manifest reference in ' + file);
  fs.writeFileSync(targetFile, source.replace(pattern, (_, quote) => quote + photoManifest + '?v=' + photoHash + quote));
}
for (const asset of ['catalogue.css', 'purchase.css', 'plant-gallery.css', 'commerce-config.js', 'purchase.js', 'plant-gallery.js', 'plant-order.js', 'catalogue.js', 'site-menu.css', 'site-menu.js']) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, asset))).digest('hex').slice(0, 12);
  const pattern = new RegExp('(["\\\'])' + asset.replace('.', '\\.') + '(?:\\?v=[a-f0-9]+)?(["\\\'])', 'g');
  if (!pattern.test(html)) throw new Error('Missing catalogue asset: ' + asset);
  html = html.replace(pattern, '$1' + asset + '?v=' + hash + '$2');
  if (asset === 'catalogue.js') {
    const index = path.join(root, 'plants/index.html');
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(/src="\/catalogue\.js(?:\?v=[a-f0-9]+)?"/g, 'src="/catalogue.js?v=' + hash + '"'));
  }
  if (asset === 'plant-gallery.js' || asset === 'plant-order.js') {
    const home = path.join(root, 'index.html');
    fs.writeFileSync(home, fs.readFileSync(home, 'utf8').replace(pattern, '$1' + asset + '?v=' + hash + '$2'));
  }
}
fs.writeFileSync(target, html);
