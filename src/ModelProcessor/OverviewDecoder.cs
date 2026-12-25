using System.Diagnostics;
using System.Runtime.InteropServices;

namespace ModelProcessor;

internal sealed record DecodedMesh(float[] Positions, int[] Indices)
{
    public int Size => 4*(Positions.Length+Indices.Length);
}

// One local decoder per build. Only POSITION and triangle indices are needed for HLOD.
// Leaf GLBs continue to use the input's original compressed bufferViews.
internal sealed class OverviewDecoder : IDisposable
{
    private Process? process;
    private BinaryWriter? input;
    private BinaryReader? output;

    public DecodedMesh Decode(MemoryStream data, int positionId)
    {
        if (process == null)
        {
            if (!File.Exists(Path.Combine(AppContext.BaseDirectory,"draco_decoder.wasm")))
                throw new InvalidOperationException("请在 src/web-viewer 运行 pnpm install 后重新构建 ModelProcessor 以解码 Draco 概览");
            var start = new ProcessStartInfo("node") {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true
            };
            start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory,"decode-overview.cjs"));
            process = Process.Start(start) ?? throw new InvalidOperationException("无法启动 Node.js Draco 解码器");
            input = new BinaryWriter(process.StandardInput.BaseStream);
            output = new BinaryReader(process.StandardOutput.BaseStream);
        }
        input!.Write((int)data.Length);
        input.Write(positionId);
        input.Write(data.GetBuffer(),0,(int)data.Length);
        input.Flush();
        int positions = output!.ReadInt32(), indices = output.ReadInt32();
        if (positions <= 0 || indices <= 0 || positions%3 != 0 || indices%3 != 0 ||
            (long)positions + indices > 8_000_000) throw new InvalidDataException("无效 Draco 几何");
        var result = new DecodedMesh(new float[positions],new int[indices]);
        output.BaseStream.ReadExactly(MemoryMarshal.AsBytes(result.Positions.AsSpan()));
        output.BaseStream.ReadExactly(MemoryMarshal.AsBytes(result.Indices.AsSpan()));
        return result;
    }

    public void Dispose()
    {
        if (process == null) return;
        input?.Dispose();
        output?.Dispose();
        if (!process.WaitForExit(2000)) process.Kill();
        process.Dispose();
    }
}
