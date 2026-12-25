using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ModelProcessor;

internal sealed record Config(string Dataset, string Revision, string Directory, int TileSize, long TileBytes, string? Cache);

internal sealed partial class DatasetBuilder(Config config, CancellationToken token)
{
    private sealed record Tile(string Id, Bounds Box, double Error, JsonObject Json, Overview Parts,
        HashSet<string>? Layers, Point[]? Copies = null, double[]? Rotation = null);
    private readonly SearchIndex index = new(Path.Combine(config.Directory, "index"), config.Dataset, config.Revision, token);
    private readonly Dictionary<string, int[]?> layers = [];
    private readonly Dictionary<string, long> warnings = [];
    private readonly Dictionary<string, (string Document, long Bytes)> batches = [];
    private int maxGroupSize;
    private long decodedSlices, sharedSlices;
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private long features, triangles, lines, templates, glbBytes, leafCount, proxyCount;
    private const int PageDepth = 5;
    private readonly OverviewDecoder decoder = new();

    private string Output(string uri)
    {
        recordedFiles?.Add(uri);
        var file = Path.Combine(config.Directory, uri);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        return file;
    }

    private void Write(string uri, object value) =>
        File.WriteAllBytes(Output(uri), JsonSerializer.SerializeToUtf8Bytes(value));

    private void Warn(string message, long n = 1)
    {
        if (n > 0) warnings[message] = warnings.GetValueOrDefault(message) + n;
    }

    public void Build(string[] paths, string basePath, string? placements)
    {
        using var lifetime = decoder;
        Directory.CreateDirectory(Path.Combine(config.Directory, "index"));
        int capturedSources = paths.Length;
        var copies = placements == null ? null : ReadPlacements(placements);
        if (paths.Length > 1) OrderByLocation(ref paths, basePath, ref copies);
        var root = mixed.Count == 0 ? Sources(paths, basePath, 0, paths.Length, copies == null ? "r" : "m")
            : BuildMixed(paths, basePath);
        int indexPages = index.Finish();
        features = index.FeatureCount;
        if (copies != null) root = Assemble(root, copies);
        var metadata = new {
            datasetId = config.Dataset, revision = config.Revision, indexVersion = 2,
            indexUri = "index/root.json", featureCount = features, overview = "surface-v1",
            placementsUri = placementCount == 0 ? null : "index/placements.json", mixedModules = mixed.Count > 0,
            layers = layers.Select(x => new { name = x.Key, color = x.Value })
        };
        Write("tileset.json", new { asset = new { version = "1.1" }, geometricError = root.Error,
            root = root.Json, extras = metadata });
        var report = new {
            config.Dataset, config.Revision, config.TileSize, config.TileBytes,
            sources = paths.Length + mixed.Sum(g => g.Paths.Length), capturedSources,
            automaticModule = modulePrefix != null || mixed.Count > 0,
            moduleTemplates = mixed.Count > 0 ? mixed.Count : copies == null ? 0 : 1,
            maxGroupSize, features, templates, triangles, lines, leafCount, proxyCount, glbBytes,
            placements = placementCount, indexPages, warnings, reusedGroups, rebuiltGroups, sharedMeshes,
            reusedProxies, decodedSlices, sharedSlices, reusedSourceBounds,
            elapsedMs = clock.ElapsedMilliseconds,
            peakWorkingSet = Process.GetCurrentProcess().PeakWorkingSet64
        };
        Write("build-report.json", report);
        Console.WriteLine(JsonSerializer.Serialize(report));
    }

