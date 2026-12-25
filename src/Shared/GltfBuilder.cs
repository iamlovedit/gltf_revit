using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json;

namespace GltfExporter.Shared
{
    // Assembles glTF logical data + one big binary buffer, then writes a valid .glb container.
    public class GltfBuilder
    {
        private readonly GltfRoot _root = new GltfRoot();
        private readonly MemoryStream _binary = new MemoryStream();

        public GltfRoot Root => _root;

        public int AddMaterial(GltfMaterial material)
        {
            _root.Materials.Add(material);
            return _root.Materials.Count - 1;
        }

        public int AddNode(GltfNode node)
        {
            _root.Nodes.Add(node);
            return _root.Nodes.Count - 1;
        }

        public int AddMesh(GltfMesh mesh)
        {
            _root.Meshes.Add(mesh);
            return _root.Meshes.Count - 1;
        }

        public int AddFloat3Accessor(IList<float> data, float[] min, float[] max, int target)
        {
            var bv = WriteBufferView(FloatsToBytes(data), target, 12);
            var accessor = new GltfAccessor
            {
                BufferView = bv,
                ComponentType = GltfComponentType.Float,
                Count = data.Count / 3,
                Type = "VEC3",
                Min = min,
                Max = max
            };
            _root.Accessors.Add(accessor);
            return _root.Accessors.Count - 1;
        }

        public int AddFloat2Accessor(IList<float> data, int target)
        {
            var bv = WriteBufferView(FloatsToBytes(data), target, 8);
            var accessor = new GltfAccessor
            {
                BufferView = bv,
                ComponentType = GltfComponentType.Float,
                Count = data.Count / 2,
                Type = "VEC2"
            };
            _root.Accessors.Add(accessor);
            return _root.Accessors.Count - 1;
        }

        public int AddIndexAccessor(IList<int> indices)
        {
            var bytes = new byte[indices.Count * 4];
            System.Buffer.BlockCopy(ToArray(indices), 0, bytes, 0, bytes.Length);
            var bv = WriteBufferView(bytes, GltfTarget.ElementArrayBuffer, 4);
            var accessor = new GltfAccessor
            {
                BufferView = bv,
                ComponentType = GltfComponentType.UnsignedInt,
                Count = indices.Count,
                Type = "SCALAR"
            };
            _root.Accessors.Add(accessor);
            return _root.Accessors.Count - 1;
        }

        internal int AddPackedAccessor(byte[] data, int offset, int length, int components,
            float[] min = null, float[] max = null)
        {
            bool index = components == 1;
            var view = WriteBufferView(data, index ? GltfTarget.ElementArrayBuffer : GltfTarget.ArrayBuffer,
                components * 4, offset, length);
            var slot = AddShadowAccessor(length / (components * 4),
                index ? GltfComponentType.UnsignedInt : GltfComponentType.Float,
                index ? "SCALAR" : components == 2 ? "VEC2" : "VEC3", min, max);
            _root.Accessors[slot].BufferView = view;
            return slot;
        }

        internal int WriteBufferView(byte[] data, int target, int alignment, int start = 0, int? length = null)
        {
            // glTF requires bufferView offsets to honor component alignment.
            var pad = (alignment - (_binary.Length % alignment)) % alignment;
            for (int i = 0; i < pad; i++) _binary.WriteByte(0);

            var offset = (int)_binary.Length;
            _binary.Write(data, start, length ?? data.Length);
            _root.BufferViews.Add(new GltfBufferView
            {
                Buffer = 0,
                ByteOffset = offset,
                ByteLength = length ?? data.Length,
                // KHR_draco_mesh_compression forbids target on the compressed bufferView;
                // callers signal that by passing target <= 0.
                Target = target > 0 ? (int?)target : null
            });
            return _root.BufferViews.Count - 1;
        }

        public GltfPrimitive AddDracoPrimitive(
            float[] positions, float[] positionsMin, float[] positionsMax,
            float[] normals, float[] uvs, int[] indices,
            int? material, int compressionLevel)
        {
            var enc = DracoNative.Encode(positions, normals, uvs, indices, compressionLevel);

            return AddEncoded(enc, positions.Length / 3, positionsMin, positionsMax,
                normals?.Length / 3 ?? 0, uvs?.Length / 2 ?? 0, indices.Length, material);
        }

