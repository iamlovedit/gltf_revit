using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using GltfExporter.Shared;

// The same timing boundary in both hosts. Keep startup, opening the document,
// the edit itself and verification outside the end-to-end measurements.
internal static class IncrementalTest
{
    public static void Run(string root, string processor, string identity, ExportOptions options, int limit,
        Action<StreamingExport> capture, Func<string> edit, int trials)
    {
        options.LargeModel = true;
        string csv = Path.Combine(root, "times.csv");
        File.WriteAllText(csv, "case,ms,parts,reused,resumed,whole,peakBytes\n");
        int expected = 0;
        void Export(string name, string cache, bool cancel = false)
        {
            options.Incremental = cache != null;
            var target = Path.Combine(root, name + ".tiles");
            int parts, reused, resumed;
            bool whole;
            var clock = Stopwatch.StartNew();
            using (var stream = new StreamingExport(target, processor, identity, options,
                cache == null ? null : Path.Combine(root, cache), limit))
            {
                if (cancel) stream.BatchCompleted += n =>
                {
                    if (n == Math.Max(1, expected / 2)) stream.RequestCancel();
                };
                try
                {
                    capture(stream);
                    stream.Complete(CancellationToken.None);
                    if (cancel) throw new Exception("Canceled export published");
                }
                catch (OperationCanceledException) when (cancel && stream.CancellationRequested) { }
                parts = stream.Parts;
                reused = stream.ReusedParts;
                resumed = stream.ResumedParts;
                whole = stream.ReusedDataset;
            }
            clock.Stop();
            File.AppendAllText(csv, $"{name},{clock.ElapsedMilliseconds},{parts},{reused},{resumed},{whole},{Process.GetCurrentProcess().PeakWorkingSet64}\n");
            if (cancel == Directory.Exists(target)) throw new Exception("publication " + name);
            if (name == "warmup") expected = parts;
            if (name.StartsWith("resume") && resumed == 0) throw new Exception("checkpoint miss");
            if (name.StartsWith("repeat") && (!whole || reused != expected)) throw new Exception("unchanged miss");
            if (name.StartsWith("partial") && whole) throw new Exception("edit undetected");
        }
        Export("warmup", null);
        for (int i = 1; i <= trials; i++)
        {
            Export("full" + i, null);
            Export("cold" + i, "cache" + i);
            Export("repeat" + i, "cache" + i);
            Export("stop" + i, "retry" + i, true);
            Export("resume" + i, "retry" + i);
        }
        File.WriteAllText(Path.Combine(root, "edited.txt"), edit());
        for (int i = 1; i <= trials; i++)
        {
            Export("partial" + i, "cache" + i);
            Export("changed" + i, null);
        }
    }
}
