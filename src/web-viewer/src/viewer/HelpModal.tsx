import { useEffect } from "react";
import { useViewerStore } from "../store";
import { IconClose } from "./Icons";

export function HelpModal() {
  const helpOpen = useViewerStore((s) => s.helpOpen);
  const setHelpOpen = useViewerStore((s) => s.setHelpOpen);

  useEffect(() => {
    if (!helpOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setHelpOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [helpOpen, setHelpOpen]);

  if (!helpOpen) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="操作与快捷键说明"
      onClick={() => setHelpOpen(false)}
    >
      <div
        className="glass-panel help-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="help-modal-head">
          <h3 className="help-modal-title">鼠标操作与快捷键</h3>
          <button
            type="button"
            className="btn-ghost btn-icon"
            aria-label="关闭帮助"
            onClick={() => setHelpOpen(false)}
          >
            <IconClose size={15} />
          </button>
        </div>

        <div>
          <h4 className="help-section-title">鼠标控制</h4>
          <div className="help-grid">
            <HelpItem label="旋转视角" keys="左键拖动" />
            <HelpItem label="平移视角" keys="中键 / 右键拖动" />
            <HelpItem label="缩放视角" keys="滚轮" />
            <HelpItem label="拾取构件 / 线段" keys="左键单击" />
            <HelpItem label="重置视角" keys="中键快速双击" />
            <HelpItem label="调整剖面框" keys="拖动橙色手柄" />
          </div>
        </div>

        <div>
          <h4 className="help-section-title">键盘快捷键</h4>
          <div className="help-grid">
            <HelpItem label="适应屏幕" keys="F" />
            <HelpItem label="重置视角" keys="R" />
            <HelpItem label="切换透视 / 正交" keys="P / O" />
            <HelpItem label="切换线框模式" keys="W" />
            <HelpItem label="开关剖面框" keys="B" />
            <HelpItem label="隐藏选中" keys="H" />
            <HelpItem label="隔离选中" keys="I" />
            <HelpItem label="显示全部隐藏" keys="Shift + H" />
            <HelpItem label="标准视图 (前~轴测)" keys="1 ~ 7" />
            <HelpItem label="取消选中 / 关闭弹窗" keys="Esc" />
          </div>
        </div>
      </div>
    </div>
  );
}

function HelpItem({ label, keys }: { label: string; keys: string }) {
  return (
    <div className="help-item">
      <span>{label}</span>
      <span className="kbd">{keys}</span>
    </div>
  );
}
