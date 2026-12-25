// Hold back all child GLBs to capture the actual first drawable level. Then
// replay the same wheel gesture in both projections, including a fast reversal.
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { strict as assert } from "node:assert";
import { serveTiles } from "./serve-tiles.mjs";

const paths = process.argv.slice(2);
const x = Number(process.env.LOD_X ?? 683), y = Number(process.env.LOD_Y ?? 425);
if (!paths.length) throw Error("pnpm bench:lod <multi-level dataset> [...]");
const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath:process.env.CHROME_PATH } : { channel:"chrome" }),
    headless:!process.env.HEADED, args:["--enable-unsafe-swiftshader"],
});
async function measure(path) {
    const {server,url} = await serveTiles(path);
    const page = await browser.newPage({viewport:{width:1366,height:850},reducedMotion:"no-preference"});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",e=>{ if (e.type()==="error") errors.push(e.text()); });
    const prefix = resolve(path)+"-lod";
    let release;
    const gate = new Promise(r=>release=r);
    try {
        await page.addInitScript(()=>{
            window.framesLog = [];
            window.addEventListener("viewer-frame",e=>window.framesLog.push(e.detail));
        });
        await page.route("**/model/tiles/**",async route=>{
            await gate;
            await route.continue();
        });
        await page.goto(url+"&trace=1");
        await page.waitForFunction(()=>window.framesLog.at(-1)?.firstFrameMs>0);
        await page.waitForTimeout(200);
        const first = await page.evaluate(()=>window.framesLog.at(-1));
        assert.ok(first.calls && first.visible===1 && first.drawing===1 && !first.transitions);
        await page.screenshot({path:prefix+"-first.png"});
        release();
        const ready = () => page.waitForFunction(()=>{
            const f = window.framesLog.at(-1);
            return f?.visible && !f.pending && !f.transitions && !f.zooming;
        });
        await ready();
        const results = [];
        for (const projection of ["perspective","orthographic"]) {
            if (projection==="orthographic") await page.keyboard.press("o");
            await page.waitForFunction(p=>window.framesLog.at(-1)?.projection===p,projection);
            for (const [count,sign] of [[18,-1],[18,1]]) {
                const start = await page.evaluate(()=>window.framesLog.length);
                await page.evaluate(async ([count,sign,x,y])=>{
                    const canvas = document.querySelector(".viewer-canvas canvas");
                    const next = () => new Promise(r=>requestAnimationFrame(r));
                    for (let i=0; i<count; i++) {
                        canvas.dispatchEvent(new WheelEvent("wheel",{
                            clientX:x,clientY:y,deltaY:sign*100,cancelable:true,bubbles:true,
                        }));
                        await next();
                        await next();
                    }
                },[count,sign,x,y]);
                await ready();
                if (sign<0) await page.screenshot({path:prefix+"-"+projection+".png"});
                const frames = await page.evaluate(i=>window.framesLog.slice(i),start);
                const moving = frames.filter(f=>f.zooming);
                const scale = f=>projection==="perspective" ?
                    1/Math.hypot(...f.target.map((x,i)=>x-f.camera[i])) : f.zoom;
                const steps = moving.slice(1).map((f,i)=>Math.log(scale(f)/scale(moving[i]))*-sign);
                assert.ok(moving.length>20 && steps.every(x=>x>=-1e-6 && x<=.141),"wheel jumped or reversed");
                const intervals = moving.slice(1).map((f,i)=>f.time-moving[i].time).sort((a,b)=>a-b);
                results.push({projection,sign,frames:moving.length,p95:intervals[Math.ceil(intervals.length*.95)-1],
                    transitions:frames.filter(f=>f.transitions).length,maxStep:Math.max(...steps)});
            }
            await page.mouse.move(x,y);
            await page.mouse.wheel(0,-650);
            await page.waitForFunction(()=>window.framesLog.at(-1).zooming);
            await page.mouse.wheel(0,400);
            await page.waitForTimeout(100);
            await ready();
        }
        const frames = await page.evaluate(()=>window.framesLog.filter(f=>f.firstFrameMs));
        const blank = frames.filter(f=>!f.calls || !f.visible || !f.drawing).length;
        const fading = frames.filter(f=>f.transitions && f.drawing>f.visible).length;
        const summary = {path,x,y,firstMs:first.firstFrameMs,triangles:first.triangles,lines:first.lines,
            blank,fading,results,errors};
        await writeFile(prefix+".json",JSON.stringify({summary,frames}));
        console.log(JSON.stringify(summary));
        assert.deepEqual(errors,[]);
        assert.equal(blank,0);
        assert.ok(fading,"no level transition exercised");
        assert.equal(frames.at(-1).drawing,frames.at(-1).visible);
    } finally {
        release();
        await page.close();
        server.close();
    }
}
try {
    for (const path of paths) await measure(path);
} finally {
    await browser.close();
}
