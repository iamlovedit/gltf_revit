// Run from the repository root after installing Viewer dependencies. All files stay in output/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { indexRows, readPage } from "./benchmarks/index-pages.mjs";

mkdirSync("output",{recursive:true});
const dir = mkdtempSync("output/processor-test-");
const cli = "src/ModelProcessor/bin/Release/net10.0/ModelProcessor.dll";
function run(command, ...args) {
    const result = spawnSync(command,args,{encoding:"utf8"});
    assert.equal(result.status,0,result.stderr+result.stdout);
    return result.stdout;
}
run("dotnet","build","src/ModelProcessor","-c","Release","--nologo");
run(process.execPath,"scripts/generate-tile-fixture.mjs",join(dir,"source"),"160");
const source = join(dir,"source/000000.glb");
const read = file=>JSON.parse(readFileSync(file,"utf8"));
const build = (input,output,...args)=>JSON.parse(run("dotnet",cli,input,output,"--dataset","BIM","--revision","A",...args));
function glb(path) {
    const file = readFileSync(path);
    assert.equal(file.readUInt32LE(8),file.length);
    const end = 20 + file.readUInt32LE(12);
    return {doc:JSON.parse(file.subarray(20,end)),bin:file.subarray(end+8)};
}
function fixture(name,modify) {
    const {doc,bin} = glb(source);
    doc.nodes = doc.nodes.slice(0,1);
    doc.scenes[0].nodes = [0];
    modify(doc,bin);
    const text = Buffer.from(JSON.stringify(doc));
    const json = Buffer.concat([text,Buffer.alloc((4-text.length%4)%4,32)]);
    const words = (...args)=>Buffer.from(new Uint32Array(args).buffer);
    const file = join(dir,name+".glb");
    writeFileSync(file,Buffer.concat([words(0x46546c67,2,28+json.length+bin.length,json.length,0x4e4f534a),
        json,words(bin.length,0x004e4942),bin]));
    return file;
}
function pages(path) {
    return [...indexRows(path)];
}

test("all references, tile transforms, local IDs and index pages agree",()=>{
    const path=join(dir,"tiles");
    const stats=build(source,path,"--tile-size","4");
    const manifest=read(join(path,"tileset.json"));
    assert.equal(manifest.asset.version,"1.1");
    const input=glb(source).doc;
    const keys=new Set(),map=new Map();
    let triangles=0;
    function visit(node,parent=[0,0,0]) {
        const t=parent.map((v,i)=>v+(node.transform?.[12+i]??0));
        const uri=join(path,node.content.uri);
        if (uri.endsWith(".json")) return visit(read(uri).root,t);
        const {doc,bin}=glb(uri);
        assert.equal(doc.extras.revision,"A");
        assert.equal(doc.extras.tileId,node.extras.tileId);
        for (const view of doc.bufferViews) assert.ok(view.byteOffset+view.byteLength<=bin.length);
        if (node.children) {
            for (const child of node.children) visit(child,t);
            return;
        }
        for (const [i,item] of doc.nodes.entries()) {
            const {elementId,featureKey,localFeatureId}=item.extras;
            assert.equal(localFeatureId,i);
            assert.equal(typeof elementId,"string");
            const original=input.nodes[item.extras.parameters.Sequence];
            const point=[t[0],t[2],-t[1]].map((v,j)=>v+item.matrix[12+j]);
            assert.ok(point.every((v,j)=>Math.abs(v-original.translation[j])<1e-8));
            assert.equal(elementId,original.extras.elementId);
            keys.add(featureKey);
            map.set(doc.extras.tileId+"/"+i,featureKey);
            for (const p of doc.meshes[item.mesh].primitives) triangles+=doc.accessors[p.indices].count/3;
        }
    }
    visit(manifest.root);
    assert.equal(keys.size,160);
    assert.equal(stats.triangles,triangles);
    const rows=pages(path).filter(r=>r.term.startsWith("id/"));
    assert.equal(rows.length,keys.size);
    for (const {hit} of rows) assert.equal(map.get(hit.tile+"/"+hit.local),hit.key);
});

