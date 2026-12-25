using System.Text.Json;
using GltfExporter.Shared;
using RevitGltfExporter.Core;

internal static class StreamingChecks
{
    private static JsonElement Glb(string path)
    {
        var b = File.ReadAllBytes(path);
        if (BitConverter.ToInt32(b, 8) != b.Length) throw new Exception("length");
        return JsonSerializer.Deserialize<JsonElement>(b.AsSpan(20, BitConverter.ToInt32(b, 12)));
    }

    private static void Assert(bool value, string name)
    {
        if (!value) throw new Exception(name);
    }

    private static RevitElementData Make(int i)
    {
        var e = new RevitElementData
        {
            Name = "link", ElementId = "9007199254740993", InstancePath = "/" + i,
            Matrix = [-1,0,0,0, 0,2,0,0, 0,0,1,0, 1234567.12345 + i,0,0,1],
            Parameters = new() { ["check"] = i }
        };
        var p = new RevitPrimitiveData { MaterialIndex = i == 6 ? 1 : i == 7 ? 2 : 0 };
        p.Positions.AddRange([0,0,0, i==2 ? 2 : 1,0,0, 0,1,0]);
        p.Normals.AddRange([0,0,i==3 ? -1 : 1, 0,0,1, 0,0,1]);
        p.Uvs.AddRange([0,0, i==4 ? .5f : 1,0, 0,1]);
        p.Indices.AddRange(i==5 ? [0,2,1] : [0,1,2]);
        e.Primitives.Add(p);
        return e;
    }

