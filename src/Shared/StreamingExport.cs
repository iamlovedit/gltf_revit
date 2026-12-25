using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using Newtonsoft.Json;

namespace GltfExporter.Shared
{
    // One private sibling directory per capture. Nothing under the requested name is
    // visible until both the processor and the host have closed their files.
    public sealed class StreamingExport : IDisposable
    {
        public const int BatchLimit = 4096;
        public const long GeometryLimit = 8 * 1024 * 1024;

        private readonly string _stage;
        private readonly string _processor;
        private readonly Stopwatch _capture = Stopwatch.StartNew();
        private readonly string _documentId = Guid.NewGuid().ToString("N");
        private long _meshes, _placements, _skipped;
        private readonly Stack<object> _parents = new Stack<object>();
        private object _candidate;
        private readonly List<string> _examples = new List<string>();
        private bool _disposed;
        public string Target { get; }
        public string InputDirectory { get; }
        public int Parts { get; private set; }
        public long Bytes { get; private set; }

        private readonly ExportCache _cache;
        private ulong _cut;
        public int MatchedBoundaries { get; private set; }
        public bool Incremental => _cache != null;
        public int ReusedParts => _cache?.Hits ?? 0;
        public int ResumedParts => _cache?.Resumed ?? 0;
        public bool ReusedDataset { get; private set; }
        public int RecordLimit { get; }
        public event Action<int> BatchCompleted;
        public bool CancellationRequested { get; private set; }
        public void RequestCancel() => CancellationRequested = true;

        public StreamingExport(string target, string processor)
            : this(target, processor, null, null) { }

        public StreamingExport(string target, string processor, string sourceIdentity, ExportOptions options,
            string cacheRoot = null, int recordLimit = BatchLimit)
        {
            if (recordLimit < 1 || recordLimit > BatchLimit) throw new ArgumentOutOfRangeException(nameof(recordLimit));
            RecordLimit = recordLimit;
            Target = Path.GetFullPath(target).TrimEnd(Path.DirectorySeparatorChar);
            if (Directory.Exists(Target) || File.Exists(Target))
                throw new IOException("目标已存在，请选择新目录。已有数据不会被覆盖。");
            if (!File.Exists(processor)) throw new FileNotFoundException("找不到 ModelProcessor.exe", processor);
            _processor = Path.GetFullPath(processor);
            _stage = Target + ".export-" + Guid.NewGuid().ToString("N");
            InputDirectory = Path.Combine(_stage, "parts");
            if (options?.Incremental == true)
            {
                if (string.IsNullOrWhiteSpace(sourceIdentity))
                    throw new InvalidOperationException("请先保存模型，或取消勾选增量导出。");
                _cache = new ExportCache(sourceIdentity, options, _processor, cacheRoot, recordLimit);
                _documentId = _cache.Document;
            }
            try { Directory.CreateDirectory(InputDirectory); }
            catch { _cache?.Dispose(); throw; }
        }

        public int AddMesh(GltfBuilder builder, string name, List<MeshPart> parts, Func<int> emit)
        {
            return _cache == null ? emit() : _cache.Defer(builder, name, parts);
        }

        public void Skip(string diagnostic)
        {
            _skipped++;
            _candidate = null;
            if (_examples.Count < 10) _examples.Add(diagnostic);
        }

        // Flush only valid candidate boundaries. A nested module has its own path,
        // and on exit we resume recording any remaining geometry of its parent.
        public bool BeginModule(string definition, string path, double[] matrix, Action flush)
        {
            if (string.IsNullOrEmpty(definition) || string.IsNullOrEmpty(path) ||
                matrix == null || matrix.Length != 16 || matrix[3] != 0 || matrix[7] != 0 ||
                matrix[11] != 0 || matrix[15] != 1) return false;
            foreach (double v in matrix)
                if (double.IsNaN(v) || double.IsInfinity(v)) return false;
            for (int i = 0; i <= 8; i += 4)
                for (int j = 0; j <= i; j += 4)
                {
                    var dot = matrix[i]*matrix[j] + matrix[i+1]*matrix[j+1] + matrix[i+2]*matrix[j+2];
                    if (Math.Abs(dot - (i == j ? 1 : 0)) > 1e-12) return false;
                }
            if (matrix[0]*(matrix[5]*matrix[10]-matrix[6]*matrix[9]) -
                matrix[4]*(matrix[1]*matrix[10]-matrix[2]*matrix[9]) +
                matrix[8]*(matrix[1]*matrix[6]-matrix[2]*matrix[5]) <= 0) return false;
            flush();
            _parents.Push(_candidate);
            _candidate = new {
                path, definition,
                translation = new[] { matrix[12], matrix[13], matrix[14] },
                rotation = new[] { matrix[0], matrix[1], matrix[2], matrix[4], matrix[5],
                    matrix[6], matrix[8], matrix[9], matrix[10] }
            };
            return true;
        }

        public void EndModule(Action flush)
        {
            try { flush(); }
            finally { _candidate = _parents.Pop(); }
        }

        // A boundary hint affects partitioning only. Never use it to skip a host
        // callback or validate a cache hit. Keep raw CAD handles out of the hints.
        private static ulong BoundaryHint(string path, string id)
        {
            unchecked
            {
                ulong value = 14695981039346656037UL;
                if (path != null) foreach (char c in path) value = (value ^ c) * 1099511628211UL;
                value *= 1099511628211UL;
                foreach (char c in id) value = (value ^ c) * 1099511628211UL;
                return value | 1UL;
            }
        }

