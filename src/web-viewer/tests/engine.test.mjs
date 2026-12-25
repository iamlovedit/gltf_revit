import { after, test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createServer } from "vite";

const vite = await createServer({
    configFile:false, server:{ middlewareMode:true, hmr:false, watch:null }, optimizeDeps:{ noDiscovery:true },
});
after(() => vite.close());
const engineModule = name => vite.ssrLoadModule("/src/engine/" + name + ".ts");
const { parseManifest, searchIndex } = await engineModule("Catalog");
const { StreamingEngine, budgets, screenError } = await engineModule("StreamingEngine");
const { TileScene, FeatureManager } = await engineModule("Features");
const { packScene } = await engineModule("TileGeometry");
const { LodTransition } = await engineModule("LodTransition");
const { DetailBatcher } = await engineModule("DetailBatcher");
const { Occlusion, opaqueFaces } = await engineModule("Occlusion");

const url = "http://localhost/project/tileset.json";
const manifest = root => ({ asset:{version:"1.1"},root });
const tile = (id,error=0,children=[]) => ({
    boundingVolume:{box:[0,0,0,2,0,0,0,2,0,0,0,2]},
    refine:"REPLACE",geometricError:error,children,content:{uri:id+".glb"},
    extras:{tileId:id, decodedBytes:10000, transferBytes:5000}
});
const translated = (x,y,z) => new THREE.Matrix4().makeTranslation(x,y,z).toArray();
const camera = new THREE.PerspectiveCamera(60,1,.01,1e5);
camera.position.z = 10;
camera.updateMatrixWorld();

test("Z-up translation, hierarchy and external relative URIs apply exactly once", () => {
    const child = {...tile("r0"),transform:translated(1,2,3),content:{uri:"sub/tree.json"}};
    const root = {...tile("r",20,[child]),transform:translated(10,20,30)};
    const page = parseManifest(manifest(root),url).root.children[0];
    const nested = parseManifest(manifest(tile("r0")),page.uri,page).root;
    assert.equal(nested.uri,"http://localhost/project/sub/r0.glb");
    assert.ok(nested.box.getCenter(new THREE.Vector3()).distanceTo(new THREE.Vector3(11,33,-22)) < 1e-8);
    assert.throws(() => parseManifest(manifest(root),url,undefined,{datasetId:"old",revision:"1"}), /版本/);
    assert.throws(() => parseManifest(manifest({...tile("x"),refine:"ADD"}),url), /REPLACE/);
});

test("perspective error depends on distance, orthographic error only on zoom", () => {
    const root = parseManifest(manifest(tile("r",1)),url).root;
    const ortho = new THREE.OrthographicCamera(-5,5,5,-5,.1,100);
    assert.equal(screenError(root,ortho,1000),100);
    ortho.position.z = 50;
    assert.equal(screenError(root,ortho,1000),100);
    ortho.zoom=2; ortho.updateProjectionMatrix();
    assert.equal(screenError(root,ortho,1000),200);
    const far = camera.clone();
    far.position.z=100;
    assert.ok(screenError(root,camera,1000)>screenError(root,far,1000));
});

test("nested levels partition the same screen samples and converge to one cut",()=>{
    const root = parseManifest(manifest(tile("r",3,[tile("r0",2,[tile("r00")]),tile("r1")])),url).root;
    const scene = tile=>({tile, coverage:new THREE.Vector2(0,1)});
    const [a,b] = root.children.map(scene);
    const child = scene(a.tile.children[0]);
    const parent = scene(root);
    const lod = new LodTransition(180);
    lod.draw(new Set([parent]),0);
    lod.draw(new Set([a,b]),10);
    const fine = new Set([child,b]);
    lod.draw(fine,55);
    const draw = lod.draw(fine,100);
    assert.equal(draw.size,4);
    assert.deepEqual(parent.coverage.toArray(),[.5,1]);
    assert.deepEqual(b.coverage.toArray(),[0,.5]);
    assert.equal(a.coverage.y,parent.coverage.x);
    assert.equal(child.coverage.y,a.coverage.x);
    assert.ok(child.coverage.y>0 && child.coverage.y<.5);
    assert.deepEqual(lod.draw(fine,235),fine);
    assert.deepEqual(child.coverage.toArray(),[0,1]);
    assert.equal(lod.active,0);
});

