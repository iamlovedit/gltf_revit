import * as THREE from "three";
import { shadeFeatures, type TileScene, type TileBatch } from "./Features";
import { Occlusion, opaqueFaces } from "./Occlusion";

type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
interface Input {
    scene: TileScene;
    batch: TileBatch;
    vertices: number;
    indices: number;
    count: number;
}

const capacity = 65535;
const maxIndices = capacity*3;
const maxParts = 2048;
const pageBytes = (size:number)=>size*51; // 9 floats, state byte, 2 coverage floats, up to 3 uint16 indices
const overhead = maxParts*512 + 256_000;
const attribute = (size:number, n=3) => new THREE.BufferAttribute(new Float32Array(size*n),n);

class Part {
    readonly box = new THREE.Box3();
    score = 0;
    private planes?: THREE.Vector3[][];
    constructor(readonly offset: number, readonly count: number, readonly positions: THREE.BufferAttribute,
        readonly index: THREE.BufferAttribute | null, readonly selected: boolean) {}
    get faces() {
        return this.planes ??= opaqueFaces(this.positions,this.index,this.offset,this.count);
    }
    releaseFaces() { this.planes = undefined; }
}

// Only the draw pass uses this pool. The source tile keeps its buffers, BVH,
// feature IDs and selection overlays. Cache slots contain tile-local geometry
// rebased to a nearby origin. On camera movement only the index list changes.
class Page {
    readonly geometry = new THREE.BufferGeometry();
    readonly mesh: THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
    readonly position: THREE.BufferAttribute;
    readonly normal: THREE.BufferAttribute;
    readonly color: THREE.BufferAttribute;
    readonly coverage: THREE.BufferAttribute;
    readonly flags: THREE.BufferAttribute;
    readonly index: THREE.BufferAttribute;
    private cache = new WeakMap<TileBatch, Part[]>();
    private used = 0;
    private parts = 0;
    private initial = true;
    private list: Part[] = [];
    private occlusion = new Occlusion();
    private view = new THREE.Frustum();
    private projection = new THREE.Matrix4();
    private revision = -1;

    constructor(material: THREE.MeshStandardMaterial, readonly size: number) {
        this.position = attribute(size);
        this.normal = attribute(size);
        this.color = attribute(size);
        this.coverage = attribute(size,2).setUsage(THREE.DynamicDrawUsage);
        this.flags = new THREE.BufferAttribute(new Uint8Array(size),1);
        this.index = new THREE.BufferAttribute(new Uint16Array(size*3),1).setUsage(THREE.DynamicDrawUsage);
        this.geometry.setAttribute("position",this.position);
        this.geometry.setAttribute("normal",this.normal);
        this.geometry.setAttribute("color",this.color);
        this.geometry.setAttribute("featureState",this.flags);
        this.geometry.setAttribute("tileCoverage",this.coverage);
        this.geometry.setIndex(this.index);
        const style = new THREE.MeshStandardMaterial({
            vertexColors:true, metalness:material.metalness, roughness:material.roughness, side:material.side,
        });
        shadeFeatures(style);
        this.mesh = new THREE.Mesh(this.geometry,style);
        this.mesh.frustumCulled = false;
    }

    private append(input:Input) {
        const {batch,scene,count} = input;
        const {object,flags} = batch;
        const source = object.geometry;
        const pos = source.getAttribute("position"), normal = source.getAttribute("normal");
        const color = (object.material as THREE.MeshStandardMaterial).color;
        const base = scene.root.matrix.clone();
        const origin = this.mesh.position;
        base.elements[12] -= origin.x;
        base.elements[13] -= origin.y;
        base.elements[14] -= origin.z;
        const matrix = new THREE.Matrix4();
        const n = new THREE.Matrix3();
        const v = new THREE.Vector3();
        const entries: Part[] = [];
        for (let k=0;k<count;k++) {
            const instanced = object instanceof THREE.InstancedMesh;
            if (instanced) {
                if (flags.array[k]===2) continue;
                object.getMatrixAt(k,matrix);
                matrix.premultiply(base);
            } else matrix.copy(base);
            n.getNormalMatrix(matrix);
            const part = new Part(this.used,input.indices/count,this.position,source.index,
                instanced ? flags.array[k]===1 : flags.array.includes(1));
            for (let j=0;j<pos.count;j++) {
                const at = this.used++;
                v.fromBufferAttribute(pos,j).applyMatrix4(matrix);
                this.position.setXYZ(at,v.x,v.y,v.z);
                part.box.expandByPoint(v.fromBufferAttribute(this.position,at));
                v.fromBufferAttribute(normal,j).applyNormalMatrix(n);
                this.normal.setXYZ(at,v.x,v.y,v.z);
                this.color.setXYZ(at,color.r,color.g,color.b);
                this.flags.setX(at,flags.array[instanced?k:j]);
            }
            entries.push(part);
        }
        this.parts += entries.length;
        this.cache.set(batch,entries);
        return entries;
    }

