import sys,os,shutil,threading,io,base64
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0,'tools'); import webb_tiles as T
from PIL import Image
out=Path('/tmp/webb'); out.mkdir(exist_ok=True); W='weic2617a weic2617c weic2617d weic2520a weic2612b weic2612a potm2611a weic2622c potm2607a weic2619a m92a potm2509b'.split()
for r in T.rows():
    if r['image'] in W: print(r['image'],T.cut(r,Path(f'large/{r["image"]}.jpg'),out),flush=True)
root=Path('/tmp/site'); shutil.copytree('app',root); (root/'tiles/webb').mkdir(parents=True)
for r in W: os.symlink(out/f'{r}_files',root/'tiles/webb'/r)
CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' https://alasky.cds.unistra.fr https://alaskybis.cds.unistra.fr https://simbad.cds.unistra.fr; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
class H(SimpleHTTPRequestHandler):
    extensions_map={**SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript'}
    def log_message(self,*a): pass
    def end_headers(self): self.send_header('Content-Security-Policy',CSP); super().end_headers()
srv=ThreadingHTTPServer(('127.0.0.1',8765),partial(H,directory=str(root))); threading.Thread(target=srv.serve_forever,daemon=True).start()
from playwright.sync_api import sync_playwright
def send(p,n,**k):
    b=p.screenshot(type='jpeg',quality=72,**k); t=base64.b64encode(b).decode()
    for q in range(0,len(t),30000): print(f'FILE|{n}.jpg|{t[q:q+30000]}',flush=True)
def ready(p): p.wait_for_function("()=>!document.querySelector('#sky-image').hidden&&!document.querySelector('#explore').disabled",timeout=90000); p.wait_for_timeout(900)
def cap(p): print('   ',p.inner_text('#image-caption').replace('\n',' | ')[:420]); print('    alert:',p.inner_text('#image-error')[:200],flush=True)
with sync_playwright() as pw:
    b=pw.chromium.launch(); ctx=b.new_context(viewport={'width':1600,'height':1000},locale='en-GB'); p=ctx.new_page(); errs=[]; p.on('console',lambda m:errs.append(m.text) if m.type=='error' else None); p.on('pageerror',lambda e:errs.append(str(e)))
    p.goto('http://localhost:8765/index.html'); p.wait_for_function("()=>document.querySelectorAll('#preset option').length>250&&!document.querySelector('#webb').disabled")
    for pre in ('sgr-a-star','sagittarius-a','sgr-a'):
        if p.locator(f'#preset option[value="{pre}"]').count(): break
    else: pre=p.evaluate("[...document.querySelectorAll('#preset option')].find(o=>/Sagittarius A/.test(o.textContent)).value")
    p.select_option('#preset',pre); print('hint',p.inner_text('#webb-hint')); p.click('#explore'); ready(p); cap(p); send(p,'e_sgra',full_page=False)
    p.select_option('#picture-select','weic2617c'); p.wait_for_timeout(300); ready(p); cap(p); p.locator('#image-panel').screenshot(path='/tmp/x.png'); 
    p.click('#layout-tabs'); p.wait_for_timeout(6000); ready(p); cap(p); send(p,'e_sgra_tabs')
    p.click('#layout-side'); p.wait_for_timeout(3000)
    for pid in ('ic-348-wide','cigar-galaxy-m82','lens-cosj100024-021749','carina-nebula-heart'):
        p.select_option('#webb',pid); p.click('#explore'); p.wait_for_timeout(300); ready(p); print(pid); cap(p); send(p,'e_'+pid[:12])
    print('errors',errs[:6]); ctx.close()
    ctx=b.new_context(viewport={'width':390,'height':844},device_scale_factor=2,is_mobile=True,has_touch=True,locale='en-GB'); p=ctx.new_page(); p.goto('http://localhost:8765/index.html#ra=266.41685&dec=-29.00777&fov=0.05&hips=CDS%2FP%2F2MASS%2Fcolor'); p.wait_for_timeout(1500); ready(p); p.locator('#image-panel').scroll_into_view_if_needed(); p.evaluate("document.querySelector('.view-switch').scrollIntoView()"); p.wait_for_timeout(400); send(p,'e_phone'); b.close()
