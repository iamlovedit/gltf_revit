import { useMemo, useState } from "react";
import { useViewerStore } from "../store";
import type { SceneManager } from "./SceneManager";
import { IconClose, IconEye, IconEyeOff, IconSearch } from "./Icons";

interface Props {
  sceneManager: SceneManager | null;
}

export function LayerPanel({ sceneManager }: Props) {
  const layers = useViewerStore((s) => s.layers);
  const visibility = useViewerStore((s) => s.layerVisibility);
  const setVisibility = useViewerStore((s) => s.setLayerVisibility);
  const setAllLayersVisibility = useViewerStore(
    (s) => s.setAllLayersVisibility,
  );
  const isolateLayerVisibility = useViewerStore(
    (s) => s.isolateLayerVisibility,
  );
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return layers;
    return layers.filter((l) => l.name.toLowerCase().includes(q));
  }, [layers, query]);

  if (layers.length === 0) {
    return (
      <div className="prop-empty">
        <div>当前模型不包含 AutoCAD 图层信息</div>
      </div>
    );
  }

  const visibleCount = layers.filter((l) => visibility[l.name] !== false).length;
  const allOn = visibleCount === layers.length;

  const handleToggleAll = () => {
    const next = !allOn;
    setAllLayersVisibility(next);
    sceneManager?.setAllLayersVisibility(next);
  };

  const handleIsolate = (name: string) => {
    isolateLayerVisibility(name);
    sceneManager?.isolateLayer(name);
  };

  return (
    <div className="layer-container">
      <div className="panel-search-wrap">
        <span className="panel-search-icon">
          <IconSearch size={13} />
        </span>
        <input
          type="text"
          className="panel-search"
          placeholder="搜索图层名称..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="panel-search-clear"
            aria-label="清空搜索"
            onClick={() => setQuery("")}
          >
            <IconClose size={12} />
          </button>
        )}
      </div>

      <div className="layer-toolbar">
        <span>
          可见 <strong style={{ color: "var(--text-primary)" }}>{visibleCount}</strong> / {layers.length}
        </span>
        <button
          type="button"
          className="btn-ghost"
          style={{ height: 26, padding: "0 8px", fontSize: 11.5 }}
          onClick={handleToggleAll}
        >
          {allOn ? <IconEyeOff size={13} /> : <IconEye size={13} />}
          <span>{allOn ? "全部隐藏" : "全部显示"}</span>
        </button>
      </div>

      <div className="layer-list">
        {filtered.length === 0 ? (
          <div
            style={{
              fontSize: 12,
              color: "var(--text-muted)",
              padding: "16px 6px",
              textAlign: "center",
            }}
          >
            未找到匹配的图层
          </div>
        ) : (
          filtered.map((l) => {
            const on = visibility[l.name] !== false;
            return (
              <div
                key={l.name}
                className={`layer-row ${on ? "" : "is-hidden"}`}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flex: 1,
                    minWidth: 0,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    className="layer-checkbox"
                    checked={on}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setVisibility(l.name, next);
                      sceneManager?.setLayerVisibility(l.name, next);
                    }}
                  />
                  {l.color && (
                    <span
                      className="layer-swatch"
                      style={{
                        background: `rgb(${l.color[0]}, ${l.color[1]}, ${l.color[2]})`,
                      }}
                    />
                  )}
                  <span className="layer-name" title={l.name}>
                    {l.name}
                  </span>
                </label>
                <button
                  type="button"
                  className="layer-solo-btn"
                  title={`仅显示图层 ${l.name}`}
                  onClick={() => handleIsolate(l.name)}
                >
                  仅看
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