test("overview preserves a mirrored sloping face and an L-shaped line, including alpha",()=>{
    const input=fixture("outline",(doc,bin)=>{
        const points=[[0,0,0],[3,0,0],[0,2,1],[0,0,0],[2,0,0],[2,0,0],[2,0,2]];
        points.flat().forEach((v,i)=>bin.writeFloatLE(v,i*4));
        doc.accessors[0]={bufferView:0,count:3,componentType:5126,type:"VEC3",min:[0,0,0],max:[3,2,1]};
        doc.accessors[1]={...doc.accessors[0],byteOffset:36,count:4,max:[2,0,2]};
        doc.materials[0].alphaMode="BLEND";
        doc.materials[0].pbrMetallicRoughness.baseColorFactor=[1,.5,0,.4];
        doc.meshes=[{primitives:[{attributes:{POSITION:0},mode:4,material:0}]},
            {primitives:[{attributes:{POSITION:1},mode:1,material:1}]}];
        doc.nodes=[{mesh:0,scale:[-2,3,1],rotation:[0,0,Math.SQRT1_2,Math.SQRT1_2],extras:{elementId:"1"}},
            {mesh:1,translation:[5,0,0],extras:{elementId:"2"}}];
        doc.scenes[0].nodes=[0,1];
    });
    const path=join(dir,"outline");
    build(input,path,"--tile-size","1");
    const manifest=read(join(path,"tileset.json"));
    assert.equal(manifest.extras.overview,"surface-v1");
    const [x,y,z]=manifest.root.transform.slice(12,15);
    const {doc,bin}=glb(join(path,"overview.glb"));
    assert.equal(doc.extras.proxy,true);
    const primitive=mode=>doc.meshes[0].primitives.find(p=>p.mode===mode);
    const offset=i=>doc.bufferViews[doc.accessors[i].bufferView].byteOffset;
    function positions(p) {
        const start=offset(p.attributes.POSITION);
        return Array.from({length:doc.accessors[p.indices].count},(_,i)=>{
            const j=bin.readUInt32LE(offset(p.indices)+4*i);
            return [x,z,-y].map((v,k)=>Math.round((v+bin.readFloatLE(start+12*j+4*k))*1e5)/1e5 || 0);
        });
    }
    assert.deepEqual(positions(primitive(4)),[[0,-6,0],[0,0,0],[-6,0,1]]);
    assert.deepEqual(positions(primitive(1)),[[5,0,0],[7,0,0],[7,0,0],[7,0,2]]);
    const rgba=offset(primitive(4).attributes.COLOR_0);
    assert.deepEqual([...bin.subarray(rgba,rgba+4)],[255,128,0,102]);
    assert.equal(doc.materials[primitive(4).material].alphaMode,"BLEND");
});

test("a mast thinner than a sample still defines the skyline of a dense building",()=>{
    const input=fixture("mast",doc=>{
        // Many coincident slabs force surface reduction. The mast falls between grid centres.
        doc.nodes=Array.from({length:1500},(_,i)=>({
            mesh:3,translation:[0,0,0],scale:[25,1,25],extras:{elementId:String(i)}
        }));
        doc.nodes.push({mesh:0,scale:[.01,10,.01],translation:[.123,18,.123],extras:{elementId:"mast"}});
        doc.scenes[0].nodes=doc.nodes.map((_,i)=>i);
    });
    const path=join(dir,"skyline");
    build(input,path,"--tile-size","100");
    const {doc}=glb(join(path,"overview.glb"));
    const p=doc.meshes[0].primitives[0];
    const height=read(join(path,"tileset.json")).root.transform[14]+doc.accessors[p.attributes.POSITION].max[1];
    assert.ok(Math.abs(height-36)<1e-4);
    assert.ok(doc.accessors[p.indices].count/3<=16000);
});

test("oversize triangles split without ID duplication or triangle loss",()=>{
    const input=fixture("long",doc=>{
        doc.nodes[0].scale=[-2,3,1];
        doc.nodes[0].rotation=[0,0,Math.SQRT1_2,Math.SQRT1_2];
    });
    const path=join(dir,"pieces");
    const report=build(input,path,"--tile-bytes","100");
    assert.equal(report.features,1);
    assert.equal(report.leafCount,12);
    assert.equal(report.triangles,12);
    const rows=pages(path).filter(r=>r.term.startsWith("id/"));
    assert.equal(rows.length,1);
    assert.equal(rows[0].hit.tiles.length,12);
    assert.ok(Math.abs(rows[0].hit.bounds[0]+7.28)<1e-5);
});

