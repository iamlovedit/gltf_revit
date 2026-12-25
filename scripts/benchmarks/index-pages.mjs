import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { decodeLeaf } from "../../src/web-viewer/src/engine/IndexCodec.mjs";

export function readPage(path) {
    const data = readFileSync(path);
    return path.endsWith(".bin")
        ? decodeLeaf(gunzipSync(data, {maxOutputLength:2_000_000}), Number(basename(path, ".bin")))
        : JSON.parse(data);
}

export function* indexRows(dataset) {
    const root = join(dataset, "index/pages");
    const pageNumber = name => parseInt(basename(name),10);
    const files = readdirSync(root, {recursive:true}).filter(x=>/\.(json|bin)$/.test(x))
        .sort((a,b) => pageNumber(a)-pageNumber(b));
    for (const file of files) yield* readPage(join(root,file)).data.rows ?? [];
}
