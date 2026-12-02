import {NodeIO} from '@gltf-transform/core';
const d=await new NodeIO().read('map.glb');
for(const n of d.getRoot().listNodes()){const m=n.getMesh();if(!m)continue;
 for(const p of m.listPrimitives()){const mat=p.getMaterial();const pos=p.getAttribute('POSITION');const idx=p.getIndices();
 console.log(n.getName(),mat.getName(),mat.getBaseColorFactor().map(x=>+x.toFixed(2)).join(','),'verts',pos.getCount(),'tris',idx?idx.getCount()/3:pos.getCount()/3,'attrs',p.listSemantics().join('|'),'ymin/max',pos.getMin([]).map(x=>+x.toFixed(2)),pos.getMax([]).map(x=>+x.toFixed(2)),'trans',n.getTranslation(),n.getScale())}}
