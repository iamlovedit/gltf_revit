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

export type LoadStage = "idle" | "fetching" | "parsing" | "building";

export interface ModelMeta {
  schemaVersion?: string;
  unit?: string;
  source?: string;
  originalUnit?: string;
}

export interface LoadedGlb {
  gltf: GLTF;
  meta: ModelMeta | null;
}

export interface LoadOptions {
  onProgress?: (ratio: number) => void;
  onStage?: (stage: LoadStage) => void;
  signal?: AbortSignal;
}

function createAbortError(): Error {
  const err = new Error("加载已取消");
  err.name = "AbortError";
  return err;
}

function extractModelMeta(gltf: GLTF): ModelMeta | null {
  const parserJson = (
    gltf.parser as unknown as {
      json?: { extras?: Record<string, unknown> };
    }
  )?.json;
  const candidates = [
    parserJson?.extras,
    gltf.userData as Record<string, unknown> | undefined,
    gltf.scene.userData as Record<string, unknown> | undefined,
  ];

  for (const extras of candidates) {
    if (!extras || typeof extras !== "object") continue;
    const source = typeof extras.source === "string" ? extras.source : undefined;
    const unit = typeof extras.unit === "string" ? extras.unit : undefined;
    const schemaVersion =
      typeof extras.schemaVersion === "string"
        ? extras.schemaVersion
        : undefined;
    const originalUnit =
      typeof extras.originalUnit === "string" ? extras.originalUnit : undefined;
    if (source || unit || schemaVersion || originalUnit) {
      return { source, unit, schemaVersion, originalUnit };
    }
  }
  return null;
}

// Streams the response body so a progress bar updates smoothly while the
// transfer is in flight, then hands the assembled ArrayBuffer to
// GLTFLoader.parseAsync. Per specs/frontend.md, progress never reaches 100%
// until parseAsync resolves successfully.
export async function loadGlb(
  url: string,
  opts: LoadOptions = {},
): Promise<LoadedGlb> {
  if (opts.signal?.aborted) throw createAbortError();

  opts.onStage?.("fetching");
  const res = await fetch(url, { signal: opts.signal });
  if (!res.ok) throw new Error(`读取文件失败（HTTP ${res.status}）`);
  if (!res.body) throw new Error("当前浏览器不支持流式读取响应体");

  const total = Number(res.headers.get("Content-Length") ?? 0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (opts.signal?.aborted) throw createAbortError();
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (opts.onProgress) {
          if (total > 0) {
            // Map streaming transfer into [0, 0.92] so 100% is reserved
            // strictly for successful GLTFLoader.parseAsync completion.
            opts.onProgress(Math.min(0.92, (received / total) * 0.92));
          } else {
            opts.onProgress(Math.min(0.92, received / (received + 1_000_000)));
          }
        }
      }
    }
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }

  if (opts.signal?.aborted) throw createAbortError();
  if (received === 0) throw new Error("文件内容为空，无法解析为 GLB 模型");

  const buffer = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    buffer.set(c, offset);
    offset += c.byteLength;
  }

  opts.onStage?.("parsing");
  opts.onProgress?.(0.95);

  const gltf = await getLoader().parseAsync(buffer.buffer, "");
  if (opts.signal?.aborted) throw createAbortError();

  // Only report 100% once GLTFLoader.parseAsync has succeeded.
  opts.onProgress?.(1);

  // GLTFLoader puts extras on the parent node only. For DWG-sourced glbs the
  // Mesh / LineSegments live as children of a layer node, so propagate
  // layer / layerColor down to drawable descendants while preserving node-level
  // attributes for upward lookup during picking.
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

  return {
    gltf,
    meta: extractModelMeta(gltf),
  };
}
