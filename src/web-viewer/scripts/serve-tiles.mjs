// Serve a production Viewer and a single version of a processed dataset on the same loopback origin.
import { createServer } from "node:http";
import { createReadStream, realpathSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const mime = {
    ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
    ".wasm": "application/wasm", ".json": "application/json", ".glb": "model/gltf-binary",
    ".bin": "application/octet-stream", ".svg": "image/svg+xml",
};

export async function serveTiles(directory, port = 0) {
    const model = realpathSync(directory);
    const dist = realpathSync(fileURLToPath(new URL("../dist", import.meta.url)));
    statSync(join(model,"tileset.json"));
    statSync(join(dist,"index.html"));
    const server = createServer((request,response) => {
        try {
            const pathname = decodeURIComponent(new URL(request.url,"http://localhost").pathname);
            if (pathname === "/favicon.ico") return response.writeHead(204).end();
            const tiles = pathname.startsWith("/model/");
            const root = tiles ? model : dist;
            const relative = tiles ? pathname.slice(7) : pathname === "/" ? "index.html" : pathname.slice(1);
            const filename = realpathSync(join(root,relative));
            const ext = extname(filename);
            if (!filename.startsWith(root + sep) || !mime[ext] ||
                (tiles && ![".json",".glb",".bin"].includes(ext))) throw Error();
            const stat = statSync(filename);
            if (!stat.isFile()) throw Error();
            const tag = 'W/"' + stat.size + '-' + stat.mtimeMs + '"';
            if (tiles && request.headers["if-none-match"] === tag) {
                response.writeHead(304,{"ETag":tag,"Cache-Control":"private, no-cache"}).end();
                return;
            }
            response.writeHead(200, {
                "Content-Type": mime[ext],
                "Content-Length": stat.size,
                "Cache-Control": tiles ? "private, no-cache" : "no-store",
                "ETag": tag,
            });
            if (request.method === "HEAD") return response.end();
            const file = createReadStream(filename);
            file.on("error", () => response.destroy());
            response.on("close", () => file.destroy());
            file.pipe(response);
        } catch {
            response.writeHead(404).end();
        }
    });
    await new Promise((resolve,reject) => server.once("error",reject).listen(port,"127.0.0.1",resolve));
    const url = "http://127.0.0.1:" + server.address().port + "/?tileset=/model/tileset.json";
    return { server, url };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    if (!process.argv[2]) throw Error("pnpm tiles <包含 tileset.json 的目录> [端口]");
    const { url } = await serveTiles(process.argv[2],Number(process.argv[3] ?? 0));
    console.log("3D Tiles · " + url);
    if (process.argv[4] === "--open" && process.platform === "win32") {
        console.log("Press Ctrl+C or close this console to stop the preview.");
        const { spawn } = await import("node:child_process");
        spawn("explorer.exe", [url], { stdio:"ignore" }).on("error", e => console.error(e.message));
    }
}
