import { useEffect, useRef, useState } from "react";
import { useViewerStore } from "../store";
import type { SearchHit } from "../engine/Catalog";
import type { SceneManager } from "./SceneManager";
import { IconClose } from "./Icons";

export function tilesUrl(value: string) {
    const url = new URL(value.trim(),window.location.href);
    if (!["http:", "https:"].includes(url.protocol) || !url.pathname.toLowerCase().endsWith(".json"))
        throw new Error("请填写可通过 HTTP 访问的 tileset.json 地址");
    return url.href;
}

export function TileAddress({ onOpen, initial }: { onOpen: (url: string) => void; initial: string }) {
    const [error, setError] = useState("");
    return <form className="tiles-form" onSubmit={event => {
        event.preventDefault();
        try {
            const address = String(new FormData(event.currentTarget).get("address"));
            onOpen(tilesUrl(address));
            setError("");
        } catch {
            setError("请填写 tileset.json 的 HTTP 地址或站内路径");
        }
    }}>
        <label htmlFor="tile-url">3D Tiles 1.1 · 空间目录</label>
        <div className="tiles-row">
            <input id="tile-url" name="address" spellCheck={false} required
                placeholder="/models/project/tileset.json" defaultValue={initial}/>
            <button className="btn-primary" type="submit">加载</button>
        </div>
        {error && <span role="alert">{error}</span>}
    </form>;
}

export function TileControls({ manager, onClose }: { manager: SceneManager; onClose: () => void }) {
    const engine = manager.stream;
    const status = useViewerStore(s => s.streaming);
    const [field,setField] = useState("id");
    const [text,setText] = useState("");
    const [placement,setPlacement] = useState("");
    const [results,setResults] = useState<SearchHit[] | null>(null);
    const [busy,setBusy] = useState(false);
    const [more,setMore] = useState(false);
    const [error,setError] = useState("");
    const [show,setShow] = useState(false);
    const query = useRef<{ controller: AbortController; cursor: AsyncGenerator<SearchHit>; lookahead?: SearchHit } | null>(null);
    useEffect(() => () => query.current?.controller.abort(),[engine]);
    if (!engine || !status) return null;

    function cancel() {
        query.current?.controller.abort();
        query.current = null;
        setResults(null);
        setError("");
        setBusy(false);
    }

    async function search(next = false) {
        if (!engine || !text.trim()) return;
        if (!next || !query.current) {
            cancel();
            const controller = new AbortController();
            query.current = { controller, cursor:engine.search(field,text,controller.signal,placement.trim()) };
        }
        const current = query.current;
        setBusy(true);
        const hits: SearchHit[] = current.lookahead ? [current.lookahead] : [];
        current.lookahead = undefined;
        try {
            while (hits.length < 20) {
                const result = await current.cursor.next();
                if (current.controller.signal.aborted) return;
                if (result.done) break;
                hits.push(result.value);
            }
            if (hits.length === 20) {
                const extra = await current.cursor.next();
                if (current.controller.signal.aborted) return;
                if (!extra.done) current.lookahead = extra.value;
            }
            setMore(!!current.lookahead);
            setResults(hits);
        } catch (e) {
            if (!current.controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
        } finally {
            if (!current.controller.signal.aborted) setBusy(false);
        }
    }

    return <section className="glass-panel tiles-panel" aria-label="超大模型">
        <div className="tiles-row">
            <span className="tiles-status">{status.failures ? "局部失败" : status.pending ? "细化中" :
                status.limited ? "预算受限" : "视图就绪"}</span>
            <span title={`${engine.meta.datasetId ?? ""} · ${engine.meta.revision ?? ""} · 首帧 ${status.firstFrameMs.toFixed(0)} ms · CPU 估算 ${(status.cpu/1e6).toFixed(1)} MB · 遍历 ${status.visited} 节点`}>
                {status.visible} 可见 · {status.resident} 驻留 · GPU {(status.gpu/1e6).toFixed(1)} MB
            </span>
            {engine.meta.indexUri && <button className="btn-ghost" type="button" aria-expanded={show}
                onClick={() => { cancel(); setShow(!show); }}>查找构件</button>}
            <button className="btn-ghost btn-icon" type="button" title="关闭数据集" aria-label="关闭数据集" onClick={onClose}><IconClose size={14}/></button>
        </div>
        {status.message && <div className="tiles-row tiles-note" role="status">
            <span>{status.message}</span>
            {status.failures > 0 && <button type="button" className="btn-ghost" onClick={() => engine.retry()}>重试失败块</button>}
        </div>}
        {show && <form className="tiles-form" onSubmit={e=>{e.preventDefault(); void search();}}>
            <label htmlFor="tile-search">按前缀查找 {engine.meta.featureCount?.toLocaleString()} 个构件</label>
            {engine.meta.placementsUri && <input value={placement} aria-label="放置标识" placeholder="放置标识（留空查询全部）"
                onChange={e=>{cancel();setPlacement(e.target.value);}}/>}
            <div className="tiles-row">
                <select aria-label="查找字段" value={field} onChange={e=>{cancel();setField(e.target.value);}}>
                    {Object.entries({id:"ID / 句柄", name:"名称", layer:"图层", category:"类别", family:"族", type:"类型",
                        level:"楼层", discipline:"专业", system:"系统"}).map(([v,l])=><option key={v} value={v}>{l}</option>)}
                </select>
                <input id="tile-search" required value={text} placeholder="输入编号或名称"
                    onChange={e=>{cancel();setText(e.target.value);}}/>
                <button type="submit" className="btn-primary" disabled={busy || !text.trim()}>查询</button>
            </div>
            {busy && <span role="status">正在读取索引…</span>}
            {error && <span role="alert">{error}</span>}
            {results && <div key={results[0]?.key} className="tiles-results">
                {!results.length && <span>没有匹配的构件</span>}
                {results.map(hit=><button type="button" className="btn-ghost" key={hit.tile+"-"+hit.local}
                    onClick={()=>engine.locate(hit)} title={hit.key}>
                    <strong>{hit.id}</strong><span>{hit.placement} {hit.name || hit.category || hit.layer}</span>
                    <span>{hit.granularity === "layer" ? "图层" : "定位"}</span>
                </button>)}
                {more && !busy && <button type="button" className="btn-ghost" onClick={()=>void search(true)}>下一页</button>}
            </div>}
        </form>}
    </section>;
}
