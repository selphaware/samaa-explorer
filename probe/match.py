import json,threading,urllib.request,io,base64,time,sys
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import numpy as np
from scipy import ndimage
from PIL import Image,ImageDraw
class H(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript'}
    def log_message(self,*a): pass
srv=ThreadingHTTPServer(('127.0.0.1',8765),partial(H,directory='app')); threading.Thread(target=srv.serve_forever,daemon=True).start()
from playwright.sync_api import sync_playwright
N=480
JS='''async ([place,n,N,cands])=>{const w=await import('/js/webb.js'),c=await import('/js/cutouts.js'); const T=w.TELESCOPES[0]; const d=window.L??=await w.loadPictures(T); const p=d.byId.get(place).pictures.find(x=>x.image===n); const f=w.pictureFrame(p,{fov:Infinity,ra:0,dec:0});
 const {blob}=await c.getCutout({hips:T.hips,...f,width:N,height:N,format:'png'}); const u=new Uint8Array(await blob.arrayBuffer()); let r='';for(let i=0;i<u.length;i+=8192) r+=String.fromCharCode(...u.subarray(i,i+8192)); return {png:btoa(r),px:cands.map(k=>k.map(([a,b])=>w.toPixel(a,b,f,N,N)))}}'''
def get(u):
    for k in range(3):
        try: return Image.open(io.BytesIO(urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}),timeout=60).read())).convert('RGB')
        except Exception as e: err=e; time.sleep(3)
    print('no',u,err); return None
def place(im,px):
    im=im.resize((max(1,im.width),max(1,im.height))); W,H=im.size; (ax,ay),(bx,by),_,(dx,dy)=px
    M=np.array([[(bx-ax)/W,(dx-ax)/H,ax],[(by-ay)/W,(dy-ay)/H,ay],[0,0,1]]); I=np.linalg.inv(M); k=max(1,round(1/max(1e-6,np.hypot(M[0,0],M[1,0]))))
    if k>1: im=im.reduce(k); I=np.diag([1/k,1/k,1])@I
    return np.asarray(im.transform((N,N),Image.AFFINE,tuple(I[:2].ravel()),Image.BICUBIC)).astype(float)
def mask(px):
    m=Image.new('L',(N,N)); c=np.mean(px,axis=0); ImageDraw.Draw(m).polygon([tuple(c+(np.array(q)-c)*.94) for q in px],fill=255); return np.asarray(m)>0
def ncc(a,b,m):
    a,b=a[m],b[m]; a=a-a.mean(0); b=b-b.mean(0); return float((a*b).sum()/np.sqrt((a*a).sum()*(b*b).sum()+1e-9))
rows=json.load(open('probe/match.json')); sheets=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(); p=b.new_page(); p.goto('http://localhost:8765/index.html'); p.wait_for_timeout(1000)
    for r in rows:
        try: x=p.evaluate(JS,[r['place'],r['image'],N,[c['corners'] for c in r['cands']]])
        except Exception as e: print('FAIL',r['image'],str(e)[:150]); continue
        got=Image.open(io.BytesIO(base64.b64decode(x['png']))).convert('RGB'); G=np.asarray(got).astype(float); Gs=ndimage.gaussian_filter(G,(1.2,1.2,0)); res=[]; pics=[got]
        for c,px in zip(r['cands'],x['px']):
            im=get(c['url']); time.sleep(.3)
            if im is None: continue
            A=place(im,px); As=ndimage.gaussian_filter(A,(1.2,1.2,0)); m=mask(px); color=ncc(Gs,As,m); hue=float(np.abs((Gs-As)[m]).mean())
            # patches where the two differ although the whole agrees
            d=ndimage.uniform_filter(np.abs(Gs-As).mean(2),25); bad=float((d[m]>30).mean()); res.append((c['id'],round(color,3),round(hue,1),round(bad,3))); pics.append(Image.fromarray(A.clip(0,255).astype('uint8')))
        best=max(res,key=lambda q:(q[1]-q[2]/200)); flag='' if best[0]==r['image'] and best[1]>.9 and best[3]<.02 else '  <<<'
        print('M',r['image'],'|',r['label'],'| shows',best[0],'|',res,flag,flush=True)
        if flag:
            s=Image.new('RGB',(200*4,214),(60,60,60)); d=ImageDraw.Draw(s); d.text((3,1),f"{r['image']} {r['label']}  shows {best[0]}: "+' '.join(f'{q[0]} {q[1]}' for q in res),fill=(255,255,0))
            for i,q in enumerate(pics[:4]): s.paste(q.resize((196,196)),(i*200,16))
            sheets.append(s)
    b.close()
for k in range(0,len(sheets),16):
    g=sheets[k:k+16]; sh=Image.new('RGB',(1610,214*8)); [sh.paste(s,((i%2)*805,(i//2)*214)) for i,s in enumerate(g)]; o=io.BytesIO(); sh.save(o,'JPEG',quality=82); t=base64.b64encode(o.getvalue()).decode()
    for q in range(0,len(t),30000): print(f'FILE|m{k//16}.jpg|{t[q:q+30000]}',flush=True)
