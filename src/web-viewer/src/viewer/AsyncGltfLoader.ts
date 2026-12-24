import * as THREE from "three";
import { GLTFLoader, GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";

let cachedLoader: GLTFLoader | null = null;

function getLoader(): GLTFLoader {
  if (cachedLoader) return cachedLoader;
  const draco = new DRACOLoader();
  draco.setDecoderPath("/draco/");
  draco.setDecoderConfig({ type: "wasm" });
  draco.setWorkerLimit(
    Math.max(1, Math.min(4, navigator.hardwareConcurrency ?? 2)),
  );
  cachedLoader = new GLTFLoader().setDRACOLoader(draco);
  return cachedLoader;
}

export interface LoadOptions {
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
}

// Reserve the last 5% for parsing and Draco decoding. Even a complete
// transfer can still fail to parse, or be superseded by another file.
const READ_PROGRESS_LIMIT = 0.95;

export async function loadGlb(
  url: string,
  opts: LoadOptions = {},
): Promise<GLTF> {
  const res = await fetch(url, { signal: opts.signal });
  if (!res.ok) throw new Error(`读取文件失败（HTTP ${res.status}）`);
  if (!res.body) throw new Error("无法读取文件内容");

  const total = Number(res.headers.get("Content-Length") ?? 0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    opts.signal?.throwIfAborted();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      const progress = total > 0
        ? (received / total) * READ_PROGRESS_LIMIT
        : received / (received + 1_000_000);
      opts.onProgress?.(Math.min(READ_PROGRESS_LIMIT, progress));
    }
  }

  const buffer = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    buffer.set(c, offset);
    offset += c.byteLength;
  }

  const gltf = await getLoader().parseAsync(buffer.buffer, "");
  opts.signal?.throwIfAborted();

  // GLTFLoader puts extras on the parent node only. For DWG-sourced glbs the
  // Mesh / LineSegments live as children of a layer node, so the layer name
  // would be invisible to picking and to per-object filters. Walk the scene
  // and propagate the layer/layerColor down to drawable descendants.
  gltf.scene.traverse((obj) => {
    const data = obj.userData as Record<string, unknown>;
    if (!data || data.layer) return;
    let p: THREE.Object3D | null = obj.parent;
    while (p) {
      const pd = p.userData as Record<string, unknown> | undefined;
      if (pd?.layer) {
        data.layer = pd.layer;
        if (pd.layerColor) data.layerColor = pd.layerColor;
        break;
      }
      p = p.parent;
    }
  });

  opts.onProgress?.(1);
  return gltf;
}
