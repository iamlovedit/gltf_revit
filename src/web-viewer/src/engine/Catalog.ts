import { Box3, Matrix4, Vector3 } from "three";

export interface Layer { name: string; color?: [number, number, number] }
export interface Metadata {
    datasetId?: string;
    revision?: string;
    indexVersion?: number;
    indexUri?: string;
    placementsUri?: string;
    mixedModules?: boolean;
    featureCount?: number;
    layers?: Layer[];
}

interface NodeJson {
    boundingVolume: { box?: number[]; sphere?: number[] };
    geometricError: number;
    transform?: number[];
    content?: { uri: string };
    refine?: string;
    children?: NodeJson[];
    extras?: {
        tileId?: string;
        placement?: string;
        moduleRoot?: string;
        proxy?: boolean;
        decodedBytes?: number;
        transferBytes?: number;
        layers?: string[];
    };
}

interface Manifest { asset: { version: string }; root: NodeJson; extras?: Metadata }

export interface Tile {
    id: string;
    sourceId?: string;
    placement?: string;
    prefix?: string;
    moduleRoot?: string;
    uri: string | null;
    external: boolean;
    box: Box3;
    world: Matrix4;
    error: number;
    proxy: boolean;
    children: Tile[];
    layers?: string[];
    estimate: number;
    gpu: number;
    refined: boolean;
}

// Keep ancestry separate from numeric or user-supplied IDs, including external pages.
export const tileParent = new WeakMap<Tile,Tile>();

export interface SearchHit {
    id: string;
    key: string;
    tile: string;
    local: number;
    bounds: number[];
    name: string | null;
    layer: string | null;
    category: string | null;
    granularity: string;
    placement?: string;
    tiles?: string[];
}

export const gltfToTile = new Matrix4().makeRotationX(Math.PI / 2);
const tileToViewer = new Matrix4().makeRotationX(-Math.PI / 2);

function bounds(volume: NodeJson["boundingVolume"], world: Matrix4) {
    const box = new Box3();
    const b = volume.box;
    const s = volume.sphere;
    if (b?.length === 12 && b.every(Number.isFinite)) {
        for (const u of [-1,1]) for (const v of [-1,1]) for (const w of [-1,1]) {
            const point = new Vector3().fromArray(b);
            point.addScaledVector(new Vector3().fromArray(b,3),u);
            point.addScaledVector(new Vector3().fromArray(b,6),v);
            point.addScaledVector(new Vector3().fromArray(b,9),w);
            box.expandByPoint(point.applyMatrix4(world));
        }
    } else if (s?.length === 4 && s.every(Number.isFinite) && s[3] >= 0) {
        const center = new Vector3().fromArray(s).applyMatrix4(world);
        box.set(center,center).expandByScalar(s[3]*world.getMaxScaleOnAxis());
    } else throw new Error("需要局部坐标的 box 或 sphere 包围体");
    return box;
}

export function validateVersion(actual: Metadata | undefined, expected: Metadata) {
    if (expected.datasetId !== undefined &&
        (actual?.revision !== expected.revision || actual?.datasetId !== expected.datasetId)) {
        throw new Error("数据集或版本不一致，请检查目录和缓存");
    }
}