test("distinct link placements, paged module instances and exact CAD entity spans",()=>{
    const input=fixture("links",doc=>{
        const other=structuredClone(doc.nodes[0]);
        other.extras.instancePath="/second";
        doc.nodes.push(other);
        doc.scenes[0].nodes.push(1);
    });
    const path=join(dir,"placements");
    const list=join(dir,"placements.json");
    run(process.execPath,"scripts/generate-placements.mjs",list,"129");
    const report=build(input,path,"--placements",list);
    assert.equal(report.features,258);
    assert.ok(report.reusedProxies > 0);
    const overview=glb(join(path,"overview.glb")).doc;
    const translations=overview.nodes[0].extensions.EXT_mesh_gpu_instancing.attributes.TRANSLATION;
    assert.equal(overview.accessors[translations].count,129);
    assert.deepEqual(overview.extensionsRequired,["EXT_mesh_gpu_instancing"]);
    assert.equal(read(join(path,"index/placements.json")).pages.length,2);
    const ids=pages(path).filter(r=>r.term.startsWith("id/"));
    assert.notEqual(ids[0].hit.key,ids[1].hit.key);
    const cad=fixture("cad",doc=>{
        doc.extras={...doc.extras,source:"AutoCAD",originalUnit:"Meters"};
        doc.nodes[0].extras={layer:"Pipes",entities:[
            {handle:"AF",indexRange:[0,0,18]}, {handle:"BF",indexRange:[0,18,18]}]};
    });
    const output=join(dir,"dwg");
    const slices = build(cad,output,"--tile-size","1");
    assert.equal(slices.features,2);
    assert.equal(slices.decodedSlices,2);
    assert.equal(slices.sharedSlices,2);
    assert.deepEqual(pages(output).filter(r=>r.term.startsWith("id/")).map(r=>r.hit.id),["AF","BF"]);
});

test("CAD spatial cache verifies source content, recovers damaged centres and respects explicit placements",()=>{
    const src = join(dir,"cad-centres"), cache = join(dir,"cad-cache");
    mkdirSync(src);
    function input(i,x) {
        const file=fixture("cad-centre-"+i,doc=>{
            Object.assign(doc.extras,{source:"AutoCAD",originalUnit:"Meters",documentId:"dwg",part:i});
            doc.nodes[0].extras={layer:"L",handle:"A"+i};
            doc.nodes[0].translation=[x,0,0];
        });
        copyFileSync(file,join(src,i+".glb"));
    }
    for (let i=0;i<3;i++) input(i,i*100);
    const opts=["--cache",cache];
    assert.equal(build(src,src+"-first",...opts).reusedSourceBounds,0);
    const repeat = build(src,src+"-repeat",...opts);
    assert.equal(repeat.reusedSourceBounds,3);
    assert.equal(repeat.reusedGroups,3);
    const path = join(cache,"ModelProcessor-v1");
    const damaged = join(path,readdirSync(path).find(f=>f.endsWith("-0.center")));
    writeFileSync(damaged,Buffer.alloc(56));
    input(1,101);
    const changed = build(src,src+"-changed",...opts);
    assert.equal(changed.reusedSourceBounds,1);
    assert.equal(changed.reusedGroups,2);
    build(src,src+"-clean");
    assert.deepEqual(pages(src+"-changed"),pages(src+"-clean"));
    const list=join(dir,"cad-places.json");
    run(process.execPath,"scripts/generate-placements.mjs",list,"2");
    const placed=build(src,src+"-placed",...opts,"--placements",list);
    assert.equal(placed.features,6);
    assert.equal(placed.placements,2);
});

