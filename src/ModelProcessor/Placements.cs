using System.Text.Json;
using System.Text.Json.Nodes;

namespace ModelProcessor;

internal sealed partial class DatasetBuilder
{
    private sealed record Placement(string Name, Point Offset, double[]? Rotation = null, string? Definition = null)
    {
        public bool SameTransform(Placement p) => Offset == p.Offset && Definition == p.Definition &&
            Rotation.AsSpan().SequenceEqual(p.Rotation);

        public Placement RelativeTo(Placement basis)
        {
            var relative = Rigid.Relative(basis.Rotation, Rotation);
            return new(Name, Offset - Rigid.Apply(relative, basis.Offset), relative);
        }

        public Bounds Transform(Bounds box)
        {
            if (Rotation is not { } r) return new(box.Min + Offset, box.Max + Offset);
            return box.Transform([r[0],r[1],r[2],0, r[3],r[4],r[5],0, r[6],r[7],r[8],0, ..Offset.Array,1]);
        }
    }

    // Convert the Y-up rotation to C * R * inverse(C) in the tile's Z-up frame.
    private static JsonArray TileTransform(Point offset, double[]? r)
    {
        var d = offset.ZUp;
        if (r == null) return Translation(d);
        return new(r[0],-r[2],r[1],0, -r[6],r[8],-r[7],0, r[3],-r[5],r[4],0, d.X,d.Y,d.Z,1);
    }
    private int placementCount;
    private Tile? module;
    private readonly Dictionary<int,Overview> levels = [];
    private readonly Dictionary<int,(TileWriter Writer, long Cost)> proxyTemplates = [];
    private int reusedProxies;

    private Overview PlacementOverview(int count)
    {
        // Quantize the per-copy budget so adjacent branches share a simplification.
        int budget = 4096;
        while (budget > 64 && (long)budget*count > 64000) budget /= 2;
        if (!levels.TryGetValue(budget,out var mesh))
            levels.Add(budget,mesh = module!.Parts.Reduce(module.Box,budget));
        return mesh;
    }

    private static Placement[] ReadPlacements(string path)
    {
        using var json = JsonDocument.Parse(File.ReadAllBytes(path));
        return json.RootElement.EnumerateArray().Select(row =>
        {
            string? id = row.Text("id");
            if (string.IsNullOrWhiteSpace(id)) throw new InvalidDataException("放置标识不能为空");
            var t = row.Vector("translation", 3);
            var rotation = row.TryGetProperty("rotation", out _) ? row.Vector("rotation", 9) : null;
            if (rotation != null && !Rigid.Valid(rotation)) throw new InvalidDataException("放置旋转必须为正交旋转矩阵");
            return new Placement(id, new(t[0], t[1], t[2]), rotation);
        }).ToArray();
    }

    // Reference the same external tileset at multiple positions. The template stores local
    // feature keys. A placement ID and a tile path disambiguate occurrences at runtime.
    private Tile Assemble(Tile module, Placement[] items)
    {
        placementCount = items.Length;
        this.module = module;
        bool instance = items.Length <= 20000 && items.All(p => p.Rotation == null) && !module.Parts.Faces.Any(f=>f.Line);
        if (items.Length == 0 || items.DistinctBy(p => p.Name).Count() != items.Length)
            throw new InvalidDataException("放置列表为空或标识重复");

        checked { features *= items.Length; triangles *= items.Length; lines *= items.Length; }
        var version = new { datasetId = config.Dataset, revision = config.Revision };
        Write("module.json", new { asset = new { version = "1.1" }, geometricError = module.Error,
            root = module.Json, extras = version });
        var paths = new Dictionary<string, string>();
        Tile Place(int first, int count, string id)
        {
            token.ThrowIfCancellationRequested();
            if (count == 1)
            {
                var p = items[first];
                paths.Add(p.Name, id);
                return Reference(module, p, id, "module.json", instance);
            }
            var section = new Bounds(items[first].Offset, items[first].Offset);
            for (int k = first+1; k < first+count; k++)
                section = section.Union(new(items[k].Offset, items[k].Offset));
            int axis = section.Axis;
            Array.Sort(items, first, count, Comparer<Placement>.Create((a,b) => {
                int order = a.Offset[axis].CompareTo(b.Offset[axis]);
                return order != 0 ? order : string.CompareOrdinal(a.Name,b.Name);
            }));
            int left = count/2;
            return Parent(id, Place(first, left, id+"0"), Place(first+left, count-left, id+"1"));
        }
        var result = Place(0, items.Length, "r");
        WritePlacements([(null, items)], paths);
        return result;
    }