test("a wheel reversal continues the current blend, filters and missing siblings cancel it",()=>{
    const root = parseManifest(manifest(tile("r",3,[tile("r0"),tile("r1")])),url).root;
    const scene = tile=>({tile, coverage:new THREE.Vector2(0,1)});
    const parent = scene(root);
    const overview = new Set([parent]);
    const detail = new Set(root.children.map(scene));
    const lod = new LodTransition(180);
    lod.draw(overview,0);
    lod.draw(detail,10);
    lod.draw(detail,100);
    assert.equal(parent.coverage.x,.5);
    assert.equal(lod.draw(overview,110).size,3);
    assert.ok(parent.coverage.x<.5 && parent.coverage.x>.4);
    for (const child of detail) assert.equal(child.coverage.y,parent.coverage.x);
    assert.deepEqual(lod.draw(overview,200),overview);
    assert.deepEqual(parent.coverage.toArray(),[0,1]);
    lod.draw(detail,210);
    root.refined=true;
    assert.deepEqual(lod.draw(overview,240),overview);
    assert.equal(lod.active,0);
    lod.draw(detail,250);
    assert.deepEqual(lod.draw(detail,260,true),detail);
    for (const child of detail) assert.deepEqual(child.coverage.toArray(),[0,1]);
    const instant = new LodTransition(0);
    instant.draw(overview,0);
    assert.deepEqual(instant.draw(detail,10),detail);
    assert.equal(instant.active,0);
});

test("paged lookup skips unrelated branches, allows duplicates at boundaries and rejects stale pages", async () => {
    const meta = {datasetId:"a",revision:"v2",indexUri:"index/root.json"};
    const seen = [];
    const read = async path => {
        const file = path.split("/").at(-1);
        seen.push(file);
        if (file==="root.json") return {...meta,version:1,children:[
            {min:"id/1",max:"id/5",uri:"p1"},{min:"id/5",max:"id/6",uri:"p2"},
            {min:"id/7",max:"id/9",uri:"stale"}
        ]};
        return {...meta,revision:file==="stale"?"v1":"v2",data:{rows:[{term:"id/5",hit:file}]}};
    };
    const scan = q => Array.fromAsync(searchIndex(meta,url,read,"id",q,new AbortController().signal));
    assert.deepEqual(await scan("5"),["p1","p2"]);
    assert.deepEqual(seen,["root.json","p1","p2"]);
    await assert.rejects(scan("9"),/版本/);
});

function packed(id, shared=false, lines=false) {
    const group = new THREE.Group();
    const geometry = lines ? new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1,0,0),new THREE.Vector3(1,0,0)]) :
        new THREE.BoxGeometry(1,1,1,6,6,6);
    const material = lines ? new THREE.LineBasicMaterial() : new THREE.MeshStandardMaterial();
    for (let i=0; i<2; i++) {
        const Shape = lines ? THREE.LineSegments : THREE.Mesh;
        const mesh = new Shape(shared ? geometry : geometry.clone(),material);
        mesh.userData = { featureKey: i===0 ? "pipe" : id+"-next",elementId:String(9007199254740993n + BigInt(i)) };
        mesh.position.x=i*3;
        group.add(mesh);
    }
    return packScene(group,{},id);
}
for (const mode of ["merged","instances","lines"]) {
    test(mode + " preserves picks and isolation across tile eviction", () => {
        const features = new FeatureManager();
        const build = id => new TileScene(parseManifest(manifest(tile(id)),url).root,
            packed(id,mode==="instances",mode==="lines"));
        const ray = new THREE.Raycaster(new THREE.Vector3(0,0,3),new THREE.Vector3(0,0,-1));
        ray.params.Line.threshold = .01;
        const west = build("west");
        assert.equal(west.batches.length,1);
        if (mode==="merged") assert.ok(west.batches[0].object.geometry.boundsTree);
        const pick = scene => scene.intersect(ray,null,Infinity)?.feature;
        const pipe = pick(west);
        assert.equal(pipe.key,"pipe");
        assert.equal(pipe.extras.elementId,"9007199254740993");
        features.hidden.set(pipe.key,pipe);
        features.revision++;
        west.apply(features);
        assert.equal(pick(west),undefined);
        west.dispose();
        const east = build("east");
        east.apply(features);
        assert.equal(pick(east),undefined);
        features.clear();
        features.isolated = pipe;
        east.apply(features);
        assert.equal(pick(east).key,"pipe");
        assert.equal(east.batches[0].flags.array.at(-1),2);
        assert.equal(east.intersect(ray,new THREE.Box3(new THREE.Vector3(5,5,5),new THREE.Vector3(8,8,8)),Infinity),null);
        east.dispose();
    });
}

