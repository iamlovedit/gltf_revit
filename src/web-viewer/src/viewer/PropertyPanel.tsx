import { useMemo, useState } from "react";
import { useViewerStore } from "../store";
import type { SceneManager } from "./SceneManager";
import {
  IconCheck,
  IconClose,
  IconCopy,
  IconFocus,
  IconProperties,
  IconSearch,
} from "./Icons";

interface Props {
  sceneManager: SceneManager | null;
}

const PARAM_LABELS: Record<string, string> = {
  linetype: "线型",
  lineweight: "线宽",
  color: "颜色",
  colorIndex: "颜色索引",
  xdata: "扩展数据 (XData)",
  extDict: "扩展字典",
};

export function PropertyPanel({ sceneManager }: Props) {
  const selected = useViewerStore((s) => s.selected);
  const hasModel = useViewerStore((s) => s.hasModel);
  const [query, setQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showAllEntities, setShowAllEntities] = useState(false);

  const paramEntries = useMemo(() => {
    if (!selected?.parameters) return [];
    const entries = Object.entries(selected.parameters);
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(([k, v]) => {
      const label = (PARAM_LABELS[k] ?? k).toLowerCase();
      return (
        k.toLowerCase().includes(q) ||
        label.includes(q) ||
        formatForCopy(v).toLowerCase().includes(q)
      );
    });
  }, [selected?.parameters, query]);

  const totalParamCount = selected?.parameters
    ? Object.keys(selected.parameters).length
    : 0;

  const entities = selected?.entities ?? [];
  const filteredEntities = useMemo(() => {
    if (entities.length === 0) return [];
    const q = query.trim().toLowerCase();
    if (!q) return entities;
    return entities.filter((ent) =>
      JSON.stringify(ent).toLowerCase().includes(q),
    );
  }, [entities, query]);

  const handleCopy = (key: string, text: string) => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    });
  };

  if (!selected) {
    return (
      <div className="prop-empty">
        <IconProperties size={26} style={{ opacity: 0.45 }} />
        <div>
          {hasModel
            ? "点击模型中的构件或线段以查看详细属性"
            : "打开 .glb 模型后可点选构件查看属性"}
        </div>
      </div>
    );
  }

  const { elementId, handle, category, family, type, layer, layerColor } =
    selected;
  const heading =
    category ?? type ?? (layer ? `图层：${layer}` : "选中构件");
  const visibleEntities = showAllEntities
    ? filteredEntities
    : filteredEntities.slice(0, 30);

  return (
    <div className="prop-container">
      <div className="prop-title-row">
        <h3 className="prop-title" title={heading}>
          {heading}
        </h3>
        <div className="prop-actions">
          <button
            type="button"
            className="btn-ghost btn-icon"
            title="聚焦到当前构件"
            aria-label="聚焦到当前构件"
            onClick={() => sceneManager?.focusSelected()}
          >
            <IconFocus size={14} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-icon"
            title="取消选中 (Esc)"
            aria-label="取消选中"
            onClick={() => sceneManager?.clearSelection()}
          >
            <IconClose size={14} />
          </button>
        </div>
      </div>

      {(totalParamCount > 4 || entities.length > 3) && (
        <div className="panel-search-wrap">
          <span className="panel-search-icon">
            <IconSearch size={13} />
          </span>
          <input
            type="text"
            className="panel-search"
            placeholder="搜索参数名或值..."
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
      )}

      <div className="prop-scroll">
        <PropRow
          label="Element ID"
          value={elementId}
          mono
          copied={copiedKey === "elementId"}
          onCopy={(v) => handleCopy("elementId", v)}
        />
        <PropRow
          label="放置标识"
          value={selected.placement}
          copied={copiedKey === "placement"}
          onCopy={(v) => handleCopy("placement", v)}
        />
        <PropRow
          label="句柄 (Handle)"
          value={handle}
          mono
          copied={copiedKey === "handle"}
          onCopy={(v) => handleCopy("handle", v)}
        />
        <PropRow
          label="类别"
          value={category}
          copied={copiedKey === "category"}
          onCopy={(v) => handleCopy("category", v)}
        />
        <PropRow
          label="族"
          value={family}
          copied={copiedKey === "family"}
          onCopy={(v) => handleCopy("family", v)}
        />
        <PropRow
          label="类型"
          value={type}
          copied={copiedKey === "type"}
          onCopy={(v) => handleCopy("type", v)}
        />
        {layer && (
          <div className="prop-row">
            <div className="prop-key">图层</div>
            <div className="prop-val-wrap">
              <div
                className="prop-val"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                {layerColor && (
                  <span
                    className="layer-swatch"
                    style={{
                      background: `rgb(${layerColor[0]}, ${layerColor[1]}, ${layerColor[2]})`,
                    }}
                  />
                )}
                <span>{layer}</span>
              </div>
              <CopyButton
                copied={copiedKey === "layer"}
                onClick={() => handleCopy("layer", layer)}
              />
            </div>
          </div>
        )}

        {totalParamCount > 0 && (
          <>
            <div className="prop-section-title">
              <span>参数属性</span>
              <span className="tab-count">
                {query
                  ? `${paramEntries.length} / ${totalParamCount}`
                  : totalParamCount}
              </span>
            </div>
            {paramEntries.length === 0 ? (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text-muted)",
                  padding: "8px 4px",
                }}
              >
                无匹配的参数项
              </div>
            ) : (
              paramEntries.map(([k, v]) => (
                <PropRow
                  key={k}
                  label={PARAM_LABELS[k] ?? k}
                  value={v}
                  copied={copiedKey === `p:${k}`}
                  onCopy={(text) => handleCopy(`p:${k}`, text)}
                />
              ))
            )}
          </>
        )}

        {entities.length > 0 && (
          <>
            <div className="prop-section-title">
              <span>图层实体</span>
              <span className="tab-count">
                {query
                  ? `${filteredEntities.length} / ${entities.length}`
                  : entities.length}
              </span>
            </div>
            <div className="entity-list">
              {visibleEntities.map((ent, idx) => (
                <EntityCard key={String(ent.handle ?? idx)} entity={ent} />
              ))}
              {filteredEntities.length > 30 && !showAllEntities && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ width: "100%", marginTop: 2 }}
                  onClick={() => setShowAllEntities(true)}
                >
                  展开其余 {filteredEntities.length - 30} 个实体
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function PropRow({
  label,
  value,
  mono,
  copied,
  onCopy,
}: {
  label: string;
  value: unknown;
  mono?: boolean;
  copied: boolean;
  onCopy: (text: string) => void;
}) {
  if (value === undefined || value === null || value === "") return null;
  const copyText = formatForCopy(value);
  return (
    <div className="prop-row">
      <div className="prop-key" title={label}>
        {label}
      </div>
      <div className="prop-val-wrap">
        <div className={`prop-val ${mono ? "prop-val-mono" : ""}`}>
          {renderStructuredValue(value)}
        </div>
        <CopyButton copied={copied} onClick={() => onCopy(copyText)} />
      </div>
    </div>
  );
}

function CopyButton({
  copied,
  onClick,
}: {
  copied: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`copy-btn ${copied ? "copied" : ""}`}
      title={copied ? "已复制" : "复制数值"}
      aria-label={copied ? "已复制" : "复制数值"}
      onClick={onClick}
    >
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
    </button>
  );
}

