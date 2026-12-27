import csv,subprocess,time,os,base64
I='weic2403d weic2326a potm2305a weic2315b potm2310a weic2410b potm2405c weic2407b weic2218a'.split(); os.makedirs('large',exist_ok=True)
for r in csv.DictReader(open('tools/webb/images.csv',encoding='utf-8')):
    if r['image'] in I: subprocess.run(['curl','-fsSL','--retry','3','-A','samaa.selpha.com image index (one-off, low rate)','-o',f'large/{r["image"]}.jpg',r['url']],check=True); time.sleep(1)
subprocess.run(['python','-u','tools/webb_check.py','large','n1.json',*I]); subprocess.run(['python','-u','tools/webb_check.py','search','large','n2.json','weic2403d','weic2326a'])
for n in ('n1.json','n2.json'):
    t=base64.b64encode(open(n,'rb').read()).decode(); print(f'FILE|{n}|{t}')
