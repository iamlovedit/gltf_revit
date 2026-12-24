import { useEffect, useRef } from "react";
import * as THREE from "three";
import { SceneManager, StandardView } from "./SceneManager";
import { useViewerStore } from "../store";

interface Props {
  sceneManager: SceneManager | null;
}

const CUBE_FACES: Array<{
  view: StandardView;
  label: string;
  transform: string;
}> = [
  { view: "front", label: "前", transform: "translateZ(20px)" },
  { view: "back", label: "后", transform: "rotateY(180deg) translateZ(20px)" },
  { view: "right", label: "右", transform: "rotateY(90deg) translateZ(20px)" },
  { view: "left", label: "左", transform: "rotateY(-90deg) translateZ(20px)" },
  { view: "top", label: "顶", transform: "rotateX(90deg) translateZ(20px)" },
  {
    view: "bottom",
    label: "底",
    transform: "rotateX(-90deg) translateZ(20px)",
  },
];

const FLIP_Y = new THREE.Matrix4().makeScale(1, -1, 1);

export function ViewCube({ sceneManager }: Props) {
  const hasModel = useViewerStore((s) => s.hasModel);
  const cubeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sceneManager || !hasModel) return;
    const invQ = new THREE.Quaternion();
    const rot = new THREE.Matrix4();
    const cssMat = new THREE.Matrix4();

    sceneManager.onOrientationChange(([qx, qy, qz, qw]) => {
      const el = cubeRef.current;
      if (!el) return;
      invQ.set(qx, qy, qz, qw).invert();
      rot.makeRotationFromQuaternion(invQ);
      cssMat.copy(FLIP_Y).multiply(rot).multiply(FLIP_Y);
      const e = cssMat.elements;
      el.style.transform = `matrix3d(${e[0].toFixed(5)},${e[1].toFixed(5)},${e[2].toFixed(5)},${e[3].toFixed(5)},${e[4].toFixed(5)},${e[5].toFixed(5)},${e[6].toFixed(5)},${e[7].toFixed(5)},${e[8].toFixed(5)},${e[9].toFixed(5)},${e[10].toFixed(5)},${e[11].toFixed(5)},${e[12].toFixed(5)},${e[13].toFixed(5)},${e[14].toFixed(5)},${e[15].toFixed(5)})`;
    });
  }, [sceneManager, hasModel]);

  if (!hasModel) return null;

  return (
    <div className="glass-panel viewcube-wrap" aria-label="方向立方体">
      <div className="viewcube-scene">
        <div ref={cubeRef} className="viewcube-cube">
          {CUBE_FACES.map((face) => (
            <button
              key={face.view}
              type="button"
              className="viewcube-face"
              style={{ transform: face.transform }}
              title={`切换到${face.label}视图`}
              onClick={() => sceneManager?.setStandardView(face.view)}
            >
              {face.label}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="viewcube-iso-btn"
        title="切换到等轴测视图 (7)"
        onClick={() => sceneManager?.setStandardView("iso")}
      >
        轴测
      </button>
    </div>
  );
}