        public bool EndRecord(int count, long bytes, string path, string id)
        {
            if (count == 0) return false;
            // Leave 96 spare slots at the default limit. On replay wait for the
            // same end record, unless it disappeared or the batch overflows.
            bool hard = count >= RecordLimit || bytes >= GeometryLimit;
            int reserve = RecordLimit < 4 ? 0 : Math.Max(1, RecordLimit * 3 / 128);
            bool soft = count >= RecordLimit - reserve || bytes >= GeometryLimit * 125 / 128;
            if (_cache == null) return soft;
            ulong expected = _cache.EndHint(Parts);
            if (!soft && expected == 0) return false;
            var hint = string.IsNullOrEmpty(id) ? 0 : BoundaryHint(path, id);
            if (expected != 0 && hint == expected) MatchedBoundaries++;
            else if (expected != 0 && !hard) return false;
            _cut = hint;
            return true;
        }

        public void WriteBatch(GltfBuilder builder) => WriteBatch(builder, false);

        public void WriteBatch(GltfBuilder builder, bool standalone)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(StreamingExport));
            if (builder.Root.Meshes.Count == 0) return;
            var extras = (Dictionary<string, object>)builder.Root.Extras;
            extras["documentId"] = _documentId;
            extras["part"] = Parts;
            if (!standalone && _candidate != null) extras["moduleCandidate"] = _candidate;
            var path = Path.Combine(InputDirectory, Parts.ToString("D8") + ".glb");
            if (_cache == null) builder.WriteGlb(path);
            else _cache.Write(builder, path, _cut);
            _cut = 0;
            Bytes += new FileInfo(path).Length;
            _meshes += builder.Root.Meshes.Count;
            foreach (var node in builder.Root.Nodes)
                if (node.Mesh.HasValue) _placements++;
            Parts++;
            BatchCompleted?.Invoke(Parts);
        }

        public void Complete(CancellationToken cancellation, string placements = null)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(StreamingExport));
            cancellation.ThrowIfCancellationRequested();
            if (CancellationRequested) throw new OperationCanceledException();
            if (Parts == 0) throw new InvalidDataException("没有可导出的几何。");
            _capture.Stop();
            var result = Path.Combine(_stage, "dataset");
            var timer = Stopwatch.StartNew();
            ReusedDataset = _cache != null && placements == null && _cache.Restore(result, Target, cancellation);
            if (!ReusedDataset) ProcessParts(result, placements, cancellation);
            if (_cache != null && placements == null) _cache.Remember(result, Target, ReusedDataset, cancellation);

            File.WriteAllText(Path.Combine(result, "export-report.json"), JsonConvert.SerializeObject(new
            {
                documentId = _documentId, parts = Parts, sourceBytes = Bytes,
                skipped = _skipped, examples = _examples,
                sourceMeshes = _meshes, meshNodes = _placements, reusedMeshes = _placements - _meshes,
                batchLimit = RecordLimit, geometryLimit = GeometryLimit, captureMs = _capture.ElapsedMilliseconds,
                incremental = Incremental, reusedParts = ReusedParts, resumedParts = ResumedParts,
                matchedBoundaries = MatchedBoundaries,
                rebuiltParts = Parts - ReusedParts, reusedDataset = ReusedDataset,
                crossBatchMeshes = _cache?.Geometry.CrossBatchHits ?? 0,
                previousMeshes = _cache?.Geometry.PreviousHits ?? 0, newTemplates = _cache?.Geometry.Created ?? 0,
                processingMs = timer.ElapsedMilliseconds
            }));
            cancellation.ThrowIfCancellationRequested();
            for (int retry = 0; ; retry++)
            {
                cancellation.ThrowIfCancellationRequested();
                try { Directory.Move(result, Target); break; }
                catch (IOException ex) when ((ex.HResult & 0xffff) == 5 && retry < 5)
                { Thread.Sleep(40 << retry); }
            }
            _cache?.Published();
        }

        private void ProcessParts(string result, string placements, CancellationToken cancellation)
        {
            var cancel = Path.Combine(_stage, "cancel");
            var dataset = _cache?.Dataset ?? Path.GetFileName(Target);
            // UseShellExecute is off. All arguments below are Windows file names without trailing slashes.
            var args = $"\"{InputDirectory}\" \"{result}\" --dataset \"{dataset}\" --cancel-file \"{cancel}\"";
            if (_cache != null) args += $" --cache \"{_cache.Groups}\"";
            if (placements != null) args += $" --placements \"{Path.GetFullPath(placements)}\"";
            var start = new ProcessStartInfo(_processor, args)
            {
                WorkingDirectory = Path.GetDirectoryName(_processor),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                StandardErrorEncoding = Encoding.UTF8
            };
            using (var process = Process.Start(start))
            {
                var error = process.StandardError.ReadToEndAsync();
                bool signaled = false;
                while (!process.WaitForExit(150))
                {
                    if (!cancellation.IsCancellationRequested || signaled) continue;
                    try { File.WriteAllText(cancel, "cancel"); }
                    catch (IOException) { process.Kill(); }
                    signaled = true;
                }
                var message = error.GetAwaiter().GetResult().Trim();
                cancellation.ThrowIfCancellationRequested();
                if (process.ExitCode != 0 || !File.Exists(Path.Combine(result, "tileset.json")) ||
                    !File.Exists(Path.Combine(result, "index", "root.json")) ||
                    !File.Exists(Path.Combine(result, "build-report.json")))
                    throw new InvalidOperationException($"分块失败 ({process.ExitCode}) {message}");
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { if (Directory.Exists(_stage)) Directory.Delete(_stage, true); }
            finally { _cache?.Dispose(); }
        }
    }
}
