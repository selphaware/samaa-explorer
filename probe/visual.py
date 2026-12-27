"""Cuts every image into tiles as the real run will, draws each with the page's own code, and puts a CDS survey cutout of the same frame beside it."""
import json,subprocess,sys,threading,io,base64,time,os,shutil
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from PIL import Image,ImageDraw
sys.path.insert(0,'tools')
import webb_tiles as T
subprocess.run([sys.executable,'-u','tools/webb_check.py','search','large','f2.json','weic2417a','WR140a','weic2501e','wolf-rayet-apep'])
subprocess.run([sys.executable,'-u','tools/webb_check.py','large','f3.json','m92a'])
subprocess.run([sys.executable,'tools/webb_check.py','keep','probe/found.json','f2.json','f3.json'])
import gzip
for n,f in (('measured.json','tools/webb/measured.json'),('f2.json','f2.json'),('f3.json','f3.json')):
    t=base64.b64encode(open(f,'rb').read()).decode()
    for q in range(0,len(t),30000): print(f'FILE|{n}|{t[q:q+30000]}',flush=True)
subprocess.run([sys.executable,'tools/build_webb_data.py'],check=True)
out=Path('/tmp/webb'); out.mkdir(exist_ok=True); M=T.measured(); tot=[0,0]
for r in T.rows():
    if r['image'] not in M: continue
    i=T.cut(r,Path(f'large/{r["image"]}.jpg'),out); tot[0]+=i['tiles']; tot[1]+=i['megabytes']
    if i['conversion']: print(r['image'],i['conversion'])
print('TILES',len(M),'images',tot,flush=True)
root=Path('/tmp/site'); shutil.copytree('app',root); (root/'tiles/webb').mkdir(parents=True)
for r in M: os.symlink(out/f'{r}_files',root/'tiles/webb'/r)
class H(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript'}
    def log_message(self,*a): pass
srv=ThreadingHTTPServer(('127.0.0.1',8765),partial(H,directory=str(root))); threading.Thread(target=srv.serve_forever,daemon=True).start()
from playwright.sync_api import sync_playwright
JS='''async ({n,hips})=>{const w=await import('/js/webb.js'),t=await import('/js/tiles.js');const d=window.D??=await (await fetch('/data/sky/jwst.json')).json();
 const p=d.images.flatMap(i=>i.pictures).find(p=>p.image===n); const f=w.pictureFrame(p,{fov:Infinity,ra:0,dec:0}); const s={width:900,height:900};
 const b64=async b=>{const u=new Uint8Array(await b.arrayBuffer());let o='';for(let i=0;i<u.length;i+=8192)o+=String.fromCharCode(...u.subarray(i,i+8192));return btoa(o)};
 const a=await t.drawFromTiles(p.tiles,f,s); let c=null,e='';
 for(const h of hips){try{const q=new URLSearchParams({hips:h,ra:f.ra,dec:f.dec,fov:f.fov,width:600,height:600,projection:'TAN',coordsys:'icrs',rotation_angle:f.rotation,format:'jpg'});
  const ctl=new AbortController();const tm=setTimeout(()=>ctl.abort(),40000);const r=await fetch('https://alasky.cds.unistra.fr/hips-image-services/hips2fits?'+q,{signal:ctl.signal});clearTimeout(tm);if(r.ok){c=await b64(await r.blob());e=h;break}else e+=h+' '+r.status+' '}catch(x){e+=h+' '+x.message+' '}}
 return {a:await b64(a),c,e,f}}'''
pairs=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(); p=b.new_page(); p.goto('http://127.0.0.1:8765/index.html')
    for r in T.rows():
        n=r['image']
        if n not in M: continue
        d=float(r['dec']); hips=(['CDS/P/PanSTARRS/DR1/color-i-r-g'] if d>-29.5 else ['CDS/P/DECaPS/DR2/color'])+['CDS/P/2MASS/color','CDS/P/DSS2/color']
        if r['place'].startswith(('sagittarius','oph','sh2')): hips=['CDS/P/2MASS/color']+hips
        try: x=p.evaluate(JS,{'n':n,'hips':hips}); pairs.append((n,x)); print(n,x['e'],x['f'],flush=True)
        except Exception as e: print('FAIL',n,str(e)[:200],flush=True)
    b.close()
cds=json.load(open('tools/jwst/places.json'))
JS2='''async ({ra,dec,fov,hips})=>{const b64=async b=>{const u=new Uint8Array(await b.arrayBuffer());let o='';for(let i=0;i<u.length;i+=8192)o+=String.fromCharCode(...u.subarray(i,i+8192));return btoa(o)};const g=async(h,f)=>{const q=new URLSearchParams({hips:h,ra,dec,fov,width:600,height:600,projection:'TAN',coordsys:'icrs',format:f});const r=await fetch('https://alasky.cds.unistra.fr/hips-image-services/hips2fits?'+q);return r.ok?b64(await r.blob()):null};return {a:await g('CDS/P/JWST/EPO','png'),c:await g(hips,'jpg'),e:hips,f:{}}}'''
with sync_playwright() as pw:
    b=pw.chromium.launch(); p=b.new_page(); p.goto('http://127.0.0.1:8765/index.html')
    for i in cds['images']:
        if i['id'].startswith('webb-2070') or i['id'] in ('crab-nebula-m1','webb-30512+4385','l1527-protostar'):
            try: x=p.evaluate(JS2,dict(ra=i['ra'],dec=i['dec'],fov=i['fov'],hips='CDS/P/PanSTARRS/DR1/color-i-r-g')); pairs.append(('CDS '+i['pictures'][0]['image'],x)); print('CDS',i['id'],bool(x['a']),bool(x['c']))
            except Exception as e: print('FAIL',i['id'],str(e)[:200])
    b.close()
pairs=[q for q in pairs if q[1]['a']]
S=330
for k in range(0,len(pairs),12):
    sheet=Image.new('RGB',(S*6+20,(S+14)*4),(60,60,60)); d=ImageDraw.Draw(sheet)
    for i,(n,x) in enumerate(pairs[k:k+12]):
        X=(i%3)*(2*S+10); Y=(i//3)*(S+14)
        im=Image.open(io.BytesIO(base64.b64decode(x['a']))).convert('RGBA'); bg=Image.new('RGBA',im.size,(0,0,40,255)); bg.alpha_composite(im); sheet.paste(bg.convert('RGB').resize((S-2,S-2)),(X,Y+14))
        if x['c']: sheet.paste(Image.open(io.BytesIO(base64.b64decode(x['c']))).convert('RGB').resize((S-2,S-2)),(X+S,Y+14))
        d.text((X+3,Y+1),n+'  |  '+x['e'][:60],fill=(255,255,0))
    o=io.BytesIO(); sheet.save(o,'JPEG',quality=80); t=base64.b64encode(o.getvalue()).decode()
    for q in range(0,len(t),30000): print(f'FILE|vis{k//12:02d}.jpg|{t[q:q+30000]}',flush=True)
