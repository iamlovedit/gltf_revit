import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { SectionBoxController } from "./SectionBoxController";

export type PickCallback = (obj: THREE.Object3D | null) => void;

export interface RenderStats {
  fps: number;
  frameTimeMs: number;
  triangles: number;
  lines: number;
  drawCalls: number;
}

export type StatsCallback = (stats: RenderStats) => void;

export type StandardView =
  | "front"
  | "back"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "iso";

export type CameraMode = "perspective" | "orthographic";

export type ViewportBg = "dark" | "slate" | "light";

export type OrientationCallback = (q: [number, number, number, number]) => void;

const FRAME_SAMPLE_WINDOW = 24;
const STATS_EMIT_INTERVAL_MS = 250;
const CLICK_DRAG_THRESHOLD_PX = 5;
const CAMERA_TRANSITION_MS = 260;

const INITIAL_CAM_POS = new THREE.Vector3(20, 20, 20);
const INITIAL_TARGET = new THREE.Vector3(0, 0, 0);

const VIEWPORT_BG_COLORS: Record<
  ViewportBg,
  { bg: number; hemiSky: number; hemiGround: number; hemiIntensity: number }
> = {
  dark: {
    bg: 0x16181d,
    hemiSky: 0xffffff,
    hemiGround: 0x262936,
    hemiIntensity: 0.95,
  },
  slate: {
    bg: 0x2b303a,
    hemiSky: 0xffffff,
    hemiGround: 0x3b4252,
    hemiIntensity: 1.05,
  },
  light: {
    bg: 0xe9edf2,
    hemiSky: 0xffffff,
    hemiGround: 0xb8c2d1,
    hemiIntensity: 1.15,
  },
};

const preventDefault = (ev: Event) => ev.preventDefault();

const STANDARD_VIEW_DIRS: Record<StandardView, THREE.Vector3> = {
  front: new THREE.Vector3(0, 0, 1),
  back: new THREE.Vector3(0, 0, -1),
  right: new THREE.Vector3(1, 0, 0),
  left: new THREE.Vector3(-1, 0, 0),
  top: new THREE.Vector3(0.001, 1, 0.001),
  bottom: new THREE.Vector3(0.001, -1, 0.001),
  iso: new THREE.Vector3(1, 0.85, 1).normalize(),
};

const TEXTURE_KEYS = [
  "map",
  "normalMap",
  "roughnessMap",
  "metalnessMap",
  "aoMap",
  "emissiveMap",
  "alphaMap",
  "bumpMap",
  "envMap",
  "lightMap",
  "displacementMap",
] as const;

interface CameraTransition {
  startAt: number;
  duration: number;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromOrthoHalfH?: number;
  toOrthoHalfH?: number;
}

function isDrawable(obj: THREE.Object3D): boolean {
  const m = obj as THREE.Mesh & THREE.LineSegments & THREE.Line;
  return Boolean(m.isMesh || m.isLineSegments || m.isLine);
}

function isEffectivelyVisible(
  obj: THREE.Object3D,
  stopAt: THREE.Object3D,
): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return true;
}

function disposeMaterial(mat: THREE.Material) {
  const record = mat as unknown as Record<string, unknown>;
  for (const key of TEXTURE_KEYS) {
    const tex = record[key] as THREE.Texture | undefined;
    if (tex && typeof tex.dispose === "function") {
      tex.dispose();
    }
  }
  mat.dispose();
}

