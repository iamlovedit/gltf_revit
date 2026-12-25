import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { MeshBVH, type SerializedBVH } from "three-mesh-bvh";

export type Attributes = Record<string, unknown>;

export interface FeatureRange {
    key: string;
    start: number;
    end: number;
    extras: Attributes;
    bounds: number[];
}

export interface PackedBatch {
    lines: boolean;
    attributes: Record<string, { array: THREE.TypedArray; size: number; normalized: boolean }>;
    index?: THREE.TypedArray;
    instances?: Float32Array;
    tree?: SerializedBVH;
    ranges: FeatureRange[];
    material: {
        color: number;
        opacity: number;
        transparent: boolean;
        side: THREE.Side;
        vertexColors: boolean;
        metalness: number;
        roughness: number;
    };
}

export interface TilePayload {
    batches: PackedBatch[];
    meta: Attributes;
    cpu: number;
    gpu: number;
}

interface Part {
    copies?: Float32Array;
    key: string;
    extras: Attributes;
    geometry: THREE.BufferGeometry;
    transform: THREE.Matrix4;
    material: THREE.MeshStandardMaterial;
    lines: boolean;
    bounds: number[];
}

function collect(root: THREE.Object3D, tileId: string, proxy: boolean): Part[] {
    root.updateMatrixWorld(true);
    const parts: Part[] = [];
    root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        const lines = !!(object as THREE.LineSegments).isLineSegments;
        if (!mesh.isMesh && !lines) return;
        const instanced = object instanceof THREE.InstancedMesh;
        if (Array.isArray(mesh.material) || (instanced && !proxy)) {
            throw new Error("请先将多材质组和扩展实例转换为标准 GLB 节点");
        }
        const material = mesh.material as THREE.MeshStandardMaterial;
        if (material.map || material.normalMap || material.emissiveMap) throw new Error("当前分块只支持静态无纹理材质");
        const extras: Attributes = {};
        for (let parent: THREE.Object3D | null = object; parent && parent !== root; parent = parent.parent) {
            for (const [k,v] of Object.entries(parent.userData)) if (!(k in extras)) extras[k] = v;
        }
        const geometry = mesh.geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const box = geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
        const key = typeof extras.featureKey === "string" ? extras.featureKey :
            JSON.stringify([tileId, extras.elementId ?? extras.handle ?? parts.length]);
        let copies: Float32Array | undefined;
        if (instanced) {
            copies = new Float32Array(object.count*16);
            const matrix = new THREE.Matrix4();
            for (let i = 0; i < object.count; i++) {
                object.getMatrixAt(i,matrix);
                matrix.premultiply(object.matrixWorld).toArray(copies,i*16);
            }
        }
        parts.push({ key, extras, geometry, transform: mesh.matrixWorld, material, lines, copies,
            bounds: [...box.min.toArray(), ...box.max.toArray()] });
    });
    return parts;
}

function transformed(part: Part) {
    const geo = part.geometry.clone().applyMatrix4(part.transform);
    // Once transforms are baked, the renderer cannot flip face winding for a mirrored instance.
    if (!part.lines && part.transform.determinant() < 0) {
        if (!geo.index) geo.setIndex(Array.from({ length: geo.attributes.position.count }, (_, i) => i));
        const ix = geo.index!.array;
        for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i+1]] = [ix[i+1], ix[i]];
    }
    return geo;
}

