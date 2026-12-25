// Compare both formats in index order, keeping one leaf from each input in memory.
import { indexRows } from "./index-pages.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const [before,after] = process.argv.slice(2);
const get = (dir,name) => JSON.parse(readFileSync(join(dir,name),"utf8"));
const a = get(before,"build-report.json"), b = get(after,"build-report.json");
for (const k of ["Dataset","Revision","features","placements","triangles","lines","leafCount","proxyCount","glbBytes"])
    assert.equal(a[k],b[k],k);
const other = indexRows(after);
let rows = 0, keys = 0;
for (const original of indexRows(before)) {
    const next = other.next().value;
    if (JSON.stringify(original)!==JSON.stringify(next)) assert.deepEqual(next,original,"row "+rows);
    if (original.term.startsWith("key/")) keys++;
    rows++;
}
assert.ok(other.next().done);
assert.equal(keys*(a.placements || 1),a.features);
if (a.placements) {
    const placements = dir => get(dir,"index/placements.json").pages
        .flatMap(p=>get(dir,"index/"+p.uri).rows)
        .map(({id,translation,rotation,tile})=>[id,translation,rotation??null,tile]);
    assert.deepEqual(placements(before),placements(after));
}
console.log(JSON.stringify({features:a.features,placements:a.placements,keys,rows}));
