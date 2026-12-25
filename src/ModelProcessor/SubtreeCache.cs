using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ModelProcessor;

// A checkpoint covers exactly one bounded group of adjacent inputs. Parent proxies
// above this group and the global search tree are always rebuilt on a changed export.
internal sealed partial class DatasetBuilder
{
    private List<string>? recordedFiles;
    private Dictionary<string, int[]?>? recordedLayers;
    private long reusedGroups, rebuiltGroups, sharedMeshes;
    private long reusedSourceBounds;
    private readonly Dictionary<string,string> inputDigests = [];

    // Plain CAD batches never join a Revit group. For an identical source, the
    // partition prepass only needs its verified centre. Never cache module decisions.
    private bool TryCadCenter(string path, int ordinal, out Point point, out string? stamp)
    {
        point = default;
        stamp = null;
        if (config.Cache == null) return false;
        var hash = inputDigests[path] = Digest(path);
        stamp = Path.Combine(config.Cache, $"{typeof(DatasetBuilder).Module.ModuleVersionId:N}-{ordinal}.center");
        if (!File.Exists(stamp) || new FileInfo(stamp).Length != 56) return false;
        var data = File.ReadAllBytes(stamp);
        if (data.Length != 56 || !SHA256.HashData((byte[])[..Convert.FromHexString(hash), ..data.AsSpan(0,24)]).AsSpan()
            .SequenceEqual(data.AsSpan(24))) return false;
        point = new(BitConverter.ToDouble(data,0),BitConverter.ToDouble(data,8),BitConverter.ToDouble(data,16));
        reusedSourceBounds++;
        return true;
    }

    private void SaveCadCenter(string path, string stamp, Point point)
    {
        byte[] data = [..BitConverter.GetBytes(point.X),..BitConverter.GetBytes(point.Y),..BitConverter.GetBytes(point.Z)];
        var check = SHA256.HashData((byte[])[..Convert.FromHexString(inputDigests[path]), ..data]);
        File.WriteAllBytes(stamp + ".new", (byte[])[..data, ..check]);
        File.Move(stamp + ".new", stamp, true);
    }

    private sealed record Snapshot(double[] Box, double Error, JsonObject Root, HashSet<string>? Layers,
        Dictionary<string, int[]?> Palette, double Deviation, long Templates, long Triangles, long Lines,
        long Leaves, long Proxies, long Bytes, long Shared, Dictionary<string, long> Warnings);

    private static string Digest(string file)
    {
        using var stream = File.OpenRead(file);
        return Convert.ToHexString(SHA256.HashData(stream));
    }