    update(inputs: Input[], camera:Camera, projection:THREE.Matrix4, revision:number,
        stats: DrawStats, cull:boolean) {
        let end = this.used, parts = this.parts;
        for (const i of inputs) if (!this.cache.has(i.batch)) {
            end += i.vertices;
            parts += i.count;
        }
        if (end>this.size || parts>maxParts || this.revision!==revision ||
            camera.position.distanceToSquared(this.mesh.position)>512*512) {
            this.cache = new WeakMap();
            this.used = this.parts = 0;
            this.revision = revision;
            this.mesh.position.copy(camera.position).round();
        }
        const origin = this.mesh.position;
        this.view.setFromProjectionMatrix(this.projection.makeTranslation(origin.x,origin.y,origin.z).premultiply(projection));
        const before = this.used;
        this.occlusion.begin(camera,origin);
        this.list.length = 0;
        for (const input of inputs) {
            const cached = this.cache.get(input.batch);
            const entries = cached ?? this.append(input);
            const x = Math.fround(input.scene.coverage.x), y = Math.fround(input.scene.coverage.y);
            const start = entries[0]?.offset;
            if (start!==undefined && (!cached || this.coverage.getX(start)!==x || this.coverage.getY(start)!==y)) {
                const length = entries.length*input.batch.object.geometry.attributes.position.count;
                for (let i=start; i<start+length; i++) this.coverage.setXY(i,x,y);
                this.maskStart = Math.min(this.maskStart,start);
                this.maskEnd = Math.max(this.maskEnd,start+length);
            }
            for (const part of entries) {
                if (!part.selected && !this.view.intersectsBox(part.box)) {
                    stats.outside++;
                    continue;
                }
                this.list.push(part);
                if (cull && x===0 && y===1 && part.count<=192) this.occlusion.consider(part);
            }
        }
        if (cull) this.occlusion.build(camera);
        let written = 0, dirty = false;
        const buffer = this.index.array;
        for (const part of this.list) {
            if (cull && !part.selected && this.occlusion.hidden(part.box)) {
                stats.occluded++;
                stats.occludedTriangles += part.count/3;
                continue;
            }
            const ix = part.index?.array;
            for (let j=0;j<part.count;j++) {
                const value = part.offset + (ix ? ix[j] : j);
                if (buffer[written]!==value) dirty = true;
                buffer[written++] = value;
            }
        }
        this.geometry.setDrawRange(0,written);
        this.mesh.visible = written>0;
        // A fully culled page can have outstanding changes. Send them when the
        // mesh becomes visible again, including if no further slots were added.
        if (this.used>before) this.dirtyFrom = Math.min(this.dirtyFrom,before);
        if (!written) return;
        if (this.initial) {
            stats.uploaded += pageBytes(this.size);
            this.initial = false;
        } else {
            if (this.dirtyFrom<this.used) {
                for (const attr of [this.position,this.normal,this.color,this.flags]) {
                    attr.addUpdateRange(this.dirtyFrom*attr.itemSize,(this.used-this.dirtyFrom)*attr.itemSize);
                    attr.needsUpdate = true;
                }
                stats.uploaded += (this.used-this.dirtyFrom)*37;
            }
            if (this.maskStart<this.maskEnd) {
                this.coverage.addUpdateRange(this.maskStart*2,(this.maskEnd-this.maskStart)*2);
                this.coverage.needsUpdate = true;
                stats.uploaded += (this.maskEnd-this.maskStart)*8;
            }
            if (dirty) {
                this.index.addUpdateRange(0,written);
                this.index.needsUpdate = true;
                stats.uploaded += written*2;
            }
        }
        this.dirtyFrom = capacity;
        this.maskStart = capacity;
        this.maskEnd = 0;
    }
    private dirtyFrom = capacity;
    private maskStart = capacity;
    private maskEnd = 0;

    hidden(box:THREE.Box3) {
        const local = box.clone();
        local.min.sub(this.mesh.position);
        local.max.sub(this.mesh.position);
        return this.occlusion.hidden(local);
    }

    dispose() {
        this.mesh.removeFromParent();
        this.mesh.material.dispose();
        this.geometry.dispose();
    }
}

interface DrawStats {
    batchSources: number;
    crossTileGroups: number;
    occluded: number;
    occludedTiles: number;
    occludedTriangles: number;
    outside: number;
    uploaded: number;
}
const counters = ():DrawStats=>({batchSources:0,crossTileGroups:0,occluded:0,occludedTiles:0,
    occludedTriangles:0,outside:0,uploaded:0});

export class DetailBatcher {
    private pages = new Map<string,Page>();
    private suppressed: THREE.Object3D[] = [];
    stats = counters();

