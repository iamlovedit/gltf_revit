import * as THREE from "three";
import { type Layer, type Metadata, type SearchHit, type Tile, parseManifest, searchIndex, validateVersion } from "./Catalog";
import { boxFromArray, type Feature, FeatureManager, TileScene } from "./Features";
import type { TilePayload } from "./TileGeometry";
import { Transport } from "./Transport";
import { LodTransition } from "./LodTransition";
import { DetailBatcher } from "./DetailBatcher";
import { decodeLeaf, inflateLeaf } from "./IndexCodec.mjs";

export interface StreamStats {
    resident: number;
    visible: number;
    pending: number;
    visited: number;
    cpu: number;
    gpu: number;
    uploaded: number;
    failures: number;
    message: string;
    limited: boolean;
    firstFrameMs: number;
}

export interface StreamHost {
    container: THREE.Group;
    invalidate(): void;
    prepare(scene: THREE.Group): Promise<void>;
    upload(scene: THREE.Group): void;
    orient(bounds: THREE.Box3, animate: boolean): void;
    select(data: Record<string,unknown> | null): void;
    hidden(count: number): void;
    report(stats: StreamStats): void;
}

type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
type Stage = "download" | "buffer" | "decode" | "compile" | "upload" | "resident" | "failed";

interface Entry {
    tile: Tile;
    stage: Stage;
    controller: AbortController;
    touched: number;
    cpu: number;
    gpu: number;
    buffer?: ArrayBuffer;
    payload?: TilePayload;
    page?: Tile;
    scene?: TileScene;
    error?: string;
}

export const budgets = { cpu: 1_000_000_000, gpu: 512_000_000, upload: 4_000_000, sse: 36, drawTiles: 128 };

export function screenError(tile: Tile, camera: Camera, height: number) {
    const scale = Math.abs(camera.projectionMatrix.elements[5]) * height * .5;
    if (camera instanceof THREE.OrthographicCamera) return scale * tile.error;
    return tile.error * scale / Math.max(1e-6,tile.box.distanceToPoint(camera.position));
}

export class StreamingEngine {
    readonly features = new FeatureManager();
    readonly transport = new Transport();
    readonly cache = new Map<Tile, Entry>();
    readonly session = new AbortController();
    readonly visible = new Set<TileScene>();
    private readonly transitions = new LodTransition(
        typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
    private drawing = new Set<TileScene>();
    private previousRevision = -1;
    private prefetch = 0;
    readonly layers: Layer[] = [];
    readonly view = new THREE.Frustum();
    private readonly projection = new THREE.Matrix4();
    private readonly start = performance.now();
    private readonly wanted = new Map<Tile, number>();
    private readonly forced = new Set<string>();
    private root?: Tile;
    private url = "";
    private catalogBytes = 0;
    private frame = 0;
    private travelling = false;
    private clipped: THREE.Box3 | null = null;
    private ticked = 0;
    private limited = false;
    private splitCount = 0;
    private threshold = budgets.sse;
    private firstFrame = 0;
    private timings = { directory:0, content:0, decoded:0, uploaded:0 };
    private lastReport = -Infinity;
    private uploaded = 0;
    private evictions = 0;
    private lastPending = -1;
    private lastVisible = -1;
    private notice = "";
    private locateTarget?: SearchHit;
    private resolveReady?: () => void;
    private rejectReady?: (err: Error) => void;
    meta: Metadata = {};

    private readonly detail = new DetailBatcher();
    private optimizeMs = 0;
    constructor(private host: StreamHost, readonly limits = budgets,
        private drawMode: "baseline" | "batch" | "both" = "both") {}

    get bounds() { return this.root?.box; }

    async open(url: string) {
        this.url = url;
        const raw = await this.transport.read(url,this.session.signal,4_000_000);
        this.session.signal.throwIfAborted();
        const { root, meta } = parseManifest(JSON.parse(new TextDecoder().decode(raw)), url);
        this.root = root;
        this.timings.directory = performance.now() - this.start;
        this.meta = meta;
        this.catalogBytes = raw.byteLength*4;
        this.layers.push(...(meta.layers ?? []));
        this.host.orient(root.box,false);
        await new Promise<void>((resolve,reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
            this.host.invalidate();
        });
        return meta;
    }

    async *search(field: string, query: string, signal: AbortSignal, placement?: string) {
        const active = AbortSignal.any([signal,this.session.signal]);
        active.throwIfAborted();
        // Account for inflated binary leaves as well as JSON directory pages.
        let bytes = 0;
        const sizes = new WeakMap<object,number>();
        const read = async (url: string, abort: AbortSignal) => {
            const buffer = await this.transport.read(url,abort,4_000_000);
            abort.throwIfAborted();
            const leaf = /\/(\d+)\.bin$/.exec(new URL(url).pathname);
            if (leaf && this.usage().cpu + 8_000_000 > this.limits.cpu)
                throw new Error("查询解压预算不足");
            const raw = leaf ? await inflateLeaf(buffer,abort) : new Uint8Array(buffer);
            abort.throwIfAborted();
            const cost = raw.byteLength*4 + (leaf ? buffer.byteLength : 0);
            if (bytes + cost > 32_000_000 || this.usage().cpu + cost > this.limits.cpu)
                throw new Error("查询占用过大，请缩小检索范围");
            const page = leaf ? decodeLeaf(raw,Number(leaf[1])) : JSON.parse(new TextDecoder().decode(raw));
            sizes.set(page,cost);
            this.catalogBytes += cost;
            bytes += cost;
            return page;
        };
        read.release = (page: object) => {
            if (released) return;
            const size = sizes.get(page) ?? 0;
            sizes.delete(page);
            bytes -= size;
            this.catalogBytes -= size;
        };
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            if (!this.session.signal.aborted) this.catalogBytes -= bytes;
        };
        active.addEventListener("abort",release,{ once:true });
        try {
            yield* searchIndex(this.meta,this.url,read,field,query,active,placement);
        } finally {
            active.removeEventListener("abort",release);
            release();
        }
    }

