// Exhaustive check for the small CAD block fixtures. Run in the repository root.
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { Matrix4, Vector3, Box3 } from "three";
import { createServer } from "vite";
import { readPage } from "../../../scripts/benchmarks/index-pages.mjs";

const vite = await createServer({
    root:fileURLToPath(new URL("../",import.meta.url)),configFile:false,
    server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true},
});
try {
    const {parseManifest,gltfToTile,placedKey,searchIndex} = await vite.ssrLoadModule("/src/engine/Catalog.ts");
    const read = async url=>readPage(fileURLToPath(url));
    async function collect(folder) {
        const base = pathToFileURL(join(resolve(folder),"tileset.json")).href;
        const {root,meta} = parseManifest(await read(base),base);
        const records = new Map();
        async function visit(tile) {
            if (tile.external) {
                return visit(parseManifest(await read(tile.uri),tile.uri,tile,meta).root);
            }
            if (tile.children.length) {
                for (const child of tile.children) await visit(child);
                return;
            }
            const bytes = readFileSync(fileURLToPath(tile.uri));
            const end = 20+bytes.readUInt32LE(12);
            const doc = JSON.parse(bytes.subarray(20,end));
            assert.equal(doc.extras.tileId,tile.sourceId);
            function accessor(id) {
                const a = doc.accessors[id], view = doc.bufferViews[a.bufferView];
                const offset = bytes.byteOffset + end + 8 + view.byteOffset + (a.byteOffset??0);
                const ArrayType = {5123:Uint16Array,5125:Uint32Array,5126:Float32Array}[a.componentType];
                assert.ok(!view.byteStride);
                return new ArrayType(bytes.buffer,offset,a.count*(a.type==="VEC3"?3:1));
            }
            for (const node of doc.nodes) {
                const matrix = tile.world.clone().multiply(gltfToTile).multiply(new Matrix4().fromArray(node.matrix));
                const {featureKey,localFeatureId,moduleRelative,...extras} = node.extras;
                if (moduleRelative) extras.instancePath = tile.placement + extras.instancePath;
                const key = tile.placement ? placedKey(tile.placement,featureKey) : featureKey;
                const points = [], materials = [];
                for (const p of doc.meshes[node.mesh].primitives) {
                    assert.equal(p.mode,1);
                    const positions = accessor(p.attributes.POSITION);
                    for (const i of accessor(p.indices))
                        points.push(new Vector3().fromArray(positions,i*3).applyMatrix4(matrix));
                    materials.push(doc.materials[p.material]);
                }
                assert.ok(!records.has(key));
                records.set(key,{extras,materials,points,tile:tile.id,local:localFeatureId});
            }
        }
        await visit(root);
        assert.equal(records.size,meta.featureCount);
        const bySource = new Map();
        const lookup = (field,value)=>searchIndex(meta,base,read,field,value,new AbortController().signal);
        for await (const hit of lookup("id","")) {
            const item = records.get(hit.key);
            assert.ok(item);
            assert.equal(hit.tile,item.tile);
            assert.equal(hit.local,item.local);
            const box = new Box3(new Vector3().fromArray(hit.bounds),new Vector3().fromArray(hit.bounds,3));
            box.expandByScalar(1e-5);
            assert.ok(item.points.every(p=>box.containsPoint(p)));
            const id = JSON.stringify([item.extras.instancePath??"",item.extras.handle]);
            assert.ok(!bySource.has(id));
            bySource.set(id,item);
            const exact = await Array.fromAsync(lookup("key",hit.key));
            assert.deepEqual(exact,[hit]);
        }
        assert.equal(bySource.size,records.size);
        return bySource;
    }

    const before = await collect(process.argv[2]), after = await collect(process.argv[3]);
    assert.equal(before.size,after.size);
    let vertices = 0, error = 0;
    for (const [key,item] of before) {
        const other = after.get(key);
        assert.ok(other,key);
        assert.deepEqual(other.extras,item.extras);
        assert.deepEqual(other.materials,item.materials);
        assert.equal(other.points.length,item.points.length);
        for (const [i,v] of item.points.entries()) {
            error = Math.max(error,v.distanceTo(other.points[i]));
            vertices++;
        }
    }
    assert.ok(error < 1e-5);
    console.log(JSON.stringify({features:before.size,vertices,error}));
} finally {
    await vite.close();
}
