import json,os,subprocess,threading,urllib.request,urllib.error,io,base64,time
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from PIL import Image,ImageDraw
CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' https://alasky.cds.unistra.fr https://alaskybis.cds.unistra.fr https://simbad.cds.unistra.fr; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
class H(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript'}
    def log_message(self,*a): pass
    def end_headers(self): self.send_header('Content-Security-Policy',CSP); super().end_headers()
    def do_GET(self):
        m=self.path.split('/')
        if len(m)>4 and m[1]=='tiles' and m[3] in NINE:
            f=f'/tmp/t9/{m[3]}_files/{m[4]}/{m[5]}'
            b=open(f,'rb').read() if os.path.isfile(f) else b''; self.send_response(200 if b else 404); self.send_header('Content-Type','image/jpeg'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return
        if self.path.startswith(('/tiles/','/data/sky/satellites.json')):  # the live site's own files
            try:
                with urllib.request.urlopen('https://samaa.selpha.com'+self.path,timeout=30) as r: b=r.read(); t=r.headers['Content-Type']; c=200
            except urllib.error.HTTPError as e: b=b'';t='text/plain';c=e.code
            self.send_response(c); self.send_header('Content-Type',t); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return
        super().do_GET()
NINE='weic2403d weic2326a potm2305a weic2315b potm2310a weic2410b potm2405c weic2407b weic2218a'.split()
subprocess.run(['python','tools/webb_tiles.py','cut','/tmp/t9',*NINE],check=True); print(os.listdir('/tmp/t9'),flush=True)
srv=ThreadingHTTPServer(('127.0.0.1',8765),partial(H,directory='app')); threading.Thread(target=srv.serve_forever,daemon=True).start()
from playwright.sync_api import sync_playwright
JS='''async ([kind,id,n])=>{const w=await import('/js/webb.js'),t=await import('/js/tiles.js'),c=await import('/js/cutouts.js'); const T=w.TELESCOPES.find(x=>x.kind===kind);
 const d=(window.LISTS??={})[kind]??=await w.loadPictures(T); const im=d.byId.get(id); const p=im.pictures.find(x=>x.image===n); const f={...w.pictureFrame(p,{fov:Infinity,ra:0,dec:0})}; const s={width:900,height:900};
 let blob,instead=''; if(p.tiles) blob=await t.drawFromTiles(p.tiles,f,s); else ({blob,instead}=await c.getCutout({hips:T.hips,...f,...s,format:'png'}));
 const m=await w.maskPicture(blob,p,f); const b=await createImageBitmap(m.blob); const k=new OffscreenCanvas(260,260),g=k.getContext('2d'); g.drawImage(b,0,0,260,260); const q=g.getImageData(0,0,260,260).data; let sum=0,cnt=0,sq=0; for(let i=0;i<q.length;i+=4) if(q[i+3]>200){const l=(q[i]+q[i+1]+q[i+2])/3;sum+=l;sq+=l*l;cnt++}
 const area=(()=>{const P=p.corners.map(([a,e])=>w.toPixel(a,e,f,900,900));let z=0;P.forEach(([x,y],i)=>{const [u,v]=P[(i+1)%4];z+=x*v-u*y});return Math.abs(z/2)/810000})();
 const o=await k.convertToBlob({type:'image/jpeg',quality:.7}); const u=new Uint8Array(await o.arrayBuffer()); let r='';for(const x of u) r+=String.fromCharCode(x);
 return {share:m.share,area,mean:cnt?sum/cnt:0,sd:cnt?Math.sqrt(sq/cnt-(sum/cnt)**2):0,instead,thumb:btoa(r)}}'''
bad=[]; thumbs=[]; via=0
with sync_playwright() as pw:
    b=pw.chromium.launch(); p=b.new_page(); p.goto('http://localhost:8765/index.html'); p.wait_for_timeout(1500)
    for kind,file in (('webb','jwst'),('rubin','rubin')):
        for im in json.load(open(f'app/data/sky/{file}.json'))['images']:
            if kind!='webb' or not any(q['image'] in NINE for q in im['pictures']): continue
            for q in im['pictures']:
                n=q['image']; e=''
                for a in range(2):
                    try: x=p.evaluate(JS,[kind,im['id'],n]); e=''; break
                    except Exception as err: e=str(err).splitlines()[0][:200]; time.sleep(3)
                if e: bad.append((n,e)); print('FAIL',n,e,flush=True); continue
                via+=bool(x['instead']); thumbs.append((n,x['thumb']))
                if x['share']<0.5*x['area'] or x['mean']<4 or x['sd']<3: bad.append((n,{k:v for k,v in x.items() if k!='thumb'})); print('LOOK',bad[-1],flush=True)
    print('DRAWN',len(thumbs),'problems',len(bad),'drawn from HiPS tiles instead of hips2fits',via,flush=True)
    def sweep(ctx,name,ids):  # full Explores, as a visitor does them
        p=ctx.new_page(); errs=[]; p.on('pageerror',lambda e:errs.append(str(e))); p.on('console',lambda m:errs.append(m.text[:160]) if m.type=='error' and 'simbad' not in m.text and 'Failed to load resource' not in m.text else None)
        p.goto('http://localhost:8765/index.html'); p.wait_for_function("()=>document.querySelectorAll('#preset option').length>250&&!document.querySelector('#webb').disabled")
        for label in ids:
            v=p.evaluate("l=>[...document.querySelectorAll('#preset option')].find(o=>o.textContent.startsWith(l))?.value",label)
            if not v: print('NO PRESET',label); continue
            p.select_option('#preset',v); p.click('#explore'); p.wait_for_timeout(300)
            try: p.wait_for_function("()=>!document.querySelector('#sky-image').hidden&&!document.querySelector('#explore').disabled&&!document.querySelector('#image-panel').hasAttribute('aria-busy')",timeout=90000)
            except Exception: print('EXPLORE FAIL',name,label,p.inner_text('#image-error')[:200],flush=True); continue
            p.wait_for_timeout(300)
            print('EXPLORE',name,label,'|',' / '.join(p.inner_text('#image-caption').split('\n')[:2])[:120],'| pictures',p.locator('#picture-select option').count() if p.is_visible('#picture-choice') else 1,'| alert',p.inner_text('#image-error')[:80].replace('\n',' ') or 'none','| table',p.inner_text('#table-error')[:70].replace('\n',' '),flush=True)
        print('PAGE ERRORS',name,errs[:5],flush=True); p.close()
    L=['Pillars of Creation','Crab Nebula','NGC 1087','NGC 5068','Southern Pinwheel','NGC 4449','NGC 604','Triangulum','Sagittarius A*','Sagittarius B2','Andromeda','Eagle Nebula','Bullet','Centaurus A','M92','Whirlpool','Carina','COSMOS','Cigar','Orion Nebula','M61']
    c=b.new_context(viewport={'width':1600,'height':1000},locale='en-GB'); sweep(c,'wide',L); c.close()
    c=b.new_context(viewport={'width':390,'height':844},device_scale_factor=2,is_mobile=True,has_touch=True,locale='en-GB'); sweep(c,'phone',L[:6]); c.close(); b.close()
S=260
for k in range(0,len(thumbs),120):
    sh=Image.new('RGB',(S*6,(S+12)*5),(60,60,60)); d=ImageDraw.Draw(sh)
    for i,(n,t) in enumerate(thumbs[k:k+120]): X,Y=(i%6)*S,(i//6)*(S+12); sh.paste(Image.open(io.BytesIO(base64.b64decode(t))),(X,Y+12)); d.text((X+2,Y),n[:24],fill=(255,255,0))
    o=io.BytesIO(); sh.save(o,'JPEG',quality=80); t=base64.b64encode(o.getvalue()).decode()
    for q in range(0,len(t),30000): print(f'FILE|all{k//120}.jpg|{t[q:q+30000]}',flush=True)
