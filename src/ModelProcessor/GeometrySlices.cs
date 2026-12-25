using System.IO.MemoryMappedFiles;
using System.Text.Json;

namespace ModelProcessor;

internal sealed record GeometrySlice(JsonElement Primitive, int Start, int Count, Bounds Box, int Vertices);
internal sealed record SliceData(Dictionary<string,List<float>> Attributes, int Vertices, List<uint> Indices, Bounds Box);

internal sealed partial class GlbSource
{
    private MemoryMappedFile? mapping;
    private MemoryMappedViewAccessor? memory;
    private readonly Dictionary<int, StreamLayout> layouts = [];
    private readonly record struct StreamLayout(long Offset, int Stride, int Components, int Type, int Count);

    private StreamLayout Layout(int index)
    {
        if (layouts.TryGetValue(index, out var cached)) return cached;
        var a = this["accessors"][index];
        int type = a.Int("componentType");
        int size = type switch { 5121 => 1, 5123 => 2, 5125 or 5126 => 4, _ => throw new InvalidDataException("无法切分该数据类型") };
        int n = a.Text("type") switch { "VEC2"=>2, "VEC3"=>3, "VEC4"=>4, "SCALAR"=>1, _=>throw new InvalidDataException() };
        var view = this["bufferViews"][a.Int("bufferView")];
        return layouts[index] = new(binaryOffset + view.Int("byteOffset") + a.Int("byteOffset"),
            view.Int("byteStride",size*n),n,type,a.Int("count"));
    }

    private int Vertex(StreamLayout ix, int j)
    {
        long address = ix.Offset + (long)j * ix.Stride;
        return ix.Type switch {
            0 => j, 5121 => memory!.ReadByte(address), 5123 => memory!.ReadUInt16(address),
            5125 => checked((int)memory!.ReadUInt32(address)), _ => throw new InvalidDataException("索引类型错误")
        };
    }

    // Hold only the per-slice remapping, never a second copy of the complete source mesh.
    public IEnumerable<Feature> Slices(Feature f, long budget, CancellationToken cancellation)
    {
        var primitives = this["meshes"][f.Mesh].GetProperty("primitives");
        var ranges = EntityRanges(f,primitives);
        if (ranges == null && f.Info.DecodedBytes <= budget) { yield return f; yield break; }
        if (primitives.EnumerateArray().Any(p => p.TryGetProperty("extensions", out var ext) && ext.TryGetProperty(Draco,out _)))
        {
            if (f.Info.DecodedBytes > 3_500_000)
                throw new InvalidDataException($"构件 {f.Id} 的压缩网格过大，请关闭源文件 Draco 后重新分块");
            yield return f;
            yield break;
        }
        if (ranges != null) Fallbacks--;
        mapping ??= MemoryMappedFile.CreateFromFile(file,null,0,MemoryMappedFileAccess.Read,HandleInheritability.None,true);
        memory ??= mapping.CreateViewAccessor(0,0,MemoryMappedFileAccess.Read);
        var vertices = new HashSet<int>();
        for (int ordinal = 0; ordinal < primitives.GetArrayLength(); ordinal++)
        {
            var p = primitives[ordinal];
            int step = p.Int("mode",4) == 4 ? 3 : 2;
            var attrs = p.GetProperty("attributes");
            int stride = attrs.EnumerateObject().Sum(a => 4 * Layout(a.Value.GetInt32()).Components);
            var pos = Layout(attrs.GetProperty("POSITION").GetInt32());
            if (pos.Type != 5126 || pos.Components != 3) throw new InvalidDataException("分片需要浮点 POSITION");
            var indices = p.TryGetProperty("indices",out var ix) ? Layout(ix.GetInt32()) : default;
            int count = indices.Type == 0 ? pos.Count : indices.Count;
            int limit = (int)Math.Max(1,Math.Min(count/step,budget / ((stride+4)*step))) * step;
            foreach (var span in ranges?[ordinal] ?? [new SpanOwner(0,count,f)])
            {
                int end = checked(span.First + span.Count);
                for (int start = span.First; start < end;)
                {
                    cancellation.ThrowIfCancellationRequested();
                    // Spatial sorting only needs exact bounds and the decoded cost.
                    // Don't materialize normals, UVs or remapped index buffers here.
                    int length = Math.Min(limit, end-start);
                    vertices.Clear();
                    Bounds? bounds = null;
                    for (int j = start; j < start + length; j++)
                    {
                        int v = Vertex(indices, j);
                        if (v >= pos.Count) throw new InvalidDataException("索引越界");
                        if (!vertices.Add(v)) continue;
                        long at = pos.Offset + (long)v * pos.Stride;
                        var xyz = new Point(memory.ReadSingle(at), memory.ReadSingle(at+4), memory.ReadSingle(at+8));
                        bounds = bounds?.Union(new(xyz,xyz)) ?? new Bounds(xyz,xyz);
                    }
                    var slice = new GeometrySlice(p, start, length, bounds!.Value, vertices.Count);
                    var info = new MeshInfo(slice.Box, (long)slice.Vertices*stride + 4L*slice.Count,
                        step == 3 ? slice.Count/3 : 0, step == 2 ? slice.Count/2 : 0);
                    yield return span.Owner with { Box = slice.Box.Transform(f.Matrix), Info = info, Slice = slice };
                    start += slice.Count;
                }
            }
        }
    }