export function parseManifest(doc: Manifest, url: string, parent?: Tile, expected?: Metadata) {
    if (doc?.asset?.version !== "1.1" || !doc.root) throw new Error("需要 3D Tiles 1.1 空间目录");
    const meta = doc.extras ?? {};
    if (meta.datasetId !== undefined && (typeof meta.datasetId !== "string" || !meta.datasetId ||
        typeof meta.revision !== "string" || !meta.revision)) throw new Error("数据集信息或版本不完整");
    if (expected) validateVersion(meta, expected);
    if (meta.indexVersion !== undefined && ![1,2].includes(meta.indexVersion)) throw new Error("不支持的构件索引版本");
    const seen = new Set<string>();
    const moduleRoot = !!parent?.placement && !parent.prefix;
    const prefix = moduleRoot ? parent.id + "/" : parent?.prefix;
    function parse(node: NodeJson, parentWorld: Matrix4, path: string): Tile {
        if (node.refine && node.refine.toUpperCase() !== "REPLACE") throw new Error("当前只支持 REPLACE 细化");
        const world = parentWorld.clone();
        if (node.transform) {
            if (node.transform.length !== 16 || !node.transform.every(Number.isFinite)) throw new Error("无效的块变换");
            world.multiply(new Matrix4().fromArray(node.transform));
        }
        const box = bounds(node.boundingVolume, world);
        const sourceId = node.extras?.tileId ?? path;
        const id = (prefix ?? "") + sourceId;
        if (seen.has(id)) throw new Error("块标识重复 " + id);
        seen.add(id);
        const uri = node.content?.uri ? new URL(node.content.uri,url).href : null;
        const external = !!uri && /\.json$/i.test(new URL(uri).pathname);
        const children = (node.children ?? []).map((n,i) => parse(n, world, sourceId + "/" + i));
        if ((!uri && !children.length) || (external && children.length) || node.geometricError < 0 || !Number.isFinite(node.geometricError)) {
            throw new Error("无效的空间节点 " + id);
        }
        const gpu = Math.max(node.extras?.decodedBytes ?? 3_000_000, 1024);
        const transfer = Math.max(node.extras?.transferBytes ?? 4_000_000, 1024);
        if (!Number.isFinite(gpu+transfer)) throw new Error("无效的块大小");
        const result: Tile = {
            id, sourceId, prefix, placement: node.extras?.placement ?? parent?.placement,
            moduleRoot: node.extras?.moduleRoot,
            uri, external, world, box, children, layers: node.extras?.layers, refined: false,
            error: node.geometricError * world.getMaxScaleOnAxis(),
            proxy: node.extras?.proxy ?? children.length > 0,
            estimate: gpu * 3 + transfer * 4 + 32768, gpu: Math.ceil(gpu*1.15),
        };
        for (const child of children) tileParent.set(child,result);
        return result;
    }
    const root = parse(doc.root, parent?.world ?? tileToViewer, parent?.id ?? "r");
    if (parent && (moduleRoot ? root.sourceId !== (parent.moduleRoot ?? "m") : root.id !== parent.id))
        throw new Error("子目录块标识不匹配");
    if (parent) tileParent.set(root,parent);
    return { root, meta };
}

interface PageRef { min: string; max: string; uri: string; module?: string }
interface IndexPage {
    children?: PageRef[];
    rows?: { term: string; hit: SearchHit }[];
}
type ReadJson = ((url: string, signal: AbortSignal) => Promise<unknown>) & { release?(page: object): void };

export const placedKey = (id: string, key: string) => JSON.stringify([id,key]);

interface Placement { id: string; translation: number[]; rotation?: number[]; tile: string }

function place(h: SearchHit, p: Placement): SearchHit {
    const r = p.rotation, t = p.translation;
    if (t?.length !== 3 || !t.every(Number.isFinite) ||
        (r != null && (r.length !== 9 || !r.every(Number.isFinite)))) throw new Error("放置变换损坏");
    let bounds = h.bounds.map((v,i) => v+t[i%3]);
    if (r) {
        const box = new Box3(new Vector3().fromArray(h.bounds),new Vector3().fromArray(h.bounds,3));
        box.applyMatrix4(new Matrix4().fromArray([
            r[0],r[1],r[2],0, r[3],r[4],r[5],0, r[6],r[7],r[8],0, ...t,1,
        ]));
        bounds = [...box.min.toArray(),...box.max.toArray()];
    }
    return {
        ...h, placement:p.id, key:placedKey(p.id,h.key), tile:p.tile + "/" + h.tile,
        tiles:h.tiles?.map(id => p.tile + "/" + id), bounds,
    };
}

