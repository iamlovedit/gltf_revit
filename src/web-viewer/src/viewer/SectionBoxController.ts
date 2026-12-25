import * as THREE from "three";

type FaceKey = "pX" | "nX" | "pY" | "nY" | "pZ" | "nZ";

interface FaceDef {
  key: FaceKey;
  axisIdx: 0 | 1 | 2;
  side: 1 | -1;
  normal: THREE.Vector3;
}

const FACES: FaceDef[] = [
  { key: "pX", axisIdx: 0, side: 1, normal: new THREE.Vector3(-1, 0, 0) },
  { key: "nX", axisIdx: 0, side: -1, normal: new THREE.Vector3(1, 0, 0) },
  { key: "pY", axisIdx: 1, side: 1, normal: new THREE.Vector3(0, -1, 0) },
  { key: "nY", axisIdx: 1, side: -1, normal: new THREE.Vector3(0, 1, 0) },
  { key: "pZ", axisIdx: 2, side: 1, normal: new THREE.Vector3(0, 0, -1) },
  { key: "nZ", axisIdx: 2, side: -1, normal: new THREE.Vector3(0, 0, 1) },
];

const EDGE_INDICES: Array<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const INACTIVE_CONSTANT = 1e10;

interface ControllerDeps {
  scene: THREE.Scene;
  getModelRoot: () => THREE.Object3D;
  getModelBounds: () => THREE.Box3;
  renderer: THREE.WebGLRenderer;
  getCamera: () => THREE.PerspectiveCamera | THREE.OrthographicCamera;
  domElement: HTMLElement;
  setControlsEnabled: (enabled: boolean) => void;
  invalidate: () => void;
}

export class SectionBoxController {
  readonly planes: THREE.Plane[];
  private readonly gizmoGroup = new THREE.Group();
  private readonly boxLine: THREE.LineSegments;
  private readonly boxPositions: Float32Array;
  private readonly facePreview: THREE.Mesh;
  private readonly handles: Record<FaceKey, THREE.Mesh>;
  private readonly handleByMesh = new Map<THREE.Mesh, FaceKey>();
  private readonly defaultHandleMaterial: THREE.MeshBasicMaterial;
  private readonly hoverHandleMaterial: THREE.MeshBasicMaterial;
  private readonly activeHandleMaterial: THREE.MeshBasicMaterial;
  private readonly min = new THREE.Vector3();
  private readonly max = new THREE.Vector3();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private minGap = 0.05;
  private hasMaterialAssignment = false;
  private enabled = false;
  private frameVisible = true;
  private hovered: FaceKey | null = null;
  private dragging: FaceKey | null = null;
  private dragStartValue = 0;
  private dragStartAxisParam = 0;
  private deps: ControllerDeps | null = null;

