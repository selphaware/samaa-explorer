import urllib.request,json,os,io,base64
from pathlib import Path
from PIL import Image
S='https://samaa.selpha.com/'; UA={'User-Agent':'samaa.selpha.com publish check'}
same=[];bad=[]
for p in sorted(Path('app').rglob('*')):
    if not p.is_file(): continue
    k=p.relative_to('app').as_posix()
    if k in('data/sky/craft.json','data/sky/satellites.json','404.html'): continue
    try: r=urllib.request.urlopen(urllib.request.Request(S+k,headers=UA),timeout=60); (same if r.read()==p.read_bytes() else bad).append(k)
    except Exception as e: bad.append((k,str(e)))
print('FILES same',len(same),'different',bad)
from playwright.sync_api import sync_playwright
W=json.load(open('app/data/sky/jwst.json'))['images']; R=json.load(open('app/data/sky/rubin.json'))['images']
def ship(b,n):
    t=base64.b64encode(b).decode()
    for i in range(0,len(t),30000): print(f'FILE|{n}|{t[i:i+30000]}',flush=True)
def odd(im): return any(q['image'] in ('weic2421a','CEERS1','weic2617a','weic2420a') for q in im['pictures'])
with sync_playwright() as pw:
    b=pw.chromium.launch()
    for name,vp,step in (('wide',{'width':1600,'height':950},9),('phone',{'width':390,'height':844},25)):
        c=b.new_context(viewport=vp,locale='en-GB',device_scale_factor=2 if name=='phone' else 1); p=c.new_page(); errs=[]; p.on('pageerror',lambda e:errs.append(str(e)[:200])); wrong=[]; n=0
        up="()=>{const i=document.querySelector('#sky-image');return i&&!i.hidden&&i.naturalWidth&&!document.querySelector('#image-panel').hasAttribute('aria-busy')}"
        for kind,L in (('webb',[im for k,im in enumerate(W) if k%step==0 or odd(im)]),('rubin',R if name=='wide' else R[:2])):
            for im in L:
                p.goto('about:blank'); p.goto(f"{S}#ra={im['ra']}&dec={im['dec']}&fov={im['fov']}&hips=CDS%2FP%2FDSS2%2Fcolor")
                try: p.wait_for_function(up,timeout=90000)
                except Exception: wrong.append((im['id'],'did not load',p.inner_text('#image-error')[:90])); continue
                p.wait_for_timeout(300)
                if p.is_visible(f'#source-{kind}'): p.click(f'#source-{kind}'); p.wait_for_timeout(300); p.wait_for_function(up,timeout=60000)
                for q in im['pictures']:
                    if p.is_visible('#picture-choice'): p.select_option('#picture-select',q['image']); 
                    try: p.wait_for_function("i=>document.querySelector('#image-caption .caption-credit')?.innerText.includes(i)",arg=q['image'],timeout=60000); p.wait_for_function(up,timeout=60000)
                    except Exception: wrong.append((q['image'],'not shown',p.inner_text('#image-error')[:90])); continue
                    n+=1; cap=p.inner_text('#image-caption')
                    if q['note'] not in cap or q.get('drawnOn','') not in cap or (q['image']=='weic2421a')!=('Drawn on by' in cap): wrong.append((q['image'],cap[:80]))
                    if q['image']=='weic2421a':
                        p.locator('#image-caption' if name=='phone' else '#sky-image').scroll_into_view_if_needed(); p.wait_for_timeout(300); p.screenshot(path='x.jpg',type='jpeg',quality=82); ship(open('x.jpg','rb').read(),f'live_{name}.jpg')
        print('LIVE',name,n,'pictures, wrong:',wrong,'page errors',errs); c.close()
    b.close()
