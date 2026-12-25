import type { TilePayload } from "./TileGeometry";

// Directory pages, search and geometry share a single download budget. Queued stale requests
// never reach fetch. Decoder workers persist only for the lifetime of the dataset.
export class Transport {
    private queue: (() => void)[] = [];
    private workers = new Set<Worker>();
    private idle: Worker[] = [];
    private pending = new Map<Worker, (error: Error) => void>();
    private closed = false;
    downloads = 0;

    async read(url: string, signal: AbortSignal, limit: number) {
        signal = AbortSignal.any([signal,AbortSignal.timeout(30000)]);
        signal.throwIfAborted();
        if (this.downloads >= 6) {
            await new Promise<void>((resolve,reject) => {
                const release = () => { signal.removeEventListener("abort",cancel); resolve(); };
                const cancel = () => {
                    this.queue = this.queue.filter(x => x !== release);
                    reject(signal.reason);
                };
                signal.addEventListener("abort",cancel,{ once:true });
                this.queue.push(release);
            });
        } else this.downloads++;
        try {
            signal.throwIfAborted();
            const response = await fetch(url,{ signal });
            if (!response.ok || !response.body) throw new Error("HTTP " + response.status);
            const expected = Number(response.headers.get("Content-Length"));
            const reader = response.body.getReader();
            let bytes = new Uint8Array(Math.min(limit,expected || 65536));
            let length = 0;
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                if (length + value.length > limit) {
                    await reader.cancel();
                    throw new Error("内容超过预留预算，请重新分块");
                }
                if (length + value.length > bytes.length) {
                    const larger = new Uint8Array(Math.min(limit,Math.max(bytes.length*2,length+value.length)));
                    larger.set(bytes);
                    bytes = larger;
                }
                bytes.set(value,length);
                length += value.length;
            }
            signal.throwIfAborted();
            return length === bytes.length ? bytes.buffer : bytes.slice(0,length).buffer;
        } finally {
            const next = this.queue.shift();
            if (next) next();
            else this.downloads--;
        }
    }

    get canDecode() { return this.idle.length > 0 || this.workers.size < 2; }

    decode(id: string, buffer: ArrayBuffer) {
        return new Promise<TilePayload>((resolve,reject) => {
            if (this.closed || !this.canDecode) throw new Error("解码器不可用");
            const worker = this.idle.pop() ?? new Worker(new URL("./decode.worker.ts",import.meta.url), {type:"module"});
            this.workers.add(worker);
            this.pending.set(worker,reject);
            worker.onmessage = ({ data }) => {
                this.pending.delete(worker);
                this.idle.push(worker);
                if (data.error) reject(new Error(data.error));
                else resolve(data.payload);
            };
            worker.onerror = (event) => {
                this.pending.delete(worker);
                worker.terminate();
                this.workers.delete(worker);
                reject(new Error(event.message || "后台解码失败"));
            };
            worker.postMessage({ id, buffer },[buffer]);
        });
    }

    dispose() {
        this.closed = true;
        for (const [worker, reject] of this.pending) {
            worker.terminate();
            reject(new DOMException("加载已取消","AbortError"));
        }
        for (const worker of this.workers) worker.terminate();
        this.workers.clear();
        this.pending.clear();
        this.idle = [];
    }
}
