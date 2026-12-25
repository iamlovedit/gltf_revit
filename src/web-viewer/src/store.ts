import { create } from "zustand";
import type { StreamStats } from "./engine/StreamingEngine";
import type {
  CameraMode,
  RenderStats,
  ViewportBg,
} from "./viewer/SceneManager";
import type { LoadStage, ModelMeta } from "./viewer/AsyncGltfLoader";

export type { CameraMode, LoadStage, ModelMeta, RenderStats, ViewportBg };

export type SidebarTab = "properties" | "layers";

export interface ElementProps {
  placement?: string;
  elementId?: string;
  handle?: string;
  category?: string;
  family?: string;
  type?: string;
  layer?: string;
  layerColor?: [number, number, number];
  parameters?: Record<string, unknown>;
  entities?: Record<string, unknown>[];
}

export interface LayerInfo {
  name: string;
  color?: [number, number, number];
}

interface ViewerState {
  hasModel: boolean;
  fileName: string | null;
  fileSize: number | null;
  modelMeta: ModelMeta | null;
  progress: number;
  loading: boolean;
  loadStage: LoadStage;
  error: string | null;
  selected: ElementProps | null;
  stats: RenderStats | null;
  streaming: StreamStats | null;
  sectionBoxEnabled: boolean;
  sectionBoxFrameVisible: boolean;
  wireframeEnabled: boolean;
  cameraMode: CameraMode;
  viewportBg: ViewportBg;
  hiddenCount: number;
  layers: LayerInfo[];
  layerVisibility: Record<string, boolean>;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  perfExpanded: boolean;
  helpOpen: boolean;

  setFileInfo: (name: string | null, size: number | null) => void;
  setHasModel: (b: boolean) => void;
  setModelMeta: (meta: ModelMeta | null) => void;
  setProgress: (p: number) => void;
  setLoading: (b: boolean) => void;
  setLoadStage: (stage: LoadStage) => void;
  setError: (err: string | null) => void;
  setSelected: (p: ElementProps | null) => void;
  setStats: (s: RenderStats) => void;
  setStreaming: (s: StreamStats | null) => void;
  beginLoad: () => void;
  finishLoad: (error?: string) => void;
  setSectionBoxEnabled: (b: boolean) => void;
  setSectionBoxFrameVisible: (b: boolean) => void;
  setWireframeEnabled: (b: boolean) => void;
  setCameraMode: (m: CameraMode) => void;
  setViewportBg: (bg: ViewportBg) => void;
  setHiddenCount: (n: number) => void;
  setLayers: (layers: LayerInfo[]) => void;
  setLayerVisibility: (name: string, visible: boolean) => void;
  setAllLayersVisibility: (visible: boolean) => void;
  isolateLayerVisibility: (name: string) => void;
  setSidebarOpen: (open: boolean) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  setPerfExpanded: (expanded: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  resetModelState: () => void;
}

export const useViewerStore = create<ViewerState>((set, get) => ({
  hasModel: false,
  fileName: null,
  fileSize: null,
  modelMeta: null,
  progress: 0,
  loading: false,
  loadStage: "idle",
  error: null,
  selected: null,
  stats: null,
  streaming: null,
  sectionBoxEnabled: false,
  sectionBoxFrameVisible: true,
  wireframeEnabled: false,
  cameraMode: "perspective",
  viewportBg: "dark",
  hiddenCount: 0,
  layers: [],
  layerVisibility: {},
  sidebarOpen: false,
  sidebarTab: "properties",
  perfExpanded: true,
  helpOpen: false,

  setFileInfo: (fileName, fileSize) => set({ fileName, fileSize }),
  setHasModel: (hasModel) => set({ hasModel }),
  setModelMeta: (modelMeta) => set({ modelMeta }),
  setProgress: (progress) => set({ progress }),
  setLoading: (loading) => set({ loading }),
  setLoadStage: (loadStage) => set({ loadStage }),
  setError: (error) => set({ error }),
  setSelected: (selected) =>
    set({
      selected,
      ...(selected ? { sidebarOpen: true, sidebarTab: "properties" as const } : {}),
    }),
  setStats: (stats) => set({ stats }),
  setStreaming: (streaming) => set({ streaming }),
  beginLoad: () => {
    get().resetModelState();
    set({ loading: true, progress: 0, loadStage: "fetching" });
  },
  finishLoad: (error) => set({ loading: false, loadStage: "idle", error: error ?? null }),
  setSectionBoxEnabled: (sectionBoxEnabled) => set({ sectionBoxEnabled }),
  setSectionBoxFrameVisible: (sectionBoxFrameVisible) =>
    set({ sectionBoxFrameVisible }),
  setWireframeEnabled: (wireframeEnabled) => set({ wireframeEnabled }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setViewportBg: (viewportBg) => set({ viewportBg }),
  setHiddenCount: (hiddenCount) => set({ hiddenCount }),
  setLayers: (layers) =>
    set((s) => ({
      layers,
      layerVisibility: Object.fromEntries(layers.map((l) => [l.name, true])),
      ...(layers.length > 0
        ? { sidebarOpen: true, sidebarTab: "layers" }
        : {
            sidebarTab: s.sidebarTab === "layers" ? "properties" : s.sidebarTab,
          }),
    })),
  setLayerVisibility: (name, visible) =>
    set((s) => ({
      layerVisibility: { ...s.layerVisibility, [name]: visible },
    })),
  setAllLayersVisibility: (visible) =>
    set((s) => ({
      layerVisibility: Object.fromEntries(
        s.layers.map((l) => [l.name, visible]),
      ),
    })),
  isolateLayerVisibility: (name) =>
    set((s) => ({
      layerVisibility: Object.fromEntries(
        s.layers.map((l) => [l.name, l.name === name]),
      ),
    })),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),
  setPerfExpanded: (perfExpanded) => set({ perfExpanded }),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  resetModelState: () =>
    set({
      hasModel: false,
      modelMeta: null,
      streaming: null,
      stats: null,
      selected: null,
      sectionBoxEnabled: false,
      sectionBoxFrameVisible: true,
      wireframeEnabled: false,
      hiddenCount: 0,
      layers: [],
      layerVisibility: {},
      error: null,
    }),
}));
