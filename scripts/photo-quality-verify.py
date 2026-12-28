import io,json
from urllib.request import urlopen,Request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
rows=json.load(open('scripts/photo-quality-replacements.json'))
def check(row):
    p=row['photo']; result={'i':row['i'],'name':row['name'],'id':p['photo_id']}
    try:
        assert p['license'] in ('cc0','cc-by','cc-by-sa')
        assert p['url'].startswith('https://inaturalist-open-data.s3.amazonaws.com/photos/')
        assert '/'+str(p['photo_id'])+'/' in p['url']
        url=p['url'].replace('/medium.','/large.')
        with urlopen(Request(url,headers={'User-Agent':'PlantsOfPlace-photo-quality-review/1.0 (contact: hello@gardenerandson.com)'}),timeout=20) as r: data=r.read(12000000)
        im=Image.open(io.BytesIO(data)); im.load()
        result.update(width=im.width,height=im.height,ok=min(im.size)>=500)
    except Exception as e: result.update(ok=False,error=str(e))
    return result
with ThreadPoolExecutor(max_workers=6) as pool:
    for result in pool.map(check,rows): print('VERIFY_LARGE '+json.dumps(result),flush=True)