    private sealed record SpanOwner(int First, int Count, Feature Owner);

    // Never infer handle ownership from the ordering of the legacy entities array.
    private List<SpanOwner>[]? EntityRanges(Feature f, JsonElement primitives)
    {
        if (f.Granularity != "layer" || f.Data.ValueKind != JsonValueKind.Object ||
            !f.Data.TryGetProperty("entities",out var entities) || entities.GetArrayLength() == 0) return null;
        var ranges = Enumerable.Range(0,primitives.GetArrayLength()).Select(_=>new List<SpanOwner>()).ToArray();
        foreach (var data in entities.EnumerateArray())
        {
            var handle = data.Text("handle");
            if (string.IsNullOrEmpty(handle) || handle == "0" || !data.TryGetProperty("indexRange",out var r)) return null;
            var key = JsonSerializer.Serialize(new[] { dataset, sourceId, data.Text("instancePath") ?? "", handle });
            var owner = f with { Key = key, Id = handle, Data = data, Granularity = "feature" };
            ranges[r[0].GetInt32()].Add(new(r[1].GetInt32(),r[2].GetInt32(),owner));
        }
        for (int i = 0; i < ranges.Length; i++)
        {
            var p = primitives[i];
            int step = p.Int("mode",4) == 4 ? 3 : 2, cursor = 0;
            ranges[i].Sort((a,b)=>a.First.CompareTo(b.First));
            foreach (var span in ranges[i])
            {
                if (span.First != cursor || span.Count <= 0 || span.Count%step != 0)
                    throw new InvalidDataException("DWG 实体范围存在重叠或间隙");
                cursor = checked(cursor + span.Count);
            }
            if (cursor != this["accessors"][p.GetProperty("indices").GetInt32()].Int("count"))
                throw new InvalidDataException("DWG 实体范围未覆盖整个图层");
        }
        return ranges;
    }

    // Split processes one fragment synchronously. Both consumers copy values into
    // their own output. Reuse this scratch space only until the next ReadSlice.
    private readonly Dictionary<int,uint> sliceRemap = [];
    private readonly List<uint> sliceIndices = [];
    private readonly Dictionary<string,List<float>> sliceAttributes = [];
    private readonly List<(StreamLayout Stream, List<float> Values)> sliceStreams = [];
    private JsonElement currentPrimitive;
    private StreamLayout sliceIndex;

    public SliceData ReadSlice(GeometrySlice slice)
    {
        var p = slice.Primitive;
        if (!currentPrimitive.Equals(p))
        {
            sliceAttributes.Clear();
            sliceStreams.Clear();
            foreach (var a in p.GetProperty("attributes").EnumerateObject())
            {
                var layout = Layout(a.Value.GetInt32());
                if (layout.Type != 5126 || layout.Components < 2)
                    throw new InvalidDataException("分片需要浮点顶点属性");
                var values = new List<float>();
                sliceAttributes.Add(a.Name, values);
                sliceStreams.Add((layout, values));
            }
            sliceIndex = p.TryGetProperty("indices",out var indices) ? Layout(indices.GetInt32()) : default;
            currentPrimitive = p;
        }
        sliceRemap.Clear();
        sliceRemap.EnsureCapacity(slice.Vertices);
        sliceIndices.Clear();
        sliceIndices.EnsureCapacity(slice.Count);
        foreach (var (stream, values) in sliceStreams)
        {
            values.Clear();
            values.EnsureCapacity(checked(slice.Vertices * stream.Components));
        }
        for (int j = slice.Start; j < slice.Start + slice.Count; j++)
        {
            int v = Vertex(sliceIndex, j);
            if (!sliceRemap.TryGetValue(v,out uint local))
            {
                sliceRemap.Add(v,local = (uint)sliceRemap.Count);
                foreach (var (attr, values) in sliceStreams)
                {
                    if (v >= attr.Count) throw new InvalidDataException("索引越界");
                    long start = attr.Offset + (long)v*attr.Stride;
                    for (int k = 0; k < attr.Components; k++) values.Add(memory!.ReadSingle(start+k*4));
                }
            }
            sliceIndices.Add(local);
        }
        return new(sliceAttributes,sliceRemap.Count,sliceIndices,slice.Box);
    }
}