test("only complete matching translated modules fold, even with interleaved link passes", () => {
    const cache = join(dir,"module-cache");
    for (const change of ["none","property","material","matrix","binary","nested","partial","repeat"]) {
        const input = join(dir,"modules-"+change);
        const output = input+"-out";
        mkdirSync(input);
        for (let i = 0; i < 4; i++) {
            const file = fixture("module-"+change+i,(doc,bin) => {
                const path = i%2 ? "/22" : "/11";
                const x = i%2 ? 100.5 : 5.25;
                const node = doc.nodes[0];
                Object.assign(doc.extras,{ documentId:"project", part:i,
                    moduleCandidate:{ path, translation:[x,0,0] } });
                delete node.translation;
                node.matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, x,2,3,1];
                node.extras.instancePath = path+"/sub";
                node.extras.elementId = String(9007199254740993n+BigInt(i>>1));
                if (i !== 3) return;
                if (change === "property") node.extras.parameters = { edited:true };
                if (change === "material") doc.materials[0].pbrMetallicRoughness.baseColorFactor[0]=0;
                if (change === "matrix") node.matrix[0] = -1;
                if (change === "binary") bin.writeFloatLE(.025,0);
                if (change === "nested") node.extras.instancePath = path+"/other";
                if (change === "partial") delete doc.extras.moduleCandidate;
            });
            copyFileSync(file,join(input,i+".glb"));
        }
        const stats = build(input,output,"--cache",cache);
        const same = change === "none" || change === "repeat";
        assert.equal(stats.features,4);
        assert.equal(stats.automaticModule,same,change);
        assert.equal(stats.sources,same ? 2 : 4);
        assert.equal(stats.placements,same ? 2 : 0);
        const keys = pages(output).filter(x=>x.term.startsWith("key/")).map(x=>JSON.parse(x.hit.key));
        assert.equal(keys.length,same ? 2 : 4);
        if (same) {
            assert.ok(keys.every(key => key[2] === "/sub"));
            const rows = read(join(output,"index/placements/0.json")).rows;
            assert.deepEqual(rows.map(row=>[row.id,row.translation[0]]),[["/11",0],["/22",95.25]]);
            if (change === "repeat") assert.ok(stats.reusedGroups > 0);
        } else assert.ok(keys.every(key=>key[2].startsWith("/11/") || key[2].startsWith("/22/")));
    }
});

test("compressed pages round-trip Chinese labels, non-BMP text, nulls and full-precision bounds", () => {
    const input = fixture("utf8", doc => {
        doc.nodes[0].extras.elementId = "9007199254740995";
        doc.nodes[0].extras.category = "构件🏗";
        doc.nodes[0].name = "栋🗼";
        doc.nodes[0].translation = [123456789.12345678,2,3];
    });
    const out = join(dir,"utf8-out");
    const stats = build(input,out);
    assert.equal(stats.indexPages,1);
    const root = read(join(out,"index/root.json"));
    assert.equal(root.version,2);
    const page = join(out,"index",root.children[0].uri);
    const data = readPage(page);
    const hit = data.data.rows.find(row=>row.term==="category/构件🏗").hit;
    assert.equal(hit.name,"栋🗼");
    assert.equal(hit.id,"9007199254740995");
    assert.equal(hit.layer,null);
    assert.equal(hit.bounds[0],123456789.12345678 + glb(input).doc.accessors[0].min[0]);
    const wrong = join(dir,"999.bin");
    copyFileSync(page,wrong);
    assert.throws(()=>readPage(wrong),/页码/);
    const damaged = readFileSync(page);
    damaged[damaged.length-6]^=1;
    writeFileSync(page,damaged);
    assert.throws(()=>readPage(page));
});

