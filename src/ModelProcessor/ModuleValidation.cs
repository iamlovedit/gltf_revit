using System.Buffers;
using System.Text.Json;

namespace ModelProcessor;

internal sealed partial class DatasetBuilder
{
    private string? modulePrefix;

    private sealed record ModuleGroup(string[] Paths, Placement[] Items);
    private readonly List<ModuleGroup> mixed = [];

    // Hints select candidates only. Compare the full mesh, material, hierarchy and
    // property data before discarding any captured occurrence.
    private static Placement? Candidate(GlbSource source)
    {
        if (!source.Extras.TryGetProperty("moduleCandidate", out var hint) ||
            hint.Text("path") is not { Length: > 1 } path || path[0] != '/' ||
            path.EndsWith('/') || path.Contains("//", StringComparison.Ordinal) ||
            string.IsNullOrEmpty(source.Extras.Text("documentId")) ||
            source.Root.TryGetProperty("extensionsRequired", out var ext) && ext.GetArrayLength() != 0)
            return null;
        var offset = hint.Vector("translation", 3);
        var rotation = hint.TryGetProperty("rotation", out _) ? hint.Vector("rotation", 9) : null;
        if (rotation != null && !Rigid.Valid(rotation)) return null;
        foreach (var f in source.Features)
        {
            var actual = f.Data.Text("instancePath");
            if (f.Granularity != "feature" || f.Id == "0" || string.IsNullOrEmpty(f.Id) ||
                !(actual == path || actual?.StartsWith(path + "/", StringComparison.Ordinal) == true)) return null;
        }
        return new(path, new(offset[0], offset[1], offset[2]), rotation, hint.Text("definition"));
    }

    private string[] MatchModules(string[] files, List<Placement?> hints, out Placement[]? copies)
    {
        copies = null;
        var ordinary = new HashSet<int>();
        var sets = new List<(int[] Files, List<Placement> Items)>();
        var lookup = new Dictionary<(string?, int), List<int>>();
        // A link can be revisited in multiple graphics passes. Preserve order within each path.
        foreach (var group in Enumerable.Range(0, files.Length).GroupBy(i => hints[i]?.Name))
        {
            var ids = group.ToArray();
            var hint = hints[ids[0]];
            if (hint == null || ids.Any(i => !hint.SameTransform(hints[i]!)))
            {
                ordinary.UnionWith(ids);
                continue;
            }
            var key = (hint.Definition, ids.Length);
            if (!lookup.TryGetValue(key, out var choices)) lookup.Add(key, choices = []);
            bool found = false;
            foreach (int choice in choices)
            {
                var exemplar = sets[choice];
                var first = hints[exemplar.Files[0]]!;
                var relative = hint.RelativeTo(first);
                bool match = true;
                for (int j = 0; j < ids.Length; j++)
                {
                    token.ThrowIfCancellationRequested();
                    using var prototype = new GlbSource(files[exemplar.Files[j]], config.Dataset, "");
                    using var other = new GlbSource(files[ids[j]], config.Dataset, "");
                    if (prototype.SameModule(other, first.Name, hint.Name, relative.Offset, relative.Rotation, token))
                        continue;
                    match = false;
                    break;
                }
                if (!match) continue;
                exemplar.Items.Add(relative);
                found = true;
                break;
            }
            if (found) continue;
            // Limit pairwise comparisons for highly variable blocks. Unmatched
            // occurrences retain their original geometry and paths.
            if (choices.Count >= 16) { ordinary.UnionWith(ids); continue; }
            choices.Add(sets.Count);
            sets.Add((ids, [new Placement(hint.Name, default)]));
        }
        foreach (var set in sets)
        {
            if (set.Items.Count < 2) { ordinary.UnionWith(set.Files); continue; }
            mixed.Add(new(set.Files.Select(i => files[i]).ToArray(), set.Items.ToArray()));
        }
        if (mixed.Count == 1 && ordinary.Count == 0)
        {
            var only = mixed[0];
            mixed.Clear();
            copies = only.Items;
            modulePrefix = copies[0].Name;
            return only.Paths;
        }
        return ordinary.Count == files.Length ? files : ordinary.Order().Select(i => files[i]).ToArray();
    }
}

internal sealed partial class GlbSource
{
    private static bool SameExcept(JsonElement a, JsonElement b, string first, string second)
    {
        if (a.GetPropertyCount() != b.GetPropertyCount()) return false;
        foreach (var field in a.EnumerateObject())
        {
            if (!b.TryGetProperty(field.Name, out var value)) return false;
            if (field.Name != first && field.Name != second && !JsonElement.DeepEquals(field.Value, value))
                return false;
        }
        return true;
    }

    public bool SameModule(GlbSource other, string prefix, string placed, Point offset, double[]? rotation, CancellationToken token)
    {
        // This compares the scene graph, material slots, topology, attributes, units
        // and document identity. Only flat placed meshes may change rigid transform.
        if (!SameExcept(Root, other.Root, "nodes", "extras") ||
            !SameExcept(Extras, other.Extras, "part", "moduleCandidate") ||
            this["nodes"].Length != other["nodes"].Length) return false;
        for (int i = 0; i < this["nodes"].Length; i++)
        {
            var a = this["nodes"][i];
            var b = other["nodes"][i];
            if (!a.TryGetProperty("mesh", out _))
            {
                if (a.TryGetProperty("matrix", out _) || a.TryGetProperty("translation", out _) || a.TryGetProperty("rotation", out _) ||
                    a.TryGetProperty("scale", out _) || !JsonElement.DeepEquals(a, b)) return false;
                continue;
            }
            if (!SameExcept(a, b, "matrix", "extras") || a.TryGetProperty("children", out _) ||
                !a.TryGetProperty("extras", out var left) || !b.TryGetProperty("extras", out var right) ||
                !SameExcept(left, right, "instancePath", "instancePath") ||
                left.Text("instancePath") is not string p || (p != prefix && !p.StartsWith(prefix + "/", StringComparison.Ordinal)) ||
                right.Text("instancePath") != placed + p[prefix.Length..] ||
                !a.TryGetProperty("matrix", out _) || !b.TryGetProperty("matrix", out _)) return false;
            var x = a.Vector("matrix", 16);
            var y = b.Vector("matrix", 16);
            for (int col = 0; col < 16; col += 4)
            {
                if (x[col+3] != (col == 12 ? 1 : 0) || y[col+3] != x[col+3]) return false;
                var expected = Rigid.Apply(rotation, new Point(x[col], x[col+1], x[col+2]));
                if (col == 12) expected += offset;
                double tolerance = col == 12 ? 1e-9 : rotation == null ? 0 : 1e-12;
                for (int k = 0; k < 3; k++)
                    if (Math.Abs(expected[k] - y[col+k]) > tolerance) return false;
            }
        }

        if (file.Length - binaryOffset != other.file.Length - other.binaryOffset) return false;
        file.Position = binaryOffset;
        other.file.Position = other.binaryOffset;
        byte[] l = ArrayPool<byte>.Shared.Rent(65536), r = ArrayPool<byte>.Shared.Rent(65536);
        try
        {
            while (file.Position < file.Length)
            {
                token.ThrowIfCancellationRequested();
                int size = (int)Math.Min(65536, file.Length - file.Position);
                file.ReadExactly(l, 0, size);
                other.file.ReadExactly(r, 0, size);
                if (!l.AsSpan(0, size).SequenceEqual(r.AsSpan(0, size))) return false;
            }
            return true;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(l);
            ArrayPool<byte>.Shared.Return(r);
        }
    }
}
