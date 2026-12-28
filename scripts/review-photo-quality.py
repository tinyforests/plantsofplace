"""Read-only audit of publicly licensed botanical reference images.
Outputs contact sheets for human review; never changes the production catalogue.
"""
import io, os, json, math, base64, sys, time
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, urlopen
from PIL import Image, ImageOps, ImageDraw, ImageFont, ImageFilter, ImageStat

taxa=json.load(open('data/email-species.json'))['taxa']
photos=json.load(open('data/plant-images.json'))['photos']
entries=sorted([(t['scientificName'],photos[t['scientificName']]) for t in taxa if t['scientificName'] in photos], key=lambda t:t[0].lower())
g=int(sys.argv[1]); rows=list(enumerate(entries))[g*105:(g+1)*105]
UA='PlantsOfPlace-photo-quality-review/1.0 (contact: hello@gardenerandson.com)'
def read(pair):
 i,(name,p)=pair
 try:
  url=p['url']
  if 'inaturalist-open-data.s3.amazonaws.com' in url:
   url=url.replace('/medium.','/large.').replace('/small.','/large.')
  with urlopen(Request(url,headers={'User-Agent':UA}), timeout=20) as r: data=r.read(12_000_000)
  im=ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert('RGB')
  size=im.size
  # Sharpness with luminance edges, on normalised image; only a triage signal.
  gray=ImageOps.grayscale(ImageOps.fit(im,(200,150)))
  edge=gray.filter(ImageFilter.FIND_EDGES).crop((3,3,197,147))
  sharp=round(ImageStat.Stat(edge).stddev[0],1)
  return i,name,im,size,sharp,''
 except Exception as exc:
  return i,name,None,(0,0),0,str(exc)[:100]

def sheet(group,page,results):
 w,h=190,149;cols=6;rows=math.ceil(len(results)/cols)
 out=Image.new('RGB',(w*cols,h*rows+30),'#faf7ed')
 d=ImageDraw.Draw(out)
 try: font=ImageFont.truetype('DejaVuSans.ttf',12)
 except: font=ImageFont.load_default()
 d.text((10,8),f'Group {group+1} • page {page+1} — current plant reference photographs',fill='black',font=font)
 for pos,(i,name,img,sz,sharp,error) in enumerate(results):
  x=(pos%cols)*w;y=30+(pos//cols)*h
  if img:
   thumb=ImageOps.fit(img,(w-6,108),method=Image.Resampling.LANCZOS)
   out.paste(thumb,(x+3,y+2))
  else:d.rectangle((x+3,y+2,x+w-3,y+110),fill='#e4e1d8');d.text((x+9,y+34),'Image unavailable',fill='black',font=font)
  d.text((x+4,y+112),f'{i:03} {name[:28]}',fill='black',font=font)
  d.text((x+4,y+128),f'{sz[0]}×{sz[1]}  edge {sharp}',fill='#595d52',font=font)
 b=io.BytesIO();out.save(b,'JPEG',quality=77,optimize=True)
 encoded=base64.b64encode(b.getvalue()).decode()
 chunks=[encoded[i:i+5500] for i in range(0,len(encoded),5500)]
 for j,c in enumerate(chunks): print(f'REVIEW_SHEET {group} {page} {j} {len(chunks)} {c}',flush=True)

print(f'REVIEW_COUNT {len(entries)} group {g} rows {len(rows)}',flush=True)
with ThreadPoolExecutor(max_workers=4) as pool:
 for off in range(0,len(rows),48):
  result=list(pool.map(read,rows[off:off+48]))
  for i,name,img,sz,sharp,e in result: print('REVIEW_META '+json.dumps({'i':i,'name':name,'width':sz[0],'height':sz[1],'sharp':sharp,'error':e}),flush=True)
  sheet(g,off//48,result)
