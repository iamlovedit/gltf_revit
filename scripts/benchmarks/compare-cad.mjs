import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { indexRows } from "./index-pages.mjs";

const [single, stream, kind] = process.argv.slice(2);
const read = file=>JSON.parse(readFileSync(file,"utf8"));

function table(dataset) {
    const rows=new Map();
    for (const {term,hit} of indexRows(dataset)) {
        if (!term.startsWith("key/")) continue;
        const key=JSON.stringify(JSON.parse(hit.key).slice(2));
        assert.ok(!rows.has(key),"duplicate key "+key);
        rows.set(key,hit);
    }
    return rows;
}

const before=read(join(single,"build-report.json"));
const after=read(join(stream,"build-report.json"));
for (const k of ["features","lines","triangles"]) assert.equal(after[k],before[k],k);
const source=table(single), current=table(stream);
assert.equal(current.size,before.features);
assert.equal(current.size,source.size);
for (const [key,hit] of current) {
    const original=source.get(key);
    assert.ok(original,key);
    assert.equal(original.layer,hit.layer);
    assert.equal(original.granularity,hit.granularity);
}

if (kind==="blocks") {
    const colors=new Map(), paths=new Set(), dir=join(stream,"tiles");
    for (const file of readdirSync(dir,{recursive:true}).filter(f=>f.endsWith(".glb"))) {
        const bytes=readFileSync(join(dir,file));
        const doc=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)));
        if (doc.extras.proxy) continue;
        assert.equal(doc.extensionsRequired,undefined);
        for (const n of doc.nodes) {
            assert.ok(n.extras.instancePath && !paths.has(n.extras.instancePath));
            paths.add(n.extras.instancePath);
            const p=doc.meshes[n.mesh].primitives[0];
            assert.equal(p.mode,1);
            const color=doc.materials[p.material].name;
            colors.set(color,(colors.get(color)??0)+1);
            // Index bounds give world centres, independent of the local tile origin.
            const hit=current.get(JSON.stringify([n.extras.instancePath,n.extras.handle]));
            const column=Math.round((hit.bounds[0]+hit.bounds[3])/10);
            assert.equal(color,column%2===0 ? "color_255_0_0" : "color_0_255_0");
        }
    }
    assert.equal(paths.size,12000);
    assert.equal(colors.get("color_255_0_0"),6000);
    assert.equal(colors.get("color_0_255_0"),6000);
}
console.log(JSON.stringify({features:current.size,lines:after.lines,triangles:after.triangles}));
