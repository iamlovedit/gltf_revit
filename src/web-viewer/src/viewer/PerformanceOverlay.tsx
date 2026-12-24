import { useViewerStore } from "../store";
import { IconActivity } from "./Icons";

export function PerformanceOverlay() {
  const stats = useViewerStore((s) => s.stats);
  const perfExpanded = useViewerStore((s) => s.perfExpanded);
  const setPerfExpanded = useViewerStore((s) => s.setPerfExpanded);

  const fps = stats ? Math.round(stats.fps) : null;
  const frameTime = stats ? stats.frameTimeMs.toFixed(1) : null;
  const triangles = stats ? stats.triangles.toLocaleString() : null;
  const lines = stats && stats.lines > 0 ? stats.lines.toLocaleString() : null;
  const drawCalls = stats ? stats.drawCalls.toLocaleString() : null;

  const fpsColor =
    fps === null
      ? "var(--text-muted)"
      : fps >= 50
        ? "#4ade80"
        : fps >= 30
          ? "#fbbf24"
          : "#f87171";

  return (
    <button
      type="button"
      className="glass-panel perf-overlay"
      title={perfExpanded ? "点击折叠性能指标" : "点击展开完整性能指标"}
      onClick={() => setPerfExpanded(!perfExpanded)}
    >
      <IconActivity size={13} style={{ color: fpsColor }} />
      <span style={{ color: fpsColor, fontWeight: 600 }}>
        {fps ?? "—"} FPS
      </span>
      {perfExpanded && (
        <>
          <span className="perf-sep">·</span>
          <span>{frameTime ?? "—"} ms</span>
          <span className="perf-sep">·</span>
          <span>{triangles ?? "—"} tris</span>
          {lines && stats && stats.triangles === 0 && (
            <>
              <span className="perf-sep">·</span>
              <span className="perf-muted">{lines} lines</span>
            </>
          )}
          <span className="perf-sep">·</span>
          <span>{drawCalls ?? "—"} calls</span>
        </>
      )}
    </button>
  );
}
