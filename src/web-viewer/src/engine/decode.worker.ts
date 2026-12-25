import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { packScene } from "./TileGeometry";

// Two persistent tile workers, each owning at most two Draco decoders.
const decoder = new DRACOLoader()
    .setDecoderPath(new URL("/draco/", self.location.origin).href)
    .setDecoderConfig({ type: "wasm" })
    .setWorkerLimit(2);
const loader = new GLTFLoader().setDRACOLoader(decoder);

self.onmessage = async ({ data }: MessageEvent<{ id: string; buffer: ArrayBuffer }>) => {
    try {
        const gltf = await loader.parseAsync(data.buffer, "");
        const payload = packScene(gltf.scene, gltf.userData, data.id);
        const buffers = new Set<ArrayBuffer>();
        for (const batch of payload.batches) {
            for (const attr of Object.values(batch.attributes)) buffers.add(attr.array.buffer as ArrayBuffer);
            if (batch.index) buffers.add(batch.index.buffer as ArrayBuffer);
            if (batch.instances) buffers.add(batch.instances.buffer as ArrayBuffer);
            for (const root of batch.tree?.roots ?? []) buffers.add(root);
        }
        self.postMessage({ payload }, { transfer: [...buffers] });
    } catch (e) {
        self.postMessage({ error: e instanceof Error ? e.message : String(e) });
    }
};
