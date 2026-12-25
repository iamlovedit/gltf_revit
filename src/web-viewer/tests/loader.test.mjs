import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createServer } from "vite";

// Load the application's TypeScript with its existing Vite toolchain.
const server = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const { loadGlb } = await server.ssrLoadModule("/src/viewer/AsyncGltfLoader.ts");
const { resolveExtras } = await server.ssrLoadModule("/src/viewer/Viewer.tsx");
const { useViewerStore } = await server.ssrLoadModule("/src/store.ts");
globalThis.navigator ??= { hardwareConcurrency: 2 };

function makeGlb(elementId) {
    const json = JSON.stringify({
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ extras: { elementId }, children: [1] }, {}],
    });
    const bytes = Buffer.alloc(20 + Math.ceil(json.length / 4) * 4, 0x20);
    bytes.write("glTF");
    bytes.writeUInt32LE(2, 4);
    bytes.writeUInt32LE(bytes.length, 8);
    bytes.writeUInt32LE(bytes.length - 20, 12);
    bytes.write("JSON", 16);
    bytes.write(json, 20);
    return bytes;
}

const id = "9007199254740993";
const glb = makeGlb(id);
for (const length of [glb.length, undefined, 1]) {
    test(`only parsed files reach 100% (Content-Length ${length})`, async (t) => {
        const headers = length ? { "Content-Length": String(length) } : {};
        t.mock.method(globalThis, "fetch", async () => new Response(glb, { headers }));
        const progress = [];
        const { gltf: { scene } } = await loadGlb("model.glb", { onProgress: p => progress.push(p) });
        assert.ok(progress.length >= 2);
        assert.ok(progress.slice(0, -1).every(p => p > 0 && p <= 0.95));
        assert.equal(progress.at(-1), 1);
        assert.equal(resolveExtras(scene.children[0].children[0]).elementId, id);
    });
}

test("only exact legacy numeric IDs are displayed", () => {
    const read = elementId => resolveExtras({ userData: { elementId } }).elementId;
    assert.equal(read(123), "123");
    assert.equal(read(Number(id)), undefined);
});

test("corrupt data cannot report completion", async (t) => {
    t.mock.method(globalThis, "fetch", async () =>
        new Response("broken", { headers: { "Content-Length": "6" } }));
    const progress = [];
    await assert.rejects(loadGlb("broken.glb", { onProgress: p => progress.push(p) }));
    assert.ok(progress.length > 0 && Math.max(...progress) <= 0.95);
});

test("an aborted parse cannot finish a replacement load", async (t) => {
    const controller = new AbortController();
    const progress = [];
    t.mock.method(globalThis, "fetch", async () => new Response(glb));
    const parse = GLTFLoader.prototype.parseAsync;
    t.mock.method(GLTFLoader.prototype, "parseAsync", async function (...args) {
        const result = await parse.apply(this, args);
        controller.abort();
        return result;
    });
    await assert.rejects(loadGlb("old.glb", {
        signal: controller.signal,
        onProgress: p => progress.push(p),
    }), { name: "AbortError" });
    assert.ok(!progress.includes(1));
});

test("HTTP failures include status and a retry resets stale state", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
    const state = useViewerStore.getState;
    state().beginLoad();
    await assert.rejects(loadGlb("model.glb"), /HTTP 503/);
    state().finishLoad("HTTP 503");
    assert.equal(state().error, "HTTP 503");
    assert.equal(state().loading, false);
    state().setSelected({ elementId: id });
    state().setLayers([{ name: "old" }]);
    state().beginLoad();
    assert.equal(state().error, null);
    assert.equal(state().selected, null);
    assert.deepEqual(state().layers, []);
    assert.equal(state().progress, 0);
    assert.equal(state().loading, true);
    state().finishLoad();
});