        internal GltfPrimitive AddEncoded(DracoEncodedPrimitive enc, int vertices, float[] positionsMin,
            float[] positionsMax, int normals, int uvs, int indices, int? material)
        {
            var bvIndex = WriteBufferView(enc.EncodedBytes, target: 0, alignment: 4);

            var dracoAttrs = new Dictionary<string, int>();
            dracoAttrs["POSITION"] = enc.PositionAttrId;

            var prim = new GltfPrimitive
            {
                Material = material,
                Indices = AddShadowAccessor(indices, GltfComponentType.UnsignedInt, "SCALAR", null, null)
            };
            prim.Attributes["POSITION"] = AddShadowAccessor(
                vertices, GltfComponentType.Float, "VEC3", positionsMin, positionsMax);

            if (normals > 0 && enc.NormalAttrId >= 0)
            {
                prim.Attributes["NORMAL"] = AddShadowAccessor(
                    normals, GltfComponentType.Float, "VEC3", null, null);
                dracoAttrs["NORMAL"] = enc.NormalAttrId;
            }
            if (uvs > 0 && enc.UvAttrId >= 0)
            {
                prim.Attributes["TEXCOORD_0"] = AddShadowAccessor(
                    uvs, GltfComponentType.Float, "VEC2", null, null);
                dracoAttrs["TEXCOORD_0"] = enc.UvAttrId;
            }

            prim.Extensions = new Dictionary<string, object>
            {
                ["KHR_draco_mesh_compression"] = new Dictionary<string, object>
                {
                    ["bufferView"] = bvIndex,
                    ["attributes"] = dracoAttrs
                }
            };

            EnsureExtensionDeclared("KHR_draco_mesh_compression", required: true);
            return prim;
        }

        internal int AddShadowAccessor(int count, int componentType, string type, float[] min, float[] max)
        {
            _root.Accessors.Add(new GltfAccessor
            {
                BufferView = null,
                ComponentType = componentType,
                Count = count,
                Type = type,
                Min = min,
                Max = max
            });
            return _root.Accessors.Count - 1;
        }

        internal void EnsureExtensionDeclared(string name, bool required)
        {
            if (_root.ExtensionsUsed == null) _root.ExtensionsUsed = new List<string>();
            if (!_root.ExtensionsUsed.Contains(name)) _root.ExtensionsUsed.Add(name);
            if (required)
            {
                if (_root.ExtensionsRequired == null) _root.ExtensionsRequired = new List<string>();
                if (!_root.ExtensionsRequired.Contains(name)) _root.ExtensionsRequired.Add(name);
            }
        }

        public void WriteGlb(string path)
        {
            // Pad binary chunk to 4 bytes.
            while (_binary.Length % 4 != 0) _binary.WriteByte(0);

            _root.Buffers.Clear();
            _root.Buffers.Add(new GltfBuffer { ByteLength = (int)_binary.Length });
            if (_root.Scenes.Count == 0)
            {
                var rootScene = new GltfScene();
                for (int i = 0; i < _root.Nodes.Count; i++) rootScene.Nodes.Add(i);
                _root.Scenes.Add(rootScene);
            }

            using (var fs = new FileStream(path, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write(0x46546C67u);        // "glTF"
                bw.Write(2u);                  // version
                bw.Write(0u); // Patch both lengths after streaming the JSON without a UTF-16 copy.
                bw.Write(0u);
                bw.Write(0x4E4F534Au);
                using (var text = new StreamWriter(fs, new System.Text.UTF8Encoding(false), 32768, true))
                {
                    var serializer = JsonSerializer.CreateDefault(new JsonSerializerSettings
                    {
                        NullValueHandling = NullValueHandling.Ignore
                    });
                    serializer.Serialize(text, _root);
                }
                while (fs.Position % 4 != 0) bw.Write((byte)0x20);
                var jsonLength = checked((uint)(fs.Position - 20));
                bw.Write(checked((uint)_binary.Length));
                bw.Write(0x004E4942u);
                _binary.WriteTo(fs);
                var total = checked((uint)fs.Position);
                fs.Position = 8;
                bw.Write(total);
                bw.Write(jsonLength);
            }
        }

        public void WriteGlbAtomically(string path)
        {
            if (string.IsNullOrWhiteSpace(path)) throw new System.ArgumentException("Output path is required.", nameof(path));
            var fullPath = Path.GetFullPath(path);
            var directory = Path.GetDirectoryName(fullPath);
            if (string.IsNullOrEmpty(directory)) throw new System.ArgumentException("Output path must include a directory.", nameof(path));
            Directory.CreateDirectory(directory);
            var tempPath = Path.Combine(directory, "." + Path.GetFileName(fullPath) + "." + System.Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                WriteGlb(tempPath);
                if (File.Exists(fullPath))
                {
                    File.Replace(tempPath, fullPath, null);
                }
                else
                {
                    File.Move(tempPath, fullPath);
                }
            }
            finally
            {
                if (File.Exists(tempPath)) File.Delete(tempPath);
            }
        }

        private static byte[] FloatsToBytes(IList<float> src)
        {
            var arr = src as float[] ?? ToArray(src);
            var bytes = new byte[arr.Length * 4];
            System.Buffer.BlockCopy(arr, 0, bytes, 0, bytes.Length);
            return bytes;
        }

        private static float[] ToArray(IList<float> src)
        {
            var a = new float[src.Count];
            for (int i = 0; i < src.Count; i++) a[i] = src[i];
            return a;
        }

        private static int[] ToArray(IList<int> src)
        {
            var a = new int[src.Count];
            for (int i = 0; i < src.Count; i++) a[i] = src[i];
            return a;
        }
    }
}