test("nested mixed modules keep ordinary geometry and isolate material variants and rotations", () => {
    const folder = join(dir,"mixed-input");
    mkdirSync(folder);
    for (let i=0;i<6;i++) {
        const file = fixture("mixed-"+i, doc => {
            const node = doc.nodes[0];
            const path = "/building/"+i;
            const r = i%2 ? [0,0,-1,0,1,0,1,0,0] : [1,0,0,0,1,0,0,0,1];
            const t = [10*i,0,-2];
            delete node.translation;
            node.matrix = [...r.slice(0,3),0,...r.slice(3,6),0,...r.slice(6),0,...t,1];
            node.extras.instancePath = path+"/nested";
            Object.assign(doc.extras,{documentId:"Doc",part:i});
            if (i !== 5) doc.extras.moduleCandidate = {path,rotation:r,translation:t,definition:"A"};
            if (i===2 || i===3) doc.materials[0].pbrMetallicRoughness.baseColorFactor[0]=0;
            if (i===4) node.extras.parameters = {edited:true};
        });
        copyFileSync(file,join(folder,i+".glb"));
    }
    const out = join(dir,"mixed-out");
    const stats = build(folder,out,"--cache",join(dir,"mixed-cache"));
    assert.deepEqual([stats.features,stats.placements,stats.moduleTemplates,stats.sources],[6,4,2,4]);
    assert.equal(pages(out).filter(x=>x.term.startsWith("key/")).length,4);
    const placement = read(join(out,"index/placements.json"));
    assert.equal(placement.pages.length,2);
    assert.deepEqual(placement.pages.map(p=>p.module),["m0_","m1_"]);
    for (const page of placement.pages) {
        const rows = read(join(out,"index",page.uri)).rows;
        assert.equal(rows.length,2);
        assert.deepEqual(rows[1].rotation,[0,0,-1,0,1,0,1,0,0]);
    }
    const invalid = join(dir,"mirror.json");
    writeFileSync(invalid,JSON.stringify([{id:"bad",translation:[0,0,0],rotation:[-1,0,0,0,1,0,0,0,1]}]));
    assert.notEqual(spawnSync("dotnet",[cli,source,out+"-invalid","--placements",invalid]).status,0);
    assert.ok(!existsSync(out+"-invalid"));
});

test("a shared leaf remaps mesh, material and byte offsets separately for each capture batch",()=>{
    const input=join(dir,"batches"), output=join(dir,"combined");
    mkdirSync(input);
    for (let i=0;i<3;i++) {
        const file=fixture("batch"+i,(doc,bin)=>{
            Object.assign(doc.extras,{documentId:"same",part:i});
            doc.nodes[0].extras.instancePath="/"+i;
            doc.materials[0].pbrMetallicRoughness.baseColorFactor[0]=i/4;
            bin.writeFloatLE(i/32,0);
        });
        copyFileSync(file,join(input,i+".glb"));
    }
    const report=build(input,output);
    assert.equal(report.maxGroupSize,3);
    assert.equal(report.features,3);
    assert.equal(report.leafCount,1);
    const {doc,bin}=glb(join(output,"overview.glb"));
    for (const node of doc.nodes) {
        const i=Number(node.extras.instancePath.slice(1));
        const p=doc.meshes[node.mesh].primitives[0];
        assert.equal(doc.materials[p.material].pbrMetallicRoughness.baseColorFactor[0],i/4);
        const pos=doc.accessors[p.attributes.POSITION];
        assert.equal(bin.readFloatLE(doc.bufferViews[pos.bufferView].byteOffset),i/32);
    }
    for (let i=3;i<9;i++) {
        const file=fixture("batch"+i,doc=>{
            Object.assign(doc.extras,{documentId:"same",part:i});
            doc.nodes[0].extras.instancePath="/"+i;
        });
        copyFileSync(file,join(input,i+".glb"));
    }
    const larger=build(input,join(dir,"bounded"));
    assert.ok(larger.maxGroupSize<=4);
    assert.equal(larger.features,9);
});

test("CAD layers without entity properties keep independent fallback keys across parts",()=>{
    const input=join(dir,"layers"), output=join(dir,"layer-tiles");
    mkdirSync(input);
    for (let i=0;i<2;i++) {
        const file=fixture("layer"+i,doc=>{
            Object.assign(doc.extras,{documentId:"dwg",part:i,source:"AutoCAD",originalUnit:"Meters"});
            doc.nodes[0].extras={layer:"Structure"};
        });
        copyFileSync(file,join(input,i+".glb"));
    }
    const report=build(input,output);
    assert.equal(report.features,2);
    assert.equal(report.maxGroupSize,1);
    const hits=pages(output).filter(r=>r.term.startsWith("key/")).map(r=>r.hit);
    assert.equal(new Set(hits.map(h=>h.key)).size,2);
    assert.ok(hits.every(h=>h.granularity==="layer"));
});

