import { useEffect, useRef } from "react";
import * as THREE from "three";
import { SceneManager } from "./SceneManager";
import { loadGlb } from "./AsyncGltfLoader";
import { useViewerStore, ElementProps } from "../store";

interface Props {
  url: string | null;
  loadNonce: number;
  onReady?: (mgr: SceneManager | null) => void;
  onRegisterAbort?: (abort: (() => void) | null) => void;
}

export function Viewer({ url, loadNonce, onReady, onRegisterAbort }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const managerRef = useRef<SceneManager | null>(null);
  const setProgress = useViewerStore((s) => s.setProgress);
  const setLoading = useViewerStore((s) => s.setLoading);
  const setLoadStage = useViewerStore((s) => s.setLoadStage);
  const setHasModel = useViewerStore((s) => s.setHasModel);
  const setModelMeta = useViewerStore((s) => s.setModelMeta);
  const setSelected = useViewerStore((s) => s.setSelected);
  const setHiddenCount = useViewerStore((s) => s.setHiddenCount);
  const setLayers = useViewerStore((s) => s.setLayers);
  const setCameraMode = useViewerStore((s) => s.setCameraMode);
  const resetModelState = useViewerStore((s) => s.resetModelState);

  useEffect(() => {
    if (!containerRef.current) return;
    const mgr = new SceneManager(containerRef.current);
    mgr.onPick((obj) => setSelected(obj ? resolveExtras(obj) : null));
    mgr.onStats(useViewerStore.getState().setStats);
    mgr.onHiddenChange((n) => setHiddenCount(n));
    mgr.onCameraModeChange((mode) => setCameraMode(mode));
    managerRef.current = mgr;
    onReady?.(mgr);
    return () => {
      onReady?.(null);
      mgr.dispose();
      managerRef.current = null;
    };
    // onReady intentionally excluded so fresh identities never recreate WebGL context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setSelected, setHiddenCount, setCameraMode]);

  useEffect(() => {
    const mgr = managerRef.current;
    if (!mgr) return;
    if (!url) {
      mgr.clearModel();
      resetModelState();
      setLoading(false);
      setLoadStage("idle");
      setProgress(0);
      return;
    }

    const ctl = new AbortController();
    const tracing = new URLSearchParams(window.location.search).get("trace") === "1";
    const mark = (name:string) => { if (tracing) performance.mark("viewer-" + name); };
    let cancelled = false;

    const cancelCurrent = () => {
      cancelled = true;
      ctl.abort();
    };
    onRegisterAbort?.(cancelCurrent);

    (async () => {
      mgr.clearModel();
      useViewerStore.getState().beginLoad();
      mark("open");
      let failure: string | undefined;
      try {
        if (!url.startsWith("blob:")) {
          await mgr.openTiles(url, (stats) => {
            if (!cancelled) useViewerStore.getState().setStreaming(stats);
          });
          if (cancelled) return;
          setModelMeta({ source: "3D Tiles 1.1", unit: "meter" });
          if (mgr.stream?.meta.datasetId) useViewerStore.getState().setFileInfo(mgr.stream.meta.datasetId,null);
          setLayers(mgr.getLayers());
          setHasModel(true);
          return;
        }
        const { gltf, meta } = await loadGlb(url, {
          signal: ctl.signal,
          onProgress: (p) => {
            if (!cancelled) setProgress(p);
          },
          onStage: (stage) => {
            if (!cancelled) { mark(stage); setLoadStage(stage); }
          },
        });
        if (cancelled) return;

        setLoadStage("building");
        mark("building");
        await mgr.addGltfProgressively(gltf, () => cancelled);
        if (cancelled) return;

        setModelMeta(meta);
        mark("mounted");
        setHasModel(true);
        setLayers(mgr.getLayers());
      } catch (err) {
        const isAbort =
          cancelled ||
          (err instanceof Error && err.name === "AbortError");
        if (!isAbort) {
          const msg =
            err instanceof Error
              ? err.message
              : "解析 GLB 文件时发生未知错误";
          console.error(err);
          mgr.clearModel();
          setHasModel(false);
          failure = `模型加载失败：${msg}`;
          useViewerStore.getState().setStreaming(null);
        }
      } finally {
        if (!cancelled) {
          useViewerStore.getState().finishLoad(failure);
        }
      }
    })();

    return () => {
      cancelled = true;
      ctl.abort();
      onRegisterAbort?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, loadNonce]);

  return <div ref={containerRef} className="viewer-canvas" />;
}

// Walks up the scene graph combining glTF extras (GLTFLoader maps `extras` to
// `object.userData`). Supports Revit elements (elementId / parameters),
// AutoCAD block instances (handle / layer / xdata / extDict), and AutoCAD
// layer buckets (layer / layerColor / entities).
export function resolveExtras(target: THREE.Object3D): ElementProps | null {
  let obj: THREE.Object3D | null = target;
  let merged: ElementProps | null = null;

  while (obj) {
    const data = obj.userData as Record<string, unknown> | undefined;
    if (
      data &&
      (data.elementId !== undefined ||
        data.parameters !== undefined ||
        data.handle !== undefined ||
        data.entities !== undefined ||
        data.layer !== undefined)
    ) {
      const dwgParams = buildDwgParameters(data);
      const revitParams = isPlainObject(data.parameters)
        ? (data.parameters as Record<string, unknown>)
        : undefined;
      const entities = Array.isArray(data.entities)
        ? (data.entities.filter(isPlainObject) as Record<string, unknown>[])
        : undefined;

      const candidate: ElementProps = {
        placement: typeof data.placement === "string" ? data.placement : undefined,
        elementId:
          typeof data.elementId === "string"
            ? data.elementId
            : Number.isSafeInteger(data.elementId) ? String(data.elementId) : undefined,
        handle: typeof data.handle === "string" ? data.handle : undefined,
        category: typeof data.category === "string" ? data.category : undefined,
        family: typeof data.family === "string" ? data.family : undefined,
        type:
          typeof data.type === "string"
            ? data.type
            : typeof data.entityType === "string"
              ? data.entityType
              : undefined,
        layer: typeof data.layer === "string" ? data.layer : undefined,
        layerColor: Array.isArray(data.layerColor)
          ? (data.layerColor as [number, number, number])
          : undefined,
        parameters: revitParams ?? dwgParams,
        entities,
      };

      if (!merged) {
        merged = candidate;
      } else {
        // Fill missing metadata from parent layer/group node (e.g. entities on
        // the DWG layer node when clicking a child mesh/line primitive).
        merged = {
          placement: merged.placement ?? candidate.placement,
          elementId: merged.elementId ?? candidate.elementId,
          handle: merged.handle ?? candidate.handle,
          category: merged.category ?? candidate.category,
          family: merged.family ?? candidate.family,
          type: merged.type ?? candidate.type,
          layer: merged.layer ?? candidate.layer,
          layerColor: merged.layerColor ?? candidate.layerColor,
          parameters: merged.parameters ?? candidate.parameters,
          entities: merged.entities ?? candidate.entities,
        };
      }

      // Stop climbing once we reached an entity or layer node with full info.
      if (
        merged.elementId !== undefined ||
        merged.handle !== undefined ||
        merged.entities !== undefined
      ) {
        break;
      }
    }
    obj = obj.parent;
  }
  return merged;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function buildDwgParameters(
  data: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const keys = [
    "linetype",
    "lineweight",
    "color",
    "colorIndex",
    "xdata",
    "extDict",
  ];
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (data[k] !== undefined && data[k] !== null && data[k] !== "") {
      out[k] = data[k];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