export class SceneManager {
  readonly scene = new THREE.Scene();
  readonly modelRoot = new THREE.Group();
  readonly renderer: THREE.WebGLRenderer;
  readonly sectionBox: SectionBoxController;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private perspCamera: THREE.PerspectiveCamera;
  private cameraMode: CameraMode = "perspective";
  private controls: OrbitControls;
  private hemiLight: THREE.HemisphereLight;
  private readonly raycaster = (() => {
    const r = new THREE.Raycaster();
    r.params.Line = { ...(r.params.Line ?? {}), threshold: 0.05 };
    return r;
  })();
  private readonly pointer = new THREE.Vector2();
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private pickCallback: PickCallback | null = null;
  private statsCallback: StatsCallback | null = null;
  private hiddenChangeCallback: ((n: number) => void) | null = null;
  private cameraModeChangeCallback: ((mode: CameraMode) => void) | null = null;
  private orientationCallback: OrientationCallback | null = null;
  private readonly renderTimeSamples: number[] = [];
  private readonly frameDeltaSamples: number[] = [];
  private lastRenderStartAt = 0;
  private lastStatsEmitAt = 0;
  private needsRender = true;
  private forceStatsEmit = false;
  private highlighted: THREE.Object3D | null = null;
  private originalMaterial: THREE.Material | THREE.Material[] | null = null;
  private readonly highlightColor = new THREE.Color(0x38bdf8);
  private readonly hiddenSet = new Set<THREE.Object3D>();
  private wireframeEnabled = false;
  private pointerDownPos: { x: number; y: number } | null = null;
  private transition: CameraTransition | null = null;
  private lastOrientationKey = "";

  constructor(private readonly container: HTMLElement) {
    const bgPreset = VIEWPORT_BG_COLORS.dark;
    this.scene.background = new THREE.Color(bgPreset.bg);
    this.scene.add(this.modelRoot);

    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    this.perspCamera = new THREE.PerspectiveCamera(50, w / h, 0.1, 10_000);
    this.perspCamera.position.copy(INITIAL_CAM_POS);
    this.camera = this.perspCamera;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.controls = this.createControls(this.camera);
    this.controls.target.copy(INITIAL_TARGET);

    this.hemiLight = new THREE.HemisphereLight(
      bgPreset.hemiSky,
      bgPreset.hemiGround,
      bgPreset.hemiIntensity,
    );
    this.scene.add(this.hemiLight);
    const dir = new THREE.DirectionalLight(0xffffff, 0.85);
    dir.position.set(30, 50, 30);
    this.scene.add(dir);
    const fill = new THREE.DirectionalLight(0xdbeafe, 0.3);
    fill.position.set(-25, 15, -20);
    this.scene.add(fill);

    this.sectionBox = new SectionBoxController();
    this.sectionBox.attach({
      scene: this.scene,
      getModelRoot: () => this.modelRoot,
      renderer: this.renderer,
      getCamera: () => this.camera,
      domElement: this.renderer.domElement,
      setControlsEnabled: (enabled) => {
        this.controls.enabled = enabled;
      },
      invalidate: this.invalidate,
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    this.renderer.domElement.addEventListener(
      "pointerdown",
      this.onPointerDown,
    );
    this.renderer.domElement.addEventListener("pointerup", this.onPointerUp);
    this.renderer.domElement.addEventListener("mousedown", this.onMouseDown);
    this.renderer.domElement.addEventListener("auxclick", preventDefault);
    this.renderer.setAnimationLoop(this.tick);
  }

  onPick(cb: PickCallback) {
    this.pickCallback = cb;
  }

  onStats(cb: StatsCallback) {
    this.statsCallback = cb;
  }

  onHiddenChange(cb: (n: number) => void) {
    this.hiddenChangeCallback = cb;
  }

  onCameraModeChange(cb: (mode: CameraMode) => void) {
    this.cameraModeChangeCallback = cb;
  }

  onOrientationChange(cb: OrientationCallback) {
    this.orientationCallback = cb;
    this.emitOrientation(true);
  }

  invalidate = () => {
    this.needsRender = true;
  };

  setViewportBg(bg: ViewportBg) {
    const preset = VIEWPORT_BG_COLORS[bg];
    this.scene.background = new THREE.Color(preset.bg);
    this.hemiLight.color.setHex(preset.hemiSky);
    this.hemiLight.groundColor.setHex(preset.hemiGround);
    this.hemiLight.intensity = preset.hemiIntensity;
    this.invalidate();
  }

  clearModel() {
    this.transition = null;
    this.setHighlighted(null);
    this.pickCallback?.(null);
    this.hiddenSet.clear();
    this.emitHidden();
    this.sectionBox.resetForNewModel();
    this.wireframeEnabled = false;
    this.renderTimeSamples.length = 0;
    this.frameDeltaSamples.length = 0;

    const disposedGeoms = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();

    this.modelRoot.traverse((obj) => {
      const drawable = obj as THREE.Mesh & THREE.LineSegments;
      if (drawable.geometry && !disposedGeoms.has(drawable.geometry)) {
        disposedGeoms.add(drawable.geometry);
        drawable.geometry.dispose();
      }
      const mat = drawable.material as
        | THREE.Material
        | THREE.Material[]
        | undefined;
      if (Array.isArray(mat)) {
        for (const m of mat) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            disposeMaterial(m);
          }
        }
      } else if (mat && !disposedMats.has(mat)) {
        disposedMats.add(mat);
        disposeMaterial(mat);
      }
    });

    while (this.modelRoot.children.length > 0) {
      this.modelRoot.remove(this.modelRoot.children[0]);
    }
    this.forceStatsEmit = true;
    this.invalidate();
  }