    get gpu() {
        let bytes = 0;
        for (const page of this.pages.values()) bytes+=pageBytes(page.size);
        return bytes;
    }
    get cpu() { return this.gpu + this.pages.size*overhead; }

    // Restore the original rendering objects before picking or the next update.
    restore() {
        for (const obj of this.suppressed) obj.visible = true;
        this.suppressed.length = 0;
        for (const page of this.pages.values()) page.mesh.visible = false;
    }

    update(container:THREE.Group, draw:Set<TileScene>, camera:Camera, projection:THREE.Matrix4, revision:number,
        budget:{cpu:number;gpu:number;upload:number}, cull:boolean) {
        this.restore();
        this.stats = counters();
        const groups = new Map<string,Input[]>();
        for (const scene of draw) {
            if (scene.tile.proxy || scene.tile.box.distanceToPoint(camera.position)>512 ||
                scene.tile.box.getSize(new THREE.Vector3()).length()>512 || scene.root.matrix.determinant()<=0) continue;
            for (const batch of scene.batches) {
                const {object,material,flags} = batch;
                const geo = object.geometry;
                if (!object.visible || !(material instanceof THREE.MeshStandardMaterial) || !material.depthWrite ||
                    material.transparent || material.vertexColors || material.wireframe || material.flatShading ||
                    material.side===THREE.BackSide ||
                    !geo.attributes.normal || !(geo.attributes.position instanceof THREE.BufferAttribute)) continue;
                // The section tool keeps its planes attached after being turned
                // off. A plane wholly outside the tile cannot cut its geometry.
                if (material.clippingPlanes?.length) {
                    const bounds = scene.tile.box.getBoundingSphere(new THREE.Sphere());
                    if (material.clippingPlanes.some(p=>p.distanceToSphere(bounds)<=0)) continue;
                }
                const instanced = object instanceof THREE.InstancedMesh;
                // Partially hidden merged geometry cannot be a solid occluder.
                if (!instanced && flags.array.includes(2)) continue;
                const count = instanced ? object.count : 1;
                const vertices = count*geo.attributes.position.count;
                const indices = count*(geo.index?.count ?? geo.attributes.position.count);
                if (!indices || vertices>capacity/4 || indices>maxIndices/4 || count>maxParts/2) continue;
                const key = [material.metalness,material.roughness,material.side].join("/");
                let group = groups.get(key);
                if (!group) groups.set(key,group=[]);
                group.push({scene,batch,vertices,indices,count});
            }
        }
        const active = new Set<string>();
        // Prefer groups that replace the largest number of calls. Leaves that
        // don't fit stay on their original draw path with unchanged detail.
        for (const [key,items] of [...groups].sort((a,b)=>b[1].length-a[1].length)) {
            if (active.size>=2) break;
            let vertices = 0, indices = 0, parts = 0;
            const inputs = items.filter(i=>{
                if (vertices+i.vertices>capacity || indices+i.indices>maxIndices || parts+i.count>maxParts) return false;
                vertices+=i.vertices;
                indices+=i.indices;
                parts+=i.count;
                return true;
            });
            if (inputs.length<2) continue;
            let page = this.pages.get(key);
            const size = Math.max(page?.size ?? 0, vertices<=8192 && indices<=8192*3 ? 8192 : capacity);
            const bytes = pageBytes(size);
            if (bytes>budget.upload || bytes>budget.gpu || bytes+overhead>budget.cpu) continue;
            budget.gpu-=bytes;
            budget.cpu-=bytes+overhead;
            budget.upload-=bytes;
            active.add(key);
            if (page && page.size<size) {
                page.dispose();
                page = undefined;
            }
            if (!page) {
                page = new Page(inputs[0].batch.material as THREE.MeshStandardMaterial,size);
                this.pages.set(key,page);
                container.add(page.mesh);
            }
            page.update(inputs,camera,projection,revision,this.stats,cull);
            this.stats.batchSources += inputs.length;
            if (inputs.some(i=>i.scene!==inputs[0].scene)) this.stats.crossTileGroups++;
            for (const {batch} of inputs) {
                this.suppressed.push(batch.object);
                batch.object.visible = false;
            }
            // Proxies may be occludees, never blockers. They can be skipped only
            // when the entire tile lies behind a fully opaque detail face.
            if (cull) for (const scene of draw) {
                if (!scene.tile.proxy || !scene.root.visible || !page.hidden(scene.tile.box)) continue;
                this.suppressed.push(scene.root);
                scene.root.visible = false;
                this.stats.occludedTiles++;
            }
        }
        for (const [key,page] of this.pages) if (!active.has(key)) {
            page.dispose();
            this.pages.delete(key);
        }
    }

    dispose() {
        this.restore();
        for (const page of this.pages.values()) page.dispose();
        this.pages.clear();
        this.stats = counters();
    }
}
