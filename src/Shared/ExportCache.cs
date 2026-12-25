using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;

namespace GltfExporter.Shared
{
    // One writer per source/view/profile. Cache files are never linked into the published tree.
    internal sealed class ExportCache : IDisposable
    {
        private readonly FileStream _lock;
        private readonly string _folder;
        private readonly string _pending;
        private readonly string _job;
        private readonly string _processor;
        private string _version;
        private readonly List<string> _hashes = new List<string>();
        private readonly List<GeometryStore.Template> _templates = new List<GeometryStore.Template>();
        internal readonly GeometryStore Geometry;
        internal readonly string Document;
        internal readonly string Dataset;
        internal int Hits { get; private set; }
        internal int Resumed { get; private set; }
        internal string Groups => Path.Combine(_folder, "groups");

        public ExportCache(string identity, ExportOptions options, string processor, string root, int recordLimit)
        {
            Document = Hash(identity).Substring(0, 32);
            Dataset = "model-" + Document;
            _processor = processor;
            string profile = Hash(JsonConvert.SerializeObject(new
            {
                format = 2, recordLimit, options.IncludeProperties, options.EnableDraco, options.DracoCompressionLevel,
                exporter = typeof(StreamingExport).Module.ModuleVersionId,
                codec = options.EnableDraco ? DracoNative.GetVersion() : ""
            }));
            _folder = Path.GetFullPath(Path.Combine(root ?? Path.Combine(Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData), "GltfExporter", "Incremental"),
                Document, profile.Substring(0, 20)));
            Directory.CreateDirectory(_folder);
            try
            {
                _lock = File.Open(Path.Combine(_folder, "writer.lock"), FileMode.OpenOrCreate,
                    FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException ex) { throw new IOException("无法锁定增量缓存，请检查是否正在导出同一模型。", ex); }
            try
            {
                _pending = Path.Combine(_folder, "pending");
                Guid id;
                if (!File.Exists(_pending) || !Guid.TryParseExact(File.ReadAllText(_pending), "N", out id))
                    id = Guid.NewGuid();
                _job = id.ToString("N");
                File.WriteAllText(_pending, _job);
                Geometry = new GeometryStore(Path.Combine(_folder, "templates.pack"), options);
            }
            catch { _lock.Dispose(); throw; }
        }

        private static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "");

        internal static SHA256 Algorithm()
        {
#if NETFRAMEWORK
            return new SHA256Cng();
#else
            return SHA256.Create();
#endif
        }

        private static string Hash(string value)
        {
            using (var hash = Algorithm()) return Hex(hash.ComputeHash(Encoding.UTF8.GetBytes(value)));
        }

        private static string Digest(string path)
        {
            using (var stream = File.OpenRead(path))
            using (var hash = Algorithm()) return Hex(hash.ComputeHash(stream));
        }

