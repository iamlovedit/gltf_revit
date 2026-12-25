import * as THREE from "three";
import { acceleratedRaycast, MeshBVH } from "three-mesh-bvh";
import type { Attributes, FeatureRange, PackedBatch, TilePayload } from "./TileGeometry";
import { gltfToTile, placedKey, type Tile } from "./Catalog";

export interface Feature {
    key: string;
    extras: Attributes;
    box: THREE.Box3;
    tiles: string[];
}

export class FeatureManager {
    selected: Feature | null = null;
    isolated: Feature | null = null;
    readonly hidden = new Map<string, Feature>();
    readonly offLayers = new Set<string>();
    revision = 0;

    get hiddenCount() { return this.hidden.size + (this.isolated ? 1 : 0); }

    state(key: string, extras: Attributes) {
        if (this.hidden.has(key) || (this.isolated && this.isolated.key !== key) ||
            (typeof extras.layer === "string" && this.offLayers.has(extras.layer))) return 2;
        return this.selected?.key === key ? 1 : 0;
    }

    filterProxy(tile: Tile) {
        if (!tile.proxy) return false;
        if (this.isolated || (this.offLayers.size && (!tile.layers || tile.layers.some(l=>this.offLayers.has(l))))) return true;
        for (const f of this.hidden.values()) {
            if (f.tiles.some(id=>id.startsWith(tile.id))) return true;
            if (f.extras.fragment != null && tile.box.intersectsBox(f.box)) return true;
        }
        return false;
    }

    clear() {
        this.isolated = null;
        this.hidden.clear();
        this.revision++;
    }
}

export function boxFromArray(values: number[]) {
    return new THREE.Box3(new THREE.Vector3().fromArray(values), new THREE.Vector3().fromArray(values,3));
}

export function shadeFeatures(material: THREE.Material, coverage?: THREE.Vector2) {
    material.customProgramCacheKey = () => coverage ? "tile-lod" : "batch-lod";
    // Each feature has disjoint vertex or instance slots. One byte holds visible / selected / hidden.
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = "attribute float featureState; varying float vFeature;\n" + shader.vertexShader.replace(
            "#include <project_vertex>",
            "#include <project_vertex>\nvFeature=featureState; if(featureState>1.5) gl_Position=vec4(2.,2.,2.,1.);");
        // Adjacent levels own complementary, stable screen-space samples. This keeps
        // the normal depth test, including when both cuts contain coplanar faces.
        if (coverage) {
            shader.uniforms.lodCoverage = { value: coverage };
        } else {
            shader.vertexShader = "attribute vec2 tileCoverage; varying vec2 lodCoverage;\n" +
                shader.vertexShader.replace("#include <project_vertex>",
                    "#include <project_vertex>\nlodCoverage=tileCoverage;");
        }
        const qualifier = coverage ? "uniform" : "varying";
        shader.fragmentShader = "varying float vFeature; "+qualifier+" vec2 lodCoverage;\n" + shader.fragmentShader.replace(
            "#include <clipping_planes_fragment>",
            `#include <clipping_planes_fragment>
            if (lodCoverage.x > 0.0 || lodCoverage.y < 1.0) {
                float sampleId = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056,0.00583715))));
                if (sampleId < lodCoverage.x || sampleId >= lodCoverage.y) discard;
            }`).replace(
            "#include <opaque_fragment>",
            "if(vFeature>0.5) outgoingLight=vec3(0.05,0.65,1.);\n#include <opaque_fragment>");
    };
}

function makeBatch(data: PackedBatch, coverage: THREE.Vector2) {
    const geometry = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(data.attributes)) {
        geometry.setAttribute(name, new THREE.BufferAttribute(a.array,a.size,a.normalized));
    }
    if (data.index) geometry.setIndex(new THREE.BufferAttribute(data.index,1));
    if (data.tree) geometry.boundsTree = MeshBVH.deserialize(data.tree,geometry,{ setIndex:false });
    const { metalness, roughness, ...base } = data.material;
    const material = data.lines ? new THREE.LineBasicMaterial(base) :
        new THREE.MeshStandardMaterial({ ...base, metalness, roughness, flatShading:!data.attributes.normal });
    const count = data.ranges[data.ranges.length-1].end;
    const flags = data.instances ? new THREE.InstancedBufferAttribute(new Uint8Array(count),1) :
        new THREE.BufferAttribute(new Uint8Array(count),1);
    geometry.setAttribute("featureState", flags);
    shadeFeatures(material,coverage);
    let object: THREE.Mesh | THREE.LineSegments;
    if (data.instances) {
        const instanced = new THREE.InstancedMesh(geometry,material,count);
        instanced.instanceMatrix = new THREE.InstancedBufferAttribute(data.instances,16);
        instanced.computeBoundingSphere();
        object = instanced;
    } else if (data.lines) {
        object = new THREE.LineSegments(geometry,material);
    } else {
        object = new THREE.Mesh(geometry,material);
        if (geometry.boundsTree) object.raycast = acceleratedRaycast;
    }
    geometry.computeBoundingSphere();
    return { object, material, flags, ranges: data.ranges };
}

