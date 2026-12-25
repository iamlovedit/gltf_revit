using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;

namespace GltfExporter.Shared
{
    // Keep data in one append-only pack, not one file or one managed object per template.
    // The first 2 MiB contain bucket heads. Each chain runs strictly backwards. A torn
    // write can lose a hit, but cannot substitute another mesh for the requested one.
    internal sealed class GeometryStore : IDisposable
    {
        private const int Header = 262144 * sizeof(long);
        private readonly FileStream _file;
        private readonly BinaryReader _reader;
        private readonly BinaryWriter _writer;
        private readonly bool _draco;
        private readonly int _level;
        private readonly long _previousEnd;
        public long CrossBatchHits { get; private set; }
        public long PreviousHits { get; private set; }
        public long Created { get; private set; }

        public GeometryStore(string path, ExportOptions options)
        {
            _draco = options.EnableDraco;
            _level = options.DracoCompressionLevel;
            _file = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            _previousEnd = _file.Length;
            _reader = new BinaryReader(_file, Encoding.UTF8, true);
            _writer = new BinaryWriter(_file, Encoding.UTF8, true);
        }

        // A batch-local description. Its material ordinals are rebound on every import.
        internal sealed class Template
        {
            internal readonly List<MeshPart> Parts;
            internal readonly int[] Offsets;
            internal readonly byte[] Raw;
            internal readonly byte[] Digest;

            public Template(GltfBuilder builder, List<MeshPart> parts)
            {
                Parts = parts;
                Offsets = new int[parts.Count];
                using (var data = new MemoryStream())
                using (var writer = new BinaryWriter(data))
                {
                    writer.Write(parts.Count);
                    for (int i = 0; i < parts.Count; i++)
                    {
                        var p = parts[i];
                        writer.Write(p.Mode);
                        writer.Write(p.Material < 0 ? "" : JsonConvert.SerializeObject(builder.Root.Materials[p.Material]));
                        writer.Write(p.Positions.Count);
                        writer.Write(p.Normals.Count);
                        writer.Write(p.Uvs?.Count ?? 0);
                        writer.Write(p.Indices.Count);
                        Offsets[i] = checked((int)data.Position);
                        Append(data, p.Positions.ToArray());
                        Append(data, p.Normals.ToArray());
                        if (p.Uvs != null) Append(data, p.Uvs.ToArray());
                        Append(data, p.Indices.ToArray());
                    }
                    Raw = data.ToArray();
                    using (var hash = ExportCache.Algorithm()) Digest = hash.ComputeHash(Raw);
                }
            }

            private static void Append(MemoryStream stream, Array values)
            {
                int start = checked((int)stream.Position);
                int length = Buffer.ByteLength(values);
                stream.SetLength(start + length);
                Buffer.BlockCopy(values, 0, stream.GetBuffer(), start, length);
                stream.Position = stream.Length;
            }
        }

        private byte[] Prepare(Template template)
        {
            using (var data = new MemoryStream())
            using (var writer = new BinaryWriter(data))
            {
                foreach (var p in template.Parts)
                {
                    var min = new[] { float.MaxValue, float.MaxValue, float.MaxValue };
                    var max = new[] { float.MinValue, float.MinValue, float.MinValue };
                    for (int i = 0; i < p.Positions.Count; i++)
                    {
                        int k = i % 3;
                        min[k] = Math.Min(min[k], p.Positions[i]);
                        max[k] = Math.Max(max[k], p.Positions[i]);
                    }
                    foreach (float v in min) writer.Write(v);
                    foreach (float v in max) writer.Write(v);
                    if (!_draco || p.Mode == GltfPrimitiveMode.Lines) continue;
                    var enc = DracoNative.Encode(p.Positions.ToArray(), p.Normals.ToArray(), p.Uvs?.ToArray(),
                        p.Indices.ToArray(), _level);
                    writer.Write(enc.PositionAttrId);
                    writer.Write(enc.NormalAttrId);
                    writer.Write(enc.UvAttrId);
                    writer.Write(enc.EncodedBytes.Length);
                    writer.Write(enc.EncodedBytes);
                }
                return data.ToArray();
            }
        }

