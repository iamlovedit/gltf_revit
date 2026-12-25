using System.Text.Json;

namespace ModelProcessor;

internal sealed record MeshInfo(Bounds Box, long DecodedBytes, int Triangles, int Lines);
internal sealed record Feature(GlbSource Source, int Node, int Mesh, double[] Matrix, Bounds Box, string Key, string Id,
    string? Layer, JsonElement Data, MeshInfo Info, string Granularity, GeometrySlice? Slice = null);

internal sealed partial class GlbSource : IDisposable
{
    internal const string Draco = "KHR_draco_mesh_compression";
    private readonly FileStream file;
    private readonly JsonDocument document;
    private readonly long binaryOffset;
    private readonly Dictionary<int, MeshInfo> meshes = [];
    private readonly HashSet<int> seen = [];
    private readonly Dictionary<string,JsonElement[]> tables = [];
    public JsonElement[] this[string table] => tables[table];
    private readonly string dataset;
    private readonly string sourceId;
    public JsonElement Root => document.RootElement;
    public JsonElement Extras => Root.GetProperty("extras");
    public List<Feature> Features { get; } = [];
    public Dictionary<string, int[]?> Layers { get; } = [];
    public int Fallbacks { get; private set; }
    public int Templates => meshes.Count;
    public int Part { get; }
    public string? ModulePrefix { get; }

    private readonly bool keepPrefix;

    public GlbSource(string path, string dataset, string relativePath, string? modulePrefix = null, bool keepPrefix = false)
    {
        this.keepPrefix = keepPrefix;
        this.dataset = dataset;
        ModulePrefix = modulePrefix;
        file = File.OpenRead(path);
        try
        {
            using var reader = new BinaryReader(file, System.Text.Encoding.UTF8, true);
            if (reader.ReadUInt32() != 0x46546c67 || reader.ReadUInt32() != 2 || reader.ReadUInt32() != file.Length)
                throw new InvalidDataException("无效的 GLB 2.0 文件头");
            int length = reader.ReadInt32();
            if (length <= 0 || length % 4 != 0 || length > file.Length - 28 || reader.ReadUInt32() != 0x4e4f534a)
                throw new InvalidDataException("无效 JSON chunk");
            document = JsonDocument.Parse(reader.ReadBytes(length));
            int binaryLength = reader.ReadInt32();
            binaryOffset = file.Position + 4;
            if (reader.ReadUInt32() != 0x004e4942 || binaryLength % 4 != 0 || binaryOffset + binaryLength != file.Length ||
                Root.GetProperty("buffers").GetArrayLength() != 1 || Root.GetProperty("buffers")[0].Int("byteLength") != binaryLength)
                throw new InvalidDataException("无效 BIN chunk");
            if (Root.GetProperty("asset").Text("version") != "2.0" || Extras.Text("schemaVersion") != "1.0.0" ||
                Extras.Text("unit") != "meter" || Extras.Text("source") is not ("Revit" or "AutoCAD"))
                throw new InvalidDataException("输入必须符合仓库 GLB 1.0.0 契约");
            sourceId = Extras.Text("documentId") ?? relativePath;
            Part = Extras.Int("part", -1);
            foreach (var prop in new[] { "animations", "skins", "textures", "images" })
                if (Root.TryGetProperty(prop, out var list) && list.GetArrayLength() != 0)
                    throw new InvalidDataException($"不支持 {prop}，请使用静态导出");
            // JsonElement random access walks preceding variable-length records.
            // Store lightweight offsets once per input, including for large CAD exports.
            foreach (var name in new[] { "nodes", "meshes", "materials", "accessors", "bufferViews" })
                tables.Add(name,Root.TryGetProperty(name,out var values) ? values.EnumerateArray().ToArray() : []);
            foreach (var view in this["bufferViews"])
            {
                int offset = view.Int("byteOffset");
                if (view.Int("buffer") != 0 || offset < 0 || view.Int("byteLength") <= 0 ||
                    (long)offset + view.Int("byteLength") > binaryLength) throw new InvalidDataException("bufferView 越界");
            }
            foreach (var id in Root.GetProperty("scenes")[Root.Int("scene")].GetProperty("nodes").EnumerateArray())
                Visit(id.GetInt32(), JsonData.Identity, null, "", 0);
            if (Features.Count == 0) throw new InvalidDataException("没有可绘制的构件");
            var compressed = Root.GetProperty("meshes").EnumerateArray().Any(m =>
                m.GetProperty("primitives").EnumerateArray().Any(p => p.TryGetProperty("extensions", out var ext) && ext.TryGetProperty(Draco, out _)));
            foreach (var field in new[] { "extensionsUsed", "extensionsRequired" })
            {
                var extensions = Root.TryGetProperty(field, out var values)
                    ? values.EnumerateArray().Select(x => x.GetString()).ToArray() : [];
                if (extensions.Any(x => x != Draco) || compressed != extensions.Contains(Draco))
                    throw new InvalidDataException($"{field} 与 Draco 数据不符或含不支持的扩展");
            }
        }
        catch
        {
            document?.Dispose();
            file.Dispose();
            throw;
        }
    }