function featureRange(hit: THREE.Intersection, ranges: FeatureRange[]) {
    const g = (hit.object as THREE.Mesh).geometry;
    const vertex = hit.instanceId ?? hit.face?.a ?? (g.index ? g.index.getX(hit.index!) : hit.index);
    if (vertex == null) return undefined;
    let lo = 0, hi = ranges.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (vertex >= ranges[mid].end) lo = mid+1;
        else hi = mid;
    }
    return ranges[lo];
}

export type TileBatch = ReturnType<typeof makeBatch>;

export class TileScene {
    readonly root = new THREE.Group();
    readonly coverage = new THREE.Vector2(0,1);
    readonly batches: ReturnType<typeof makeBatch>[];
    private applied = -1;
    private overlays: (THREE.Mesh | THREE.LineSegments)[] = [];

    constructor(readonly tile: Tile, data: TilePayload) {
        if (tile.placement && !tile.proxy) {
            for (const batch of data.batches) for (const range of batch.ranges) {
                range.key = placedKey(tile.placement, range.key);
                range.extras = { ...range.extras, featureKey: range.key, placement: tile.placement };
                if (range.extras.moduleRelative === true) {
                    range.extras.instancePath = tile.placement + (range.extras.instancePath ?? "");
                    delete range.extras.moduleRelative;
                }
            }
        }
        this.root.matrixAutoUpdate = false;
        this.root.matrix.copy(tile.world).multiply(gltfToTile);
        this.batches = data.batches.map(batch => makeBatch(batch,this.coverage));
        for (const batch of this.batches) this.root.add(batch.object);
        this.root.updateMatrixWorld(true);
    }

    apply(features: FeatureManager) {
        if (this.applied === features.revision) return;
        this.clearOverlays();
        for (const { ranges, flags, object } of this.batches) {
            let visible = false;
            for (const range of ranges) {
                const value = features.state(range.key,range.extras);
                if (value === 1) this.highlight(object,range);
                if (flags.array[range.start] !== value) {
                    flags.array.fill(value,range.start,range.end);
                    flags.addUpdateRange(range.start,range.end-range.start);
                    flags.needsUpdate = true;
                }
                visible ||= value !== 2;
            }
            object.visible = visible;
        }
        this.applied = features.revision;
    }

    // An occluded component must still be locatable. Copy only its own position/index span
    // for an unlit translucent pass, leaving the batch, BVH and regular depth test intact.
    private highlight(object: THREE.Mesh | THREE.LineSegments, range: FeatureRange) {
        const geometry = new THREE.BufferGeometry();
        const instance = object instanceof THREE.InstancedMesh;
        const source = object.geometry;
        const position = source.getAttribute("position");
        const first = instance ? 0 : range.start;
        const end = instance ? position.count : range.end;
        geometry.setAttribute("position",new THREE.BufferAttribute(
            position.array.slice(first*3,end*3),3,position.normalized));
        if (source.index) {
            const indices: number[] = [];
            for (const i of source.index.array) if (i >= first && i < end) indices.push(i-first);
            geometry.setIndex(indices);
        }
        const style = {
            color:0x38bdf8, depthTest:false, depthWrite:false, opacity:.5, transparent:true,
        };
        const marker = object instanceof THREE.LineSegments ?
            new THREE.LineSegments(geometry,new THREE.LineBasicMaterial(style)) :
            new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({ ...style, side:THREE.DoubleSide }));
        marker.renderOrder = 1000;
        marker.material.clippingPlanes = (object.material as THREE.Material).clippingPlanes;
        if (instance) {
            marker.matrixAutoUpdate = false;
            object.getMatrixAt(range.start,marker.matrix);
        }
        this.root.add(marker);
        this.overlays.push(marker);
    }

    private clearOverlays() {
        for (const obj of this.overlays) {
            obj.removeFromParent();
            obj.geometry.dispose();
            (obj.material as THREE.Material).dispose();
        }
        this.overlays = [];
    }

    feature(range: FeatureRange): Feature {
        return { key:range.key, extras:range.extras, tiles:[this.tile.id],
            box:boxFromArray(range.bounds).applyMatrix4(this.root.matrix) };
    }

    find(key: string) {
        let result: Feature | undefined;
        for (const batch of this.batches) for (const range of batch.ranges) {
            if (range.key !== key) continue;
            if (!result) result = this.feature(range);
            else result.box.union(this.feature(range).box);
        }
        return result;
    }

    intersect(ray: THREE.Raycaster, clip: THREE.Box3 | null, maxDistance: number) {
        if (!ray.ray.intersectsBox(this.tile.box.clone().expandByScalar(ray.params.Line?.threshold ?? 0))) return null;
        let result: { distance: number; point: THREE.Vector3; feature: Feature } | null = null;
        for (const { object, flags, ranges } of this.batches) {
            if (!object.visible) continue;
            for (const hit of ray.intersectObject(object,false)) {
                if (hit.distance >= maxDistance) break;
                if (clip && !clip.containsPoint(hit.point)) continue;
                const range = featureRange(hit,ranges);
                if (!range || flags.array[range.start] === 2) continue;
                result = { distance:hit.distance, point:hit.point, feature:this.feature(range) };
                maxDistance = hit.distance;
                break;
            }
        }
        return result;
    }

    dispose() {
        this.clearOverlays();
        this.root.removeFromParent();
        for (const { object, material } of this.batches) {
            if (object instanceof THREE.InstancedMesh) object.dispose();
            object.geometry.dispose();
            material.dispose();
        }
        this.root.clear();
    }
}
