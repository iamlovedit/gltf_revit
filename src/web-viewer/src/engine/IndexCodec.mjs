// Shared by the Viewer and offline parity checks. One leaf never references another
// page's dictionary, so random access only requires the matching tree path.
export function decodeLeaf(bytes, expectedPage) {
    const invalid = () => { throw new Error("构件索引二进制页损坏或页码不匹配"); };
    if (bytes.length < 4 || bytes.length > 2_000_000) invalid();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const utf8 = new TextDecoder("utf-8", { fatal:true, ignoreBOM:true });
    let pos = 4;
    function integer() {
        let value = 0;
        for (let scale = 1; scale <= 268435456; scale *= 128) {
            if (pos >= bytes.length) invalid();
            const byte = bytes[pos++];
            value += (byte & 127) * scale;
            if (value > 2147483647) invalid();
            if (byte < 128) return value;
        }
        invalid();
    }
    function text() {
        const n = integer();
        if (n > bytes.length-pos) invalid();
        pos += n;
        return utf8.decode(bytes.subarray(pos-n,pos));
    }
    const table = [null,null];
    function symbol() {
        const n = integer();
        if (n >= table.length) invalid();
        if (n !== 1) return table[n];
        const value = text();
        table.push(value);
        return value;
    }
    function delta(previous) {
        const n = integer();
        if (n > previous.length) invalid();
        return previous.slice(0,n) + text();
    }
    if (view.getUint32(0) !== 0x42495832) invalid();
    const datasetId = text(), revision = text(), page = integer(), count = integer();
    if (page !== expectedPage || !datasetId || !revision || !count || count > 512) invalid();
    const rows = [];
    let term = "", key = "", id = "";
    for (let i = 0; i < count; i++) {
        const next = delta(term);
        if (!next || next < term) invalid();
        term = next;
        key = delta(key);
        id = delta(id);
        const tile = symbol(), local = integer(), name = symbol();
        const layer = symbol(), category = symbol(), granularity = symbol(), flag = bytes[pos++];
        if (!key || !tile || !granularity || flag > 1 || pos + 48 > bytes.length) invalid();
        const bounds = [];
        for (let j = 0; j < 6; j++, pos += 8) {
            const v = view.getFloat64(pos,true);
            if (!Number.isFinite(v) || (j >= 3 && v < bounds[j-3])) invalid();
            bounds.push(v);
        }
        const hit = { key,id,tile,local,name,bounds,layer,category,granularity,fragment:flag === 1 };
        const size = integer();
        if (size) {
            if (!flag || size > bytes.length-pos) invalid();
            hit.tiles = [];
            for (let j = 0; j < size; j++) {
                const fragment = symbol();
                if (!fragment) invalid();
                hit.tiles.push(fragment);
            }
        }
        rows.push({term,hit});
    }
    if (pos !== bytes.length) invalid();
    return { datasetId,revision,page,data:{rows} };
}

export async function inflateLeaf(buffer, signal) {
    const reader = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"),{signal}).getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_000_000) {
            await reader.cancel();
            throw new Error("构件索引解压超出上限");
        }
        chunks.push(value);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk,offset);
        offset += chunk.length;
    }
    return data;
}