function EntityCard({ entity }: { entity: Record<string, unknown> }) {
  const title =
    typeof entity.entityType === "string" ? entity.entityType : "实体";
  const handle =
    typeof entity.handle === "string" ? entity.handle : undefined;
  const rest = Object.entries(entity).filter(
    ([k, v]) =>
      k !== "entityType" &&
      k !== "handle" &&
      k !== "layer" &&
      v !== undefined &&
      v !== null &&
      v !== "",
  );

  return (
    <div className="entity-card">
      <div className="entity-card-head">
        <span>{title}</span>
        {handle && <span className="badge badge-neutral">#{handle}</span>}
      </div>
      {rest.map(([k, v]) => (
        <div key={k} className="entity-kv">
          <span className="entity-kv-k">{PARAM_LABELS[k] ?? k}:</span>
          <span className="entity-kv-v">{renderStructuredValue(v)}</span>
        </div>
      ))}
    </div>
  );
}

function formatForCopy(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function renderStructuredValue(value: unknown): React.ReactNode {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }

  // AutoCAD XData array: [{ code, value }, ...]
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    const isXData = value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "code" in item &&
        "value" in item,
    );
    if (isXData) {
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          {(value as Array<{ code: unknown; value: unknown }>).map(
            (entry, i) => (
              <div key={i} className="prop-val-mono">
                <span style={{ color: "var(--text-muted)" }}>
                  [{String(entry.code)}]
                </span>{" "}
                {String(entry.value ?? "")}
              </div>
            ),
          )}
        </div>
      );
    }
    if (value.every((v) => typeof v !== "object" || v === null)) {
      return value.map((v) => String(v)).join(", ");
    }
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {value.slice(0, 12).map((item, i) => (
          <div key={i} className="prop-val-mono">
            {formatForCopy(item)}
          </div>
        ))}
        {value.length > 12 && (
          <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
            … 共 {value.length} 项
          </span>
        )}
      </div>
    );
  }

  // Plain object (e.g. AutoCAD extDict: { key: handle })
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "—";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {entries.map(([k, v]) => (
          <div key={k} className="prop-val-mono">
            <span style={{ color: "var(--text-muted)" }}>{k}:</span>{" "}
            {typeof v === "object" && v !== null ? formatForCopy(v) : String(v)}
          </div>
        ))}
      </div>
    );
  }

  return String(value);
}
