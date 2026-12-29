import urllib.request,io,time,base64
from PIL import Image,ImageDraw
I="""weic2305a potm2505a weic2610c wolf-rayet-apep weic2423a weic2423b weic2420a weic2420g weic2420b arp220a potm2608a potm2307a potm2309a potm2307b bullet-cluster weic2517b potm2611a weic2211a weic2211b weic2330a weic2624a weic2311a weic2622c weic2622d weic2513a weic2615d weic2615e weic2615a weic2303a weic2612b weic2612a potm2506a potm2506b weic2410c weic2410b weic2205a carinanebula3 weic2205b weic2603c weic2413a potm2504a weic2326a weic2417a weic2422a potm2503a elgordo1 weic2421a weic2605c weic2605d CEERS1 weic2409a weic2325c EIGER1 aspire3 weic2621d FS-Tau m92a weic2406d udf-a potm2507a JADES2 jades5 potm2509f potm2509g potm2509i potm2509e potm2509c potm2509d potm2509b potm2509h weic2601a weic2322b potm2311a potm2501a weic2319a weic2506a weic2411a weic2411b potm2403b potm2210a weic2331a weic2619a weic2403b potm2209a potm2211b potm2508a weic2219a L1527-1 weic2503a potm2301b LeoP weic2616a weic2616b weic2403q potm2407a weic2403p weic2403n potm2604b potm2604c potm2604a weic2403m weic2403o supernova-encore3 weic2327a questionmark2 potm2609a potm2606a potm2601a weic2522b weic2429a potm2610b potm2401a potm2401b weic2403d weic2403e potm2408a potm2408b weic2403f weic2306e weic2403g weic2403h weic2306a weic2403i weic2508a potm2402a weic2403j weic2403k potm2411a weic2426a weic2426b potm2502a potm2412a potm2412b weic2403l potm2306a weic2301a weic2324a potm2405a potm2405b potm2405c potm2511a weic2403r potm2305a weic2403s potm2305b potm2305c potm2602a weic2408a weic2425a potm2612a weic2407a weic2407b weic2514a weic2514b potm2404b weic2620a potm2212a weic2403t weic2306c potm2603b weic2315b weic2315c weic2403c potm2410a potm2410b potm2208a potm2208b weic2216b pillarsofcreation_composite weic2218a weic2518a potm2510a weic2316a weic2320b weic2320c potm2406a potm2302a weic2617a weic2617c weic2617d weic2520a weic2520b weic2328a potm2303a potm2312a weic2415a weic2209a SN1987a-1 weic2427a sombrerogalaxy1 potm2310a potm2310b weic2207b southernring3 southernring2 weic2207c weic2428a weic2418d weic2519a weic2208a weic2208b weic2212a weic2212b potm2603c weic2611a potm2607a VV191a potm2409b potm2512a potm2308a weic2608a potm2308b potm2308c sunrisearc1 WLMb weic2307a weic2307c weic2501d weic2501e WR140a potm2605a noirlab2521a noirlab2521b noirlab2616a noirlab2618a noirlab2619a noirlab2625a noirlab2626d""".split(); U={'User-Agent':'samaa.selpha.com image index (one-off, low rate)'}; W,H=300,250; n=0
def get(i):
    if i.startswith('noirlab'): L=[f'https://noirlab.edu/public/media/archives/images/screen/{i}.jpg']
    else: L=[f'https://cdn.esawebb.org/archives/images/thumb300y/{i}.jpg',f'https://cdn.esawebb.org/archives/images/screen/{i}.jpg']
    for u in L:
        try: return Image.open(io.BytesIO(urllib.request.urlopen(urllib.request.Request(u,headers=U),timeout=40).read())).convert('RGB')
        except Exception as e: err=str(e)[:60]
    print('no',i,err); return None
for s in range(0,len(I),25):
    S=Image.new('RGB',(5*W,5*H),(40,40,60)); d=ImageDraw.Draw(S)
    for k,i in enumerate(I[s:s+25]):
        x,y=(k%5)*W,(k//5)*H; im=get(i); time.sleep(.35)
        if im: im.thumbnail((W-6,H-20)); S.paste(im,(x+3,y+15)); n+=1
        d.text((x+3,y+2),i,fill=(255,255,0))
    b=io.BytesIO(); S.save(b,'JPEG',quality=80); t=base64.b64encode(b.getvalue()).decode()
    for q in range(0,len(t),30000): print(f'FILE|sheet{s//25}.jpg|{t[q:q+30000]}',flush=True)
print('GOT',n)