    locate(hit: SearchHit) {
        const bounds = boxFromArray(hit.bounds);
        if (this.features.state(hit.key,{layer:hit.layer}) === 2 ||
            (this.clipped && !bounds.intersectsBox(this.clipped))) {
            this.notice = "目标被图层、隐藏条件或剖面框排除";
        } else {
            this.forced.clear();
            for (const tile of hit.tiles ?? [hit.tile]) this.forced.add(tile);
            this.locateTarget = hit;
            this.notice = "正在调入目标构件";
            this.host.orient(bounds,true);
        }
        this.lastReport = -Infinity;
        this.host.invalidate();
    }

    private select(feature: Feature | null) {
        this.features.selected = feature;
        this.features.revision++;
        this.host.select(feature?.extras ?? null);
        this.host.invalidate();
    }

    clearSelection() {
        this.forced.clear();
        this.locateTarget = undefined;
        this.notice = "";
        this.select(null);
    }

    hitTest(ray: THREE.Raycaster) {
        let closest: ReturnType<TileScene["intersect"]> = null;
        let source: TileScene | undefined;
        for (const scene of this.visible) {
            const hit = scene.intersect(ray,this.clipped,closest?.distance ?? Infinity);
            if (hit) { closest = hit; source = scene; }
        }
        return closest && source ? { closest,source } : null;
    }

    pick(ray: THREE.Raycaster) {
        const hit = this.hitTest(ray);
        this.clearSelection();
        if (!hit) return;
        const { closest,source } = hit;
        if (source.tile.proxy) {
            // A coarse cluster has no element identity. Zoom to the hit before another precise pick.
            const extent = Math.max(.1,source.tile.box.getSize(new THREE.Vector3()).length() * .08);
            this.host.orient(new THREE.Box3().setFromCenterAndSize(closest.point,new THREE.Vector3().setScalar(extent)),true);
            this.notice = "已放大概览区域，请在细化后点选构件";
            return;
        }
        const f = source.find(closest.feature.key) ?? closest.feature;
        for (const other of this.visible) {
            if (other === source || other.tile.proxy) continue;
            const part = other.find(f.key);
            if (part) { f.box.union(part.box); f.tiles.push(other.tile.id); }
        }
        this.select(f);
        if (f.extras.fragment != null && this.meta.indexUri) void this.resolveFragments(f);
    }