// Retain the placement directory and at most one page across consecutive
// results of a mixed query. Early close and cancellation release both.
function placementLookup(meta: Metadata, base: string, read: ReadJson, signal: AbortSignal, filter?: string) {
    const url = new URL(meta.placementsUri!,base).href;
    let root: (Metadata & { pages: PageRef[] }) | undefined;
    let page: (Metadata & { module?: string; rows: Placement[] }) | undefined;
    let cached = "";
    async function* items(module?: string) {
        if (!root) {
            root = await read(url,signal) as Metadata & { pages: PageRef[] };
            validateVersion(root,meta);
        }
        for (const ref of root.pages) {
            if (module && ref.module !== module) continue;
            if (filter && (filter < ref.min || filter > ref.max)) continue;
            if (!page || ref.uri !== cached) {
                if (page) read.release?.(page);
                page = undefined;
                page = await read(new URL(ref.uri,url).href,signal) as Metadata & { module?: string; rows: Placement[] };
                validateVersion(page,meta);
                cached = ref.uri;
            }
            if (module && page.module !== module) throw new Error("放置模块不匹配");
            for (const item of page.rows) {
                signal.throwIfAborted();
                if (!filter || item.id === filter) yield item;
            }
        }
    }
    return {
        items,
        close() {
            if (page) read.release?.(page);
            if (root) read.release?.(root);
        },
    };
}

// Resume on demand at the first unread record. No global ID table is needed in the browser.
export async function* searchIndex(meta: Metadata, base: string, read: ReadJson,
    field: string, text: string, signal: AbortSignal, placement?: string): AsyncGenerator<SearchHit> {
    if (!meta.indexUri) throw new Error("数据集未提供构件索引");
    if (field === "key" && meta.placementsUri) {
        const key = JSON.parse(text);
        if (key.length === 2) [placement,text] = key;
    }
    const term = field + "/" + text.trim().toUpperCase().replace(/[\r\n\t]/g," ");
    const url = new URL(meta.indexUri, base).href;
    const root = await read(url,signal) as IndexPage & Metadata & { version: number };
    validateVersion(root,meta);
    if (![1,2].includes(root.version) || root.version !== (meta.indexVersion ?? 1))
        throw new Error("不支持的索引版本或与空间目录不匹配");
    async function* scan(page: IndexPage, depth: number): AsyncGenerator<SearchHit> {
        if (depth > 16 || (!page.children && !page.rows)) throw new Error("构件索引页损坏");
        for (const ref of page.children ?? []) {
            if (ref.max < term || (ref.min > term && !ref.min.startsWith(term))) continue;
            const next = await read(new URL(ref.uri,url).href,signal) as Metadata & { data: IndexPage };
            try {
                validateVersion(next,meta);
                if (root.version === 2 && next.data.rows) {
                    const rows = next.data.rows;
                    if (!ref.uri.endsWith(".bin") || rows[0]?.term !== ref.min || rows[rows.length-1]?.term !== ref.max)
                        throw new Error("构件索引范围不匹配");
                }
                yield* scan(next.data,depth+1);
            } finally { read.release?.(next); }
        }
        for (const row of page.rows ?? []) {
            signal.throwIfAborted();
            if (row.term.startsWith(term) && (field !== "key" || row.hit.key === text)) yield row.hit;
        }
    }
    if (!meta.placementsUri) return yield* scan(root,0);
    const lookup = placementLookup(meta,base,read,signal,placement);
    try {
        if (meta.mixedModules) {
            for await (const hit of scan(root,0)) {
                const module = /^m\d+_/.exec(hit.tile)?.[0];
                if (!module) {
                    if (!placement) yield hit;
                    continue;
                }
                if (field === "key" && !placement) continue;
                for await (const p of lookup.items(module)) yield place(hit,p);
            }
            return;
        }
        const hits = scan(root,0);
        try {
            const first = await hits.next();
            if (first.done) return;
            let initial = true;
            for await (const p of lookup.items()) {
                if (initial) yield place(first.value,p);
                for await (const hit of initial ? hits : scan(root,0)) yield place(hit,p);
                initial = false;
            }
        } finally { await hits.return(undefined); }
    } finally { lookup.close(); }
}