function solid(id,x,y,z,w=1,h=1,d=1) {
    const group = new THREE.Group();
    const cube = new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshStandardMaterial());
    cube.position.set(x,y,z);
    cube.userData = {featureKey:id,elementId:id};
    group.add(cube);
    return new TileScene(parseManifest(manifest(tile(id)),url).root,packScene(group,{},id));
}

function drawFixture(...scenes) {
    const batcher = new DetailBatcher();
    const container = new THREE.Group();
    const features = new FeatureManager();
    const draw = (cull=true,budget=budgets,view=camera) => {
        batcher.restore();
        for (const scene of scenes) scene.apply(features);
        view.updateMatrixWorld();
        const projection = new THREE.Matrix4().multiplyMatrices(view.projectionMatrix,view.matrixWorldInverse);
        batcher.update(container,new Set(scenes),view,projection,features.revision,{...budget},cull);
        return batcher.stats;
    };
    const close = () => {
        batcher.dispose();
        assert.equal(batcher.gpu+batcher.cpu,0);
        assert.equal(container.children.length,0);
        for (const scene of scenes) scene.dispose();
    };
    return {batcher,container,features,draw,close};
}

test("a solid wall culls covered objects only, in both projections",()=>{
    const wall=solid("wall",0,0,3,4,4,.2);
    const behind=solid("back",0,0,0);
    const peeking=solid("edge",2.8,0,0,2,1,1);
    const {batcher,container,features,draw,close}=drawFixture(wall,behind,peeking);
    assert.equal(draw(false).crossTileGroups,1);
    assert.equal(container.children[0].geometry.drawRange.count,108);
    const ortho=new THREE.OrthographicCamera(-5,5,5,-5,.01,100);
    ortho.position.z=10;
    for(const view of [camera,ortho]) {
        const stats=draw(true,budgets,view);
        assert.equal(stats.occluded,1);
        assert.equal(stats.occludedTriangles,12);
        assert.equal(container.children[0].geometry.drawRange.count,72);
    }
    wall.coverage.set(0,.5);
    assert.equal(draw().occluded,0,"a fading face cannot occlude");
    assert.equal(container.children[0].geometry.attributes.tileCoverage.getY(0),.5);
    wall.coverage.set(0,1);
    features.selected=behind.find("back");
    features.revision++;
    assert.equal(draw().occluded,0,"preserve selected objects");
    features.selected=null;
    features.hidden.set("wall",wall.find("wall"));
    features.revision++;
    assert.equal(draw().occluded,0,"hidden wall");
    batcher.restore();
    assert.equal(wall.batches[0].object.visible,false);
    const ray=new THREE.Raycaster(new THREE.Vector3(0,0,10),new THREE.Vector3(0,0,-1));
    assert.equal(behind.intersect(ray,null,Infinity).feature.key,"back");
    close();
});

test("an occluded proxy skips drawing but returns as soon as the wall fades or the camera moves",()=>{
    const wall=solid("wall",0,0,4,8,8,.2);
    const other=solid("edge",3,0,3);
    const proxy=solid("proxy",0,0,0);
    proxy.tile.proxy=true;
    const {batcher,draw,close}=drawFixture(wall,other,proxy);
    assert.equal(draw().occludedTiles,1);
    assert.equal(proxy.root.visible,false);
    batcher.restore();
    assert.equal(proxy.root.visible,true);
    wall.coverage.set(0,.5);
    assert.equal(draw().occludedTiles,0);
    wall.coverage.set(0,1);
    const reverse=camera.clone();
    reverse.position.z=-10;
    reverse.lookAt(0,0,0);
    assert.equal(draw(true,budgets,reverse).occludedTiles,0);
    assert.ok(proxy.root.visible);
    close();
});