function pack(parts: Part[], instance: boolean): PackedBatch {
    const { material, lines, copies } = parts[0];
    let start = 0;
    const ranges = parts.map(({ key, extras, geometry, bounds }) => {
        const end = start + (copies ? copies.length/16 : instance ? 1 : geometry.attributes.position.count);
        const range = { key, extras, start, end, bounds };
        start = end;
        return range;
    });
    const geo = instance ? parts[0].geometry.clone() :
        parts.length === 1 ? transformed(parts[0]) : mergeGeometries(parts.map(transformed));
    if (!geo) throw new Error("同批顶点布局不兼容");
    const instances = copies ?? (instance ? new Float32Array(parts.length * 16) : undefined);
    if (instances && !copies) parts.forEach((p, i) => p.transform.toArray(instances, 16 * i));
    // BVH may reorder triangle indices. Ownership is indexed by vertex, never by the old face order.
    const tree = !lines && (geo.index?.count ?? geo.attributes.position.count) > 768
        ? MeshBVH.serialize(new MeshBVH(geo), { cloneBuffers: false }) : undefined;
    const attributes: PackedBatch["attributes"] = {};
    for (const [name, attr] of Object.entries(geo.attributes)) {
        if ("isInterleavedBufferAttribute" in attr) throw new Error("需要非交错顶点布局");
        attributes[name] = { array: attr.array, size: attr.itemSize, normalized: attr.normalized };
    }
    return {
        lines, attributes, index: geo.index?.array, instances, ranges, tree,
        material: {
            color: material.color.getHex(), opacity: material.opacity,
            transparent: material.transparent, side: material.side, vertexColors: material.vertexColors,
            metalness: material.metalness ?? 0, roughness: material.roughness ?? 1,
        }
    };
}

// Tile-local batching keeps eviction independent across spatial boundaries.
export function packScene(root: THREE.Object3D, meta: Attributes, tileId: string): TilePayload {
    const groups = new Map<string, Part[]>();
    const batches: PackedBatch[] = [];
    const owners = new Map<number,string>();
    for (const part of collect(root, tileId, meta.proxy === true)) {
        const { geometry, material, lines } = part;
        if (part.copies) {
            batches.push(pack([part],true));
            continue;
        }
        if (meta.datasetId && !meta.proxy) {
            const { featureKey, localFeatureId, elementId, handle } = part.extras;
            if (typeof featureKey !== "string" || !featureKey || typeof localFeatureId !== "number" ||
                !Number.isSafeInteger(localFeatureId) || localFeatureId < 0 ||
                (owners.has(localFeatureId) && owners.get(localFeatureId) !== featureKey) ||
                (elementId != null && typeof elementId !== "string") || (handle != null && typeof handle !== "string")) {
                throw new Error("块内构件映射损坏");
            }
            owners.set(localFeatureId,featureKey);
        }
        const layout = Object.entries(geometry.attributes).map(([key, value]) =>
            [key, value.itemSize, value.array.constructor.name, value.normalized].join("/")).sort();
        const key = JSON.stringify([material.uuid, lines, !!geometry.index, layout,
            part.transform.determinant() < 0, material.transparent ? part.key : ""]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(part);
    }
    for (const parts of groups.values()) {
        const shared = new Map<THREE.BufferGeometry, Part[]>();
        const unique: Part[] = [];
        for (const part of parts) {
            if (part.lines || part.transform.determinant() < 0) unique.push(part);
            else {
                if (!shared.has(part.geometry)) shared.set(part.geometry, []);
                shared.get(part.geometry)!.push(part);
            }
        }
        for (const items of shared.values()) {
            if (items.length > 1) batches.push(pack(items, true));
            else unique.push(items[0]);
        }
        if (unique.length) batches.push(pack(unique, false));
    }
    if (!batches.length) throw new Error("块内没有可绘制内容");
    let cpu = 0, gpu = 0;
    for (const b of batches) {
        gpu += (b.index?.byteLength ?? 0) + (b.instances?.byteLength ?? 0) + b.ranges[b.ranges.length-1].end;
        for (const attr of Object.values(b.attributes)) gpu += attr.array.byteLength;
        for (const buffer of b.tree?.roots ?? []) cpu += buffer.byteLength;
        cpu += JSON.stringify(b.ranges).length * 2 + b.ranges.length * 128 + 2048;
    }
    return { batches, meta, cpu: cpu + gpu, gpu };
}
