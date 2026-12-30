#!/usr/bin/env node
'use strict';

// Builds static, crawlable pages from the production catalogue so search
// engines can index every plant and plant community:
//   plants/index.html, plants/<slug>/index.html
//   communities/index.html, communities/<code>-<slug>/index.html
//   sitemap.xml, robots.txt, 404.html
// Re-run after catalogue, offers, photo or growing-guide data changes:
//   node scripts/build-seo-pages.cjs

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const { referencePhotoURL } = require('../catalogue.js');
const galleryAsset = file => '/' + file + '?v=' + crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex').slice(0, 12);
const galleryStyles = galleryAsset('plant-gallery.css');
const galleryScript = galleryAsset('plant-gallery.js');
const SITE = 'https://plantsofplace.com';
const TODAY = new Date().toISOString().slice(0, 10);
const catalogue = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/email-species.json'), 'utf8'));
const offers = JSON.parse(fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/offers.json'), 'utf8'));
const retired = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/retired-plant-routes.json'), 'utf8'));
const retiredCommunities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/retired-community-routes.json'), 'utf8'));
const growingGuides = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/plant-growing-guides.json'), 'utf8'));
// Packs sold in the courtyard, by EVC code. A plant outside the preorder range is listed without a link.
const packTaxa = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/email-species.json'), 'utf8')).taxa;
const packs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/plant-packs.json'), 'utf8'));
// Plant photos: commercially usable licences only (CC0, CC BY, CC BY-SA), credited per photo.
const IMG_FILE = path.join(ROOT, 'data/plant-images.json');
const images = fs.existsSync(IMG_FILE) ? JSON.parse(fs.readFileSync(IMG_FILE, 'utf8')).photos : {};
const LICENCES = {
  'cc0': ['CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'],
  'cc-by': ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
  'cc-by-3.0-au': ['CC BY 3.0 AU', 'https://creativecommons.org/licenses/by/3.0/au/'],
  'cc-by-sa': ['CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/']
};

const nameKey = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
const slugify = v => nameKey(v).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = cents => '$' + (cents / 100).toFixed(2);
const jsonld = obj => '<script type="application/ld+json">' + JSON.stringify(obj).replace(/</g, '\\u003c') + '</script>';

const LAYER_ORDER = ['canopy', 'sub-canopy', 'mid-storey', 'shrub', 'ground', 'herb'];
function layerInfo(raw) {
  const k = nameKey(raw);
  if (k.startsWith('canopy')) return { key: 'canopy', label: 'Canopy' };
  if (k.startsWith('sub-canopy')) return { key: 'sub-canopy', label: 'Sub-canopy' };
  if (k.startsWith('mid')) return { key: 'mid-storey', label: 'Mid-storey' };
  if (k.startsWith('shrub')) return { key: 'shrub', label: 'Shrub layer' };
  if (k.startsWith('ground')) return { key: 'ground', label: 'Ground layer' };
  if (k.startsWith('herb')) return { key: 'herb', label: 'Herb layer' };
  return { key: k, label: raw };
}
const LAYER_NOUN = { canopy: 'canopy tree', 'sub-canopy': 'sub-canopy plant', 'mid-storey': 'mid-storey plant', shrub: 'shrub', ground: 'ground-layer plant', herb: 'herb-layer plant' };

// Descriptions only where the studio has already written them (homepage copy).
const EVC_DESC = {
  47: 'The moist, fertile forest of the eastern gully slopes — Hawthorn, Kew, Surrey Hills. A peppermint-and-stringybark canopy over a grassy, lily-rich floor. One of the leafiest communities Melbourne ever grew.',
  55: 'The open woodland of the volcanic plains — widely spaced River Red Gums over a sea of Kangaroo Grass and small herbs. Drier, sunnier, and one of the most cleared communities in the state.'
};

// ---------- model ----------
const offersBy = new Map();
for (const o of offers) {
  const k = nameKey(o.scientificName);
  if (!offersBy.has(k)) offersBy.set(k, []);
  offersBy.get(k).push(o);
}
const plants = catalogue.taxa.map(t => {
  const layers = [...new Map(t.layers.map(layerInfo).map(l => [l.key, l])).values()];
  return {
    sci: t.scientificName.trim().replace(/\s+/g, ' '),
    commons: t.commonNames,
    common: t.commonNames[0] || t.scientificName,
    layers,
    evcs: t.evcs,
    slug: slugify(t.scientificName),
    guide: growingGuides[t.scientificName],
    supplierPhotoUrl: t.supplierPhotoUrl && /^https:\/\/www\.kuranga\.com\.au\/(?:plant\/|plant-finder\/all-plants\/)/.test(t.supplierPhotoUrl) ? t.supplierPhotoUrl : null,
    img: (img => img && LICENCES[img.license] ? img : null)(images[t.scientificName]),
    offers: (offersBy.get(nameKey(t.scientificName)) || []).sort((a, b) => a.priceCents - b.priceCents)
  };
}).sort((a, b) => a.sci.localeCompare(b.sci));
const slugs = new Set(plants.map(p => p.slug));
if (slugs.size !== plants.length) throw new Error('Duplicate plant slug');
// Check curated content before replacing any generated pages.
for (const [scientificName, guide] of Object.entries(growingGuides)) {
  if (!plants.some(p => p.sci === scientificName) && !retired.some(p => p.scientificName === scientificName)) throw new Error('Unknown growing-guide plant: ' + scientificName);
  for (const field of ['summary', 'size', 'light', 'soil', 'flowering', 'care']) {
    if (typeof guide[field] !== 'string' || !guide[field].trim()) throw new Error(`Missing ${field} in growing guide for ${scientificName}`);
  }
  if (!Array.isArray(guide.sources) || !guide.sources.length || guide.sources.some(source => !source.title || new URL(source.url).protocol !== 'https:')) {
    throw new Error('Missing or invalid growing-guide sources: ' + scientificName);
  }
}

const evcMap = new Map();
for (const p of plants) for (const e of p.evcs) {
  if (!evcMap.has(e.code)) evcMap.set(e.code, { code: e.code, name: e.name, slug: slugify(e.name) + '-evc-' + e.code, plants: [] });
  evcMap.get(e.code).plants.push(p);
}
const evcs = [...evcMap.values()].sort((a, b) => a.name.localeCompare(b.name) || Number(a.code) - Number(b.code));

const plantURL = p => '/plants/' + p.slug + '/';
const evcURL = e => '/communities/' + e.slug + '/';
const buyURL = p => '/catalogue.html?plant=' + encodeURIComponent(p.sci);

// ---------- shared chrome ----------
const MAP_URL = 'https://www.google.com/maps/place/Plants+of+Place+-+Native+and+Indigenous+Plant+Nursery/data=!4m2!3m1!1s0x0:0x68a8e68800bc540a';
const DIRECTIONS_URL = 'https://www.google.com/maps/dir/?api=1&destination=140+Auburn+Road%2C+Hawthorn+VIC+3122';
const ORG = {
  '@type': 'GardenStore',
  '@id': SITE + '/#nursery',
  name: 'Plants of Place',
  description: 'Indigenous plant micro-nursery by Gardener & Son, matching plants to the ecological vegetation class (EVC) of your address.',
  url: SITE + '/',
  image: SITE + '/og-image.png',
  parentOrganization: { '@type': 'Organization', name: 'Gardener & Son', url: 'https://gardenerandson.com' },
  address: { '@type': 'PostalAddress', streetAddress: '140 Auburn Road', addressLocality: 'Hawthorn', addressRegion: 'VIC', postalCode: '3122', addressCountry: 'AU' },
  telephone: '+61406059866',
  geo: { '@type': 'GeoCoordinates', latitude: -37.8229131, longitude: 145.0448035 },
  hasMap: MAP_URL,
  openingHoursSpecification: [
    { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '10:00', closes: '15:00' },
    { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Saturday'], opens: '09:00', closes: '13:00' }
  ],
  areaServed: { '@type': 'Country', name: 'Australia' },
  hasMerchantReturnPolicy: {"@type":"MerchantReturnPolicy","merchantReturnLink":"https://plantsofplace.com/ordering/#returns"}
};

// The landing page menu. index.html, catalogue.html and thank-you.html carry their own copies.
const MENU = `<header class="site-menu"><a class="brand" href="/" aria-label="Plants of Place home"><img src="/brand/header-beige.svg" alt="" width="240" height="35"></a><nav class="nav-links" aria-label="Site"><a href="/plants/">Plants A–Z</a><a href="/communities/">Plant communities</a><a href="/catalogue.html">Plant catalogue</a></nav><a class="patch-btn list-link" href="/#plant-list">Your plant list <span class="patch-count" id="list-count">0</span></a></header>`;
const CSS = `
:root{--soil:#2C3526;--paper:#FFF0DC;--card:#FAF2E1;--growth:#7C9A52;--leaf:#A8C285;--brass:#B49A63;--soil-70:rgba(44,53,38,.7);--soil-15:rgba(44,53,38,.15)}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--paper);color:var(--soil);font-family:'IBM Plex Sans',system-ui,sans-serif;font-size:16px;line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:1100px;margin:0 auto;padding:0 clamp(20px,5vw,56px)}
.foot-logo{display:block;width:180px;height:auto;margin-bottom:16px}
.hero{background:var(--soil);color:var(--paper);padding:48px 0 64px}
.crumbs{font-family:'IBM Plex Mono',monospace;font-size:.72rem;letter-spacing:.08em;opacity:.7;margin-bottom:28px}
.crumbs a{text-decoration:none}.crumbs a:hover{text-decoration:underline}
.eyebrow{font-family:'IBM Plex Mono',monospace;font-size:.7rem;letter-spacing:.24em;text-transform:uppercase;color:var(--leaf)}
h1{font-family:'Abril Fatface',serif;font-weight:400;font-size:clamp(2.4rem,6vw,4.4rem);line-height:1.02;margin:14px 0 10px;letter-spacing:-.01em}
.sci{font-family:'IBM Plex Mono',monospace;font-size:clamp(1rem,1.8vw,1.2rem);letter-spacing:.02em;opacity:.85}
.aka{margin-top:10px;opacity:.75;font-size:.95rem}
.lede{max-width:62ch;margin-top:22px;font-size:1.08rem;opacity:.92}
main{padding:56px 0 72px}
section+section{margin-top:56px}
h2{font-family:'Literata',Georgia,serif;font-weight:400;font-size:clamp(1.5rem,3vw,2.1rem);line-height:1.1;margin-bottom:18px}
h3{font-family:'IBM Plex Mono',monospace;font-size:.75rem;letter-spacing:.2em;text-transform:uppercase;margin:28px 0 12px;color:var(--soil-70)}
p+p{margin-top:12px}
.buy{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:8px 0 18px}
.offer{background:var(--card);border:1px solid var(--soil-15);padding:18px 20px}
.offer b{display:block;font-size:1.05rem}.offer .price{font-family:'Literata',Georgia,serif;font-size:1.8rem;margin:4px 0}
.offer small{color:var(--soil-70)}
.cta{display:inline-block;background:var(--soil);color:var(--paper);text-decoration:none;padding:14px 22px;font-weight:600}
.cta:hover{background:var(--growth)}
.note{color:var(--soil-70);font-size:.88rem;margin-top:12px}
.hero-grid{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:clamp(28px,5vw,64px);align-items:end}
.photo{margin:0}.photo img{display:block;width:100%;aspect-ratio:4/5;object-fit:cover;background:rgba(255,240,220,.08)}
.photo figcaption,.credit{font-family:'IBM Plex Mono',monospace;font-size:.66rem;letter-spacing:.04em;opacity:.7;margin-top:8px;line-height:1.5}
.photo figcaption a,.credit a{color:inherit}
@media(max-width:760px){.hero-grid{grid-template-columns:1fr}.photo{order:-1}.photo img{aspect-ratio:4/3}}
ul.links a.has-th{display:grid;grid-template-columns:56px 1fr;gap:0 14px;align-items:center}
ul.links .th{grid-row:span 2;width:56px;height:56px;background:var(--card);overflow:hidden}
ul.links .th img{width:100%;height:100%;object-fit:cover;display:block}
.credits{list-style:none;font-size:.88rem}.credits li{border-top:1px solid var(--soil-15);padding:8px 0}
ul.links{list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:0 28px}
ul.links li{border-top:1px solid var(--soil-15);padding:10px 0}
ul.links a{text-decoration:none;display:block}
ul.links a:hover .n{text-decoration:underline}
ul.links .n{font-weight:500}
ul.links .s{display:block;font-family:'IBM Plex Mono',monospace;color:var(--soil-70);font-size:.8rem;margin-top:2px}
.letters{display:flex;flex-wrap:wrap;gap:6px 12px;font-family:'IBM Plex Mono',monospace;margin-bottom:12px}
.letters a{text-decoration:none}
.prose{max-width:66ch}
.growing-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 32px;margin:24px 0;max-width:900px}
.growing-facts div{border-top:1px solid var(--soil-15);padding:16px 0}
.growing-facts dt{font-family:'IBM Plex Mono',monospace;font-size:.7rem;letter-spacing:.13em;text-transform:uppercase;color:var(--soil-70);margin-bottom:6px}
.growing-facts dd{margin:0}
.guide-sources{font-size:.8rem;color:var(--soil-70);margin-top:18px;max-width:75ch}
.guide-sources ul{list-style:none;display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:4px}
@media(max-width:600px){.growing-facts{grid-template-columns:1fr}.top .wrap{align-items:flex-start;flex-direction:column}.top nav{gap:10px 16px;letter-spacing:.06em}}
footer{background:var(--soil);color:var(--paper);padding:48px 0;font-size:.9rem}
footer .cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:28px}
footer h4{font-family:'IBM Plex Mono',monospace;font-size:.68rem;letter-spacing:.2em;text-transform:uppercase;opacity:.65;margin-bottom:10px;font-weight:400}
footer .cols>div+div p,footer li{font-family:'IBM Plex Mono',monospace;font-size:.72rem;letter-spacing:.1em;text-transform:uppercase;line-height:1.7}footer ul{list-style:none}footer li{margin:4px 0}footer a{text-decoration:none}footer a:hover{text-decoration:underline}
footer .fine{margin-top:32px;opacity:.6;font-size:.78rem}
`;

function page({ title, description, canonical, body, schema = [], hero, ogImage }) {
  const detail = canonical.startsWith('/plants/') && canonical !== '/plants/';
  const photos = detail || canonical === '/plants/' || (canonical.startsWith('/communities/') && canonical !== '/communities/');
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${SITE}${canonical}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Plants of Place">
<meta property="og:locale" content="en_AU">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${canonical}">
<meta property="og:image" content="${esc(ogImage || SITE + '/og-image.png')}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#2C3526">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Abril+Fatface&family=Literata:opsz,wght@7..72,400;7..72,500&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400&display=swap" rel="stylesheet">
<style>${CSS.replace(/\n/g, '')}</style>
<link rel="stylesheet" href="${galleryAsset('site-menu.css')}">
<script src="${galleryAsset('site-menu.js')}" defer></script>${detail ? '\n<link rel="stylesheet" href="' + galleryStyles + '">' : ''}${photos ? '\n<script src="' + galleryScript + '" defer></script>' : ''}
${[...schema, { '@context': 'https://schema.org', ...ORG }].map(jsonld).join('\n')}
</head>
<body>
${MENU}
<div class="hero"><div class="wrap">${hero}</div></div>
<main><div class="wrap">${body}</div></main>
<footer><div class="wrap">
<div class="cols">
<div><img class="foot-logo" src="/brand/logo-beige.svg" alt="Plants of Place" width="180" height="130"><p>An indigenous micro-nursery by Gardener &amp; Son. Plants matched to the ecological vegetation class of your place.</p></div>
<div><h4>Visit our Hawthorn nursery</h4><p>140 Auburn Road<br>Hawthorn VIC 3122</p><p><a href="tel:+61406059866">0406 059 866</a><br>Tue–Fri: 10 am–3 pm<br>Sat: 9 am–1 pm</p><p><a href="${esc(DIRECTIONS_URL)}">Get directions →</a><br><a href="/#visit">Visiting and collection details</a></p></div>
<div><h4>Browse</h4><ul><li><a href="/plants/">All plants A–Z</a></li><li><a href="/communities/">Plant communities</a></li><li><a href="/catalogue.html">Preorder catalogue</a></li><li><a href="/credits/">Photo credits</a></li><li><a href="/ordering/">Delivery, collection &amp; returns</a></li></ul></div>
<div><h4>The ecosystem</h4><ul><li><a href="https://gardenerandson.com">Gardener &amp; Son</a></li><li><a href="https://findmyevc.com">Find My EVC</a></li><li><a href="https://ecologicalregistry.org">Ecological Registry</a></li><li><a href="https://guide.gardenerandson.com">Field Guide</a></li></ul></div>
</div>
<p class="fine">Gardener &amp; Son works on the unceded lands of the Wurundjeri Woi-wurrung people of the Kulin Nation. Sovereignty was never ceded.<br>Palettes drawn from Victorian EVC benchmarks.</p>
</div></footer>
</body>
</html>
`;
}

const crumbs = items => '<nav class="crumbs" aria-label="Breadcrumb">' + items.map(([n, u]) => u ? `<a href="${u}">${esc(n)}</a>` : esc(n)).join(' / ') + '</nav>';
const crumbSchema = items => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, ...(u ? { item: SITE + u } : {}) })) });
const credit = img => {
  const [defaultLabel, defaultUrl] = LICENCES[img.license];
  const commons = typeof img.commons_url === 'string' && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(img.commons_url);
  const lic = commons && img.licenseLabel ? img.licenseLabel : defaultLabel;
  const licUrl = commons && /^https:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//.test(img.licenseUrl || '') ? img.licenseUrl : defaultUrl;
  const who = String(img.attribution || '').replace(/^\(c\)\s*/i, '').replace(/,\s*some rights reserved.*$/i, '').replace(/,\s*no rights reserved.*$/i, '').trim() || 'iNaturalist contributor';
  const provider = commons ? 'Wikimedia Commons' : img.ala_id ? 'Atlas of Living Australia' : 'iNaturalist';
  const source = commons ? img.commons_url : img.ala_id ? 'https://images.ala.org.au/image/' + img.ala_id : 'https://www.inaturalist.org/photos/' + img.photo_id;
  return `Photo: <a href="${esc(source)}" rel="nofollow">${esc(who)}</a> · <a href="${esc(licUrl)}" rel="license nofollow">${esc(lic)}</a> · via ${provider}${img.note ? ' · ' + esc(img.note) : ''}`;
};
const thumb = (img, size = 'small') => img ? referencePhotoURL(img.url, size) : '';
const plantLi = p => p.img
  ? `<li><a class="has-th" href="${plantURL(p)}"><span class="th"><img src="${esc(thumb(p.img))}" alt="" loading="lazy" width="56" height="56"></span><span class="n">${esc(p.common)}</span><span class="s">${esc(p.sci)}</span></a></li>`
  : `<li><a href="${plantURL(p)}"><span class="n">${esc(p.common)}</span><span class="s">${esc(p.sci)}</span></a></li>`;
const listJoin = arr => arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
const growingGuide = p => p.guide ? `<section aria-labelledby="growing">
<h2 id="growing">Growing ${esc(p.common)}</h2>
<dl class="growing-facts">${[['Mature size', 'size'], ['Light', 'light'], ['Soil and moisture', 'soil'], ['Flowering', 'flowering']].map(([label, field]) => `<div><dt>${label}</dt><dd>${esc(p.guide[field])}</dd></div>`).join('')}</dl>
<div class="prose"><h3>Planting and care</h3><p>${esc(p.guide.care)}</p></div>
<div class="guide-sources"><p>Growing references</p><ul>${p.guide.sources.map(source => `<li><a href="${esc(source.url)}">${esc(source.title)}</a></li>`).join('')}</ul></div>
</section>` : '';

function write(rel, html) {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}
// Clear previously generated pages so removed taxa don't linger.
for (const dir of ['plants', 'communities', 'credits']) fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true });

// ---------- plant pages ----------
for (const p of plants) {
  const layer = p.layers[0] || {key:'unknown',label:'Layer to confirm'};
  const noun = LAYER_NOUN[layer.key] || 'plant';
  const n = p.evcs.length;
  const nameFull = p.common === p.sci ? p.sci : `${p.common} (${p.sci})`;
  const evcNames = p.evcs.map(e => e.name);
  const title = (p.common === p.sci ? p.sci : `${p.common} (${p.sci})`) + ' | Plants of Place';
  const tube = p.offers.find(o => o.size === 'tubestock');
  const pot = p.offers.find(o => o.size === '14cm');
  let description = `${nameFull}: an Australian native ${noun}, ${n ? 'listed in ' + (n === 1 ? evcNames[0] : n + ' plant communities') : 'in our supplier preorder range'}. Preorder ${tube ? 'tubestock from ' + money(tube.priceCents) : 'online'}, ${tube ? 'posted or collected' : 'for collection'} in Hawthorn, Melbourne.`;
  if (description.length > 160) description = `${nameFull}: Australian native ${noun}. Preorder ${tube ? 'tubestock from ' + money(tube.priceCents) : 'online'}, ${tube ? 'posted or collected' : 'for collection'} in Hawthorn.`;
  if (p.guide) description = `${nameFull}: growing guide, size, light, soil and care. Preorder for collection in Hawthorn, Melbourne.`;

  // Companions: plants sharing the most communities.
  const shared = new Map();
  for (const e of p.evcs) for (const q of evcMap.get(e.code).plants) if (q !== p) shared.set(q, (shared.get(q) || 0) + 1);
  const companions = [...shared.entries()].sort((a, b) => b[1] - a[1] || a[0].sci.localeCompare(b[0].sci)).slice(0, 12).map(x => x[0]);

  const offerCards = [
    tube && `<div class="offer"><b>Tubestock</b><div class="price">${money(tube.priceCents)}</div><small>Posted within Australia (flat $13.95 per order) or collected from Hawthorn.</small></div>`,
    pot && `<div class="offer"><b>14 cm pot</b><div class="price">${money(pot.priceCents)}</div><small>Collect from our Auburn studio, 140 Auburn Road, Hawthorn.</small></div>`
  ].filter(Boolean).join('');

  const heroText = `<span class="eyebrow">${esc(p.layers.map(l => l.label).join(' · '))} · Australian native and indigenous range</span>
<h1>${esc(p.common)}</h1>
${p.common !== p.sci ? `<p class="sci">${esc(p.sci)}</p>` : ''}
${p.commons.length > 1 ? `<p class="aka">Also known as ${esc(listJoin(p.commons.slice(1)))}.</p>` : ''}
<p class="lede">${p.guide ? esc(p.guide.summary) : esc(nameFull) + ' is listed in our supplier-backed preorder range. ' + (n ? 'Reference palettes map this plant to ' + n + (n === 1 ? ' ecological vegetation class.' : ' ecological vegetation classes.') : 'No EVC association has been confirmed here yet.') + ' Check suitability and local provenance for your site.'}</p>
${p.supplierPhotoUrl && !p.img ? `<p><a href="${esc(p.supplierPhotoUrl)}" target="_blank" rel="noopener noreferrer">View plant photos at Kuranga ↗</a></p>` : ''}`;
  const reference = p.img
    ? `<img src="${esc(thumb(p.img, 'large'))}" alt="${esc(p.common)} (${esc(p.sci)})" decoding="async" style="aspect-ratio:auto;height:auto;max-height:min(68vh,38rem);object-fit:contain;background:transparent"><figcaption>${credit(p.img)}</figcaption>`
    : '';
  const hero = crumbs([['Plants of Place', '/'], ['Plants', '/plants/'], [p.common, null]]) +
    `<div${p.img ? ' class="hero-grid"' : ''}><div>${heroText}</div><figure class="photo" data-plant-gallery="${esc(p.sci)}"${p.img ? '' : ' hidden'}>${reference}</figure></div>`;

  const body = `
${growingGuide(p)}
<section aria-labelledby="buy">
<h2 id="buy">Preorder ${esc(p.common)}</h2>
${offerCards ? `<div class="buy">${offerCards}</div>` : ''}
<a class="cta" href="${buyURL(p)}">Preorder in the catalogue →</a>
<p class="note">Prices in AUD, including GST. Preorders are paid in full; we confirm sourcing, size and timing after you order. If unavailable, we will contact you about alternatives or a refund; no price increase without your agreement. Once tubestock is ready, we dispatch posted orders within 2–5 business days. Delivery timing is confirmed separately. <a href="/ordering/">Delivery, collection &amp; returns</a>.</p>
<p class="note">Need plants for a particular date? Call <a href="tel:+61406059866">0406 059 866</a> before ordering to ask about current availability and collection timing.</p>
</section>
${n ? `<section aria-labelledby="communities">
<h2 id="communities">Plant ${n === 1 ? 'community' : 'communities'}</h2>
<p class="prose">${esc(p.common)} is listed in the ${n === 1 ? 'planting palette' : 'planting palettes'} for ${n === 1 ? 'this ecological vegetation class' : 'these ecological vegetation classes'}. Not sure which one is yours? <a href="https://findmyevc.com">Find your EVC</a> from your address.</p>
<ul class="links">${p.evcs.map(e => `<li><a href="${evcURL(evcMap.get(e.code))}"><span class="n">${esc(e.name)}</span><span class="s">EVC ${esc(e.code)} · ${evcMap.get(e.code).plants.length} plants</span></a></li>`).join('')}</ul>
</section>` : ''}
${companions.length ? `<section aria-labelledby="with"><h2 id="with">Grows alongside</h2><ul class="links">${companions.map(plantLi).join('')}</ul></section>` : ''}`;

  const schema = [
    {
      '@context': 'https://schema.org', '@type': 'Product',
      name: p.common === p.sci ? p.sci : `${p.common} (${p.sci})`,
      alternateName: [p.sci, ...p.commons.slice(1)].filter(x => x !== p.common),
      description,
      category: 'Australian native plants',
      ...(p.img ? { image: thumb(p.img, 'large') } : {}),
      url: SITE + plantURL(p),
      brand: { '@type': 'Brand', name: 'Plants of Place' },
      offers: p.offers.map(o => ({
        '@type': 'Offer', sku: o.itemId, name: o.size === 'tubestock' ? 'Tubestock' : '14 cm pot',
        price: (o.priceCents / 100).toFixed(2), priceCurrency: 'AUD',
        availability: o.preorder ? 'https://schema.org/PreOrder' : 'https://schema.org/InStock',
        url: SITE + buyURL(p), seller: { '@id': SITE + '/#nursery' }
      }))
    },
    crumbSchema([['Plants of Place', '/'], ['Plants', '/plants/'], [p.common, null]])
  ];
  if (!schema[0].offers.length) delete schema[0].offers;
  write(`plants/${p.slug}/index.html`, page({ title, description, canonical: plantURL(p), hero, body, schema, ogImage: p.img ? thumb(p.img, 'large') : null }));
}

// ---------- plants A–Z ----------
{
  const groups = new Map();
  for (const p of plants) { const L = p.sci[0].toUpperCase(); if (!groups.has(L)) groups.set(L, []); groups.get(L).push(p); }
  const hero = crumbs([['Plants of Place', '/'], ['Plants', null]]) +
    `<span class="eyebrow">Plants A–Z</span><h1>Australian native and indigenous plants</h1>
<p class="lede">Browse ${plants.length} native and indigenous plant names in our supplier-backed preorder range. Eligible sizes and prices vary by plant. Sourcing and local provenance are subject to confirmation.</p>`;
  const body = `<nav class="letters" aria-label="Jump to letter">${[...groups.keys()].map(L => `<a href="#${L}">${L}</a>`).join('')}</nav>` +
    [...groups.entries()].map(([L, ps]) => `<section aria-labelledby="${L}"><h3 id="${L}">${L}</h3><ul class="links">${ps.map(plantLi).join('')}</ul></section>`).join('');
  write('plants/index.html', page({
    title: 'Australian native and indigenous plants A–Z | Plants of Place',
    description: `Browse ${plants.length} Australian native plants by botanical and common name — trees, shrubs, grasses and lilies, with ecological community references where available. Preorder online or collect in Hawthorn.`,
    canonical: '/plants/', hero, body,
    schema: [crumbSchema([['Plants of Place', '/'], ['Plants', null]])]
  }));
}

// ---------- community pages ----------
function packSection(e) {
  const pack = packs[e.code];
  if (!pack) return '';
  const total = pack.plants.reduce((n, [count]) => n + count, 0);
  const row = ([count, common, sci]) => {
    const p = plants.find(x => x.sci === sci);
    const name = `<span class="n">${esc(common)}</span><span class="s">${esc(sci)}</span>`;
    return `<li><b>${count}</b>${p ? `<a href="${plantURL(p)}">${name}</a>` : `<span>${name}</span>`}</li>`;
  };
  // Sold online only when every plant is in the preorder range and they add up to the pack price.
  const cents = pack.plants.map(([count, , sci]) => count * (packTaxa.find(t => t.scientificName === sci)?.retailOffers.find(o => o.size === 'tubestock')?.priceCents ?? NaN)).reduce((a, b) => a + b, 0);
  const button = cents === pack.priceCents
    ? `<a class="dw-ask" href="/catalogue.html?pack=${e.code}" rel="nofollow">Buy this pack</a>`
    : `<a class="dw-ask" href="mailto:hello@gardenerandson.com?subject=${encodeURIComponent(pack.title)}">Ask when the next ones are ready</a>`;
  return `<link rel="stylesheet" href="${galleryAsset('dear-woodland.css')}"><section class="dw" id="pack" aria-labelledby="pack-title">
<img class="dw-look" src="/media/dear-woodland/look-down.webp" width="1200" height="759" alt="Look down. A drawing of the woodland floor, with grasses, bluebells, daisies and wood-sorrel. Most of a grassy woodland is down here. Hardly anyone notices.">
<div class="dw-in"><div class="dw-head"><span class="dw-label">${esc(pack.title.toLowerCase())}</span><h2 id="pack-title">Take some home</h2></div>
<div class="dw-card"><ul>${pack.plants.map(row).join('')}</ul><p class="dw-sum">= ${total} little plants</p></div>
<div class="dw-box"><img src="/media/dear-woodland/box.webp" width="975" height="1020" loading="lazy" alt="A drawing of the pack: a white box with a pink heart on it, full of grasses and flowers"><p class="dw-price"><strong>${money(pack.priceCents)}</strong> inc GST</p></div>
<div class="dw-foot"><p>${esc(pack.planting)} Enough for ${esc(pack.area)}.</p>
<div><p class="dw-hand">in the courtyard at 140 auburn road, hawthorn</p>${button}</div></div></div>
<div class="dw-rec"><h3>Planted it?</h3><p>Start its record on the Ecological Registry. Any size counts, balconies too. Take a photo when it goes in, then from the same spot at three, six and twelve months, and watch it fill in.</p><a href="https://ecologicalregistry.org/enrol/?src=dear-woodland">Start its record</a></div></section>`;
}
for (const e of evcs) {
  const byLayer = new Map();
  for (const p of e.plants.slice().sort((a, b) => a.common.localeCompare(b.common))) {
    const l = p.layers[0];
    if (!byLayer.has(l.key)) byLayer.set(l.key, { label: l.label, plants: [] });
    byLayer.get(l.key).plants.push(p);
  }
  const layers = [...byLayer.entries()].sort((a, b) => LAYER_ORDER.indexOf(a[0]) - LAYER_ORDER.indexOf(b[0]));
  const desc = EVC_DESC[e.code];
  const hero = crumbs([['Plants of Place', '/'], ['Plant communities', '/communities/'], [e.name, null]]) +
    `<span class="eyebrow">EVC ${esc(e.code)} · Plant community</span><h1>${esc(e.name)}</h1>
<p class="lede">${desc ? esc(desc) + ' ' : ''}The ${esc(e.name)} planting palette: ${e.plants.length} indigenous plants, from ${esc(layers[0][1].label.toLowerCase())} to ${esc(layers[layers.length - 1][1].label.toLowerCase())}.</p>`;
  const body = `<section class="prose"><p>Ecological vegetation classes (EVCs) describe the plant communities that grew across Victoria before clearing. If your garden sits in ${esc(e.name)} (EVC ${esc(e.code)}), these are the plants that belong there. <a href="https://findmyevc.com">Check your address on Find My EVC</a>.</p></section>` + packSection(e) +
    layers.map(([, g]) => `<section aria-label="${esc(g.label)}"><h3>${esc(g.label)} · ${g.plants.length}</h3><ul class="links">${g.plants.map(plantLi).join('')}</ul></section>`).join('') +
    `<section><a class="cta" href="/catalogue.html?q=${encodeURIComponent('EVC ' + e.code + ' ' + e.name)}">Preorder plants for ${esc(e.name)} →</a></section>`;
  write(`communities/${e.slug}/index.html`, page({
    title: `${e.name} (EVC ${e.code}) plant list | Plants of Place`,
    description: `${e.plants.length} indigenous plants for ${e.name} (EVC ${e.code}), from canopy to herb layer. Preorder tubestock online or collect in Hawthorn, Melbourne.`,
    canonical: evcURL(e), hero, body,
    schema: [
      { '@context': 'https://schema.org', '@type': 'ItemList', name: `${e.name} (EVC ${e.code}) plant list`, numberOfItems: e.plants.length, itemListElement: e.plants.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: p.common, url: SITE + plantURL(p) })) },
      crumbSchema([['Plants of Place', '/'], ['Plant communities', '/communities/'], [e.name, null]])
    ]
  }));
}

// ---------- communities index ----------
write('communities/index.html', page({
  title: 'Victorian plant communities (EVCs) | Plants of Place',
  description: `Indigenous plant lists for ${evcs.length} Victorian ecological vegetation classes (EVCs), from Valley Grassy Forest to Plains Grassy Woodland and Coastal Saltmarsh.`,
  canonical: '/communities/',
  hero: crumbs([['Plants of Place', '/'], ['Plant communities', null]]) +
    `<span class="eyebrow">Ecological vegetation classes</span><h1>Plant communities</h1><p class="lede">Every garden begins with a place. Find the plant community your garden belongs to, then plant it layer by layer.</p>`,
  body: `<ul class="links">${evcs.map(e => `<li><a href="${evcURL(e)}"><span class="n">${esc(e.name)}</span><span class="s">EVC ${esc(e.code)} · ${e.plants.length} plants</span></a></li>`).join('')}</ul>`,
  schema: [crumbSchema([['Plants of Place', '/'], ['Plant communities', null]])]
}));

// ---------- photo credits ----------
{
  const withImg = plants.filter(p => p.img);
  write('credits/index.html', page({
    title: 'Photo credits | Plants of Place',
    description: 'Credits for botanical photographs from iNaturalist, Wikimedia Commons and the Atlas of Living Australia.',
    canonical: '/credits/',
    hero: crumbs([['Plants of Place', '/'], ['Photo credits', null]]) + `<span class="eyebrow">With thanks</span><h1>Photo credits</h1><p class="lede">Our botanical photographs come from contributors to iNaturalist, Wikimedia Commons and the Atlas of Living Australia. Each credit links to the original record and its licence. We also photograph plants at our Auburn studio.</p>`,
    body: `<ul class="credits">${withImg.map(p => `<li><a href="${plantURL(p)}">${esc(p.common)}</a> <span class="s">${esc(p.sci)}</span><br><span class="credit">${credit(p.img)}</span></li>`).join('')}</ul>`,
    schema: [crumbSchema([['Plants of Place', '/'], ['Photo credits', null]])]
  }));
}

// ---------- 404 ----------
write('404.html', page({
  title: 'Page not found | Plants of Place', description: 'This page could not be found.', canonical: '/404.html',
  hero: `<span class="eyebrow">404</span><h1>This path has gone to seed.</h1>`,
  body: `<p class="prose">Try <a href="/plants/">all plants A–Z</a>, <a href="/communities/">plant communities</a> or the <a href="/catalogue.html">preorder catalogue</a>.</p>`
}).replace('<meta name="description"', '<meta name="robots" content="noindex">\n<meta name="description"'));

// ---------- ordering policy ----------
write('ordering/index.html', page({
  title: 'Delivery, collection and returns | Plants of Place',
  description: 'Tubestock postage, Auburn nursery collection, preorder timing and live plant return policy.',
  canonical: '/ordering/',
  hero: crumbs([['Plants of Place', '/'], ['Delivery, collection and returns', null]]) + `<span class="eyebrow">Ordering plants</span><h1>Delivery, collection &amp; returns</h1>`,
  body: `<section class="prose" id="delivery"><h2>Postage and collection</h2>
<p>Tubestock postage is $13.95 AUD including GST per posted order, not per plant. Tubestock may also be collected from our Auburn nursery. 14 cm pots are collection only; orders containing both sizes must be collected.</p>
<p>Preorders are paid in full. We confirm sourcing, size and timing after you order. If unavailable, we will contact you about alternatives or a refund; no price increase without your agreement. Once tubestock is ready, we dispatch posted orders within 2–5 business days. Delivery timing is confirmed separately.</p>
<p>Collection is from 140 Auburn Road, Hawthorn VIC 3122. We will confirm when your plants are ready to collect.</p></section>
<section class="prose" id="returns"><h2>Returns and plant quality</h2><p>We do not accept change-of-mind returns on live plants. If your plants are damaged, unhealthy on arrival or your order is incorrect, please contact us so we can assess the issue and arrange the appropriate remedy. Your rights under the Australian Consumer Law, including consumer guarantees, are not affected by this policy.</p>
<p>If there is a problem with your order, call <a href="tel:+61406059866">0406 059 866</a> and have your order details available.</p></section>
<section><a class="cta" href="/catalogue.html">Browse the plant catalogue →</a></section>`,
  schema: [crumbSchema([['Plants of Place', '/'], ['Delivery, collection and returns', null]])]
}));

// Keep established URLs resolvable without advertising unavailable products.
const retiredPage = (title, message, reference) => `<!DOCTYPE html><html lang="en-AU"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="description" content="${esc(message)}">
<title>${esc(title)} | Plants of Place</title>
<style>body{margin:0;background:#fff0dc;color:#2c3526;font:1.1rem/1.6 Georgia,serif}main{max-width:700px;margin:12vh auto;padding:32px}a{color:inherit}h1{font-size:clamp(2rem,6vw,4rem);line-height:1.1}</style>
<link rel="stylesheet" href="${galleryAsset('site-menu.css')}"><script src="${galleryAsset('site-menu.js')}" defer></script>
</head><body>${MENU}<main><h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="/catalogue.html">Browse our current preorder catalogue</a> · <a href="${reference}">Ecological reference</a></p></main></body></html>\n`;
for (const p of retired) {
  if (!slugs.has(p.slug)) write('plants/' + p.slug + '/index.html', retiredPage(p.scientificName, 'This plant is not in our current preorder range.', 'https://ecologicalregistry.org'));
}
for (const slug of retiredCommunities) {
  if (!evcs.some(e => e.slug === slug)) write('communities/' + slug + '/index.html', retiredPage('Plant community', 'No plants are currently mapped to this community in our preorder range.', 'https://findmyevc.com'));
}

// ---------- sitemap + robots ----------
const urls = ['/', '/catalogue.html', '/plants/', '/communities/', '/credits/', '/ordering/', ...evcs.map(evcURL), ...plants.map(plantURL)];
write('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  urls.map(u => `  <url><loc>${SITE}${u}</loc><lastmod>${TODAY}</lastmod></url>`).join('\n') + '\n</urlset>\n');
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);

module.exports = { plants, evcs };
console.log(`Built ${plants.length} plant pages, ${evcs.length} community pages, ${urls.length} sitemap URLs.`);
