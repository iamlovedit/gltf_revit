using System.IO.Compression;
using System.Text.Json;

namespace ModelProcessor;

// Sort bounded runs on disk. Both the search tree and the spatial hierarchy are paged.
internal sealed class SearchIndex(string directory, string datasetId, string revision, CancellationToken token)
{
    private const int PageSize = 128;
    private const int LeafSize = 512;
    private const int FanIn = 32;
    private readonly List<Row> pending = [];
    private readonly List<string> runs = [];
    private readonly List<List<Page>> levels = [];
    private int serial, pages;
    private long pendingChars;
    public long FeatureCount { get; private set; }
    public Dictionary<string, int> Multiplicity { get; } = [];
    private record Page(string min, string max, string uri);

    public TextWriter? Recording { get; set; }

    private sealed record Record(IndexHit Hit, string[] Terms);
    private readonly record struct Row(string Term, IndexHit Hit) : IComparable<Row>
    {
        public int CompareTo(Row other)
        {
            int order = string.CompareOrdinal(Term, other.Term);
            if (order == 0) order = string.CompareOrdinal(Hit.key, other.Hit.key);
            if (order == 0) order = string.CompareOrdinal(Hit.tile, other.Hit.tile);
            return order == 0 ? Hit.local.CompareTo(other.Hit.local) : order;
        }
    }

    // A checkpoint stores one hit per fragment, irrespective of how many
    // searchable fields it has. A replay never re-opens the CAD database.
    public void Append(string row) => Append(JsonSerializer.Deserialize<Record>(row)!);

    private void Append(Record record)
    {
        if (Recording != null) Recording.WriteLine(JsonSerializer.Serialize(record));
        var hit = record.Hit;
        pendingChars += hit.key.Length + hit.id.Length + (hit.name?.Length ?? 0) +
            (hit.layer?.Length ?? 0) + (hit.category?.Length ?? 0);
        foreach (var term in record.Terms)
        {
            pending.Add(new(term, hit));
            pendingChars += term.Length;
        }
        if (pending.Count >= 65536 || pendingChars >= 12_000_000) Flush();
    }

    public void Add(Feature f, string key, string tile, int local, string? name)
    {
        var hit = new IndexHit(key, f.Id, tile, local, name, f.Box.Array, f.Layer,
            f.Data.Text("category"), f.Granularity, f.Slice != null ||
            (f.Data.ValueKind == JsonValueKind.Object && f.Data.TryGetProperty("fragment",out _)));
        var terms = new List<string>(8);
        void AddTerm(string field, string? value)
        {
            if (!string.IsNullOrWhiteSpace(value))
                terms.Add(field + "/" + value.Trim().ToUpperInvariant().Replace('\t',' ').Replace('\r',' ').Replace('\n',' '));
        }
        AddTerm("id", f.Id);
        AddTerm("key", key);
        AddTerm("name", name);
        AddTerm("layer", f.Layer);
        foreach (string field in new[] { "category", "family", "type", "level", "discipline", "system" })
            AddTerm(field, f.Data.Text(field));
        Append(new Record(hit, terms.ToArray()));
    }

    // Coalesce fragments across run and page boundaries. Bounds are shared
    // between terms, so accumulate into a private copy only for multi-part hits.
    private IEnumerable<(string term, IndexHit hit)> Rows(IEnumerable<Row> sorted)
    {
        using var it = sorted.GetEnumerator();
        bool more = it.MoveNext();
        while (more)
        {
            token.ThrowIfCancellationRequested();
            var (term, hit) = it.Current;
            HashSet<string>? ids = null;
            double[]? bounds = null;
            while ((more = it.MoveNext()) && it.Current.Term == term && it.Current.Hit.key == hit.key)
            {
                var part = it.Current.Hit;
                if (!hit.fragment || !part.fragment)
                    throw new InvalidDataException("多个来源使用相同构件键，请提供不同的 documentId 或 instancePath");
                (ids ??= [hit.tile]).Add(part.tile);
                bounds ??= (double[])hit.bounds.Clone();
                for (int i = 0; i < 3; i++)
                {
                    bounds[i] = Math.Min(bounds[i], part.bounds[i]);
                    bounds[i+3] = Math.Max(bounds[i+3], part.bounds[i+3]);
                }
            }
            if (term.StartsWith("key/", StringComparison.Ordinal))
            {
                int split = hit.tile.IndexOf('_');
                FeatureCount += split < 0 ? 1 : Multiplicity[hit.tile[..(split+1)]];
            }
            yield return (term, ids == null ? hit : hit with { tiles = ids.ToArray(), bounds = bounds! });
        }
    }

    private string RunName() => Path.Combine(directory, $"run-{serial++}.tmp");