    private Tile Reference(Tile prototype, Placement p, string id, string uri, bool instance)
    {
        var box = p.Transform(prototype.Box);
        var reference = new JsonObject {
            ["boundingVolume"] = prototype.Json["boundingVolume"]!.DeepClone(),
            ["geometricError"] = prototype.Error, ["refine"] = "REPLACE",
            ["content"] = new JsonObject { ["uri"] = uri },
            ["extras"] = new JsonObject { ["tileId"] = id, ["placement"] = p.Name, ["moduleRoot"] = prototype.Id }
        };
        if (id == "r") reference["transform"] = TileTransform(box.Center, p.Rotation);
        if (instance) return new(id,box,prototype.Error,reference,prototype.Parts,prototype.Layers,[box.Center]);
        var placed = new Overview();
        placed.Append(prototype.Parts,p.Offset,p.Rotation);
        return new(id,box,prototype.Error,reference,placed,prototype.Layers,Rotation:p.Rotation);
    }

    // Independent templates have disjoint tile namespaces and share one paged search tree.
    // Ordinary geometry keeps its original IDs, hierarchy and unplaced search results.
    private Tile BuildMixed(string[] ordinary, string basePath)
    {
        var catalog = new List<(string? Key, Placement[] Items)>();
        var paths = new Dictionary<string,string>();
        var instances = new List<(Tile Template, Placement Item, Point Center)>();
        for (int i = 0; i < mixed.Count; i++)
        {
            var group = mixed[i];
            string key = $"m{i}_";
            modulePrefix = group.Items[0].Name;
            index.Multiplicity.Add(key, group.Items.Length);
            long t = triangles, l = lines;
            var prototype = Sources(group.Paths, basePath, 0, group.Paths.Length, key);
            checked
            {
                triangles = t + (triangles-t)*group.Items.Length;
                lines = l + (lines-l)*group.Items.Length;
            }
            Write(key+".json", new { asset = new { version = "1.1" }, geometricError = prototype.Error,
                root = prototype.Json, extras = new { datasetId = config.Dataset, revision = config.Revision } });
            foreach (var p in group.Items) instances.Add((prototype,p,p.Transform(prototype.Box).Center));
            catalog.Add((key,group.Items));
        }
        modulePrefix = null;
        placementCount = instances.Count;
        var items = instances.ToArray();
        Tile Build(int first, int count, string id)
        {
            token.ThrowIfCancellationRequested();
            if (count == 1)
            {
                var (prototype,p,_) = items[first];
                paths.Add(p.Name,id);
                return Reference(prototype,p,id,prototype.Id+".json",false);
            }
            var box = new Bounds(items[first].Center,items[first].Center);
            for (int j = first+1; j < first+count; j++) box = box.Union(new(items[j].Center,items[j].Center));
            int axis = box.Axis;
            Array.Sort(items,first,count,Comparer<(Tile Template, Placement Item, Point Center)>.Create((a,b) => {
                int order = a.Center[axis].CompareTo(b.Center[axis]);
                return order != 0 ? order : string.CompareOrdinal(a.Item.Name,b.Item.Name);
            }));
            int half = count/2;
            return Parent(id,Build(first,half,id+"0"),Build(first+half,count-half,id+"1"));
        }
        var result = ordinary.Length == 0 ? Build(0,items.Length,"r") :
            Parent("r",Sources(ordinary,basePath,0,ordinary.Length,"r0"),Build(0,items.Length,"r1"));
        WritePlacements(catalog,paths);
        return result;
    }

    private void WritePlacements(List<(string? Key, Placement[] Items)> catalog, Dictionary<string,string> paths)
    {
        var pages = new List<object>();
        foreach (var (key, items) in catalog)
        foreach (var group in items.OrderBy(p => p.Name, StringComparer.Ordinal).Chunk(128))
        {
            string uri = $"placements/{pages.Count}.json";
            pages.Add(new { min = group[0].Name, max = group[^1].Name, uri, module = key });
            Write("index/" + uri, new { datasetId = config.Dataset, revision = config.Revision, module = key,
                rows = group.Select(p => new { id = p.Name, translation = p.Offset.Array,
                    rotation = p.Rotation, tile = paths[p.Name] }) });
        }
        Write("index/placements.json", new { datasetId = config.Dataset, revision = config.Revision, pages });
    }
}
