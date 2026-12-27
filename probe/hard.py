import sys,math,json,io,base64,csv,numpy as np
from pathlib import Path
sys.path.insert(0,'tools'); import webb_check as C, webb_tiles as T, rubin_wcs as R
from scipy.spatial import cKDTree
from PIL import Image,ImageDraw
Image.MAX_IMAGE_PIXELS=None
ROW={r['image']:r for r in C.rows()}
def roundish(path,scale,src):
    """drops sources on straight lines (frames drawn on the picture)"""
    im=Image.open(path).convert('L'); W,H=im.size; k=max(1,W//3000); a=np.asarray(im.resize((W//k,H//k))).astype(float); gy,gx=np.gradient(a); keep=[]
    for i,(x,y,s) in enumerate(src):
        X,Y=int(x/k),int(y/k); b=slice(max(0,Y-9),Y+10),slice(max(0,X-9),X+10); xx,yy,xy=(gx[b]**2).sum(),(gy[b]**2).sum(),(gx[b]*gy[b]).sum(); coh=math.hypot(xx-yy,2*xy)/(xx+yy+1e-9)
        if coh<0.75: keep.append(i)
    return src[keep]
def solve(name,path,cat,ra0,dec0,scales,nimg=45,ncat=120,rad=0.7,minlen=20):
    size=C.picture_size(path); src=roundish(path,scales[0],C.sources(path,scales[0])[:1500])
    q=C.plane(cat[:,0],cat[:,1],ra0,dec0); Q=q[:ncat]; Pm=np.column_stack([-(src[:,0]-size[0]/2),size[1]/2-src[:,1]]); P0=Pm[:nimg]; tree=cKDTree(q)
    dq=Q[None]-Q[:,None]; lq=np.hypot(dq[...,0],dq[...,1]); hyp=[]
    for i in range(len(P0)):
        for k in range(i+1,len(P0)):
            l=math.hypot(*(P0[k]-P0[i]))
            if l*scales[0]<minlen: continue
            u,v=np.nonzero((lq>l*scales[0])&(lq<l*scales[1])); hyp.append(np.column_stack([np.full(len(u),i),np.full(len(u),k),u,v]))
    H=np.concatenate(hyp); 
    if len(H)>4000000: H=H[np.random.default_rng(0).choice(len(H),4000000,False)]
    i,k,u,v=H.T; z=P0[:,0]+1j*P0[:,1]; w=Q[:,0]+1j*Q[:,1]; m=(w[v]-w[u])/(z[k]-z[i]); t=w[u]-m*z[i]; sc=np.zeros(len(H),int)
    for s in range(0,len(H),50000):
        p=(m[s:s+50000,None]*z[None]+t[s:s+50000,None]); d,_=tree.query(np.stack([p.real,p.imag],-1).reshape(-1,2),distance_upper_bound=rad,workers=-1); sc[s:s+50000]=np.isfinite(d).reshape(p.shape).sum(1)
    res=[]
    for h in np.argsort(-sc)[:400]:
        M=np.array([m[h].real,m[h].imag,t[h].real,t[h].imag])
        for r in (1.0,0.7,0.5):
            d,idx=tree.query(C.apply(M,Pm[:400]),distance_upper_bound=r); ok=np.isfinite(d)
            if ok.sum()<4: break
            M=C.similarity(Pm[:400][ok],q[idx[ok]])
        res.append((int(ok.sum()),float(np.sqrt(np.mean(d[ok]**2))) if ok.any() else 9,M,int(sc[h])))
    res.sort(key=lambda r:(-r[0],r[1])); b=res[0]; M=b[2]
    rival=next((r[:2] for r in res if np.hypot(*(r[2][2:]-M[2:]))>3 or abs(math.hypot(*r[2][:2])/math.hypot(*M[:2])-1)>.02),None)
    ra,dec=R.pixel_to_sky(R.ImageWcs(ra0,dec0,0,0,1/3600,0),-M[2],-M[3])
    out=dict(image=name,size=size,hyp=len(H),sources=len(src),cat=len(cat),ra=ra,dec=dec,scale=math.hypot(M[0],M[1]),north_left=math.degrees(math.atan2(M[1],M[0])),pairs=b[0],rms=round(b[1],3),first=b[3],rival=rival); print('SOLVED',json.dumps(out,default=float),flush=True); return out
def overlay(name,w,cat,label,size=820):
    im=Image.open(f'large/{name}.jpg').convert('RGB'); W,H=im.size; f=size/max(W,H); im=im.resize((int(W*f),int(H*f))); o=im.copy(); d=ImageDraw.Draw(o); n=0
    for a in cat[:260]:
        try: x,y=R.sky_to_pixel(w,a[0],a[1])
        except ValueError: continue
        if 0<x<W and 0<y<H: n+=1; r=max(3,16-n*0.12); d.ellipse((x*f-r,y*f-r,x*f+r,y*f+r),outline=(0,255,0) if n<=25 else (255,255,0))
    s=Image.new('RGB',(im.width*2+6,im.height+16)); s.paste(im,(0,16)); s.paste(o,(im.width+6,16)); ImageDraw.Draw(s).text((4,2),label,fill=(255,255,255)); b=io.BytesIO(); s.save(b,'JPEG',quality=82); t=base64.b64encode(b.getvalue()).decode()
    for q in range(0,len(t),30000): print(f'FILE|{name}.jpg|{t[q:q+30000]}',flush=True)
def cats(ra,dec,r):
    o={}
    for n,f in (('2MASS',C.twomass),('Gaia',C.gaia),('PS1',C.panstarrs)):
        try:
            t=f(ra,dec,r)
            if len(t): o[n]=t
        except Exception as e: print(n,e)
    print({n:len(t) for n,t in o.items()},flush=True); return o
for n in ('weic2417a','WR140a','weic2501e','wolf-rayet-apep','weic2517b','weic2219a','weic2411b','weic2315c','potm2603c'):
    try:
        r=ROW[n]; size=C.picture_size(Path(f'large/{n}.jpg'))
        try: w=T.published_wcs(r,size)
        except SystemExit as e:
            print(e); w=R.ImageWcs(ra=float(r['ra']),dec=float(r['dec']),x=size[0]/2,y=size[1]/2,scale=float(r['scale_arcsec'])/3600,north_left=float(r['north_left']))
        s=w.scale*3600; print('##',n,size,s,w,flush=True); ct=cats(w.ra,w.dec,math.hypot(*size)/2*w.scale+20/3600)
        for c,t in ct.items():
            try: solve(f'{n} {c}',Path(f'large/{n}.jpg'),t,w.ra,w.dec,(s*.85,s*1.15),minlen=8)
            except Exception as e: print('  ',c,'failed',e)
        best=ct.get('2MASS',ct.get('Gaia',ct.get('PS1')))
        if best is not None: overlay(n,w,best,f'{n}: published position; {"2MASS" if "2MASS" in ct else list(ct)}')
    except Exception as e: import traceback; traceback.print_exc()
for n,ra,dec,rad,sc in (('potm2206',245.9916,28.43,0.05,(0.063,0.069)),('pearls2',260.6996,65.8227,0.17,(0.028,0.09))):
    ct=cats(ra,dec,rad)
    for c in ('PS1','Gaia'):
        if c in ct:
            t=ct[c]; solve(f'{n} {c}',Path(f'large/{n}.jpg'),t,ra,dec,sc,nimg=60,ncat=200,rad=0.8,minlen=40)