    private async resolveFragments(f: Feature) {
        try {
            const cursor = this.search("key",f.key,this.session.signal);
            const result = await cursor.next();
            await cursor.return(undefined);
            if (this.session.signal.aborted) return;
            if (!result.value) throw new Error("缺少构件映射");
            f.tiles = result.value.tiles ?? [result.value.tile];
            f.box.union(boxFromArray(result.value.bounds));
            this.features.revision++;
        } catch (error) {
            if (this.session.signal.aborted) return;
            this.notice = "分片索引读取失败 · " + String(error);
        }
        this.lastReport = -Infinity;
        this.host.invalidate();
    }

    hideSelected() {
        const f = this.features.selected;
        if (!f) return;
        this.features.hidden.set(f.key,f);
        if (this.features.isolated?.key === f.key) this.features.isolated = null;
        this.clearSelection();
        this.host.hidden(this.features.hiddenCount);
    }

    isolateSelected() {
        if (!this.features.selected) return;
        this.features.isolated = this.features.selected;
        this.features.revision++;
        this.host.hidden(this.features.hiddenCount);
        this.host.invalidate();
    }

    showAll() {
        this.features.clear();
        this.host.hidden(0);
        this.host.invalidate();
    }

    filterLayers(allowed: (name: string) => boolean) {
        for (const layer of this.layers) {
            if (allowed(layer.name)) this.features.offLayers.delete(layer.name);
            else this.features.offLayers.add(layer.name);
        }
        const f = this.features.selected;
        if (f && this.features.state(f.key,f.extras) === 2) this.clearSelection();
        this.features.revision++;
        this.host.invalidate();
    }

    retry() {
        for (const e of this.cache.values()) if (e.stage === "failed") this.evict(e);
        this.notice = "";
        this.host.invalidate();
    }

    private current(e: Entry) {
        return !this.session.signal.aborted && this.cache.get(e.tile) === e;
    }

    private fail(e: Entry, error: unknown) {
        if (!this.current(e)) return;
        e.error = e.tile.id + " · " + e.stage + " · " + (error instanceof Error ? error.message : String(error));
        e.stage = "failed";
        e.scene?.dispose();
        e.scene = undefined;
        e.payload = undefined;
        e.buffer = undefined;
        e.cpu = e.gpu = 0;
        this.lastReport = -Infinity;
        this.host.invalidate();
    }

    private evict(e: Entry) {
        if (e.stage === "resident") this.evictions++;
        e.controller.abort();
        if (e.scene) {
            this.visible.delete(e.scene);
            this.drawing.delete(e.scene);
            e.scene.dispose();
        }
        this.cache.delete(e.tile);
    }

    private async download(e: Entry) {
        const tile = e.tile;
        try {
            const buffer = await this.transport.read(tile.uri!, e.controller.signal, Math.min(32_000_000,Math.ceil(e.cpu/2)));
            if (!this.current(e)) return;
            if (tile.external) {
                const data = JSON.parse(new TextDecoder().decode(buffer));
                e.page = parseManifest(data,tile.uri!,tile,this.meta).root;
                e.cpu = buffer.byteLength*4;
                e.stage = "resident";
            } else {
                e.buffer = buffer;
                this.timings.content ||= performance.now() - this.start;
                e.stage = "buffer";
            }
            this.host.invalidate();
        } catch (err) { this.fail(e,err); }
    }

    private async decode(e: Entry) {
        e.stage = "decode";
        const task = this.transport.decode(e.tile.id,e.buffer!);
        e.buffer = undefined;
        try {
            const payload = await task;
            if (!this.current(e)) return;
            validateVersion(payload.meta,this.meta);
            if (this.meta.datasetId && (payload.meta.tileId !== (e.tile.sourceId ?? e.tile.id)
                || Boolean(payload.meta.proxy) !== e.tile.proxy))
                throw new Error("GLB 块标识不匹配");
            if (payload.gpu > this.limits.upload) throw new Error("单块上传量超过预算，请减小 --tile-bytes");
            if (payload.gpu > this.limits.gpu || payload.cpu > this.limits.cpu) throw new Error("块超出资源预算");
            e.payload = payload;
            this.timings.decoded ||= performance.now() - this.start;
            e.stage = "compile";
            this.host.invalidate();
        } catch (err) { this.fail(e,err); }
    }

