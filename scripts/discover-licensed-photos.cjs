'use strict';
// Public metadata discovery only. Exact botanical names, commercial-use photos.
// No production writes. Emit candidates in logs for review.
const fs=require('node:fs');
const taxa=JSON.parse(fs.readFileSync('data/email-species.json','utf8')).taxa;
const manifest=JSON.parse(fs.readFileSync('data/plant-images.json','utf8')).photos;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const norm=n=>n.trim().replace(/\bssp\.?\s+/g,'subsp. ').replace(/\s+/g,' ');
const exact=n=>/^[A-Z][a-z]+ [a-z-]+(?: (?:subsp\.|var\.) [a-z-]+)?$/.test(norm(n));
const requested=taxa.filter(t=>!Object.hasOwn(manifest,t.scientificName)&&exact(t.scientificName));
const allowed=new Set(['cc0','cc-by','cc-by-sa']);
const ua='PlantsOfPlace-photo-discovery/1.0 (contact: hello@gardenerandson.com)';
async function json(url,timeout=25000){
 const r=await fetch(url,{headers:{'User-Agent':ua,'Accept':'application/json'},signal:AbortSignal.timeout(timeout)});
 if(!r.ok)throw Error('HTTP '+r.status+' from '+new URL(url).hostname);
 return r.json();
}
function emit(name,photo,source){console.log('PHOTO_RECORD '+JSON.stringify({name,photo,source}));}
async function discoverINat(){
 let results=0,failures=0;
 for(const t of requested){
  const name=norm(t.scientificName);
  try{
   const url=new URL('https://api.inaturalist.org/v1/observations');
   url.search=new URLSearchParams({taxon_name:name,quality_grade:'research',photo_license:'cc0,cc-by,cc-by-sa',per_page:'12',order_by:'votes',order:'desc'});
   const data=await json(url);
   const valid=p=>allowed.has(p.license_code)&&p.attribution&&Number.isInteger(p.id)&&/^https:\/\/inaturalist-open-data\.s3\.amazonaws\.com\/photos\/\d+\/square\.(?:jpe?g|png)$/i.test(p.url);
   const o=data.results?.find(o=>norm(o.taxon?.name||'')===name&&o.quality_grade==='research'&&o.photos?.some(valid));
   if(o){const p=o.photos.find(valid);emit(t.scientificName,{url:p.url.replace('/square.','/medium.'),license:p.license_code,attribution:p.attribution,photo_id:p.id,inat_taxon:t.scientificName,observation_id:o.id},'iNaturalist research grade; exact taxon');results++;}
  }catch(e){console.log('PHOTO_ERROR '+name+': '+e.message);if(++failures>=12&&results===0)break;}
  await wait(1150);
 }
 console.log('iNaturalist candidates: '+results);
}
const clean=s=>String(s||'').replace(/<[^>]+>/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim();
function license(short){const s=short.trim().toUpperCase();if(s==='CC0'||s==='CC0 1.0')return ['cc0','https://creativecommons.org/publicdomain/zero/1.0/'];const m=s.match(/^CC BY(\s*-\s*SA)? (2\.0|2\.5|3\.0|4\.0)(?: (AU|DE|FR|UK|US))?$/);if(!m)return null;return [m[1]?'cc-by-sa':'cc-by',null];}
async function discoverCommons(){
 let count=0;const names=requested.map(t=>t.scientificName).filter(n=>/^[A-Z][a-z]+ [a-z-]+$/.test(n));
 for(let off=0;off<names.length;off+=35){
  const batch=names.slice(off,off+35),vals=batch.map(n=>JSON.stringify(n)).join(' ');
  try{
   const query='SELECT DISTINCT ?name ?image WHERE { VALUES ?name { '+vals+' } ?taxon wdt:P225 ?name ; wdt:P18 ?image . }';
   const u=new URL('https://query-next.wikidata.org/sparql');u.search=new URLSearchParams({query,format:'json'});
   const data=await json(u,35000);const groups=new Map();
   for(const r of data.results?.bindings||[]){
    const name=r.name?.value,raw=r.image?.value;
    if(!batch.includes(name)||!raw||!raw.includes('/Special:FilePath/'))continue;
    const title='File:'+decodeURIComponent(raw.split('/Special:FilePath/')[1]).replaceAll('_',' ');
    if(!/\.(?:jpg|jpeg|png)$/i.test(title))continue;
    if(!groups.has(title))groups.set(title,[]);groups.get(title).push(name);
   }
   const titles=[...groups.keys()];
   for(let i=0;i<titles.length;i+=30){
    const u=new URL('https://commons.wikimedia.org/w/api.php');
    u.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',prop:'imageinfo',titles:titles.slice(i,i+30).join('|'),iiprop:'url|extmetadata|mime',iiurlwidth:'600',iiextmetadatafilter:'LicenseShortName|LicenseUrl|Artist|ImageDescription|Restrictions'});
    const d=await json(u);const seen=new Set();
    for(const p of d.query?.pages||[]){
     const ii=p.imageinfo?.[0],meta=ii?.extmetadata||{},l=license(meta.LicenseShortName?.value||''),artist=clean(meta.Artist?.value),licUrl=meta.LicenseUrl?.value,restrictions=clean(meta.Restrictions?.value);
     if(!ii||!l||!artist||restrictions||!/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(ii.thumburl||'')||!/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(ii.descriptionurl||'')||!/^https?:\/\/creativecommons\.org\/(licenses|publicdomain)\//.test(licUrl||l[1]||''))continue;
     for(const n of groups.get(p.title)||[]){
      if(seen.has(n))continue;seen.add(n);
      emit(n,{url:ii.thumburl,license:l[0],licenseLabel:clean(meta.LicenseShortName.value),licenseUrl:(licUrl||l[1]).replace(/^http:/,'https:'),attribution:artist,commons_url:ii.descriptionurl,commons_file:p.title,commons_taxon:n},'Wikidata exact taxon P225/P18; Commons licensed file');count++;
     }
    }
    await wait(1000);
   }
  }catch(e){console.log('COMMONS_ERROR '+off+': '+e.message);}
  await wait(1400);
 }
 console.log('Commons candidates: '+count);
}
(async()=>{const mode=process.argv[2]||'inat';if(mode==='inat')await discoverINat();else if(mode==='commons')await discoverCommons();else throw Error('unknown mode');})().catch(e=>{console.error(e);process.exitCode=1;});
