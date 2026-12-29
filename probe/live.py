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
EH=json.load(open('app/data/sky/eht.json'))['images']; out=[]
def ship(b,n):
    t=base64.b64encode(b).decode()
    for i in range(0,len(t),30000): print(f'FILE|{n}|{t[i:i+30000]}',flush=True)
with sync_playwright() as pw:
    b=pw.chromium.launch()
    for name,vp in (('wide',{'width':1600,'height':950}),('phone',{'width':390,'height':844})):
        c=b.new_context(viewport=vp,locale='en-GB',device_scale_factor=2 if name=='phone' else 1); p=c.new_page(); errs=[]; p.on('pageerror',lambda e:errs.append(str(e)[:200])); wrong=[]; n=0
        def go(ra,dec,fov,q=''): 
            p.goto('about:blank'); p.goto(f'{S}#ra={ra}&dec={dec}&fov={fov}&hips=CDS%2FP%2FDSS2%2Fcolor{q}'); p.wait_for_function("()=>{const i=document.querySelector('#sky-image');return i&&!i.hidden&&i.naturalWidth}",timeout=60000); p.wait_for_timeout(300)
        for im in EH:
            go(im['ra'],im['dec'],im['fov'])
            for q in im['pictures']:
                if len(im['pictures'])>1: p.select_option('#picture-select',q['image']); p.wait_for_function("f=>{const i=document.querySelector('#sky-image');return !i.hidden&&i.naturalWidth&&i.getAttribute('src')===f}",arg=q['file'],timeout=30000); p.wait_for_timeout(120)
                cap=p.inner_text('#image-caption'); w=p.evaluate("()=>[document.querySelector('#sky-image').getAttribute('src'),document.querySelector('#sky-image').naturalWidth]"); n+=1
                if w!=[q['file'],q['width']] or q['note'] not in cap or (q['kind']=='simulated')!=('not a photograph' in cap): wrong.append((q['image'],w))
        print('LIVE',name,n,'pictures, wrong:',wrong)
        go(187.70593077,12.39112325,0.5,'&preset=m87'); print('LIVE',name,'M87 |',p.inner_text('#image-caption').replace('\n',' | ')[:260]); 
        if name=='phone': p.evaluate("()=>document.querySelector('.image-tools').scrollIntoView()"); p.wait_for_timeout(300)
        ship(p.screenshot(type='jpeg',quality=82),f'live_{name}.jpg')
        go(266.41681662,-29.00782497,0.5,'&preset=sgr-a-star'); print('LIVE',name,'Sgr A* first:',p.evaluate("()=>document.querySelector('#image-panel').dataset.source"),'| EHT button',p.is_visible('#source-eht'),'|',p.inner_text('#webb-hint'))
        go(10.68470833,41.26875,1.5,'&preset=m31'); print('LIVE',name,'M31:',p.evaluate("()=>document.querySelector('#image-panel').dataset.source"),'| EHT button',p.is_visible('#source-eht'),'| table:',p.inner_text('#table-error')[:60] if p.query_selector('#table-error') else ''); print('LIVE',name,'page errors',errs); c.close()
    b.close()
