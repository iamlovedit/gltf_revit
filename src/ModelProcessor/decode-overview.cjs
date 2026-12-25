// Use the same glTF-compatible decoder shipped with the Viewer. Binary stdin/stdout
// keeps large meshes out of JSON and the JS runtime alive across primitives.
const fs = require("node:fs");
const path = require("node:path");
const init = require("./draco_wasm_wrapper.cjs");

function read(size) {
    const data = Buffer.allocUnsafe(size);
    for (let i = 0; i < size;) {
        const n = fs.readSync(0,data,i,size-i);
        if (n === 0) {
            if (i === 0) return null;
            throw Error("Incomplete Draco data");
        }
        i += n;
    }
    return data;
}
function write(data) {
    for (let i=0;i<data.length;) i+=fs.writeSync(1,data,i,data.length-i);
}

init({ wasmBinary:fs.readFileSync(path.join(__dirname,"draco_decoder.wasm")) }).then(draco=>{
    for (;;) {
        const header=read(8);
        if (!header) return;
        const data=read(header.readUInt32LE(0));
        const decoder=new draco.Decoder();
        const mesh=new draco.Mesh();
        let ptr=0;
        try {
            const status=decoder.DecodeArrayToMesh(new Int8Array(data.buffer,data.byteOffset,data.length),data.length,mesh);
            if (!status.ok()) throw Error(status.error_msg());
            const attribute=decoder.GetAttributeByUniqueId(mesh,header.readUInt32LE(4));
            if (!attribute.ptr || attribute.num_components()!==3) throw Error("Draco POSITION");
            const positions=mesh.num_points()*3, indices=mesh.num_faces()*3;
            const bytes=4*(positions+indices);
            if (bytes>32000000) throw Error("Draco geometry exceeds tile budget");
            ptr=draco._malloc(bytes);
            if (!ptr || !decoder.GetAttributeDataArrayForAllPoints(mesh,attribute,draco.DT_FLOAT32,positions*4,ptr)
                || !decoder.GetTrianglesUInt32Array(mesh,indices*4,ptr+positions*4)) throw Error("Draco decode failed");
            header.writeUInt32LE(positions,0);
            header.writeUInt32LE(indices,4);
            write(header);
            write(Buffer.from(draco.HEAPU8.buffer,ptr,bytes));
        } finally {
            if (ptr) draco._free(ptr);
            draco.destroy(mesh);
            draco.destroy(decoder);
        }
    }
}).catch(error=>{ console.error(error); process.exitCode=1; });