        private static byte[] Checksum(byte[] key, byte[] value)
        {
            using (var hash = ExportCache.Algorithm())
            {
                hash.TransformBlock(key, 0, key.Length, key, 0);
                hash.TransformBlock(value, 0, value.Length, value, 0);
                hash.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                return hash.Hash;
            }
        }

        private static bool Equal(byte[] left, byte[] right)
        {
            if (left.Length != right.Length) return false;
            for (int i = 0; i < left.Length; i++)
                if (left[i] != right[i]) return false;
            return true;
        }

        private byte[] Find(Template template, out byte[] raw)
        {
            var key = template.Digest;
            int slot = (BitConverter.ToInt32(key, 0) & (Header / 8 - 1)) * 8;
            if (_file.Length < Header) _file.SetLength(Header);
            _file.Position = slot;
            long head = _reader.ReadInt64();
            long end = _file.Length;
            for (long pos = head; pos >= Header && pos <= end - 80; )
            {
                _file.Position = pos;
                long next = _reader.ReadInt64();
                int size = _reader.ReadInt32();
                int encoded = _reader.ReadInt32();
                if (size == template.Raw.Length && encoded >= 0 && encoded <= end - pos - 80 - size &&
                    encoded <= size * 4L + 65536 && _reader.ReadBytes(32).SequenceEqual(key))
                {
                    byte[] check = _reader.ReadBytes(32);
                    raw = _reader.ReadBytes(size);
                    if (Equal(raw, template.Raw))
                    {
                        var bytes = _reader.ReadBytes(encoded);
                        if (check.SequenceEqual(Checksum(key, bytes)))
                        {
                            if (pos < _previousEnd) PreviousHits++;
                            else CrossBatchHits++;
                            return bytes;
                        }
                    }
                }
                end = pos;
                pos = next;
            }
            Created++;
            raw = template.Raw;
            var prepared = Prepare(template);
            long start = _file.Position = _file.Length;
            _writer.Write(head);
            _writer.Write(raw.Length);
            _writer.Write(prepared.Length);
            _writer.Write(key);
            _writer.Write(Checksum(key, prepared));
            _writer.Write(raw);
            _writer.Write(prepared);
            _file.Position = slot;
            _writer.Write(start);
            return prepared;
        }

        public void Import(GltfBuilder builder, GltfMesh mesh, Template template)
        {
            var data = Find(template, out var raw);
            using (var reader = new BinaryReader(new MemoryStream(data)))
            {
                for (int i = 0; i < template.Parts.Count; i++)
                {
                    var p = template.Parts[i];
                    var min = new[] { reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle() };
                    var max = new[] { reader.ReadSingle(), reader.ReadSingle(), reader.ReadSingle() };
                    int? material = p.Material < 0 ? (int?)null : p.Material;
                    if (_draco && p.Mode == GltfPrimitiveMode.Triangles)
                    {
                        int pos = reader.ReadInt32(), normal = reader.ReadInt32(), uv = reader.ReadInt32();
                        var enc = new DracoEncodedPrimitive(reader.ReadBytes(reader.ReadInt32()), pos, normal, uv);
                        mesh.Primitives.Add(builder.AddEncoded(enc, p.Positions.Count / 3, min, max,
                            p.Normals.Count / 3, (p.Uvs?.Count ?? 0) / 2, p.Indices.Count, material));
                        continue;
                    }
                    var primitive = new GltfPrimitive { Mode = p.Mode, Material = material };
                    int offset = template.Offsets[i];
                    int Add(int count, int components, bool position = false)
                    {
                        int id = builder.AddPackedAccessor(raw, offset, count * 4, components,
                            position ? min : null, position ? max : null);
                        offset += count * 4;
                        return id;
                    }
                    primitive.Attributes["POSITION"] = Add(p.Positions.Count, 3, true);
                    if (p.Normals.Count > 0) primitive.Attributes["NORMAL"] = Add(p.Normals.Count, 3);
                    if (p.Uvs != null && p.Uvs.Count > 0) primitive.Attributes["TEXCOORD_0"] = Add(p.Uvs.Count, 2);
                    primitive.Indices = Add(p.Indices.Count, 1);
                    mesh.Primitives.Add(primitive);
                }
            }
        }

        public void Dispose() => _file.Dispose();
    }
}