  // Adds the gltf into modelRoot while revealing drawables in batches with
  // compileAsync between slices so shader compilation doesn't stall the UI.
  async addGltfProgressively(gltf: GLTF, shouldAbort?: () => boolean) {
    this.clearModel();

    const drawables: THREE.Object3D[] = [];
    gltf.scene.traverse((o) => {
      if (isDrawable(o)) drawables.push(o);
    });

    const prevVisibility = drawables.map((m) => m.visible);
    for (const m of drawables) m.visible = false;
    this.modelRoot.add(gltf.scene);

    const BATCH = 150;
    for (let i = 0; i < drawables.length; i += BATCH) {
      if (this.disposed || shouldAbort?.()) {
        if (!this.disposed) this.clearModel();
        return;
      }
      const end = Math.min(i + BATCH, drawables.length);
      for (let j = i; j < end; j++) drawables[j].visible = prevVisibility[j];
      await this.renderer.compileAsync(this.scene, this.camera, this.scene);
      if (this.disposed || shouldAbort?.()) {
        if (!this.disposed) this.clearModel();
        return;
      }
      this.sectionBox.applyToNewMeshes(gltf.scene);
      if (this.wireframeEnabled) this.applyWireframe(gltf.scene, true);
      this.invalidate();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }

    if (this.disposed || shouldAbort?.()) {
      if (!this.disposed) this.clearModel();
      return;
    }

    this.updateLineRaycastThreshold();
    this.frameObject(this.modelRoot, false);
    this.forceStatsEmit = true;
    this.invalidate();
  }

  fitToScreen() {
    this.frameObject(this.modelRoot, true);
  }

  focusSelected() {
    if (!this.highlighted) return;
    this.frameObject(this.highlighted, true);
  }

  resetView() {
    if (this.cameraMode === "orthographic") {
      this.setCameraMode("perspective");
      this.cameraModeChangeCallback?.("perspective");
    }
    if (this.modelRoot.children.length > 0) {
      this.frameObject(this.modelRoot, true);
    } else {
      this.startTransition(INITIAL_CAM_POS.clone(), INITIAL_TARGET.clone());
    }
  }

  clearSelection() {
    if (!this.highlighted) return;
    this.setHighlighted(null);
    this.pickCallback?.(null);
  }

  setWireframe(on: boolean) {
    this.wireframeEnabled = on;
    this.applyWireframe(this.modelRoot, on);
    if (this.originalMaterial) {
      this.setMaterialWireframe(this.originalMaterial, on);
    }
    this.invalidate();
  }

