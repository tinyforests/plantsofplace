'use strict';
const fs=require('node:fs');
const taxa=JSON.parse(fs.readFileSync('data/email-species.json')).taxa;
const imgs=JSON.parse(fs.readFileSync('data/plant-images.json')).photos;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const clean=s=>String(s||'').replace(/<[^>]+>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim();
const normalized=s=>clean(s).normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
const generic=/^(?:dwarf|compact|prostrate|pink|mauve|blue|white|green|red|yellow|small leaf|fine leaf|low|double)(?:\s+(?:forms?|flowers?|leaf))?$/i;
const ua='PlantsOfPlace-photo-discovery/1.0 (contact: hello@gardenerandson.com)';
let count=0, errors=0;
async function request(url){const r=await fetch(url,{headers:{'User-Agent':ua,'Accept':'application/json'},signal:AbortSignal.timeout(25000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
(async()=>{
for(const t of taxa){
 const name=t.scientificName;
 if(Object.hasOwn(imgs,name))continue;
 const match=name.match(/^([A-Z][a-z]+)([^‘]*?)\s*‘(.+)’(?:\s+.*)?$/);
 if(!match)continue;
 const [,genus,rest,selection]=match, stem=(genus+rest).trim(), label=selection.replace(/‘|’/g,"'");
 if(generic.test(label)||label.length<4)continue;
 const phrase=normalized(stem+' '+label);
 try{
  const url=new URL('https://commons.wikimedia.org/w/api.php');
  url.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',generator:'search',gsrnamespace:'6',gsrsearch:'"'+genus+'" "'+label.replace(/"/g,'')+'" filetype:bitmap',gsrlimit:'12',prop:'imageinfo',iiprop:'url|extmetadata|mime',iiurlwidth:'600',iiextmetadatafilter:'LicenseShortName|LicenseUrl|Artist|ImageDescription|Restrictions'});
  const d=await request(url);
  for(const p of d.query?.pages||[]){
   const ii=p.imageinfo?.[0],m=ii?.extmetadata||{},title=normalized(p.title),desc=normalized(m.ImageDescription?.value),artist=clean(m.Artist?.value),lic=clean(m.LicenseShortName?.value),licUrl=m.LicenseUrl?.value;
   // Require entire exact botanical + cultivar name in file title or description
   // (not just parent species, search ranking, or category).
   if(!title.includes(phrase)&&!desc.includes(phrase))continue;
   if(ii?.mime!=='image/jpeg'||!artist||clean(m.Restrictions?.value)||!/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(ii.thumburl||'')||!/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(ii.descriptionurl||''))continue;
   const license=/^CC0(?: 1\.0)?$/i.test(lic)?'cc0':/^CC BY-SA (?:2\.0|2\.5|3\.0|4\.0)(?: [A-Z]{2})?$/i.test(lic)?'cc-by-sa':/^CC BY (?:2\.0|2\.5|3\.0|4\.0)(?: [A-Z]{2})?$/i.test(lic)?'cc-by':null;
   if(!license||!/^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//.test(licUrl||''))continue;
   console.log('PHOTO_RECORD '+JSON.stringify({name,photo:{url:ii.thumburl,license,licenseLabel:lic,licenseUrl:licUrl.replace(/^http:/,'https:'),attribution:artist,commons_url:ii.descriptionurl,commons_file:p.title,commons_taxon:name},source:'Wikimedia Commons photograph; exact cultivar in title or description',description:clean(m.ImageDescription?.value).slice(0,500)}));count++;break;
  }
 }catch(e){console.log('CULTIVAR_ERROR '+name+': '+e.message);if(++errors>=12&&count===0)break;}
 await delay(1400);
}
console.log('Cultivar candidates: '+count);
})().catch(e=>{console.error(e);process.exitCode=1;});
