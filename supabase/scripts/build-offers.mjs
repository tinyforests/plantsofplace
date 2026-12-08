// Regenerate trusted backend offers after scripts/import-email-species.mjs.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const source = new URL('../../data/email-species.json', import.meta.url);
const taxa = JSON.parse(fs.readFileSync(source, 'utf8')).taxa;
const offers = taxa.flatMap(taxon => ['tubestock', '14cm'].map(size => ({
  itemId: 'pop-' + createHash('sha256').update(taxon.scientificName + '\0' + size).digest('hex').slice(0, 24),
  scientificName: taxon.scientificName, size,
  priceCents: size === 'tubestock' ? 440 : 2200,
  basePriceCents: size === 'tubestock' ? 400 : 2000,
  taxCents: size === 'tubestock' ? 40 : 200,
  fulfilment: size === 'tubestock' ? ['pickup', 'post'] : ['pickup'], preorder: true
})));
if (new Set(offers.map(o => o.itemId)).size !== offers.length) throw new Error('Duplicate offer IDs');
fs.mkdirSync(new URL('../functions/_shared/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../functions/_shared/offers.json', import.meta.url), JSON.stringify(offers, null, 2) + '\n');
console.log('Generated ' + offers.length + ' trusted preorder offers.');
