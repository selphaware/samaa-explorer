"""Finds where a picture with no published position lies: pairs of bright stars against pairs of Gaia stars."""
import sys,math,json,urllib.request,numpy as np
from pathlib import Path
sys.path.insert(0,'tools'); import webb_check as C, rubin_wcs as R
from scipy.spatial import cKDTree
def solve(path,name,ra0,dec0,radius,scales,nimg=60,ncat=250):
    size=C.picture_size(path); src=C.sources(path,scales[0]); src=src[:3000]
    cat=C.gaia(ra0,dec0,radius); print(name,size,'sources',len(src),'Gaia',len(cat),flush=True)
    if len(cat)<8: return
    q=C.plane(cat[:,0],cat[:,1],ra0,dec0); Q=q[:ncat]; P=np.column_stack([src[:,0]-size[0]/2,size[1]/2-src[:,1]])  # x right, y up
    P0=P[:nimg]; tree=cKDTree(q); best=(0,)
    P0m=np.column_stack([-P0[:,0],P0[:,1]])  # east left: now a proper rotation takes it to (east, north)
    Pm=np.column_stack([-P[:,0],P[:,1]])
    dq=Q[None]-Q[:,None]; lq=np.hypot(*np.moveaxis(dq,2,0)); aq=np.arctan2(dq[...,1],dq[...,0])
    hyp=[]
    for i in range(len(P0m)):
        for k in range(i+1,len(P0m)):
            d=P0m[k]-P0m[i]; l=math.hypot(*d)
            if l*scales[0]<25: continue
            a=math.atan2(d[1],d[0]); lo,hi=l*scales[0],l*scales[1]
            for u,v in zip(*np.nonzero((lq>lo)&(lq<hi))): hyp.append((i,k,u,v))
            if len(hyp)>1500000: break
        if len(hyp)>1500000: break
    print(' hypotheses',len(hyp),flush=True)
    H=np.array(hyp); i,k,u,v=H.T; z=P0m[:,0]+1j*P0m[:,1]; w=Q[:,0]+1j*Q[:,1]
    m=(w[v]-w[u])/(z[k]-z[i]); t=w[u]-m*z[i]
    # quick test with the brightest 25 sources
    zt=z[:40]; score=np.zeros(len(H),int)
    for s in range(0,len(H),20000):
        pred=(m[s:s+20000,None]*zt[None]+t[s:s+20000,None]); dist,_=tree.query(np.stack([pred.real,pred.imag],-1).reshape(-1,2),distance_upper_bound=0.6)
        score[s:s+20000]=np.isfinite(dist).reshape(pred.shape).sum(1)
    top=np.argsort(-score)[:200]; zall=Pm[:,0]+1j*Pm[:,1]; res=[]
    for h in top:
        M=np.array([m[h].real,m[h].imag,t[h].real,t[h].imag])
        for r in (0.8,0.5,0.4):
            dist,idx=tree.query(C.apply(M,Pm),distance_upper_bound=r); ok=np.isfinite(dist)
            if ok.sum()<5: break
            M=C.similarity(Pm[ok],q[idx[ok]])
        res.append((int(ok.sum()),float(np.median(dist[ok])) if ok.any() else 9,M))
    res.sort(key=lambda r:-r[0]); print(' best counts',[r[0] for r in res[:3]], 'rival', next((r[0] for r in res if np.hypot(*(r[2][2:]-res[0][2][2:]))>5),0),flush=True)
    n,rms,M=res[0]; scale=math.hypot(M[0],M[1]); turn=math.degrees(math.atan2(M[1],M[0]))
    d=math.radians(dec0); # centre position from plane offset
    w0=R.ImageWcs(ra0,dec0,0,0,1/3600,0); ra,dec=R.pixel_to_sky(w0,-M[2],-M[3])
    print('SOLVED',json.dumps(dict(image=name,size=size,ra=ra,dec=dec,scale_arcsec=scale,north_left=turn,pairs=n,rms=rms)),flush=True)
if __name__=='__main__':
    import subprocess
    def pos(n):
        try:
            t=urllib.request.urlopen(f'https://mastresolver.stsci.edu/Santa-war/query?name={n}&outputFormat=json',timeout=60).read().decode(); print(n,t[:400]); r=json.loads(t)['resolvedCoordinate'][0]; return r['ra'],r['decl']
        except Exception as e: print(n,'resolver',e)
    from concurrent.futures import ThreadPoolExecutor
    P={'m92a':(259.28079,43.13594),'pearls2':(260.6996,65.8227),'potm2206':pos('HD147980')}
    J=[('m92a',0.11,(0.028,0.068)),('pearls2',0.17,(0.028,0.10)),('potm2206',0.12,(0.05,0.09))]
    for n,r,sc in J:
        p=Path(f'large/{n}.jpg')
        if P[n] and p.exists():
            try: solve(p,n,*P[n],r,sc)
            except Exception as e: import traceback; traceback.print_exc()
