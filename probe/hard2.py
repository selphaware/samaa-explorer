import sys,re; sys.argv=['x']
src=open('probe/hard.py').read().split("for n in ('weic2417a'")[0]; exec(src)
import time
def ask(f,*a):
    for k in range(6):
        try: return f(*a)
        except Exception as e: print('  retry',f.__name__,e,flush=True); time.sleep(25)
    return np.empty((0,3))
# Apep: the centre is right; find the turn (and stretch) about it
n='wolf-rayet-apep'; r=ROW[n]; size=C.picture_size(Path(f'large/{n}.jpg')); w=T.published_wcs(r,size); s=w.scale*3600
rad=math.hypot(*size)/2*w.scale*1.15; G=ask(C.gaia,w.ra,w.dec,rad); M2=ask(C.twomass,w.ra,w.dec,rad); print('Apep',len(G),len(M2),flush=True)
P=roundish(Path(f'large/{n}.jpg'),s,C.sources(Path(f'large/{n}.jpg'),s)); print('sources',len(P)); print('strongest',[(round(a),round(b)) for a,b,_ in P[:12]])
xy=np.column_stack([-(P[:,0]-w.x),w.y-P[:,1]])*s
for cn,t in (('2MASS',M2),('Gaia',G)):
    if not len(t): continue
    q=C.plane(t[:,0],t[:,1],w.ra,w.dec); tree=cKDTree(q); best=[]
    for turn in np.arange(0,360,0.5):
        c,sn=math.cos(math.radians(turn)),math.sin(math.radians(turn)); rot=np.column_stack([c*xy[:,0]-sn*xy[:,1],sn*xy[:,0]+c*xy[:,1]])[:90]
        for k in np.arange(.9,1.3,.01):
            for dx in (-1,-.5,0,.5,1):
                for dy in (-1,-.5,0,.5,1):
                    d,_=tree.query(rot*k+[dx,dy],distance_upper_bound=0.45); best.append((int(np.isfinite(d).sum()),turn,round(k,3),dx,dy))
    best.sort(reverse=True); print(cn,'top',best[:4],'rival',next((b for b in best if min(abs(b[1]-best[0][1]),360-abs(b[1]-best[0][1]))>3),None),flush=True)
    b=best[0]; M=np.array([math.cos(math.radians(b[1]))*b[2],math.sin(math.radians(b[1]))*b[2],b[3],b[4]])
    for rr in (.6,.45,.4):
        d,i=tree.query(C.apply(M,xy),distance_upper_bound=rr); ok=np.isfinite(d)
        if ok.sum()>=4: M=C.similarity(xy[ok],q[i[ok]])
    d,i=tree.query(C.apply(M,xy),distance_upper_bound=.4); ok=np.isfinite(d); print('  fit',cn,'turn',math.degrees(math.atan2(M[1],M[0])),'stretch',math.hypot(M[0],M[1]),'shift',M[2:],'pairs',ok.sum(),'rms',float(np.sqrt(np.median(d[ok]**2))) if ok.any() else None,flush=True)
# L1527: list what is known there and where the bright stars of the picture fall
n='weic2219a'; r=ROW[n]; size=C.picture_size(Path(f'large/{n}.jpg')); w=T.published_wcs(r,size)
P=C.sources(Path(f'large/{n}.jpg'),w.scale*3600)[:25]; pos=C.image_plane(w,P[:,:2]); print('L1527 picture',[(round(a),round(b),round(e,1),round(nn,1)) for (a,b,_),(e,nn) in zip(P,pos)])
for cn,f in (('2MASS',C.twomass),('Gaia',C.gaia),('PS1',C.panstarrs)):
    t=ask(f,w.ra,w.dec,.03); 
    if len(t): q=C.plane(t[:,0],t[:,1],w.ra,w.dec); print('L1527',cn,[(round(a,1),round(b,1),round(m,1)) for (a,b),m in zip(q,t[:,2])][:30],flush=True)
u='https://irsa.ipac.caltech.edu/cgi-bin/Gator/nph-query?'+C.urllib.parse.urlencode(dict(catalog='allwise_p3as_psd',spatial='cone',radius=90,radunits='arcsec',objstr=f'{w.ra} {w.dec}',outfmt=1,selcols='ra,dec,w1mpro'))
try:
    t=C.fetch(u,timeout=60); rows=[l.split() for l in t.splitlines() if l and l[0] not in '\\|']; print('ALLWISE',rows[:12])
except Exception as e: print('allwise',e)
# the two without a position
def sources2(path,sm):
    from scipy import ndimage
    a=np.asarray(Image.open(path).convert('L')).astype(np.float32); b=ndimage.gaussian_filter(a,sm)-ndimage.gaussian_filter(a,sm*4); pk=ndimage.maximum_filter(b,int(sm*6)|1); ys,xs=np.nonzero((b==pk)&(b>4)); o=np.argsort(-b[ys,xs]); return np.column_stack([xs[o]+.5,ys[o]+.5,b[ys,xs][o]])
def solve2(n,sm,cat,ra,dec,sc,nimg,ncat,rad,minlen,keep=20000):
    old=C.sources; C.sources=lambda p,s:sources2(p,sm)
    try: 
        global roundish; R0=roundish
        solve(f'{n} smooth {sm}',Path(f'large/{n}.jpg'),cat,ra,dec,sc,nimg=nimg,ncat=ncat,rad=rad,minlen=minlen)
    except Exception as e: print('fail',e)
    finally: C.sources=old
ct={'PS1':ask(C.panstarrs,245.9916,28.4355,.05),'Gaia':ask(C.gaia,245.9916,28.4355,.05)}
for cn,t in ct.items():
    for sm in (2,5):
        if len(t): solve2('potm2206',sm,t,245.9916,28.4355,(.064,.0675),60,150,.8,25)
exec(src.split('def solve(')[1].join(['def solve(','']) .split('def overlay')[0].replace('[:1500]','[:40000]'))
g=ask(C.gaia,260.6996,65.8227,.17)
for sm in (2,4): solve2('pearls2',sm,g,260.6996,65.8227,(.028,.07),70,250,.8,60)
