import {NodeIO} from '@gltf-transform/core';
import fs from 'fs';
const d=await new NodeIO().read('map.glb');let out=[];
for(const n of d.getRoot().listNodes()){const m=n.getMesh();if(!m)continue;
 for(const p of m.listPrimitives()){const pos=p.getAttribute('POSITION').getArray();const idx=p.getIndices().getArray();const c=p.getMaterial().getBaseColorFactor();
 out.push({c,pos:Array.from(pos),idx:Array.from(idx),name:n.getName().split(' ').pop()})}}
fs.writeFileSync('map.json',JSON.stringify(out));
