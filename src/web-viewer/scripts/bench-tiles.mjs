// Run against a production build and a fresh browser context for each dataset.
// Retain per-frame counters, actual camera path, requests and screenshots next to the dataset.
import { chromium } from "playwright-core";
import { writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { strict as assert } from "node:assert";
import { serveTiles } from "./serve-tiles.mjs";

const compare = process.argv[2]==="--compare";
const scale = process.argv[2]==="--scale";
const routes = scale ? 3 : Number(process.env.BENCH_ROUTES ?? 1);
assert.ok(Number.isSafeInteger(routes) && routes > 0,"BENCH_ROUTES must be positive");
const paths = process.argv.slice(compare || scale ? 3 : 2);
if (!paths.length) throw Error("pnpm bench <dataset> [dataset ...]");
const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:"chrome" }),
    headless: !process.env.HEADED,
    args:["--enable-unsafe-swiftshader"],
});
const modes = ["baseline","batch","both"];
const viewport = {width:1366,height:850};

async function measure(directory,context,url,id,mode,tag,cache) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",e=>{ if (e.type()==="error") errors.push(e.text()); });
    const prefix = resolve(directory) + "-bench" + (tag ? "-"+tag : "");
    try {
        const build = JSON.parse(await readFile(join(directory,"build-report.json"),"utf8"));
        await page.addInitScript(()=>{
            window.framesLog = [];
            performance.setResourceTimingBufferSize(10000);
            window.addEventListener("viewer-frame",e=>window.framesLog.push(e.detail));
        });
        await page.goto(url+"&trace=1&draw="+mode);
        const frame = async () => await page.evaluate(()=>window.framesLog.at(-1));
        const ready = () => page.waitForFunction(()=>window.framesLog.at(-1)?.pending===0 && window.framesLog.at(-1)?.visible);
        await page.waitForFunction(()=>window.framesLog.at(-1)?.firstFrameMs>0);
        const first = await frame();
        await ready();
        await page.screenshot({path:prefix+"-overview.png"});
        const renderer = await page.evaluate(()=>{
            const gl = document.querySelector(".viewer-canvas canvas").getContext("webgl2");
            const ext = gl?.getExtension("WEBGL_debug_renderer_info");
            return ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        });
        async function rotate() {
            const x=682,y=425;
            await page.mouse.move(x,y);
            await page.mouse.down();
            const [a,b] = await page.evaluate(async ([x,y])=>{
                const canvas=document.querySelector(".viewer-canvas canvas");
                const next=()=>new Promise(r=>requestAnimationFrame(r));
                await next();
                const first = window.framesLog.length;
                for (let i=1;i<=180;i++) {
                    const t = 2*Math.PI*i/180;
                    canvas.dispatchEvent(new PointerEvent("pointermove",{
                        clientX:x+Math.round(120*Math.sin(t)),clientY:y+Math.round(38*Math.sin(t*2)),
                        buttons:1,pointerId:1,pointerType:"mouse",bubbles:true,
                    }));
                    await next();
                }
                return [first,window.framesLog.length];
            },[x,y]);
            await page.mouse.up();
            await ready();
            return [a,b];
        }
        const overview = compare ? null : await rotate();
        const count = build.placements ?? 0;
        // Plug-in placements use the actual link path or block handle. Read
        // the two endpoints from the local manifest outside the query timer.
        const pages = count
            ? JSON.parse(await readFile(join(directory,"index/placements.json"),"utf8")).pages
            : [];
        const times = [];
        async function locate(number) {
            const placement = number === 1 ? pages[0]?.min : pages.at(-1)?.max;
            if (count) await page.getByLabel("放置标识",{exact:true}).fill(placement);
            const start = await page.evaluate(()=>performance.now());
            await page.getByRole("button",{name:"查询",exact:true}).click();
            const result = page.locator(".tiles-results button").first();
            await result.waitFor();
            const key = await result.getAttribute("title");
            if (count) assert.equal(JSON.parse(key)[0],placement);
            const click = await page.evaluate(()=>performance.now());
            await result.click();
            await page.waitForFunction(key=>window.framesLog.at(-1)?.selected===key,key);
            const done = await frame();
            times.push({placement: count ? placement : null,queryMs:click-start,locateMs:done.time-click,key});
            await ready();
            await page.waitForTimeout(350);
        }
        const toggle = page.getByRole("button",{name:"查找构件"});
        await toggle.click();
        await page.locator("#tile-search").fill(id);
        await locate(1);
        const returns = [];
        if (count>1) {
            for (let pass=0;pass<routes;pass++) {
                await locate(count);
                await locate(1);
                const end = await frame();
                returns.push({resident:end.resident,cpu:end.cpu,gpu:end.gpu,pending:end.pending});
                assert.equal(times.at(-1).key,times[0].key,"wrong feature on return");
            }
        }
        await toggle.click();
        await page.screenshot({path:prefix+"-detail.png"});
        const [a,b] = await rotate();
        const {frames,requests} = await page.evaluate(()=>({
            frames:window.framesLog,
            requests:performance.getEntriesByType("resource").filter(e=>e.name.includes("/model/"))
                .map(e=>({path:new URL(e.name).pathname,time:e.startTime,ms:e.duration,bytes:e.encodedBodySize})),
        }));
        const active = frames.slice(a,b);
        assert.ok(active.length>150 && new Set(active.map(f=>f.camera.join())).size>140,"camera did not move");
        const wide = overview ? frames.slice(...overview) : [];
        if (overview) assert.ok(wide.length>150 && new Set(wide.map(f=>f.camera.join())).size>140,"overview did not move");
        const wideIntervals = wide.slice(1).map((f,i)=>f.time-wide[i].time).sort((a,b)=>a-b);
        const intervals = active.slice(1).map((f,i)=>f.time-active[i].time).sort((a,b)=>a-b);
        const pct = (list,p) => list[Math.ceil(p*list.length)-1];
        const peak = name => Math.max(...frames.map(f=>f[name]??0));
        const calls = active.map(f=>f.calls).sort((a,b)=>a-b);
        const mean = name => active.reduce((n,f)=>n+(f[name]??0),0)/active.length;
        const summary = {
            mode,id,cache,tag,returns,detailFrames:active.length,callsMedian:pct(calls,.5),callsP95:pct(calls,.95),
            callsMean:mean("calls"),trianglesMean:mean("triangles"),occludedMean:mean("occluded"),
            occludedTilesMean:mean("occludedTiles"),occludedTrianglesMean:mean("occludedTriangles"),
            batchFrames:active.filter(f=>f.batchSources>0).length,
            crossTileFrames:active.filter(f=>f.crossTileGroups>0).length,
            optimizeP95:pct(active.map(f=>f.optimizeMs??0).sort((a,b)=>a-b),.95),
            frameCpuP95:pct(active.map(f=>f.frameCpuMs??0).sort((a,b)=>a-b),.95),
            features:build.features, renderer, browser:browser.version(), firstMs:first.firstFrameMs,
            firstRequests:requests.filter(r=>r.time<=first.time).length,
            firstBytes:requests.filter(r=>r.time<=first.time).reduce((v,r)=>v+r.bytes,0),
            locateMs:times.map(t=>Math.round(t.locateMs+t.queryMs)),
            overviewFps:overview ? 1000*wideIntervals.length/(wide.at(-1).time-wide[0].time) : undefined,
            overviewP95:pct(wideIntervals,.95),overviewP99:pct(wideIntervals,.99),
            overviewCalls:overview && Math.max(...wide.map(f=>f.calls)),
            overviewTriangles:overview && Math.max(...wide.map(f=>f.triangles)),
            fps:1000*intervals.length/(active.at(-1).time-active[0].time),
            p95:pct(intervals,.95),p99:pct(intervals,.99),
            submitP95:pct(active.map(f=>f.renderMs).sort((a,b)=>a-b),.95),
            maxCalls:Math.max(...active.map(f=>f.calls)), maxTriangles:Math.max(...active.map(f=>f.triangles)),
            requests:requests.length,bytes:requests.reduce((v,r)=>v+r.bytes,0),
            cpu:peak("cpu"),gpu:peak("gpu"),upload:peak("uploaded"),resident:peak("resident"),
            downloads:peak("downloads"),visited:peak("visited"),errors,
        };
        console.log(JSON.stringify(summary));
        await writeFile(prefix+".json",JSON.stringify({summary,times,overview,active:[a,b],requests,frames}));
        assert.deepEqual(errors,[]);
        assert.ok(active.every(f=>f.selected===times.at(-1).key && f.visible && f.calls),"missing selected feature or blank detail");
        assert.ok(summary.cpu<=1e9 && summary.gpu<=512e6 && summary.upload<=4e6 && summary.downloads<=6);
        await page.getByRole("button",{name:"关闭数据集"}).click();
        await page.locator(".tiles-status").waitFor({state:"detached"});
        return summary;
    } catch (error) {
        console.error(directory,errors,await page.locator("body").innerText().then(t=>t.slice(0,420)));
        throw error;
    } finally {
        await page.close();
    }
}