    public static void Run(string processor, string root)
    {
        Directory.CreateDirectory(root);
        RevitMaterialData[] palette =
        [
            new() { Name = "Glass", Alpha = .75f },
            new() { Name = "Glass", Alpha = .85f },
            new() { Name = "Glass", Alpha = .75f }
        ];
        foreach (bool draco in new[] { false, true })
        foreach (bool props in new[] { false, true })
        {
            var target = Path.Combine(root, $"test {draco} {props}.tiles");
            var options = new ExportOptions { EnableDraco = draco, IncludeProperties = props };
            using (var job = new StreamingExport(target, processor))
            {
                var writer = new RevitBatchWriter(job, options, "test");
                for (int i = 0; i < 8; i++) writer.Add(Make(i), palette);
                writer.Flush();
                writer.Add(Make(8), palette);
                writer.Flush();
                var parts = Directory.GetFiles(job.InputDirectory, "*.glb").Order().Select(Glb).ToArray();
                Assert(parts.Length == 2 && !Directory.Exists(target), "staging");
                var doc = parts[0];
                Assert(doc.GetProperty("meshes").GetArrayLength() == 6, "distinct geometry");
                Assert(parts.All(p => p.GetProperty("extras").GetProperty("documentId").GetString() ==
                    doc.GetProperty("extras").GetProperty("documentId").GetString()), "documentId");
                var nodes = doc.GetProperty("nodes");
                Assert(nodes[0].GetProperty("mesh").GetInt32() == nodes[7].GetProperty("mesh").GetInt32(), "palette");
                Assert(nodes[0].GetProperty("matrix")[12].GetDouble() == 1234567.12345, "matrix precision");
                job.Complete(CancellationToken.None);
            }
            var result = JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Path.Combine(target, "build-report.json")));
            Assert(result.GetProperty("features").GetInt32() == 9, "repeated link identity");
            var keys = new HashSet<string>();
            Assert(result.GetProperty("maxGroupSize").GetInt32() == 2, "bounded grouping");
            foreach (var file in Directory.EnumerateFiles(target, "*.glb", SearchOption.AllDirectories))
            {
                var doc = Glb(file);
                if (doc.GetProperty("extras").TryGetProperty("proxy", out _)) continue;
                Assert(doc.TryGetProperty("extensionsRequired", out _) == draco, "compression");
                foreach (var node in doc.GetProperty("nodes").EnumerateArray())
                {
                    var data = node.GetProperty("extras");
                    Assert(data.TryGetProperty("parameters", out _) == props, "property switch");
                    Assert(data.GetProperty("elementId").GetString() == "9007199254740993", "ID");
                    keys.Add(data.GetProperty("featureKey").GetString());
                }
            }
            Assert(keys.Count == 9, "link keys");
            try { using var fail = new StreamingExport(target, processor); throw new Exception("overwrite"); }
            catch (IOException) { Assert(File.Exists(Path.Combine(target, "tileset.json")), "lost old model"); }
        }
        foreach (string mode in new[] { "cancel", "corrupt", "empty" })
        {
            var target = Path.Combine(root, mode);
            try
            {
                using var job = new StreamingExport(target, processor);
                var writer = new RevitBatchWriter(job, new ExportOptions(), "test");
                if (mode != "empty")
                {
                    writer.Add(Make(0), palette);
                    writer.Flush();
                }
                if (mode == "corrupt") File.WriteAllText(Directory.GetFiles(job.InputDirectory).Single(), "broken");
                job.Complete(new CancellationToken(mode == "cancel"));
                throw new Exception("unexpected success");
            }
            catch (OperationCanceledException) when (mode == "cancel") { }
            catch (InvalidOperationException ex) when (mode == "corrupt")
            {
                Assert(ex.Message.Contains("构建失败"), "processor diagnostic encoding");
            }
            catch (InvalidDataException) when (mode == "empty") { }
            Assert(!Directory.Exists(target) && !Directory.EnumerateDirectories(root, "*.export-*").Any(), "rollback");
        }
        Incremental(processor, root, palette);
        StableBoundaries(processor, root, palette);
        Console.WriteLine("Revit Core streaming and incremental checks passed");
    }

    private static void StableBoundaries(string processor, string root, RevitMaterialData[] palette)
    {
        var options = new ExportOptions { LargeModel = true, Incremental = true };
        var baseline = Enumerable.Range(10, 28).ToArray();
        int Write(int[] ids, int limit = 8)
        {
            // All placements use the same 64-bit element ID in different links.
            using var job = new StreamingExport(Path.Combine(root, "stable"), processor, "stable",
                options, Path.Combine(root, "stable-cache"), limit);
            var writer = new RevitBatchWriter(job, options, "test");
            foreach (var i in ids) writer.Add(Make(i), palette);
            writer.Flush();
            var actual = new List<int>();
            foreach (var path in Directory.GetFiles(job.InputDirectory, "*.glb").Order())
            {
                var nodes = Glb(path).GetProperty("nodes");
                Assert(nodes.GetArrayLength() <= limit, "hard limit");
                foreach (var node in nodes.EnumerateArray())
                {
                    var extras = node.GetProperty("extras");
                    var id = extras.GetProperty("parameters").GetProperty("check").GetInt32();
                    Assert(extras.GetProperty("instancePath").GetString() == "/" + id, "path");
                    actual.Add(id);
                }
            }
            Assert(ids.SequenceEqual(actual), "stable batching changed the scene");
            return job.ReusedParts;
        }
        Assert(Write(baseline) == 0 && Write(baseline) == 4, "initial anchors");
        Assert(Write([99, .. baseline]) == 3, "insert first");
        Assert(Write(baseline) == 3, "remove first");
        Assert(Write([.. baseline[..11], 100, .. baseline[11..]]) == 3, "insert middle");
        Assert(Write(baseline) == 3, "remove middle");
        Assert(Write(baseline.Where(x => x != 16).ToArray()) == 2, "deleted boundary");
        Write(baseline.Reverse().ToArray());
        Write([.. Enumerable.Range(101, 15), .. baseline]);
        Assert(Write(baseline, 6) == 0, "changed limit");
    }

    private static void Incremental(string processor, string root, RevitMaterialData[] palette)
    {
        string cache = Path.Combine(root, "local-cache");
        var options = new ExportOptions { LargeModel = true, Incremental = true };
        StreamingExport Open(string name, string source = "project / view")
            => new(Path.Combine(root, name), processor, source, options, cache);

        // Change the position of a material in the palette independently of geometry.
        void Capture(StreamingExport job, int count, int changed = -1)
        {
            var writer = new RevitBatchWriter(job, options, "test");
            for (int i = 0; i < count; i++)
            {
                if (i == 0)
                {
                    var first = Make(6);
                    first.Parameters["revision"] = "user data";
                    writer.Add(first, palette);
                }
                var element = Make(10+i);
                element.Parameters["revision"] = "user data";
                if (i == changed) element.Parameters["check"] = "edited";
                writer.Add(element, palette);
                writer.Flush();
            }
        }

        using (var job = Open("abort"))
        {
            Capture(job, 3);
            try { using var other = Open("busy"); throw new Exception("second cache writer"); }
            catch (IOException) { }
            try { job.Complete(new CancellationToken(true)); throw new Exception("cancel"); }
            catch (OperationCanceledException) { }
        }
        Assert(!Directory.Exists(Path.Combine(root, "abort")), "aborted target");
        using (var job = Open("resumed"))
        {
            Capture(job, 8, 1);
            Assert(job.ResumedParts == 2 && job.ReusedParts == 2, "changed checkpoint must be rebuilt");
            var glbs = Directory.GetFiles(job.InputDirectory, "*.glb").Order().Select(Glb).ToArray();
            Assert(glbs[0].GetProperty("meshes")[1].GetProperty("primitives")[0].GetProperty("material").GetInt32() == 1 &&
                glbs[1].GetProperty("meshes")[0].GetProperty("primitives")[0].GetProperty("material").GetInt32() == 0,
                "material remap");
            job.Complete(CancellationToken.None);
        }
        JsonElement Report(string name, string kind = "export") => JsonSerializer.Deserialize<JsonElement>(
            File.ReadAllText(Path.Combine(root, name, kind + "-report.json")));
        Assert(Report("resumed").GetProperty("previousMeshes").GetInt32() == 6, "persistent templates");
        using (var job = Open("new-version"))
        {
            Capture(job, 8);
            Assert(job.ReusedParts == 7 && job.ResumedParts == 0, "property invalidation");
            job.Complete(CancellationToken.None);
        }
        Assert(Report("new-version", "build").GetProperty("reusedGroups").GetInt32() == 1, "subtree reuse");
        using (var job = Open("same"))
        {
            Capture(job, 8);
            job.Complete(CancellationToken.None);
            Assert(job.ReusedDataset && job.ReusedParts == 8, "unchanged");
        }
        var current = Report("same", "build").GetProperty("Revision").GetString();
        Assert(current != Report("resumed", "build").GetProperty("Revision").GetString(), "revision");
        foreach (var file in Directory.EnumerateFiles(Path.Combine(root, "same"), "*.glb", SearchOption.AllDirectories))
        {
            var data = Glb(file);
            Assert(data.GetProperty("extras").GetProperty("revision").GetString() == current, "stale tile");
            foreach (var node in data.GetProperty("nodes").EnumerateArray())
                if (node.GetProperty("extras").TryGetProperty("parameters", out var values))
                    Assert(values.GetProperty("revision").GetString() == "user data", "modified user property");
        }

        File.WriteAllText(Path.Combine(root, "same", "overview.glb"), "broken previous output");
        string Cached(string file) => Directory.EnumerateFiles(cache, file, SearchOption.AllDirectories).First();
        File.WriteAllText(Cached("00000000.glb"), "bad checkpoint");
        File.WriteAllText(Cached("templates.pack"), "partial");
        File.WriteAllText(Cached("*.zip"), "bad group");
        using (var job = Open("repair"))
        {
            Capture(job, 8);
            Assert(job.ReusedParts == 7, "stale batch validation");
            job.Complete(CancellationToken.None);
            Assert(!job.ReusedDataset && Report("repair","build").GetProperty("rebuiltGroups").GetInt32() == 1, "repair");
        }
        using (var job = Open("shorter"))
        {
            Capture(job, 2);
            job.Complete(CancellationToken.None);
            Assert(Report("shorter","build").GetProperty("features").GetInt32() == 3, "deleted tail");
        }
        using (var job = Open("different", "different view"))
        {
            Capture(job, 2);
            Assert(job.ReusedParts == 0, "source isolation");
        }
        foreach (bool draco in new[] { false, true })
        {
            options.EnableDraco = draco;
            options.IncludeProperties = false;
            string target = "profile-" + draco;
            using var job = Open(target);
            Capture(job, 3);
            Assert(job.ReusedParts == 0, "profile isolation");
            job.Complete(CancellationToken.None);
            Assert(Report(target).GetProperty("crossBatchMeshes").GetInt32() == 2, "cross batch reuse");
            var doc = Glb(Path.Combine(root, target, "overview.glb"));
            Assert(doc.TryGetProperty("extensionsRequired", out _) == draco, "Draco rebinding");
            Assert(doc.GetProperty("meshes").GetArrayLength() == 2, "physical mesh dedup");
            Assert(!doc.GetProperty("nodes")[0].GetProperty("extras").TryGetProperty("parameters", out _), "private");
        }
    }
}
