using System.Diagnostics;
using System.Text.Json;
using GltfExporter.Shared;
using RevitGltfExporter.Core;

// Exercise the actual Release core without loading Autodesk APIs. Five seed shapes
// from generate-tile-fixture.mjs are replayed as fresh per-element polymesh lists.
internal static class RevitExportTest
{
    private static readonly RevitMaterialData[] Palette = new RevitMaterialData[5];
    private static readonly RevitPrimitiveData[] Shapes = new RevitPrimitiveData[5];
    private static readonly string[] Categories = new string[5];
    private static readonly double[][] Offsets = new double[5][];
    private static readonly ExportOptions Options = new ExportOptions();
    private static readonly Stopwatch Timer = new Stopwatch();

    private static void ReadSeed(string path)
    {
        var bytes = File.ReadAllBytes(path);
        var size = BitConverter.ToInt32(bytes, 12);
        using var json = JsonDocument.Parse(bytes.AsMemory(20, size));
        var glb = json.RootElement;
        T[] Read<T>(JsonElement index, int width)
        {
            var accessor = glb.GetProperty("accessors")[index.GetInt32()];
            var view = glb.GetProperty("bufferViews")[accessor.GetProperty("bufferView").GetInt32()];
            var array = new T[accessor.GetProperty("count").GetInt32() * width];
            Buffer.BlockCopy(bytes, 28 + size + view.GetProperty("byteOffset").GetInt32(), array, 0, array.Length * 4);
            return array;
        }
        for (int i = 0; i < 5; i++)
        {
            var node = glb.GetProperty("nodes")[i];
            Offsets[i] = node.GetProperty("translation").Deserialize<double[]>();
            Categories[i] = node.GetProperty("extras").GetProperty("category").GetString();
            var p = glb.GetProperty("meshes")[i].GetProperty("primitives")[0];
            var shape = Shapes[i] = new RevitPrimitiveData();
            var a = p.GetProperty("attributes");
            shape.Positions.AddRange(Read<float>(a.GetProperty("POSITION"), 3));
            shape.Normals.AddRange(Read<float>(a.GetProperty("NORMAL"), 3));
            shape.Indices.AddRange(Read<int>(p.GetProperty("indices"), 1));
            var rgb = glb.GetProperty("materials")[i].GetProperty("pbrMetallicRoughness")
                .GetProperty("baseColorFactor").Deserialize<float[]>();
            Palette[i] = new RevitMaterialData { Name = "M" + i, Red = rgb[0], Green = rgb[1], Blue = rgb[2], Roughness = .72f };
        }
    }

    private static RevitElementData Element(int i, bool varied, bool local, out double[] offset)
    {
        int kind = i % 5, cell = i / 5;
        var o = Offsets[kind];
        offset = [o[0] + 4*(cell%25), o[1] + 3.6*(cell/500), o[2] + 4*((cell/25)%20)];
        var element = new RevitElementData
        {
            Name = Categories[kind] + "-" + i, ElementId = (9007199254740993L+i).ToString(),
            Category = Categories[kind], Parameters = new() { ["Sequence"] = i, ["Zone"] = 0 }
        };
        var p = new RevitPrimitiveData { MaterialIndex = kind };
        var shape = Shapes[kind];
        for (int j = 0; j < shape.Positions.Count; j++)
        {
            double v = shape.Positions[j];
            if (varied && j%3 == 1) v *= 1 + i * .00001;
            p.Positions.Add((float)(local ? v : v + offset[j%3]));
        }
        p.Normals.AddRange(shape.Normals);
        p.Indices.AddRange(shape.Indices);
        element.Primitives.Add(p);
        return element;
    }

