import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readPage } from './index-pages.mjs'

const root = process.argv[2]
const edit = readFileSync(join(root, 'edited.txt'), 'utf8').trim()
const rows = readFileSync(join(root, 'times.csv'), 'utf8').trim().split(/\r?\n/).slice(1)
const median = a => a.sort((x,y) => x-y)[a.length >> 1]
const groups = new Map()
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const digest = (...items) => {
    const hash = createHash('sha256')
    for (const item of items) hash.update(item)
    return hash.digest('hex')
}
function check(name) {
    const folder = join(root, name + '.tiles')
    const build = json(join(folder, 'build-report.json'))
    const report = json(join(folder, 'export-report.json'))
    const tiles = new Map()
    const keys = new Set()
    const indexed = new Map()
    const local = new Map()
    let edited
    for (const path of readdirSync(folder, { recursive: true }).sort()) {
        if (path.endsWith('.glb')) {
            const bytes = readFileSync(join(folder, path))
            assert.equal(bytes.readUInt32LE(8), bytes.length)
            const end = 20 + bytes.readUInt32LE(12)
            const data = JSON.parse(bytes.subarray(20, end))
            const meta = data.extras
            assert.equal(meta.datasetId, build.Dataset)
            assert.equal(meta.revision, build.Revision)
            delete meta.datasetId
            delete meta.revision
            delete meta.documentId
            if (!meta.proxy) for (const node of data.nodes) {
                const x = node.extras
                const parts = JSON.parse(x.featureKey)
                assert.equal(parts[0], build.Dataset)
                assert.equal(parts[1], report.documentId)
                keys.add(x.featureKey)
                local.set(meta.tileId + '/' + x.localFeatureId, x.featureKey)
                x.featureKey = JSON.stringify(parts.slice(2))
                if (parts[3] === edit) edited = [meta.tileId, x]
            }
            // Compare every matrix, attribute, material, node, mapping and binary payload.
            tiles.set(meta.tileId, digest(JSON.stringify(data), bytes.subarray(end)))
        } else if ((path.endsWith('.json') || path.endsWith('.bin')) && !path.endsWith('-report.json')) {
            const data = readPage(join(folder, path))
            assert.equal((data.extras ?? data).revision, build.Revision)
            assert.equal((data.extras ?? data).datasetId, build.Dataset)
            for (const { term, hit } of data.data?.rows ?? []) {
                if (term.startsWith("key/")) indexed.set(hit.key,hit)
                if (hit.id === edit) edited = hit.bounds
            }
        }
    }
    assert.ok(edited)
    assert.equal(keys.size, build.features)
    assert.equal(indexed.size,keys.size)
    const v2 = json(join(folder,"index/root.json")).version === 2
    const ranges = new Map()
    for (const [key,hit] of indexed) {
        assert.ok(keys.has(key))
        if (v2) assert.equal(local.get(hit.tile + '/' + hit.local), key)
        ranges.set(JSON.stringify(JSON.parse(key).slice(2)),{...hit,key:undefined})
    }
    assert.equal(tiles.size, build.leafCount + build.proxyCount)
    return { tiles, keys, build, report, edited, ranges }
}
for (const row of rows) {
    const [name, ms] = row.split(',')
    if (name === 'warmup') continue
    const key = name.replace(/\d+$/, '')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(+ms)
    if (key === 'stop') assert.ok(!existsSync(join(root, name + '.tiles')))
}
for (let i = 1; i <= groups.get('cold').length; i++) {
    const full = check('full'+i)
    const cold = check('cold'+i)
    const repeat = check('repeat'+i)
    const resume = check('resume'+i)
    const partial = check('partial'+i)
    const changed = check('changed'+i)
    assert.deepEqual(cold.tiles, full.tiles, 'initial geometry or properties changed')
    assert.deepEqual(repeat.tiles, cold.tiles)
    assert.deepEqual(resume.tiles, cold.tiles)
    assert.deepEqual(partial.tiles, changed.tiles, 'incremental and clean rebuild differ')
    assert.deepEqual(partial.ranges, changed.ranges, 'incremental and clean indexes differ')
    assert.notDeepEqual(partial.tiles, cold.tiles)
    assert.deepEqual(partial.keys, cold.keys)
    assert.equal(repeat.build.Revision, cold.build.Revision)
    assert.notEqual(partial.build.Revision, cold.build.Revision)
    assert.equal(repeat.report.reusedParts, cold.report.parts)
    assert.ok(repeat.report.reusedDataset)
    assert.ok(resume.report.resumedParts > 0)
    assert.equal(partial.report.rebuiltParts, 1)
    if (i === 1) {
        const cache = join(root, 'cache1')
        let storage = 0
        for (const file of readdirSync(cache, { recursive: true })) {
            const entry = statSync(join(cache, file))
            if (entry.isFile()) storage += entry.size
        }
        console.log({ edit, features: cold.build.features, cacheBytes: storage, parts: cold.report.parts,
            templates: cold.report.newTemplates, crossBatch: cold.report.crossBatchMeshes,
            mergedInLeaves: cold.build.sharedMeshes, resumed: resume.report.resumedParts,
            reusedGroups: partial.build.reusedGroups, rebuiltGroups: partial.build.rebuiltGroups,
            reusedInEdit: partial.report.previousMeshes, skipped: cold.report.examples })
    }
}
for (const [label, times] of groups) {
    const reports = times.map((_, i) => label === 'stop' ? {} :
        json(join(root, label+(i+1)+'.tiles', 'export-report.json')))
    console.log(label, { medianMs: median(times), captureMs: median(reports.map(x => x.captureMs)),
        processingMs: median(reports.map(x => x.processingMs)), trials: times.length })
}
