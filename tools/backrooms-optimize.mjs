import {NodeIO} from '@gltf-transform/core';
import {ALL_EXTENSIONS} from '@gltf-transform/extensions';
import {dedup,prune,flatten,join,weld,textureCompress,resample} from '@gltf-transform/functions';
import sharp from 'sharp';
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const d=await io.read('/mnt/user-data/uploads/backrooms_v2_level_0_made_by_me_in_blender.glb');
const root=d.getRoot();
// drop emissive strength / specular extensions noise & make materials simple
for(const m of root.listMaterials()){m.setMetallicFactor(0);m.setRoughnessFactor(.95)}
await d.transform(flatten(),dedup(),join({keepMeshes:false,keepNamed:false}),prune(),
  textureCompress({encoder:sharp,targetFormat:'jpeg',resize:[512,512],quality:80,slots:/^(?!normalTexture).*/}),
  textureCompress({encoder:sharp,resize:[512,512],slots:/normalTexture/}));
console.log('meshes',root.listMeshes().length,'prims',root.listMeshes().reduce((a,m)=>a+m.listPrimitives().length,0));
await io.write('/home/claude/work/backrooms.glb',d);