    private async prepare(e: Entry) {
        try {
            const scene = new TileScene(e.tile,e.payload!);
            e.scene = scene;
            e.payload = undefined;
            await this.host.prepare(scene.root);
            if (!this.current(e)) return;
            e.stage = "upload";
            this.host.invalidate();
        } catch (err) { this.fail(e,err); }
    }

    private need(tile: Tile, priority: number) {
        this.wanted.set(tile,priority);
        const e = this.cache.get(tile);
        if (e) e.touched = this.frame;
        return e;
    }

    // Return true only when this entire visible branch has coverage. A missing sibling keeps
    // the previous parent visible, never both the parent and a subset of its children.
    private visit(tile: Tile, camera: Camera, height: number, output: TileScene[], depth: number): boolean {
        if (depth > 64) throw new Error("空间目录过深或循环引用");
        this.ticked++;
        if (!this.view.intersectsBox(tile.box) || (this.clipped && !this.clipped.intersectsBox(tile.box))) return true;
        const isolated = this.features.isolated;
        if (isolated && (!tile.box.intersectsBox(isolated.box) ||
            !isolated.tiles.some(id => id.startsWith(tile.id)))) return true;
        if (tile.layers?.length && tile.layers.every(name => this.features.offLayers.has(name))) return true;
        const forced = [...this.forced].some(id => id.startsWith(tile.id)) ||
            !!this.features.selected?.tiles.some(id => id.startsWith(tile.id));
        const priority = forced ? 1e12 : 1e8 / (1 + tile.box.distanceToPoint(camera.position));
        if (tile.external) {
            const page = this.need(tile,priority)?.page;
            return !!page && this.visit(page,camera,height,output,depth+1);
        }
        const incompatible = this.features.filterProxy(tile) ||
            (tile.proxy && !!this.clipped && !this.clipped.containsBox(tile.box));
        // While flying to a search result, reuse any available ancestors. Don't load
        // transient detail on the way or serialize a precise request behind every HLOD.
        const skip = this.travelling && tile.proxy && tile !== this.root && !this.cache.has(tile);
        const entry = tile.uri && !incompatible && !skip ? this.need(tile,priority) : undefined;
        const available = entry?.stage === "resident" ? entry.scene : undefined;
        const error = screenError(tile,camera,height);
        const refine = forced || incompatible || !tile.uri ||
            ((!this.travelling || tile.refined) && error > this.threshold*(tile.refined ? .75 : 1));
        const canSplit = tile.children.length && refine && (available || !tile.uri || incompatible || entry?.stage === "failed" || forced);
        if (canSplit && (this.splitCount + tile.children.length <= this.limits.drawTiles || forced || isolated)) {
            tile.refined = true;
            this.splitCount += tile.children.length-1;
            const start = output.length;
            let ready = true;
            for (const child of tile.children) {
                if (!this.visit(child,camera,height,output,depth+1)) ready = false;
            }
            if (ready) return true;
            if (!available) return false;
            output.length = start;
        } else {
            if (canSplit) this.limited = true;
            // Warm just the next visible level before reaching the refinement threshold.
            if (available && !refine && !this.travelling && !this.limited && error > this.threshold*.82) {
                for (const child of tile.children) {
                    if (this.prefetch >= 4 || !child.uri || !this.view.intersectsBox(child.box)) continue;
                    if (this.clipped && !this.clipped.intersectsBox(child.box)) continue;
                    if (child.layers?.length && child.layers.every(l=>this.features.offLayers.has(l))) continue;
                    this.need(child,-1);
                    this.prefetch++;
                }
            }
            tile.refined = false;
        }
        if (!available) return false;
        output.push(available);
        return true;
    }

    private usage() {
        let cpu = this.catalogBytes, gpu = 0, resident = 0;
        for (const e of this.cache.values()) {
            cpu += e.cpu;
            gpu += e.gpu;
            if (e.scene && e.stage === "resident") resident++;
        }
        return {cpu:cpu+this.detail.cpu,gpu:gpu+this.detail.gpu,resident};
    }

