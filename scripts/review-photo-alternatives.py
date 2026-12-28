"""Review-only discovery of exact-taxon, commercially reusable alternative photos.
No production write; visually inspect contact sheets and select candidates explicitly.
"""
import base64,io,json,math,re,sys,time
from urllib.request import Request,urlopen
from urllib.parse import urlencode
from concurrent.futures import ThreadPoolExecutor
from PIL import Image,ImageOps,ImageDraw,ImageFont
targets=json.load(open('scripts/photo-quality-targets.json'))
manifest=json.load(open('data/plant-images.json'))['photos']
group=int(sys.argv[1]);targets=targets[group*41:(group+1)*41]
UA='PlantsOfPlace-photo-quality-review/1.0 (contact: hello@gardenerandson.com)'
allowed={'cc0','cc-by','cc-by-sa'}
def fetch(url,limit=12_000_000):
 with urlopen(Request(url,headers={'User-Agent':UA,'Accept':'*/*'}),timeout=25) as r:return r.read(limit)
def normalize(n):return re.sub(r'\bssp\.?\s+','subsp. ',n.strip())
def medium(p):return re.sub(r'/(?:square|small|large|original)\.', '/medium.',p['url'])
def image(p):
 try:return ImageOps.exif_transpose(Image.open(io.BytesIO(fetch(medium(p))))).convert('RGB')
 except:return None
def candidates(target):
 n=target['name'];current=manifest[n]
 query='https://api.inaturalist.org/v1/observations?'+urlencode({'taxon_name':normalize(n),'quality_grade':'research','photo_license':'cc0,cc-by,cc-by-sa','per_page':24,'order_by':'votes','order':'desc'})
 try:
  data=json.loads(fetch(query))
 except Exception as e:
  print('ALTERNATIVE_ERROR '+n+' '+str(e),flush=True);return []
 obs=[o for o in data.get('results',[]) if normalize((o.get('taxon') or {}).get('name',''))==normalize(n) and o.get('quality_grade')=='research']
 # Presence of flowers in a validated plant-phenology observation can help find
 # attractive photos. It does not establish what individual photos show.
 flowering=lambda o:any(a.get('controlled_attribute_id')==12 and a.get('controlled_value_id')==13 for a in o.get('annotations',[]))
 ordered=sorted(enumerate(obs),key=lambda pair:(not flowering(pair[1]),pair[0]))
 valid=[]
 for rank,o in ordered:
  for p in o.get('photos',[]):
   if p.get('license_code') not in allowed or not p.get('attribution') or not isinstance(p.get('id'),int) or p.get('id')==current.get('photo_id') or not re.fullmatch(r'https://inaturalist-open-data\.s3\.amazonaws\.com/photos/\d+/square\.(?:jpe?g|png)',p.get('url',''),re.I):continue
   dim=p.get('original_dimensions') or {};w=dim.get('width') or 0;h=dim.get('height') or 0
   if w and h and min(w,h)<500:continue
   valid.append((o,p,rank,flowering(o)));break
 # Diverse photographers and observations, rather than near-identical records.
 seen=set();res=[]
 for o,p,rank,bloom in valid:
  uid=(o.get('user') or {}).get('id')
  if uid in seen and uid is not None:continue
  seen.add(uid)
  ph={'url':medium(p),'license':p['license_code'],'attribution':p['attribution'],'photo_id':p['id'],'inat_taxon':n,'observation_id':o['id'],'note':'Botanical reference, not current nursery stock.'}
  res.append(ph)
  if len(res)==3:break
 if len(res)<3:
  existing={p['photo_id'] for p in res}
  for o,p,rank,bloom in valid:
   if p['id'] in existing:continue
   existing.add(p['id']);res.append({'url':medium(p),'license':p['license_code'],'attribution':p['attribution'],'photo_id':p['id'],'inat_taxon':n,'observation_id':o['id'],'note':'Botanical reference, not current nursery stock.'})
   if len(res)==3:break
 return res
def emit_sheet(page,rows):
 w,h=220,146;cols=4;out=Image.new('RGB',(w*cols,38+len(rows)*h),'#faf7ed');d=ImageDraw.Draw(out)
 font=ImageFont.truetype('DejaVuSans.ttf',13)
 d.text((8,7),f'Review {group+1}-{page+1}: current | alternatives A, B, C',fill='black',font=font)
 for r,(t,photos,imgs) in enumerate(rows):
  y=38+r*h
  d.text((4,y),f"{t['i']:03} {t['name']}",fill='black',font=font)
  for c,im in enumerate(imgs):
   x=c*w
   if im:
    thumb=ImageOps.fit(im,(w-8,107),method=Image.Resampling.LANCZOS)
    out.paste(thumb,(x+4,y+18))
   else:d.rectangle((x+4,y+18,x+w-4,y+125),fill='#e2dfd6')
   label='CURRENT' if c==0 else chr(64+c)+' '+str(photos[c-1]['photo_id'])
   d.text((x+4,y+127),label,fill='black',font=font)
 b=io.BytesIO();out.save(b,'JPEG',quality=77,optimize=True)
 encoded=base64.b64encode(b.getvalue()).decode();chunks=[encoded[i:i+5500] for i in range(0,len(encoded),5500)]
 for j,c in enumerate(chunks):print(f'ALT_SHEET {group} {page} {j} {len(chunks)} {c}',flush=True)
rows=[];page=0
with ThreadPoolExecutor(max_workers=4) as pool:
 for t in targets:
  start=time.monotonic();p=candidates(t)
  imgs=list(pool.map(image,[manifest[t['name']]]+p))
  accepted=[(x,img) for x,img in zip(p,imgs[1:]) if img is not None]
  p=[x for x,_ in accepted];imgs=[imgs[0]]+[img for _,img in accepted]
  print('ALT_RECORD '+json.dumps({'i':t['i'],'name':t['name'],'options':p}),flush=True)
  rows.append((t,p,imgs))
  if len(rows)==9:emit_sheet(page,rows);page+=1;rows=[]
  # Four matrix jobs collectively request fewer than 60 iNaturalist searches/minute.
  time.sleep(max(0,4.5-(time.monotonic()-start)))
 if rows:emit_sheet(page,rows)
