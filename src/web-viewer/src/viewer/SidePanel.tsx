import { useViewerStore } from "../store";
import type { SceneManager } from "./SceneManager";
import { PropertyPanel } from "./PropertyPanel";
import { LayerPanel } from "./LayerPanel";
import {
  IconChevronLeft,
  IconChevronRight,
  IconLayers,
  IconProperties,
} from "./Icons";

interface Props {
  sceneManager: SceneManager | null;
}

export function SidePanel({ sceneManager }: Props) {
  const hasModel = useViewerStore((s) => s.hasModel);
  const selected = useViewerStore((s) => s.selected);
  const layers = useViewerStore((s) => s.layers);
  const sidebarOpen = useViewerStore((s) => s.sidebarOpen);
  const sidebarTab = useViewerStore((s) => s.sidebarTab);
  const setSidebarOpen = useViewerStore((s) => s.setSidebarOpen);
  const setSidebarTab = useViewerStore((s) => s.setSidebarTab);

  if (!hasModel) return null;

  const hasLayers = layers.length > 0;
  const activeTab =
    sidebarTab === "layers" && !hasLayers ? "properties" : sidebarTab;

  if (!sidebarOpen) {
    return (
      <button
        type="button"
        className="glass-panel sidebar-collapsed-toggle"
        title="展开检查器面板"
        onClick={() => setSidebarOpen(true)}
      >
        <IconChevronLeft size={14} />
        <IconProperties size={14} />
        <span>{hasLayers ? `属性 / 图层 (${layers.length})` : "属性"}</span>
        {selected && <span className="tab-dot" />}
      </button>
    );
  }

  return (
    <aside className="glass-panel sidebar" aria-label="模型检查器">
      <div className="sidebar-header">
        <div className="sidebar-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "properties"}
            className={`sidebar-tab ${activeTab === "properties" ? "active" : ""}`}
            onClick={() => setSidebarTab("properties")}
          >
            <IconProperties size={14} />
            <span>属性</span>
            {selected && <span className="tab-dot" />}
          </button>
          {hasLayers && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "layers"}
              className={`sidebar-tab ${activeTab === "layers" ? "active" : ""}`}
              onClick={() => setSidebarTab("layers")}
            >
              <IconLayers size={14} />
              <span>图层</span>
              <span className="tab-count">({layers.length})</span>
            </button>
          )}
        </div>
        <button
          type="button"
          className="btn-ghost btn-icon"
          title="收起右侧面板"
          aria-label="收起右侧面板"
          onClick={() => setSidebarOpen(false)}
        >
          <IconChevronRight size={15} />
        </button>
      </div>

      <div className="sidebar-body">
        {activeTab === "layers" ? (
          <LayerPanel sceneManager={sceneManager} />
        ) : (
          <PropertyPanel sceneManager={sceneManager} />
        )}
      </div>
    </aside>
  );
}
