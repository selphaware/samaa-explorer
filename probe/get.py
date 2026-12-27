import csv,subprocess,time,os
os.makedirs('large',exist_ok=True)
L=[(r['image'],r['url']) for r in csv.DictReader(open('tools/webb/images.csv',encoding='utf-8'))]+[(i,f'https://cdn.esawebb.org/archives/images/large/{i}.jpg') for i in 'm92a pearls2 potm2206 VV191a VV191b'.split()]
for i,u in L:
    p=f'large/{i}.jpg'
    if not os.path.exists(p):
        subprocess.run(['curl','-fsSL','--retry','3','--retry-delay','8','-A','samaa.selpha.com image index (one-off, low rate)','-o',p,u],check=False); time.sleep(1)
print('have',len(os.listdir('large')),sum(os.path.getsize('large/'+f) for f in os.listdir('large'))/1e6,'MB',flush=True)
