using ModelProcessor;

// Match the plug-in's redirected stderr reader even on a non-UTF-8 Windows console.
if (Console.IsErrorRedirected)
    Console.SetError(new StreamWriter(Console.OpenStandardError(), new System.Text.UTF8Encoding(false)) { AutoFlush = true });

if (args is ["--help"] or ["-h"] || args.Length < 2)
{
    Console.WriteLine("ModelProcessor <file.glb | folder> <new-output-directory> [--dataset ID] [--revision ID] [--tile-size 128] [--tile-bytes 2500000] [--placements placements.json] [--cancel-file path] [--cache directory]");
    return args.Length == 1 ? 0 : 2;
}

using var cancellation = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cancellation.Cancel(); };
try
{
    var input = Path.GetFullPath(args[0]);
    var output = Path.TrimEndingDirectorySeparator(Path.GetFullPath(args[1]));
    if (File.Exists(output) || Directory.Exists(output))
        throw new IOException("目标已存在，请指定新版本目录");
    bool folder = Directory.Exists(input);
    string basePath = folder ? input : Path.GetDirectoryName(input)!;
    string dataset = folder ? new DirectoryInfo(input).Name : Path.GetFileNameWithoutExtension(input);
    string revision = Guid.NewGuid().ToString("N");
    int tileSize = 128;
    long tileBytes = 2_500_000;
    string? placements = null, cancelFile = null, cache = null;
    for (int i = 2; i < args.Length; i+=2)
    {
        if (i+1 == args.Length) throw new ArgumentException("参数缺少值");
        switch (args[i])
        {
            case "--dataset": dataset = args[i+1]; break;
            case "--revision": revision = args[i+1]; break;
            case "--tile-size": tileSize = int.Parse(args[i+1]); break;
            case "--tile-bytes": tileBytes = long.Parse(args[i+1]); break;
            case "--placements": placements = args[i+1]; break;
            case "--cancel-file": cancelFile = args[i+1]; break;
            case "--cache": cache = Path.GetFullPath(args[i+1]); break;
            default: throw new ArgumentException($"未知参数 {args[i]}");
        }
    }
    if (tileSize < 1 || tileBytes < 1 || string.IsNullOrWhiteSpace(dataset) || string.IsNullOrWhiteSpace(revision))
        throw new ArgumentException("块大小必须为正，数据集和版本不能为空");
    await using var monitor = cancelFile == null ? null : new Timer(_ =>
    {
        if (File.Exists(cancelFile)) cancellation.Cancel();
    }, null, 0, 150);
    var paths = folder
        ? Directory.EnumerateFiles(input,"*.glb", SearchOption.AllDirectories).Order(StringComparer.Ordinal).ToArray()
        : [input];
    if (paths.Length == 0) throw new InvalidDataException("目录中没有 GLB");
    var temporary = output + ".building-" + Guid.NewGuid().ToString("N");
    Directory.CreateDirectory(temporary);
    try
    {
        if (cache != null)
        {
            string relative = Path.GetRelativePath(output, cache);
            if (!Path.IsPathRooted(relative) && relative.Split(Path.DirectorySeparatorChar)[0] != "..")
                throw new ArgumentException("缓存目录必须位于输出目录外");
            cache = Path.Combine(cache, "ModelProcessor-v1");
            Directory.CreateDirectory(cache);
        }
        using var writerLock = cache == null ? null : File.Open(Path.Combine(cache, "processor.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        var config = new Config(dataset, revision, temporary, tileSize, tileBytes, cache);
        new DatasetBuilder(config, cancellation.Token).Build(paths, basePath, placements);
        cancellation.Token.ThrowIfCancellationRequested();
        // Windows may briefly hold a new directory open while its files are indexed.
        for (int retry = 0; ; retry++)
        {
            cancellation.Token.ThrowIfCancellationRequested();
            try { Directory.Move(temporary, output); break; }
            catch (IOException ex) when ((ex.HResult & 0xffff) == 5 && retry < 5)
            { await Task.Delay(40 << retry, cancellation.Token); }
        }
    }
    finally
    {
        if (Directory.Exists(temporary)) Directory.Delete(temporary, recursive: true);
    }
    return 0;
}
catch (OperationCanceledException)
{
    Console.Error.WriteLine("构建已取消");
    return 130;
}
catch (Exception e)
{
    Console.Error.WriteLine($"构建失败 · {e.Message}");
    return 1;
}
