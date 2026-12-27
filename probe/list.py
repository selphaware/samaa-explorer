import urllib.request, re, json, time, gzip, base64
UA={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}
def get(u):
    err=None
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=90) as r: return r.read().decode('utf-8','replace')
        except Exception as e: err=e; time.sleep(4*(i+1))
    print('FAILED',u,err); return ''
def emit(name,obj):
    t=base64.b64encode(gzip.compress(json.dumps(obj,separators=(',',':')).encode(),9)).decode()
    for k in range(0,len(t),30000): print(f'FILE|{name}|{t[k:k+30000]}',flush=True)
def crawl(base,stop=None,most=400):
    out=[]; n=1; count=None
    while n<=most:
        t=get(f'{base}?page={n}' if n>1 else base)
        if not t: break
        d=json.loads(t); count=d.get('Count')
        c=d['Collections']
        for x in c: x.pop('Contact',None); x['Description']=re.sub(r'<[^>]+>',' ',x.get('Description') or '')[:700]
        out+=c
        if not c or not d.get('Next') or (stop and min(x['PublicationDate'] for x in c)<stop): break
        n+=1; time.sleep(1.2)
    print(base,'count',count,'read',len(out),'pages',n,flush=True); return out
w=crawl('https://esawebb.org/images/d2d/'); print(json.dumps(w[0])[:3000]); emit('webb.json',w)
r=crawl('https://noirlab.edu/public/images/d2d/','2025-06-01')
k=[x for x in r if re.search('rubin',json.dumps(x),re.I)]; print('mention Rubin',len(k)); emit('rubin.json',k)
print(json.dumps(next(x for x in k if 'noirlab' in x['ID']))[:2500])