    private void Flush()
    {
        if (pending.Count == 0) return;
        pending.Sort();
        var file = RunName();
        WriteRun(file, pending);
        runs.Add(file);
        pending.Clear();
        pendingChars = 0;
    }

    private static void WriteRun(string path, IEnumerable<Row> rows)
    {
        using var file = File.Create(path);
        using var compressed = new DeflateStream(file, CompressionLevel.Fastest);
        using var stream = new BufferedStream(compressed, 65536);
        using var writer = new BinaryWriter(stream);
        void Optional(string? s) { writer.Write(s != null); if (s != null) writer.Write(s); }
        foreach (var (term, h) in rows)
        {
            writer.Write(true);
            writer.Write(term);
            writer.Write(h.key);
            writer.Write(h.id);
            writer.Write(h.tile);
            writer.Write(h.local);
            Optional(h.name);
            foreach (double x in h.bounds) writer.Write(x);
            Optional(h.layer);
            Optional(h.category);
            writer.Write(h.granularity);
            writer.Write(h.fragment);
        }
        writer.Write(false);
    }

    private IEnumerable<Row> Merge(string[] files)
    {
        var readers = new List<BinaryReader>();
        var queue = new PriorityQueue<BinaryReader,Row>();
        void Next(BinaryReader reader)
        {
            if (!reader.ReadBoolean()) return;
            string? Optional() => reader.ReadBoolean() ? reader.ReadString() : null;
            string term = reader.ReadString(), key = reader.ReadString(), id = reader.ReadString(), tile = reader.ReadString();
            int local = reader.ReadInt32();
            var name = Optional();
            var box = new double[6];
            for (int i = 0; i < box.Length; i++) box[i] = reader.ReadDouble();
            queue.Enqueue(reader, new(term, new IndexHit(key,id,tile,local,name,box,
                Optional(),Optional(),reader.ReadString(),reader.ReadBoolean())));
        }
        try
        {
            foreach (var file in files)
            {
                var stream = new DeflateStream(File.OpenRead(file), CompressionMode.Decompress);
                var reader = new BinaryReader(new BufferedStream(stream,65536));
                readers.Add(reader);
                Next(reader);
            }
            while (queue.TryDequeue(out var reader, out var value))
            {
                token.ThrowIfCancellationRequested();
                yield return value;
                Next(reader);
            }
        }
        finally
        {
            foreach (var reader in readers) reader.Dispose();
        }
    }

    private void AddPage(int depth, string first, string last, byte[] data)
    {
        string uri = $"pages/{pages / 1000}/{pages++}." + (depth == 0 ? "bin" : "json");
        var path = Path.Combine(directory, uri);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllBytes(path, data);
        if (levels.Count == depth) levels.Add([]);
        var level = levels[depth];
        level.Add(new(first, last, uri));
        if (level.Count < PageSize) return;
        AddBranch(depth+1, level);
        level.Clear();
    }

    private void AddBranch(int depth, List<Page> children) =>
        AddPage(depth, children[0].min, children[^1].max,
            JsonSerializer.SerializeToUtf8Bytes(new { datasetId, revision, data = new { children } }));

    private void AddLeaf(ReadOnlySpan<(string term, IndexHit hit)> rows)
    {
        var data = IndexCodec.Encode(datasetId, revision, pages, rows);
        if (data == null)
        {
            if (rows.Length == 1) throw new InvalidDataException("单条索引记录超过查询页上限");
            AddLeaf(rows[..(rows.Length/2)]);
            AddLeaf(rows[(rows.Length/2)..]);
        }
        else AddPage(0, rows[0].term, rows[^1].term, data);
    }

    public int Finish()
    {
        // Most drawings fit in one sorted run. Avoid a round trip through disk.
        if (runs.Count == 0) pending.Sort();
        else Flush();
        while (runs.Count > FanIn)
        {
            var merged = new List<string>();
            foreach (var group in runs.Chunk(FanIn))
            {
                string path = RunName();
                WriteRun(path, Merge(group));
                merged.Add(path);
                foreach (var file in group) File.Delete(file);
            }
            runs.Clear();
            runs.AddRange(merged);
        }
        foreach (var chunk in Rows(runs.Count == 0 ? pending : Merge(runs.ToArray())).Chunk(LeafSize))
            AddLeaf(chunk);
        pending.Clear();
        foreach (var file in runs) File.Delete(file);
        for (int d = 0; d < levels.Count - 1; d++)
        {
            var level = levels[d];
            if (level.Count > 0) AddBranch(d+1, level);
        }
        File.WriteAllBytes(Path.Combine(directory, "root.json"),
            JsonSerializer.SerializeToUtf8Bytes(new { datasetId, revision, version = 2, children = levels[^1] }));
        return pages;
    }
}