async function run(dataset) {
    const {server,url} = await serveTiles(dataset);
    const reports = [];
    try {
        const ids = process.env.FEATURE_ID?.split(",") ??
            (compare ? ["9007199254740993","9007199254742303"] : ["9007199254740993"]);
        // Rotate the order to spread process warmup across all three modes.
        for (let i=0;i<(compare || scale ? 3 : 1);i++) for (const id of ids) {
            const order = compare ? [...modes.slice(i),...modes.slice(0,i)] : [process.env.DRAW_MODE ?? "both"];
            for (const mode of order) {
                assert.ok(modes.includes(mode));
                const context = await browser.newContext({viewport,deviceScaleFactor:1,reducedMotion:"no-preference"});
                try {
                    for (const cache of compare || scale ? ["cold","warm"] : ["cold"]) {
                        const tag = compare || scale ? [id,mode,i+1,cache].join("-") : process.env.BENCH_TAG;
                        reports.push(await measure(dataset,context,url,id,mode,tag,cache));
                    }
                } finally { await context.close(); }
            }
        }
        if (compare || scale) await writeFile(resolve(dataset)+(scale ? "-scale.json" : "-draw.json"),JSON.stringify(reports,null,2));
    } finally { server.close(); }
}
try {
    for (const dataset of paths) await run(dataset);
} finally {
    await browser.close();
}
