using System.IO.MemoryMappedFiles;
using System.Text.Json;

namespace ModelProcessor;

internal sealed partial class GlbSource
{
    private readonly Dictionary<int,DecodedMesh> decoded = [];
    private int decodedBytes;

    public void AddToOverview(Feature feature, Overview mesh, OverviewDecoder decoder, SliceData? decodedSlice)
    {
        var m = feature.Matrix;
        bool reflected = m[0]*(m[5]*m[10]-m[6]*m[9]) - m[4]*(m[1]*m[10]-m[2]*m[9]) +
            m[8]*(m[1]*m[6]-m[2]*m[5]) < 0;
        void Add(double x,double y,double z)
        {
            var point = new Point(m[0]*x+m[4]*y+m[8]*z+m[12],
                m[1]*x+m[5]*y+m[9]*z+m[13],m[2]*x+m[6]*y+m[10]*z+m[14]);
            if (!double.IsFinite(point.X+point.Y+point.Z)) throw new InvalidDataException("概览坐标无效");
            mesh.Points.Add(point);
        }
        void Primitive(JsonElement primitive, SliceData? slice)
        {
            int start = mesh.Points.Count;
            int count;
            StreamLayout layout = default;
            DecodedMesh? compressed = null;
            if (slice != null)
            {
                var positions = slice.Attributes["POSITION"];
                for (int i = 0; i < positions.Count; i+=3) Add(positions[i],positions[i+1],positions[i+2]);
                count = slice.Indices.Count;
            }
            else if (primitive.TryGetProperty("extensions",out var extensions) && extensions.TryGetProperty(Draco,out var draco))
            {
                int view = draco.GetProperty("bufferView").GetInt32();
                if (!decoded.TryGetValue(view,out compressed))
                {
                    using var bytes = new MemoryStream();
                    CopyView(this["bufferViews"][view],bytes);
                    compressed = decoder.Decode(bytes,draco.GetProperty("attributes").GetProperty("POSITION").GetInt32());
                    if (decodedBytes + compressed.Size > 32_000_000) { decoded.Clear(); decodedBytes = 0; }
                    decoded[view] = compressed;
                    decodedBytes += compressed.Size;
                }
                var positions = compressed.Positions;
                for (int i = 0; i < positions.Length; i+=3) Add(positions[i],positions[i+1],positions[i+2]);
                count = compressed.Indices.Length;
            }
            else
            {
                mapping ??= MemoryMappedFile.CreateFromFile(file,null,0,MemoryMappedFileAccess.Read,HandleInheritability.None,true);
                memory ??= mapping.CreateViewAccessor(0,0,MemoryMappedFileAccess.Read);
                var attr = Layout(primitive.GetProperty("attributes").GetProperty("POSITION").GetInt32());
                if (attr.Type != 5126 || attr.Components != 3) throw new InvalidDataException("概览需要浮点 POSITION");
                for (int i = 0; i < attr.Count; i++)
                {
                    long pos = attr.Offset + (long)i*attr.Stride;
                    Add(memory.ReadSingle(pos),memory.ReadSingle(pos+4),memory.ReadSingle(pos+8));
                }
                if (primitive.TryGetProperty("indices",out var index)) layout = Layout(index.GetInt32());
                count = layout.Type == 0 ? attr.Count : layout.Count;
            }
            int Index(int i)
            {
                long at = layout.Offset+(long)i*layout.Stride;
                int v = slice != null ? (int)slice.Indices[i] : compressed != null ? compressed.Indices[i] :
                    layout.Type switch {
                        0 => i, 5121 => memory!.ReadByte(at), 5123 => memory!.ReadUInt16(at),
                        5125 => memory!.ReadInt32(at), _ => throw new InvalidDataException("无效索引类型")
                    };
                if ((uint)v >= mesh.Points.Count-start) throw new InvalidDataException("概览索引越界");
                return v+start;
            }
            uint color = Color(primitive);
            int first = mesh.Faces.Count;
            bool lines = primitive.Int("mode",4) == 1;
            for (int i = 0; i < count; i += lines ? 2 : 3)
            {
                int a = Index(i), b = Index(i+1);
                if (!lines && reflected) (a,b) = (b,a);
                mesh.Faces.Add(new(a,b,lines ? -1 : Index(i+2),color,first));
            }
        }
        if (feature.Slice is { } slice) Primitive(slice.Primitive, decodedSlice!);
        else foreach (var p in this["meshes"][feature.Mesh].GetProperty("primitives").EnumerateArray()) Primitive(p,null);
    }

    private uint Color(JsonElement primitive)
    {
        if (!primitive.TryGetProperty("material",out var index)) return uint.MaxValue;
        var material = this["materials"][index.GetInt32()];
        if (!material.TryGetProperty("pbrMetallicRoughness",out var pbr) ||
            !pbr.TryGetProperty("baseColorFactor",out var rgba)) return uint.MaxValue;
        uint Channel(int i) => (uint)Math.Round(Math.Clamp(rgba[i].GetDouble(),0,1)*255);
        return Channel(0) | Channel(1)<<8 | Channel(2)<<16 | (material.Text("alphaMode") == "BLEND" ? Channel(3) : 255u)<<24;
    }
}