    private schedule() {
        const victims: Entry[] = [];
        let inFlight = 0;
        for (const e of this.cache.values()) {
            if (!this.wanted.has(e.tile)) {
                if (e.stage !== "resident" && e.stage !== "decode" && !(e.stage === "compile" && e.scene)) {
                    this.evict(e);
                    continue;
                }
                if (e.stage === "resident" && !(e.scene && this.drawing.has(e.scene))) victims.push(e);
            }
            if (e.stage !== "resident" && e.stage !== "failed") inFlight++;
        }
        const usage = this.usage();
        victims.sort((a,b) => b.touched-a.touched);
        let uploaded = this.detail.stats.uploaded, pending = 0, compiled = false;
        // Optional draw buffers must never block admission or upload of a tile.
        // The renderer hasn't submitted the combined geometry yet.
        const releaseDrawBuffers = () => {
            usage.cpu -= this.detail.cpu;
            usage.gpu -= this.detail.gpu;
            uploaded -= this.detail.stats.uploaded;
            this.detail.dispose();
        };
        const reserve = (cpu: number, gpu: number) => {
            while (usage.cpu + cpu > this.limits.cpu || usage.gpu + gpu > this.limits.gpu) {
                if (this.detail.gpu) { releaseDrawBuffers(); continue; }
                const old = victims.pop();
                if (!old) return false;
                usage.cpu -= old.cpu;
                usage.gpu -= old.gpu;
                this.evict(old);
            }
            usage.cpu += cpu;
            usage.gpu += gpu;
            return true;
        };
        const failures: string[] = [];
        for (const [tile,priority] of [...this.wanted].sort((a,b) => b[1]-a[1])) {
            const e = this.cache.get(tile);
            if (e?.stage === "resident") continue;
            if (priority < 0 && (e?.stage === "failed" || (!e && (inFlight >= 4 ||
                usage.cpu+tile.estimate > this.limits.cpu || usage.gpu+tile.gpu > this.limits.gpu)))) continue;
            if (e?.stage === "failed") { failures.push(e.error!); continue; }
            pending++;
            if (!e) {
                if (inFlight >= 6) continue;
                const cpu = tile.external ? 16_000_000 : tile.estimate;
                const gpu = tile.external ? 0 : tile.gpu;
                if (!reserve(cpu,gpu)) { this.limited = true; continue; }
                const job: Entry = { tile, stage:"download", controller:new AbortController(), touched:this.frame,cpu,gpu };
                this.cache.set(tile,job);
                inFlight++;
                void this.download(job);
            } else if (e.stage === "buffer" && this.transport.canDecode) {
                void this.decode(e);
            } else if (e.stage === "compile" && e.payload) {
                if (compiled) { this.host.invalidate(); continue; }
                const { cpu,gpu } = e.payload;
                if (!reserve(cpu-e.cpu,gpu-e.gpu)) { this.fail(e,new Error("无法预留上传空间")); continue; }
                e.cpu = cpu;
                e.gpu = gpu;
                compiled = true;
                void this.prepare(e);
            } else if (e.stage === "upload") {
                if (uploaded+e.gpu>this.limits.upload && uploaded+e.gpu-this.detail.stats.uploaded<=this.limits.upload)
                    releaseDrawBuffers();
                if (uploaded + e.gpu <= this.limits.upload) {
                    try {
                        e.scene!.apply(this.features);
                        this.host.upload(e.scene!.root);
                        this.timings.uploaded ||= performance.now() - this.start;
                        uploaded += e.gpu;
                        e.stage = "resident";
                    } catch (err) { this.fail(e,err); }
                }
                this.host.invalidate();
            }
        }
        if (this.limited && !inFlight && pending && this.threshold < 8192) {
            this.threshold *= 1.5;
            this.host.invalidate();
        }
        if (this.rejectReady && !this.visible.size && !inFlight && (failures.length || this.limited)) {
            this.rejectReady(new Error(failures[0] ?? "首屏超过资源预算"));
            this.rejectReady = undefined;
        }
        this.uploaded = uploaded;
        if (this.transitions.active) pending++;
        const now = performance.now();
        if (now - this.lastReport > 160 || pending !== this.lastPending && (!pending || !this.lastPending)
            || (!pending && this.lastVisible !== this.visible.size)) {
            this.lastReport = now;
            this.lastVisible = this.visible.size;
            this.lastPending = pending;
            this.host.report({ ...this.usage(), visible:this.visible.size, visited:this.ticked, pending,
                failures:failures.length, message:failures[0] || this.notice, limited:this.limited, uploaded,
                firstFrameMs:this.firstFrame });
        }
    }

