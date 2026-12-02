import {NodeIO} from '@gltf-transform/core';
import fs from 'fs';
const io=new NodeIO();
const d=await io.read('/mnt/user-data/uploads/backrooms_v2_level_0_made_by_me_in_blender.glb');
const root=d.getRoot();
const X0=-280,Z0=-280,SPAN=592,F=0.25,WF=Math.ceil(SPAN/F);
const fine=new Uint8Array(WF*WF);
function fillTri(a,b,c){
  const minx=Math.min(a[0],b[0],c[0]),maxx=Math.max(a[0],b[0],c[0]),minz=Math.min(a[1],b[1],c[1]),maxz=Math.max(a[1],b[1],c[1]);
  const i0=Math.max(0,Math.floor((minx-X0)/F)),i1=Math.min(WF-1,Math.floor((maxx-X0)/F));
  const j0=Math.max(0,Math.floor((minz-Z0)/F)),j1=Math.min(WF-1,Math.floor((maxz-Z0)/F));
  const den=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);if(Math.abs(den)<1e-9)return;
  for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++){
    const px=X0+(i+.5)*F,pz=Z0+(j+.5)*F;
    const l1=((b[1]-c[1])*(px-c[0])+(c[0]-b[0])*(pz-c[1]))/den;
    const l2=((c[1]-a[1])*(px-c[0])+(a[0]-c[0])*(pz-c[1]))/den;
    const l3=1-l1-l2;if(l1>=-.03&&l2>=-.03&&l3>=-.03)fine[j*WF+i]=1}}
for(const n of root.listNodes()){const mesh=n.getMesh();if(!mesh)continue;const m=n.getWorldMatrix();
 for(const p of mesh.listPrimitives()){if(p.getMaterial()?.getName()!=='wallpaper_yellow')continue;
  const pos=p.getAttribute('POSITION'),idx=p.getIndices(),cnt=idx?idx.getCount():pos.getCount(),v=[0,0,0];
  const get=k=>{pos.getElement(idx?idx.getScalar(k):k,v);return [m[0]*v[0]+m[4]*v[1]+m[8]*v[2]+m[12],m[1]*v[0]+m[5]*v[1]+m[9]*v[2]+m[13],m[2]*v[0]+m[6]*v[1]+m[10]*v[2]+m[14]]};
  for(let k=0;k<cnt;k+=3){const A=get(k),B=get(k+1),C=get(k+2);
   if(Math.abs(A[1]-10)<.1&&Math.abs(B[1]-10)<.1&&Math.abs(C[1]-10)<.1)fillTri([A[0],A[2]],[B[0],B[2]],[C[0],C[2]])}}}
// downsample 2x2 OR -> 0.5 cells over the wall extent
const CELL=0.5,W=Math.ceil(SPAN/CELL),gx0=X0,gz0=Z0;
const blk=new Uint8Array(W*W);
for(let j=0;j<W;j++)for(let i=0;i<W;i++){let b=0;for(let dj=0;dj<2;dj++)for(let di=0;di<2;di++){const fi=i*2+di,fj=j*2+dj;if(fi<WF&&fj<WF&&fine[fj*WF+fi])b=1}blk[j*W+i]=b}
// outer boundary: find extent of walls then block outside it
let mnx=W,mxx=0,mnz=W,mxz=0;for(let j=0;j<W;j++)for(let i=0;i<W;i++)if(blk[j*W+i]){mnx=Math.min(mnx,i);mxx=Math.max(mxx,i);mnz=Math.min(mnz,j);mxz=Math.max(mxz,j)}
for(let j=0;j<W;j++)for(let i=0;i<W;i++)if(i<=mnx+1||i>=mxx-1||j<=mnz+1||j>=mxz-1)blk[j*W+i]=1;
// clearance (chebyshev) via BFS distance transform to pick spawn near centre
const dist=new Int16Array(W*W).fill(-1);const q=[];for(let k=0;k<W*W;k++)if(blk[k]){dist[k]=0;q.push(k)}
for(let h=0;h<q.length;h++){const k=q[h],i=k%W,j=(k/W)|0;for(const [di,dj] of [[1,0],[-1,0],[0,1],[0,-1]]){const ni=i+di,nj=j+dj;if(ni<0||nj<0||ni>=W||nj>=W)continue;const nk=nj*W+ni;if(dist[nk]<0){dist[nk]=dist[k]+1;q.push(nk)}}}
let best=-1,bs=1e9;for(let j=0;j<W;j++)for(let i=0;i<W;i++){const k=j*W+i;if(dist[k]>=6){const x=gx0+(i+.5)*CELL,z=gz0+(j+.5)*CELL;const s=Math.hypot(x-0,z-0);if(s<bs){bs=s;best=k}}}
const si=best%W,sj=(best/W)|0;const spawn=[+(gx0+(si+.5)*CELL).toFixed(2),+(gz0+(sj+.5)*CELL).toFixed(2)];
console.log('W',W,'extent',gx0+mnx*CELL,gx0+mxx*CELL,gz0+mnz*CELL,gz0+mxz*CELL,'spawn',spawn,'clear',dist[best]);
// bit-pack
const bytes=new Uint8Array(Math.ceil(W*W/8));for(let k=0;k<W*W;k++)if(blk[k])bytes[k>>3]|=1<<(k&7);
fs.writeFileSync('bk-nav.json',JSON.stringify({w:W,h:W,cell:CELL,x0:gx0,z0:gz0,spawn,bits:Buffer.from(bytes).toString('base64')}));
// also a few candidate far "open" spots for portal placement: nearest clear (>=5) cells to spawn at ~12-20 units
console.log(fs.statSync('bk-nav.json').size);