    static void Record(string mode, int count, bool varied, int parts, long bytes)
    {
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            mode, count, varied, parts, bytes, captureMs = Timer.ElapsedMilliseconds,
            peakBytes = Process.GetCurrentProcess().PeakWorkingSet64
        }));
    }

    static void Single(string dest, int count, bool varied)
    {
        var all = new List<RevitElementData>();
        for (int i = 0; i < count; i++) all.Add(Element(i, varied, false, out _));
        new RevitExportWriter().Write(all, Palette, Options, "synthetic", dest);
        Record("single", count, varied, 1, new FileInfo(dest).Length);
        GC.KeepAlive(all);
    }

    static void Stream(string dest, int count, bool varied, string processor, string action)
    {
        using var export = new StreamingExport(dest, processor);
        var writer = new RevitBatchWriter(export, Options, "synthetic");
        for (int i = 0; i < count; i++)
        {
            var e = Element(i, varied, true, out var t);
            e.Matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, t[0],t[1],t[2],1];
            writer.Add(e, Palette);
        }
        writer.Flush();
        Record("stream", count, varied, export.Parts, export.Bytes);
        if (action != "capture") export.Complete(CancellationToken.None, action == "build" ? null : action);
    }

    // Run this same harness against both Release DLL pairs. No manual cuts or
    // synthetic cache hits. Verify every staged node before disposing each job.
    static void Edits(string dest, int count, string processor)
    {
        Options.Incremental = Options.LargeModel = true;
        Directory.CreateDirectory(dest);
        foreach (var action in new[] { "cold", "repeat", "prepend", "remove", "middle" })
        {
            int at = action == "prepend" ? 0 : action == "middle" ? count / 2 : -1;
            int total = count + (at < 0 ? 0 : 1);
            int Id(int index) => at < 0 || index < at ? index : index == at ? count : index - 1;
            Timer.Restart();
            using var job = new StreamingExport(Path.Combine(dest, action), processor,
                "benchmark", Options, Path.Combine(dest, "cache"));
            var writer = new RevitBatchWriter(job, Options, "synthetic");
            for (int i = 0; i < total; i++)
            {
                var e = Element(Id(i), false, true, out var t);
                e.Matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, t[0],t[1],t[2],1];
                writer.Add(e, Palette);
            }
            writer.Flush();
            Timer.Stop();
            int checkedNodes = 0;
            foreach (var file in Directory.GetFiles(job.InputDirectory, "*.glb").Order())
            {
                var data = File.ReadAllBytes(file);
                using var glb = JsonDocument.Parse(data.AsMemory(20, BitConverter.ToInt32(data, 12)));
                var nodes = glb.RootElement.GetProperty("nodes");
                if (nodes.GetArrayLength() > StreamingExport.BatchLimit) throw new Exception("Batch overflow");
                foreach (var node in nodes.EnumerateArray())
                {
                    var extras = node.GetProperty("extras");
                    int id = Id(checkedNodes++);
                    if (extras.GetProperty("elementId").GetString() != (9007199254740993L + id).ToString() ||
                        extras.GetProperty("parameters").GetProperty("Sequence").GetInt32() != id)
                        throw new Exception("Stale or out-of-order element");
                }
            }
            if (checkedNodes != total) throw new Exception("Missing nodes");
            Console.WriteLine(JsonSerializer.Serialize(new { action, checkedNodes, job.Parts, job.ReusedParts,
                job.Bytes, captureMs = Timer.ElapsedMilliseconds, peakBytes = Process.GetCurrentProcess().PeakWorkingSet64 }));
        }
    }

    static void Main(string[] args)
    {
        if (args[0] == "check") { StreamingChecks.Run(args[1], args[2]); return; }
        ReadSeed(args[0]);
        var count = int.Parse(args[2]);
        bool varied = args[3] == "varied";
        if (Directory.Exists(args[4]) || File.Exists(args[4])) throw new IOException("Choose a new output");
        Timer.Start();
        if (args[1] == "edits") Edits(args[4], count, args[5]);
        else if (args[1] == "single") Single(args[4], count, varied);
        else Stream(args[4], count, varied, args[5], args[6]);
    }
}
