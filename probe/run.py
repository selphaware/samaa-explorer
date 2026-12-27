import csv,subprocess,sys,json
from pathlib import Path
sys.path.insert(0,'tools')
import webb_check as C
# VV 191: the two pictures where CDS put them
import math
def put(name,corners,size):
    tl,tr,br,bl=corners; from numpy import array
    ra0=sum(c[0] for c in corners)/4; dec0=sum(c[1] for c in corners)/4
    P=C.plane(array([c[0] for c in corners]),array([c[1] for c in corners]),ra0,dec0)
    best=None
    for s in range(4):
        for flip in (1,-1):
            q=[P[(s+flip*k)%4] for k in range(4)]
            d=q[1]-q[0]; w=math.hypot(*d); h=math.hypot(*(q[2]-q[1])); e=abs(w/size[0]-h/size[1])
            up=q[0]-q[3]; # up vector; picture not mirrored: right × up has east left => cross
            cross=d[0]*up[1]-d[1]*up[0]
            if cross<0 and (best is None or e<best[0]): best=(e,w/size[0],math.degrees(math.atan2(up[0],up[1])))
    return dict(image=name,ra=ra0,dec=dec0,x=size[0]/2,y=size[1]/2,width=size[0],height=size[1],scale_arcsec=best[1],north_left=-best[2] if False else best[2])
V={'VV191a':([(207.080235,25.673689),(207.088039,25.687493),(207.103174,25.680542),(207.095369,25.666739)],(1858,1836)),
   'VV191b':([(207.071147,25.621450),(207.079758,25.636686),(207.094860,25.629747),(207.086247,25.614511)],(2050,1832))}
for n,(c,s) in V.items():
    for turn in (0,90,180,270):
        r=put(n,c,s); r['north_left']+=turn
        try: x=C.check(r,Path(f'large/{n}.jpg')); print('VV',turn,json.dumps({k:(v.get('score'),v.get('pairs'),v.get('fit')) for k,v in x['catalogues'].items()}),flush=True)
        except Exception as e: print('VV',n,e)
subprocess.run(['python','-u','probe/solve.py'])
done='weic2621d potm2508a wolf-rayet-apep potm2603b potm2603c weic2517b potm2509b potm2509c potm2509d potm2509e potm2509f potm2509g potm2509h potm2509i weic2519a weic2612a'.split()
ids=[r['image'] for r in C.rows()]; k=ids.index('carinanebula3'); order=done+ids[k+1:]+[i for i in ids[:k+1] if i not in done]
for i in range(0,len(order),1): subprocess.run(['python','-u','tools/webb_check.py','large',f'c.json',order[i]])
