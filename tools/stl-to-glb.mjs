// Usage: node stl-to-glb.mjs in.stl out.glb [targetTris]
// Z-up STL (front = -Y) -> Y-up GLB (front = +Z), welded, simplified, painted with vertex colours (steel armour + crimson cape).
import fs from 'fs';
import {Document,NodeIO} from '@gltf-transform/core';
import {weld,simplify,dedup} from '@gltf-transform/functions';
import {MeshoptSimplifier} from 'meshoptimizer';
const [,,inp,outp,tt]=process.argv;const target=+(tt||14000);
const d=fs.readFileSync(inp);const n=d.readUInt32LE(80);const pos=new Float32Array(n*9);
for(let i=0;i<n;i++){const o=84+i*50+12;for(let k=0;k<9;k++){pos[i*9+k]=d.readFloatLE(o+k*4)}}
// rotate: (x,y,z)->(x,z,-y)
let minx=1e9,maxx=-1e9,minz=1e9,maxz=-1e9,miny=1e9,maxy=-1e9;
const P=new Float32Array(n*9);for(let i=0;i<n*3;i++){const x=pos[i*3],y=pos[i*3+1],z=pos[i*3+2];P[i*3]=x;P[i*3+1]=z;P[i*3+2]=-y;
 minx=Math.min(minx,x);maxx=Math.max(maxx,x);miny=Math.min(miny,z);maxy=Math.max(maxy,z);minz=Math.min(minz,-y);maxz=Math.max(maxz,-y)}
const cx=(minx+maxx)/2,cz=(minz+maxz)/2;for(let i=0;i<n*3;i++){P[i*3]-=cx;P[i*3+1]-=miny;P[i*3+2]-=cz}
const H=maxy-miny;
const col=new Float32Array(n*9);
const steel=[.30,.33,.40],dark=[.16,.17,.22],cape=[.50,.07,.12],gold=[.80,.60,.18];
for(let i=0;i<n*3;i++){const x=P[i*3],y=P[i*3+1]/H,z=P[i*3+2];let c=steel;
 if(z<-.12&&y>.22&&y<.78)c=cape;            // cape on the back
 else if(y<.07)c=dark;                        // boots
 else if(y>.86&&Math.abs(x)>.18)c=gold;      // horns
 col.set(c,i*3)}
const doc=new Document();const buf=doc.createBuffer();
const mat=doc.createMaterial('armor').setBaseColorFactor([1,1,1,1]).setMetallicFactor(.35).setRoughnessFactor(.55);
const prim=doc.createPrimitive().setMaterial(mat)
 .setAttribute('POSITION',doc.createAccessor().setType('VEC3').setArray(P).setBuffer(buf))
 .setAttribute('COLOR_0',doc.createAccessor().setType('VEC3').setArray(col).setBuffer(buf));
const mesh=doc.createMesh('guardian').addPrimitive(prim);const node=doc.createNode('guardian').setMesh(mesh);
doc.createScene().addChild(node);
await MeshoptSimplifier.ready;
await doc.transform(weld({tolerance:1e-5}));
await doc.transform(simplify({simplifier:MeshoptSimplifier,ratio:Math.min(1,target/n),error:.004,lockBorder:false}));
await new NodeIO().write(outp,doc);
const p=doc.getRoot().listMeshes()[0].listPrimitives()[0];console.log('tris',p.getIndices().getCount()/3,'H',H.toFixed(3),'bytes',fs.statSync(outp).size);
