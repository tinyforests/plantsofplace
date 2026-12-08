'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const target = path.join(root, 'catalogue.html');
let html = fs.readFileSync(target, 'utf8');
for (const asset of ['catalogue.css', 'purchase.css', 'commerce-config.js', 'purchase.js', 'catalogue.js']) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, asset))).digest('hex').slice(0, 12);
  const pattern = new RegExp('(["\\\'])' + asset.replace('.', '\\.') + '(?:\\?v=[a-f0-9]+)?(["\\\'])', 'g');
  if (!pattern.test(html)) throw new Error('Missing catalogue asset: ' + asset);
  html = html.replace(pattern, '$1' + asset + '?v=' + hash + '$2');
}
fs.writeFileSync(target, html);
