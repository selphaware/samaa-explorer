import urllib.request,re,html,time,json,base64
I="""weic2305a potm2505a weic2610c weic2423a weic2420a weic2420g arp220a potm2307a weic2622d weic2615d weic2615e weic2615a weic2303a weic2421a weic2621d weic2406d potm2509f potm2509g potm2509i potm2509e potm2509c potm2509d potm2509b potm2509h weic2403b weic2503a potm2301b weic2403q weic2403p weic2403n potm2604c potm2604a weic2403m weic2403o weic2522b potm2401b weic2403d weic2403e potm2408b weic2403f weic2403g weic2403h weic2403i weic2508a weic2403j weic2403k weic2426b weic2403l weic2324a weic2403r weic2403s potm2305c weic2514a weic2514b weic2403t weic2403c potm2410b potm2208a weic2617c weic2617d weic2520a weic2501e weic2403a""".split()
U={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}; out={}
for i in I:
    try:
        t=urllib.request.urlopen(urllib.request.Request(f'https://esawebb.org/images/{i}/',headers=U),timeout=40).read().decode('utf8','replace')
        k=t.find('id="description"') if 'id="description"' in t else t.find('</h1>'); b=t[k:]; e=b.find('Credit:'); x=re.sub(r'\s+',' ',html.unescape(re.sub(r'<[^>]+>',' ',re.sub(r'(?s)<(script|style).*?</\1>',' ',b[:e if e>0 else 9000])))); out[i]=x
    except Exception as e: print('no',i,str(e)[:80])
    time.sleep(.8)
t=base64.b64encode(json.dumps(out).encode()).decode(); print('GOT',len(out),sum(map(len,out.values())))
for q in range(0,len(t),30000): print(f'FILE|full.json|{t[q:q+30000]}',flush=True)