  private setMaterialWireframe(
    mat: THREE.Material | THREE.Material[],
    on: boolean,
  ) {
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if ("wireframe" in m) (m as THREE.MeshBasicMaterial).wireframe = on;
      }
    } else if (mat && "wireframe" in mat) {
      (mat as THREE.MeshBasicMaterial).wireframe = on;
    }
  }

  private applyWireframe(root: THREE.Object3D, on: boolean) {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (mat) this.setMaterialWireframe(mat, on);
    });
  }

  getLayers(): { name: string; color?: [number, number, number] }[] {
    const seen = new Map<string, [number, number, number] | undefined>();
    this.modelRoot.traverse((obj) => {
      const layer = obj.userData?.layer as string | undefined;
      if (!layer) return;
      if (seen.has(layer)) {
        if (!seen.get(layer) && obj.userData?.layerColor) {
          seen.set(
            layer,
            obj.userData.layerColor as [number, number, number],
          );
        }
        return;
      }
      const color = obj.userData?.layerColor as
        | [number, number, number]
        | undefined;
      seen.set(layer, color);
    });
    return Array.from(seen.entries())
      .sort(([a], [b]) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
      )
      .map(([name, color]) => ({ name, color }));
  }

  setLayerVisibility(name: string, visible: boolean) {
    this.modelRoot.traverse((obj) => {
      const layer = obj.userData?.layer as string | undefined;
      if (layer === name) obj.visible = visible;
    });
    if (
      !visible &&
      this.highlighted &&
      !isEffectivelyVisible(this.highlighted, this.modelRoot)
    ) {
      this.clearSelection();
    }
    this.invalidate();
  }

  setAllLayersVisibility(visible: boolean) {
    this.modelRoot.traverse((obj) => {
      if (obj.userData?.layer) obj.visible = visible;
    });
    if (!visible && this.highlighted) {
      this.clearSelection();
    }
    this.invalidate();
  }

  isolateLayer(name: string) {
    this.modelRoot.traverse((obj) => {
      const layer = obj.userData?.layer as string | undefined;
      if (layer) obj.visible = layer === name;
    });
    if (
      this.highlighted &&
      !isEffectivelyVisible(this.highlighted, this.modelRoot)
    ) {
      this.clearSelection();
    }
    this.invalidate();
  }

  hideSelected() {
    if (!this.highlighted) return;
    const target = this.highlighted;
    this.setHighlighted(null);
    this.pickCallback?.(null);
    target.visible = false;
    this.hiddenSet.add(target);
    this.emitHidden();
    this.invalidate();
  }

  isolateSelected() {
    if (!this.highlighted) return;
    const keep = this.highlighted;
    this.modelRoot.traverse((obj) => {
      if (!isDrawable(obj) || obj === keep) return;
      if (obj.visible) {
        obj.visible = false;
        this.hiddenSet.add(obj);
      }
    });
    this.emitHidden();
    this.invalidate();
  }

  showAll() {
    for (const m of this.hiddenSet) m.visible = true;
    this.hiddenSet.clear();
    this.emitHidden();
    this.invalidate();
  }

  setStandardView(view: StandardView) {
    const box = new THREE.Box3().setFromObject(this.modelRoot);
    if (!isFinite(box.min.x) || box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.1);
    const dist = maxDim * 1.85;
    const dir = STANDARD_VIEW_DIRS[view].clone().normalize();
    const toPos = center.clone().addScaledVector(dir, dist);

    if (this.camera instanceof THREE.PerspectiveCamera) {
      this.camera.near = Math.max(0.01, maxDim / 1000);
      this.camera.far = Math.max(maxDim * 25, 1000);
      this.camera.updateProjectionMatrix();
      this.startTransition(toPos, center);
    } else {
      const toHalfH = maxDim * 0.72;
      this.startTransition(toPos, center, toHalfH);
    }
  }

  setCameraMode(mode: CameraMode) {
    if (mode === this.cameraMode) return;
    this.transition = null;
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    const aspect = w / h;
    const target = this.controls.target.clone();
    const position = this.camera.position.clone();
    const quaternion = this.camera.quaternion.clone();

    let nextCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
    if (mode === "orthographic") {
      const dist = position.distanceTo(target);
      const halfH =
        Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov) / 2) *
        Math.max(dist, 1e-3);
      const halfW = halfH * aspect;
      const box = new THREE.Box3().setFromObject(this.modelRoot);
      const maxDim = box.isEmpty()
        ? 200
        : Math.max(box.getSize(new THREE.Vector3()).length(), 10);
      const ortho = new THREE.OrthographicCamera(
        -halfW,
        halfW,
        halfH,
        -halfH,
        -maxDim * 20,
        maxDim * 20,
      );
      ortho.position.copy(position);
      ortho.quaternion.copy(quaternion);
      ortho.zoom = 1;
      ortho.updateProjectionMatrix();
      nextCamera = ortho;
    } else {
      const ortho = this.camera as THREE.OrthographicCamera;
      const effectiveHalfH =
        ((ortho.top - ortho.bottom) * 0.5) / Math.max(ortho.zoom, 1e-4);
      const dist =
        effectiveHalfH /
        Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov) / 2);
      const dir = position.clone().sub(target);
      if (dir.lengthSq() > 1e-8) {
        dir.normalize().multiplyScalar(Math.max(dist, 0.1));
        this.perspCamera.position.copy(target).add(dir);
      } else {
        this.perspCamera.position.copy(position);
      }
      this.perspCamera.quaternion.copy(quaternion);
      this.perspCamera.aspect = aspect;
      this.perspCamera.updateProjectionMatrix();
      nextCamera = this.perspCamera;
    }

    this.controls.removeEventListener("change", this.onControlsChange);
    this.controls.removeEventListener("start", this.onControlsStart);
    this.controls.dispose();
    this.camera = nextCamera;
    this.controls = this.createControls(nextCamera);
    this.controls.target.copy(target);
    this.controls.update();
    this.cameraMode = mode;
    this.sectionBox.updateHandleScales();
    this.invalidate();
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  enableSectionBox(): boolean {
    return this.sectionBox.enable();
  }

  disableSectionBox() {
    this.sectionBox.disable();
  }

  setSectionBoxFrameVisible(visible: boolean) {
    this.sectionBox.setFrameVisible(visible);
  }

  resetSectionBox() {
    this.sectionBox.resetBounds();
  }

  private createControls(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  ): OrbitControls {
    const controls = new OrbitControls(camera, this.renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    controls.addEventListener("change", this.onControlsChange);
    controls.addEventListener("start", this.onControlsStart);
    return controls;
  }

  private onControlsStart = () => {
    this.transition = null;
  };

  private onControlsChange = () => {
    this.sectionBox.updateHandleScales();
    this.emitOrientation(false);
    this.invalidate();
  };

  private emitOrientation(force: boolean) {
    if (!this.orientationCallback) return;
    const q = this.camera.quaternion;
    const key = `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)},${q.w.toFixed(3)}`;
    if (!force && key === this.lastOrientationKey) return;
    this.lastOrientationKey = key;
    this.orientationCallback([q.x, q.y, q.z, q.w]);
  }

  private emitHidden() {
    this.hiddenChangeCallback?.(this.hiddenSet.size);
  }

  private updateLineRaycastThreshold() {
    const box = new THREE.Box3().setFromObject(this.modelRoot);
    if (!isFinite(box.min.x) || box.isEmpty()) return;
    const diag = box.getSize(new THREE.Vector3()).length();
    const threshold = Math.min(Math.max(diag * 0.003, 0.015), 0.35);
    this.raycaster.params.Line = {
      ...(this.raycaster.params.Line ?? {}),
      threshold,
    };
  }

  private frameObject(root: THREE.Object3D, animate: boolean) {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (!isFinite(box.min.x) || box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.1);
    const dist = maxDim * 1.65;
    const dir = new THREE.Vector3(1, 0.8, 1).normalize();
    const toPos = center.clone().addScaledVector(dir, dist);

    if (this.camera instanceof THREE.PerspectiveCamera) {
      this.camera.near = Math.max(0.01, maxDim / 1000);
      this.camera.far = Math.max(maxDim * 25, 1000);
      this.camera.updateProjectionMatrix();
      if (animate) {
        this.startTransition(toPos, center);
      } else {
        this.transition = null;
        this.camera.position.copy(toPos);
        this.controls.target.copy(center);
        this.controls.update();
        this.emitOrientation(true);
        this.invalidate();
      }
    } else {
      const toHalfH = maxDim * 0.72;
      if (animate) {
        this.startTransition(toPos, center, toHalfH);
      } else {
        this.transition = null;
        this.applyOrthoHalfH(this.camera, toHalfH);
        this.camera.position.copy(toPos);
        this.controls.target.copy(center);
        this.controls.update();
        this.emitOrientation(true);
        this.invalidate();
      }
    }
  }

  private applyOrthoHalfH(ortho: THREE.OrthographicCamera, halfH: number) {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    const aspect = w / h;
    ortho.left = -halfH * aspect;
    ortho.right = halfH * aspect;
    ortho.top = halfH;
    ortho.bottom = -halfH;
    ortho.zoom = 1;
    ortho.updateProjectionMatrix();
  }

  private startTransition(
    toPos: THREE.Vector3,
    toTarget: THREE.Vector3,
    toOrthoHalfH?: number,
  ) {
    const fromOrthoHalfH =
      this.camera instanceof THREE.OrthographicCamera
        ? ((this.camera.top - this.camera.bottom) * 0.5) /
          Math.max(this.camera.zoom, 1e-4)
        : undefined;
    this.transition = {
      startAt: performance.now(),
      duration: CAMERA_TRANSITION_MS,
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: this.controls.target.clone(),
      toTarget,
      fromOrthoHalfH,
      toOrthoHalfH,
    };
    this.invalidate();
  }

  private stepTransition(now: number) {
    const tr = this.transition;
    if (!tr) return;
    const rawT = Math.min(1, (now - tr.startAt) / tr.duration);
    const ease = 1 - Math.pow(1 - rawT, 3);
    this.camera.position.lerpVectors(tr.fromPos, tr.toPos, ease);
    this.controls.target.lerpVectors(tr.fromTarget, tr.toTarget, ease);
    if (
      this.camera instanceof THREE.OrthographicCamera &&
      tr.fromOrthoHalfH !== undefined &&
      tr.toOrthoHalfH !== undefined
    ) {
      const halfH = THREE.MathUtils.lerp(
        tr.fromOrthoHalfH,
        tr.toOrthoHalfH,
        ease,
      );
      this.applyOrthoHalfH(this.camera, halfH);
    }
    this.controls.update();
    this.sectionBox.updateHandleScales();
    this.emitOrientation(false);
    this.needsRender = true;
    if (rawT >= 1) this.transition = null;
  }

  private tick = () => {
    if (this.disposed) return;
    const now = performance.now();
    this.stepTransition(now);
    this.controls.update();
    if (!this.needsRender) return;

    if (this.lastRenderStartAt > 0) {
      const delta = now - this.lastRenderStartAt;
      // Only record frame-to-frame deltas during active continuous rendering
      // (avoid polluting FPS when idle under on-demand rendering).
      if (delta > 1 && delta < 250) {
        this.frameDeltaSamples.push(delta);
        if (this.frameDeltaSamples.length > FRAME_SAMPLE_WINDOW) {
          this.frameDeltaSamples.shift();
        }
      }
    }
    this.lastRenderStartAt = now;

    this.sectionBox.updateHandleScales();
    const t0 = performance.now();
    this.renderer.render(this.scene, this.camera);
    const renderMs = performance.now() - t0;
    this.needsRender = false;

    this.renderTimeSamples.push(renderMs);
    if (this.renderTimeSamples.length > FRAME_SAMPLE_WINDOW) {
      this.renderTimeSamples.shift();
    }

    if (
      this.statsCallback &&
      (this.forceStatsEmit || now - this.lastStatsEmitAt > STATS_EMIT_INTERVAL_MS)
    ) {
      this.forceStatsEmit = false;
      const avgRender =
        this.renderTimeSamples.reduce((a, b) => a + b, 0) /
        this.renderTimeSamples.length;
      const avgInterval =
        this.frameDeltaSamples.length > 0
          ? this.frameDeltaSamples.reduce((a, b) => a + b, 0) /
            this.frameDeltaSamples.length
          : Math.max(avgRender, 16.67);
      const effectiveFrameMs = Math.max(avgInterval, avgRender);
      const fps = Math.min(
        144,
        effectiveFrameMs > 0 ? 1000 / effectiveFrameMs : 60,
      );

      this.statsCallback({
        fps,
        frameTimeMs: avgRender,
        triangles: this.renderer.info.render.triangles,
        lines: this.renderer.info.render.lines,
        drawCalls: this.renderer.info.render.calls,
      });
      this.lastStatsEmitAt = now;
    }
  };

  private resize = () => {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    if (this.camera instanceof THREE.PerspectiveCamera) {
      this.camera.aspect = aspect;
    } else {
      const halfH = (this.camera.top - this.camera.bottom) / 2;
      this.camera.left = -halfH * aspect;
      this.camera.right = halfH * aspect;
      this.camera.top = halfH;
      this.camera.bottom = -halfH;
    }
    this.camera.updateProjectionMatrix();
    this.sectionBox.updateHandleScales();
    this.invalidate();
  };

  private onPointerDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    if (this.sectionBox.tryStartDrag(ev)) {
      this.pointerDownPos = null;
      return;
    }
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
  };

  private onPointerUp = (ev: PointerEvent) => {
    if (ev.button !== 0 || !this.pointerDownPos) return;
    const dx = ev.clientX - this.pointerDownPos.x;
    const dy = ev.clientY - this.pointerDownPos.y;
    this.pointerDownPos = null;
    if (Math.hypot(dx, dy) > CLICK_DRAG_THRESHOLD_PX) return;
    if (!this.pickCallback) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.modelRoot.children, true);
    const obj =
      hits.find(
        (h) =>
          isDrawable(h.object) &&
          isEffectivelyVisible(h.object, this.modelRoot),
      )?.object ?? null;

    this.setHighlighted(obj);
    this.pickCallback(obj);
  };

  private lastMiddleDownAt = 0;
  private onMouseDown = (ev: MouseEvent) => {
    if (ev.button !== 1) return;
    ev.preventDefault();
    const now = performance.now();
    if (now - this.lastMiddleDownAt < 400) {
      this.lastMiddleDownAt = 0;
      this.resetView();
    } else {
      this.lastMiddleDownAt = now;
    }
  };

  private setHighlighted(obj: THREE.Object3D | null) {
    if (this.highlighted === obj) return;
    if (this.highlighted && this.originalMaterial) {
      const target = this.highlighted as THREE.Mesh & THREE.LineSegments;
      const current = target.material as THREE.Material | THREE.Material[];
      if (Array.isArray(current)) current.forEach((m) => m.dispose());
      else current?.dispose();
      target.material = this.originalMaterial;
    }
    this.highlighted = null;
    this.originalMaterial = null;

    if (obj && isDrawable(obj)) {
      const target = obj as THREE.Mesh & THREE.LineSegments;
      this.originalMaterial = target.material as
        | THREE.Material
        | THREE.Material[];
      target.material = Array.isArray(this.originalMaterial)
        ? this.originalMaterial.map((m) => this.tintClone(m))
        : this.tintClone(this.originalMaterial);
      this.highlighted = obj;
    }
    this.invalidate();
  }

  private tintClone(material: THREE.Material): THREE.Material {
    const clone = material.clone();
    const withColor = clone as THREE.Material & {
      color?: THREE.Color;
      emissive?: THREE.Color;
      emissiveIntensity?: number;
      linewidth?: number;
    };
    if (withColor.color) withColor.color.copy(this.highlightColor);
    if (withColor.emissive) {
      withColor.emissive.copy(this.highlightColor);
      if (withColor.emissiveIntensity !== undefined) {
        withColor.emissiveIntensity = 0.45;
      }
    }
    return clone;
  }

  dispose() {
    this.disposed = true;
    this.statsCallback = null;
    this.pickCallback = null;
    this.hiddenChangeCallback = null;
    this.cameraModeChangeCallback = null;
    this.orientationCallback = null;
    this.clearModel();
    this.sectionBox.dispose();
    this.renderer.setAnimationLoop(null);
    this.controls.removeEventListener("change", this.onControlsChange);
    this.controls.removeEventListener("start", this.onControlsStart);
    this.controls.dispose();
    this.renderer.domElement.removeEventListener(
      "pointerdown",
      this.onPointerDown,
    );
    this.renderer.domElement.removeEventListener("pointerup", this.onPointerUp);
    this.renderer.domElement.removeEventListener("mousedown", this.onMouseDown);
    this.renderer.domElement.removeEventListener("auxclick", preventDefault);
    this.resizeObserver?.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
