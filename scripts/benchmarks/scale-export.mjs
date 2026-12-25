// Compare two Release processors on identical placement manifests. Always use
// a new directory. Retain every result, including the exact inputs and caches.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { indexRows } from "./index-pages.mjs";

const [directory, oldCli, newCli, trialsArg = "3"] = process.argv.slice(2);
const trials = Number(trialsArg);
if (!newCli || !Number.isInteger(trials) || trials < 1)
    throw Error("scale-export.mjs <new-dir> <baseline-exe> <current-exe> [rounds]");
const root = resolve(directory);
mkdirSync(root);
function run(command, ...args) {
    const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
}
function digest(dir) {
    const hash = createHash("sha256");
    const geometry = createHash("sha256"), hits = createHash("sha256");
    let bytes = 0, indexBytes = 0;
    for (const name of readdirSync(dir, { recursive: true }).sort()) {
        if (!/\.(json|glb|bin)$/.test(name) || name === "build-report.json") continue;
        const data = readFileSync(join(dir, name));
        bytes += data.length;
        hash.update(name).update(data);
        if (name.startsWith("index")) indexBytes += data.length;
        if (name.endsWith(".glb")) geometry.update(name).update(data);
    }
    for (const {term,hit} of indexRows(dir)) hits.update(JSON.stringify([term,hit]));
    return { bytes,indexBytes,sha:hash.digest("hex"),geometry:geometry.digest("hex"),hits:hits.digest("hex") };
}
const seed = join(root, "seed");
run(process.execPath, "scripts/generate-tile-fixture.mjs", seed, "10000");
for (const copies of [100, 1000, 10000]) {
    const list = join(root, copies + ".json");
    run(process.execPath, "scripts/generate-placements.mjs", list, String(copies));
    const reference = {};
    let semantics;
    for (let round = 1; round <= trials; round++) {
        for (const variant of round % 2 ? ["before", "after"] : ["after", "before"]) {
            const cli = resolve(variant === "before" ? oldCli : newCli);
            const base = join(root, [variant, copies, round].join("-"));
            for (const state of ["cold", "warm"]) {
                const dest = base + "-" + state;
                const report = JSON.parse(run(cli, seed, dest, "--dataset", "Campus", "--revision", "r" + copies,
                    "--placements", list, "--cache", base + "-cache"));
                assert.equal(report.features, 10000 * copies);
                assert.equal(report.triangles, 192000 * copies);
                assert.equal(report.placements, copies);
                assert.equal(report.reusedGroups, Number(state === "warm"));
                const output = digest(dest);
                reference[variant] ??= output;
                assert.deepEqual(output, reference[variant], "output changed between rounds");
                const equivalent = [output.geometry,output.hits];
                semantics ??= equivalent;
                assert.deepEqual(equivalent,semantics,"geometry or decoded index differs");
                const row = JSON.stringify({ variant, round, state, ...report, ...output });
                appendFileSync(join(root, "results.jsonl"), row + "\n");
                console.log(variant, copies, round, state, report.elapsedMs, report.peakWorkingSet);
            }
        }
    }
}
