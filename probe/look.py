import urllib.request, io, time, base64, gzip, sys
from PIL import Image, ImageDraw
UA={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}
SEL="""potm2611a weic2615d weic2615e weic2615a weic2615b potm2605a potm2504a potm2504b weic2620a jades5 weic2505b potm2511a weic2520a weic2520b bullet-cluster weic2601a weic2513a potm2610b potm2610a weic2622c weic2622d weic2622e weic2622f potm2606a potm2607a weic2518a weic2617a weic2617c weic2617d FS-Tau potm2510a potm2601a weic2522b weic2514a weic2514b weic2605c weic2605d potm2505a weic2610c potm2609a potm2608a weic2621d potm2602a potm2604a potm2604b potm2604c weic2611a potm2512a potm2508a potm2508b weic2616a weic2616b weic2519a wolf-rayet-apep potm2603b potm2603c potm2509b potm2509c potm2509d potm2509e potm2509f potm2509g potm2509h potm2509i weic2517b weic2217b weic2603c weic2619a weic2612b weic2612a potm2506a potm2506b weic2410c weic2311a weic2624a weic2205a carinanebula3 weic2212a sombrerogalaxy1 potm2307b potm2309a weic2415a weic2208a potm2207a JADES2 potm2507a potm2310b potm2310a potm2410a potm2410b potm2208a potm2208b weic2420a weic2420b potm2308b potm2308c weic2608a potm2405a potm2405b potm2408b weic2417a weic2423a weic2426b weic2425a potm2612a potm2305b potm2305c weic2403s weic2216b pillarsofcreation_composite weic2301a potm2401b weic2306e weic2306a potm2412b potm2209a weic2306c southernring3 southernring2 weic2207b weic2307a weic2219a weic2211a weic2320b weic2320c potm2404b weic2407a weic2411b weic2315c WR140a weic2501e questionmark1
weic2623a AT2025abao weic2609a weic2604a circinus-galaxy SextansA-PAHs1 SextansA-PAHs2 platypus-galaxies1 weic2621a weic2619f weic2617f weic2607b weic2603a weic2522a weic2523a thin-thick-galaxy-discs weic2512 14Herculis-c sombrerogalaxy2 weic2509a weic2505d weic2504a weic2504b flamenebula1 flamenebula2 CasA_echoes littlereddots potm2501c weic2429b H0pe weic2424a weic2418c JADES7 jades6 weic2413b weic2406a weic2402a CEERS7 weic2401a supernova-encore1 supernova-encore2 weic2327b weic2325a weic2320a sunrisearc2 elgordo2 weic2317b CEERS6 weic2315a protocluster-1 arp220b udf-b m92a au-mic1 pearls1 pearls2 JADES1 southernring6 weic2220c weic2220a WLMa MACS0647a weic2217a VV191b potm2206""".split()
NOIR=['noirlab2619a','noirlab2619h','noirlab2626d']
def get(u):
    for i in range(3):
        try: return urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=60).read()
        except Exception as e: err=e; time.sleep(3)
    print('FAILED',u,err); return None
W,H,N=360,300,30
ids=[(i,f'https://cdn.esawebb.org/archives/images/screen/{i}.jpg') for i in SEL]+[(i,f'https://storage.noirlab.edu/media/archives/images/screen/{i}.jpg') for i in NOIR]
for s in range(0,len(ids),N):
    sheet=Image.new('RGB',(W*6,(H+16)*5),(60,60,60)); d=ImageDraw.Draw(sheet)
    for k,(i,u) in enumerate(ids[s:s+N]):
        b=get(u); time.sleep(.35); x,y=(k%6)*W,(k//6)*(H+16)
        if b: im=Image.open(io.BytesIO(b)).convert('RGB'); im.thumbnail((W-4,H-2)); sheet.paste(im,(x+2,y+16))
        d.text((x+4,y+2),i,fill=(255,255,0))
    o=io.BytesIO(); sheet.save(o,'JPEG',quality=78); t=base64.b64encode(o.getvalue()).decode()
    for k in range(0,len(t),30000): print(f'FILE|look{s//N:02d}.jpg|{t[k:k+30000]}',flush=True)
