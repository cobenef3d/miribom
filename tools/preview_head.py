"""Debug helper: shaded front/side preview of the welded head asset.  usage: python -I tools/preview_head.py out.png"""
import numpy as np, json, sys
from PIL import Image, ImageDraw
b=open('data/head.bin','rb').read();nv,nt=np.frombuffer(b[:8],'<u4')
H=np.frombuffer(b[8:8+6*nv],'<i2').reshape(-1,3)/100;F=np.frombuffer(b[8+6*nv:],'<u2').reshape(-1,3)
d=json.load(open('src/data/facemesh.json'));MV=np.array(d['v']).reshape(-1,3);MF=np.array(d['f']).reshape(-1,3)
oval=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109]
O=MV[oval];D=np.concatenate([O[i]+(np.roll(O,-1,0)[i]-O[i])*np.arange(4)[:,None]/4 for i in range(36)]);H=np.r_[H,D]
im=Image.new('RGB',(1500,800),'white');dr=ImageDraw.Draw(im)
def draw(V,F,ax,ox,col):
    v=V[F];n=np.cross(v[:,1]-v[:,0],v[:,2]-v[:,0]);n/=np.linalg.norm(n,axis=1)[:,None]+1e-9
    L=n[:,2] if ax==0 else -n[:,0]; dep=v.mean(1)[:,2] if ax==0 else -v.mean(1)[:,0]
    return [(dep[i],[((p[0] if ax==0 else p[2])*2+ox,320-p[1]*2) for p in v[i]],tuple(int(c*(.35+.65*max(L[i],0))) for c in col)) for i in range(len(F)) if L[i]>0]
for ax,ox in((0,350),(1,1100)):
    for _,p,c in sorted(draw(H,F,ax,ox,(200,200,210))+draw(MV,MF,ax,ox,(230,180,150)),key=lambda t:t[0]): dr.polygon(p,fill=c)
im.save(sys.argv[1])