    // Cluster source centroids before building each independent subtree.
    private void OrderByLocation(ref string[] inputs, string basePath, ref Placement[]? copies)
    {
        var paths = inputs;
        var candidates = new List<Placement?>();
        var centers = new Dictionary<string,Point>();
        foreach (var path in paths)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                if (TryCadCenter(path, centers.Count, out var position, out var stamp))
                {
                    if (copies == null && candidates.Count == centers.Count) candidates.Add(null);
                    centers.Add(path,position);
                    continue;
                }
                using var source = new GlbSource(path,config.Dataset,Path.GetRelativePath(basePath,path));
                if (copies == null && source.Part == candidates.Count)
                    candidates.Add(Candidate(source));
                if (source.Part >= 0 && source.Extras.Text("source") == "Revit" &&
                    source.Extras.Text("documentId") is string document && document.Length > 0)
                    batches.Add(path, (document, new FileInfo(path).Length));
                centers.Add(path,source.Features.Select(f=>f.Box).Aggregate((a,b)=>a.Union(b)).Center);
                if (stamp != null && source.Part == centers.Count-1 && source.Extras.Text("source") == "AutoCAD" &&
                    !source.Extras.TryGetProperty("moduleCandidate", out _))
                    SaveCadCenter(path,stamp,centers[path]);
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                throw new InvalidDataException($"{Path.GetRelativePath(basePath,path)} · {e.Message}",e);
            }
        }
        if (candidates.Count == paths.Length)
        {
            inputs = paths = MatchModules(paths, candidates, out copies);
            foreach (var group in mixed) Partition(group.Paths,0,group.Paths.Length);
        }
        void Partition(string[] files, int first, int count)
        {
            if (count < 3) return;
            var center = centers[files[first]];
            var span = new Bounds(center,center);
            for (int i = first+1; i < first+count; i++)
            {
                center = centers[files[i]];
                span = span.Union(new(center,center));
            }
            int axis = span.Axis;
            Array.Sort(files,first,count,Comparer<string>.Create((a,b)=>{
                int delta = centers[a][axis].CompareTo(centers[b][axis]);
                return delta != 0 ? delta : string.CompareOrdinal(a,b);
            }));
            Partition(files,first,count/2);
            Partition(files,first+count/2,count-count/2);
        }
        Partition(paths,0,paths.Length);
    }

    // Adjacent Revit batches often overlap spatially. Keep CAD ranges separate.
    private bool CanGroup(string[] paths, int start, int count)
    {
        if (count > 4) return false;
        long total = 0;
        string? document = null;
        for (int i = start; i < start + count; i++)
        {
            if (!batches.TryGetValue(paths[i], out var batch)) return false;
            document ??= batch.Document;
            total += batch.Bytes;
            if (document != batch.Document || total > 4 * 1024 * 1024) return false;
        }
        return true;
    }

    private Tile Sources(string[] paths, string basePath, int start, int count, string id)
    {
        token.ThrowIfCancellationRequested();
        if (count > 1 && !CanGroup(paths, start, count))
        {
            int split = count / 2;
            return Parent(id, Sources(paths, basePath, start, split, id + "0"),
                Sources(paths, basePath, start+split, count-split, id + "1"));
        }
        maxGroupSize = Math.Max(maxGroupSize, count);
        if (config.Cache != null)
            return CachedGroup(paths, basePath, start, count, id);
        rebuiltGroups++;
        return BuildGroup(paths, basePath, start, count, id);
    }

    private Tile BuildGroup(string[] paths, string basePath, int start, int count, string id)
    {
        var group = new List<GlbSource>(count);
        var featuresInGroup = new List<Feature>();
        string relative = "";
        try
        {
            for (int p = start; p < start + count; p++)
            {
                token.ThrowIfCancellationRequested();
                relative = Path.GetRelativePath(basePath, paths[p]).Replace('\\','/');
                var source = new GlbSource(paths[p], config.Dataset, relative, modulePrefix, mixed.Count > 0);
                group.Add(source);
                featuresInGroup.AddRange(Prepare(source));
            }
            var items = featuresInGroup.ToArray();
            return Split(items, 0, items.Length, id);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            throw new InvalidDataException($"{relative} · {e.Message}", e);
        }
        finally
        {
            foreach (var source in group) source.Dispose();
        }
    }

    private Feature[] Prepare(GlbSource source)
    {
        templates += source.Templates;
        foreach (var layer in source.Layers)
        {
            layers.TryAdd(layer.Key, layer.Value);
            recordedLayers?.TryAdd(layer.Key, layer.Value);
        }
        var items = source.Features.ToArray();
        // Preserve separate picks for legacy GLBs without paths.
        var repeated = items.GroupBy(f => f.Key).Where(g => g.Count() > 1 &&
            !g.All(f => f.Data.ValueKind == JsonValueKind.Object && f.Data.TryGetProperty("fragment", out _)))
            .Select(g => g.Key).ToHashSet();
        for (int i = 0; i < items.Length; i++)
            if (repeated.Contains(items[i].Key))
            {
                Warn("来源标识重复且缺少实例路径，使用节点区分");
                items[i] = items[i] with { Key = items[i].Key + "#" + items[i].Node, Granularity = "node" };
            }
        var slices = items.SelectMany(f => source.Slices(f,config.TileBytes,token)).ToArray();
        Warn("缺少精确构件标识，按节点或图层处理", source.Fallbacks);
        Warn("单个构件拆分为多片", slices.Length - slices.DistinctBy(f => f.Key).Count());
        return slices;
    }

    private Tile Split(Feature[] items, int first, int count, string id)
    {
        token.ThrowIfCancellationRequested();
        var bounds = items[first].Box;
        long bytes = 0;
        for (int k = first; k < first + count; k++)
        {
            bounds = bounds.Union(items[k].Box);
            bytes += items[k].Info.DecodedBytes;
        }
        if (count > 1 && (count > config.TileSize || bytes > config.TileBytes))
        {
            int axis = bounds.Axis;
            Array.Sort(items, first, count, Comparer<Feature>.Create((a,b) => {
                int order = a.Box.Center[axis].CompareTo(b.Box.Center[axis]);
                if (order == 0) order = a.Source.Part.CompareTo(b.Source.Part);
                return order == 0 ? a.Node.CompareTo(b.Node) : order;
            }));
            int left = count / 2;
            return Parent(id, Split(items, first, left, id+"0"),
                Split(items, first+left, count-left, id+"1"));
        }
        if (bytes > config.TileBytes) Warn("单个构件解码后超过目标块大小");
        bool combine = false;
        if (maxGroupSize > 1)
            for (int k = first+1; k < first+count && !combine; k++)
                combine = items[k].Source != items[first].Source;
        var writer = new TileWriter(combine);
        var parts = new Overview();
        HashSet<string>? localLayers = [];
        for (int k = first; k < first+count; k++)
        {
            var f = items[k];
            var source = f.Source;
            // Decode a fragment once, and keep it alive only for these two consumers.
            var slice = f.Slice == null ? null : source.ReadSlice(f.Slice);
            if (slice != null) decodedSlices++;
            writer.Add(source, f, bounds.Center, f.Key, slice);
            index.Add(f, f.Key, id, k-first, source["nodes"][f.Node].Text("name"));
            if (f.Layer != null) localLayers?.Add(f.Layer);
            else localLayers = null;
            triangles += f.Info.Triangles;
            lines += f.Info.Lines;
            if (id != "r")
            {
                source.AddToOverview(f, parts, decoder, slice);
                if (slice != null) sharedSlices++;
            }
        }
        var meta = JsonNode.Parse(items[first].Source.Extras.GetRawText())!.AsObject();
        meta.Remove("part");
        meta.Remove("moduleCandidate");
        sharedMeshes += writer.SharedMeshes;
        leafCount++;
        return Emit(id, bounds, 0, writer, meta, bytes, parts.Reduce(bounds,Budget(id)), null, localLayers);
    }

    private Tile Parent(string id, Tile a, Tile b)
    {
        token.ThrowIfCancellationRequested();
        var bounds = a.Box.Union(b.Box);
        TileWriter writer;
        Overview parts;
        Point[]? copies = null;
        long cost;
        if (a.Copies != null && b.Copies != null)
        {
            copies = [..a.Copies, ..b.Copies];
            parts = PlacementOverview(copies.Length);
            // Equal counts use the same immutable module LOD and buffers.
            if (!proxyTemplates.TryGetValue(copies.Length, out var prepared))
            {
                writer = new TileWriter();
                cost = writer.AddProxy(parts, module!.Box.Center, copies.Length);
                proxyTemplates.Add(copies.Length, (writer, cost));
            }
            else
            {
                (writer, cost) = prepared;
                reusedProxies++;
            }
            writer.Place(copies, bounds.Center);
        }
        else
        {
            var full = new Overview();
            full.Append(a.Parts);
            full.Append(b.Parts);
            parts = full.Reduce(bounds,Budget(id));
            writer = new TileWriter();
            cost = writer.AddProxy(parts, bounds.Center, 0);
        }
        var error = Math.Max(Math.Max(a.Error,b.Error),Math.Max(parts.Deviation,bounds.Size.Length*.035));
        var children = new JsonArray(Child(a, bounds.Center), Child(b, bounds.Center));
        proxyCount++;
        var summary = a.Layers != null && b.Layers != null ? a.Layers.Union(b.Layers).ToHashSet() : null;
        var meta = new JsonObject { ["proxy"] = true, ["surface"] = true, ["deviation"] = parts.Deviation };
        return Emit(id, bounds, Math.Max(1e-5,error), writer, meta, cost, parts, children, summary)
            with { Copies = copies };
    }

    private static int Budget(string id) => id.Length switch { 1 => 16000, <= 4 => 8000, <= 7 => 4096, _ => 2048 };

    private static JsonArray Translation(Point d) =>
        new(1,0,0,0, 0,1,0,0, 0,0,1,0, d.X,d.Y,d.Z,1);

    private JsonObject Child(Tile child, Point origin)
    {
        var json = child.Json;
        if ((child.Id.Length-1) % PageDepth == 0 && child.Error > 0 && json["children"] != null)
        {
            string uri = $"tree-{child.Id}.json";
            Write(uri, new { asset = new { version = "1.1" }, geometricError = child.Error, root = json,
                extras = new { datasetId = config.Dataset, revision = config.Revision } });
            json = new JsonObject {
                ["boundingVolume"] = json["boundingVolume"]!.DeepClone(),
                ["geometricError"] = child.Error, ["refine"] = "REPLACE",
                ["content"] = new JsonObject { ["uri"] = uri },
                ["extras"] = new JsonObject { ["tileId"] = child.Id, ["layers"] = JsonSerializer.SerializeToNode(child.Layers) }
            };
        }
        json["transform"] = TileTransform(child.Box.Center-origin, child.Rotation);
        return json;
    }

    private Tile Emit(string id, Bounds bounds, double error, TileWriter writer, JsonObject meta, long bytes,
        Overview parts, JsonArray? children, HashSet<string>? localLayers)
    {
        string uri = id == "r" ? "overview.glb" : $"tiles/{id[..Math.Max(1, id.Length-9)]}/{id}.glb";
        var center = bounds.Center;
        var local = new Bounds(bounds.Min-center, bounds.Max-center);
        meta["datasetId"] = config.Dataset;
        meta["revision"] = config.Revision;
        meta["tileId"] = id;
        var size = writer.Save(Output(uri), meta);
        if (size > 5_000_000) Warn("块传输超过 5 MB，请检查源属性或降低块大小");
        if (size > 32_000_000) throw new InvalidDataException($"块 {id} 超过传输上限，请减少属性或重新分块");
        if (localLayers?.Count > 32) localLayers = null;
        glbBytes += size;
        var json = new JsonObject {
            ["boundingVolume"] = new JsonObject { ["box"] = JsonSerializer.SerializeToNode(local.TileBox) },
            ["geometricError"] = error, ["refine"] = "REPLACE",
            ["content"] = new JsonObject { ["uri"] = uri },
            ["extras"] = new JsonObject {
                ["tileId"] = id, ["proxy"] = children != null, ["transferBytes"] = size,
                ["decodedBytes"] = bytes, ["mapping"] = "node.extras",
            }
        };
        if (localLayers is { Count: > 0 }) json["extras"]!["layers"] = JsonSerializer.SerializeToNode(localLayers);
        if (id == "r") json["transform"] = Translation(center.ZUp);
        if (children != null) json["children"] = children;
        return new(id,bounds,error,json,parts,localLayers);
    }
}
