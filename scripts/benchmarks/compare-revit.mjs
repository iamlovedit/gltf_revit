// Compare a source GLB against either staged batches or a placed Revit dataset.
// The latter uses whole, uncompressed features and the processor's rigid tile transforms.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [file, parts] = process.argv.slice(2);
const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
const yToZ = [1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,0,1];
const zToY = [1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1];
const multiply = (a,b) => identity.map((_,i) =>
    [0,1,2,3].reduce((s,k)=>s + a[4*k+i%4]*b[4*Math.floor(i/4)+k],0));
const tolerance = .0001; // metres
function* elements(path, placement, origin) {
    const bytes = readFileSync(path);
    const end = bytes.readUInt32LE(12)+20;
    const gltf = JSON.parse(bytes.subarray(20,end));
    function accessor(id) {
        if (id===undefined) return [];
        const a = gltf.accessors[id];
        const view = gltf.bufferViews[a.bufferView];
        const offset = bytes.byteOffset+end+8+view.byteOffset+(a.byteOffset??0);
        const Read = a.componentType===5126 ? Float32Array : Uint32Array;
        return new Read(bytes.buffer,offset,view.byteLength/4);
    }
    for (const {mesh,extras,matrix=identity} of gltf.nodes) {
        if (origin) {
            if (placement) {
                assert.equal(extras.moduleRelative,true);
                assert.ok(JSON.parse(extras.featureKey)[2].endsWith(extras.instancePath));
                extras.instancePath = placement + extras.instancePath;
            }
            assert.equal(JSON.parse(extras.featureKey)[3], extras.elementId);
            for (const name of ["moduleRelative","featureKey","localFeatureId","granularity"]) delete extras[name];
        }
        const key = JSON.stringify([extras.instancePath,extras.elementId]);
        const data = gltf.meshes[mesh].primitives.map(p=>({
            material:gltf.materials[p.material], indices:accessor(p.indices), uv:accessor(p.attributes.TEXCOORD_0),
            positions:accessor(p.attributes.POSITION), normals:accessor(p.attributes.NORMAL),
        }));
        yield {key,extras,data,matrix:origin ? multiply(multiply(origin,yToZ),matrix) : matrix};
    }
}

function* published(node, parent = zToY, placement) {
    const origin = multiply(parent,node.transform ?? identity);
    const path = join(parts,node.content.uri);
    if (node.children) {
        for (const child of node.children) yield* published(child,origin,placement);
    } else if (path.endsWith(".json")) {
        yield* published(JSON.parse(readFileSync(path)).root,origin,node.extras.placement ?? placement);
    } else {
        yield* elements(path,placement,origin);
    }
}

function* output() {
    const manifest = join(parts,"tileset.json");
    if (existsSync(manifest)) yield* published(JSON.parse(readFileSync(manifest)).root);
    else for (const path of readdirSync(parts).filter(p=>p.endsWith(".glb"))) yield* elements(join(parts,path));
}

const source = new Map();
for (const e of elements(file)) {
    assert.ok(!source.has(e.key),"duplicate source "+e.key);
    source.set(e.key,e);
}
const count = source.size;
let vertices=0, triangles=0, positionError=0, normalError=0;
for (const e of output()) {
    const orig = source.get(e.key);
    assert.ok(orig,e.key);
    source.delete(e.key);
    assert.deepEqual(e.extras,orig.extras);
    assert.equal(e.data.length,orig.data.length);
    const m=e.matrix;
    const base=orig.matrix;
    // Revit family and link transforms are conformal, including reflections.
    const scale=Math.hypot(m[0],m[1],m[2]);
    const baseScale=Math.hypot(base[0],base[1],base[2]);
    for (const [i,p] of e.data.entries()) {
        const a=orig.data[i];
        assert.deepEqual(p.material,a.material);
        assert.deepEqual(p.uv,a.uv);
        assert.deepEqual(p.indices,a.indices);
        assert.equal(p.positions.length,a.positions.length);
        triangles+=a.indices.length/3;
        vertices+=a.positions.length/3;
        for (let j=0;j<p.positions.length;j+=3) {
            for (let k=0;k<3;k++) {
                const project = (t,v)=>t[k]*v[j]+t[k+4]*v[j+1]+t[k+8]*v[j+2];
                positionError=Math.max(positionError,Math.abs(
                    (project(m,p.positions)+m[12+k])-(project(base,a.positions)+base[12+k])));
                normalError=Math.max(normalError,Math.abs(
                    project(m,p.normals)/scale-project(base,a.normals)/baseScale));
            }
        }
    }
}
assert.equal(source.size,0,"missing elements");
console.log(JSON.stringify({count,vertices,triangles,positionError,normalError}));
assert.ok(positionError<=tolerance && normalError<=1e-5);
