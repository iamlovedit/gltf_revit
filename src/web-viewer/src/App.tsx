import { useCallback, useEffect, useRef, useState } from "react";
import { Viewer } from "./viewer/Viewer";
import { TileAddress, TileControls, tilesUrl } from "./viewer/TileControls";
import { SidePanel } from "./viewer/SidePanel";
import { PerformanceOverlay } from "./viewer/PerformanceOverlay";
import { BottomToolbar } from "./viewer/BottomToolbar";
import { ViewCube } from "./viewer/ViewCube";
import { HelpModal } from "./viewer/HelpModal";
import { SceneManager, StandardView, ViewportBg } from "./viewer/SceneManager";
import { useViewerStore } from "./store";
import {
  IconAlert,
  IconClose,
  IconFolderOpen,
  IconHelp,
  IconTheme,
  IconUpload,
} from "./viewer/Icons";

const STAGE_TEXT = {
  idle: "",
  fetching: "正在读取文件…",
  parsing: "正在解析与解码几何…",
  building: "正在渐进构建场景…",
} as const;

const BG_ORDER: ViewportBg[] = ["dark", "slate", "light"];
const BG_LABELS: Record<ViewportBg, string> = {
  dark: "深色背景",
  slate: "灰蓝背景",
  light: "浅色背景",
};