        // Copy and verify the same byte stream. This avoids a second read and
        // prevents a later edit to the original from changing the verified data.
        private static string CopyChecked(string source, string destination, CancellationToken stop = default)
        {
            using (var input = File.OpenRead(source))
            using (var output = File.Create(destination))
            using (var hash = Algorithm())
            {
                var buffer = new byte[Math.Min(65536, Math.Max(1, input.Length))];
                int size;
                while ((size = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    stop.ThrowIfCancellationRequested();
                    hash.TransformBlock(buffer, 0, size, buffer, 0);
                    output.Write(buffer, 0, size);
                }
                hash.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                return Hex(hash.Hash);
            }
        }

        private static void Replace(string temp, string file)
        {
            if (File.Exists(file)) File.Replace(temp, file, null);
            else File.Move(temp, file);
        }

        public int Defer(GltfBuilder builder, string name, List<MeshPart> parts)
        {
            _templates.Add(new GeometryStore.Template(builder, parts));
            return builder.AddMesh(new GltfMesh { Name = name });
        }

        private int _hintPart = -1;
        private ulong _endHint;

        private static string[] Checkpoint(string stamp)
        {
            if (!File.Exists(stamp) || new FileInfo(stamp).Length > 512) return null;
            var fields = File.ReadAllLines(stamp);
            return fields.Length == 5 && Hash(fields[0] + fields[1] + fields[2] + fields[3]) == fields[4]
                ? fields : null;
        }

        internal ulong EndHint(int part)
        {
            if (_hintPart != part)
            {
                var fields = Checkpoint(Path.Combine(_folder, part.ToString("D8") + ".glb.stamp"));
                ulong.TryParse(fields?[3], out _endHint);
                _hintPart = part;
            }
            return _endHint;
        }

        public void Write(GltfBuilder builder, string path, ulong endHint)
        {
            if (builder.Root.Meshes.Count != _templates.Count)
                throw new InvalidOperationException("增量批次缺少几何描述。");
            // Include the entire logical scene. Even changes to just a single instance's
            // path, parameters, range, matrix, or material binding invalidate the batch.
            string key;
            using (var hash = Algorithm())
            using (var sink = new CryptoStream(Stream.Null, hash, CryptoStreamMode.Write))
            {
                using (var writer = new StreamWriter(sink, new UTF8Encoding(false), 32768, true))
                    JsonSerializer.CreateDefault().Serialize(writer, new
                    {
                        scene = builder.Root,
                        meshes = _templates.Select(t => new { data = Hex(t.Digest), slots = t.Parts.Select(p => p.Material) })
                    });
                sink.FlushFinalBlock();
                key = Hex(hash.Hash);
            }
            var batch = Path.Combine(_folder, Path.GetFileName(path));
            string stamp = batch + ".stamp";
            if (File.Exists(batch) && File.Exists(stamp))
            {
                var fields = Checkpoint(stamp);
                if (fields != null && fields[0] == key && CopyChecked(batch, path) == fields[1])
                {
                    Hits++;
                    if (fields[2] == _job) Resumed++;
                    _hashes.Add(fields[1]);
                    _templates.Clear();
                    return;
                }
            }

            for (int i = 0; i < _templates.Count; i++)
                Geometry.Import(builder, builder.Root.Meshes[i], _templates[i]);
            _templates.Clear();
            builder.WriteGlb(path);
            string digest = CopyChecked(path, batch + ".new");
            Replace(batch + ".new", batch);
            var hint = endHint.ToString();
            File.WriteAllLines(stamp + ".new", new[] { key, digest, _job, hint, Hash(key + digest + _job + hint) });
            Replace(stamp + ".new", stamp);
            _hashes.Add(digest);
        }

        // An unchanged version can be copied from the previous publication, including
        // its original revision. A missing, modified or relocated file forces a rebuild.
        private string Version()
        {
            if (_version != null) return _version;
            var directory = Path.GetDirectoryName(_processor);
            var tools = new[] { Path.GetFileName(_processor), "ModelProcessor.dll", "decode-overview.cjs",
                "draco_decoder.wasm", "draco_wasm_wrapper.cjs" };
            return _version = Hash(string.Concat(_hashes) + string.Concat(tools.Select(f => Path.Combine(directory, f))
                .Where(File.Exists).Select(Digest)));
        }

        private static string Child(string root, string name)
        {
            if (Path.IsPathRooted(name) || name.IndexOf(':') >= 0) throw new InvalidDataException();
            string path = Path.GetFullPath(Path.Combine(root, name));
            if (!path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException();
            return path;
        }

        private static IEnumerable<string> Entries(StreamReader reader)
        {
            string line;
            while ((line = reader.ReadLine()) != null)
            {
                if (line == "end") yield break;
                yield return line;
            }
            throw new InvalidDataException("缓存清单不完整。");
        }

        // Keep the work queue bounded even for datasets with millions of files.
        // No Autodesk objects are accessed by these workers.
        private static ParallelQuery<string> Files(IEnumerable<string> paths, CancellationToken stop)
        {
            return paths.AsParallel().WithCancellation(stop).WithDegreeOfParallelism(4)
                .WithMergeOptions(ParallelMergeOptions.NotBuffered);
        }

        public bool Restore(string result, string target, CancellationToken stop)
        {
            var receipt = Path.Combine(_folder, "published");
            if (!File.Exists(receipt) || !File.Exists(receipt + ".sha") ||
                File.ReadAllText(receipt + ".sha") != Digest(receipt)) return false;
            bool success = false;
            try
            {
                using (var reader = File.OpenText(receipt))
                {
                    if (reader.ReadLine() != Version()) return false;
                    string name = reader.ReadLine();
                    if (string.IsNullOrEmpty(name) || Path.GetFileName(name) != name) return false;
                    var root = Child(Path.GetDirectoryName(target), name);
                    bool matches = Files(Entries(reader), stop).All(line =>
                    {
                        if (line.Length < 65) return false;
                        string relative = line.Substring(64);
                        var destination = Child(result, relative);
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        return CopyChecked(Child(root, relative), destination, stop) == line.Substring(0, 64);
                    });
                    success = matches && File.Exists(Path.Combine(result, "tileset.json")) &&
                        File.Exists(Path.Combine(result, "index", "root.json")) &&
                        File.Exists(Path.Combine(result, "build-report.json"));
                    return success;
                }
            }
            catch (AggregateException ex) when (ex.Flatten().InnerExceptions.All(e =>
                e is IOException || e is UnauthorizedAccessException || e is InvalidDataException || e is ArgumentException))
            { return false; }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (ArgumentException) { return false; }
            catch (InvalidDataException) { return false; }
            finally { if (!success && Directory.Exists(result)) Directory.Delete(result, true); }
        }

        public void Remember(string result, string target, bool restored, CancellationToken stop)
        {
            string receipt = Path.Combine(_folder, "published");
            using (var writer = File.CreateText(receipt + ".new"))
            {
                writer.WriteLine(Version());
                writer.WriteLine(Path.GetFileName(target));
                if (restored)
                {
                    foreach (var line in File.ReadLines(receipt).Skip(2)) writer.WriteLine(line);
                }
                else
                {
                    var files = Directory.EnumerateFiles(result, "*", SearchOption.AllDirectories);
                    foreach (string row in Files(files, stop).Select(file => Digest(file) + file.Substring(result.Length + 1)))
                        writer.WriteLine(row);
                    writer.WriteLine("end");
                }
            }
            Replace(receipt + ".new", receipt);
            File.WriteAllText(receipt + ".sha", Digest(receipt));
        }

        public void Published()
        {
            try { File.Delete(_pending); }
            catch (IOException) { } // A stale run marker affects counters only.
        }

        public void Dispose()
        {
            try { Geometry.Dispose(); }
            finally { _lock.Dispose(); }
        }
    }
}