test("occluders use the real face, not its bounds, and reject backfaces and near clipping",()=>{
    const positions = new THREE.Float32BufferAttribute([-2,-2,3,2,-2,3,-2,2,3],3);
    const box = (x,y,z)=>new THREE.Box3().setFromCenterAndSize(
        new THREE.Vector3(x,y,z),new THREE.Vector3(.1,.1,.1));
    const volume = new Occlusion();
    const build = (view,index=null) => {
        volume.begin(view,new THREE.Vector3());
        volume.consider({box:box(0,0,3),faces:opaqueFaces(positions,index,0,3),releaseFaces(){}});
        volume.build(view);
    };
    build(camera);
    assert.ok(volume.hidden(box(-1,-1,0)));
    assert.ok(!volume.hidden(box(1,1,0)),"empty half of the bounding box");
    assert.ok(!volume.hidden(box(0,0,0)),"silhouette edge");
    assert.ok(!volume.hidden(box(-1,-1,4)),"in front");
    build(camera,new THREE.Uint16BufferAttribute([1,0,2],1));
    assert.ok(!volume.hidden(box(-1,-1,0)));
    const clipped=camera.clone();
    clipped.near=8;
    clipped.updateProjectionMatrix();
    build(clipped);
    assert.ok(!volume.hidden(box(-1,-1,0)));
});

test("instance rebasing, per-tile masks, hidden slots, budget fallback and recycling",()=>{
    const make=(id,x)=>new TileScene(parseManifest(manifest({
        ...tile(id),transform:translated(1e6+x,0,0)
    }),url).root,packed(id,true));
    const left=make("left",-2), right=make("right",0);
    const view=camera.clone();
    view.position.x=1e6;
    const {container,batcher,features,draw,close}=drawFixture(left,right);
    left.coverage.set(.25,1);
    right.coverage.set(0,.25);
    assert.equal(draw(true,budgets,view).batchSources,2);
    const mesh=container.children[0];
    assert.equal(mesh.position.x,1e6);
    assert.equal(mesh.geometry.attributes.position.getX(0),-1.5);
    assert.equal(mesh.geometry.attributes.tileCoverage.getX(0),.25);
    const rightStart=2*left.batches[0].object.geometry.attributes.position.count;
    assert.equal(mesh.geometry.attributes.tileCoverage.getY(rightStart),.25);
    assert.equal(draw(true,budgets,view).uploaded,0,"unchanged camera reuses GPU buffers");
    features.hidden.set("pipe",left.find("pipe"));
    features.revision++;
    draw(true,budgets,view);
    assert.equal(mesh.geometry.drawRange.count,2*left.batches[0].object.geometry.index.count);
    assert.equal(draw(true,{...budgets,upload:1},view).batchSources,0);
    assert.equal(batcher.gpu,0);
    assert.ok(left.batches[0].object.visible && right.batches[0].object.visible);
    close();
});

test("wireframe, clipping, transparent materials and incompatible shading keep the source draw path",()=>{
    const a=solid("a",0,0,3,4,4,.2),b=solid("b",0,0,0);
    const {draw,close}=drawFixture(a,b);
    const material=a.batches[0].material;
    for(const [key,value] of [["wireframe",true],["transparent",true],["clippingPlanes",[new THREE.Plane()]],
        ["roughness",.25],["depthWrite",false]]) {
        const old=material[key];
        material[key]=value;
        assert.equal(draw().batchSources,0,key);
        assert.ok(a.batches[0].object.visible && b.batches[0].object.visible);
        material[key]=old;
    }
    material.clippingPlanes=[new THREE.Plane(new THREE.Vector3(1,0,0),1e10)];
    assert.equal(draw().batchSources,2,"inactive section planes allow batching again");
    close();
});

function simulation(root,limits=budgets) {
    const reports = [];
    const mock = {
        container:new THREE.Group(),invalidate(){},prepare:async()=>{},upload(){},orient(){},select(){},hidden(){},
        report:value=>reports.push(value),
    };
    const engine = new StreamingEngine(mock,limits);
    const calls = [];
    const bytes = doc => new TextEncoder().encode(JSON.stringify(doc)).buffer;
    engine.transport.read = async path => {
        calls.push(path);
        if (path===url) return bytes(manifest(root));
        return bytes({});
    };
    engine.transport.decode = async id => packed(id,true);
    const ready = engine.open(url);
    const frames = async (n=8,clip=null) => {
        for (let i=0;i<n;i++) {
            await new Promise(resolve=>setImmediate(resolve));
            engine.update(camera,850,clip);
            engine.rendered();
        }
    };
    return {engine,ready,frames,calls,reports};
}

