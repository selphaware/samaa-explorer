import urllib.request, re, json, time
UA={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}
def get(u):
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=60) as r: return r.status, r.read().decode('utf-8','replace')
        except urllib.error.HTTPError as e: return e.code, ''
        except Exception as e: err=str(e); time.sleep(3)
    return 0, err
for u in ['https://esawebb.org/images/d2d/','https://esawebb.org/images/d2d/?page=2','https://noirlab.edu/public/images/d2d/','https://esawebb.org/robots.txt','https://esawebb.org/images/','https://esawebb.org/images/list/2/','https://noirlab.edu/public/images/archive/category/rubin/','https://noirlab.edu/public/images/archive/search/?adv=&facility=69','https://esawebb.org/copyright/']:
    s,t=get(u); print('==',u,s,len(t)); print(re.sub(r'\s+',' ',t)[:900 if 'd2d' in u or 'robots' in u else 300]); time.sleep(1)
s,t=get('https://esawebb.org/images/weic2617c/'); i=t.find('worldwidetelescope'); print('WWT', re.sub(r'\s+',' ',t[i-200:i+900])); print(re.findall(r'href="([^"]+\.(?:tif|jpg|json|xml))"',t)[:20])