    private void Visit(int index, double[] parent, string? layer, string path, int depth)
    {
        if (depth > 256 || !seen.Add(index)) throw new InvalidDataException($"无效节点树 {index}");
        var node = this["nodes"][index];
        var matrix = node.World(parent);
        node.TryGetProperty("extras", out var data);
        layer = data.Text("layer") ?? layer;
        if (layer != null)
        {
            if (data.ValueKind == JsonValueKind.Object && data.TryGetProperty("layerColor", out var color))
                Layers[layer] = color.EnumerateArray().Select(x => x.GetInt32()).ToArray();
            else Layers.TryAdd(layer, null);
        }
        path = data.Text("instancePath") ?? path;
        string? id = data.Text("elementId") ?? data.Text("handle");
        if (node.TryGetProperty("mesh", out var m))
        {
            int mesh = m.GetInt32();
            if (!meshes.TryGetValue(mesh, out var info)) meshes[mesh] = info = Inspect(mesh);
            string granularity = id != null ? "feature" : layer != null ? "layer" : "node";
            if (id == null) Fallbacks++;
            // A layer with properties off may have the same node ordinal in many batches.
            var sourceKey = id ?? (Part >= 0 ? $"@part/{Part}/node/{index}" : $"@node/{index}");
            string relative = ModulePrefix == null || keepPrefix ? path : path[ModulePrefix.Length..];
            var key = JsonSerializer.Serialize(new[] { dataset, sourceId, relative, sourceKey });
            Features.Add(new(this, index, mesh, matrix, info.Box.Transform(matrix), key, id ?? layer ?? sourceKey,
                layer, data, info, granularity));
        }
        if (node.TryGetProperty("children", out var children))
            foreach (var child in children.EnumerateArray())
                Visit(child.GetInt32(), matrix, layer, id == null ? path : path + "/" + id, depth+1);
    }

    private MeshInfo Inspect(int mesh)
    {
        var accessors = this["accessors"];
        var views = this["bufferViews"];
        Bounds? box = null;
        int triangles = 0, lines = 0;
        long cost = 0;
        foreach (var p in this["meshes"][mesh].GetProperty("primitives").EnumerateArray())
        {
            var a = p.GetProperty("attributes");
            var position = accessors[a.GetProperty("POSITION").GetInt32()];
            var local = Bounds.FromAccessor(position);
            box = box?.Union(local) ?? local;
            int mode = p.Int("mode", 4), n = position.Int("count");
            int count = p.TryGetProperty("indices", out var i) ? accessors[i.GetInt32()].Int("count") : n;
            if (n < 1 || count < 1 || mode is not (1 or 4) || count % (mode == 4 ? 3 : 2) != 0)
                throw new InvalidDataException($"无效几何 {mesh}");
            if (mode == 4) triangles += count / 3;
            else lines += count / 2;
            bool draco = false;
            if (p.TryGetProperty("extensions", out var ext) && ext.TryGetProperty(Draco, out var d))
            {
                draco = true;
                if (mode != 4 || views[d.GetProperty("bufferView").GetInt32()].TryGetProperty("target", out _) ||
                    !d.GetProperty("attributes").TryGetProperty("POSITION", out _))
                    throw new InvalidDataException("无效 Draco primitive");
            }
            foreach (var attribute in a.EnumerateObject())
            {
                var acc = accessors[attribute.Value.GetInt32()];
                if (acc.Int("count") != n) throw new InvalidDataException("顶点属性数量不一致");
                if (!draco) ValidateAccessor(acc);
                cost += (long)n * (attribute.Name == "TEXCOORD_0" ? 8 : 12);
            }
            if (!draco && p.TryGetProperty("indices", out _)) ValidateAccessor(accessors[i.GetInt32()]);
            cost += 4L * count;
        }
        return new(box ?? throw new InvalidDataException("空网格"), cost, triangles, lines);
    }

    private void ValidateAccessor(JsonElement a)
    {
        var view = this["bufferViews"][a.GetProperty("bufferView").GetInt32()];
        int size = a.Int("componentType") switch
        {
            5120 or 5121 => 1, 5122 or 5123 => 2, 5125 or 5126 => 4,
            _ => throw new InvalidDataException("无效 componentType")
        };
        size *= a.Text("type") switch
        {
            "SCALAR" => 1, "VEC2" => 2, "VEC3" => 3, "VEC4" => 4,
            _ => throw new InvalidDataException("无效 accessor 类型")
        };
        int stride = view.Int("byteStride", size);
        if (a.TryGetProperty("sparse", out _) || stride < size || a.Int("byteOffset") < 0 ||
            a.Int("byteOffset") + (long)stride * (a.Int("count")-1) + size > view.Int("byteLength"))
            throw new InvalidDataException("无效 accessor 范围");
    }

    public void CopyView(JsonElement view, MemoryStream binary)
    {
        int size = view.Int("byteLength");
        int start = checked((int)binary.Length);
        binary.SetLength(start + size);
        file.Position = binaryOffset + view.Int("byteOffset");
        file.ReadExactly(binary.GetBuffer().AsSpan(start, size));
        binary.Position = binary.Length;
    }

    public void Dispose()
    {
        memory?.Dispose();
        mapping?.Dispose();
        document.Dispose();
        file.Dispose();
    }
}