test("REPLACE waits for siblings, retries a failed block and releases the whole session", async () => {
    const {engine,ready,frames,reports} = simulation(tile("r",3,[tile("r0"),tile("r1")]));
    let error = true;
    engine.transport.decode = async id => {
        if (error && id==="r1") throw Error("bad block");
        return packed(id,true);
    };
    await frames(15);
    await ready;
    assert.deepEqual([...engine.visible].map(s=>s.tile.id),["r"]);
    assert.ok(reports.some(r=>r.message.includes("bad block")));
    error=false;
    engine.retry();
    await frames();
    assert.deepEqual([...engine.visible].map(s=>s.tile.id),["r0","r1"]);
    engine.dispose();
    assert.equal(engine.cache.size,0);
    assert.equal(engine.visible.size,0);
});

test("cancelling the old session cannot attach a delayed decode", async () => {
    const {engine,ready,frames} = simulation(tile("r"));
    let done;
    engine.transport.decode = () => new Promise(resolve=>{done=resolve;});
    await frames(3);
    engine.dispose();
    done(packed("r"));
    await assert.rejects(ready,{ name:"AbortError" });
    await frames(2);
    assert.equal(engine.visible.size,0);
    assert.equal(engine.cache.size,0);
});

test("module paths, instance keys and placement pages select only the requested occurrence", async () => {
    const meta = {datasetId:"plant",revision:"r1",indexUri:"index/root.json",placementsUri:"index/placements.json"};
    const reference = tile("r01",1);
    reference.extras.placement="East";
    reference.content.uri="module.json";
    reference.transform=translated(10,-30,20);
    const parent = parseManifest(manifest(reference),url).root;
    const module = parseManifest(manifest(tile("m")),parent.uri,parent).root;
    const scene = new TileScene(module,packed("m",true));
    const linked = packed("m",true);
    const extras = linked.batches[0].ranges[0].extras;
    extras.moduleRelative = true;
    extras.instancePath = "/nested";
    const linkScene = new TileScene(module,linked);
    assert.equal(linked.batches[0].ranges[0].extras.instancePath,"East/nested");
    assert.equal(linked.batches[0].ranges[0].extras.moduleRelative,undefined);
    linkScene.dispose();
    const read = async path => {
        if (path.endsWith("root.json")) return {...meta,version:1,rows:[{term:"id/1",hit:{
            key:"pipe",tile:"m",bounds:[-1,-1,-1,1,1,1],tiles:["m","m1"]
        }}]};
        if (path.endsWith("placements.json")) return {...meta,pages:[
            {min:"East",max:"East",uri:"east"},{min:"West",max:"West",uri:"west"}]};
        assert.ok(path.endsWith("east"));
        return {...meta,rows:[{tile:"r01",id:"East",translation:[10,20,30]}]};
    };
    const hits = await Array.fromAsync(searchIndex(meta,url,read,"id","1",new AbortController().signal,"East"));
    assert.equal(hits.length,1);
    assert.deepEqual(hits[0].tiles,["r01/m","r01/m1"]);
    assert.deepEqual(hits[0].bounds,[9,19,29,11,21,31]);
    const feature = scene.find(hits[0].key);
    assert.equal(feature.extras.placement,"East");
    assert.ok(feature.box.getCenter(new THREE.Vector3()).distanceTo(new THREE.Vector3(10,20,30))<1e-6);
    scene.dispose();
});