const DIGIT_VIEWS: Record<string, StandardView> = {
  "1": "front",
  "2": "back",
  "3": "left",
  "4": "right",
  "5": "top",
  "6": "bottom",
  "7": "iso",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function App() {
  const [url, setUrl] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [sceneManager, setSceneManager] = useState<SceneManager | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [addressOpen, setAddressOpen] = useState(false);
  const tiles = !!url && !url.startsWith("blob:");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortLoadRef = useRef<(() => void) | null>(null);
  const urlRef = useRef<string | null>(null);
  const dragDepthRef = useRef(0);

  const hasModel = useViewerStore((s) => s.hasModel);
  const fileName = useViewerStore((s) => s.fileName);
  const fileSize = useViewerStore((s) => s.fileSize);
  const modelMeta = useViewerStore((s) => s.modelMeta);
  const loading = useViewerStore((s) => s.loading);
  const loadStage = useViewerStore((s) => s.loadStage);
  const progress = useViewerStore((s) => s.progress);
  const error = useViewerStore((s) => s.error);
  const viewportBg = useViewerStore((s) => s.viewportBg);
  const setFileInfo = useViewerStore((s) => s.setFileInfo);
  const setError = useViewerStore((s) => s.setError);
  const setViewportBg = useViewerStore((s) => s.setViewportBg);
  const setHelpOpen = useViewerStore((s) => s.setHelpOpen);

  useEffect(() => {
    urlRef.current = url;
  }, [url]);

  // Revoke any remaining object URL when App unmounts.
  useEffect(() => {
    return () => {
      if (urlRef.current?.startsWith("blob:")) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  const onReady = useCallback((mgr: SceneManager | null) => {
    setSceneManager(mgr);
  }, []);

  const onRegisterAbort = useCallback((abort: (() => void) | null) => {
    abortLoadRef.current = abort;
  }, []);

  const openFile = useCallback(
    (file: File) => {
      if (!file.name.toLowerCase().endsWith(".glb")) {
        setError(`不支持的文件格式「${file.name}」，请选择 .glb 文件。`);
        return;
      }
      setAddressOpen(false);
      if (urlRef.current?.startsWith("blob:")) {
        URL.revokeObjectURL(urlRef.current);
      }
      const nextUrl = URL.createObjectURL(file);
      setError(null);
      setFileInfo(file.name, file.size);
      setUrl(nextUrl);
      setLoadNonce((n) => n + 1);
    },
    [setError, setFileInfo],
  );

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    // Reset value so picking the same file again still triggers onChange.
    e.target.value = "";
    if (!f) return;
    openFile(f);
  };

  const triggerFilePicker = () => {
    fileInputRef.current?.click();
  };

  const openTiles = useCallback((nextUrl: string) => {
    if (urlRef.current?.startsWith("blob:")) URL.revokeObjectURL(urlRef.current);
    setAddressOpen(false);
    const path = new URL(nextUrl).pathname.split("/");
    setFileInfo(path[path.length - 2] || "tileset.json", null);
    setError(null);
    setUrl(nextUrl);
    setLoadNonce(n => n + 1);
  }, [setError, setFileInfo]);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("tileset");
    if (!value) return;
    try {
      openTiles(tilesUrl(value));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [openTiles, setError]);

  const handleCancelLoad = () => {
    abortLoadRef.current?.();
    setAddressOpen(false);
    if (urlRef.current?.startsWith("blob:")) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setUrl(null);
    setFileInfo(null, null);
    useViewerStore.getState().setLoading(false);
    useViewerStore.getState().setLoadStage("idle");
    useViewerStore.getState().setProgress(0);
    setError(null);
  };

  const handleRetry = () => {
    if (!url) return;
    setError(null);
    setLoadNonce((n) => n + 1);
  };

  const handleCycleBg = () => {
    const idx = BG_ORDER.indexOf(viewportBg);
    const next = BG_ORDER[(idx + 1) % BG_ORDER.length];
    setViewportBg(next);
    sceneManager?.setViewportBg(next);
  };

  // Drag & Drop support across the entire viewport.
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes("Files")) return;
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) openFile(file);
  };

  // Global keyboard shortcuts (skipped while typing in input fields).
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

      const state = useViewerStore.getState();

      if (ev.key === "?") {
        ev.preventDefault();
        state.setHelpOpen(!state.helpOpen);
        return;
      }

      if (ev.key === "Escape") {
        if (state.helpOpen) {
          state.setHelpOpen(false);
        } else if (state.selected) {
          sceneManager?.clearSelection();
        }
        return;
      }

      if (!sceneManager || !state.hasModel) return;

      const lower = ev.key.toLowerCase();
      if (DIGIT_VIEWS[ev.key]) {
        ev.preventDefault();
        sceneManager.setStandardView(DIGIT_VIEWS[ev.key]);
        return;
      }

      switch (lower) {
        case "f":
          ev.preventDefault();
          sceneManager.fitToScreen();
          break;
        case "r":
          ev.preventDefault();
          sceneManager.resetView();
          state.setCameraMode("perspective");
          break;
        case "w": {
          ev.preventDefault();
          const next = !state.wireframeEnabled;
          sceneManager.setWireframe(next);
          state.setWireframeEnabled(next);
          break;
        }
        case "p":
        case "o": {
          ev.preventDefault();
          const next =
            lower === "o"
              ? "orthographic"
              : state.cameraMode === "perspective"
                ? "orthographic"
                : "perspective";
          sceneManager.setCameraMode(next);
          state.setCameraMode(next);
          break;
        }
        case "b":
        case "x": {
          ev.preventDefault();
          const next = !state.sectionBoxEnabled;
          if (next) {
            if (sceneManager.enableSectionBox()) {
              state.setSectionBoxEnabled(true);
            }
          } else {
            sceneManager.disableSectionBox();
            state.setSectionBoxEnabled(false);
          }
          break;
        }
        case "h":
          ev.preventDefault();
          if (ev.shiftKey) {
            if (state.hiddenCount > 0) sceneManager.showAll();
          } else if (state.selected) {
            sceneManager.hideSelected();
          }
          break;
        case "i":
          if (state.selected) {
            ev.preventDefault();
            sceneManager.isolateSelected();
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sceneManager]);

  const sourceBadgeClass =
    modelMeta?.source === "Revit"
      ? "badge badge-revit"
      : modelMeta?.source === "AutoCAD"
        ? "badge badge-autocad"
        : "badge badge-neutral";

  return (
    <div
      className="app-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb"
        onChange={onPick}
        style={{ display: "none" }}
      />

      <Viewer
        url={url}
        loadNonce={loadNonce}
        onReady={onReady}
        onRegisterAbort={onRegisterAbort}
      />

      {/* Top-Left File & Viewport Controls */}
      <header className="glass-panel top-bar">
        <button
          type="button"
          className="btn-primary"
          onClick={triggerFilePicker}
        >
          <IconFolderOpen size={15} />
          <span>打开 .glb</span>
        </button>
        {hasModel && <button type="button" className="btn-ghost" aria-expanded={addressOpen}
          onClick={() => setAddressOpen(!addressOpen)}>3D Tiles</button>}

        {fileName && (
          <>
            <div className="top-divider" />
            <div className="file-meta">
              <span className="file-name" title={fileName}>
                {fileName}
              </span>
              {modelMeta?.source && (
                <span className={sourceBadgeClass}>{modelMeta.source}</span>
              )}
              {fileSize !== null && (
                <span className="badge badge-neutral">
                  {formatBytes(fileSize)}
                </span>
              )}
            </div>
          </>
        )}

        <div className="top-divider" />
        <button
          type="button"
          className="btn-ghost btn-icon"
          title={`切换视口背景（当前：${BG_LABELS[viewportBg]}）`}
          aria-label="切换视口背景"
          onClick={handleCycleBg}
        >
          <IconTheme size={15} />
        </button>
        <button
          type="button"
          className="btn-ghost btn-icon"
          title="操作说明与快捷键 (?)"
          aria-label="操作说明与快捷键"
          onClick={() => setHelpOpen(true)}
        >
          <IconHelp size={15} />
        </button>
      </header>

      {addressOpen && hasModel ? <div className="glass-panel tiles-panel">
        <TileAddress initial={tiles ? url! : ""} onOpen={openTiles} />
      </div> : tiles && hasModel && sceneManager &&
        <TileControls key={loadNonce} manager={sceneManager} onClose={handleCancelLoad} />}

      {/* Non-blocking Loading Progress Card */}
      {loading && (
        <div className="glass-panel loading-card" role="status" aria-live="polite">
          <div className="loading-header">
            <span className="loading-stage">
              {tiles ? "正在载入空间目录与首屏…" : STAGE_TEXT[loadStage] || "正在加载…"}
            </span>
            <div className="loading-right">
              {!tiles && <span className="loading-pct">
                {Math.round(progress * 100)}%
              </span>}
              <button
                type="button"
                className="btn-ghost"
                style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                onClick={handleCancelLoad}
              >
                取消
              </button>
            </div>
          </div>
          {!tiles && <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }}
            />
          </div>}
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="error-banner" role="alert">
          <IconAlert size={16} style={{ flexShrink: 0, color: "var(--danger)" }} />
          <div className="error-text">{error}</div>
          {url && !loading && (
            <button
              type="button"
              className="btn-ghost"
              style={{ height: 26, color: "#fecaca" }}
              onClick={handleRetry}
            >
              重试
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-icon"
            style={{ color: "#fecaca" }}
            aria-label="关闭错误提示"
            onClick={() => setError(null)}
          >
            <IconClose size={14} />
          </button>
        </div>
      )}

      {/* Empty State Onboarding */}
      {!hasModel && !loading && (
        <div className="empty-state">
          <div className="glass-panel empty-card">
            <div className="empty-icon-wrap">
              <IconUpload size={26} />
            </div>
            <h2 className="empty-title">打开 BIM 模型</h2>
            <p className="empty-desc">
              拖放 Revit 或 AutoCAD 导出的 GLB 文件，或通过 3D Tiles 按视野加载大型项目。
            </p>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 38, padding: "0 18px", fontSize: 13.5 }}
              onClick={triggerFilePicker}
            >
              <IconFolderOpen size={16} />
              <span>选择本地 .glb 文件</span>
            </button>
            <TileAddress initial={tiles ? url! : ""} onOpen={openTiles}/>
            <div className="empty-hints">
              <span className="empty-hint-chip">左键拖动 · 旋转</span>
              <span className="empty-hint-chip">中 / 右键 · 平移</span>
              <span className="empty-hint-chip">滚轮 · 缩放</span>
              <span className="empty-hint-chip">中键双击 · 重置</span>
            </div>
          </div>
        </div>
      )}

      {/* Global Drag & Drop Overlay */}
      {isDragOver && (
        <div className="drop-overlay">
          <IconUpload size={38} />
          <div className="drop-overlay-title">松开鼠标以加载 .glb 模型</div>
          <div className="drop-overlay-sub">将自动释放当前场景并加载新文件</div>
        </div>
      )}

      <PerformanceOverlay />
      <SidePanel sceneManager={sceneManager} />
      <ViewCube sceneManager={sceneManager} />
      <BottomToolbar sceneManager={sceneManager} />
      <HelpModal />
    </div>
  );
}
