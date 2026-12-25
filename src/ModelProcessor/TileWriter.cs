using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ModelProcessor;

internal sealed class TileWriter(bool combineSources = false)
{
    private readonly MemoryStream binary = new();
    private readonly JsonArray nodes = [], meshes = [], materials = [], accessors = [], views = [];
    private readonly Dictionary<(GlbSource, string, int), int> references = [];
    private readonly Dictionary<(string Table, string Content), int> shared = [];
    public int SharedMeshes { get; private set; }
    private bool draco;
    private const string Instancing = "EXT_mesh_gpu_instancing";
    private bool instanced;
    private int translationOffset, instanceCount;
    private JsonObject? document;

    private void Align()
    {
        while (binary.Length % 4 != 0) binary.WriteByte(0);
    }

    private int Import(GlbSource source, string table, int id)
    {
        if (references.TryGetValue((source, table, id), out var existing)) return existing;
        var original = source[table][id];
        var copy = JsonNode.Parse(original.GetRawText())!.AsObject();
        JsonArray dest;
        switch (table)
        {
            case "meshes":
                dest = meshes;
                foreach (var child in copy["primitives"]!.AsArray())
                {
                    var p = child!.AsObject();
                    var attrs = p["attributes"]!.AsObject();
                    foreach (var k in attrs.Select(x => x.Key).ToArray())
                        attrs[k] = Import(source, "accessors", (int)attrs[k]!);
                    if (p["indices"] != null) p["indices"] = Import(source, "accessors", (int)p["indices"]!);
                    if (p["material"] != null) p["material"] = Import(source, "materials", (int)p["material"]!);
                    if (p["extensions"]?[GlbSource.Draco] is JsonObject d)
                    {
                        draco = true;
                        d["bufferView"] = Import(source, "bufferViews", (int)d["bufferView"]!);
                    }
                }
                break;
            case "accessors":
                dest = accessors;
                if (copy["bufferView"] != null) copy["bufferView"] = Import(source, "bufferViews", (int)copy["bufferView"]!);
                else copy.Remove("byteOffset");
                break;
            case "bufferViews":
                dest = views;
                Align();
                copy["byteOffset"] = binary.Length;
                source.CopyView(original, binary);
                break;
            case "materials":
                dest = materials;
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(table));
        }
        // Compare only after rebinding every dependency into this tile. Never treat an
        // ordinal or an exporter-supplied hash as evidence of equal geometry.
        if (combineSources)
        {
            var name = copy["name"];
            if (table == "meshes") copy.Remove("name");
            int offset = 0;
            string digest = "";
            if (table == "bufferViews")
            {
                offset = checked((int)binary.Length - original.Int("byteLength"));
                copy.Remove("byteOffset");
                digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                    binary.GetBuffer().AsSpan(offset, original.Int("byteLength"))));
            }
            var identity = (table, copy.ToJsonString() + digest);
            if (shared.TryGetValue(identity, out int same))
            {
                if (table != "bufferViews" || binary.GetBuffer().AsSpan(offset, original.Int("byteLength"))
                    .SequenceEqual(binary.GetBuffer().AsSpan((int)dest[same]!["byteOffset"]!, original.Int("byteLength"))))
                {
                    if (table == "bufferViews") binary.SetLength(offset);
                    if (table == "meshes") SharedMeshes++;
                    return references[(source, table, id)] = same;
                }
            }
            if (table == "bufferViews") copy["byteOffset"] = offset;
            if (table == "meshes" && name != null) copy["name"] = name;
            shared.TryAdd(identity, dest.Count);
        }
        dest.Add(copy);
        return references[(source, table, id)] = dest.Count-1;
    }

    public void Add(GlbSource source, Feature feature, Point origin, string key, SliceData? slice)
    {
        var extras = feature.Data.ValueKind == JsonValueKind.Object
            ? JsonNode.Parse(feature.Data.GetRawText())!.AsObject() : new JsonObject();
        extras["featureKey"] = key;
        extras.Remove("indexRange");
        extras["localFeatureId"] = nodes.Count;
        extras["granularity"] = feature.Granularity;
        if (source.ModulePrefix is { } prefix)
        {
            extras["instancePath"] = feature.Data.Text("instancePath")![prefix.Length..];
            extras["moduleRelative"] = true;
        }
        if (feature.Slice != null) extras["fragment"] = true;
        if (feature.Layer != null)
        {
            extras["layer"] = feature.Layer;
            if (source.Layers[feature.Layer] is { } color) extras["layerColor"] = JsonSerializer.SerializeToNode(color);
        }
        var local = (double[])feature.Matrix.Clone();
        for (int i = 0; i < 3; i++) local[12+i] -= origin[i];
        nodes.Add(new JsonObject {
            ["name"] = source["nodes"][feature.Node].Text("name") ?? feature.Id,
            ["mesh"] = feature.Slice == null ? Import(source, "meshes", feature.Mesh) : AddSlice(source,feature.Slice,slice!),
            ["matrix"] = JsonSerializer.SerializeToNode(local),
            ["extras"] = extras
        });
    }

    private int AddSlice(GlbSource source, GeometrySlice slice, SliceData data)
    {
        var attributes = new JsonObject();
        foreach (var (name, values) in data.Attributes)
        {
            int n = values.Count / data.Vertices;
            attributes[name] = Buffer(values, "VEC" + n, n, name == "POSITION" ? data.Box : null);
        }
        var primitive = new JsonObject {
            ["attributes"] = attributes, ["indices"] = Buffer(data.Indices, "SCALAR", 1),
            ["mode"] = slice.Primitive.Int("mode", 4)
        };
        if (slice.Primitive.TryGetProperty("material", out var material))
            primitive["material"] = Import(source, "materials", material.GetInt32());
        meshes.Add(new JsonObject { ["primitives"] = new JsonArray(primitive) });
        return meshes.Count-1;
    }

    private int Buffer<T>(List<T> values, string type, int components, Bounds? bounds = null) where T : unmanaged
    {
        Align();
        var bytes = MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(values));
        bool index = typeof(T) == typeof(uint);
        views.Add(new JsonObject { ["buffer"] = 0, ["byteOffset"] = binary.Length,
            ["byteLength"] = bytes.Length, ["target"] = index ? 34963 : 34962 });
        binary.Write(bytes);
        var accessor = new JsonObject { ["bufferView"] = views.Count-1, ["count"] = values.Count / components,
            ["type"] = type, ["componentType"] = index ? 5125 : 5126 };
        if (typeof(T) == typeof(byte))
        {
            accessor["componentType"] = 5121;
            accessor["normalized"] = true;
        }
        if (bounds is { } box)
        {
            accessor["min"] = JsonSerializer.SerializeToNode(box.Min.Array.Select(v => (float)v));
            accessor["max"] = JsonSerializer.SerializeToNode(box.Max.Array.Select(v => (float)v));
        }
        accessors.Add(accessor);
        return accessors.Count-1;
    }

    // Indexed, flat-shaded shell. RGBA8 and shared positions keep the first request small.
    // Triangle and line modes, opaque and transparent materials require separate draw batches.
    public long AddProxy(Overview mesh, Point origin, int copies)
    {
        var primitives = new JsonArray();
        long cost = 0;
        foreach (var group in mesh.Faces.GroupBy(f => (f.Line, Blend: (f.Color>>24) < 255)))
        {
            var positions = new List<float>();
            var colors = new List<byte>();
            var indices = new List<uint>();
            var remap = new Dictionary<(Point,uint),uint>();
            Bounds? box = null;
            void Vertex(int index, uint color)
            {
                var p = mesh.Points[index] - origin;
                if (!remap.TryGetValue((p,color),out uint local))
                {
                    remap.Add((p,color),local = (uint)remap.Count);
                    positions.AddRange([(float)p.X,(float)p.Y,(float)p.Z]);
                    box = box?.Union(new(p,p)) ?? new Bounds(p,p);
                    for (int shift = 0; shift < 32; shift+=8) colors.Add((byte)(color>>shift));
                }
                indices.Add(local);
            }
            foreach (var f in group)
            {
                Vertex(f.A,f.Color);
                Vertex(f.B,f.Color);
                if (!f.Line) Vertex(f.C,f.Color);
            }
            var attrs = new JsonObject { ["POSITION"] = Buffer(positions,"VEC3",3,box),
                ["COLOR_0"] = Buffer(colors,"VEC4",4) };
            primitives.Add(new JsonObject { ["attributes"] = attrs, ["mode"] = group.Key.Line ? 1 : 4,
                ["indices"] = Buffer(indices,"SCALAR",1), ["material"] = materials.Count });
            materials.Add(new JsonObject {
                ["pbrMetallicRoughness"] = new JsonObject { ["metallicFactor"] = 0, ["roughnessFactor"] = .85 },
                ["doubleSided"] = true, ["alphaMode"] = group.Key.Blend ? "BLEND" : "OPAQUE"
            });
            cost += 17L*remap.Count + 4L*indices.Count;
        }
        meshes.Add(new JsonObject { ["primitives"] = primitives });
        var node = new JsonObject { ["name"] = "Overview", ["mesh"] = 0,
            ["extras"] = new JsonObject { ["granularity"] = "proxy" } };
        if (copies > 0)
        {
            instanced = true;
            instanceCount = copies;
            var translations = new List<float>(copies * 3);
            CollectionsMarshal.SetCount(translations, copies * 3);
            Align();
            translationOffset = checked((int)binary.Length);
            node["extensions"] = new JsonObject { [Instancing] = new JsonObject {
                ["attributes"] = new JsonObject { ["TRANSLATION"] = Buffer(translations,"VEC3",3) }
            } };
            cost += 65L*copies*primitives.Count;
        }
        nodes.Add(node);
        return cost;
    }

    // The builder writes one tile synchronously before preparing the next.
    // Patch only this proxy's translation accessor, never a previously saved GLB.
    public void Place(Point[] copies, Point center)
    {
        if (!instanced || copies.Length != instanceCount) throw new InvalidOperationException();
        var output = MemoryMarshal.Cast<byte, float>(
            binary.GetBuffer().AsSpan(translationOffset, instanceCount * 12));
        for (int i = 0; i < copies.Length; i++)
        {
            var p = copies[i] - center;
            output[i*3] = (float)p.X;
            output[i*3+1] = (float)p.Y;
            output[i*3+2] = (float)p.Z;
        }
    }

    private JsonObject Document()
    {
        Align();
        var root = new JsonObject {
            ["asset"] = new JsonObject { ["version"] = "2.0", ["generator"] = "ModelProcessor" },
            ["extras"] = null,
            ["scene"] = 0, ["scenes"] = new JsonArray(new JsonObject { ["nodes"] = JsonSerializer.SerializeToNode(Enumerable.Range(0,nodes.Count)) }),
            ["nodes"] = nodes, ["meshes"] = meshes, ["accessors"] = accessors,
            ["buffers"] = new JsonArray(new JsonObject { ["byteLength"] = binary.Length }),
            ["bufferViews"] = views
        };
        if (materials.Count > 0) root["materials"] = materials;
        if (draco || instanced)
        {
            string extension = draco ? GlbSource.Draco : Instancing;
            root["extensionsUsed"] = new JsonArray(extension);
            root["extensionsRequired"] = new JsonArray(extension);
        }
        return root;
    }

    public long Save(string file, JsonObject meta)
    {
        document ??= Document();
        document["extras"] = meta;
        byte[] json = JsonSerializer.SerializeToUtf8Bytes(document);
        int jsonLength = (json.Length+3) & ~3;
        using var output = File.Create(file);
        using var writer = new BinaryWriter(output);
        writer.Write(0x46546c67);
        writer.Write(2);
        writer.Write(checked(28 + jsonLength + (int)binary.Length));
        writer.Write(jsonLength);
        writer.Write(0x4e4f534a);
        writer.Write(json);
        for (int i = json.Length; i < jsonLength; i++) writer.Write((byte)32);
        writer.Write((int)binary.Length);
        writer.Write(0x004e4942);
        binary.WriteTo(output);
        return output.Length;
    }
}
