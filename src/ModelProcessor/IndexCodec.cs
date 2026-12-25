using System.IO.Compression;
using System.Text;

namespace ModelProcessor;

internal sealed record IndexHit(string key, string id, string tile, int local, string? name, double[] bounds,
    string? layer, string? category, string granularity, bool fragment, string[]? tiles = null);

// Independently fetchable gzip leaf. Prefix lengths count UTF-16 code units,
// suffix lengths count UTF-8 bytes. BinaryWriter uses unsigned 7-bit integers.
internal static class IndexCodec
{
    public static byte[]? Encode(string dataset, string revision, int page,
        ReadOnlySpan<(string term, IndexHit hit)> rows)
    {
        using var raw = new MemoryStream();
        using var writer = new BinaryWriter(raw, Encoding.UTF8, true);
        var strings = new Dictionary<string, int>(StringComparer.Ordinal);
        void Symbol(string? value)
        {
            if (value == null) { writer.Write7BitEncodedInt(0); return; }
            if (strings.TryGetValue(value, out int number))
            {
                writer.Write7BitEncodedInt(number);
                return;
            }
            strings.Add(value, strings.Count + 2);
            writer.Write7BitEncodedInt(1);
            writer.Write(value);
        }
        void Delta(ref string previous, string value)
        {
            int i = 0;
            while (i < previous.Length && i < value.Length && previous[i] == value[i]) i++;
            if (i > 0 && char.IsHighSurrogate(value[i-1])) i--;
            writer.Write7BitEncodedInt(i);
            writer.Write(value[i..]);
            previous = value;
        }

        writer.Write("BIX2"u8);
        writer.Write(dataset);
        writer.Write(revision);
        writer.Write7BitEncodedInt(page);
        writer.Write7BitEncodedInt(rows.Length);
        string term = "", key = "", id = "";
        foreach (var (field, h) in rows)
        {
            Delta(ref term, field);
            Delta(ref key, h.key);
            Delta(ref id, h.id);
            Symbol(h.tile);
            writer.Write7BitEncodedInt(h.local);
            Symbol(h.name);
            Symbol(h.layer);
            Symbol(h.category);
            Symbol(h.granularity);
            writer.Write(h.fragment);
            foreach (double v in h.bounds) writer.Write(v);
            writer.Write7BitEncodedInt(h.tiles?.Length ?? 0);
            if (h.tiles != null) foreach (var tile in h.tiles) Symbol(tile);
            if (raw.Length > 2_000_000) return null;
        }
        using var output = new MemoryStream();
        using (var gzip = new GZipStream(output, CompressionLevel.Fastest, true))
            gzip.Write(raw.GetBuffer(), 0, (int)raw.Length);
        return output.ToArray();
    }
}