  constructor() {
    this.planes = FACES.map(
      (f) => new THREE.Plane(f.normal.clone(), INACTIVE_CONSTANT),
    );

    const edgeGeom = new THREE.BufferGeometry();
    this.boxPositions = new Float32Array(EDGE_INDICES.length * 2 * 3);
    edgeGeom.setAttribute(
      "position",
      new THREE.BufferAttribute(this.boxPositions, 3),
    );
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      depthTest: false,
      transparent: true,
      opacity: 0.78,
      clippingPlanes: [],
    });
    this.boxLine = new THREE.LineSegments(edgeGeom, edgeMat);
    this.boxLine.renderOrder = 998;
    this.gizmoGroup.add(this.boxLine);

    const facePreviewGeom = new THREE.PlaneGeometry(1, 1);
    const facePreviewMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
      clippingPlanes: [],
    });
    this.facePreview = new THREE.Mesh(facePreviewGeom, facePreviewMat);
    this.facePreview.renderOrder = 997;
    this.facePreview.visible = false;
    this.gizmoGroup.add(this.facePreview);

    this.defaultHandleMaterial = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      depthTest: false,
      transparent: true,
      opacity: 0.88,
      clippingPlanes: [],
    });
    this.hoverHandleMaterial = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      depthTest: false,
      transparent: true,
      opacity: 1,
      clippingPlanes: [],
    });
    this.activeHandleMaterial = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 1,
      clippingPlanes: [],
    });

    const sphereGeom = new THREE.SphereGeometry(1, 20, 14);
    const handles = {} as Record<FaceKey, THREE.Mesh>;
    for (const f of FACES) {
      const mesh = new THREE.Mesh(sphereGeom, this.defaultHandleMaterial);
      mesh.renderOrder = 1000;
      mesh.userData.faceKey = f.key;
      this.gizmoGroup.add(mesh);
      handles[f.key] = mesh;
      this.handleByMesh.set(mesh, f.key);
    }
    this.handles = handles;
    this.gizmoGroup.visible = false;
  }

  isEnabled() {
    return this.enabled;
  }

  getBounds() {
    return this.enabled ? new THREE.Box3(this.min, this.max) : null;
  }

  isFrameVisible() {
    return this.frameVisible;
  }

  attach(deps: ControllerDeps) {
    this.deps = deps;
    deps.scene.add(this.gizmoGroup);
    deps.domElement.addEventListener("pointermove", this.onHoverMove);
    deps.domElement.addEventListener("pointerleave", this.onHoverLeave);
  }

  // First-time enable for a model: compute AABB from modelRoot, assign
  // clippingPlanes to all materials, turn on localClippingEnabled. Subsequent
  // toggles only restore plane constants to avoid shader recompilation.
  enable(): boolean {
    const deps = this.deps;
    if (!deps) return false;
    if (this.enabled) return true;

    if (!this.hasMaterialAssignment) {
      if (!this.initBoundsFromModel()) return false;
      deps.renderer.localClippingEnabled = true;
      this.assignPlanesTo(deps.getModelRoot());
      this.hasMaterialAssignment = true;
    }

    this.syncPlaneConstants();
    this.updateGizmo();
    this.updateHandleScales();
    this.gizmoGroup.visible = this.frameVisible;
    this.enabled = true;
    deps.invalidate();
    return true;
  }

  disable() {
    if (!this.enabled) return;
    this.enabled = false;
    this.endDrag();
    this.setHovered(null);
    for (const p of this.planes) p.constant = INACTIVE_CONSTANT;
    this.gizmoGroup.visible = false;
    this.deps?.invalidate();
  }

  setFrameVisible(visible: boolean) {
    this.frameVisible = visible;
    if (!visible) {
      this.endDrag();
      this.setHovered(null);
    }
    if (this.enabled) {
      this.gizmoGroup.visible = visible;
      this.deps?.invalidate();
    }
  }

  resetBounds() {
    if (!this.deps) return;
    if (!this.initBoundsFromModel()) return;
    if (this.enabled) {
      this.syncPlaneConstants();
      this.updateGizmo();
      this.updateHandleScales();
      this.deps.invalidate();
    }
  }

  resetForNewModel() {
    this.endDrag();
    this.setHovered(null);
    this.enabled = false;
    this.frameVisible = true;
    this.hasMaterialAssignment = false;
    for (const p of this.planes) p.constant = INACTIVE_CONSTANT;
    this.gizmoGroup.visible = false;
    this.facePreview.visible = false;
    this.deps?.invalidate();
  }

  applyToNewMeshes(root: THREE.Object3D) {
    if (!this.hasMaterialAssignment) return;
    this.assignPlanesTo(root);
  }

  // Keep handles a consistent visual size on screen regardless of perspective
  // depth or model scale so foreground handles never obscure the model.
  updateHandleScales() {
    if (!this.enabled || !this.frameVisible || !this.deps) return;
    const camera = this.deps.getCamera();
    const isPersp = camera instanceof THREE.PerspectiveCamera;
    const fovFactor = isPersp
      ? Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5)
      : 0;

    for (const f of FACES) {
      const handle = this.handles[f.key];
      const isEmphasized = this.dragging === f.key || this.hovered === f.key;
      const boost = isEmphasized ? 1.3 : 1.0;
      let radius: number;
      if (isPersp) {
        const dist = Math.max(camera.position.distanceTo(handle.position), 0.1);
        radius = dist * fovFactor * 0.022 * boost;
      } else {
        const viewHeight = (camera.top - camera.bottom) / Math.max(camera.zoom, 1e-4);
        radius = viewHeight * 0.011 * boost;
      }
      handle.scale.setScalar(Math.max(radius, 0.005));
    }
  }

  dispose() {
    this.endDrag();
    this.setHovered(null);
    if (this.deps) {
      this.deps.domElement.removeEventListener("pointermove", this.onHoverMove);
      this.deps.domElement.removeEventListener(
        "pointerleave",
        this.onHoverLeave,
      );
    }
    this.gizmoGroup.parent?.remove(this.gizmoGroup);
    this.boxLine.geometry.dispose();
    (this.boxLine.material as THREE.Material).dispose();
    this.facePreview.geometry.dispose();
    (this.facePreview.material as THREE.Material).dispose();
    this.defaultHandleMaterial.dispose();
    this.hoverHandleMaterial.dispose();
    this.activeHandleMaterial.dispose();
    this.handles.pX.geometry.dispose();
    this.deps = null;
  }

  private initBoundsFromModel(): boolean {
    const deps = this.deps;
    if (!deps) return false;
    const box = deps.getModelBounds();
    if (!isFinite(box.min.x) || box.isEmpty()) return false;
    const diag = box.getSize(new THREE.Vector3()).length();
    const pad = Math.max(diag * 0.005, 0.01);
    this.min.copy(box.min).subScalar(pad);
    this.max.copy(box.max).addScalar(pad);
    this.minGap = Math.max(Math.min(diag * 0.01, 0.1), 0.02);
    return true;
  }

  private assignPlanesTo(root: THREE.Object3D) {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh & THREE.LineSegments;
      const drawable =
        mesh.isMesh || mesh.isLineSegments || (obj as THREE.Line).isLine;
      if (!drawable) return;
      if (this.handleByMesh.has(mesh as THREE.Mesh)) return;
      if (obj === this.boxLine || obj === this.facePreview) return;
      const mat = (mesh as THREE.Mesh).material as
        | THREE.Material
        | THREE.Material[];
      if (Array.isArray(mat)) {
        for (const m of mat) m.clippingPlanes = this.planes;
      } else if (mat) {
        mat.clippingPlanes = this.planes;
      }
    });
  }

  private syncPlaneConstants() {
    for (let i = 0; i < FACES.length; i++) {
      const f = FACES[i];
      const value =
        f.side > 0
          ? this.max.getComponent(f.axisIdx)
          : this.min.getComponent(f.axisIdx);
      this.planes[i].constant = f.side > 0 ? value : -value;
    }
  }

  private updateGizmo() {
    const { min, max } = this;
    const corners = [
      [min.x, min.y, min.z],
      [max.x, min.y, min.z],
      [max.x, max.y, min.z],
      [min.x, max.y, min.z],
      [min.x, min.y, max.z],
      [max.x, min.y, max.z],
      [max.x, max.y, max.z],
      [min.x, max.y, max.z],
    ];
    let p = 0;
    for (const [a, b] of EDGE_INDICES) {
      this.boxPositions[p++] = corners[a][0];
      this.boxPositions[p++] = corners[a][1];
      this.boxPositions[p++] = corners[a][2];
      this.boxPositions[p++] = corners[b][0];
      this.boxPositions[p++] = corners[b][1];
      this.boxPositions[p++] = corners[b][2];
    }
    (
      this.boxLine.geometry.attributes.position as THREE.BufferAttribute
    ).needsUpdate = true;
    this.boxLine.geometry.computeBoundingSphere();

    const cx = (min.x + max.x) * 0.5;
    const cy = (min.y + max.y) * 0.5;
    const cz = (min.z + max.z) * 0.5;
    this.handles.pX.position.set(max.x, cy, cz);
    this.handles.nX.position.set(min.x, cy, cz);
    this.handles.pY.position.set(cx, max.y, cz);
    this.handles.nY.position.set(cx, min.y, cz);
    this.handles.pZ.position.set(cx, cy, max.z);
    this.handles.nZ.position.set(cx, cy, min.z);

    this.updateFacePreview();
  }

  private updateFacePreview() {
    const activeFace = this.dragging ?? this.hovered;
    if (!activeFace || !this.enabled || !this.frameVisible) {
      this.facePreview.visible = false;
      return;
    }

    const { min, max } = this;
    const sx = Math.max(max.x - min.x, 1e-4);
    const sy = Math.max(max.y - min.y, 1e-4);
    const sz = Math.max(max.z - min.z, 1e-4);
    const cx = (min.x + max.x) * 0.5;
    const cy = (min.y + max.y) * 0.5;
    const cz = (min.z + max.z) * 0.5;

    const previewMat = this.facePreview.material as THREE.MeshBasicMaterial;
    previewMat.color.setHex(this.dragging ? 0x38bdf8 : 0xf59e0b);
    previewMat.opacity = this.dragging ? 0.2 : 0.13;

    this.facePreview.rotation.set(0, 0, 0);
    switch (activeFace) {
      case "pX":
        this.facePreview.position.set(max.x, cy, cz);
        this.facePreview.rotation.y = Math.PI / 2;
        this.facePreview.scale.set(sz, sy, 1);
        break;
      case "nX":
        this.facePreview.position.set(min.x, cy, cz);
        this.facePreview.rotation.y = Math.PI / 2;
        this.facePreview.scale.set(sz, sy, 1);
        break;
      case "pY":
        this.facePreview.position.set(cx, max.y, cz);
        this.facePreview.rotation.x = Math.PI / 2;
        this.facePreview.scale.set(sx, sz, 1);
        break;
      case "nY":
        this.facePreview.position.set(cx, min.y, cz);
        this.facePreview.rotation.x = Math.PI / 2;
        this.facePreview.scale.set(sx, sz, 1);
        break;
      case "pZ":
        this.facePreview.position.set(cx, cy, max.z);
        this.facePreview.scale.set(sx, sy, 1);
        break;
      case "nZ":
        this.facePreview.position.set(cx, cy, min.z);
        this.facePreview.scale.set(sx, sy, 1);
        break;
    }
    this.facePreview.visible = true;
  }

  private setHovered(face: FaceKey | null) {
    if (this.hovered === face) return;
    this.hovered = face;
    this.syncHandleStyles();
    this.updateFacePreview();
    this.updateHandleScales();
    if (this.deps && !this.dragging) {
      this.deps.domElement.style.cursor = face ? "grab" : "";
    }
    this.deps?.invalidate();
  }

  private syncHandleStyles() {
    for (const f of FACES) {
      const handle = this.handles[f.key];
      if (this.dragging === f.key) {
        handle.material = this.activeHandleMaterial;
      } else if (this.hovered === f.key) {
        handle.material = this.hoverHandleMaterial;
      } else {
        handle.material = this.defaultHandleMaterial;
      }
    }
  }

  private pickHandle(ev: PointerEvent): FaceKey | null {
    if (!this.enabled || !this.frameVisible || !this.deps) return null;
    this.updatePointer(ev);
    this.raycaster.setFromCamera(this.pointer, this.deps.getCamera());
    const hits = this.raycaster.intersectObjects(
      Object.values(this.handles),
      false,
    );
    if (hits.length === 0) return null;
    return (hits[0].object as THREE.Mesh).userData.faceKey as FaceKey;
  }

  private onHoverMove = (ev: PointerEvent) => {
    if (!this.enabled || !this.frameVisible || this.dragging) return;
    if (ev.buttons !== 0) {
      this.setHovered(null);
      return;
    }
    this.setHovered(this.pickHandle(ev));
  };

  private onHoverLeave = () => {
    if (!this.dragging) this.setHovered(null);
  };

  tryStartDrag(ev: PointerEvent): boolean {
    if (!this.enabled || !this.frameVisible || !this.deps) return false;
    const key = this.pickHandle(ev);
    if (!key) return false;
    this.dragging = key;
    this.deps.setControlsEnabled(false);
    this.deps.domElement.style.cursor = "grabbing";
    this.syncHandleStyles();
    this.updateFacePreview();
    this.updateHandleScales();
    this.deps.invalidate();

    const face = FACES.find((f) => f.key === key)!;
    const currentValue =
      face.side > 0
        ? this.max.getComponent(face.axisIdx)
        : this.min.getComponent(face.axisIdx);
    this.dragStartValue = currentValue;
    this.dragStartAxisParam = this.closestAxisParam(face);

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    return true;
  }

  private endDrag() {
    if (this.dragging) {
      this.deps?.setControlsEnabled(true);
      if (this.deps) {
        this.deps.domElement.style.cursor = this.hovered ? "grab" : "";
      }
    }
    this.dragging = null;
    this.syncHandleStyles();
    this.updateFacePreview();
    this.updateHandleScales();
    this.deps?.invalidate();
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
  }

  private onPointerMove = (ev: PointerEvent) => {
    if (!this.dragging || !this.deps) return;
    this.updatePointer(ev);
    this.raycaster.setFromCamera(this.pointer, this.deps.getCamera());
    const face = FACES.find((f) => f.key === this.dragging)!;
    const now = this.closestAxisParam(face);
    const delta = now - this.dragStartAxisParam;
    let newValue = this.dragStartValue + delta;

    const gap = this.minGap;
    if (face.side > 0) {
      const lo = this.min.getComponent(face.axisIdx) + gap;
      if (newValue < lo) newValue = lo;
      this.max.setComponent(face.axisIdx, newValue);
    } else {
      const hi = this.max.getComponent(face.axisIdx) - gap;
      if (newValue > hi) newValue = hi;
      this.min.setComponent(face.axisIdx, newValue);
    }
    this.syncPlaneConstants();
    this.updateGizmo();
    this.updateHandleScales();
    this.deps.invalidate();
  };

  private onPointerUp = () => {
    if (!this.dragging) return;
    this.endDrag();
  };

  private updatePointer(ev: PointerEvent) {
    if (!this.deps) return;
    const rect = this.deps.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private closestAxisParam(face: FaceDef): number {
    const handle = this.handles[face.key];
    const axisDir = new THREE.Vector3();
    axisDir.setComponent(face.axisIdx, 1);
    const origin = this.raycaster.ray.origin;
    const dir = this.raycaster.ray.direction;
    const w0 = new THREE.Vector3().subVectors(handle.position, origin);
    const a = 1;
    const b = axisDir.dot(dir);
    const c = dir.dot(dir);
    const d = axisDir.dot(w0);
    const e = dir.dot(w0);
    const denom = a * c - b * b;
    if (Math.abs(denom) < 1e-8)
      return handle.position.getComponent(face.axisIdx);
    const t = (b * e - c * d) / denom;
    return handle.position.getComponent(face.axisIdx) + t;
  }
}