test("separate sources share only declared fragments and group nearby files",()=>{
    const input=join(dir,"multi");
    mkdirSync(input);
    for (const [i,x] of [0,1000,4,1004].entries()) {
        const file=fixture("part"+i,doc=>{
            doc.extras.documentId="project";
            doc.nodes[0].translation=[x,0,0];
            doc.nodes[0].extras.instancePath="/link1";
            doc.nodes[0].extras.fragment=i;
        });
        copyFileSync(file,join(input,i+".glb"));
    }
    const output=join(dir,"groups");
    const stats=build(input,output);
    assert.equal(stats.features,1);
    const children=read(join(output,"tileset.json")).root.children;
    assert.ok(children.every(c=>c.boundingVolume.box[3]<3));
    const hits=pages(output).filter(r=>r.term.startsWith("id/"));
    assert.equal(hits.length,1);
    assert.equal(hits[0].hit.tiles.length,4);
    assert.deepEqual([hits[0].hit.bounds[0],hits[0].hit.bounds[3]],[-.125,1004.125]);
});

test("verified checkpoints replay across processes, including external trees and index pages", () => {
    const cache = join(dir,"checkpoints");
    const first = join(dir,"first-cached");
    const second = join(dir,"next-cached");
    const clean = join(dir,"clean");
    const options = ["--tile-size","2","--cache",cache];
    assert.equal(build(source,first,...options).rebuiltGroups,1);
    assert.equal(build(source,second,...options,"--revision","B").reusedGroups,1);
    build(source,clean,"--tile-size","2","--revision","B");
    const files = readdirSync(clean,{recursive:true}).filter(x=>/\.(json|glb|bin)$/.test(x) && x!=="build-report.json");
    assert.ok(files.some(f=>f.startsWith("tree-")));
    for (const file of files) {
        if (file.endsWith(".json")) assert.deepEqual(read(join(second,file)),read(join(clean,file)));
        else assert.deepEqual(readFileSync(join(second,file)),readFileSync(join(clean,file)));
    }
    assert.equal(build(source,join(dir,"changed-budget"),...options,"--tile-size","16").reusedGroups,0);
    assert.equal(build(source,join(dir,"changed-id"),...options,"--tile-size","16","--dataset","Other").reusedGroups,0);
    const unsafe = join(dir,"target-inside");
    assert.notEqual(spawnSync("dotnet",[cli,source,unsafe,"--cache",join(unsafe,"cache")]).status,0);
    assert.ok(!existsSync(unsafe));
});

test("a failed offline job can recover its finished groups after restart", () => {
    const cache = join(dir,"restart");
    const input = join(dir,"inputs");
    mkdirSync(input);
    for (let i=0; i<2; i++) {
        const file = fixture("restart"+i, doc=>{
            doc.extras.documentId = "part-"+i;
            doc.nodes[0].translation = [i*10,0,0];
        });
        copyFileSync(file,join(input,i+".glb"));
    }
    const placement = join(dir,"places.json");
    writeFileSync(placement,"[]");
    const target = join(dir,"recovery");
    const args = [cli,input,target,"--dataset","project","--cache",cache,"--placements",placement];
    assert.notEqual(spawnSync("dotnet",args).status,0);
    assert.ok(!existsSync(target));
    writeFileSync(placement,JSON.stringify([{id:"A",translation:[0,0,0]}]));
    const report = JSON.parse(run("dotnet",...args));
    assert.equal(report.reusedGroups,2);
    assert.equal(report.features,2);
});

test("invalid sources roll back staging and cannot overwrite a working revision",()=>{
    const path=join(dir,"preserve");
    build(source,path);
    const manifest=readFileSync(join(path,"tileset.json"));
    const bad=fixture("bad",doc=>{doc.bufferViews[0].byteLength=999999;});
    for (const target of [path,join(dir,"failed")]) {
        assert.notEqual(spawnSync("dotnet",[cli,bad,target]).status,0);
    }
    assert.ok(!existsSync(join(dir,"failed")));
    assert.deepEqual(readFileSync(join(path,"tileset.json")),manifest);
    assert.ok(!readdirSync(dir).some(x=>x.includes(".building-")));
});
