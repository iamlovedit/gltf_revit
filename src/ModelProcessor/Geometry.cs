using System.Numerics;
using System.Text.Json;

namespace ModelProcessor;

// Keep the scene graph and its translations in doubles until the final local vertex buffer.
internal readonly record struct Point(double X, double Y, double Z)
{
    public double this[int axis] => axis == 0 ? X : axis == 1 ? Y : Z;
    public static Point operator +(Point a, Point b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    public static Point operator -(Point a, Point b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    public static Point operator *(Point a, double k) => new(a.X * k, a.Y * k, a.Z * k);
    public double Length => Math.Sqrt(X * X + Y * Y + Z * Z);
    public double[] Array => [X, Y, Z];
    public Point ZUp => new(X, -Z, Y);
}

internal readonly record struct Bounds(Point Min, Point Max)
{
    public Point Center => Min + Size * .5;
    public Point Size => Max - Min;
    public int Axis => Size.X >= Math.Max(Size.Y, Size.Z) ? 0 : Size.Y >= Size.Z ? 1 : 2;
    public double[] Array => [.. Min.Array, .. Max.Array];
    public double[] TileBox
    {
        get
        {
            var c = Center.ZUp;
            var r = Size * .5;
            return [.. c.Array, Math.Max(1e-5, r.X), 0, 0, 0, Math.Max(1e-5, r.Z), 0, 0, 0, Math.Max(1e-5, r.Y)];
        }
    }

    public Bounds Union(Bounds b) => new(
        new(Math.Min(Min.X, b.Min.X), Math.Min(Min.Y, b.Min.Y), Math.Min(Min.Z, b.Min.Z)),
        new(Math.Max(Max.X, b.Max.X), Math.Max(Max.Y, b.Max.Y), Math.Max(Max.Z, b.Max.Z)));

    public static Bounds FromAccessor(JsonElement acc)
    {
        var min = acc.Vector("min", 3);
        var max = acc.Vector("max", 3);
        if (min.Where((v, i) => v > max[i]).Any()) throw new InvalidDataException("POSITION 包围盒无效");
        return new(new(min[0], min[1], min[2]), new(max[0], max[1], max[2]));
    }

    // Transform an AABB by its center and the absolute linear part, including mirrors and shear.
    public Bounds Transform(double[] matrix)
    {
        var c = Center;
        var h = Size * .5;
        double At(int i) => matrix[i] * c.X + matrix[i+4] * c.Y + matrix[i+8] * c.Z + matrix[i+12];
        double Extent(int i) => Math.Abs(matrix[i]) * h.X + Math.Abs(matrix[i+4]) * h.Y + Math.Abs(matrix[i+8]) * h.Z;
        var origin = new Point(At(0), At(1), At(2));
        var radius = new Point(Extent(0), Extent(1), Extent(2));
        return new(origin - radius, origin + radius);
    }
}

internal static class JsonData
{
    public static string? Text(this JsonElement obj, string key) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String
            ? v.GetString() : null;

    public static int Int(this JsonElement obj, string key, int fallback = 0) =>
        obj.TryGetProperty(key, out var v) ? v.GetInt32() : fallback;

    public static double[] Vector(this JsonElement obj, string key, int n)
    {
        var a = obj.GetProperty(key).EnumerateArray().Select(x => x.GetDouble()).ToArray();
        if (a.Length != n || !a.All(double.IsFinite)) throw new InvalidDataException($"无效向量 {key}");
        return a;
    }

    public static readonly double[] Identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];

    public static double[] World(this JsonElement node, double[] parent)
    {
        double[] local;
        if (node.TryGetProperty("matrix", out _)) local = node.Vector("matrix", 16);
        else
        {
            var t = node.TryGetProperty("translation", out _) ? node.Vector("translation", 3) : [0,0,0];
            var s = node.TryGetProperty("scale", out _) ? node.Vector("scale", 3) : [1,1,1];
            var q = node.TryGetProperty("rotation", out _) ? node.Vector("rotation", 4) : [0,0,0,1];
            var r = Matrix4x4.CreateFromQuaternion(Quaternion.Normalize(new((float)q[0], (float)q[1], (float)q[2], (float)q[3])));
            local = [s[0]*r.M11,s[0]*r.M12,s[0]*r.M13,0, s[1]*r.M21,s[1]*r.M22,s[1]*r.M23,0,
                     s[2]*r.M31,s[2]*r.M32,s[2]*r.M33,0, t[0],t[1],t[2],1];
        }
        var world = new double[16];
        for (int j = 0; j < 4; j++)
            for (int i = 0; i < 4; i++)
                for (int k = 0; k < 4; k++)
                    world[j*4+i] += parent[k*4+i] * local[j*4+k];
        return world;
    }
}