    update(camera: Camera, height: number, section: THREE.Box3 | null, travelling = false) {
        if (!this.root || this.session.signal.aborted) return;
        this.detail.restore();
        this.frame++;
        this.travelling = travelling;
        this.prefetch = 0;
        this.ticked = 0;
        this.limited = false;
        this.splitCount = 1;
        this.wanted.clear();
        const clipChanged = section ? !this.clipped?.equals(section) : !!this.clipped;
        this.clipped = section?.clone() ?? null;
        camera.updateMatrixWorld();
        this.view.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
        const next: TileScene[] = [];
        try {
            this.visit(this.root,camera,height,next,0);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.rejectReady?.(new Error(message));
            this.rejectReady = undefined;
            this.host.report({ ...this.usage(), visible:this.visible.size, visited:this.ticked,
                failures:1, message, pending:0, limited:false, uploaded:0, firstFrameMs:this.firstFrame });
            return;
        }
        const visible = new Set(next);
        this.visible.clear();
        for (const scene of next) {
            const target = this.locateTarget;
            if (target && (target.tiles ?? [target.tile]).includes(scene.tile.id) && !scene.tile.proxy) {
                const f = scene.find(target.key);
                this.locateTarget = undefined;
                this.notice = f ? "" : "目标与块内映射不一致";
                if (f) {
                    f.tiles = target.tiles ?? [target.tile];
                    f.box.union(boxFromArray(target.bounds));
                    this.select(f);
                }
                this.lastReport = -Infinity;
            }
            this.visible.add(scene);
        }
        const draw = this.transitions.draw(visible,performance.now(),
            clipChanged || this.previousRevision !== this.features.revision);
        this.previousRevision = this.features.revision;
        for (const scene of this.drawing) if (!draw.has(scene)) scene.root.removeFromParent();
        for (const scene of draw) {
            scene.apply(this.features);
            if (!this.drawing.has(scene)) this.host.container.add(scene.root);
        }
        this.drawing = draw;
        if (this.transitions.active) this.host.invalidate();
        if (this.drawMode!=="baseline" && !section && next.some(scene=>!scene.tile.proxy)) {
            const start = performance.now();
            const usage = this.usage();
            this.detail.update(this.host.container,draw,camera,this.projection,this.features.revision,{
                cpu:this.limits.cpu-usage.cpu+this.detail.cpu,
                gpu:this.limits.gpu-usage.gpu+this.detail.gpu,
                upload:this.limits.upload,
            },this.drawMode==="both");
            this.optimizeMs = performance.now()-start;
        } else {
            this.detail.dispose();
            this.optimizeMs = 0;
        }
        this.schedule();
    }

    rendered() {
        this.detail.restore();
        if (this.visible.size && this.resolveReady) {
            this.firstFrame = performance.now()-this.start;
            this.lastReport = -Infinity;
            this.resolveReady();
            this.resolveReady = this.rejectReady = undefined;
            this.host.invalidate();
        }
    }

    trace() {
        return { ...this.usage(), ...this.detail.stats, optimizeMs:this.optimizeMs,
            visible:this.visible.size, visited:this.ticked, downloads:this.transport.downloads,
            timings:{...this.timings},
            transitions:this.transitions.active, drawing:this.drawing.size,
            evictions:this.evictions, uploaded:this.uploaded, limited:this.limited, firstFrameMs:this.firstFrame,
            selected:this.features.selected?.key, pending:this.lastPending };
    }

    dispose() {
        this.session.abort();
        this.rejectReady?.(this.session.signal.reason);
        this.rejectReady = this.resolveReady = undefined;
        this.transport.dispose();
        this.detail.dispose();
        for (const e of this.cache.values()) this.evict(e);
        this.wanted.clear();
        this.visible.clear();
        this.drawing.clear();
        this.transitions.clear();
        this.features.clear();
        this.features.selected = null;
        this.features.offLayers.clear();
        this.locateTarget = undefined;
        this.layers.length = 0;
        this.forced.clear();
        this.catalogBytes = 0;
        this.meta = {};
        this.root = undefined;
    }
}
