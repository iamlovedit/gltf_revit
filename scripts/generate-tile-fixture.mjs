// Deterministic static BIM exercise. Geometry and IDs are synthetic, not measurements of a real project.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoxGeometry, CylinderGeometry } from "../src/web-viewer/node_modules/three/build/three.module.js";

const [directory, countArg = "10000", mode = "shared"] = process.argv.slice(2);
const total = Number(countArg);
if (!directory || !Number.isSafeInteger(total) || total < 1 || !["shared","varied"].includes(mode)) {
    throw Error("node scripts/generate-tile-fixture.mjs <new-directory> [count] [shared|varied]");
}
mkdirSync(directory);
const pageSize = 10000;
const columns = Math.ceil(Math.sqrt(Math.ceil(total/pageSize)));
const colors = [[.52,.60,.68], [.09,.36,.48], [.7,.38,.12], [.32,.42,.54], [.08,.49,.43]];
const classes = ["柱", "风管", "水管", "楼板", "机组"];
const shapes = [new BoxGeometry(.25,3.6,.25), new BoxGeometry(4,.36,.7),
    new CylinderGeometry(.135,.135,4,12).rotateZ(Math.PI/2), new BoxGeometry(3.96,.14,3.96),
    new BoxGeometry(2.1,1.3,1.45)];
const offset = [[-1.88,1.8,-1.88],[0,3,0],[0,2.45,1.28],[0,0,0],[0,.72,0]];
const first = 9007199254740993n;
for (let start=0; start<total; start+=pageSize) {
    const count = Math.min(pageSize,total-start);
    const page = start / pageSize;
    const bin = [], nodes = [], meshes = [], accessors = [], bufferViews = [];
    let length = 0;
    const add = (array, type, min, max) => {
        const aligned = (length + 3) & ~3;
        if (aligned > length) bin.push(Buffer.alloc(aligned-length));
        const bytes = Buffer.from(array.buffer,array.byteOffset,array.byteLength);
        bin.push(bytes);
        const bufferView = bufferViews.length;
        bufferViews.push({buffer:0,byteOffset:aligned,byteLength:bytes.length,target:type==="VEC3"?34962:34963});
        length = aligned + bytes.length;
        accessors.push({bufferView,componentType:type==="VEC3"?5126:5125,count:array.length/(type==="VEC3"?3:1),type,min,max});
        return accessors.length-1;
    };
    for (let i=0; i<count; i++) {
        const kind = i%5;
        const cell = Math.floor(i/5);
        const level = Math.floor(cell / 500);
        if (mode==="varied" || i<5) {
            const shape = shapes[kind];
            const g = mode==="varied" ? shape.clone().scale(1, .78 + .22 * (start+i+1)/total, 1) : shape;
            g.computeBoundingBox();
            const POSITION=add(g.attributes.position.array,"VEC3",g.boundingBox.min.toArray(),g.boundingBox.max.toArray());
            const NORMAL=add(g.attributes.normal.array,"VEC3");
            meshes.push({primitives:[{attributes:{POSITION,NORMAL}, indices:add(new Uint32Array(g.index.array),"SCALAR"), material:kind,mode:4}]});
            if (g!==shape) g.dispose();
        }
        const [x,y,z] = offset[kind];
        const elementId = String(first + BigInt(start+i));
        nodes.push({mesh:mode==="varied"?i:kind, name:classes[kind]+"-"+(start+i),
            translation:[x + 4*(cell%25) + 112*(page%columns),y+3.6*level,z+4*(Math.floor(cell/25)%20)+90*Math.floor(page/columns)],
            extras:{elementId,category:classes[kind], level:"L"+(level+1),parameters:{Sequence:start+i, Zone:page}}});
    }
    const doc = {asset:{version:"2.0"},scene:0,scenes:[{nodes:nodes.map((_,i)=>i)}],
        nodes,meshes,materials:colors.map(rgb=>({pbrMetallicRoughness:{baseColorFactor:[...rgb,1],metallicFactor:0,roughnessFactor:.72}})),
        accessors,bufferViews,buffers:[{byteLength:length}],extras:{schemaVersion:"1.0.0",unit:"meter",source:"Revit",sourceVersion:"synthetic"}};
    const json = Buffer.from(JSON.stringify(doc));
    const pad = Buffer.alloc((4-json.length%4)%4,32);
    const header = new Uint32Array([0x46546c67,2,28+json.length+pad.length+length,json.length+pad.length,0x4e4f534a]);
    const chunk = new Uint32Array([length,0x004e4942]);
    writeFileSync(join(directory,String(page).padStart(6,"0")+".glb"),Buffer.concat([Buffer.from(header.buffer),json,pad,Buffer.from(chunk.buffer),...bin]));
}
console.log(JSON.stringify({total,mode,firstId:String(first),lastId:String(first+BigInt(total-1)),pageSize}));