    private Tile CachedGroup(string[] paths, string basePath, int start, int count, string id)
    {
        var inputs = paths.AsSpan(start, count).ToArray().Select(path => new {
            name = Path.GetRelativePath(basePath, path), hash = inputDigests.GetValueOrDefault(path) ?? Digest(path)
        });
        var key = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new {
            format = typeof(DatasetBuilder).Module.ModuleVersionId, modulePrefix, config.Dataset, config.TileSize,
            config.TileBytes, revisionBytes = JsonSerializer.SerializeToUtf8Bytes(config.Revision).Length, id, inputs
        })));
        string file = Path.Combine(config.Cache!, id + ".zip");
        string stamp = file + ".stamp";
        if (File.Exists(file) && File.Exists(stamp) && File.ReadAllText(stamp) == key + Digest(file))
        {
            token.ThrowIfCancellationRequested();
            using var input = ZipFile.OpenRead(file);
            var result = RestoreGroup(id, input);
            reusedGroups++;
            return result;
        }

        var before = new Dictionary<string, long>(warnings);
        var totals = (templates, triangles, lines, leafCount, proxyCount, glbBytes, sharedMeshes);
        recordedFiles = [];
        recordedLayers = [];
        rebuiltGroups++;
        try
        {
            Tile tile;
            using (var output = File.Create(file + ".new"))
            using (var archive = new ZipArchive(output, ZipArchiveMode.Create))
            {
                using (var rows = new StreamWriter(archive.CreateEntry("rows", CompressionLevel.Fastest).Open()))
                {
                    index.Recording = rows;
                    tile = BuildGroup(paths, basePath, start, count, id);
                    index.Recording = null;
                }
                var state = new Snapshot(tile.Box.Array, tile.Error, tile.Json, tile.Layers,
                    recordedLayers, tile.Parts.Deviation, templates - totals.templates,
                    triangles - totals.triangles, lines - totals.lines, leafCount - totals.leafCount,
                    proxyCount - totals.proxyCount, glbBytes - totals.glbBytes, sharedMeshes - totals.sharedMeshes,
                    warnings.ToDictionary(x => x.Key, x => x.Value - before.GetValueOrDefault(x.Key)));
                using (var meta = archive.CreateEntry("meta", CompressionLevel.Fastest).Open())
                    JsonSerializer.Serialize(meta, state);
                using (var geometry = archive.CreateEntry("overview", CompressionLevel.NoCompression).Open())
                using (var writer = new BinaryWriter(geometry))
                {
                    writer.Write(tile.Parts.Points.Count);
                    writer.Write(tile.Parts.Faces.Count);
                    writer.Write(MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(tile.Parts.Points)));
                    writer.Write(MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(tile.Parts.Faces)));
                }
                foreach (string uri in recordedFiles)
                {
                    token.ThrowIfCancellationRequested();
                    archive.CreateEntryFromFile(Path.Combine(config.Directory, uri), uri, CompressionLevel.NoCompression);
                }
            }
            File.WriteAllText(stamp + ".new", key + Digest(file + ".new"));
            File.Move(file + ".new", file, true);
            File.Move(stamp + ".new", stamp, true);
            return tile;
        }
        finally
        {
            index.Recording = null;
            recordedFiles = null;
            recordedLayers = null;
            File.Delete(file + ".new");
            File.Delete(stamp + ".new");
        }
    }

    private Tile RestoreGroup(string id, ZipArchive input)
    {
        using var meta = input.GetEntry("meta")!.Open();
        var state = JsonSerializer.Deserialize<Snapshot>(meta)!;
        var overview = new Overview { Deviation = state.Deviation };
        using (var geometry = new BinaryReader(input.GetEntry("overview")!.Open()))
        {
            int vertices = geometry.ReadInt32(), faces = geometry.ReadInt32();
            CollectionsMarshal.SetCount(overview.Points, vertices);
            CollectionsMarshal.SetCount(overview.Faces, faces);
            geometry.BaseStream.ReadExactly(MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(overview.Points)));
            geometry.BaseStream.ReadExactly(MemoryMarshal.AsBytes(CollectionsMarshal.AsSpan(overview.Faces)));
        }
        foreach (var entry in input.Entries)
        {
            token.ThrowIfCancellationRequested();
            string uri = entry.FullName;
            if (uri is "meta" or "overview" or "rows") continue;
            if (uri.Contains("..") || uri.Contains('\\') || uri.Contains(':') || Path.IsPathRooted(uri))
                throw new InvalidDataException("缓存路径无效");
            using var stream = entry.Open();
            if (uri.EndsWith(".glb", StringComparison.Ordinal))
            {
                var bytes = new byte[checked((int)entry.Length)];
                stream.ReadExactly(bytes);
                BindRevision(bytes);
                File.WriteAllBytes(Output(uri), bytes);
            }
            else
            {
                var tree = JsonNode.Parse(stream)!;
                tree["extras"]!["revision"] = config.Revision;
                Write(uri, tree);
            }
        }
        using (var rows = new StreamReader(input.GetEntry("rows")!.Open()))
            while (rows.ReadLine() is string row)
            {
                token.ThrowIfCancellationRequested();
                index.Append(row);
            }
        foreach (var (name, color) in state.Palette) layers.TryAdd(name, color);
        foreach (var (name, count) in state.Warnings) Warn(name, count);
        templates += state.Templates;
        triangles += state.Triangles;
        lines += state.Lines;
        leafCount += state.Leaves;
        proxyCount += state.Proxies;
        glbBytes += state.Bytes;
        sharedMeshes += state.Shared;
        var b = state.Box;
        return new Tile(id, new(new(b[0], b[1], b[2]), new(b[3], b[4], b[5])),
            state.Error, state.Root, overview, state.Layers);
    }

    // Rewrite only the root extras.revision JSON token. User properties may also
    // contain a string named "revision" or the previous revision's literal value.
    private void BindRevision(byte[] glb)
    {
        var json = glb.AsSpan(20, BitConverter.ToInt32(glb, 12));
        var reader = new Utf8JsonReader(json);
        while (reader.Read())
        {
            if (reader.TokenType != JsonTokenType.PropertyName || reader.CurrentDepth != 1) continue;
            bool extras = reader.ValueTextEquals("extras");
            reader.Read();
            if (!extras) { reader.Skip(); continue; }
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                bool revision = reader.ValueTextEquals("revision");
                reader.Read();
                if (!revision) { reader.Skip(); continue; }
                var replacement = JsonSerializer.SerializeToUtf8Bytes(config.Revision);
                if (replacement.Length != reader.BytesConsumed - reader.TokenStartIndex) break;
                replacement.CopyTo(json[(int)reader.TokenStartIndex..]);
                return;
            }
            break;
        }
        throw new InvalidDataException("分块缓存版本字段缺失或长度错误");
    }
}
