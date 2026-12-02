import {NodeIO} from '@gltf-transform/core';
import {textureCompress,weld,prune,dedup} from '@gltf-transform/functions';
import sharp from 'sharp';
const io=new NodeIO();
const jobs=[['electrique',1024],['make_a_roblox_rpg_',1024],['paper_car_model',1024],['add_tilable_textures',0]];
for(const [n,size] of jobs){
  const d=await io.read(`/mnt/user-data/uploads/${n}.glb`);
  const fns=[dedup(),prune()];
  if(size)fns.push(textureCompress({encoder:sharp,targetFormat:'jpeg',resize:[size,size],quality:82}));
  await d.transform(...fns);
  const out={electrique:'electrique',make_a_roblox_rpg_:'knight',paper_car_model:'car',add_tilable_textures:'map'}[n];
  await io.write(`/home/claude/opt/${out}.glb`,d);
}
