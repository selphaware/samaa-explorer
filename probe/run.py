import csv,subprocess,time,os
os.makedirs('large',exist_ok=True)
for r in csv.DictReader(open('tools/webb/images.csv',encoding='utf-8')):
    p=f'large/{r["image"]}.jpg'
    if not os.path.exists(p):
        subprocess.run(['curl','-fsSL','--retry','3','--retry-delay','8','-A','samaa.selpha.com image index (one-off, low rate)','-o',p,r['url']],check=False); time.sleep(1)
print('downloaded',len(os.listdir('large')),sum(os.path.getsize('large/'+f) for f in os.listdir('large'))/1e6,'MB',flush=True)
subprocess.run(['python','-u','tools/webb_check.py','large','check.json'])