test("v2 mixed queries rotate ranges and separate ordinary and placed IDs",async()=>{
    const meta = {datasetId:"plant",revision:"r2",indexUri:"index/root.json",indexVersion:2,
        placementsUri:"index/placements.json",mixedModules:true};
    const bounds = [-1,-2,-3,4,5,6];
    const keys = ["/host","/a","/b"].map(path=>JSON.stringify(["plant","doc",path,"9007199254740993"]));
    const ids = ["r0","m0_","m1_"];
    const seen = [], released = [];
    const read = async path => {
        seen.push(path);
        if (path.endsWith("root.json")) return {...meta,version:2,rows:keys.map((key,i)=>({
            term:"id/9007199254740993",hit:{key,tile:ids[i],bounds,tiles:[ids[i],ids[i]+"1"]},
        }))};
        if (path.endsWith("placements.json")) return {...meta,pages:[
            {module:"m0_",min:"/A",max:"/A",uri:"a.json"},
            {module:"m1_",min:"/B/7",max:"/B/7",uri:"b.json"},
        ]};
        const a = path.endsWith("a.json");
        return {...meta,module:a?"m0_":"m1_",rows:[{tile:a?"r10":"r11",id:a?"/A":"/B/7",
            translation:[2,3,4],rotation:[0,0,-1,0,1,0,1,0,0]}]};
    };
    read.release = page=>released.push(page);
    const hits = filter=>Array.fromAsync(searchIndex(meta,url,read,"id","9007199254740993",new AbortController().signal,filter));
    const [placed] = await hits("/B/7");
    assert.equal(placed.key,JSON.stringify(["/B/7",keys[2]]));
    assert.deepEqual(placed.tiles,["r11/m1_","r11/m1_1"]);
    assert.deepEqual(placed.bounds,[-1,1,0,8,8,5]);
    assert.ok(!seen.some(s=>s.endsWith("a.json")));
    assert.equal(released.length,2);
    const all = await hits();
    assert.equal(all.length,3);
    assert.equal(all[0].key,keys[0]);
    assert.deepEqual(all[2],placed);
    const ref = tile("r11",1);
    Object.assign(ref.extras,{placement:"/B/7",moduleRoot:"m1_"});
    ref.content.uri="m1_.json";
    const parent=parseManifest(manifest(ref),url).root;
    assert.equal(parseManifest(manifest(tile("m1_")),url,parent).root.id,"r11/m1_");
    assert.throws(()=>parseManifest(manifest(tile("m0_")),url,parent),/标识/);
});

test("v2 rejects incompatible versions and invalid leaf ranges",async()=>{
    const meta = {datasetId:"plant",revision:"r2",indexUri:"index/root.json",indexVersion:2};
    const released = [];
    let version = 1;
    const read = async path=>path.endsWith("root.json")
        ? {...meta,version,children:[{min:"id/1",max:"id/1",uri:"0.bin"}]}
        : {...meta,data:{rows:[{term:"id/2",hit:{}}]}};
    read.release = item=>released.push(item);
    const scan = ()=>Array.fromAsync(searchIndex(meta,url,read,"id","1",new AbortController().signal));
    await assert.rejects(scan(),/版本/);
    version = 2;
    await assert.rejects(scan(),/范围/);
    assert.equal(released.length,1);
});

test("a mismatched per-node feature mapping fails before GPU upload",()=>{
    const root = new THREE.Group();
    for (const featureKey of ["east","west"]) {
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
        mesh.userData={featureKey,localFeatureId:0};
        root.add(mesh);
    }
    assert.throws(()=>packScene(root,{datasetId:"test"},"r"),/映射/);
});

test("the LRU frees offscreen detail before admission and can reload it",async()=>{
    const left = {...tile("r0"),transform:translated(-2.5,0,0)};
    const right = {...tile("r1"),transform:translated(2.5,0,0)};
    const root = tile("r",3,[left,right]);
    root.boundingVolume.box[3] = 5;
    const bytes = packed("r",true).gpu;
    const {engine,ready,frames,calls} = simulation(root,{...budgets,gpu:bytes*2});
    const clip = x=>new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x,0,0),new THREE.Vector3(2,2,2));
    await frames(12,clip(-2.5));
    await ready;
    assert.equal([...engine.visible][0].tile.id,"r0");
    // Under a one-tile budget, each move must release the previous leaf.
    engine.limits.gpu = Math.max(bytes,11500);
    await frames(10,clip(2.5));
    await frames(10,clip(-2.5));
    assert.equal([...engine.visible][0].tile.id,"r0");
    assert.equal(calls.filter(x=>x.endsWith("/r0.glb")).length,2);
    assert.ok(engine.trace().evictions>=1);
    engine.dispose();
    assert.equal(engine.trace().cpu,0);
    assert.equal(engine.trace().gpu,0);
    assert.equal(engine.trace().batchSources,0);
});
