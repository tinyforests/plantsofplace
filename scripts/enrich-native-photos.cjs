'use strict';
// Run manually on a network-enabled development machine. Writes only vetted,
// exact species matches; cultivated varieties/hybrids require their own photos.
// Review identified observations visually before publishing:
//   node scripts/enrich-native-photos.cjs
//   node scripts/build-seo-pages.cjs
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const catalogue = JSON.parse(fs.readFileSync(path.join(root, 'data/email-species.json')));
const photoFile = path.join(root, 'data/plant-images.json');
const manifest = JSON.parse(fs.readFileSync(photoFile));
const allowed = new Set(['cc0', 'cc-by', 'cc-by-sa']);
const observations = [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function json(url) {
  const result = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!result.ok) throw new Error('HTTP ' + result.status + ' ' + url.pathname);
  return result.json();
}
(async () => {
  for (const plant of catalogue.taxa) {
    const name = plant.scientificName;
    if (Object.hasOwn(manifest.photos, name) || !plant.supplierPhotoUrl ||
        !/^[A-Z][a-z]+ [a-z-]+(?: (?:subsp\.|var\.) [a-z-]+)?$/.test(name)) continue;
    const url = new URL('https://api.inaturalist.org/v1/observations');
    url.search = new URLSearchParams({ taxon_name: name, quality_grade: 'research', photo_license: 'cc0,cc-by,cc-by-sa', per_page: '20', order_by: 'votes', order: 'desc' });
    try {
      const result = await json(url);
      const observation = result.results.find(o => o.taxon?.name === name && o.photos?.some(p => allowed.has(p.license_code) && p.attribution && /^https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\/photos\/\d+\/square\.(?:jpe?g|png)$/i.test(p.url)));
      if (observation) {
        const photo = observation.photos.find(p => allowed.has(p.license_code) && p.attribution && /^https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\/photos\/\d+\/square\.(?:jpe?g|png)$/i.test(p.url));
        observations.push({ scientificName: name, observation: 'https://www.inaturalist.org/observations/' + observation.id, photo: { url: photo.url.replace('/square.', '/medium.'), license: photo.license_code, attribution: photo.attribution, photo_id: photo.id, inat_taxon: name } });
      }
    } catch (error) { console.warn(name + ': ' + error.message); }
    await wait(1100);
  }
  // Never publish unreviewed images automatically. Review this list and copy
  // confirmed exact-species photos into plant-images.json, preserving credits.
  const output = path.join(root, 'data', 'photo-candidates-review.json');
  fs.writeFileSync(output, JSON.stringify(observations, null, 2) + '\n');
  console.log(observations.length + ' exact-species commercial-licence candidates for visual review: ' + output);
})().catch(error => { console.error(error); process.exitCode = 1; });
