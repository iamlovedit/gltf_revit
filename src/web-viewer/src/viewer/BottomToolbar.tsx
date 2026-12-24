import { useEffect, useRef, useState } from "react";
import { SceneManager, StandardView } from "./SceneManager";
import { useViewerStore } from "../store";
import {
  IconChevronDown,
  IconCube,
  IconEye,
  IconEyeOff,
  IconFit,
  IconIsolate,
  IconOrtho,
  IconPerspective,
  IconReset,
  IconSectionBox,
  IconWireframe,
} from "./Icons";

interface Props {
  sceneManager: SceneManager | null;
}

const ORTHO_VIEW_LABELS: Array<[StandardView, string, string]> = [
  ["front", "前", "1"],
  ["back", "后", "2"],
  ["left", "左", "3"],
  ["right", "右", "4"],
  ["top", "顶", "5"],
  ["bottom", "底", "6"],
];

export function BottomToolbar({ sceneManager }: Props) {
  const hasModel = useViewerStore((s) => s.hasModel);
  const sectionBoxEnabled = useViewerStore((s) => s.sectionBoxEnabled);
  const sectionBoxFrameVisible = useViewerStore(
    (s) => s.sectionBoxFrameVisible,
  );
  const wireframeEnabled = useViewerStore((s) => s.wireframeEnabled);
  const cameraMode = useViewerStore((s) => s.cameraMode);
  const selected = useViewerStore((s) => s.selected);
  const hiddenCount = useViewerStore((s) => s.hiddenCount);
  const setSectionBoxEnabled = useViewerStore((s) => s.setSectionBoxEnabled);
  const setSectionBoxFrameVisible = useViewerStore(
    (s) => s.setSectionBoxFrameVisible,
  );
  const setWireframeEnabled = useViewerStore((s) => s.setWireframeEnabled);
  const setCameraMode = useViewerStore((s) => s.setCameraMode);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  const disabled = !sceneManager || !hasModel;
  const hasSelection = Boolean(selected);

  useEffect(() => {
    if (disabled && viewMenuOpen) setViewMenuOpen(false);
  }, [disabled, viewMenuOpen]);

  useEffect(() => {
    if (!viewMenuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (
        menuWrapRef.current &&
        !menuWrapRef.current.contains(ev.target as Node)
      ) {
        setViewMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setViewMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [viewMenuOpen]);

  const onFit = () => sceneManager?.fitToScreen();
  const onReset = () => {
    sceneManager?.resetView();
    setCameraMode("perspective");
  };
  const onToggleSectionBox = () => {
    if (!sceneManager || !hasModel) return;
    const next = !sectionBoxEnabled;
    if (next) {
      const ok = sceneManager.enableSectionBox();
      if (ok) setSectionBoxEnabled(true);
    } else {
      sceneManager.disableSectionBox();
      setSectionBoxEnabled(false);
    }
  };
  const onToggleSectionFrame = () => {
    if (!sceneManager) return;
    const next = !sectionBoxFrameVisible;
    sceneManager.setSectionBoxFrameVisible(next);
    setSectionBoxFrameVisible(next);
  };
  const onResetSectionBox = () => {
    sceneManager?.resetSectionBox();
  };
  const onToggleWireframe = () => {
    if (!sceneManager || !hasModel) return;
    const next = !wireframeEnabled;
    sceneManager.setWireframe(next);
    setWireframeEnabled(next);
  };
  const onToggleCameraMode = () => {
    if (!sceneManager || !hasModel) return;
    const next = cameraMode === "perspective" ? "orthographic" : "perspective";
    sceneManager.setCameraMode(next);
    setCameraMode(next);
  };
  const onStandardView = (v: StandardView) => {
    sceneManager?.setStandardView(v);
    setViewMenuOpen(false);
  };
  const onHide = () => sceneManager?.hideSelected();
  const onIsolate = () => sceneManager?.isolateSelected();
  const onShowAll = () => sceneManager?.showAll();

  return (
    <div className="bottom-toolbar-wrap">
      {!disabled && sectionBoxEnabled && (
        <div className="glass-panel section-subbar">
          <span className="section-subbar-label">剖面框已启用</span>
          <button
            type="button"
            className={`btn-ghost ${!sectionBoxFrameVisible ? "active" : ""}`}
            style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
            title="隐藏或显示剖面框线框与手柄（保留剖切效果）"
            onClick={onToggleSectionFrame}
          >
            {sectionBoxFrameVisible ? (
              <IconEyeOff size={13} />
            ) : (
              <IconEye size={13} />
            )}
            <span>{sectionBoxFrameVisible ? "隐藏框线" : "显示框线"}</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
            title="恢复剖面框到完整模型范围"
            onClick={onResetSectionBox}
          >
            <IconReset size={13} />
            <span>重置范围</span>
          </button>
        </div>
      )}

      <div className="glass-panel bottom-toolbar" role="toolbar" aria-label="视图工具栏">
        <Group label="视图">
          <ToolbarButton
            onClick={onFit}
            disabled={disabled}
            icon={<IconFit />}
            label="适应屏幕"
            title="适应屏幕 (F)"
          />
          <ToolbarButton
            onClick={onReset}
            disabled={disabled}
            icon={<IconReset />}
            label="重置"
            title="重置视角 (R / 中键双击)"
          />
          <div ref={menuWrapRef} style={{ position: "relative" }}>
            <ToolbarButton
              onClick={() => setViewMenuOpen((v) => !v)}
              disabled={disabled}
              icon={<IconCube />}
              label="标准视图"
              trailing={
                <IconChevronDown
                  size={12}
                  style={{
                    transform: viewMenuOpen ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 140ms ease",
                  }}
                />
              }
              active={viewMenuOpen}
              title="切换标准视图 (1-7)"
            />
            {viewMenuOpen && (
              <div className="glass-panel view-popup" role="menu">
                <div className="view-popup-grid">
                  {ORTHO_VIEW_LABELS.map(([key, label, hotkey]) => (
                    <button
                      key={key}
                      type="button"
                      role="menuitem"
                      className="view-popup-item"
                      title={`${label}视图 (${hotkey})`}
                      onClick={() => onStandardView(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="view-popup-item view-popup-iso"
                  title="等轴测视图 (7)"
                  onClick={() => onStandardView("iso")}
                >
                  轴测视图
                </button>
              </div>
            )}
          </div>
          <ToolbarButton
            onClick={onToggleCameraMode}
            disabled={disabled}
            icon={
              cameraMode === "perspective" ? <IconPerspective /> : <IconOrtho />
            }
            label={cameraMode === "perspective" ? "透视" : "正交"}
            active={cameraMode === "orthographic"}
            title="切换透视 / 正交相机 (P / O)"
          />
        </Group>

        <div className="tb-divider" />

        <Group label="显示">
          <ToolbarButton
            onClick={onToggleWireframe}
            disabled={disabled}
            icon={<IconWireframe />}
            label="线框"
            active={wireframeEnabled}
            title="切换线框渲染 (W)"
          />
          <ToolbarButton
            onClick={onHide}
            disabled={disabled || !hasSelection}
            icon={<IconEyeOff />}
            label="隐藏"
            title="隐藏当前选中构件 (H)"
          />
          <ToolbarButton
            onClick={onIsolate}
            disabled={disabled || !hasSelection}
            icon={<IconIsolate />}
            label="隔离"
            title="仅保留当前选中构件 (I)"
          />
          <ToolbarButton
            onClick={onShowAll}
            disabled={disabled || hiddenCount === 0}
            icon={<IconEye />}
            label={hiddenCount > 0 ? `显示全部 (${hiddenCount})` : "显示全部"}
            title="恢复全部隐藏构件 (Shift+H)"
          />
        </Group>

        <div className="tb-divider" />

        <Group label="剖切">
          <ToolbarButton
            onClick={onToggleSectionBox}
            disabled={disabled}
            icon={<IconSectionBox />}
            label="剖面框"
            active={sectionBoxEnabled}
            title="开关可拖动剖面框 (B)"
          />
        </Group>
      </div>
    </div>
  );
}

interface ToolbarButtonProps {
  onClick: () => void;
  disabled?: boolean;
  icon: React.ReactNode;
  trailing?: React.ReactNode;
  label: string;
  title?: string;
  active?: boolean;
}

function ToolbarButton({
  onClick,
  disabled,
  icon,
  trailing,
  label,
  title,
  active,
}: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      aria-pressed={active}
      className={`tb-btn ${active ? "active" : ""}`}
    >
      {icon}
      <span className="tb-btn-text">{label}</span>
      {trailing}
    </button>
  );
}

function Group({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="tb-group">
      <div className="tb-group-label">{label}</div>
      <div className="tb-group-row">{children}</div>
    </div>
  );
}
